import {
  createEvidenceRef,
  errResult,
  okResult,
  type FetchFn,
  type ToolResult,
} from './types.js';
import { decodeHtmlEntities } from './web-watcher.js';
import { wrapUntrustedExternalData } from './security-sanitizer.js';

/**
 * B5 Defense: Keyless public Telegram channel scraper via `https://t.me/s/<channel>`.
 * Keeps static photo URLs, explicitly strips/rejects videos, and isolates untrusted text.
 */

export interface PublicTgMessage {
  postId: string;
  url: string;
  publishedAt: string;
  text: string;
  wrappedText: string;
  externalUrls: string[];
  photoUrls: string[];
  rejectedVideoCount: number;
  views: string;
  promptInjectionDetected: boolean;
}

export interface PublicTgProbeData {
  channel: string;
  publicUrl: string;
  messages: PublicTgMessage[];
  anyPromptInjectionDetected: boolean;
}

const VIDEO_EXT_RE = /\.(?:mp4|webm|mov|m3u8)(?:[?#]|$)/i;

export function normalizeTgChannel(input: string): string {
  const s = String(input || '').trim();
  if (!s) return '';
  const m = s.match(/(?:https?:\/\/)?(?:t\.me|telegram\.me)\/(?:s\/)?([a-zA-Z0-9_]{3,64})/i);
  if (m?.[1]) return m[1];
  const cleaned = s.replace(/^@+/, '');
  return /^[a-zA-Z0-9_]{3,64}$/.test(cleaned) ? cleaned : '';
}

export function parsePublicTgHtml(rawHtml: string, channel: string, limit = 20): PublicTgMessage[] {
  const html = String(rawHtml || '');
  if (!html) return [];

  const blocks = html
    .split(/(?=<div\b[^>]*class=["'][^"']*tgme_widget_message_wrap)/i)
    .filter((b) => /^<div\b[^>]*class=["'][^"']*tgme_widget_message_wrap/i.test(b));
  const messages: PublicTgMessage[] = [];

  for (const block of blocks) {
    const postMatch = block.match(/data-post="([^"]+)"/i);
    const postId = postMatch?.[1] || '';
    if (!postId) continue;

    const timeMatch = block.match(/<time[^>]+datetime="([^"]+)"/i);
    const publishedAt = timeMatch?.[1] || '';

    const viewsMatch = block.match(/<span class="tgme_widget_message_views">([^<]+)<\/span>/i);
    const views = viewsMatch?.[1]?.trim() || '';

    // Count & reject video elements (never expose video URLs)
    const videoMatches = block.match(/tgme_widget_message_video_wrap|<video\b/gi) || [];
    const rejectedVideoCount = videoMatches.length;

    // Extract photo URLs only (from background-image on photo wraps)
    const photoUrls: string[] = [];
    for (const pm of block.matchAll(/tgme_widget_message_photo_wrap[^>]+style=["'][^"']*background-image:\s*url\(['"]?([^'")]+)['"]?\)/gi)) {
      const u = pm[1];
      if (u && /^https?:\/\//i.test(u) && !VIDEO_EXT_RE.test(u) && !photoUrls.includes(u)) {
        photoUrls.push(u);
      }
    }

    // Extract message text
    const textDivMatch = block.match(/<div class="tgme_widget_message_text[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
    const textHtml = textDivMatch?.[1] || '';

    const externalUrls: string[] = [];
    for (const am of textHtml.matchAll(/<a[^>]+href="([^"]+)"/gi)) {
      const href = decodeHtmlEntities(am[1] || '').trim();
      if (!/^https?:\/\//i.test(href)) continue;
      if (/^https?:\/\/(?:t\.me|telegram\.me)\//i.test(href)) continue;
      if (VIDEO_EXT_RE.test(href)) continue;
      if (!externalUrls.includes(href)) externalUrls.push(href);
    }

    const plainText = decodeHtmlEntities(
      textHtml
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<[^>]+>/g, ' ')
    )
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (!plainText && photoUrls.length === 0) continue;

    const postUrl = `https://t.me/${postId}`;
    const wrapped = wrapUntrustedExternalData(plainText, { source: `tg_public_${channel}`, url: postUrl });

    messages.push({
      postId,
      url: postUrl,
      publishedAt,
      text: plainText,
      wrappedText: wrapped.wrapped,
      externalUrls,
      photoUrls,
      rejectedVideoCount,
      views,
      promptInjectionDetected: wrapped.injection.detected,
    });
  }

  return messages.slice(-Math.max(1, limit)).reverse();
}

export async function probePublicTgChannel(params: {
  channel: string;
  limit?: number;
  fetchFn?: FetchFn;
  timeoutMs?: number;
  nowMs?: number;
}): Promise<ToolResult<PublicTgProbeData>> {
  const channel = normalizeTgChannel(params.channel);
  if (!channel) {
    return errResult('INVALID_TG_CHANNEL', 'Valid public Telegram channel name or t.me URL is required');
  }

  const publicUrl = `https://t.me/s/${encodeURIComponent(channel)}`;
  const fetchFn = params.fetchFn || fetch;
  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();

  let html = '';
  let status = 0;
  try {
    const res = await fetchFn(publicUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(params.timeoutMs ?? 10_000),
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        Accept: 'text/html,application/xhtml+xml;q=0.9',
      },
    });
    status = res.status;
    html = await res.text();
  } catch (err) {
    return errResult('TG_PROBE_NETWORK_ERROR', `Failed to fetch ${publicUrl}: ${String((err as Error)?.message || err)}`);
  }

  if (status !== 200) {
    return errResult(`TG_PROBE_HTTP_${status}`, `Public TG page ${publicUrl} returned HTTP ${status}`);
  }

  const messages = parsePublicTgHtml(html, channel, params.limit ?? 20);
  const anyPromptInjectionDetected = messages.some((m) => m.promptInjectionDetected);

  return okResult(
    {
      channel,
      publicUrl,
      messages,
      anyPromptInjectionDetected,
    },
    [
      createEvidenceRef({
        source_type: 'tg_channel',
        source_url: publicUrl,
        tool_name: 'public_tg_probe',
        fetched_at: nowIso,
        excerpt: `Scraped ${messages.length} public TG messages from @${channel}`,
      }),
    ]
  );
}
