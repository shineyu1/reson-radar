/**
 * User Delivery Channel Config Normalization, Validation, Masking & Quota Helpers.
 * Sensitive fields are read/written through `channel-secrets` (AES-256-GCM at rest when keyed).
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { validateFeishuWebhookUrl } from './feishu-webhook.js';
import { readChannelConfig } from './channel-secrets.js';

type EnvMap = Record<string, string | undefined>;
const TG_BOT_TOKEN_RE = /^\d{6,15}:[A-Za-z0-9_-]{20,64}$/;
const TG_CHAT_ID_RE = /^-?\d{4,20}$/;

export function normalizeChannelType(raw: unknown): string {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'web' || s === 'browser' || s === 'web_browser') return 'web_browser';
  if (s === 'telegram' || s === 'official_telegram' || s === 'telegram_official') return 'telegram_official';
  if (s === 'feishu_webhook' || s === 'feishu') return 'feishu_webhook';
  return s;
}

function maskUrlToken(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length > 0) {
      const last = parts[parts.length - 1]!;
      parts[parts.length - 1] = `****${last.length >= 6 ? last.slice(-4) : ''}`;
      u.pathname = '/' + parts.join('/');
    }
    return u.toString();
  } catch {
    return '****';
  }
}

export function maskChannelConfig(
  channelType: string,
  rawConfig: unknown,
  env: EnvMap = process.env,
): Record<string, unknown> {
  if (channelType === 'web_browser') {
    return { mode: 'browser_notification', local_only: true };
  }
  const cfg = readChannelConfig(rawConfig, env);
  if (channelType === 'feishu_webhook') {
    const url = String(cfg.webhook_url || '');
    const secret = String(cfg.secret || '');
    return {
      webhook_url: url ? maskUrlToken(url) : '',
      has_webhook_url: Boolean(url),
      secret: secret ? '****' : '',
      has_secret: Boolean(secret),
    };
  }
  const botToken = String(cfg.bot_token || '');
  const isCustom = Boolean(botToken) || cfg.custom_bot === true;
  return {
    chat_id: String(cfg.chat_id || ''),
    topic_id: cfg.topic_id ? String(cfg.topic_id) : '',
    username: String(cfg.username || ''),
    custom_bot: isCustom,
    has_bot_token: Boolean(botToken),
    managed_by_official_bot: !isCustom,
  };
}

/** Official Bot bindings never carry `bot_token`; custom self-hosted bots always do. */
export function isManagedOfficialTelegramConfig(
  rawConfigJson: unknown,
  env: EnvMap = process.env,
): boolean {
  const cfg = readChannelConfig(rawConfigJson, env);
  if (cfg.managed_by_official_bot === true) return true;
  return !String(cfg.bot_token || '').trim() && cfg.custom_bot !== true;
}

export function isOfficialManagedTelegramChannel(
  row: { id?: string; channel_type?: string; config_json?: unknown },
  env: EnvMap = process.env,
): boolean {
  if (row.channel_type !== 'telegram_official') return false;
  if (String(row.id || '').startsWith('ch_tg_official_')) return true;
  return isManagedOfficialTelegramConfig(row.config_json, env);
}

export function isCustomTelegramChannel(
  row: { channel_type?: string; config_json?: unknown },
  env: EnvMap = process.env,
): boolean {
  if (row.channel_type !== 'telegram_official') return false;
  return Boolean(String(readChannelConfig(row.config_json, env).bot_token || '').trim());
}

/**
 * Counts user-configured custom channels (Feishu webhooks + self-hosted Telegram bots).
 * The platform-managed official Telegram binding is FREE and does NOT consume this quota.
 */
export function countUserCustomChannels(appDb: DatabaseSync, userId: string, env: EnvMap = process.env): number {
  const rows = appDb
    .prepare(
      `SELECT channel_type, config_json FROM user_delivery_channels
       WHERE user_id = ? AND channel_type IN ('feishu_webhook', 'telegram_official')`,
    )
    .all(userId) as Array<{ channel_type?: string; config_json?: unknown }>;
  return rows.filter((r) => r.channel_type === 'feishu_webhook' || isCustomTelegramChannel(r, env)).length;
}

function buildTelegramBotConfig(input: Record<string, unknown>): Record<string, unknown> {
  const botToken = String(input.bot_token || '').trim();
  const chatId = String(input.chat_id || '').trim();
  const rawTopic = String(input.topic_id || '').trim();
  if (!TG_BOT_TOKEN_RE.test(botToken)) {
    throw new HttpError(400, 'INVALID_BOT_TOKEN', '请填写正确的 Telegram Bot Token（格式如 123456:ABC...）');
  }
  if (!TG_CHAT_ID_RE.test(chatId)) {
    throw new HttpError(400, 'INVALID_CHAT_ID', '请填写正确的 Telegram Chat ID（纯数字或 -100 开头的群 ID）');
  }
  const topicId = rawTopic ? Number.parseInt(rawTopic, 10) : 0;
  return {
    bot_token: botToken,
    chat_id: chatId,
    ...(topicId > 0 ? { topic_id: topicId } : {}),
    custom_bot: true,
  };
}

export function buildChannelConfigForCreate(chType: string, config: Record<string, unknown> | undefined): Record<string, unknown> {
  if (chType === 'web_browser') {
    return { mode: 'browser_notification' };
  }
  const input = config && typeof config === 'object' ? config : {};
  if (chType === 'feishu_webhook') {
    const webhookUrl = validateFeishuWebhookUrl(input.webhook_url);
    const secret = String(input.secret || '').trim().slice(0, 256);
    return { webhook_url: webhookUrl, ...(secret ? { secret } : {}) };
  }
  return buildTelegramBotConfig(input);
}

export function applyChannelConfigPatch(
  existing: { id?: string; channel_type: string; config_json: string },
  patchConfig: unknown,
  env: EnvMap = process.env,
): Record<string, unknown> {
  const prevCfg = readChannelConfig(existing.config_json, env);
  if (!patchConfig || typeof patchConfig !== 'object' || Array.isArray(patchConfig)) return prevCfg;
  const incoming = patchConfig as Record<string, unknown>;

  if (existing.channel_type === 'feishu_webhook') {
    const rawUrl = typeof incoming.webhook_url === 'string' ? incoming.webhook_url.trim() : '';
    const nextUrl = rawUrl && !rawUrl.startsWith('****')
      ? validateFeishuWebhookUrl(rawUrl)
      : String(prevCfg.webhook_url || '');
    if (!nextUrl) throw new HttpError(400, 'INVALID_WEBHOOK_URL', 'Feishu webhook URL required');
    const rawSecret = typeof incoming.secret === 'string' ? incoming.secret.trim() : '';
    const nextSecret = incoming.clear_secret === true
      ? ''
      : rawSecret && rawSecret !== '****'
        ? rawSecret.slice(0, 256)
        : String(prevCfg.secret || '');
    return { webhook_url: nextUrl, ...(nextSecret ? { secret: nextSecret } : {}) };
  }

  if (existing.channel_type === 'telegram_official') {
    const touchesConfig = incoming.bot_token !== undefined || incoming.chat_id !== undefined || incoming.topic_id !== undefined;
    if (isOfficialManagedTelegramChannel(existing, env)) {
      if (touchesConfig) {
        throw new HttpError(
          400,
          'OFFICIAL_TG_MANAGED',
          'Official Telegram binding is managed via official-tg preferences/unbind, not custom bot config',
        );
      }
      return prevCfg;
    }
    const rawToken = typeof incoming.bot_token === 'string' ? incoming.bot_token.trim() : '';
    const nextBotToken = rawToken && rawToken !== '****' ? rawToken : String(prevCfg.bot_token || '');
    if (!TG_BOT_TOKEN_RE.test(nextBotToken)) {
      throw new HttpError(400, 'INVALID_BOT_TOKEN', '请填写正确的 Telegram Bot Token（格式如 123456:ABC...）');
    }
    const rawChat = typeof incoming.chat_id === 'string' ? incoming.chat_id.trim() : '';
    const nextChatId = rawChat || String(prevCfg.chat_id || '');
    if (!TG_CHAT_ID_RE.test(nextChatId)) {
      throw new HttpError(400, 'INVALID_CHAT_ID', '请填写正确的 Telegram Chat ID（纯数字或 -100 开头的群 ID）');
    }
    let topicId = prevCfg.topic_id ? Number(prevCfg.topic_id) : 0;
    if (incoming.topic_id !== undefined) {
      const parsed = Number.parseInt(String(incoming.topic_id ?? '').trim(), 10);
      topicId = Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
    }
    return {
      bot_token: nextBotToken,
      chat_id: nextChatId,
      ...(topicId > 0 ? { topic_id: topicId } : {}),
      custom_bot: true,
    };
  }

  return prevCfg;
}
