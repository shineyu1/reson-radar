/**
 * Telegram Delivery & Read-Only Main `app.db` Lookup Helpers for Launchpad Agent.
 * - Opens Reson main `app.db` strictly in `{ readOnly: true }` mode to avoid write locks.
 * - Reuses `OFFICIAL_TG_BOT_TOKEN` + `user_delivery_channels` (Channel A) and
 *   `RESON_TG_BROADCAST_BOT_TOKEN` + `RESON_TG_GROUP_CHAT_ID` + `RESON_TG_TOPIC_FLAP`/`SIGNALS` (Channel B).
 * - Checks `app.db:tg_group_broadcast_log` to prevent duplicate group broadcasts with `flap-monitor`.
 */

import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  sendTelegramMessage,
  type TelegramBuiltMessage,
  type TelegramSendResult,
} from '../delivery/telegram-bot.js';
import { readChannelConfig } from '../delivery/channel-secrets.js';

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_RETRY_BASE_MS = 800;
const MAX_RETRY_AFTER_MS = 30_000;

export interface TelegramTarget {
  botToken: string;
  chatId: string;
  messageThreadId?: number;
  source: 'user_push' | 'group_broadcast';
}

export function isTgFlagEnabled(raw: string | undefined, defaultOn = true): boolean {
  const v = String(raw ?? '').trim().toLowerCase();
  if (!v) return defaultOn;
  return v !== '0' && v !== 'false' && v !== 'off' && v !== 'no';
}

export function resolveBroadcastTopicId(env: Record<string, string | undefined>): number {
  const flap = Number(String(env.RESON_TG_TOPIC_FLAP || '').trim());
  if (Number.isInteger(flap) && flap > 0) return flap;
  const sig = Number(String(env.RESON_TG_TOPIC_SIGNALS || '').trim());
  if (Number.isInteger(sig) && sig > 0) return sig;
  return 0;
}

export function withMainAppDbReadOnly<T>(
  mainAppDb: DatabaseSync | undefined,
  mainAppDbPath: string,
  fn: (db: DatabaseSync) => T,
  fallback: T
): T {
  if (mainAppDb) {
    try {
      return fn(mainAppDb);
    } catch {
      return fallback;
    }
  }
  if (!mainAppDbPath || !fs.existsSync(mainAppDbPath)) return fallback;
  let roDb: DatabaseSync | null = null;
  try {
    roDb = new DatabaseSync(mainAppDbPath, { readOnly: true });
    return fn(roDb);
  } catch {
    return fallback;
  } finally {
    try {
      roDb?.close();
    } catch {
      // ignore close errors
    }
  }
}

export function queryChannelATargets(
  env: Record<string, string | undefined>,
  mainAppDb: DatabaseSync | undefined,
  mainAppDbPath: string
): TelegramTarget[] {
  if (!isTgFlagEnabled(env.LAUNCHPAD_TG_USER_PUSH_ENABLED, true)) return [];
  const officialToken = String(env.OFFICIAL_TG_BOT_TOKEN || '').trim();
  const rows = withMainAppDbReadOnly(
    mainAppDb,
    mainAppDbPath,
    (db) => {
      const hasTable = db
        .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='user_delivery_channels' LIMIT 1`)
        .get() as { ok?: number } | undefined;
      if (!hasTable?.ok) return [] as Array<{ config_json?: string }>;
      return db
        .prepare(`SELECT config_json FROM user_delivery_channels WHERE channel_type = 'telegram_official' AND enabled = 1`)
        .all() as Array<{ config_json?: string }>;
    },
    [] as Array<{ config_json?: string }>
  );

  const seen = new Set<string>();
  const targets: TelegramTarget[] = [];
  for (const row of rows) {
    const cfg = readChannelConfig(row.config_json, env);
    const chatId = String(cfg.chat_id || '').trim();
    const botToken = String(cfg.bot_token || '').trim() || officialToken;
    if (!chatId || !botToken) continue;
    const rawTopic = Number(cfg.topic_id || 0);
    const messageThreadId = Number.isInteger(rawTopic) && rawTopic > 0 ? rawTopic : undefined;
    const key = `${botToken}:${chatId}:${messageThreadId ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ botToken, chatId, messageThreadId, source: 'user_push' });
  }
  return targets;
}

export function resolveChannelBTarget(env: Record<string, string | undefined>): TelegramTarget | null {
  if (!isTgFlagEnabled(env.LAUNCHPAD_TG_BROADCAST_ENABLED, true)) return null;
  const botToken = String(env.RESON_TG_BROADCAST_BOT_TOKEN || '').trim();
  const chatId = String(env.RESON_TG_GROUP_CHAT_ID || '').trim();
  if (!botToken || !chatId) return null;
  const topicId = resolveBroadcastTopicId(env);
  return {
    botToken,
    chatId,
    ...(topicId > 0 ? { messageThreadId: topicId } : {}),
    source: 'group_broadcast',
  };
}

export function checkGroupBroadcastCollision(
  mainAppDb: DatabaseSync | undefined,
  mainAppDbPath: string,
  tokenAddress?: string,
  txHash?: string
): boolean {
  const needles = [tokenAddress, txHash]
    .map((s) => String(s || '').trim().toLowerCase())
    .filter((s) => s.length >= 10);
  if (needles.length === 0) return false;

  return withMainAppDbReadOnly(
    mainAppDb,
    mainAppDbPath,
    (db) => {
      const hasTable = db
        .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='tg_group_broadcast_log' LIMIT 1`)
        .get() as { ok?: number } | undefined;
      if (!hasTable?.ok) return false;
      const stmt = db.prepare(`SELECT 1 AS ok FROM tg_group_broadcast_log WHERE LOWER(dedupe_key) LIKE ? LIMIT 1`);
      for (const n of needles) {
        const hit = stmt.get(`%${n}%`) as { ok?: number } | undefined;
        if (hit?.ok) return true;
      }
      return false;
    },
    false
  );
}

export async function sendTelegramWithRetry(params: {
  botToken: string;
  chatId: string;
  messageThreadId?: number;
  message: TelegramBuiltMessage;
  env: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
  maxRetries?: number;
  retryBaseMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
}): Promise<TelegramSendResult> {
  const maxRetries = Math.max(0, params.maxRetries ?? DEFAULT_MAX_RETRIES);
  const retryBaseMs = Math.max(1, params.retryBaseMs ?? DEFAULT_RETRY_BASE_MS);
  const sleep = params.sleepFn ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  let lastRes: TelegramSendResult = { ok: false, sent: false, dryRun: false, error: 'NO_ATTEMPT' };
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    lastRes = await sendTelegramMessage({
      botToken: params.botToken,
      chatId: params.chatId,
      messageThreadId: params.messageThreadId,
      text: params.message.text,
      replyMarkup: params.message.reply_markup ?? null,
      fetchFn: params.fetchFn,
      dryRun: false,
      bypassEnvDryRun: Boolean(params.fetchFn),
      timeoutMs: params.timeoutMs ?? 10_000,
      env: { ...params.env, DELIVERY_DRY_RUN: '0' },
    });

    if (lastRes.ok && lastRes.sent) return lastRes;
    if (attempt >= maxRetries) return lastRes;

    const status = lastRes.status ?? 0;
    const is429 = status === 429;
    const is5xx = status >= 500 && status < 600;
    const isTransient = Boolean(lastRes.timedOut) || String(lastRes.error || '').startsWith('NETWORK_ERROR');
    if (!is429 && !is5xx && !isTransient) return lastRes;

    const delayMs = is429
      ? Math.min(MAX_RETRY_AFTER_MS, Math.max(1, lastRes.retryAfterSeconds ?? 1) * 1000)
      : Math.min(MAX_RETRY_AFTER_MS, retryBaseMs * (2 ** attempt));
    await sleep(delayMs);
  }
  return lastRes;
}
