import {
  createEvidenceRef,
  normHandle,
  okResult,
  safeJsonParse,
  sleep,
  type DbLike,
  type FetchFn,
  type ToolResult,
} from './types.js';

export const HEALTH_GATE_WINDOW_MS = 5 * 60_000;
export const HEALTH_GATE_MAX_UNRELATED_404 = 3; // > 3 unrelated projects returning 404 in 5m trips gate

const EVM_CA_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const SOL_BASE58_CANDIDATE_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const SOL_EXPLORER_CA_RE =
  /https?:\/\/(?:www\.)?(?:pump\.fun\/(?:coin\/)?|solscan\.io\/token\/|birdeye\.so\/token\/|dexscreener\.com\/solana\/|jup\.ag\/swap\/[^/\s]+-)([1-9A-HJ-NP-Za-km-z]{32,44})\b/gi;
const SOL_CONTEXT_RE = /\b(?:ca|contract|address|token|mint|sol|solana|pump|raydium|jupiter|jup|dexscreener|birdeye|spl|ticker|pool|pair)\b|合约|地址|代币|发币|链上/i;
const URL_IN_TEXT_RE = /https?:\/\/[^\s)\]<>"']+/gi;
const IGNORED_URL_HOST_RE = /^https?:\/\/(?:(?:www\.|mobile\.)?(?:x\.com|twitter\.com)\/|t\.co\/)/i;
const LAUNCH_URL_RE =
  /(?:mint|claim|presale|pre-sale|launch|airdrop|allowlist|whitelist|checker|check|eligibility|sale|ico|ido|ipo|genesis|portal|faucet|quest|register|waitlist|deposit|stake|buidlpad|echo\.xyz|legion\.cc|virtuals|metadao|pump\.fun|zora\.co|magiceden|opensea|highlight\.xyz|mint\.fun|thirdweb|app\.)/i;
const LAUNCH_TEXT_CONTEXT_RE =
  /\b(?:mint|claim|presale|pre-sale|public\s*sale|launch|airdrop|allowlist|whitelist|checker|eligibility|tge|ido|ico|ipo|genesis|portal|live\s*now|open\s*now|fcfs|gtd|waitlist|register|pre-deposit)\b|申领|领空投|白名单|白单|公售|预售|开打|铸造|查资格|发射|主网|上线|预存/i;
const ANNOUNCEMENT_RE =
  /\b(?:official|announcement|announcing|launching|launched|mainnet\s*(?:is\s*)?live|testnet\s*(?:is\s*)?live|tge|token\s*generation|mint\s*(?:is\s*)?live|claim\s*(?:is\s*)?live|presale|public\s*sale|allowlist|whitelist|snapshot|checker\s*(?:is\s*)?live|genesis|contract\s*address|ca\s*:|airdrop|pre-deposit|fcfs|gtd)\b|官宣|正式上线|主网上线|开打|公售|预售|白名单|白单|空投|申领|查资格|合约地址|快照|创世/i;
const EXPLICIT_DELETED_TEXT_RE =
  /tweet\s+(?:is\s+)?(?:unavailable|deleted|not\s+found)|status\s+not\s+found|no\s+status\s+found|this\s+post\s+(?:was|has\s+been)\s+deleted|post\s+(?:is\s+)?unavailable|not[_\s-]?found/i;

export interface TweetArtifactRecord {
  tweet_id: string;
  project_handle: string;
  author_handle: string;
  kind: 'ca' | 'launch_url' | 'announcement';
  text_excerpt: string;
  extracted_cas: string[];
  extracted_urls: string[];
  captured_at: string;
}

/**
 * C1 Defense: Global Source-Health Gate.
 * If >3 distinct unrelated projects return 404 within a rolling 5-minute window,
 * automatically flags upstream source degradation and PAUSES all deletion verdicts.
 */
export class SourceHealthGate {
  private events: Array<{ projectHandle: string; atMs: number }> = [];
  private windowMs: number;
  private maxUnrelated404: number;

  constructor(opts: { windowMs?: number; maxUnrelated404?: number } = {}) {
    this.windowMs = opts.windowMs ?? HEALTH_GATE_WINDOW_MS;
    this.maxUnrelated404 = opts.maxUnrelated404 ?? HEALTH_GATE_MAX_UNRELATED_404;
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.windowMs;
    this.events = this.events.filter((e) => e.atMs >= cutoff);
  }

  record404(projectHandle: string, nowMs = Date.now()): { tripped: boolean; distinctCount: number } {
    this.prune(nowMs);
    const h = normHandle(projectHandle);
    if (h) this.events.push({ projectHandle: h, atMs: nowMs });
    return this.getStatus(nowMs);
  }

  getStatus(nowMs = Date.now()): { tripped: boolean; distinctCount: number } {
    this.prune(nowMs);
    const distinct = new Set(this.events.map((e) => e.projectHandle));
    return { tripped: distinct.size > this.maxUnrelated404, distinctCount: distinct.size };
  }

  reset(): void {
    this.events = [];
  }
}

export const defaultSourceHealthGate = new SourceHealthGate();

function isLikelySolanaCa(token: string): boolean {
  if (token.length < 32 || token.length > 44) return false;
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(token)) return false;
  if (/^0x/i.test(token) || /^[0-9a-fA-F]+$/.test(token) || /^[A-Za-z]+$/.test(token) || /^[0-9]+$/.test(token)) {
    return false;
  }
  return /[1-9]/.test(token) && /[A-HJ-NP-Z]/.test(token) && /[a-km-z]/.test(token);
}

export function extractArtifactFromTweet(params: {
  tweetId: string;
  projectHandle: string;
  authorHandle?: string;
  text?: string;
  urls?: string[];
  capturedAt?: string;
}): TweetArtifactRecord | null {
  const tid = String(params.tweetId || '').trim();
  const proj = normHandle(params.projectHandle);
  if (!tid || !proj) return null;
  const author = normHandle(params.authorHandle || '') || proj;
  const rawText = String(params.text || '');

  const cas: string[] = [];
  const seenCa = new Set<string>();
  const addCa = (addr: string) => {
    const low = addr.toLowerCase();
    if (!low || seenCa.has(low)) return;
    seenCa.add(low);
    cas.push(addr);
  };

  for (const m of rawText.matchAll(EVM_CA_RE)) addCa(m[0]);
  const allUrls = [...(params.urls || []), ...(rawText.match(URL_IN_TEXT_RE) || [])]
    .map((u) => String(u || '').trim().replace(/[.,;:!?'"`]+$/, ''))
    .filter((u) => /^https?:\/\/\S+$/i.test(u));

  for (const u of allUrls) {
    for (const m of u.matchAll(SOL_EXPLORER_CA_RE)) {
      if (m[1] && isLikelySolanaCa(m[1])) addCa(m[1]);
    }
  }

  const textNoUrls = rawText.replace(URL_IN_TEXT_RE, ' ');
  if (SOL_CONTEXT_RE.test(textNoUrls)) {
    for (const m of textNoUrls.matchAll(SOL_BASE58_CANDIDATE_RE)) {
      if (isLikelySolanaCa(m[0])) addCa(m[0]);
    }
  }

  const extractedUrls = Array.from(new Set(allUrls.filter((u) => !IGNORED_URL_HOST_RE.test(u))));
  const hasLaunchUrl =
    extractedUrls.some((u) => LAUNCH_URL_RE.test(u)) ||
    (extractedUrls.length > 0 && LAUNCH_TEXT_CONTEXT_RE.test(textNoUrls));
  const isAnnouncement = ANNOUNCEMENT_RE.test(textNoUrls);

  const kind: TweetArtifactRecord['kind'] | '' =
    cas.length > 0 ? 'ca' : hasLaunchUrl ? 'launch_url' : isAnnouncement ? 'announcement' : '';
  if (!kind) return null;

  return {
    tweet_id: tid,
    project_handle: proj,
    author_handle: author,
    kind,
    text_excerpt: rawText.replace(/\s+/g, ' ').trim().slice(0, 500),
    extracted_cas: cas,
    extracted_urls: extractedUrls,
    captured_at: String(params.capturedAt || '').trim() || new Date().toISOString(),
  };
}

export interface TweetProbeResponse {
  ok?: boolean;
  httpStatus?: number;
  status?: number | string;
  code?: number | string | null;
  errorCode?: string;
  reason?: string;
  message?: string;
  error?: string;
  deleted?: boolean;
  exists?: boolean;
}

export function classifyTweetCheckResult(res: TweetProbeResponse | null, err: unknown = null): 'alive' | 'deleted' | 'check_error' {
  if (err || !res || typeof res !== 'object') return 'check_error';
  const httpStatus = Number(res.httpStatus ?? (typeof res.status === 'number' ? res.status : 0));
  const numCode = Number(res.code);
  const strCode = String(res.errorCode || res.code || '').trim().toUpperCase();
  const reason = String(res.reason || '').trim().toLowerCase();
  const msg = String(res.message || res.error || '').trim();

  if (
    httpStatus === 429 ||
    numCode === 429 ||
    httpStatus >= 500 ||
    numCode >= 500 ||
    ['rate_limited', 'server_error', 'network', 'timeout', 'exhausted', 'bad_json', 'check_error'].includes(reason) ||
    ['RATE_LIMITED', 'SERVER_ERROR', 'NETWORK_ERROR', 'TIMEOUT'].includes(strCode)
  ) {
    return 'check_error';
  }
  if (res.status === 'alive' || (res.ok === true && res.deleted !== true && res.exists !== false)) {
    return 'alive';
  }
  if (
    httpStatus === 404 ||
    numCode === 404 ||
    strCode === 'NOT_FOUND' ||
    reason === 'not_found' ||
    res.deleted === true ||
    res.status === 'deleted' ||
    (msg && EXPLICIT_DELETED_TEXT_RE.test(msg))
  ) {
    return 'deleted';
  }
  return 'check_error';
}

export async function defaultFetchTweetStatus(
  tweetId: string,
  authorHandle = 'i',
  opts: { fxBase?: string; fetchFn?: FetchFn } = {}
): Promise<TweetProbeResponse> {
  const base = String(opts.fxBase || process.env.RADAR_FX_BASE || 'https://api.fxtwitter.com').replace(/\/$/, '');
  const url = `${base}/${encodeURIComponent(normHandle(authorHandle) || 'i')}/status/${encodeURIComponent(tweetId)}`;
  try {
    const res = await (opts.fetchFn || fetch)(url, {
      headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    const bodyCode = body?.code != null ? Number(body.code) : null;
    if (res.status === 429 || bodyCode === 429) return { ok: false, httpStatus: 429, errorCode: 'RATE_LIMITED', reason: 'rate_limited' };
    if (res.status >= 500 || (bodyCode !== null && bodyCode >= 500)) return { ok: false, httpStatus: res.status, errorCode: 'SERVER_ERROR', reason: 'server_error' };
    if (res.status === 404 || bodyCode === 404) return { ok: false, httpStatus: 404, errorCode: 'NOT_FOUND', reason: 'not_found' };
    if (res.ok && body && (body.tweet || bodyCode === 200)) return { ok: true, httpStatus: res.status, code: 200 };
    return { ok: false, httpStatus: res.status, errorCode: `HTTP_${res.status}` };
  } catch (err) {
    return { ok: false, httpStatus: 0, errorCode: 'NETWORK_ERROR', reason: 'network', message: String((err as Error)?.message || err) };
  }
}

export interface ArtifactRowInput {
  tweet_id: string;
  project_handle: string;
  author_handle?: string;
  kind?: string;
  text_excerpt?: string;
  extracted_cas_json?: string;
  extracted_urls_json?: string;
  captured_at?: string;
}

export interface DeletedArtifactsCheckData {
  checked: number;
  alive: number;
  deleted: number;
  checkErrors: number;
  pausedByHealthGate: boolean;
  distinct404ProjectsInWindow: number;
  deletedItems: Array<TweetArtifactRecord & { detected_deleted_at: string }>;
  deferred404Items: Array<{ tweet_id: string; project_handle: string }>;
}

/**
 * Two-phase batch deletion verifier with C1 global source-health gate:
 * Phase 1: Probe all artifacts & record 404s into rolling 5m SourceHealthGate.
 * Phase 2: If >3 unrelated projects returned 404 in 5m, PAUSE ALL deletion verdicts (0 false deletions!).
 */
export async function checkDeletedArtifacts(params: {
  artifacts: ArtifactRowInput[];
  fetchTweetFn?: (tweetId: string, authorHandle: string, row: ArtifactRowInput) => Promise<TweetProbeResponse>;
  healthGate?: SourceHealthGate;
  db?: DbLike;
  minGapMs?: number;
  dryRun?: boolean;
  nowMs?: number;
}): Promise<ToolResult<DeletedArtifactsCheckData>> {
  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const gate = params.healthGate || defaultSourceHealthGate;
  const probeFn = params.fetchTweetFn || ((tid, author) => defaultFetchTweetStatus(tid, author));
  const gapMs = Math.max(0, params.minGapMs ?? 0);

  const probed: Array<{ row: ArtifactRowInput; outcome: 'alive' | 'deleted' | 'check_error' }> = [];
  for (let i = 0; i < params.artifacts.length; i++) {
    const row = params.artifacts[i]!;
    if (i > 0 && gapMs > 0) await sleep(gapMs);
    let res: TweetProbeResponse | null = null;
    let err: unknown = null;
    try {
      res = await probeFn(row.tweet_id, row.author_handle || row.project_handle, row);
    } catch (e) {
      err = e;
    }
    const outcome = classifyTweetCheckResult(res, err);
    if (outcome === 'deleted') {
      gate.record404(row.project_handle, nowMs);
    }
    probed.push({ row, outcome });
  }

  const gateStatus = gate.getStatus(nowMs);
  let alive = 0;
  let deleted = 0;
  let checkErrors = 0;
  const deletedItems: Array<TweetArtifactRecord & { detected_deleted_at: string }> = [];
  const deferred404Items: Array<{ tweet_id: string; project_handle: string }> = [];

  for (let i = 0; i < probed.length; i += 1) {
    const { row, outcome } = probed[i]!;
    if (outcome === 'alive') {
      alive++;
      if (!params.dryRun && params.db) {
        try {
          params.db.prepare(`UPDATE tracked_tweet_artifacts SET last_checked_at = ? WHERE tweet_id = ?`).run(nowIso, row.tweet_id);
        } catch {}
      }
    } else if (outcome === 'check_error') {
      checkErrors++;
    } else if (gateStatus.tripped) {
      // C1: Source health gate tripped -> pause deletion verdict, zero false deletions!
      checkErrors++;
      deferred404Items.push({ tweet_id: row.tweet_id, project_handle: normHandle(row.project_handle) });
    } else {
      deleted++;
      deletedItems.push({
        tweet_id: row.tweet_id,
        project_handle: normHandle(row.project_handle),
        author_handle: normHandle(row.author_handle || row.project_handle),
        kind: (row.kind === 'ca' || row.kind === 'launch_url' ? row.kind : 'announcement'),
        text_excerpt: row.text_excerpt || '',
        extracted_cas: safeJsonParse<string[]>(row.extracted_cas_json, []),
        extracted_urls: safeJsonParse<string[]>(row.extracted_urls_json, []),
        captured_at: row.captured_at || '',
        detected_deleted_at: nowIso,
      });
      if (!params.dryRun && params.db) {
        try {
          params.db
            .prepare(`UPDATE tracked_tweet_artifacts SET status = 'deleted', last_checked_at = ?, detected_deleted_at = ? WHERE tweet_id = ?`)
            .run(nowIso, nowIso, row.tweet_id);
        } catch {}
      }
    }
    if (!params.dryRun && params.db && i + 1 < probed.length) {
      await new Promise<void>((r) => setImmediate(r));
    }
  }

  if (gateStatus.tripped && !params.dryRun && params.db) {
    try {
      params.db
        .prepare(
          `INSERT INTO agent_issues (id, severity, source_role, category, project_handle, chain_slug, title, detail_json, status, created_at)
           VALUES (?, 'error', 'chief', 'source_health_gate', '', '', ?, ?, 'open', ?)`
        )
        .run(
          `src-health-${nowMs}`,
          `Upstream X source health gate tripped (${gateStatus.distinctCount} unrelated 404s in 5m)`,
          JSON.stringify({ distinctCount: gateStatus.distinctCount, deferredCount: deferred404Items.length }),
          nowIso
        );
    } catch {}
  }

  return okResult(
    {
      checked: probed.length,
      alive,
      deleted,
      checkErrors,
      pausedByHealthGate: gateStatus.tripped,
      distinct404ProjectsInWindow: gateStatus.distinctCount,
      deletedItems,
      deferred404Items,
    },
    [
      createEvidenceRef({
        source_type: 'x_tweet',
        source_url: 'https://x.com',
        tool_name: 'deleted_artifacts_check',
        fetched_at: nowIso,
        excerpt: `checked=${probed.length}, deleted=${deleted}, healthGateTripped=${gateStatus.tripped}`,
      }),
    ]
  );
}
