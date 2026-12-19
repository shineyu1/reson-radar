/**
 * Foolproof User Search & Copy-Paste Query Normalizer (`search-query.ts`, <100 lines).
 * Handles `@handle`, full-width `＠handle`, `@@Handle`, X/Twitter profile & tweet URLs,
 * mixed copy-paste (`"OpenHype @openhypecom"`), and website URLs (`https://www.kast.xyz/earn`).
 */

export interface NormalizedUserSearchQuery {
  rawTrimmed: string;
  normalizedQuery: string;
  extractedHandle: string;
  extractedDomain: string;
  tokens: string[];
}

const ZERO_WIDTH_RE = /[\u200B-\u200F\uFEFF]/g;
const X_RESERVED_PATHS = new Set([
  'home', 'explore', 'search', 'i', 'intent', 'hashtag', 'settings',
  'notifications', 'messages', 'compose', 'tos', 'privacy', 'login', 'signup', 'share',
]);
const SOCIAL_HOSTS = new Set(['x.com', 'twitter.com', 'mobile.twitter.com', 't.co', 't.me', 'discord.gg', 'discord.com']);
const X_URL_RE = /(?:^|[\s(（\[])(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})(?:\/[^\s?#)]*)?(?:[?#][^\s)]*)?/i;
const PURE_X_URL_RE = /^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})(?:\/[^\s?#]*)?(?:[?#]\S*)?$/i;
const PURE_AT_HANDLE_RE = /^[@＠]+\s*([A-Za-z0-9_]{1,30})$/;
const EMBEDDED_AT_HANDLE_RE = /(?:^|[\s(（\[,/·•|])[@＠]+([A-Za-z0-9_]{2,25})\b/;
const PURE_WEB_URL_RE = /^(?:https?:\/\/|www\.)\S+$/i;
const EMBEDDED_WEB_URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/i;

function extractWebsiteDomain(rawUrl: string): string {
  try {
    const withProto = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const host = new URL(withProto).hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
    return !host || !host.includes('.') || SOCIAL_HOSTS.has(host) ? '' : host;
  } catch {
    return '';
  }
}

export function normalizeUserSearchQuery(raw: unknown): NormalizedUserSearchQuery {
  const rawTrimmed = String(raw ?? '').replace(ZERO_WIDTH_RE, '').trim();
  if (!rawTrimmed) return { rawTrimmed: '', normalizedQuery: '', extractedHandle: '', extractedDomain: '', tokens: [] };

  let extractedHandle = '';
  let extractedDomain = '';
  let normalizedQuery = '';

  const pureX = rawTrimmed.match(PURE_X_URL_RE);
  if (pureX?.[1] && !X_RESERVED_PATHS.has(pureX[1].toLowerCase())) {
    extractedHandle = pureX[1].toLowerCase();
    normalizedQuery = extractedHandle;
  } else {
    const pureAt = rawTrimmed.match(PURE_AT_HANDLE_RE);
    if (pureAt?.[1]) {
      extractedHandle = pureAt[1].toLowerCase();
      normalizedQuery = extractedHandle;
    } else if (PURE_WEB_URL_RE.test(rawTrimmed)) {
      const dom = extractWebsiteDomain(rawTrimmed);
      if (dom) { extractedDomain = dom; normalizedQuery = dom; }
    }
  }

  if (!extractedHandle) {
    const xMatch = rawTrimmed.match(X_URL_RE);
    if (xMatch?.[1] && !X_RESERVED_PATHS.has(xMatch[1].toLowerCase())) {
      extractedHandle = xMatch[1].toLowerCase();
    } else {
      const embAt = rawTrimmed.match(EMBEDDED_AT_HANDLE_RE);
      if (embAt?.[1]) extractedHandle = embAt[1].toLowerCase();
    }
  }
  if (!extractedDomain) {
    const webMatch = rawTrimmed.match(EMBEDDED_WEB_URL_RE);
    if (webMatch?.[0]) extractedDomain = extractWebsiteDomain(webMatch[0]);
  }
  if (!normalizedQuery) {
    normalizedQuery = rawTrimmed.replace(/(^|[\s(（\[,/·•|])[@＠]+(?=[A-Za-z0-9_])/g, '$1').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  const tokens = Array.from(
    new Set(normalizedQuery.split(/[\s·•|]+/).map((t) => t.replace(/^[@＠]+/, '').trim()).filter(Boolean)),
  ).slice(0, 8);

  return { rawTrimmed, normalizedQuery, extractedHandle, extractedDomain, tokens };
}
