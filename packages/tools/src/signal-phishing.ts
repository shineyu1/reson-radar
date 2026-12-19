import { extractRootDomain } from './security-sanitizer.js';
import { normHandle } from './types.js';
import {
  LAUNCHPAD_DOMAINS,
  PHISHING_BRAND_SPOOF_RE,
  PHISHING_DOMAIN_PATTERN_RE,
  PHISHING_SPOOF_HANDLE_RE,
  PHISHING_TLDS,
  PHISHING_URGENT_CLAIM_TEXT_RE,
  PUBLIC_NON_BRAND_HOSTS,
} from './signal-rules-patterns.js';

export function extractHostAndRoot(rawUrl: string): { host: string; root: string; tld: string } {
  const s = String(rawUrl || '').trim();
  if (!s) return { host: '', root: '', tld: '' };
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    const host = u.hostname.replace(/^www\./i, '').toLowerCase();
    if (!host || !host.includes('.')) return { host: '', root: '', tld: '' };
    const root = extractRootDomain(u.toString()) || host.split('.').slice(-2).join('.');
    const parts = host.split('.');
    return { host, root, tld: parts[parts.length - 1] || '' };
  } catch {
    return { host: '', root: '', tld: '' };
  }
}

export function extractUrlsFromString(text: string): string[] {
  const raw = String(text || '');
  const out: string[] = [];
  for (const m of raw.match(/https?:\/\/[^\s)\]<>"'，。！？；]+/gi) || []) {
    const clean = m.replace(/[.,;!?]+$/, '');
    if (clean && !clean.includes('t.co/') && !out.includes(clean)) out.push(clean);
  }
  const bare =
    raw.match(/\b(?:[a-z0-9-]+\.)+(?:xyz|io|app|fi|finance|fun|gg|ai|cc|com|org|net)(?:\/[^\s)\]<>"'，。！？；]*)?/gi) ||
    [];
  for (const m of bare) {
    const clean = m.replace(/[.,;!?]+$/, '');
    if (!clean || clean.includes('@') || /^(?:x\.com|twitter\.com|t\.co)/i.test(clean)) continue;
    if (!out.some((x) => x.toLowerCase().includes(clean.toLowerCase()))) out.push(`https://${clean}`);
  }
  return out;
}

export function detectPhishingClaimRisk(
  text = '',
  urls: string[] = [],
  project: { handle?: string; website_url?: string; canonical_root_domain?: string } | null = null
) {
  const raw = String(text || '');
  const allUrls = [...new Set([...(urls || []), ...extractUrlsFromString(raw)])];
  const reasons: string[] = [];
  const suspiciousUrls: string[] = [];

  const handle = normHandle(project?.handle || '');
  const officialRoot =
    String(project?.canonical_root_domain || '').trim().toLowerCase() ||
    extractRootDomain(project?.website_url || '');
  const officialRootIsBrand = Boolean(officialRoot && !PUBLIC_NON_BRAND_HOSTS.has(officialRoot));
  const hasUrgentClaimText = PHISHING_URGENT_CLAIM_TEXT_RE.test(raw);

  if (handle && PHISHING_SPOOF_HANDLE_RE.test(handle) && (hasUrgentClaimText || allUrls.length > 0)) {
    reasons.push(`疑似假冒官方申领后缀账号 @${handle}`);
  }

  for (const u of allUrls) {
    const { host, root, tld } = extractHostAndRoot(u);
    if (!host || PUBLIC_NON_BRAND_HOSTS.has(host) || PUBLIC_NON_BRAND_HOSTS.has(root)) continue;
    if (officialRootIsBrand && (root === officialRoot || host === officialRoot)) continue;

    let flagged = false;
    if (PHISHING_BRAND_SPOOF_RE.test(host)) {
      reasons.push(`高危仿冒品牌钓鱼域名 (${host})`);
      flagged = true;
    }
    if (PHISHING_TLDS.has(tld) && (hasUrgentClaimText || PHISHING_DOMAIN_PATTERN_RE.test(host))) {
      reasons.push(`可疑高危后缀域名 (${host})`);
      flagged = true;
    }
    if (hasUrgentClaimText && officialRootIsBrand && root !== officialRoot && PHISHING_DOMAIN_PATTERN_RE.test(host)) {
      reasons.push(`申领外链域名命中高危钓鱼特征 (${host} != ${officialRoot})`);
      flagged = true;
    }
    if (!officialRootIsBrand && hasUrgentClaimText) {
      const rootLabel = root.split('.')[0] || '';
      if (PHISHING_DOMAIN_PATTERN_RE.test(rootLabel) && !LAUNCHPAD_DOMAINS.has(root)) {
        reasons.push(`未核验来源发布可疑申领主域名 (${host})`);
        flagged = true;
      }
    }
    if (flagged) suspiciousUrls.push(u);
  }

  return {
    phishingRisk: reasons.length > 0,
    reasons: [...new Set(reasons)],
    suspiciousUrls: [...new Set(suspiciousUrls)],
  };
}

/**
 * A3 Defense: 1-second Fast-Lane foreign-domain circuit breaker.
 * Strips clickable external links whose eTLD+1 root != lockedCanonicalRoot and flags suspected account hijack.
 */
export function sanitizeFastLaneTweetLinks(
  text: string,
  urls: string[],
  lockedCanonicalRoot: string | null | undefined,
  opts: { isRepliesLocked?: boolean } = {}
) {
  const canonical = String(lockedCanonicalRoot || '').trim().toLowerCase();
  const isRepliesLocked = Boolean(opts.isRepliesLocked);
  const allUrls = [...new Set([...(urls || []), ...extractUrlsFromString(text)])];
  const allowedUrls: string[] = [];
  const strippedUrls: string[] = [];

  for (const u of allUrls) {
    const { host, root } = extractHostAndRoot(u);
    if (!host) continue;
    if (host === 'x.com' || host === 'twitter.com' || root === 'x.com' || root === 'twitter.com') {
      allowedUrls.push(u);
      continue;
    }
    if (canonical && root === canonical) allowedUrls.push(u);
    else if (canonical && root !== canonical) strippedUrls.push(u);
    else allowedUrls.push(u);
  }

  let sanitizedText = String(text || '');
  for (const badUrl of strippedUrls) {
    const escaped = badUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    sanitizedText = sanitizedText.replace(new RegExp(escaped, 'gi'), '[BLOCKED_UNVERIFIED_EXTERNAL_LINK]');
    const strippedProto = badUrl.replace(/^https?:\/\//i, '');
    sanitizedText = sanitizedText.replace(new RegExp(strippedProto.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[BLOCKED_UNVERIFIED_EXTERNAL_LINK]');
  }

  const foreignDomainDetected = strippedUrls.length > 0;
  return {
    sanitizedText,
    allowedUrls,
    strippedUrls,
    foreignDomainDetected,
    isRepliesLocked,
    alertMode: (foreignDomainDetected ? 'suspected_hijack_foreign_domain' : 'normal') as 'normal' | 'suspected_hijack_foreign_domain',
    warningZh: foreignDomainDetected
      ? `安全核查预警：推文外链不属于已锁定官方根域名 (${canonical})，已自动屏蔽可点击链接${isRepliesLocked ? '（且已锁定评论区，高危盗号特征）' : ''}`
      : '',
    warningEn: foreignDomainDetected
      ? `Security Warning: External URL does not match locked official root domain (${canonical}); clickable link stripped${isRepliesLocked ? ' (replies locked — strong hijack signal)' : ''}`
      : '',
  };
}
