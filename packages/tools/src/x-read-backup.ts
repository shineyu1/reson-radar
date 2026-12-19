/**
 * Reson V3 — Two-Layer Login-Free X Tweet/Timeline Read Backup (`x-read-backup.ts`, <= 290 lines).
 * Used ONLY as fallback when primary `fxtwitter` fails for tweet/timeline reads.
 * NEVER replaces X Following Delta, NEVER uses paid X API, NEVER uses cookies,
 * NEVER uses Tor, and NEVER attempts to bypass PoW / Anti-bot / CAPTCHA challenges.
 *
 * Layer 1: `api.vxtwitter.com` (single tweet) + `syndication.twitter.com` (public profile timeline).
 * Layer 2: Curated public Nitter instances with live health probing (auto-rejects 403/5xx/challenge).
 */

import { normalizeIsoTimestampOrEmpty } from '@reson/core';
import { normHandle, type FetchFn } from './types.js';
import type { XTweetRecord } from './x-fetcher-helpers.js';
import { isSyndicationCoolingDown, markSyndicationCooldown } from './x-fetcher-shared.js';

export type XReadBackupProvider = 'vxtwitter' | 'syndication' | 'nitter';
export const DEFAULT_NITTER_NEGATIVE_COOLDOWN_MS = 20 * 60_000;
export const DEFAULT_SYNDICATION_COOLDOWN_MS = 10 * 60_000;

export const DEFAULT_PUBLIC_NITTER_INSTANCES: readonly string[] = Object.freeze([
  'https://xcancel.com',
  'https://nitter.poast.org',
  'https://nitter.privacyredirect.com',
  'https://nitter.tiekoetter.com',
  'https://nitter.space',
  'https://lightbrd.com',
]);

const ANTI_BOT_OR_CHALLENGE_RE =
  /just a moment|cf-browser-verification|captcha|anubis|proof[- ]of[- ]work|verifying you are human|challenge-platform|rate limit exceeded|instance has been rate limited/i;

export interface NitterInstanceHealth {
  baseUrl: string;
  healthy: boolean;
  status: number;
  reason: string;
  checkedAt: string;
  latencyMs: number;
  cooldownUntilMs?: number;
}

export interface BackupReadResult {
  ok: boolean;
  provider: XReadBackupProvider | null;
  tweets: XTweetRecord[];
  reason: string;
  attempted: string[];
}

function makeEmptyTweet(partial: Partial<XTweetRecord> & { id: string; author: string; text: string }): XTweetRecord {
  const author = normHandle(partial.author);
  return {
    id: partial.id,
    url: partial.url || (author && partial.id ? `https://x.com/${author}/status/${partial.id}` : ''),
    author,
    isOwn: partial.isOwn ?? true,
    isPinned: Boolean(partial.isPinned),
    replyingTo: partial.replyingTo || '',
    replySettings: 'everyone',
    isRepliesLocked: false,
    text: partial.text,
    createdAt: partial.createdAt || '',
    likes: Number(partial.likes || 0),
    retweets: Number(partial.retweets || 0),
    urls: partial.urls ?? [],
    photos: [],
    photoUrls: [],
    hasPhotos: false,
    mediaAltTexts: [],
    rejectedVideoCount: 0,
    quote: null,
  };
}

function decodeHtmlEntities(raw: string): string {
  return String(raw || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Layer 1A: `api.vxtwitter.com` single-tweet JSON read (login-free, key-free).
 */
export async function fetchTweetViaVxTwitter(
  handle: string,
  tweetId: string,
  fetchFn: FetchFn = fetch,
  timeoutMs = 10_000,
): Promise<{ ok: boolean; tweet: XTweetRecord | null; status: number; reason: string }> {
  const h = normHandle(handle);
  const tid = String(tweetId || '').trim();
  if (!h || !tid) return { ok: false, tweet: null, status: 0, reason: 'invalid_args' };
  const url = `https://api.vxtwitter.com/${encodeURIComponent(h)}/status/${encodeURIComponent(tid)}`;
  try {
    const res = await fetchFn(url, {
      headers: { 'user-agent': 'Reson-Reader/3.0', accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, tweet: null, status: res.status, reason: `http_${res.status}` };
    const body = (await res.json()) as Record<string, unknown>;
    const text = String(body.text || '').trim();
    if (!text) return { ok: false, tweet: null, status: res.status, reason: 'empty_text' };
    const author = normHandle(body.user_screen_name ?? h) || h;
    const tweet = makeEmptyTweet({
      id: String(body.tweetID || tid),
      author,
      isOwn: author === h,
      text,
      createdAt: normalizeIsoTimestampOrEmpty(body.date, String(body.date || '')),
      likes: Number(body.likes || 0),
      retweets: Number(body.retweets || 0),
      url: String(body.tweetURL || `https://x.com/${author}/status/${tid}`),
    });
    return { ok: true, tweet, status: res.status, reason: '' };
  } catch (err) {
    return { ok: false, tweet: null, status: 0, reason: `network:${String((err as Error)?.message || err)}` };
  }
}

/**
 * Layer 1B: Public `syndication.twitter.com` profile timeline (`__NEXT_DATA__`, login-free, key-free).
 */
export async function fetchProfileTweetsViaSyndication(
  handle: string,
  limit = 15,
  fetchFn: FetchFn = fetch,
  timeoutMs = 12_000,
): Promise<{ ok: boolean; tweets: XTweetRecord[]; status: number; reason: string }> {
  const h = normHandle(handle);
  if (!h) return { ok: false, tweets: [], status: 0, reason: 'invalid_handle' };
  const url = `https://syndication.twitter.com/srv/timeline-profile/screen-name/${encodeURIComponent(h)}`;
  try {
    const res = await fetchFn(url, {
      headers: { 'user-agent': 'Mozilla/5.0 (compatible; Reson/3.0)', accept: 'text/html,application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, tweets: [], status: res.status, reason: `http_${res.status}` };
    const html = await res.text();
    if (ANTI_BOT_OR_CHALLENGE_RE.test(html)) {
      return { ok: false, tweets: [], status: res.status, reason: 'challenge_blocked' };
    }
    const m = html.match(/<script[^>]+id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/i);
    if (!m?.[1]) return { ok: false, tweets: [], status: res.status, reason: 'no_next_data' };
    const parsed = JSON.parse(m[1]) as {
      props?: { pageProps?: { timeline?: { entries?: Array<{ content?: { tweet?: Record<string, unknown> } }> } } };
    };
    const entries = parsed?.props?.pageProps?.timeline?.entries ?? [];
    const tweets: XTweetRecord[] = [];
    for (const entry of entries) {
      const tw = entry?.content?.tweet;
      if (!tw) continue;
      const id = String(tw.id_str || tw.id || '').trim();
      const text = String(tw.full_text || tw.text || '').trim();
      if (!id || !text) continue;
      const userObj = (tw.user ?? {}) as Record<string, unknown>;
      const author = normHandle(userObj.screen_name ?? h) || h;
      tweets.push(
        makeEmptyTweet({
          id,
          author,
          isOwn: author === h,
          text,
          createdAt: normalizeIsoTimestampOrEmpty(tw.created_at, String(tw.created_at || '')),
          likes: Number(tw.favorite_count || 0),
          retweets: Number(tw.retweet_count || 0),
        }),
      );
      if (tweets.length >= limit) break;
    }
    if (tweets.length === 0) return { ok: false, tweets: [], status: res.status, reason: 'empty_timeline' };
    return { ok: true, tweets, status: res.status, reason: '' };
  } catch (err) {
    return { ok: false, tweets: [], status: 0, reason: `network:${String((err as Error)?.message || err)}` };
  }
}

export function parseNitterRssTweets(xml: string, fallbackHandle: string, limit = 15): XTweetRecord[] {
  const tweets: XTweetRecord[] = [];
  const itemRe = /<item>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRe.exec(xml)) !== null) {
    const block = match[1] || '';
    const link = (block.match(/<link>([^<]+)<\/link>/i)?.[1] || '').trim();
    const idMatch = link.match(/\/status\/(\d{6,})/);
    const id = idMatch?.[1] || '';
    const titleRaw = block.match(/<title>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/title>/i)?.[1] || '';
    const descRaw = block.match(/<description>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/description>/i)?.[1] || '';
    const pubDate = (block.match(/<pubDate>([^<]+)<\/pubDate>/i)?.[1] || '').trim();
    const creator = normHandle(block.match(/<dc:creator>(?:<!\[CDATA\[)?([^<\]]+)/i)?.[1] || fallbackHandle);
    const text = decodeHtmlEntities(descRaw || titleRaw);
    if (!id || !text) continue;
    tweets.push(
      makeEmptyTweet({
        id,
        author: creator || normHandle(fallbackHandle),
        isOwn: creator === normHandle(fallbackHandle),
        text,
        createdAt: normalizeIsoTimestampOrEmpty(pubDate, pubDate),
      }),
    );
    if (tweets.length >= limit) break;
  }
  return tweets;
}

/**
 * Layer 2: Public Nitter Instance Health Pool (zero Tor, zero anti-bot/PoW/CAPTCHA bypass).
 */
export class NitterHealthPool {
  private instances: string[];
  private health = new Map<string, NitterInstanceHealth>();
  private fetchFn: FetchFn;
  private timeoutMs: number;
  private cooldownMs: number;
  private nowFn: () => number;

  constructor(opts: { instances?: readonly string[]; fetchFn?: FetchFn; timeoutMs?: number; cooldownMs?: number; nowFn?: () => number } = {}) {
    this.instances = (opts.instances?.length ? [...opts.instances] : [...DEFAULT_PUBLIC_NITTER_INSTANCES])
      .map((u) => String(u || '').trim().replace(/\/+$/, ''))
      .filter(Boolean);
    this.fetchFn = opts.fetchFn || fetch;
    this.timeoutMs = opts.timeoutMs ?? 6_000;
    this.cooldownMs = opts.cooldownMs ?? DEFAULT_NITTER_NEGATIVE_COOLDOWN_MS;
    this.nowFn = opts.nowFn || (() => Date.now());
  }

  getHealthSnapshot(): NitterInstanceHealth[] {
    return this.instances.map((baseUrl) => this.health.get(baseUrl) ?? {
      baseUrl,
      healthy: false,
      status: 0,
      reason: 'unprobed',
      checkedAt: '',
      latencyMs: 0,
    });
  }

  async probeInstances(probeHandle = 'solana'): Promise<NitterInstanceHealth[]> {
    const results: NitterInstanceHealth[] = [];
    for (const baseUrl of this.instances) {
      const t0 = this.nowFn();
      const checkedAt = new Date(t0).toISOString();
      try {
        const res = await this.fetchFn(`${baseUrl}/${encodeURIComponent(probeHandle)}/rss`, {
          headers: { 'user-agent': 'Reson-Reader/3.0', accept: 'application/rss+xml,application/xml,text/xml' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        const latencyMs = Math.max(0, this.nowFn() - t0);
        const isChallenge = res.status === 403 || res.status === 429 || res.status >= 500 || ANTI_BOT_OR_CHALLENGE_RE.test(text);
        const isRss = res.ok && !isChallenge && /<rss\b|<item>/i.test(text);
        const entry: NitterInstanceHealth = {
          baseUrl,
          healthy: isRss,
          status: res.status,
          reason: isRss ? 'ok' : isChallenge ? 'challenge_or_blocked' : `non_rss_http_${res.status}`,
          checkedAt,
          latencyMs,
          cooldownUntilMs: isRss ? 0 : t0 + this.cooldownMs,
        };
        this.health.set(baseUrl, entry);
        results.push(entry);
      } catch (err) {
        const entry: NitterInstanceHealth = {
          baseUrl,
          healthy: false,
          status: 0,
          reason: `network:${String((err as Error)?.message || err).slice(0, 80)}`,
          checkedAt,
          latencyMs: Math.max(0, this.nowFn() - t0),
          cooldownUntilMs: t0 + this.cooldownMs,
        };
        this.health.set(baseUrl, entry);
        results.push(entry);
      }
    }
    return results;
  }

  getHealthyBaseUrls(nowMs = this.nowFn()): string[] {
    const healthy = this.instances.filter((u) => this.health.get(u)?.healthy);
    if (healthy.length > 0) return healthy;
    // Only return unprobed or cooldown-expired instances; NEVER stall on cooling-down dead nodes!
    return this.instances.filter((u) => {
      const h = this.health.get(u);
      return !h || (h.cooldownUntilMs ?? 0) <= nowMs;
    });
  }

  async fetchUserTweets(handle: string, limit = 15): Promise<{ ok: boolean; tweets: XTweetRecord[]; baseUrl: string | null; reason: string }> {
    const h = normHandle(handle);
    if (!h) return { ok: false, tweets: [], baseUrl: null, reason: 'invalid_handle' };
    const now = this.nowFn();
    const candidates = this.getHealthyBaseUrls(now);
    if (candidates.length === 0) {
      return { ok: false, tweets: [], baseUrl: null, reason: 'all_instances_cooling_down' };
    }
    let lastReason = 'no_instances';
    for (const baseUrl of candidates) {
      try {
        const res = await this.fetchFn(`${baseUrl}/${encodeURIComponent(h)}/rss`, {
          headers: { 'user-agent': 'Reson-Reader/3.0', accept: 'application/rss+xml,application/xml,text/xml' },
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        const text = await res.text();
        if (!res.ok || res.status === 403 || res.status === 429 || res.status >= 500 || ANTI_BOT_OR_CHALLENGE_RE.test(text)) {
          lastReason = `blocked_http_${res.status}`;
          this.health.set(baseUrl, {
            baseUrl, healthy: false, status: res.status, reason: lastReason,
            checkedAt: new Date(this.nowFn()).toISOString(), latencyMs: 0,
            cooldownUntilMs: this.nowFn() + this.cooldownMs,
          });
          continue;
        }
        const tweets = parseNitterRssTweets(text, h, limit);
        if (tweets.length > 0) {
          this.health.set(baseUrl, {
            baseUrl, healthy: true, status: res.status, reason: 'ok',
            checkedAt: new Date(this.nowFn()).toISOString(), latencyMs: 0, cooldownUntilMs: 0,
          });
          return { ok: true, tweets, baseUrl, reason: '' };
        }
        lastReason = 'empty_rss';
      } catch (err) {
        lastReason = `network:${String((err as Error)?.message || err).slice(0, 60)}`;
        this.health.set(baseUrl, {
          baseUrl, healthy: false, status: 0, reason: lastReason,
          checkedAt: new Date(this.nowFn()).toISOString(), latencyMs: 0,
          cooldownUntilMs: this.nowFn() + this.cooldownMs,
        });
      }
    }
    return { ok: false, tweets: [], baseUrl: null, reason: lastReason };
  }
}

/**
 * Unified 2-layer login-free fallback chain for timeline reads:
 * Layer 1 (`syndication.twitter.com`) -> Layer 2 (`NitterHealthPool`).
 */
export async function fetchUserTweetsWithBackupChain(
  handle: string,
  limit: number,
  opts: { fetchFn?: FetchFn; nitterPool?: NitterHealthPool; timeoutMs?: number; nowFn?: () => number; useSharedCooldown?: boolean } = {},
): Promise<BackupReadResult> {
  const fetchFn = opts.fetchFn || fetch;
  const timeoutMs = opts.timeoutMs ?? 6_000;
  const nowMs = (opts.nowFn ?? Date.now)();
  const useShared = opts.useSharedCooldown ?? !opts.fetchFn;
  const attempted: string[] = [];

  let synReason = 'cooling_down';
  if (!useShared || !isSyndicationCoolingDown(nowMs)) {
    attempted.push('syndication');
    const syn = await fetchProfileTweetsViaSyndication(handle, limit, fetchFn, timeoutMs);
    if (syn.ok && syn.tweets.length > 0) {
      return { ok: true, provider: 'syndication', tweets: syn.tweets, reason: '', attempted };
    }
    synReason = syn.reason;
    if (useShared && (syn.status === 429 || syn.reason === 'http_429' || syn.reason === 'challenge_blocked')) {
      markSyndicationCooldown(nowMs, DEFAULT_SYNDICATION_COOLDOWN_MS);
    }
  }

  attempted.push('nitter');
  const pool = opts.nitterPool ?? new NitterHealthPool({ fetchFn, timeoutMs, nowFn: opts.nowFn });
  const nit = await pool.fetchUserTweets(handle, limit);
  if (nit.ok && nit.tweets.length > 0) {
    return { ok: true, provider: 'nitter', tweets: nit.tweets, reason: '', attempted };
  }

  return { ok: false, provider: null, tweets: [], reason: `syndication:${synReason};nitter:${nit.reason}`, attempted };
}
