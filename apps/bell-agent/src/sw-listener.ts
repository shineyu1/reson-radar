/**
 * Passive Service Worker (`sw.js`) Notification Parser & Deduplicator.
 * 100% read-only passive observer: never clicks, follows, or mutates X account state.
 * Extracts handle, tweet_id, external URLs, and image URLs (stripping any video links)
 * from Web Push notification payloads emitted by x.com `sw.js`.
 */

import crypto from 'node:crypto';
import type { BellEventPayload } from './ingest-client.js';

export interface RawWebPushNotification {
  title?: string;
  body?: string;
  tag?: string;
  data?: {
    url?: string;
    tweet_id?: string;
    screen_name?: string;
    image?: string;
    replies_locked?: boolean;
  };
}

const URL_RE = /https?:\/\/[^\s)）\]】>,"'`]+/gi;
const TWEET_URL_RE = /https?:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,30})\/status\/(\d+)/i;
const VIDEO_URL_RE = /\.(?:mp4|m3u8|webm|mov)(?:\?|$)|video\.twimg\.com/i;

export function parseSwNotificationToBellEvent(
  raw: RawWebPushNotification,
  accountId: string,
  nowMs = Date.now()
): BellEventPayload | null {
  const title = String(raw.title || '').trim();
  const body = String(raw.body || '').trim();
  const dataUrl = String(raw.data?.url || '').trim();
  const combinedText = [title, body].filter(Boolean).join('\n').trim();
  if (!combinedText && !dataUrl) return null;

  const tweetMatch = dataUrl.match(TWEET_URL_RE) || combinedText.match(TWEET_URL_RE);
  const handleFromTitle = title.match(/@([A-Za-z0-9_]{1,30})/)?.[1] || '';
  const projectHandle = String(raw.data?.screen_name || tweetMatch?.[1] || handleFromTitle || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase();

  if (!projectHandle) return null;

  const tweetId = String(raw.data?.tweet_id || tweetMatch?.[2] || '').trim();
  const tweetUrl = tweetId ? `https://x.com/${projectHandle}/status/${tweetId}` : (dataUrl || undefined);

  const allUrls = Array.from(new Set((combinedText.match(URL_RE) || []).map((u) => u.trim())));
  const externalUrls = allUrls.filter((u) => !/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\//i.test(u) && !VIDEO_URL_RE.test(u));

  // Explicitly keep photos only; strip any video media URLs
  const photoUrls: string[] = [];
  if (raw.data?.image && /^https?:\/\//i.test(raw.data.image) && !VIDEO_URL_RE.test(raw.data.image)) {
    photoUrls.push(raw.data.image);
  }

  const dedupSeed = tweetId ? `${projectHandle}:${tweetId}` : `${projectHandle}:${combinedText.slice(0, 120)}`;
  const eventId = `bell_${crypto.createHash('sha256').update(dedupSeed).digest('hex').slice(0, 16)}`;

  return {
    event_id: eventId,
    account_id: accountId,
    project_handle: projectHandle,
    ...(tweetId ? { tweet_id: tweetId } : {}),
    ...(tweetUrl ? { tweet_url: tweetUrl } : {}),
    text: combinedText,
    external_urls: externalUrls,
    photo_urls: photoUrls,
    replies_locked: Boolean(raw.data?.replies_locked),
    captured_at: new Date(nowMs).toISOString(),
  };
}

export class BoundedDedupCache {
  private readonly seen = new Map<string, number>();
  private readonly maxSize: number;
  private readonly ttlMs: number;

  constructor(maxSize = 5000, ttlMs = 3600_000) {
    this.maxSize = maxSize;
    this.ttlMs = ttlMs;
  }

  hasOrAdd(key: string, nowMs = Date.now()): boolean {
    const exp = this.seen.get(key);
    if (exp !== undefined && exp > nowMs) return true;
    if (this.seen.size >= this.maxSize) {
      const oldest = this.seen.keys().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    this.seen.set(key, nowMs + this.ttlMs);
    return false;
  }
}
