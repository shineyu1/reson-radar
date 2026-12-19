/**
 * Batched X/Twitter Advanced Search via twitterapi.io (`x-batch-search.ts`).
 * Packs up to 12 tracked handles into ONE `from:A OR from:B ...` Latest query:
 * - Captures newly pinned tweets that fxtwitter `/2/profile/<h>/statuses` skips!
 * - Cuts API cost by ~10x compared to per-handle timeline polling.
 */

import { normHandle, type FetchFn } from './types.js';
import {
  extractFxArticleText,
  extractPhotosOnlyMedia,
  extractReplyLockInfo,
  extractTweetUrls,
  mergeArticleIntoTweetText,
  normalizeXUserRecord,
  type XTweetRecord,
  type XUserProfile,
} from './x-fetcher-helpers.js';

export interface BatchSearchOptions {
  twitterApiIoKey: string;
  maxHandlesPerQuery?: number;
  timeoutMs?: number;
  fetchFn?: FetchFn;
}

export interface BatchSearchResult {
  ok: boolean;
  queriesSent: number;
  tweetsByHandle: Map<string, XTweetRecord[]>;
  errors: string[];
}

function mapBatchRawTweet(raw: Record<string, unknown>): XTweetRecord | null {
  const authorObj = (raw.author ?? {}) as Record<string, unknown>;
  const authorSn = normHandle(authorObj.userName ?? authorObj.screen_name ?? '');
  const id = String(raw.id || '').trim();
  if (!authorSn || !id) return null;

  const media = extractPhotosOnlyMedia(raw);
  const lockInfo = extractReplyLockInfo(raw);
  const quoteRaw = raw.quote as Record<string, unknown> | undefined;
  const quoteMedia = quoteRaw ? extractPhotosOnlyMedia(quoteRaw) : null;
  const quoteAuthor = (quoteRaw?.author ?? {}) as Record<string, unknown>;

  return {
    id,
    url: String(raw.url || `https://x.com/${authorSn}/status/${id}`),
    author: authorSn,
    isOwn: true,
    isPinned: Boolean(raw.is_pinned || raw.pinned),
    replyingTo: normHandle(raw.inReplyToUsername ?? raw.replying_to ?? raw.in_reply_to_screen_name ?? ''),
    replySettings: lockInfo.replySettings,
    isRepliesLocked: lockInfo.isRepliesLocked,
    text: mergeArticleIntoTweetText(String(raw.text || ''), extractFxArticleText(raw.article)),
    createdAt: String(raw.createdAt || raw.created_at || ''),
    likes: Number(raw.likeCount ?? raw.likes ?? 0) || 0,
    retweets: Number(raw.retweetCount ?? raw.retweets ?? 0) || 0,
    urls: extractTweetUrls(raw),
    photos: media.photos,
    photoUrls: media.photoUrls,
    hasPhotos: media.hasPhotos,
    mediaAltTexts: media.mediaAltTexts,
    rejectedVideoCount: media.rejectedVideoCount,
    quote: quoteRaw
      ? {
          id: String(quoteRaw.id || ''),
          author: normHandle(quoteAuthor.userName ?? quoteAuthor.screen_name),
          authorName: String(quoteAuthor.name || ''),
          authorBio: String(quoteAuthor.description || ''),
          authorWebsite: String((quoteAuthor.website as Record<string, unknown>)?.url || quoteAuthor.website || ''),
          authorAvatar: String(quoteAuthor.profilePicture || quoteAuthor.avatar_url || '').replace('_normal.', '_200x200.'),
          text: String(quoteRaw.text || ''),
          createdAt: String(quoteRaw.createdAt || quoteRaw.created_at || ''),
          urls: extractTweetUrls(quoteRaw),
          photos: quoteMedia?.photos || [],
          photoUrls: quoteMedia?.photoUrls || [],
          mediaAltTexts: quoteMedia?.mediaAltTexts || [],
          rejectedVideoCount: quoteMedia?.rejectedVideoCount || 0,
        }
      : null,
  };
}

export function buildBatchSearchQuery(handles: readonly string[]): string {
  const clean = Array.from(new Set(handles.map((h) => normHandle(h)).filter(Boolean)));
  if (clean.length === 0) return '';
  const fromClause = clean.map((h) => `from:${h}`).join(' OR ');
  return clean.length > 1 ? `(${fromClause}) -is:retweet` : `${fromClause} -is:retweet`;
}

export async function fetchBatchUserTweetsViaTwitterApiIo(
  handles: readonly string[],
  opts: BatchSearchOptions,
): Promise<BatchSearchResult> {
  const apiKey = String(opts.twitterApiIoKey || '').trim();
  const tweetsByHandle = new Map<string, XTweetRecord[]>();
  const errors: string[] = [];
  if (!apiKey) return { ok: false, queriesSent: 0, tweetsByHandle, errors: ['missing_api_key'] };

  const cleanHandles = Array.from(new Set(handles.map((h) => normHandle(h)).filter(Boolean)));
  if (cleanHandles.length === 0) return { ok: true, queriesSent: 0, tweetsByHandle, errors };

  const chunkSize = Math.max(1, Math.min(15, opts.maxHandlesPerQuery ?? 12));
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  let queriesSent = 0;

  for (let i = 0; i < cleanHandles.length; i += chunkSize) {
    const chunk = cleanHandles.slice(i, i + chunkSize);
    const query = buildBatchSearchQuery(chunk);
    if (!query) continue;
    const url = `https://api.twitterapi.io/twitter/tweet/advanced_search?query=${encodeURIComponent(query)}&queryType=Latest`;
    queriesSent += 1;

    try {
      const res = await fetchFn(url, {
        headers: {
          'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
          accept: 'application/json',
          'x-api-key': apiKey,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) {
        errors.push(`batch_http_${res.status}`);
        continue;
      }
      const body = (await res.json()) as Record<string, unknown>;
      const rawList = Array.isArray(body?.tweets)
        ? (body.tweets as Array<Record<string, unknown>>)
        : Array.isArray((body?.data as Record<string, unknown>)?.tweets)
          ? ((body.data as Record<string, unknown>).tweets as Array<Record<string, unknown>>)
          : [];
      for (const raw of rawList) {
        const mapped = mapBatchRawTweet(raw);
        if (!mapped) continue;
        const list = tweetsByHandle.get(mapped.author) ?? [];
        if (!list.some((existing) => existing.id === mapped.id)) {
          list.push(mapped);
          tweetsByHandle.set(mapped.author, list);
        }
      }
    } catch (err) {
      errors.push(`batch_net:${String((err as Error)?.message || err).slice(0, 80)}`);
    }
  }

  return { ok: errors.length === 0, queriesSent, tweetsByHandle, errors };
}

export interface KeywordSearchAuthorProfile {
  handle: string;
  name: string;
  bio: string;
  website: string;
  followers: number;
  following: number;
}

export interface KeywordSearchOptions {
  twitterApiIoKey: string;
  queryType?: 'Latest' | 'Top';
  maxTweets?: number;
  timeoutMs?: number;
  fetchFn?: FetchFn;
}

export interface KeywordSearchResult {
  ok: boolean;
  skipped?: boolean;
  tweets: XTweetRecord[];
  authorProfiles: Map<string, KeywordSearchAuthorProfile>;
  error?: string;
}

function sanitizeApiError(err: unknown, apiKey: string): string {
  const raw = String((err as Error)?.message || err || '').slice(0, 120);
  return apiKey ? raw.split(apiKey).join('***') : raw;
}

function extractAuthorProfileFromRaw(raw: Record<string, unknown>): KeywordSearchAuthorProfile | null {
  const authorObj = (raw.author ?? {}) as Record<string, unknown>;
  const handle = normHandle(authorObj.userName ?? authorObj.screen_name ?? '');
  if (!handle) return null;
  const webRaw = authorObj.website as Record<string, unknown> | string | undefined;
  const website = typeof webRaw === 'string'
    ? webRaw.trim()
    : String(webRaw?.url || authorObj.url || '').trim();
  return {
    handle,
    name: String(authorObj.name || handle).trim(),
    bio: String(authorObj.description ?? authorObj.bio ?? '').trim(),
    website,
    followers: Math.max(0, Number(authorObj.followers ?? authorObj.followers_count ?? authorObj.followersCount ?? 0) || 0),
    following: Math.max(0, Number(authorObj.following ?? authorObj.following_count ?? authorObj.followingCount ?? 0) || 0),
  };
}

/**
 * Pure API-key X/Twitter keyword search via twitterapi.io `advanced_search` (0 login / 0 ban risk).
 */
export async function searchTweetsByKeywordViaTwitterApiIo(
  query: string,
  opts: KeywordSearchOptions,
): Promise<KeywordSearchResult> {
  const apiKey = String(opts.twitterApiIoKey || '').trim();
  const cleanQuery = String(query || '').trim();
  const authorProfiles = new Map<string, KeywordSearchAuthorProfile>();
  if (!apiKey) return { ok: false, skipped: true, tweets: [], authorProfiles, error: 'missing_api_key' };
  if (!cleanQuery) return { ok: true, tweets: [], authorProfiles };

  const queryType = opts.queryType === 'Top' ? 'Top' : 'Latest';
  const maxTweets = Math.max(1, Math.min(50, opts.maxTweets ?? 20));
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const url = `https://api.twitterapi.io/twitter/tweet/advanced_search?query=${encodeURIComponent(cleanQuery)}&queryType=${queryType}`;

  try {
    const res = await fetchFn(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        accept: 'application/json',
        'x-api-key': apiKey,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, tweets: [], authorProfiles, error: `keyword_http_${res.status}` };
    }
    const body = (await res.json()) as Record<string, unknown>;
    const rawList = Array.isArray(body?.tweets)
      ? (body.tweets as Array<Record<string, unknown>>)
      : Array.isArray((body?.data as Record<string, unknown>)?.tweets)
        ? ((body.data as Record<string, unknown>).tweets as Array<Record<string, unknown>>)
        : [];
    const tweets: XTweetRecord[] = [];
    const seenIds = new Set<string>();
    for (const raw of rawList) {
      const mapped = mapBatchRawTweet(raw);
      if (!mapped || seenIds.has(mapped.id)) continue;
      seenIds.add(mapped.id);
      tweets.push(mapped);
      const prof = extractAuthorProfileFromRaw(raw);
      if (prof && !authorProfiles.has(prof.handle)) authorProfiles.set(prof.handle, prof);
      if (tweets.length >= maxTweets) break;
    }
    return { ok: true, tweets, authorProfiles };
  } catch (err) {
    return { ok: false, tweets: [], authorProfiles, error: `keyword_net:${sanitizeApiError(err, apiKey)}` };
  }
}

export interface UserFollowersOptions {
  twitterApiIoKey: string;
  limit?: number;
  timeoutMs?: number;
  fetchFn?: FetchFn;
}

export interface UserFollowersResult {
  ok: boolean;
  skipped?: boolean;
  users: XUserProfile[];
  error?: string;
}

/**
 * Fetches recent followers of a target X account via twitterapi.io (`/twitter/user/followers`).
 */
export async function fetchUserFollowersViaTwitterApiIo(
  userName: string,
  opts: UserFollowersOptions,
): Promise<UserFollowersResult> {
  const apiKey = String(opts.twitterApiIoKey || '').trim();
  const handle = normHandle(userName);
  if (!apiKey) return { ok: false, skipped: true, users: [], error: 'missing_api_key' };
  if (!handle) return { ok: false, users: [], error: 'invalid_handle' };

  const limit = Math.max(1, Math.min(200, opts.limit ?? 50));
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 12_000;
  const url = `https://api.twitterapi.io/twitter/user/followers?userName=${encodeURIComponent(handle)}`;

  try {
    const res = await fetchFn(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)',
        accept: 'application/json',
        'x-api-key': apiKey,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return { ok: false, users: [], error: `followers_http_${res.status}` };
    const body = (await res.json()) as Record<string, unknown>;
    const rawList = Array.isArray(body?.followers)
      ? (body.followers as unknown[])
      : Array.isArray((body?.data as Record<string, unknown>)?.followers)
        ? ((body.data as Record<string, unknown>).followers as unknown[])
        : Array.isArray(body?.users)
          ? (body.users as unknown[])
          : [];
    const users: XUserProfile[] = [];
    const seen = new Set<string>();
    for (const item of rawList) {
      const norm = normalizeXUserRecord(item);
      if (!norm || norm.handle === handle || seen.has(norm.handle)) continue;
      seen.add(norm.handle);
      users.push(norm);
      if (users.length >= limit) break;
    }
    return { ok: true, users };
  } catch (err) {
    return { ok: false, users: [], error: `followers_net:${sanitizeApiError(err, apiKey)}` };
  }
}
