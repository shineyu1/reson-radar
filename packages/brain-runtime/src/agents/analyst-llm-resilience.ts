/**
 * Analyst LLM Resilience Helpers (`analyst-llm-resilience.ts`).
 * - Lightweight external-text sanitization for retry passes when profanity/edgy meme copy
 *   or control-char noise triggers upstream LLM safety refusal or malformed output.
 * - Diagnostic extraction (`finishReason`, response snippet, step texts, tool observations).
 * - Systemic transport/auth error classification + consecutive multi-account empty-JSON
 *   burst detector so isolated profane meme accounts gracefully degrade while real systemic
 *   LLM outages ALWAYS escalate to Error Center & Boss alerts.
 */

import { redactSecrets } from '../redaction.js';

export const SYSTEMIC_EMPTY_JSON_BURST_THRESHOLD = 3;
export const SYSTEMIC_EMPTY_JSON_WINDOW_MS = 30 * 60_000;

const PROFANITY_AND_FILTER_TRIGGER_RE =
  /\b(?:m[o0]therf[u*a@]+ck\w*|f[u*a@]+ck\w*|f[*_]+k\w*|f[*_]{2,}(?:ing|ed|er|s)?\b|sh[i1*]+t\w*|s[*_]{2,}t\w*|b[i1*]+tch\w*|c[u*]+nt\w*|a[s$]{2}h[o0]le\w*|d[i1]ckh?e?a?d?\w*|n[i1*]gg[a3e]\w*|f[a@*]gg?[o0]t\w*|r[e3]t[a@]rd\w*|wh[o0]re\w*|sl[u*]t\w*|p[o0]rn\w*|nsfw|kill\s+your\s*self|kys|suicid\w*|cock\s*suck\w*)\b|操你妈?|草泥马|傻逼|煞笔|妈的|尼玛|死全家|去死吧/gi;

const SYSTEMIC_TRANSPORT_OR_AUTH_ERR_RE =
  /\b(?:401|403|429|500|502|503|504)\b|unauthorized|forbidden|invalid[_ -]?api[_ -]?key|api[_ -]?key|insufficient[_ -]?quota|quota\s+exceeded|rate[_ -]?limit|too\s+many\s+requests|timeout|timed?\s*out|AbortError|ETIMEDOUT|ECONNREFUSED|ECONNRESET|ENOTFOUND|EAI_AGAIN|fetch\s+failed|socket\s+hang\s+up|network\s+error|no\s+available\s+channel|model.*not.*found|overloaded|service\s+unavailable|bad\s+gateway/i;

export interface LlmResponseDiagnostics {
  text: string;
  finishReason: string;
  snippet: string;
  stepTexts: string[];
  toolObservations: Array<{ tool: string; result: unknown }>;
}

/**
 * Lightly sanitizes untrusted project bio/tweets/payload text before a retry pass:
 * masks profanity/slurs, strips control & zero-width chars, compresses noisy whitespace.
 */
export function sanitizeExternalTextForLlmRetry(raw: string, maxLen = 1400): string {
  const input = String(raw || '');
  if (!input.trim()) return '';
  let clean = redactSecrets(input);
  clean = clean
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/[\u200B-\u200F\u202A-\u202E\uFEFF]/g, '')
    .replace(PROFANITY_AND_FILTER_TRIGGER_RE, '[redacted]')
    .replace(/([!?~#*=_.\-])\1{4,}/g, '$1$1$1')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (clean.length > maxLen) {
    clean = `${clean.slice(0, Math.max(80, maxLen - 16))}...[truncated]`;
  }
  return clean;
}

export function isSystemicTransportOrAuthError(errMsg: string): boolean {
  return SYSTEMIC_TRANSPORT_OR_AUTH_ERR_RE.test(String(errMsg || ''));
}

export function extractLlmResponseDiagnostics(value: unknown): LlmResponseDiagnostics {
  const obj = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
  const text = typeof obj.text === 'string' ? obj.text : '';
  const steps = Array.isArray(obj.steps) ? (obj.steps as Array<Record<string, unknown>>) : [];

  let finishReason = typeof obj.finishReason === 'string' ? obj.finishReason.trim() : '';
  const stepTexts: string[] = [];
  const toolObservations: Array<{ tool: string; result: unknown }> = [];

  for (const st of steps) {
    if (!st || typeof st !== 'object') continue;
    if (typeof st.text === 'string' && st.text.trim()) {
      stepTexts.push(st.text);
    }
    if (!finishReason && typeof st.finishReason === 'string' && st.finishReason.trim()) {
      finishReason = st.finishReason.trim();
    }
    if (Array.isArray(st.toolResults)) {
      for (const tr of st.toolResults as Array<Record<string, unknown>>) {
        if (!tr || typeof tr !== 'object') continue;
        toolObservations.push({
          tool: String(tr.toolName || 'tool'),
          result: tr.result,
        });
      }
    }
  }
  if (!finishReason && steps.length > 0) {
    const last = steps[steps.length - 1];
    if (last && typeof last.finishReason === 'string' && last.finishReason.trim()) {
      finishReason = last.finishReason.trim();
    }
  }
  if (!finishReason) {
    finishReason = text.trim() ? 'non_json_text' : 'empty_response';
  }

  const trimmed = redactSecrets(text).replace(/\s+/g, ' ').trim();
  const snippet = trimmed ? trimmed.slice(0, 160) : '(empty)';
  return { text, finishReason, snippet, stepTexts, toolObservations };
}

interface EmptyJsonBurstEntry {
  handle: string;
  atMs: number;
}

const emptyJsonBurstByScope = new WeakMap<object, EmptyJsonBurstEntry[]>();

export function resetAnalystLlmEmptyJsonTrackerForTest(scopeKey: object): void {
  emptyJsonBurstByScope.delete(scopeKey);
}

export function recordAnalystLlmJsonSuccess(scopeKey: object | null | undefined): void {
  if (!scopeKey) return;
  emptyJsonBurstByScope.delete(scopeKey);
}

export function recordAnalystLlmEmptyJsonFailure(
  scopeKey: object | null | undefined,
  handle: string,
  nowMs: number,
): { distinctCount: number; isSystemicBurst: boolean } {
  const cleanHandle = String(handle || '').trim().toLowerCase() || 'unknown';
  if (!scopeKey) return { distinctCount: 1, isSystemicBurst: false };

  const cutoffMs = nowMs - SYSTEMIC_EMPTY_JSON_WINDOW_MS;
  const prev = (emptyJsonBurstByScope.get(scopeKey) ?? []).filter((e) => e.atMs >= cutoffMs);
  const next = prev.filter((e) => e.handle !== cleanHandle);
  next.push({ handle: cleanHandle, atMs: nowMs });
  emptyJsonBurstByScope.set(scopeKey, next);

  const distinctCount = next.length;
  return {
    distinctCount,
    isSystemicBurst: distinctCount >= SYSTEMIC_EMPTY_JSON_BURST_THRESHOLD,
  };
}

export function buildDegradedEmptyJsonParsedObject(args: {
  handle: string;
  chainSlug: string;
  existingProject?: Record<string, unknown> | null;
  diagSummary: string;
}): Record<string, unknown> {
  const existingPool = typeof args.existingProject?.pool_tier === 'string' ? args.existingProject.pool_tier.trim() : '';
  const existingGrade = typeof args.existingProject?.grade === 'string' ? args.existingProject.grade.trim().toUpperCase() : '';
  const safePool =
    existingPool && ['observation', 'featured', 'tracked', 'archived', 'parked'].includes(existingPool)
      ? existingPool
      : 'observation';
  const safeGrade =
    existingGrade && ['S', 'A', 'B', 'REJECT'].includes(existingGrade)
      ? existingGrade
      : 'B';
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : '');

  return {
    projectHandle: args.handle,
    poolTier: safePool,
    grade: safeGrade,
    opportunityKind: 'new_project',
    chainSlug: args.chainSlug || 'unannounced',
    tokenStatus: str(args.existingProject?.token_status) || 'pre_tge',
    campaignGen: str(args.existingProject?.campaign_gen) || 'genesis_s1',
    extractedNewHandles: [],
    sectorNarrative: str(args.existingProject?.sector_narrative) || 'content_filtered_fallback',
    oneLiner: {
      zh: str(args.existingProject?.one_liner_zh) || `@${args.handle} 原始社媒内容触发研报输出降级，已保守纳入观察池待后续信号复核。`,
    },
    whyWorth: {
      zh: str(args.existingProject?.why_worth_zh) || '已完成基础线索留档，暂待后续公开资料或新信号触发深度复评。',
    },
    gameplay: {
      entryCost: { zh: '' },
      steps: {
        zh: str(args.existingProject?.how_to_play_zh) || '项目原始社媒文本含高噪音或特殊表达，自动深研已保守降级，建议结合官方主页与后续公告核验参与规则。',
      },
      profitLogic: { zh: '当前信息不足，暂不给出激进回报预期，待后续明确机制后再评估。' },
      coreRisk: {
        zh: str(args.existingProject?.risk_note_zh) || '原始推文含高噪音或敏感表达导致研报保守降级，存在恶搞或非严肃项目风险，请谨慎核验。',
      },
    },
    milestones: [],
    vetoBadges: { kycRequired: null, geoRestricted: null, lockupRequired: null, fcfsCap: null },
    memorySummary: {
      zh: `@${args.handle} 经净化重试后仍未返回结构化研报，已保守降级至观察档位（${args.diagSummary}）。`,
    },
    promptInjectionDetected: false,
    securityWarning: null,
    confidence: 35,
  };
}
