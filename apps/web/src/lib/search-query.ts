const INVISIBLE_RE = /[\u200B-\u200F\uFEFF]/g;

const RESERVED_X_PATHS = new Set([
  'home', 'explore', 'search', 'i', 'intent', 'hashtag',
  'settings', 'notifications', 'messages', 'compose', 'tos', 'privacy',
  'login', 'signup', 'share',
]);

const HANDLE_RE = /^[A-Za-z0-9_]{1,30}$/;

export interface NormalizedSearchQuery {
  rawTrimmed: string;
  normalizedQuery: string;
  extractedHandle: string;
  extractedDomain: string;
  explicitHandle: boolean;
  tokens: string[];
}

function tryExtractXHandle(text: string): string {
  const m = text.match(
    /(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})(?:[/?#]|$)/i
  );
  if (!m?.[1]) return '';
  const candidate = m[1].toLowerCase();
  return RESERVED_X_PATHS.has(candidate) ? '' : candidate;
}

function tryExtractDomain(text: string): string {
  const trimmed = text.trim();
  if (!trimmed || /\s/.test(trimmed)) return '';
  const looksUrl = /^https?:\/\//i.test(trimmed) || /^www\./i.test(trimmed) || /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\/.*)?$/i.test(trimmed);
  if (!looksUrl) return '';
  try {
    const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host.includes('.') || host === 'x.com' || host === 'twitter.com' || host === 'mobile.twitter.com') {
      return '';
    }
    return host;
  } catch {
    return '';
  }
}

export function normalizeUserSearchQuery(raw: unknown): NormalizedSearchQuery {
  const rawTrimmed = String(raw ?? '').replace(INVISIBLE_RE, '').trim();
  if (!rawTrimmed) {
    return {
      rawTrimmed: '',
      normalizedQuery: '',
      extractedHandle: '',
      extractedDomain: '',
      explicitHandle: false,
      tokens: [],
    };
  }

  // 1. X / Twitter profile or tweet URL
  const fromXUrl = tryExtractXHandle(rawTrimmed);
  if (fromXUrl) {
    return {
      rawTrimmed,
      normalizedQuery: fromXUrl,
      extractedHandle: fromXUrl,
      extractedDomain: '',
      explicitHandle: true,
      tokens: [fromXUrl],
    };
  }

  // 2. Leading @ / full-width ＠ (single handle like "@openhypecom", "＠openhypecom", "@@OpenHypeCom")
  const pureAt = rawTrimmed.match(/^[@＠]+\s*([A-Za-z0-9_]{1,30})$/);
  if (pureAt?.[1]) {
    const h = pureAt[1].toLowerCase();
    return {
      rawTrimmed,
      normalizedQuery: h,
      extractedHandle: h,
      extractedDomain: '',
      explicitHandle: true,
      tokens: [h],
    };
  }

  // 3. Embedded @handle / ＠handle inside mixed copy-paste (e.g. "OpenHype @openhypecom" or "@openhypecom · 2h")
  const embeddedAt = rawTrimmed.match(/(?:^|[\s(（[【·•|,:：])[@＠]+([A-Za-z0-9_]{2,30})(?=$|[\s)）\]】·•|,:：])/);
  if (embeddedAt?.[1]) {
    const h = embeddedAt[1].toLowerCase();
    const cleanedTokens = rawTrimmed
      .split(/[\s·•|]+/)
      .map((t) => t.replace(/^[@＠]+/, '').toLowerCase())
      .filter(Boolean);
    return {
      rawTrimmed,
      normalizedQuery: cleanedTokens.join(' '),
      extractedHandle: h,
      extractedDomain: '',
      explicitHandle: true,
      tokens: cleanedTokens,
    };
  }

  // 4. Website URL pasted into search (e.g. "https://www.kast.xyz/earn?ref=1")
  const domain = tryExtractDomain(rawTrimmed);
  if (domain) {
    return {
      rawTrimmed,
      normalizedQuery: domain,
      extractedHandle: '',
      extractedDomain: domain,
      explicitHandle: false,
      tokens: [domain],
    };
  }

  // 5. General text or bare handle
  const stripped = rawTrimmed.replace(/^[@＠]+\s*/, '');
  const lower = stripped.toLowerCase();
  const isBareHandle = HANDLE_RE.test(stripped) && stripped.length >= 2;
  const tokens = lower
    .split(/\s+/)
    .map((t) => t.replace(/^[@＠]+/, ''))
    .filter(Boolean);

  return {
    rawTrimmed,
    normalizedQuery: lower,
    extractedHandle: isBareHandle ? lower : '',
    extractedDomain: '',
    explicitHandle: false,
    tokens,
  };
}

export function extractCleanHandleFromInput(raw: unknown): string {
  const parsed = normalizeUserSearchQuery(raw);
  return /^[a-z0-9_]{2,30}$/.test(parsed.extractedHandle) ? parsed.extractedHandle : '';
}
