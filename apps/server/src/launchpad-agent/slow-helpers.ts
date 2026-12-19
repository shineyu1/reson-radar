/**
 * Low-level HTTP, BSC storage/eth_call, GitHub org repo listing,
 * X full-text tweet fetching (fxtwitter + Snowflake timestamp),
 * Binance Web3 public Social Tracker feed, and frontend JS/route extraction helpers.
 */

import { BSC_READ_RPCS } from './manifests.js';

export const GEO_BLOCK_RE = /due to your current location|not available in your|attention required!\s*\|\s*cloudflare|cf-error-details/i;
export const ADDR_RE = /0x[a-fA-F0-9]{40}/g;

const TWITTER_EPOCH_MS = 1288834974657n;

export function decodeTwitterSnowflakeMs(tweetId: string): number | null {
  const clean = String(tweetId || '').trim();
  if (!/^\d{15,22}$/.test(clean)) return null;
  try {
    return Number((BigInt(clean) >> 22n) + TWITTER_EPOCH_MS);
  } catch {
    return null;
  }
}

export async function fetchText(
  url: string,
  headers: Record<string, string> = {},
  timeoutMs = 8000,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetchFn(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ResonAgent/2.0', ...headers },
    });
    if (!r.ok) return null;
    return await r.text();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export interface GithubFetchResult {
  ok: boolean;
  status: number;
  notModified: boolean;
  text: string | null;
  error?: string;
  rateLimitReset?: string;
  cooldownActive?: boolean;
}

const githubEtagCache = new Map<string, { etag: string; text: string }>();
const GITHUB_DEFAULT_COOLDOWN_MS = 15 * 60_000;
const GITHUB_MAX_COOLDOWN_MS = 60 * 60_000;
let githubCooldownUntilMs = 0;

export function clearGithubEtagCache(): void {
  githubEtagCache.clear();
}

export function resetGithubCooldown(): void {
  githubCooldownUntilMs = 0;
}

export function getGithubCooldownUntilMs(): number {
  return githubCooldownUntilMs;
}

function computeGithubCooldownEnd(resetRaw: string | null | undefined, nowMs: number): number {
  if (resetRaw && /^\d+$/.test(resetRaw)) {
    const resetMs = Number(resetRaw) * 1000;
    if (resetMs > nowMs) return Math.min(nowMs + GITHUB_MAX_COOLDOWN_MS, resetMs);
  }
  return nowMs + GITHUB_DEFAULT_COOLDOWN_MS;
}

export async function fetchGithubApi(
  url: string,
  opts: { githubToken?: string; fetchFn?: typeof globalThis.fetch; timeoutMs?: number; nowMs?: number } = {}
): Promise<GithubFetchResult> {
  const nowMs = opts.nowMs ?? Date.now();
  if (nowMs < githubCooldownUntilMs) {
    return {
      ok: false,
      status: 429,
      notModified: false,
      text: null,
      error: 'github_cooldown',
      rateLimitReset: new Date(githubCooldownUntilMs).toISOString(),
      cooldownActive: true,
    };
  }

  const fetchImpl = opts.fetchFn ?? globalThis.fetch;
  const cached = githubEtagCache.get(url);
  const token = (opts.githubToken ?? process.env.GITHUB_TOKEN ?? '').trim();
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) ResonAgent/2.0',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (cached?.etag) headers['If-None-Match'] = cached.etag;

  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 8000);
  try {
    const r = await fetchImpl(url, { signal: ctrl.signal, headers });
    const remainingRaw = r.headers?.get?.('x-ratelimit-remaining');
    const resetRaw = r.headers?.get?.('x-ratelimit-reset');
    if (r.status === 403 || r.status === 429 || remainingRaw === '0') {
      const endMs = computeGithubCooldownEnd(resetRaw, nowMs);
      githubCooldownUntilMs = Math.max(githubCooldownUntilMs, endMs);
    }
    if (r.status === 304) {
      return { ok: true, status: 304, notModified: true, text: cached?.text ?? null };
    }
    if (!r.ok) {
      const resetIso =
        githubCooldownUntilMs > nowMs
          ? new Date(githubCooldownUntilMs).toISOString()
          : resetRaw && /^\d+$/.test(resetRaw)
            ? new Date(Number(resetRaw) * 1000).toISOString()
            : undefined;
      return { ok: false, status: r.status, notModified: false, text: null, error: `HTTP ${r.status}`, rateLimitReset: resetIso };
    }
    const text = await r.text();
    const etag = r.headers?.get?.('etag')?.trim() || '';
    if (etag) githubEtagCache.set(url, { etag, text });
    return { ok: true, status: r.status, notModified: false, text };
  } catch (err) {
    return { ok: false, status: 0, notModified: false, text: null, error: (err as Error).message || 'network_error' };
  } finally {
    clearTimeout(t);
  }
}

export async function readStorage(
  address: string,
  slot: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<string | null> {
  for (const rpc of BSC_READ_RPCS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    try {
      const r = await fetchFn(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getStorageAt', params: [address, slot, 'latest'] }),
      });
      if (!r.ok) continue;
      const j = (await r.json()) as { result?: string };
      if (j.result && /^0x[0-9a-fA-F]{64}$/.test(j.result)) {
        return `0x${j.result.slice(-40).toLowerCase()}`;
      }
    } catch { continue; } finally { clearTimeout(t); }
  }
  return null;
}

export async function callContractView(
  address: string,
  data: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<string | null> {
  for (const rpc of BSC_READ_RPCS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    try {
      const r = await fetchFn(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: address, data }, 'latest'] }),
      });
      if (!r.ok) continue;
      const j = (await r.json()) as { result?: string; error?: unknown };
      if (!j.error && j.result && j.result.startsWith('0x') && j.result.length > 2) {
        return j.result;
      }
    } catch { continue; } finally { clearTimeout(t); }
  }
  return null;
}

export function decodeUint256Array(hexResult: string): string[] {
  const clean = hexResult.replace(/^0x/, '');
  if (clean.length < 128) return [];
  const offsetBytes = Number(BigInt(`0x${clean.slice(0, 64)}`));
  const lenStart = offsetBytes * 2;
  if (lenStart + 64 > clean.length) return [];
  const len = Number(BigInt(`0x${clean.slice(lenStart, lenStart + 64)}`));
  if (!Number.isFinite(len) || len <= 0 || len > 500) return [];
  const out: string[] = [];
  for (let i = 0; i < len; i++) {
    const start = lenStart + 64 + i * 64;
    if (start + 64 > clean.length) break;
    out.push(BigInt(`0x${clean.slice(start, start + 64)}`).toString());
  }
  return out;
}

export interface GithubOrgReposResult {
  ok: boolean;
  notModified: boolean;
  repos: Array<{ fullName: string; createdAt: string; pushedAt: string; description: string }>;
  error?: string;
  rateLimitReset?: string;
}

export async function fetchGithubOrgRepos(
  org: string,
  opts: { githubToken?: string; fetchFn?: typeof globalThis.fetch } = {}
): Promise<GithubOrgReposResult> {
  const res = await fetchGithubApi(
    `https://api.github.com/users/${encodeURIComponent(org)}/repos?sort=created&per_page=15`,
    opts
  );
  if (!res.ok) {
    return { ok: false, notModified: false, repos: [], error: res.error, rateLimitReset: res.rateLimitReset };
  }
  if (res.notModified && !res.text) {
    return { ok: true, notModified: true, repos: [] };
  }
  try {
    const arr = JSON.parse(res.text || '[]') as Array<Record<string, unknown>>;
    if (!Array.isArray(arr)) return { ok: false, notModified: false, repos: [], error: 'invalid_json' };
    const repos = arr
      .map((r) => ({
        fullName: String(r.full_name || ''),
        createdAt: String(r.created_at || ''),
        pushedAt: String(r.pushed_at || ''),
        description: String(r.description || '').slice(0, 140),
      }))
      .filter((r) => Boolean(r.fullName));
    return { ok: true, notModified: res.notModified, repos };
  } catch {
    return { ok: false, notModified: false, repos: [], error: 'parse_error' };
  }
}

export async function fetchLatestTweetsFullText(
  handle: string,
  limit = 6,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
): Promise<Array<{ id: string; text: string; createdAt: string; createdAtMs: number; url: string }>> {
  const h = handle.replace(/^@/, '').trim();
  const url = `https://api.fxtwitter.com/2/profile/${encodeURIComponent(h)}/statuses`;
  let fx = await fetchText(url, { Accept: 'application/json' }, 8000, fetchFn);
  if (!fx) fx = await fetchText(url, { Accept: 'application/json' }, 8000, fetchFn);
  if (!fx) return [];
  try {
    const j = JSON.parse(fx) as { results?: Array<Record<string, unknown>> };
    if (!Array.isArray(j.results) || j.results.length === 0) return [];
    return j.results
      .filter((t) => {
        if (t.reposted_by || t.retweeted_status || t.is_retweet) return false;
        const rawText = String(t.text || '').trim();
        return !/^RT\s+@/i.test(rawText);
      })
      .slice(0, limit)
      .map((t) => {
        const id = String(t.id || '').trim();
        const q = t.quote as Record<string, unknown> | undefined;
        const qText = q?.text ? `\n[引用 @${String((q.author as Record<string, unknown>)?.screen_name || '')}]: ${String(q.text)}` : '';
        const createdAt = String(t.created_at || '');
        const parsedMs = createdAt ? Date.parse(createdAt) : 0;
        const createdAtMs = decodeTwitterSnowflakeMs(id) ?? (Number.isFinite(parsedMs) ? parsedMs : 0);
        return {
          id,
          text: `${String(t.text || '').trim()}${qText}`.trim(),
          createdAt,
          createdAtMs,
          url: String(t.url || `https://x.com/${h}/status/${id}`),
        };
      })
      .filter((x) => x.id && x.text);
  } catch {
    return [];
  }
}

export interface BinanceWeb3TweetItem {
  id: string;
  handle: string;
  eventType: string;
  eventTimeMs: number;
  text: string;
  textZh: string;
  url: string;
}

export async function fetchBinanceWeb3TwitterEvents(total = 120): Promise<BinanceWeb3TweetItem[]> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);
  try {
    const res = await fetch('https://web3.binance.com/bapi/defi/v3/public/wallet-direct/tracker/twitter/event/list', {
      method: 'POST',
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
        'Content-Type': 'application/json',
        Origin: 'https://web3.binance.com',
        Referer: 'https://web3.binance.com/zh-CN/trackers',
        clienttype: 'web',
        clientversion: '1.2.0',
      },
      body: JSON.stringify({
        scenarioTag: 'Crypto',
        postEventTypeList: ['tweet', 'quote', 'retweet'],
        translateOn: 1,
        total,
      }),
    });
    if (!res.ok) return [];
    const j = (await res.json()) as { code?: string; data?: Array<Record<string, unknown>> };
    if (j.code !== '000000' || !Array.isArray(j.data)) return [];
    const out: BinanceWeb3TweetItem[] = [];
    for (const row of j.data) {
      const id = String(row.tweetId || '').trim();
      const user = row.user as Record<string, unknown> | undefined;
      const handle = String(user?.handle || '').toLowerCase().trim();
      const text = String(row.contentNew || row.content || '').trim();
      if (!id || !handle || !text) continue;
      const evSec = Number(row.eventTime || 0);
      const eventTimeMs = (evSec > 0 ? evSec * 1000 : 0) || decodeTwitterSnowflakeMs(id) || 0;
      out.push({
        id,
        handle,
        eventType: String(row.eventType || 'tweet').toLowerCase(),
        eventTimeMs,
        text,
        textZh: String(row.translatedContent || row.translateContent || '').trim(),
        url: `https://x.com/${handle}/status/${id}`,
      });
    }
    return out;
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

export function extractModeRoutes(html: string): string[] {
  if (!html || GEO_BLOCK_RE.test(html)) return [];
  const routes = new Set<string>();
  const re = /["'](\/(?:presale|fair|vault|rwa|auction|buylots|bake4|openfour|arena|pregate|weekly|launch|mode|v[2-9])(?:[-_][a-zA-Z0-9_-]+)*(?:\/[a-zA-Z0-9_\-[\]]+)*)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const r = m[1].toLowerCase();
    if (!/\.(js|css|png|jpg|svg|webp|ico|woff2?|json)$/i.test(r)) routes.add(r);
  }
  return [...routes].sort();
}

export function extractJsContractsWithLabels(jsText: string): Array<{ address: string; label: string }> {
  const seen = new Set<string>();
  const out: Array<{ address: string; label: string }> = [];
  let m: RegExpExecArray | null;
  const re = new RegExp(ADDR_RE.source, 'g');
  while ((m = re.exec(jsText)) !== null) {
    const addr = m[0].toLowerCase();
    if (addr === '0x0000000000000000000000000000000000000000' || addr.endsWith('dead') || seen.has(addr)) continue;
    seen.add(addr);
    const before = jsText.slice(Math.max(0, m.index - 45), m.index);
    const lbl = before.match(/([A-Za-z_][A-Za-z0-9_]{2,30})\s*[:=]\s*["'`]?$/)?.[1] || 'contract';
    out.push({ address: addr, label: lbl });
  }
  return out.sort((a, b) => a.address.localeCompare(b.address));
}
