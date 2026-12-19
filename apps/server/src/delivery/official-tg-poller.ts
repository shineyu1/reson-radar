/**
 * Official Telegram Bot Long-Poller (`getUpdates`) with 409 webhook self-healing,
 * exponential backoff (2s -> 5s -> 15s), and Owner-only feedback/chat routing.
 */

import type { DatabaseSync } from 'node:sqlite';
import { callTelegramApi, handleOfficialTelegramUpdate } from './official-tg-bot.js';
import {
  escapeTelegramHtml,
  sendTelegramMessage,
  type TelegramInlineButton,
} from './telegram-bot.js';
import { createTelegramFetch, sanitizeTelegramSecret } from './telegram-transport.js';

export const DEFAULT_POLL_BACKOFF_MS = Object.freeze([2000, 5000, 15000]);

export interface OwnerTelegramHandlerOutput {
  replyText?: string;
  callbackToast?: string;
  buttons?: TelegramInlineButton[][];
}

export type OwnerFeedbackCallbackHandler = (input: {
  ownerUserId: string;
  chatId: string;
  tgUserId: string;
  callbackData: string;
}) => Promise<OwnerTelegramHandlerOutput | void> | OwnerTelegramHandlerOutput | void;

export type OwnerPrivateMessageHandler = (input: {
  ownerUserId: string;
  chatId: string;
  tgUserId: string;
  text: string;
  replyToText?: string;
}) => Promise<OwnerTelegramHandlerOutput | void> | OwnerTelegramHandlerOutput | void;

export function resolveOwnerUserForTelegramSender(
  appDb: DatabaseSync,
  chatId: string,
  tgUserId: string
): string | null {
  const cId = String(chatId || '').trim();
  const uId = String(tgUserId || '').trim();
  if (!cId || !uId) return null;
  const rows = appDb.prepare(`
    SELECT c.user_id, c.config_json
    FROM user_delivery_channels c
    INNER JOIN users u ON u.id = c.user_id
    WHERE c.channel_type = 'telegram_official' AND c.enabled = 1 AND u.role = 'owner'
  `).all() as Array<{ user_id: string; config_json: string }>;
  for (const r of rows) {
    try {
      const cfg = JSON.parse(r.config_json) as Record<string, unknown>;
      if (String(cfg.chat_id || '').trim() === cId && String(cfg.telegram_user_id || '').trim() === uId) {
        return r.user_id;
      }
    } catch { /* ignore */ }
  }
  return null;
}

export function shouldAutoStartOfficialTgPoller(env: Record<string, string | undefined> = process.env): boolean {
  const token = String(env.OFFICIAL_TG_BOT_TOKEN || '').trim();
  if (!token) return false;
  const flag = String(env.OFFICIAL_TG_BOT_POLLING ?? '1').trim().toLowerCase();
  if (['0', 'false', 'off', 'no'].includes(flag)) return false;
  if (String(env.OFFICIAL_TG_WEBHOOK_URL || '').trim()) return false;
  return true;
}

export function createOfficialTelegramPoller(
  appDb: DatabaseSync,
  options: {
    botToken?: string;
    fetchFn?: typeof globalThis.fetch;
    proxyUrl?: string;
    env?: Record<string, string | undefined>;
    pollTimeoutSeconds?: number;
    idleDelayMs?: number;
    backoffScheduleMs?: readonly number[];
    logger?: (level: string, msg: string) => void;
    onOwnerFeedbackCallback?: OwnerFeedbackCallbackHandler;
    onOwnerPrivateMessage?: OwnerPrivateMessageHandler;
  } = {}
) {
  const env = options.env ?? process.env;
  const token = String(options.botToken ?? env.OFFICIAL_TG_BOT_TOKEN ?? '').trim();
  const safePollSec = Math.max(0, Math.min(50, Math.trunc(Number(options.pollTimeoutSeconds ?? 25) || 0)));
  const safeReqTimeoutMs = (safePollSec + 10) * 1000;
  const idleDelayMs = Math.max(0, Number(options.idleDelayMs ?? 200));
  const schedule = options.backoffScheduleMs?.length ? options.backoffScheduleMs : DEFAULT_POLL_BACKOFF_MS;
  const effectiveFetch = options.fetchFn && options.fetchFn !== globalThis.fetch
    ? options.fetchFn
    : createTelegramFetch({ proxyUrl: options.proxyUrl, env });

  let started = false;
  let stopped = false;
  let inFlight = false;
  let offset = 0;
  let consecutiveErrors = 0;
  let lastError = '';
  let lastPollAt = '';
  let processedUpdates = 0;
  let webhookCleared = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let currentAc: AbortController | null = null;

  const log = (level: string, msg: string) => {
    const safe = sanitizeTelegramSecret(msg, token);
    if (options.logger) options.logger(level, safe);
  };

  async function sendOwnerTgReply(chatId: string, res?: OwnerTelegramHandlerOutput | void) {
    if (!res?.replyText?.trim()) return;
    await sendTelegramMessage({
      botToken: token,
      chatId,
      text: escapeTelegramHtml(res.replyText.trim()),
      replyMarkup: res.buttons?.length ? { inline_keyboard: res.buttons } : null,
      fetchFn: effectiveFetch,
      dryRun: false,
      bypassEnvDryRun: Boolean(options.fetchFn && options.fetchFn !== globalThis.fetch),
      env,
    });
  }

  async function processUpdate(upd: Record<string, unknown>) {
    const cb = upd.callback_query as Record<string, unknown> | undefined;
    if (cb) {
      const data = String(cb.data || '').trim();
      if (data.startsWith('cb:fb:')) {
        const fromUserId = String((cb.from as Record<string, unknown> | undefined)?.id || '').trim();
        const msgObj = cb.message as Record<string, unknown> | undefined;
        const chatId = String((msgObj?.chat as Record<string, unknown> | undefined)?.id || '').trim();
        const ownerUserId = resolveOwnerUserForTelegramSender(appDb, chatId, fromUserId);
        if (!ownerUserId) {
          await callTelegramApi(
            'answerCallbackQuery',
            { callback_query_id: String(cb.id || ''), text: '仅管理员可用', show_alert: true },
            { botToken: token, fetchFn: effectiveFetch, dryRun: false }
          );
          return { action: 'owner_callback_denied' };
        }
        const res = options.onOwnerFeedbackCallback
          ? await options.onOwnerFeedbackCallback({ ownerUserId, chatId, tgUserId: fromUserId, callbackData: data })
          : undefined;
        await callTelegramApi(
          'answerCallbackQuery',
          { callback_query_id: String(cb.id || ''), text: res?.callbackToast || '已处理' },
          { botToken: token, fetchFn: effectiveFetch, dryRun: false }
        );
        await sendOwnerTgReply(chatId, res);
        return { action: 'owner_feedback_handled', owner_user_id: ownerUserId };
      }
      return handleOfficialTelegramUpdate(appDb, upd, { botToken: token, fetchFn: effectiveFetch, dryRun: false });
    }

    const msg = upd.message as Record<string, unknown> | undefined;
    const text = String(msg?.text || '').trim();
    if (msg && text && !text.startsWith('/start') && options.onOwnerPrivateMessage) {
      const chatObj = msg.chat as Record<string, unknown> | undefined;
      const chatId = String(chatObj?.id || '').trim();
      const chatType = String(chatObj?.type || 'private').trim();
      const tgUserId = String((msg.from as Record<string, unknown> | undefined)?.id || '').trim();
      if (chatType === 'private' || chatId === tgUserId) {
        const ownerUserId = resolveOwnerUserForTelegramSender(appDb, chatId, tgUserId);
        if (ownerUserId) {
          const replyToText = String((msg.reply_to_message as Record<string, unknown> | undefined)?.text || '').trim();
          const res = await options.onOwnerPrivateMessage({
            ownerUserId, chatId, tgUserId, text, ...(replyToText ? { replyToText } : {}),
          });
          await sendOwnerTgReply(chatId, res);
          return { action: 'owner_chat_handled', owner_user_id: ownerUserId };
        }
      }
    }

    return handleOfficialTelegramUpdate(appDb, upd, { botToken: token, fetchFn: effectiveFetch, dryRun: false });
  }

  async function clearWebhookOnConflict() {
    if (webhookCleared) return;
    webhookCleared = true;
    await callTelegramApi('deleteWebhook', { drop_pending_updates: false }, { botToken: token, fetchFn: effectiveFetch, dryRun: false });
    log('info', 'Cleared conflicting Telegram webhook (409) to resume getUpdates polling');
  }

  async function pollOnce() {
    if (!token || stopped) return { ok: false, skipped: true, updates: 0 };
    inFlight = true;
    const ac = new AbortController();
    currentAc = ac;
    const t = setTimeout(() => ac.abort(new Error('Telegram getUpdates timeout')), safeReqTimeoutMs);
    t.unref?.();

    try {
      const resp = await effectiveFetch(`https://api.telegram.org/bot${token}/getUpdates`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          timeout: safePollSec,
          allowed_updates: ['message', 'callback_query'],
          ...(offset > 0 ? { offset } : {}),
        }),
        signal: ac.signal,
      });

      const json = (await resp.json().catch(() => ({}))) as { ok?: boolean; description?: string; result?: Array<Record<string, unknown>> };
      if (!resp.ok || json.ok !== true) {
        const desc = String(json.description || `HTTP_${resp.status}`);
        if (resp.status === 409 && /webhook/i.test(desc)) await clearWebhookOnConflict();
        throw new Error(`getUpdates failed (${resp.status}): ${desc}`);
      }

      consecutiveErrors = 0;
      lastError = '';
      lastPollAt = new Date().toISOString();
      const updates = Array.isArray(json.result) ? json.result : [];

      for (const upd of updates) {
        const uid = Number(upd.update_id);
        if (Number.isFinite(uid) && uid >= offset) offset = uid + 1;
        await processUpdate(upd);
        processedUpdates += 1;
      }
      return { ok: true, updates: updates.length, offset };
    } catch (err) {
      if (stopped) return { ok: false, stopped: true, updates: 0 };
      consecutiveErrors += 1;
      lastError = sanitizeTelegramSecret((err as Error)?.message || err, token);
      const backoffMs = schedule[Math.min(consecutiveErrors - 1, schedule.length - 1)] ?? 5000;
      if (consecutiveErrors <= 3 || consecutiveErrors % 10 === 0) {
        log('warn', `poll error #${consecutiveErrors} (retry ${backoffMs}ms): ${lastError}`);
      }
      return { ok: false, updates: 0, error: lastError, backoffMs };
    } finally {
      clearTimeout(t);
      if (currentAc === ac) currentAc = null;
      inFlight = false;
    }
  }

  function scheduleNext(delayMs: number) {
    if (stopped) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(async () => {
      timer = null;
      if (stopped) return;
      const res = await pollOnce();
      if (!stopped) scheduleNext(res.ok ? idleDelayMs : (res.backoffMs ?? 5000));
    }, Math.max(0, delayMs));
    timer.unref?.();
  }

  return {
    start() {
      if (!token || started || stopped) return false;
      started = true;
      scheduleNext(0);
      return true;
    },
    stop() {
      stopped = true;
      started = false;
      if (timer) { clearTimeout(timer); timer = null; }
      currentAc?.abort(new Error('Poller stopped'));
      currentAc = null;
    },
    pollOnce,
    processUpdate,
    getState: () => ({ started, stopped, inFlight, offset, consecutiveErrors, lastError, lastPollAt, processedUpdates }),
  };
}
