/**
 * Token Cost Discipline (`<= 6KB` payload trimming), Video Media Rejection,
 * JSON Extraction, and Bilingual Zero-Jargon / Concrete-Date Text Sanitization.
 */

import {
  FORBIDDEN_USER_FACING_TERMS,
  sanitizeUserFacingText,
} from '@reson/core';
import { MAX_TOOL_PAYLOAD_BYTES } from './config.js';
import { redactSecrets } from './redaction.js';

const VIDEO_EXT_OR_HOST_RE =
  /\.(?:mp4|webm|mov|m3u8|avi|mkv)(?:[?#]|$)|video\.twimg\.com|^data:video\//i;

export function isVideoUrlOrPath(raw: string): boolean {
  const s = String(raw || '').trim();
  if (!s) return false;
  return VIDEO_EXT_OR_HOST_RE.test(s);
}

export function filterPhotosOnly(rawUrls: unknown[]): {
  photoUrls: string[];
  rejectedVideoCount: number;
} {
  const photoUrls: string[] = [];
  let rejectedVideoCount = 0;

  for (const item of Array.isArray(rawUrls) ? rawUrls : []) {
    const candidate =
      typeof item === 'string'
        ? item.trim()
        : item && typeof item === 'object'
          ? String((item as Record<string, unknown>).url ?? (item as Record<string, unknown>).src ?? '').trim()
          : '';
    if (!candidate) continue;
    if (isVideoUrlOrPath(candidate)) {
      rejectedVideoCount += 1;
      continue;
    }
    if (!photoUrls.includes(candidate)) {
      photoUrls.push(candidate);
    }
  }

  return { photoUrls, rejectedVideoCount };
}

function trimValueRecursive(val: unknown, maxStrLen: number, maxArrLen: number, depth = 0): unknown {
  if (val === null || val === undefined) return val;
  if (typeof val === 'string') {
    const clean = redactSecrets(val);
    if (clean.length <= maxStrLen) return clean;
    return `${clean.slice(0, Math.max(20, maxStrLen - 16))}...[truncated]`;
  }
  if (typeof val === 'number' || typeof val === 'boolean') return val;
  if (depth > 5) return '[nested_omitted]';

  if (Array.isArray(val)) {
    const sliced = val.slice(0, maxArrLen);
    return sliced.map((item) => trimValueRecursive(item, maxStrLen, maxArrLen, depth + 1));
  }

  if (typeof val === 'object') {
    const out: Record<string, unknown> = {};
    const entries = Object.entries(val as Record<string, unknown>);
    for (const [k, v] of entries) {
      // Never return raw video blobs or giant HTML bodies to the LLM
      if (k === 'videos' || k === 'rawHtml' || k === 'raw_html') {
        if (k === 'videos') out[k] = [];
        continue;
      }
      out[k] = trimValueRecursive(v, maxStrLen, maxArrLen, depth + 1);
    }
    return out;
  }

  return String(val).slice(0, maxStrLen);
}

/**
 * Guarantees external tool payloads fed back into Mastra agents stay <= 6KB UTF-8.
 */
export function trimToolPayload<T = unknown>(
  payload: T,
  maxBytes: number = MAX_TOOL_PAYLOAD_BYTES,
): unknown {
  const cap = Math.max(1024, Math.min(maxBytes, MAX_TOOL_PAYLOAD_BYTES));
  const passes: Array<[number, number]> = [
    [1600, 12],
    [900, 8],
    [450, 6],
    [240, 4],
    [120, 3],
  ];

  for (const [strLen, arrLen] of passes) {
    const candidate = trimValueRecursive(payload, strLen, arrLen);
    const json = JSON.stringify(candidate);
    if (Buffer.byteLength(json, 'utf8') <= cap) {
      return candidate;
    }
  }

  const fallbackRaw = redactSecrets(JSON.stringify(payload ?? {}));
  return {
    truncated: true,
    preview: fallbackRaw.slice(0, Math.max(512, Math.floor(cap * 0.7))),
  };
}

const THINK_BLOCK_RE = /<(?:think|thinking|reasoning|thought)\b[^>]*>[\s\S]*?<\/(?:think|thinking|reasoning|thought)>/gi;
const CODE_FENCE_GLOBAL_RE = /```(?:json|jsonc)?\s*([\s\S]*?)```/gi;

function repairCommonJsonSyntax(src: string): string {
  let out = '';
  let inString = false;
  let escaped = false;
  const len = src.length;

  for (let i = 0; i < len; i += 1) {
    const ch = src[i]!;
    if (inString) {
      if (escaped) {
        out += ch;
        escaped = false;
        continue;
      }
      if (ch === '\\') {
        out += ch;
        escaped = true;
        continue;
      }
      if (ch === '"') {
        out += ch;
        inString = false;
        continue;
      }
      const code = ch.charCodeAt(0);
      if (code === 0x0a) {
        out += '\\n';
        continue;
      }
      if (code === 0x0d) {
        out += '\\r';
        continue;
      }
      if (code === 0x09) {
        out += '\\t';
        continue;
      }
      if (code < 0x20) {
        continue;
      }
      out += ch;
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    // Strip trailing comma immediately before '}' or ']' (outside strings)
    if (ch === ',') {
      let j = i + 1;
      while (j < len && /\s/.test(src[j]!)) j += 1;
      if (j < len && (src[j] === '}' || src[j] === ']')) {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function tryParsePlainJsonObject<T = Record<string, unknown>>(candidate: string): T | null {
  const trimmed = candidate.trim();
  if (!trimmed || !trimmed.startsWith('{')) return null;

  const parseOnce = (raw: string): T | null => {
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T;
      }
      return null;
    } catch {
      return null;
    }
  };

  const direct = parseOnce(trimmed);
  if (direct) return direct;

  const repaired = repairCommonJsonSyntax(trimmed);
  if (repaired !== trimmed) {
    return parseOnce(repaired);
  }
  return null;
}

function extractBalancedBraceSliceFrom(src: string, startIdx: number): { slice: string; endIdx: number } | null {
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = startIdx; i < src.length; i += 1) {
    const ch = src[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        return { slice: src.slice(startIdx, i + 1), endIdx: i };
      }
    }
  }
  return null;
}

function scanFirstValidJsonObject<T = Record<string, unknown>>(src: string): T | null {
  let inString = false;
  let escaped = false;
  let depth = 0;
  let topStart = -1;
  const braceStarts: number[] = [];

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === '{') {
      if (braceStarts.length < 32) braceStarts.push(i);
      if (depth === 0) topStart = i;
      depth += 1;
    } else if (ch === '}' && depth > 0) {
      depth -= 1;
      if (depth === 0 && topStart >= 0) {
        const parsed = tryParsePlainJsonObject<T>(src.slice(topStart, i + 1));
        if (parsed) return parsed;
        topStart = -1;
      }
    }
  }

  // Fallback when leading prose contains an unclosed '{' before the real JSON object
  for (const pos of braceStarts) {
    const matched = extractBalancedBraceSliceFrom(src, pos);
    if (!matched) continue;
    const parsed = tryParsePlainJsonObject<T>(matched.slice);
    if (parsed) return parsed;
  }

  return null;
}

export function extractJsonObject<T = Record<string, unknown>>(rawText: string): T | null {
  const cleaned = String(rawText || '')
    .replace(/^\uFEFF/, '')
    .replace(/[\u200B-\u200D]/g, '')
    .trim();
  if (!cleaned) return null;

  const withoutThink = cleaned.replace(THINK_BLOCK_RE, '').trim();
  const variants = withoutThink && withoutThink !== cleaned ? [withoutThink, cleaned] : [cleaned];

  for (const variant of variants) {
    const direct = tryParsePlainJsonObject<T>(variant);
    if (direct) return direct;

    for (const m of variant.matchAll(CODE_FENCE_GLOBAL_RE)) {
      const inner = String(m[1] || '').trim();
      if (!inner) continue;
      const fencedDirect = tryParsePlainJsonObject<T>(inner);
      if (fencedDirect) return fencedDirect;
      const fencedBalanced = scanFirstValidJsonObject<T>(inner);
      if (fencedBalanced) return fencedBalanced;
    }

    const balanced = scanFirstValidJsonObject<T>(variant);
    if (balanced) return balanced;
  }

  return null;
}

function formatOffsetUtcDate(referenceIso: string | undefined, offsetDays: number): string {
  const baseMs = referenceIso ? Date.parse(referenceIso) : Date.now();
  const safeMs = Number.isFinite(baseMs) ? baseMs : Date.now();
  const d = new Date(safeMs + offsetDays * 86_400_000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function replaceRelativeTimeWords(text: string, referenceIso?: string): string {
  const d0 = formatOffsetUtcDate(referenceIso, 0);
  const dPlus1 = formatOffsetUtcDate(referenceIso, 1);
  const dPlus2 = formatOffsetUtcDate(referenceIso, 2);
  const dMinus1 = formatOffsetUtcDate(referenceIso, -1);

  return String(text || '')
    .replace(/今日|今天|今晚/g, d0)
    .replace(/明日|明天|明晚/g, dPlus1)
    .replace(/后天/g, dPlus2)
    .replace(/昨日|昨天/g, dMinus1)
    .replace(/\b(?:today|tonight)\b/gi, d0)
    .replace(/\btomorrow\b/gi, dPlus1)
    .replace(/\byesterday\b/gi, dMinus1);
}

/**
 * Strips forbidden internal jargon, replaces relative time words with concrete dates,
 * and redacts any accidental secret strings so output always satisfies CleanUserTextSchema.
 */
export function sanitizeBrainText(
  raw: unknown,
  lang: 'zh' | 'en',
  referenceIso?: string,
  fallback?: string,
): string {
  let text = redactSecrets(typeof raw === 'string' ? raw : '');
  text = text.replace(/\b(?:intel|radar|app)\.db\b/gi, '历史档案');
  text = text.replace(/钓鱼风险评分\s*[:：]?\s*(?:false|true|0)\b/gi, '');
  text = text.replace(/([，；、])\s*(?:[，；、]\s*)+/g, '$1').replace(/[，；、]+\s*([。！？.!?])/g, '$1');
  text = sanitizeUserFacingText(text, { lang, keepLeadTag: false });
  text = replaceRelativeTimeWords(text, referenceIso);

  for (const term of FORBIDDEN_USER_FACING_TERMS) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    text = text.replace(new RegExp(escaped, 'gi'), '');
  }

  text = text.replace(/\s+/g, ' ').trim();
  if (!text) {
    let safeFallback = redactSecrets(fallback || (lang === 'en' ? 'Status recorded.' : '已完成核验记录。'));
    safeFallback = replaceRelativeTimeWords(sanitizeUserFacingText(safeFallback, { lang, keepLeadTag: false }), referenceIso);
    for (const term of FORBIDDEN_USER_FACING_TERMS) {
      safeFallback = safeFallback.replace(new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
    }
    return safeFallback.replace(/\s+/g, ' ').trim() || (lang === 'en' ? 'Status recorded.' : '已完成核验记录。');
  }
  return text;
}

export function sanitizeBilingual(
  raw: unknown,
  referenceIso?: string,
  fallback: { zh: string; en: string } = { zh: '已完成核验记录。', en: '' },
): { zh: string; en: string } {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const zhRaw = typeof obj.zh === 'string' ? obj.zh : typeof raw === 'string' ? raw : '';
  const enRaw = typeof obj.en === 'string' ? obj.en.trim() : '';
  const zh = sanitizeBrainText(zhRaw, 'zh', referenceIso, fallback.zh);
  // V2 Pure-Chinese: when LLM omits `.en`, backfill with `zh` (0 LLM tokens) to satisfy Zod CleanUserTextSchema.min(1).
  const en = enRaw ? sanitizeBrainText(enRaw, 'en', referenceIso, fallback.en || zh) : zh;
  return { zh, en };
}
