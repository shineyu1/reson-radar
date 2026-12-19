import {
  createEvidenceRef,
  errResult,
  getHeader,
  normHandle,
  okResult,
  safeJsonParse,
  type FetchFn,
  type ToolResult,
} from './types.js';
import { wrapUntrustedExternalData } from './security-sanitizer.js';
import {
  extractFrontendFingerprint,
  extractWebSemanticSnapshot,
  extractWebsiteSnippetFromHtml,
  type FrontendFingerprint,
} from './web-snapshot.js';

export * from './web-snapshot.js';
export * from './doc-watcher.js';

export const WEB_WATCH_TIMEOUT_MS = 5_000;
export const ONLINE_JUMP_MIN_VISIBLE_TEXT_LEN = 500;
export const DEGRADED_CONFIRM_GONE_MS = 72 * 3600_000;

const OFFLINE_HTTP_STATUSES = new Set([404, 502, 503]);
const OFFLINE_CRAWL_STATUSES = new Set(['timeout', 'dns_error']);

export interface WebPrevState {
  website_url?: string | null;
  last_http_status?: number | null;
  last_crawl_status?: string | null;
  last_semantic_hash?: string | null;
  last_semantic_tokens_json?: string | string[] | null;
  last_frontend_fingerprint_json?: string | FrontendFingerprint | null;
  degraded_since?: string | null;
  last_valid_snippet?: string | null;
}

export interface WebTransitionEvent {
  dimension: 'web';
  event_type: 'web_site_online' | 'web_mint_open' | 'web_unpaused' | 'web_public_phase';
  summary_zh: string;
  summary_en: string;
  evidence_url: string;
  detected_at: string;
}

export interface WebWatchCheckData {
  projectHandle: string;
  websiteUrl: string;
  httpStatus: number | null;
  crawlStatus: 'ok' | 'empty_spa' | 'degraded' | 'timeout' | 'dns_error' | 'error';
  degraded: boolean;
  degradedSince: string | null;
  confirmedGone: boolean;
  preservedPreviousData: boolean;
  semanticHash: string | null;
  tokens: string[];
  visibleTextLength: number;
  frontendFingerprint: FrontendFingerprint | null;
  snippetWrapped: string | null;
  promptInjectionDetected: boolean;
  events: WebTransitionEvent[];
}

export function classifyWebSemanticStates(tokens: string[] = []) {
  const list = tokens.map((t) => String(t || '').toLowerCase().trim()).filter(Boolean);
  const comingSoonRe = /\b(?:coming\s+soon|stay\s+tuned|waitlist|soon)\b/i;
  const liveMintRe = /\b(?:mint\s+now|claim|live|open|start)\b/i;
  const liveNegateRe = /\b(?:coming\s+soon|stay\s+tuned|waitlist|soon|paused|disabled|maintenance|closed|not\s+live|not\s+open|whitelist\s+only|private\s+sale)\b/i;
  const pausedRe = /\b(?:paused|disabled|maintenance)\b/i;
  const activeRe = /\b(?:live|active|enabled|unpaused)\b/i;
  const activeNegateRe = /\b(?:paused|disabled|maintenance|inactive|not\s+live|not\s+active)\b/i;
  const whitelistPrivateRe = /\b(?:whitelist\s+only|private\s+sale)\b/i;
  const publicPhaseRe = /\b(?:public\s+sale|public\s+mint|open\s+to\s+all)\b/i;
  const publicNegateRe = /\b(?:coming\s+soon|soon|paused|closed|not\s+open)\b/i;

  let hasComingSoon = false, hasLiveMint = false, hasPaused = false;
  let hasActiveUnpaused = false, hasWhitelistPrivate = false, hasPublicPhase = false;

  for (const tok of list) {
    if (comingSoonRe.test(tok)) hasComingSoon = true;
    if (liveMintRe.test(tok) && !liveNegateRe.test(tok)) hasLiveMint = true;
    if (pausedRe.test(tok) && !/\bunpaused\b/i.test(tok)) hasPaused = true;
    if (activeRe.test(tok) && !activeNegateRe.test(tok)) hasActiveUnpaused = true;
    if (whitelistPrivateRe.test(tok)) hasWhitelistPrivate = true;
    if (publicPhaseRe.test(tok) && !publicNegateRe.test(tok)) hasPublicPhase = true;
  }
  return { hasComingSoon, hasLiveMint, hasPaused, hasActiveUnpaused, hasWhitelistPrivate, hasPublicPhase };
}

export function detectWebTransitions(params: {
  prevState: WebPrevState | null;
  currHttpStatus: number | null;
  currCrawlStatus: string;
  currTokens: string[];
  currVisibleTextLength: number;
  websiteUrl: string;
  nowIso: string;
}): WebTransitionEvent[] {
  const { prevState, currHttpStatus, currCrawlStatus, currTokens, currVisibleTextLength, websiteUrl, nowIso } = params;
  if (!prevState || currCrawlStatus !== 'ok') return [];
  const events: WebTransitionEvent[] = [];

  const prevStatusNum = prevState.last_http_status != null ? Number(prevState.last_http_status) : null;
  const prevCrawl = String(prevState.last_crawl_status || '').trim().toLowerCase();
  const wasOffline = (prevStatusNum !== null && OFFLINE_HTTP_STATUSES.has(prevStatusNum)) || OFFLINE_CRAWL_STATUSES.has(prevCrawl);
  if (wasOffline && currHttpStatus === 200 && currVisibleTextLength > ONLINE_JUMP_MIN_VISIBLE_TEXT_LEN) {
    events.push({ dimension: 'web', event_type: 'web_site_online', summary_zh: '官网正式开门上线', summary_en: 'Official website went live (200 OK)', evidence_url: websiteUrl, detected_at: nowIso });
  }

  const prevTokens = safeJsonParse<string[]>(prevState.last_semantic_tokens_json, []);
  if (prevTokens.length > 0 && currTokens.length > 0) {
    const prev = classifyWebSemanticStates(prevTokens);
    const curr = classifyWebSemanticStates(currTokens);
    if (prev.hasComingSoon && !prev.hasLiveMint && curr.hasLiveMint) {
      events.push({ dimension: 'web', event_type: 'web_mint_open', summary_zh: '官网开启铸造/认领', summary_en: 'Website transitioned from Coming Soon to Mint/Claim Live', evidence_url: websiteUrl, detected_at: nowIso });
    }
    if (prev.hasPaused && !prev.hasActiveUnpaused && curr.hasActiveUnpaused) {
      events.push({ dimension: 'web', event_type: 'web_unpaused', summary_zh: '官网解除暂停', summary_en: 'Website transitioned from Paused to Active', evidence_url: websiteUrl, detected_at: nowIso });
    }
    if (prev.hasWhitelistPrivate && !prev.hasPublicPhase && curr.hasPublicPhase) {
      events.push({ dimension: 'web', event_type: 'web_public_phase', summary_zh: '官网转入公开阶段', summary_en: 'Website transitioned from Whitelist/Private to Public phase', evidence_url: websiteUrl, detected_at: nowIso });
    }
  }
  return events;
}

function isCloudflareOrTransientBlock(status: number | null, headers: Headers | undefined, bodyText = ''): boolean {
  const server = String(getHeader(headers, 'server') || '').toLowerCase();
  const cfMitigated = String(getHeader(headers, 'cf-mitigated') || '').toLowerCase();
  const cfRay = String(getHeader(headers, 'cf-ray') || '').trim();
  if (cfMitigated === 'challenge') return true;
  if (status === 403 || status === 503) {
    if (server.includes('cloudflare') || cfRay || /just a moment|cf-browser-verification|challenge-platform|cloudflare/i.test(bodyText)) return true;
    return true;
  }
  return false;
}

export async function checkProjectWebsite(params: {
  handle: string;
  websiteUrl: string;
  prevState?: WebPrevState | null;
  fetchFn?: FetchFn;
  nowMs?: number;
  timeoutMs?: number;
}): Promise<ToolResult<WebWatchCheckData>> {
  const handle = normHandle(params.handle);
  const websiteUrl = String(params.websiteUrl || '').trim();
  if (!handle || !/^https?:\/\/\S+$/i.test(websiteUrl)) {
    return errResult('INVALID_INPUT', 'Valid handle and http(s) websiteUrl are required');
  }

  const fetchFn = params.fetchFn || fetch;
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const prevState = params.prevState || null;
  const prevTokens = safeJsonParse<string[]>(prevState?.last_semantic_tokens_json, []);
  const prevFingerprint = safeJsonParse<FrontendFingerprint | null>(prevState?.last_frontend_fingerprint_json, null);

  let httpStatus: number | null = null;
  let rawHtml = '';
  let crawlStatus: WebWatchCheckData['crawlStatus'] = 'ok';
  let errorMsg = '';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('WEB_WATCH_TIMEOUT')), params.timeoutMs ?? WEB_WATCH_TIMEOUT_MS);
  timer.unref?.();

  try {
    const res = await fetchFn(websiteUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AlphaRadarWatcher/5.0)', Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8' },
    });
    httpStatus = Number(res.status || 0) || null;
    rawHtml = await res.text();
    if (isCloudflareOrTransientBlock(httpStatus, res.headers, rawHtml)) crawlStatus = 'degraded';
    else if (httpStatus !== 200) crawlStatus = httpStatus && httpStatus >= 500 ? 'degraded' : 'error';
  } catch (err) {
    const msg = String((err as Error)?.message || err);
    errorMsg = msg.slice(0, 200);
    crawlStatus = /timeout|abort/i.test(msg) ? 'timeout' : /enotfound|dns|getaddrinfo/i.test(msg) ? 'dns_error' : 'error';
  } finally {
    clearTimeout(timer);
  }

  // C3 Defense: CF 403/503 or transient error -> degraded buffer, NEVER overwrite prior valid snapshot
  if (crawlStatus !== 'ok') {
    const degradedSince = prevState?.degraded_since || nowIso;
    const degradedMs = Date.parse(degradedSince);
    const data: WebWatchCheckData = {
      projectHandle: handle,
      websiteUrl,
      httpStatus,
      crawlStatus: crawlStatus === 'error' ? 'error' : 'degraded',
      degraded: true,
      degradedSince,
      confirmedGone: Number.isFinite(degradedMs) && nowMs - degradedMs >= DEGRADED_CONFIRM_GONE_MS,
      preservedPreviousData: Boolean(prevState?.last_semantic_hash || prevTokens.length > 0),
      semanticHash: prevState?.last_semantic_hash || null,
      tokens: prevTokens,
      visibleTextLength: 0,
      frontendFingerprint: prevFingerprint,
      snippetWrapped: prevState?.last_valid_snippet || null,
      promptInjectionDetected: false,
      events: [],
    };
    return errResult(
      crawlStatus === 'timeout' ? 'WEB_TIMEOUT' : crawlStatus === 'degraded' ? 'WEB_DEGRADED_CF' : `WEB_HTTP_${httpStatus ?? 0}`,
      errorMsg || `Website check degraded (${crawlStatus}, HTTP ${httpStatus ?? 0}); preserved previous valid state`,
      data
    );
  }

  const snapshot = extractWebSemanticSnapshot(rawHtml);
  const fingerprint = extractFrontendFingerprint(rawHtml);
  if (snapshot.isEmptySpa) {
    return okResult(
      {
        projectHandle: handle, websiteUrl, httpStatus, crawlStatus: 'empty_spa', degraded: false, degradedSince: null,
        confirmedGone: false, preservedPreviousData: true, semanticHash: prevState?.last_semantic_hash || null,
        tokens: prevTokens, visibleTextLength: snapshot.visibleTextLength, frontendFingerprint: fingerprint,
        snippetWrapped: prevState?.last_valid_snippet || null, promptInjectionDetected: false, events: [],
      },
      [createEvidenceRef({ source_type: 'website', source_url: websiteUrl, tool_name: 'web_watch_check', fetched_at: nowIso, excerpt: 'Empty SPA shell detected; previous snapshot preserved' })]
    );
  }

  const events = detectWebTransitions({
    prevState, currHttpStatus: httpStatus, currCrawlStatus: 'ok',
    currTokens: snapshot.tokens, currVisibleTextLength: snapshot.visibleTextLength, websiteUrl, nowIso,
  });
  const rawSnippet = extractWebsiteSnippetFromHtml(rawHtml, 2000);
  const wrapped = wrapUntrustedExternalData(rawSnippet, { source: 'website', url: websiteUrl });

  return okResult(
    {
      projectHandle: handle, websiteUrl, httpStatus, crawlStatus: 'ok', degraded: false, degradedSince: null,
      confirmedGone: false, preservedPreviousData: false, semanticHash: snapshot.semanticHash, tokens: snapshot.tokens,
      visibleTextLength: snapshot.visibleTextLength, frontendFingerprint: fingerprint, snippetWrapped: wrapped.wrapped,
      promptInjectionDetected: wrapped.injection.detected, events,
    },
    [createEvidenceRef({ source_type: 'website', source_url: websiteUrl, tool_name: 'web_watch_check', fetched_at: nowIso, contentForHash: snapshot.semanticHash, excerpt: rawSnippet.slice(0, 200) })]
  );
}
