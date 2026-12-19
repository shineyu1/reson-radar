/**
 * Native Telegram Bot Message Builder & Sender.
 * - Safe HTML escaping (& < >)
 * - Tag-aware 3800-char chunking (never exceeds Telegram's 4096 hard limit)
 * - Optional message_thread_id for forum topic groups & inline_keyboard buttons
 * - Respects dryRun / DELIVERY_DRY_RUN=1 and never leaks botToken in errors
 */

import { isDeliveryDryRunEnv } from './feishu-webhook.js';
import { sanitizeTelegramSecret, telegramFetch } from './telegram-transport.js';

export const TELEGRAM_SAFE_CHUNK_LIMIT = 3800;
export const TELEGRAM_HARD_MAX_LEN = 4096;

export function escapeTelegramHtml(str: unknown): string {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function isValidHttpUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

export interface TelegramMessageLine {
  label?: string;
  name?: string;
  value?: string;
}

export interface TelegramInlineButton {
  text: string;
  url?: string;
  callback_data?: string;
}

export interface TelegramBuiltMessage {
  text: string;
  parse_mode: 'HTML';
  reply_markup?: {
    inline_keyboard: TelegramInlineButton[][];
  };
}

export function buildTelegramHtmlMessage(options: {
  title?: string;
  lines?: Array<string | TelegramMessageLine>;
  actionUrl?: string;
  actionText?: string;
  callbackButton?: { text: string; callback_data: string } | null;
  extraKeyboardRows?: TelegramInlineButton[][];
  footerNote?: string;
} = {}): TelegramBuiltMessage {
  const parts: string[] = [];
  if (options.title?.trim()) {
    parts.push(`<b>${escapeTelegramHtml(options.title.trim())}</b>`);
  }

  for (const line of options.lines ?? []) {
    if (line === null || line === undefined) continue;
    if (typeof line === 'string') {
      if (line.trim()) parts.push(escapeTelegramHtml(line.trim()));
    } else {
      const label = String(line.label ?? line.name ?? '').trim();
      const value = String(line.value ?? '').trim();
      if (label && value) {
        parts.push(`<b>${escapeTelegramHtml(label)}:</b> ${escapeTelegramHtml(value)}`);
      } else if (value) {
        parts.push(escapeTelegramHtml(value));
      } else if (label) {
        parts.push(`<b>${escapeTelegramHtml(label)}</b>`);
      }
    }
  }

  if (options.footerNote?.trim()) {
    parts.push('');
    parts.push(`<i>${escapeTelegramHtml(options.footerNote.trim())}</i>`);
  }

  const row: TelegramInlineButton[] = [];
  if (options.actionUrl && isValidHttpUrl(options.actionUrl)) {
    row.push({ text: String(options.actionText || '查看详情').trim(), url: options.actionUrl.trim() });
  }
  if (options.callbackButton?.callback_data) {
    row.push({ text: options.callbackButton.text, callback_data: options.callbackButton.callback_data });
  }

  const keyboard: TelegramInlineButton[][] = [];
  if (row.length > 0) keyboard.push(row);
  for (const extraRow of options.extraKeyboardRows ?? []) {
    const cleanRow = extraRow.filter((btn) => {
      if (!btn || !btn.text) return false;
      if (btn.callback_data && Buffer.byteLength(btn.callback_data, 'utf8') > 64) return false;
      return Boolean(btn.url || btn.callback_data);
    });
    if (cleanRow.length > 0) keyboard.push(cleanRow);
  }

  return {
    text: parts.join('\n'),
    parse_mode: 'HTML',
    ...(keyboard.length > 0 ? { reply_markup: { inline_keyboard: keyboard } } : {}),
  };
}

function findSafeSplitIndex(str: string, maxLen: number): number {
  if (str.length <= maxLen) return str.length;
  let cut = maxLen;
  const lastLt = str.lastIndexOf('<', cut - 1);
  const lastGt = str.lastIndexOf('>', cut - 1);
  if (lastLt > lastGt && lastLt > 0) cut = lastLt;

  const lastAmp = str.lastIndexOf('&', cut - 1);
  if (lastAmp >= Math.max(0, cut - 10)) {
    const semi = str.indexOf(';', lastAmp);
    if ((semi === -1 || semi >= cut) && lastAmp > 0) cut = lastAmp;
  }
  return Math.max(1, cut);
}

export function splitTelegramHtmlChunks(htmlText: string, maxLen = TELEGRAM_SAFE_CHUNK_LIMIT): string[] {
  const raw = String(htmlText ?? '');
  const limit = Math.max(200, Math.min(TELEGRAM_HARD_MAX_LEN - 16, Number(maxLen) || TELEGRAM_SAFE_CHUNK_LIMIT));
  if (raw.length <= limit) return [raw];

  const lines = raw.split('\n');
  const chunks: string[] = [];
  let current = '';

  const flush = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = '';
    }
  };

  for (const line of lines) {
    if (line.length > limit) {
      flush();
      let rest = line;
      while (rest.length > limit) {
        const idx = findSafeSplitIndex(rest, limit);
        const part = rest.slice(0, idx).trimEnd();
        if (part.length > 0) chunks.push(part);
        rest = rest.slice(idx).trimStart();
      }
      if (rest.length > 0) current = rest;
      continue;
    }
    const candidate = current ? `${current}\n${line}` : line;
    if (candidate.length <= limit) current = candidate;
    else { flush(); current = line; }
  }
  flush();
  return chunks.length > 0 ? chunks : [''];
}

export interface TelegramSendResult {
  ok: boolean;
  sent: boolean;
  dryRun: boolean;
  reason?: string;
  status?: number;
  timedOut?: boolean;
  retryAfterSeconds?: number | null;
  error?: string;
  preview?: Record<string, unknown>;
  response?: unknown;
}

export async function sendTelegramMessage(options: {
  botToken: string;
  chatId: string | number;
  messageThreadId?: number | string | null;
  text: string;
  replyMarkup?: Record<string, unknown> | null;
  fetchFn?: typeof globalThis.fetch;
  dryRun?: boolean;
  bypassEnvDryRun?: boolean;
  timeoutMs?: number;
  maxChunkLen?: number;
  env?: Record<string, string | undefined>;
}): Promise<TelegramSendResult> {
  const token = String(options.botToken || '').trim();
  const chat = String(options.chatId ?? '').trim();
  if (!token) return { ok: false, sent: false, dryRun: Boolean(options.dryRun), error: 'MISSING_BOT_TOKEN' };
  if (!chat) return { ok: false, sent: false, dryRun: Boolean(options.dryRun), error: 'MISSING_CHAT_ID' };

  const baseBody: Record<string, unknown> = {
    chat_id: chat,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  if (options.messageThreadId !== null && options.messageThreadId !== undefined && String(options.messageThreadId).trim() !== '') {
    const threadNum = Number(options.messageThreadId);
    if (Number.isInteger(threadNum) && threadNum > 0) baseBody.message_thread_id = threadNum;
  }

  const chunks = splitTelegramHtmlChunks(options.text, options.maxChunkLen);
  const buildBody = (chunk: string, idx: number) => ({
    ...baseBody,
    text: chunk,
    ...(options.replyMarkup && idx === chunks.length - 1 ? { reply_markup: options.replyMarkup } : {}),
  });

  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const allowBypass = Boolean(options.bypassEnvDryRun) && fetchFn !== globalThis.fetch;
  if (options.dryRun || (!allowBypass && isDeliveryDryRunEnv(options.env ?? process.env))) {
    return { ok: true, sent: false, dryRun: true, reason: 'dry_run', preview: buildBody(chunks[0] ?? '', 0) };
  }

  const endpoint = `https://api.telegram.org/bot${token}/sendMessage`;
  const timeoutMs = Math.max(50, Number(options.timeoutMs) || 15000);
  const effectiveFetch = fetchFn === globalThis.fetch ? telegramFetch : fetchFn;
  let lastStatus = 200;
  let lastJson: unknown = null;

  for (let i = 0; i < chunks.length; i++) {
    try {
      const res = await effectiveFetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: JSON.stringify(buildBody(chunks[i] ?? '', i)),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string; parameters?: { retry_after?: number } } | null;
      if (!res.ok || json?.ok !== true) {
        const desc = json?.description || `HTTP_${res.status}`;
        const rawRetry = json?.parameters?.retry_after ?? res.headers?.get?.('retry-after');
        const retryNum = rawRetry !== null && rawRetry !== undefined ? Number(rawRetry) : NaN;
        return {
          ok: false,
          sent: false,
          dryRun: false,
          status: res.status,
          retryAfterSeconds: Number.isFinite(retryNum) && retryNum > 0 ? Math.ceil(retryNum) : null,
          error: sanitizeTelegramSecret(`TELEGRAM_API_ERROR: ${desc}`, token),
        };
      }
      lastStatus = res.status;
      lastJson = json;
    } catch (err) {
      const e = err as Error;
      const isTimeout = e?.name === 'TimeoutError' || e?.name === 'AbortError' || /timeout|timed?\s*out|aborted/i.test(String(e?.message || e));
      return {
        ok: false,
        sent: false,
        dryRun: false,
        timedOut: isTimeout,
        error: sanitizeTelegramSecret(`${isTimeout ? 'TIMEOUT_ERROR' : 'NETWORK_ERROR'}: ${e?.message || err}`, token),
      };
    }
  }

  return { ok: true, sent: true, dryRun: false, status: lastStatus, response: lastJson };
}
