import {
  createEvidenceRef,
  errResult,
  okResult,
  sha256Short,
  type FetchFn,
  type ToolResult,
} from './types.js';
import { wrapUntrustedExternalData } from './security-sanitizer.js';

/**
 * B4 Defense: Medium / Mirror / Docs / GitBook / Notion / Substack doc-watcher.
 * Detects silent pre-TGE edits to Sybil criteria, KYC, vesting/lockup, geo-restrictions, or allocation rules.
 */

export type DocPlatform = 'medium' | 'mirror' | 'paragraph' | 'gitbook' | 'notion' | 'substack' | 'docs' | 'other';

export interface DocPolicyAlert {
  category: 'sybil_rules' | 'kyc_mandatory' | 'vesting_lockup' | 'geo_restriction' | 'allocation_change';
  matchedTerms: string[];
  excerpt: string;
}

export interface DocWatchSnapshot {
  url: string;
  platform: DocPlatform;
  contentHash: string;
  normalizedLines: string[];
  checkedAt: string;
}

export interface DocWatchResultData {
  url: string;
  platform: DocPlatform;
  degraded: boolean;
  contentHash: string;
  changed: boolean;
  addedLines: string[];
  removedLines: string[];
  policyAlerts: DocPolicyAlert[];
  wrappedExcerpt: string;
  promptInjectionDetected: boolean;
}

const POLICY_ALERT_RULES: ReadonlyArray<{
  category: DocPolicyAlert['category'];
  re: RegExp;
}> = [
  {
    category: 'sybil_rules',
    re: /\b(sybil|anti-?sybil|disqualif(?:y|ied|ication)|wash\s+trading|cluster\s+detection|humanity\s+score|gitcoin\s+passport|blacklist(?:ed)?)\b|女巫|反女巫|取消资格|清退|刷量剔除/i,
  },
  {
    category: 'kyc_mandatory',
    re: /\b(kyc\s+(?:required|mandatory|verification)|identity\s+verification|sumsub|synaps|persona\s+kyc|passport\s+verification)\b|强制\s*kyc|必须\s*kyc|实名认证/i,
  },
  {
    category: 'vesting_lockup',
    re: /\b(vesting|cliff|lock-?up|linear\s+unlock|tge\s+unlock|locked\s+for\s+\d+|claim\s+tax|early\s+claim\s+penalty)\b|锁仓|线性解锁|悬崖解锁|延期解锁|扣税/i,
  },
  {
    category: 'geo_restriction',
    re: /\b(restricted\s+jurisdictions?|us\s+persons?|ofac|geo-?block|not\s+available\s+in\s+(?:the\s+)?(?:us|usa|china|uk))\b|地区限制|禁止(?:中国|美国)|限制司法管辖区/i,
  },
  {
    category: 'allocation_change',
    re: /\b(allocation\s+(?:reduced|adjusted|revised|updated)|points?\s+conversion|dilution|snapshot\s+(?:moved|changed|updated)|minimum\s+threshold)\b|分配调整|积分稀释|快照变更|最低门槛/i,
  },
];

export function detectDocPlatform(rawUrl: string): DocPlatform {
  try {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('medium.com')) return 'medium';
    if (host.includes('mirror.xyz')) return 'mirror';
    if (host.includes('paragraph.xyz')) return 'paragraph';
    if (host.includes('gitbook.io') || host.includes('gitbook.com')) return 'gitbook';
    if (host.includes('notion.so') || host.includes('notion.site')) return 'notion';
    if (host.includes('substack.com')) return 'substack';
    if (host.startsWith('docs.') || /\/docs(?:\/|$)/i.test(rawUrl)) return 'docs';
  } catch {
    return 'other';
  }
  return 'other';
}

export function extractDocLines(rawHtmlOrText: string): string[] {
  const cleaned = String(rawHtmlOrText || '')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '\n')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi, '\n')
    .replace(/<svg\b[^>]*>[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|section|article|blockquote)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"');

  const out: string[] = [];
  const seen = new Set<string>();
  for (const rawLine of cleaned.split(/\r?\n+/)) {
    const line = rawLine.replace(/\s+/g, ' ').trim();
    if (line.length < 12) continue;
    const key = line.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(line);
  }
  return out.slice(0, 300);
}

export function detectDocPolicyAlerts(lines: string[]): DocPolicyAlert[] {
  const alerts: DocPolicyAlert[] = [];
  for (const rule of POLICY_ALERT_RULES) {
    const matchedLines: string[] = [];
    const terms = new Set<string>();
    for (const line of lines) {
      const m = line.match(rule.re);
      if (m) {
        terms.add(String(m[0]));
        if (matchedLines.length < 3) matchedLines.push(line.slice(0, 180));
      }
    }
    if (terms.size > 0) {
      alerts.push({
        category: rule.category,
        matchedTerms: Array.from(terms),
        excerpt: matchedLines.join(' | '),
      });
    }
  }
  return alerts;
}

export async function checkProjectDocs(params: {
  url: string;
  prevSnapshot?: DocWatchSnapshot | null;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<ToolResult<DocWatchResultData>> {
  const url = String(params.url || '').trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    return errResult('INVALID_DOC_URL', 'Valid http(s) documentation URL is required');
  }

  const platform = detectDocPlatform(url);
  const fetchFn = params.fetchFn || fetch;
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  let status = 0;
  let body = '';
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(params.timeoutMs ?? 8_000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (compatible; AlphaRadarDocWatcher/5.0)',
        Accept: 'text/html,text/plain,application/xhtml+xml;q=0.9',
      },
    });
    status = res.status;
    body = await res.text();
  } catch (err) {
    return errResult('DOC_FETCH_ERROR', `Failed to fetch doc page: ${String((err as Error)?.message || err)}`, {
      url,
      platform,
      degraded: true,
      contentHash: params.prevSnapshot?.contentHash || '',
      changed: false,
      addedLines: [],
      removedLines: [],
      policyAlerts: [],
      wrappedExcerpt: '',
      promptInjectionDetected: false,
    });
  }

  if (status === 403 || status === 503 || status >= 500) {
    return errResult(`DOC_DEGRADED_HTTP_${status}`, `Doc page degraded (HTTP ${status}); preserving prior snapshot`, {
      url,
      platform,
      degraded: true,
      contentHash: params.prevSnapshot?.contentHash || '',
      changed: false,
      addedLines: [],
      removedLines: [],
      policyAlerts: [],
      wrappedExcerpt: '',
      promptInjectionDetected: false,
    });
  }
  if (status !== 200) {
    return errResult(`DOC_HTTP_${status}`, `Doc page returned HTTP ${status}`);
  }

  const lines = extractDocLines(body);
  const contentHash = sha256Short(lines.join('\n'), 16);
  const prevLines = params.prevSnapshot?.normalizedLines || [];
  const prevSet = new Set(prevLines.map((l) => l.toLowerCase()));
  const currSet = new Set(lines.map((l) => l.toLowerCase()));

  const addedLines = prevLines.length > 0 ? lines.filter((l) => !prevSet.has(l.toLowerCase())) : [];
  const removedLines = prevLines.length > 0 ? prevLines.filter((l) => !currSet.has(l.toLowerCase())) : [];
  const changed = Boolean(params.prevSnapshot && params.prevSnapshot.contentHash !== contentHash);

  // Scan added lines first on diff; on initial scan check all lines for policy clauses
  const policyAlerts = detectDocPolicyAlerts(changed && addedLines.length > 0 ? addedLines : lines);
  const excerptRaw = (addedLines.length > 0 ? addedLines : lines).slice(0, 15).join('\n').slice(0, 2000);
  const wrapped = wrapUntrustedExternalData(excerptRaw, { source: `doc_${platform}`, url });

  return okResult(
    {
      url,
      platform,
      degraded: false,
      contentHash,
      changed,
      addedLines: addedLines.slice(0, 30),
      removedLines: removedLines.slice(0, 30),
      policyAlerts,
      wrappedExcerpt: wrapped.wrapped,
      promptInjectionDetected: wrapped.injection.detected,
    },
    [
      createEvidenceRef({
        source_type: 'doc_page',
        source_url: url,
        tool_name: 'doc_watch_check',
        fetched_at: nowIso,
        contentForHash: contentHash,
        excerpt: excerptRaw.slice(0, 200),
      }),
    ]
  );
}
