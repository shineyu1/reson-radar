/**
 * Reson V3 — Login-Free / Key-Free Public Search Adapter for `launchpad_keyword_scout` (`<= 210` lines).
 * Uses ONLY public Nitter RSS search on live-probed healthy instances and public web search endpoints.
 * Strictly prohibits paid X APIs, login cookies, Tor, or any PoW / Anti-bot / CAPTCHA bypass.
 */

import {
  DEFAULT_PUBLIC_NITTER_INSTANCES,
  NitterHealthPool,
  parseNitterRssTweets,
  type FetchFn,
  type XTweetRecord,
} from '@reson/tools';

export interface PublicSearchProbeItem {
  provider: string;
  endpoint: string;
  ok: boolean;
  status: number;
  tweetsFound: number;
  reason: string;
  latencyMs: number;
}

export interface PublicSearchResult {
  ok: boolean;
  provider: string | null;
  tweets: XTweetRecord[];
  probes: PublicSearchProbeItem[];
}

const ANTI_BOT_RE =
  /just a moment|cf-browser-verification|captcha|anubis|proof[- ]of[- ]work|verifying you are human|challenge-platform|rate limit exceeded/i;

/**
 * Queries public Nitter RSS search endpoints across healthy instances without cookies, keys, or bypasses.
 */
export async function searchLaunchpadKeywordsPublic(
  query: string,
  opts: {
    instances?: readonly string[];
    fetchFn?: FetchFn;
    timeoutMs?: number;
    limit?: number;
    nowFn?: () => number;
  } = {},
): Promise<PublicSearchResult> {
  const fetchFn = opts.fetchFn || fetch;
  const timeoutMs = opts.timeoutMs ?? 8_000;
  const limit = Math.max(1, Math.min(30, opts.limit ?? 15));
  const nowFn = opts.nowFn || (() => Date.now());
  const instances = opts.instances?.length ? [...opts.instances] : [...DEFAULT_PUBLIC_NITTER_INSTANCES];
  const probes: PublicSearchProbeItem[] = [];

  for (const rawBase of instances) {
    const base = String(rawBase || '').trim().replace(/\/+$/, '');
    if (!base) continue;
    const url = `${base}/search/rss?f=tweets&q=${encodeURIComponent(query)}`;
    const t0 = nowFn();
    try {
      const res = await fetchFn(url, {
        headers: { 'user-agent': 'Reson-PublicScout/3.0', accept: 'application/rss+xml,application/xml,text/xml' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      const latencyMs = Math.max(0, nowFn() - t0);
      if (!res.ok || res.status === 403 || res.status === 429 || res.status >= 500 || ANTI_BOT_RE.test(text)) {
        probes.push({
          provider: 'nitter_search_rss',
          endpoint: base,
          ok: false,
          status: res.status,
          tweetsFound: 0,
          reason: ANTI_BOT_RE.test(text) ? 'challenge_or_blocked' : `http_${res.status}`,
          latencyMs,
        });
        continue;
      }
      const tweets = parseNitterRssTweets(text, '', limit);
      probes.push({
        provider: 'nitter_search_rss',
        endpoint: base,
        ok: tweets.length > 0,
        status: res.status,
        tweetsFound: tweets.length,
        reason: tweets.length > 0 ? 'ok' : 'empty_rss',
        latencyMs,
      });
      if (tweets.length > 0) {
        return { ok: true, provider: `nitter:${base}`, tweets, probes };
      }
    } catch (err) {
      probes.push({
        provider: 'nitter_search_rss',
        endpoint: base,
        ok: false,
        status: 0,
        tweetsFound: 0,
        reason: `network:${String((err as Error)?.message || err).slice(0, 80)}`,
        latencyMs: Math.max(0, nowFn() - t0),
      });
    }
  }

  return { ok: false, provider: null, tweets: [], probes };
}

/**
 * Full read-only probe across Nitter timeline health + Nitter public keyword search.
 */
export async function probePublicLaunchpadSearchHealth(opts: {
  instances?: readonly string[];
  query?: string;
  fetchFn?: FetchFn;
  timeoutMs?: number;
} = {}) {
  const pool = new NitterHealthPool({
    instances: opts.instances,
    fetchFn: opts.fetchFn,
    timeoutMs: opts.timeoutMs ?? 8_000,
  });
  const timelineHealth = await pool.probeInstances('solana');
  const healthyTimelineCount = timelineHealth.filter((x) => x.healthy).length;
  const searchQuery = opts.query || '"token launchpad" ".fun"';
  const searchResult = await searchLaunchpadKeywordsPublic(searchQuery, {
    instances: opts.instances,
    fetchFn: opts.fetchFn,
    timeoutMs: opts.timeoutMs ?? 8_000,
    limit: 10,
  });
  return {
    probedAt: new Date().toISOString(),
    instancesTotal: timelineHealth.length,
    healthyTimelineCount,
    timelineHealth,
    searchQuery,
    searchOk: searchResult.ok,
    searchProvider: searchResult.provider,
    searchTweetsFound: searchResult.tweets.length,
    searchProbes: searchResult.probes,
  };
}
