import { normalizeIsoTimestampOrEmpty } from '@reson/core';
import { normHandle } from './types.js';

export interface XPhotoMedia {
  url: string;
  altText: string;
  width?: number;
  height?: number;
}

export interface PhotosOnlyMediaSummary {
  photos: XPhotoMedia[];
  photoUrls: string[];
  hasPhotos: boolean;
  mediaAltTexts: string[];
  /** Count of videos / animated_gifs explicitly rejected and stripped (never passed through) */
  rejectedVideoCount: number;
}

export interface XUserProfile {
  handle: string;
  screenName: string;
  restId: string;
  name: string;
  bio: string;
  avatarUrl: string;
  rawAvatarUrl: string;
  followers: number;
  following: number;
  tweetsCount: number;
  website: string;
  verified: boolean;
  createdAt: string;
}

export interface XQuoteTweet {
  id: string;
  author: string;
  authorName: string;
  authorBio: string;
  authorWebsite: string;
  authorAvatar: string;
  text: string;
  createdAt: string;
  urls: string[];
  photos: XPhotoMedia[];
  photoUrls: string[];
  mediaAltTexts: string[];
  rejectedVideoCount: number;
}

export interface XTweetRecord {
  id: string;
  url: string;
  author: string;
  isOwn: boolean;
  isPinned: boolean;
  replyingTo: string;
  replySettings: string;
  isRepliesLocked: boolean;
  text: string;
  createdAt: string;
  likes: number;
  retweets: number;
  urls: string[];
  photos: XPhotoMedia[];
  photoUrls: string[];
  hasPhotos: boolean;
  mediaAltTexts: string[];
  rejectedVideoCount: number;
  quote: XQuoteTweet | null;
}

export interface SanitizedReply {
  id: string;
  author: string;
  isAuthorReply: boolean;
  text: string;
  createdAt: string;
  urls: string[];
  strippedExternalCount: number;
}

const VIDEO_URL_RE = /\.(?:mp4|m3u8|webm|mov)(?:[?#]|$)|video\.twimg\.com|ext_tw_video|amplify_video|tweet_video/i;
const EVM_CA_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const SOL_CA_RE = /\b(?=[1-9A-HJ-NP-Za-km-z]{32,44}\b)(?=.*[1-9])(?=.*[A-HJ-NP-Z])(?=.*[a-km-z])[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const EXTERNAL_URL_RE = /https?:\/\/[^\s)\]<>"']+/gi;
const BARE_URL_RE = /\b(?:[a-z0-9-]+\.)+(?:com|org|net|io|xyz|app|fi|finance|fun|gg|ai|cc|top|click|buzz|shop|site|link|claim)(?:\/[^\s)\]<>"']*)?/gi;

export function normalizeXUserRecord(u: unknown, fallbackHandle = ''): XUserProfile | null {
  if (!u || typeof u !== 'object') return null;
  const obj = u as Record<string, unknown>;
  const sn = normHandle(obj.screen_name ?? obj.userName ?? obj.username ?? obj.handle ?? fallbackHandle);
  if (!sn) return null;
  const rawAvatar = String(obj.avatar_url || obj.profile_image_url_https || obj.profile_image_url || obj.profilePicture || obj.avatar || '');
  const websiteObj = obj.website as Record<string, unknown> | string | undefined;
  const website =
    typeof websiteObj === 'object' && websiteObj
      ? String(websiteObj.url || '')
      : typeof websiteObj === 'string'
        ? websiteObj
        : String(obj.url || '');
  const verificationObj = obj.verification as Record<string, unknown> | undefined;

  return {
    handle: sn,
    screenName: String(obj.screen_name || obj.userName || obj.username || fallbackHandle || sn),
    restId: String(obj.rest_id || obj.id || obj.id_str || ''),
    name: String(obj.name || ''),
    bio: String(obj.description || obj.bio || ''),
    avatarUrl: rawAvatar.replace('_normal.', '_200x200.'),
    rawAvatarUrl: rawAvatar,
    followers: Number(obj.followers_count ?? obj.followers ?? 0) || 0,
    following: Number(obj.following_count ?? obj.following ?? obj.friends_count ?? 0) || 0,
    tweetsCount: Number(obj.statuses_count ?? obj.tweet_count ?? obj.tweets ?? obj.statusesCount ?? 0) || 0,
    website,
    verified: Boolean(obj.verified || obj.isBlueVerified || verificationObj?.verified),
    createdAt: normalizeIsoTimestampOrEmpty(obj.joined || obj.created_at || obj.createdAt, String(obj.joined || obj.created_at || obj.createdAt || '')),
  };
}

/**
 * HARD POLICY (Blueprint Core + A4):
 * Keep ONLY static `photos` URLs for vision/poster extraction;
 * EXPLICITLY reject and strip ALL `videos`, `animated_gif`, and video URLs.
 */
export function extractPhotosOnlyMedia(tweetObj: Record<string, unknown> | null | undefined): PhotosOnlyMediaSummary {
  const media = (tweetObj?.media ?? (tweetObj?.extendedEntities as Record<string, unknown> | undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!media || typeof media !== 'object') {
    return { photos: [], photoUrls: [], hasPhotos: false, mediaAltTexts: [], rejectedVideoCount: 0 };
  }

  let rejectedVideoCount = 0;
  const rawVideos = Array.isArray(media.videos) ? media.videos : [];
  rejectedVideoCount += rawVideos.length;
  if (media.video) rejectedVideoCount += 1;

  const photos: XPhotoMedia[] = [];
  const seenUrls = new Set<string>();

  const tryAddPhoto = (item: unknown) => {
    if (!item || typeof item !== 'object') return;
    const m = item as Record<string, unknown>;
    const type = String(m.type || '').toLowerCase();
    const url = String(m.url || m.media_url_https || m.media_url || '').trim();
    if (type === 'video' || type === 'animated_gif' || type === 'gif' || VIDEO_URL_RE.test(url)) {
      rejectedVideoCount += 1;
      return;
    }
    if (!url || !/^https?:\/\//i.test(url) || seenUrls.has(url)) return;
    seenUrls.add(url);
    photos.push({
      url,
      altText: String(m.altText || m.alt_text || '').trim(),
      ...(Number.isFinite(Number(m.width)) ? { width: Number(m.width) } : {}),
      ...(Number.isFinite(Number(m.height)) ? { height: Number(m.height) } : {}),
    });
  };

  if (Array.isArray(media.photos)) {
    for (const p of media.photos) tryAddPhoto(p);
  }
  if (Array.isArray(media.all)) {
    for (const item of media.all) {
      const t = String((item as Record<string, unknown>)?.type || '').toLowerCase();
      if (t === 'video' || t === 'animated_gif' || t === 'gif') {
        if (rawVideos.length === 0) rejectedVideoCount += 1;
        continue;
      }
      tryAddPhoto(item);
    }
  }
  if (Array.isArray(media.media)) {
    for (const item of media.media) tryAddPhoto(item);
  }

  const photoUrls = photos.map((p) => p.url);
  const mediaAltTexts = photos.map((p) => p.altText).filter(Boolean).slice(0, 4);
  return {
    photos,
    photoUrls,
    hasPhotos: photos.length > 0,
    mediaAltTexts,
    rejectedVideoCount,
  };
}

export function extractTweetUrls(obj: Record<string, unknown>): string[] {
  const list: string[] = [];
  const rawText = obj.raw_text as Record<string, unknown> | undefined;
  if (Array.isArray(rawText?.facets)) {
    for (const f of rawText.facets as Array<Record<string, unknown>>) {
      const rep = String(f?.replacement || '');
      if (rep && /^https?:\/\//i.test(rep) && !VIDEO_URL_RE.test(rep) && !list.includes(rep)) {
        list.push(rep);
      }
    }
  }
  const entities = obj.entities as Record<string, unknown> | undefined;
  if (Array.isArray(entities?.urls)) {
    for (const u of entities.urls as Array<Record<string, unknown>>) {
      const exp = String(u?.expanded_url || u?.url || '');
      if (exp && /^https?:\/\//i.test(exp) && !exp.includes('t.co/') && !VIDEO_URL_RE.test(exp) && !list.includes(exp)) {
        list.push(exp);
      }
    }
  }
  const textUrls = String(obj.text || '').match(EXTERNAL_URL_RE) || [];
  for (const u of textUrls) {
    if (!u.includes('t.co/') && !VIDEO_URL_RE.test(u) && !list.includes(u)) list.push(u);
  }
  return list;
}

export function extractReplyLockInfo(obj: Record<string, unknown>): {
  replySettings: string;
  isRepliesLocked: boolean;
} {
  const raw = String(obj.reply_settings || obj.replySettings || obj.conversation_control || '').trim();
  const low = raw.toLowerCase();
  const isRepliesLocked = Boolean(
    low && low !== 'everyone' && low !== 'all' && low !== 'open'
  );
  return { replySettings: raw || 'everyone', isRepliesLocked };
}

/**
 * A3 Defense: Strip external URLs and CAs from all non-author replies to prevent
 * reply-guy phishing bots from polluting community sentiment or injecting fake CAs.
 */
export function sanitizeReplyForSentiment(
  reply: { id?: string; author?: string; text?: string; createdAt?: string; urls?: string[] },
  projectHandle: string
): SanitizedReply {
  const proj = normHandle(projectHandle);
  const author = normHandle(reply.author || '');
  const isAuthorReply = Boolean(proj && author && author === proj);
  const rawText = String(reply.text || '');

  if (isAuthorReply) {
    return {
      id: String(reply.id || ''),
      author,
      isAuthorReply: true,
      text: rawText,
      createdAt: String(reply.createdAt || ''),
      urls: Array.isArray(reply.urls) ? reply.urls.filter((u) => !VIDEO_URL_RE.test(u)) : [],
      strippedExternalCount: 0,
    };
  }

  let strippedCount = 0;
  let cleaned = rawText.replace(EXTERNAL_URL_RE, () => {
    strippedCount++;
    return '[STRIPPED_EXTERNAL_LINK]';
  });
  cleaned = cleaned.replace(BARE_URL_RE, (m) => {
    if (/^(?:x\.com|twitter\.com)/i.test(m)) return m;
    strippedCount++;
    return '[STRIPPED_EXTERNAL_LINK]';
  });
  cleaned = cleaned.replace(EVM_CA_RE, () => {
    strippedCount++;
    return '[STRIPPED_CA]';
  });
  cleaned = cleaned.replace(SOL_CA_RE, () => {
    strippedCount++;
    return '[STRIPPED_CA]';
  });
  if (Array.isArray(reply.urls)) {
    strippedCount += reply.urls.length;
  }

  return {
    id: String(reply.id || ''),
    author,
    isAuthorReply: false,
    text: cleaned,
    createdAt: String(reply.createdAt || ''),
    urls: [],
    strippedExternalCount: strippedCount,
  };
}

export function sanitizeRepliesList(
  replies: Array<{ id?: string; author?: string; text?: string; createdAt?: string; urls?: string[] }>,
  projectHandle: string
): SanitizedReply[] {
  return (replies || []).map((r) => sanitizeReplyForSentiment(r, projectHandle));
}

export function evaluateEarlyFollowers(followersList: XUserProfile[] = []) {
  const list = Array.isArray(followersList) ? followersList.filter(Boolean) : [];
  const sampleCount = list.length;
  if (sampleCount < 8) {
    return { botRatio: null as number | null, note: '样本不足', sampleCount, suspiciousCount: 0 };
  }
  let suspiciousCount = 0;
  for (const u of list) {
    const avatar = String(u.rawAvatarUrl || u.avatarUrl || '');
    let score = 0;
    if (/default_profile_images|default_profile/i.test(avatar)) score += 2;
    if (u.tweetsCount === 0 && u.followers < 3) score += 2;
    if (
      (u.following >= 100 && u.followers <= 2) ||
      (u.following >= 250 && u.followers / Math.max(1, u.following) < 0.015) ||
      (u.following >= 50 && u.followers === 0 && u.tweetsCount <= 2)
    ) {
      score += 2;
    } else if (u.following >= 60 && u.followers <= 3) {
      score += 1;
    }
    if (!u.bio.trim() && u.followers <= 2 && u.tweetsCount <= 2) score += 1;
    if (/\d{6,}$/.test(u.handle) && u.followers < 5 && u.tweetsCount <= 3) score += 1;
    if (score >= 2) suspiciousCount++;
  }
  const botRatio = Number((suspiciousCount / sampleCount).toFixed(3));
  const pct = Math.round(botRatio * 100);
  const note =
    botRatio >= 0.65 ? `疑似刷粉 (${pct}%)` : botRatio >= 0.42 ? `刷量留意 (${pct}%)` : `正常活跃 (异常${pct}%)`;
  return { botRatio, note, sampleCount, suspiciousCount };
}

export const BARE_X_ARTICLE_URL_RE = /^https?:\/\/(?:x|twitter)\.com\/i\/article\/\d+(?:[/?#].*)?$/i;

export function extractFxArticleText(articleObj: unknown, maxChars = 2200): string {
  if (!articleObj || typeof articleObj !== 'object') return '';
  const obj = articleObj as Record<string, unknown>;
  const title = String(obj.title || '').trim();
  const contentObj = obj.content as Record<string, unknown> | undefined;
  const blocks = Array.isArray(contentObj?.blocks) ? (contentObj.blocks as Array<Record<string, unknown>>) : [];
  const blockBody = blocks
    .map((b) => String(b?.text || '').trim())
    .filter(Boolean)
    .join('\n');
  const body = blockBody || String(obj.preview_text || obj.previewText || obj.text || '').trim();
  if (!title && !body) return '';
  const full = title && body ? `[X长文] ${title}\n${body}` : `[X长文] ${title || body}`;
  if (full.length <= maxChars) return full;
  return `${full.slice(0, Math.max(20, maxChars - 1)).trimEnd()}…`;
}

export function isBareXArticleTweet(text: string, urls: string[] = []): boolean {
  const trimmed = String(text || '').trim();
  if (BARE_X_ARTICLE_URL_RE.test(trimmed)) return true;
  if (!trimmed && Array.isArray(urls) && urls.some((u) => BARE_X_ARTICLE_URL_RE.test(String(u || '').trim()))) {
    return true;
  }
  return false;
}

export function mergeArticleIntoTweetText(rawText: string, articleText: string): string {
  const cleanArticle = String(articleText || '').trim();
  if (!cleanArticle) return String(rawText || '');
  const trimmed = String(rawText || '').trim();
  if (!trimmed || BARE_X_ARTICLE_URL_RE.test(trimmed)) return cleanArticle;
  if (trimmed.includes('[X长文]')) return trimmed;
  return `${trimmed}\n\n${cleanArticle}`;
}
