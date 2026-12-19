import { sha256Short } from './types.js';

export const SPA_MIN_VISIBLE_TEXT_LEN = 200;
const SPA_EMPTY_ROOT_RE = /<div\b[^>]*\bid\s*=\s*["']?(?:root|app|__next|__nuxt)["']?[^>]*>\s*<\/div>/i;
const SPA_PLACEHOLDER_TOKEN_RE = /^(?:loading|please\s+wait|enable\s+javascript|javascript\s+is\s+required)$/i;

export interface WebSemanticSnapshot {
  tokens: string[];
  semanticHash: string;
  visibleTextLength: number;
  isEmptySpa: boolean;
}

export interface FrontendFingerprint {
  structuralHash: string;
  framework: string;
  walletLibs: string[];
  scriptChunkPrefixes: string[];
  tagSkeleton: string;
}

export function decodeHtmlEntities(str = ''): string {
  return String(str || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&copy;/gi, '©')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    });
}

export function stripHtmlNoise(html = ''): string {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, ' ')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<iframe\b[^>]*>[\s\S]*?<\/iframe>/gi, ' ')
    .replace(/__NEXT_DATA__[\s\S]*?(?=<\/|$)/gi, ' ')
    .replace(/"buildId"\s*:\s*"[^"]*"/gi, ' ');
}

export function normalizeSemanticText(raw = ''): string {
  const s = decodeHtmlEntities(String(raw || ''))
    .toLowerCase()
    .replace(/__next_data__/gi, ' ')
    .replace(/\bbuildid\s*[:=]\s*["']?[a-z0-9_-]+["']?/gi, ' ')
    .replace(/(?:©|\(c\)|copyright)\s*\d{4}(?:\s*[-–]\s*\d{4})?/gi, ' ')
    .replace(/\b\d+\s*(?:days?|hrs?|hours?|mins?|minutes?|secs?|seconds?|[dhms])\b/gi, ' ')
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, ' ')
    .replace(/\d+/g, ' ')
    .replace(/[|•·—–]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || /^[\p{P}\p{S}\s]+$/u.test(s)) return '';
  return s;
}

export function extractWebSemanticSnapshot(rawHtml = ''): WebSemanticSnapshot {
  const htmlStr = String(rawHtml || '');
  const cleanedHtml = stripHtmlNoise(htmlStr);
  const bodyMatch = cleanedHtml.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i);
  const visibleSource = bodyMatch ? bodyMatch[1]! : cleanedHtml.replace(/<head\b[^>]*>[\s\S]*?<\/head>/gi, ' ');
  const visibleText = decodeHtmlEntities(visibleSource.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
  const visibleTextLength = visibleText.length;

  const rawExtracted: string[] = [];
  const patterns = [
    /<button\b[^>]*>([\s\S]*?)<\/button>/gi,
    /<a\b[^>]*>([\s\S]*?)<\/a>/gi,
    /<([a-z0-9-]+)\b[^>]*\brole\s*=\s*(?:"button"|'button'|button)\b[^>]*>([\s\S]*?)<\/\1>/gi,
    /<h([1-3])\b[^>]*>([\s\S]*?)<\/h\1>/gi,
  ];
  for (const re of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(cleanedHtml)) !== null) {
      const inner = m.length >= 3 ? m[2] : m[1];
      const norm = normalizeSemanticText(String(inner || '').replace(/<[^>]+>/g, ' '));
      if (norm) rawExtracted.push(norm);
    }
  }

  const tokens = Array.from(new Set(rawExtracted)).sort();
  const semanticHash = sha256Short(tokens.join('\n'), 16);
  const meaningfulTokens = tokens.filter((t) => !SPA_PLACEHOLDER_TOKEN_RE.test(t));
  const isEmptySpa =
    visibleTextLength < SPA_MIN_VISIBLE_TEXT_LEN &&
    meaningfulTokens.length === 0 &&
    (SPA_EMPTY_ROOT_RE.test(cleanedHtml) || /<script\b/i.test(htmlStr));

  return { tokens, semanticHash, visibleTextLength, isEmptySpa };
}

/**
 * B3 Defense: Extract frontend structural fingerprint to catch cross-chain reskinned scam templates.
 */
export function extractFrontendFingerprint(rawHtml = ''): FrontendFingerprint {
  const html = String(rawHtml || '').slice(0, 250_000);
  let framework = 'unknown';
  if (/__NEXT_DATA__|\/_next\/static\//i.test(html)) framework = 'nextjs';
  else if (/\/_nuxt\//i.test(html)) framework = 'nuxt';
  else if (/__remixContext/i.test(html)) framework = 'remix';
  else if (/astro-island/i.test(html)) framework = 'astro';
  else if (/type=["']module["'][^>]+src=["'][^"']*\/assets\/index-[a-z0-9_-]+\.js/i.test(html)) framework = 'vite';
  else if (/<div[^>]+id=["']root["']/i.test(html)) framework = 'react_spa';

  const walletLibChecks: Array<[string, RegExp]> = [
    ['rainbowkit', /rainbowkit|rk-connect/i],
    ['wagmi', /\bwagmi\b/i],
    ['privy', /privy\.io|privy-modal/i],
    ['thirdweb', /thirdweb/i],
    ['web3modal', /web3modal|walletconnect|w3m-/i],
    ['dynamic', /dynamic\.xyz|dynamic-widget/i],
    ['solana_wallet_adapter', /wallet-adapter-button/i],
  ];
  const walletLibs = walletLibChecks.filter(([, re]) => re.test(html)).map(([name]) => name).sort();

  const scriptSrcs = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/gi)]
    .map((m) => String(m[1] || ''))
    .map((src) => src.replace(/\?.*$/, '').replace(/[a-f0-9]{8,}/gi, '<hash>'))
    .map((src) => src.split('/').slice(-2).join('/'))
    .filter(Boolean);
  const scriptChunkPrefixes = Array.from(new Set(scriptSrcs)).sort().slice(0, 12);

  const bodyOnly = html.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] || html;
  const tagMatches = bodyOnly.match(/<(header|nav|main|section|article|aside|footer|form|button|h1|h2|h3)\b/gi) || [];
  const tagSkeleton = tagMatches.map((t) => t.slice(1).toLowerCase()).slice(0, 40).join('>');

  const sigInput = JSON.stringify({ framework, walletLibs, scriptChunkPrefixes, tagSkeleton });
  return { structuralHash: sha256Short(sigInput, 16), framework, walletLibs, scriptChunkPrefixes, tagSkeleton };
}

export function extractWebsiteSnippetFromHtml(rawHtml = '', maxChars = 2000): string {
  const html = String(rawHtml || '').slice(0, 250_000);
  if (!html.trim()) return '';
  const budget = Math.max(400, Math.min(4000, maxChars));
  const title = decodeHtmlEntities(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || '').replace(/\s+/g, ' ').trim().slice(0, 140);
  const cleanedBody = stripHtmlNoise(html)
    .replace(/<\/(?:td|th)>/gi, ' | ')
    .replace(/<(?:br|hr)\s*\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|tr|h[1-6]|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  const lines = Array.from(new Set(decodeHtmlEntities(cleanedBody).split(/\r?\n+/).map((l) => l.replace(/\s+/g, ' ').trim()).filter((l) => l.length >= 2)));
  return [title ? `Title: ${title}` : '', lines.slice(0, 40).join(' ; ')].filter(Boolean).join(' | ').slice(0, budget).trim();
}
