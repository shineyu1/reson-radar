import { normalizeIsoTimestampOrEmpty } from '@reson/core';
import { createEvidenceRef, errResult, normHandle, okResult, sleep, type FetchFn, type ToolResult } from './types.js';
import { ProxyPoolManager, createDefaultProxyFetchFactory } from './proxy-pool.js';
import { NitterHealthPool, fetchTweetViaVxTwitter, fetchUserTweetsWithBackupChain } from './x-read-backup.js';
import { fetchProfileViaVxTwitter } from './vxtwitter-profile.js';
import {
  getSharedFxCircuitState, getSharedNitterPool, getSharedProxyPool, resolveXFetcherEnvConfig,
  type SharedFxCircuitState,
} from './x-fetcher-shared.js';
import {
  evaluateEarlyFollowers, extractFxArticleText, extractPhotosOnlyMedia, extractReplyLockInfo,
  extractTweetUrls, isBareXArticleTweet, mergeArticleIntoTweetText, normalizeXUserRecord,
  sanitizeRepliesList, sanitizeReplyForSentiment, type XTweetRecord, type XUserProfile,
} from './x-fetcher-helpers.js';

export * from './proxy-pool.js';
export * from './x-fetcher-helpers.js';
export * from './x-fetcher-shared.js';

export interface XFetcherOptions {
  fxBase?: string;
  proxyPoolUrls?: string | string[];
  twitterApiIoKey?: string;
  env?: Record<string, string | undefined>;
  shared?: boolean;
  minGapMs?: number;
  timeoutMs?: number;
  fxFailureThreshold?: number;
  failoverCooldownMs?: number;
  fetchFn?: FetchFn;
  proxyFetchFactory?: (proxyUrl: string) => FetchFn;
  nowFn?: () => number;
}

interface RawJsonResult {
  ok: boolean;
  status: number;
  reason: string;
  body?: Record<string, unknown>;
}

export class XFetcher {
  private fxBase: string;
  private proxyPool: ProxyPoolManager;
  private twitterApiIoKey: string;
  private minGapMs: number;
  private timeoutMs: number;
  private fxFailureThreshold: number;
  private failoverCooldownMs: number;
  private fetchFn: FetchFn;
  private proxyFetchFactory?: (proxyUrl: string) => FetchFn;
  private nowFn: () => number;
  private nitterPool: NitterHealthPool;
  private fxCircuit: SharedFxCircuitState;
  private useSharedPools: boolean;
  private lastReqAt = 0;
  private throttleChain = Promise.resolve();
  private lastProviderUsed: 'fxtwitter' | 'twitterapi_io' | 'vxtwitter' | 'syndication' | 'nitter' = 'fxtwitter';

  constructor(opts: XFetcherOptions = {}) {
    const envCfg = resolveXFetcherEnvConfig(opts.env);
    this.fxBase = String(opts.fxBase || envCfg.fxBase).replace(/\/+$/, '');
    this.useSharedPools = opts.shared ?? !opts.fetchFn;
    const rawProxies = opts.proxyPoolUrls !== undefined ? opts.proxyPoolUrls : envCfg.proxyPoolUrls;
    this.proxyPool = this.useSharedPools ? getSharedProxyPool(rawProxies) : new ProxyPoolManager(rawProxies);
    this.twitterApiIoKey = String(opts.twitterApiIoKey ?? envCfg.twitterApiIoKey).trim();
    const rawGap = opts.minGapMs ?? 250;
    this.minGapMs = this.proxyPool.size() > 1 ? Math.max(40, Math.floor(rawGap / Math.min(8, this.proxyPool.size()))) : rawGap;
    this.timeoutMs = opts.timeoutMs ?? 12_000;
    this.fxFailureThreshold = Math.max(1, opts.fxFailureThreshold ?? 3);
    this.failoverCooldownMs = opts.failoverCooldownMs ?? 5 * 60_000;
    this.fetchFn = opts.fetchFn || fetch;
    this.proxyFetchFactory = opts.proxyFetchFactory ?? (!opts.fetchFn && this.proxyPool.size() > 0 ? createDefaultProxyFetchFactory() : undefined);
    this.nowFn = opts.nowFn || (() => Date.now());
    this.fxCircuit = this.useSharedPools ? getSharedFxCircuitState(this.fxBase) : { consecutiveFxFailures: 0, failoverUntilMs: 0 };
    this.nitterPool = this.useSharedPools
      ? getSharedNitterPool({ timeoutMs: Math.min(this.timeoutMs, 6_000) })
      : new NitterHealthPool({ fetchFn: this.fetchFn, timeoutMs: Math.min(this.timeoutMs, 6_000), nowFn: this.nowFn });
  }

  getHealth() {
    const now = this.nowFn();
    return {
      consecutiveFxFailures: this.fxCircuit.consecutiveFxFailures, failoverActive: this.fxCircuit.failoverUntilMs > now,
      failoverUntilIso: this.fxCircuit.failoverUntilMs > now ? new Date(this.fxCircuit.failoverUntilMs).toISOString() : null,
      hasTwitterApiIoKey: Boolean(this.twitterApiIoKey), lastProviderUsed: this.lastProviderUsed,
      proxyPoolSize: this.proxyPool.size(), proxies: this.proxyPool.getStatus(now),
      nitterHealthyCount: this.nitterPool.getHealthyBaseUrls(now).length,
    };
  }

  private async throttle(): Promise<void> {
    if (this.minGapMs <= 0) return;
    const run = async () => {
      const wait = this.minGapMs - (this.nowFn() - this.lastReqAt);
      if (wait > 0) await sleep(wait);
      this.lastReqAt = this.nowFn();
    };
    this.throttleChain = this.throttleChain.then(run, run);
    return this.throttleChain;
  }

  private isFailoverActive(): boolean {
    return Boolean(this.twitterApiIoKey) && this.fxCircuit.failoverUntilMs > this.nowFn();
  }

  private recordFxOutcome(ok: boolean, reason: string): void {
    if (ok) { this.fxCircuit.consecutiveFxFailures = 0; return; }
    if (reason === 'rate_limited' || reason === 'server_error' || reason === 'network') {
      this.fxCircuit.consecutiveFxFailures += 1;
      if (this.fxCircuit.consecutiveFxFailures >= this.fxFailureThreshold && this.twitterApiIoKey) {
        this.fxCircuit.failoverUntilMs = this.nowFn() + this.failoverCooldownMs;
      }
    }
  }

  private async getJson(url: string, headers: Record<string, string> = {}, maxRetries = 2): Promise<RawJsonResult> {
    for (let i = 0; i < maxRetries; i++) {
      await this.throttle();
      const proxyUrl = this.proxyPool.nextProxy(this.nowFn());
      const activeFetch = proxyUrl && this.proxyFetchFactory ? this.proxyFetchFactory(proxyUrl) : this.fetchFn;

      try {
        const res = await activeFetch(url, {
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
            accept: 'application/json',
            ...(proxyUrl ? { 'x-alpharadar-proxy': proxyUrl.replace(/\/\/[^@]+@/, '//***@') } : {}),
            ...headers,
          },
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (res.status === 404) {
          let body404: Record<string, unknown> | undefined;
          try { body404 = (await res.json()) as Record<string, unknown>; } catch { /* ignore */ }
          const isSuspended = String(body404?.reason || '').trim().toLowerCase() === 'suspended';
          if (!isSuspended && i < maxRetries - 1) {
            this.proxyPool.markFailure(proxyUrl, this.nowFn(), 15_000);
            if (this.minGapMs > 0) await sleep(Math.min(350, Math.max(50, this.minGapMs)));
            continue;
          }
          return { ok: false, status: 404, reason: isSuspended ? 'suspended' : 'not_found', body: body404 };
        }
        let body: Record<string, unknown> | undefined;
        if (res.ok) {
          try {
            body = (await res.json()) as Record<string, unknown>;
          } catch {
            return { ok: false, status: res.status, reason: 'bad_json' };
          }
        }
        const bodyCode = Number(body?.code ?? res.status);
        if (res.status === 429 || bodyCode === 429) {
          this.proxyPool.markFailure(proxyUrl, this.nowFn());
          if (i < maxRetries - 1) continue;
          return { ok: false, status: 429, reason: 'rate_limited' };
        }
        if (res.status >= 500 || bodyCode >= 500) {
          this.proxyPool.markFailure(proxyUrl, this.nowFn(), 30_000);
          if (i < maxRetries - 1) continue;
          return { ok: false, status: res.status || bodyCode, reason: 'server_error' };
        }
        if (!res.ok || !body) return { ok: false, status: res.status, reason: `http_${res.status}` };
        this.proxyPool.markSuccess(proxyUrl);
        return { ok: true, status: res.status, reason: '', body };
      } catch (err) {
        this.proxyPool.markFailure(proxyUrl, this.nowFn(), 30_000);
        if (i < maxRetries - 1) continue;
        return { ok: false, status: 0, reason: 'network', body: { detail: String((err as Error)?.message || err) } };
      }
    }
    return { ok: false, status: 0, reason: 'exhausted' };
  }

  private mapRawTweet(raw: Record<string, unknown>, ownerHandle: string): XTweetRecord {
    const authorObj = (raw.author ?? {}) as Record<string, unknown>;
    const authorSn = normHandle(authorObj.screen_name ?? authorObj.userName ?? ownerHandle);
    const media = extractPhotosOnlyMedia(raw);
    const lockInfo = extractReplyLockInfo(raw);
    const quoteRaw = raw.quote as Record<string, unknown> | undefined;
    const quoteMedia = quoteRaw ? extractPhotosOnlyMedia(quoteRaw) : null;
    const quoteAuthor = (quoteRaw?.author ?? {}) as Record<string, unknown>;

    return {
      id: String(raw.id || ''),
      url: String(raw.url || (authorSn && raw.id ? `https://x.com/${authorSn}/status/${raw.id}` : '')),
      author: authorSn,
      isOwn: authorSn === ownerHandle,
      isPinned: Boolean(raw.is_pinned || raw.pinned),
      replyingTo: normHandle(raw.replying_to ?? raw.in_reply_to_screen_name ?? ''),
      replySettings: lockInfo.replySettings,
      isRepliesLocked: lockInfo.isRepliesLocked,
      text: mergeArticleIntoTweetText(String(raw.text || ''), extractFxArticleText(raw.article)),
      createdAt: normalizeIsoTimestampOrEmpty(raw.created_at || raw.createdAt, String(raw.created_at || raw.createdAt || '')),
      likes: Number(raw.likes ?? raw.likeCount ?? 0) || 0,
      retweets: Number(raw.retweets ?? raw.retweetCount ?? 0) || 0,
      urls: extractTweetUrls(raw),
      photos: media.photos,
      photoUrls: media.photoUrls,
      hasPhotos: media.hasPhotos,
      mediaAltTexts: media.mediaAltTexts,
      rejectedVideoCount: media.rejectedVideoCount,
      quote: quoteRaw
        ? {
            id: String(quoteRaw.id || ''),
            author: normHandle(quoteAuthor.screen_name ?? quoteAuthor.userName),
            authorName: String(quoteAuthor.name || ''),
            authorBio: String(quoteAuthor.description || ''),
            authorWebsite: String((quoteAuthor.website as Record<string, unknown>)?.url || quoteAuthor.website || ''),
            authorAvatar: String(quoteAuthor.avatar_url || '').replace('_normal.', '_200x200.'),
            text: String(quoteRaw.text || ''),
            createdAt: normalizeIsoTimestampOrEmpty(quoteRaw.created_at || quoteRaw.createdAt, String(quoteRaw.created_at || quoteRaw.createdAt || '')),
            urls: extractTweetUrls(quoteRaw),
            photos: quoteMedia?.photos || [],
            photoUrls: quoteMedia?.photoUrls || [],
            mediaAltTexts: quoteMedia?.mediaAltTexts || [],
            rejectedVideoCount: quoteMedia?.rejectedVideoCount || 0,
          }
        : null,
    };
  }

  async fetchProfile(handle: string): Promise<ToolResult<{ profile: XUserProfile; provider: string }>> {
    const h = normHandle(handle);
    if (!h) return errResult('INVALID_HANDLE', 'Invalid X handle');

    const ev = (excerpt: string) => [createEvidenceRef({ source_type: 'x_profile', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_profile', excerpt })];
    const tryTwitterApiIo = async () => {
      if (!this.twitterApiIoKey) return errResult<{ profile: XUserProfile; provider: string }>('FXTWITTER_UNAVAILABLE', 'fxtwitter failed and TWITTERAPI_IO_KEY is not configured');
      const r = await this.getJson(`https://api.twitterapi.io/twitter/user/info?userName=${encodeURIComponent(h)}`, { 'x-api-key': this.twitterApiIoKey }, 2);
      const profile = normalizeXUserRecord(r.body?.data, h);
      if (!r.ok || !profile) return errResult('TWITTERAPI_IO_ERROR', `twitterapi_io fetchProfile failed: ${r.reason}`);
      this.lastProviderUsed = 'twitterapi_io';
      return okResult({ profile, provider: 'twitterapi_io' }, ev(profile.bio));
    };
    if (this.isFailoverActive()) return tryTwitterApiIo();
    const r = await this.getJson(`${this.fxBase}/${encodeURIComponent(h)}`, {}, 2);
    if (r.ok && r.body?.user) {
      this.recordFxOutcome(true, '');
      const profile = normalizeXUserRecord(r.body.user, h);
      if (profile) { this.lastProviderUsed = 'fxtwitter'; return okResult({ profile, provider: 'fxtwitter' }, ev(profile.bio)); }
    }

    let vxConfirmedNotFound = false;
    if (r.reason === 'not_found') {
      const vx = await fetchProfileViaVxTwitter(h, this.fetchFn, Math.min(this.timeoutMs, 10_000));
      if (vx.ok && vx.profile) {
        this.recordFxOutcome(true, ''); this.lastProviderUsed = 'vxtwitter';
        return okResult({ profile: vx.profile, provider: 'vxtwitter' }, [createEvidenceRef({ source_type: 'x_profile', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_profile', excerpt: vx.profile.bio })]);
      }
      vxConfirmedNotFound = vx.notFound;
      const st = await this.getJson(`${this.fxBase}/2/profile/${encodeURIComponent(h)}/statuses`, {}, 1);
      for (const raw of (Array.isArray(st.body?.results) ? (st.body.results as Array<Record<string, unknown>>) : [])) {
        const authorObj = (raw?.author ?? {}) as Record<string, unknown>;
        if (normHandle(authorObj.screen_name ?? authorObj.userName) !== h) continue;
        const profile = normalizeXUserRecord(authorObj, h);
        if (profile) {
          this.recordFxOutcome(true, ''); this.lastProviderUsed = 'fxtwitter';
          return okResult({ profile, provider: 'fxtwitter' }, [createEvidenceRef({ source_type: 'x_profile', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_profile', excerpt: profile.bio })]);
        }
      }
    }
    this.recordFxOutcome(false, r.reason);
    if (this.twitterApiIoKey && (r.reason === 'rate_limited' || r.reason === 'not_found' || r.reason === 'server_error')) return tryTwitterApiIo();
    if (r.reason === 'not_found' && !vxConfirmedNotFound) return errResult('FX_UNCONFIRMED_404', 'fxtwitter returned 404 but vxtwitter did not confirm not_found');
    return errResult(`FX_${r.reason.toUpperCase()}`, `fxtwitter fetchProfile failed: ${r.reason}${vxConfirmedNotFound ? ' (vxtwitter confirmed 404)' : ''}`);
  }

  async fetchUserTweets(
    handle: string,
    limit = 18
  ): Promise<ToolResult<{ profile: XUserProfile | null; tweets: XTweetRecord[]; provider: string }>> {
    const h = normHandle(handle);
    if (!h) return errResult('INVALID_HANDLE', 'Invalid X handle');

    const tryTwitterApiIo = async () => {
      if (!this.twitterApiIoKey) {
        return errResult<{ profile: XUserProfile | null; tweets: XTweetRecord[]; provider: string }>('FXTWITTER_UNAVAILABLE', 'fxtwitter failed and TWITTERAPI_IO_KEY is not configured');
      }
      const url = `https://api.twitterapi.io/twitter/user/last_tweets?userName=${encodeURIComponent(h)}`;
      const r = await this.getJson(url, { 'x-api-key': this.twitterApiIoKey }, 2);
      if (!r.ok) return errResult('TWITTERAPI_IO_ERROR', `twitterapi_io tweets failed: ${r.reason}`);
      const list = Array.isArray((r.body?.data as Record<string, unknown>)?.tweets)
        ? ((r.body?.data as Record<string, unknown>).tweets as Array<Record<string, unknown>>)
        : Array.isArray(r.body?.tweets)
          ? (r.body.tweets as Array<Record<string, unknown>>)
          : [];
      const tweets = list.slice(0, limit).map((t) => this.mapRawTweet(t, h));
      this.lastProviderUsed = 'twitterapi_io';
      return okResult({ profile: null, tweets, provider: 'twitterapi_io' }, [
        createEvidenceRef({ source_type: 'x_tweet', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_tweets', excerpt: `${tweets.length} tweets fetched via twitterapi_io` }),
      ]);
    };

    if (this.isFailoverActive()) return tryTwitterApiIo();

    const r = await this.getJson(`${this.fxBase}/2/profile/${encodeURIComponent(h)}/statuses`, {}, 2);
    if (!r.ok) {
      this.recordFxOutcome(false, r.reason);
      // V3 two-layer login-free read backup (Layer 1 syndication -> Layer 2 Nitter health pool)
      const backup = await fetchUserTweetsWithBackupChain(h, limit, { fetchFn: this.fetchFn, nitterPool: this.nitterPool, timeoutMs: Math.min(this.timeoutMs, 6_000), nowFn: this.nowFn, useSharedCooldown: this.useSharedPools });
      if (backup.ok && backup.provider && backup.tweets.length > 0) {
        this.lastProviderUsed = backup.provider;
        return okResult({ profile: null, tweets: backup.tweets, provider: backup.provider }, [
          createEvidenceRef({ source_type: 'x_tweet', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_tweets_backup', excerpt: `${backup.tweets.length} tweets via ${backup.provider}` }),
        ]);
      }
      if (this.twitterApiIoKey && (r.reason === 'rate_limited' || r.reason === 'not_found' || r.reason === 'server_error')) {
        return tryTwitterApiIo();
      }
      return errResult(`FX_${r.reason.toUpperCase()}`, `fxtwitter fetchUserTweets failed: ${r.reason} (backup: ${backup.reason})`);
    }

    this.recordFxOutcome(true, '');
    const results = Array.isArray(r.body?.results) ? (r.body.results as Array<Record<string, unknown>>) : [];
    let profile: XUserProfile | null = null;
    const tweets: XTweetRecord[] = [];
    for (const raw of results.slice(0, limit)) {
      const mapped = this.mapRawTweet(raw, h);
      if (!profile && mapped.isOwn && raw.author) profile = normalizeXUserRecord(raw.author, h);
      tweets.push(mapped);
    }
    await this.expandBareArticleTweets(h, tweets, 2);
    this.lastProviderUsed = 'fxtwitter';
    return okResult({ profile, tweets, provider: 'fxtwitter' }, [
      createEvidenceRef({ source_type: 'x_tweet', source_url: `https://x.com/${h}`, tool_name: 'x_fetch_tweets', excerpt: `${tweets.length} tweets fetched (photos-only, videos stripped)` }),
    ]);
  }

  private async expandBareArticleTweets(handle: string, tweets: XTweetRecord[], maxResolve = 2): Promise<void> {
    let resolved = 0;
    for (const tw of tweets) {
      if (resolved >= maxResolve) break;
      if (!tw.id || !isBareXArticleTweet(tw.text, tw.urls)) continue;
      resolved++;
      try {
        const author = normHandle(tw.author || handle) || handle;
        const r = await this.getJson(`${this.fxBase}/${encodeURIComponent(author)}/status/${encodeURIComponent(tw.id)}`, {}, 1);
        const tweetObj = r.body?.tweet as Record<string, unknown> | undefined;
        const articleText = extractFxArticleText(tweetObj?.article);
        if (articleText) tw.text = mergeArticleIntoTweetText(tw.text, articleText);
        else if (!r.ok) {
          const vx = await fetchTweetViaVxTwitter(author, tw.id, this.fetchFn, Math.min(this.timeoutMs, 8_000));
          if (vx.ok && vx.tweet?.text) { this.lastProviderUsed = 'vxtwitter'; tw.text = vx.tweet.text; }
        }
      } catch { /* best-effort */ }
    }
  }

  async fetchFollowing(handle: string, limit = 100): Promise<ToolResult<{ users: XUserProfile[]; provider: string }>> {
    const h = normHandle(handle);
    if (!h) return errResult('INVALID_HANDLE', 'Invalid X handle');
    const r = await this.getJson(`${this.fxBase}/2/profile/${encodeURIComponent(h)}/following`, {}, 3);
    if (!r.ok) { this.recordFxOutcome(false, r.reason); return errResult(`FX_${r.reason.toUpperCase()}`, `fetchFollowing failed: ${r.reason}`); }
    this.recordFxOutcome(true, '');
    const seen = new Set<string>();
    const users: XUserProfile[] = [];
    for (const u of (Array.isArray(r.body?.results) ? r.body.results : [])) {
      const norm = normalizeXUserRecord(u);
      if (!norm || norm.handle === h || seen.has(norm.handle)) continue;
      seen.add(norm.handle); users.push(norm);
      if (users.length >= limit) break;
    }
    return okResult({ users, provider: 'fxtwitter' }, [createEvidenceRef({ source_type: 'x_profile', source_url: `https://x.com/${h}/following`, tool_name: 'x_fetch_following', excerpt: `${users.length} following accounts` })]);
  }

  async fetchFollowers(handle: string, limit = 40): Promise<ToolResult<{ users: XUserProfile[]; botEvaluation: ReturnType<typeof evaluateEarlyFollowers>; provider: string }>> {
    const h = normHandle(handle);
    if (!h) return errResult('INVALID_HANDLE', 'Invalid X handle');
    const r = await this.getJson(`${this.fxBase}/2/profile/${encodeURIComponent(h)}/followers`, {}, 3);
    if (!r.ok) { this.recordFxOutcome(false, r.reason); return errResult(`FX_${r.reason.toUpperCase()}`, `fetchFollowers failed: ${r.reason}`); }
    this.recordFxOutcome(true, '');
    const seen = new Set<string>();
    const users: XUserProfile[] = [];
    for (const u of (Array.isArray(r.body?.results) ? r.body.results : [])) {
      const norm = normalizeXUserRecord(u);
      if (!norm || norm.handle === h || seen.has(norm.handle)) continue;
      seen.add(norm.handle); users.push(norm);
      if (users.length >= limit) break;
    }
    const botEvaluation = evaluateEarlyFollowers(users);
    return okResult({ users, botEvaluation, provider: 'fxtwitter' }, [createEvidenceRef({ source_type: 'x_profile', source_url: `https://x.com/${h}/followers`, tool_name: 'x_fetch_followers', excerpt: `${users.length} followers (${botEvaluation.note})` })]);
  }
}

const sharedFetcherMap = new Map<string, XFetcher>();
export function getSharedXFetcher(opts: XFetcherOptions = {}): XFetcher {
  if (opts.fetchFn || opts.nowFn) return new XFetcher({ ...opts, shared: opts.shared ?? false });
  const cfg = resolveXFetcherEnvConfig(opts.env);
  const key = `${opts.fxBase || cfg.fxBase}|${opts.proxyPoolUrls ?? cfg.proxyPoolUrls}|${opts.twitterApiIoKey ?? cfg.twitterApiIoKey}|${opts.minGapMs ?? 250}|${opts.timeoutMs ?? 12_000}`;
  let inst = sharedFetcherMap.get(key);
  if (!inst) { inst = new XFetcher({ ...opts, shared: true }); sharedFetcherMap.set(key, inst); }
  return inst;
}
export { sanitizeReplyForSentiment, sanitizeRepliesList, evaluateEarlyFollowers };
