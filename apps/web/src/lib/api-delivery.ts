import { apiRequest } from './api-client';
import type { DeliveryChannel, DeliveryPrefDefaults, OfficialTelegramStatus, PushScopeMode } from '../types/api';

type AnyRec = Record<string, unknown>;

function parsePrefDefaults(raw: unknown): DeliveryPrefDefaults | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as AnyRec;
  const prefs = obj.alert_prefs && typeof obj.alert_prefs === 'object' ? (obj.alert_prefs as DeliveryChannel['alert_prefs']) : undefined;
  return {
    quiet_hours_start: typeof obj.quiet_hours_start === 'string' ? obj.quiet_hours_start : '',
    quiet_hours_end: typeof obj.quiet_hours_end === 'string' ? obj.quiet_hours_end : '',
    bypass_quiet_for_critical: obj.bypass_quiet_for_critical !== false && obj.bypass_quiet_for_critical !== 0,
    alert_prefs: prefs,
    daily_digest_time: typeof obj.daily_digest_time === 'string' ? obj.daily_digest_time : '',
    updated_at: typeof obj.updated_at === 'string' ? obj.updated_at : '',
  };
}

function parsePushScope(raw: unknown, watchlistOnly: boolean): PushScopeMode {
  if (raw === 'watchlist_plus_s' || raw === 'watchlist_only' || raw === 'all') return raw;
  return watchlistOnly ? 'watchlist_only' : 'watchlist_plus_s';
}

function normalizeChannelType(raw: unknown): DeliveryChannel['channel_type'] {
  const s = String(raw || '').toLowerCase();
  if (s === 'web' || s === 'browser' || s === 'web_browser') return 'web';
  if (s.includes('telegram') || s === 'tg') return 'telegram';
  return 'feishu';
}

function parseOfficialTelegram(raw: unknown): OfficialTelegramStatus | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as AnyRec;
  const bindingRaw = obj.binding && typeof obj.binding === 'object' ? (obj.binding as AnyRec) : null;
  return {
    bound: Boolean(obj.bound),
    bot_username: typeof obj.bot_username === 'string' ? obj.bot_username : null,
    binding: bindingRaw
      ? {
          user_id: String(bindingRaw.user_id || ''),
          channel_id: String(bindingRaw.channel_id || ''),
          telegram_user_id: String(bindingRaw.telegram_user_id || ''),
          telegram_chat_id: String(bindingRaw.telegram_chat_id || ''),
          telegram_username: String(bindingRaw.telegram_username || ''),
          quiet_hours_start: String(bindingRaw.quiet_hours_start || ''),
          quiet_hours_end: String(bindingRaw.quiet_hours_end || ''),
          timezone: String(bindingRaw.timezone || 'Asia/Shanghai'),
          bypass_quiet_for_critical: bindingRaw.bypass_quiet_for_critical !== false,
          alert_prefs: (bindingRaw.alert_prefs as DeliveryChannel['alert_prefs']) || undefined,
          daily_digest_time: String(bindingRaw.daily_digest_time || ''),
          enabled: bindingRaw.enabled !== false,
          tier: String(bindingRaw.tier || 'free'),
          updated_at: String(bindingRaw.updated_at || ''),
        }
      : null,
  };
}

export async function fetchDeliveryChannels(): Promise<{
  channels: DeliveryChannel[];
  tg_bot_username?: string | null;
  tg_bound?: boolean;
  official_telegram?: OfficialTelegramStatus;
  pref_defaults?: DeliveryPrefDefaults | null;
}> {
  const chRes = await apiRequest<AnyRec>('/api/v1/delivery/channels');
  const rawList = (Array.isArray(chRes.items) ? chRes.items : Array.isArray(chRes.channels) ? chRes.channels : []) as AnyRec[];
  const channels: DeliveryChannel[] = rawList.map((ch) => {
    const prefs = ch.alert_prefs && typeof ch.alert_prefs === 'object' ? (ch.alert_prefs as AnyRec) : undefined;
    const topics = Array.isArray(ch.topic_filter) ? ch.topic_filter : [];
    const cm = ch.config_masked && typeof ch.config_masked === 'object' ? (ch.config_masked as AnyRec) : {};
    const watchlistOnly = topics.length > 0 ? topics.includes('watchlist') || topics.includes('tracking_only') : Boolean(ch.watchlist_only);
    const pushScope = parsePushScope(ch.push_scope ?? prefs?.push_scope, watchlistOnly);
    const rawCap = ch.daily_push_cap ?? prefs?.daily_push_cap;
    const username = String(cm.username || '');
    const chatId = String(cm.chat_id || '');
    const webhookMasked = String(cm.webhook_url || '');
    const fallbackTarget = ch.channel_type === 'web_browser'
      ? 'Windows / Mac 桌面弹窗'
      : webhookMasked || (username ? `@${username.replace(/^@/, '')}` : chatId ? `Chat ${chatId}` : 'Configured');
    return {
      id: String(ch.id || ''),
      channel_type: normalizeChannelType(ch.channel_type),
      label: String(ch.name || ch.label || 'Channel'),
      target_masked: String(ch.target_masked || ch.masked_target || fallbackTarget),
      enabled: ch.enabled !== false && ch.enabled !== 0,
      watchlist_only: watchlistOnly,
      push_scope: pushScope,
      daily_push_cap: typeof rawCap === 'number' && Number.isFinite(rawCap) ? rawCap : 15,
      today_sent_count: typeof ch.today_sent_count === 'number' && Number.isFinite(ch.today_sent_count) ? ch.today_sent_count : 0,
      quiet_start_hour: typeof ch.quiet_start_hour === 'number' ? ch.quiet_start_hour : null,
      quiet_end_hour: typeof ch.quiet_end_hour === 'number' ? ch.quiet_end_hour : null,
      quiet_hours_start: typeof ch.quiet_hours_start === 'string' ? ch.quiet_hours_start : '',
      quiet_hours_end: typeof ch.quiet_hours_end === 'string' ? ch.quiet_hours_end : '',
      timezone: typeof ch.timezone === 'string' ? ch.timezone : 'Asia/Shanghai',
      bypass_quiet_for_critical: ch.bypass_quiet_for_critical !== false && ch.bypass_quiet_for_critical !== 0,
      alert_prefs: prefs as DeliveryChannel['alert_prefs'],
      daily_digest_time: typeof ch.daily_digest_time === 'string' ? ch.daily_digest_time : '',
      last_digest_sent_date: typeof ch.last_digest_sent_date === 'string' ? ch.last_digest_sent_date : '',
      created_at: typeof ch.created_at === 'string' ? ch.created_at : '',
      updated_at: typeof ch.updated_at === 'string' ? ch.updated_at : '',
      managed_by_official_bot: cm.managed_by_official_bot === true,
      custom_bot: cm.custom_bot === true || cm.has_bot_token === true,
      chat_id: chatId,
      topic_id: String(cm.topic_id || ''),
      username,
      has_secret: cm.has_secret === true,
      has_webhook_url: cm.has_webhook_url === true || Boolean(webhookMasked),
      webhook_masked: webhookMasked,
    };
  });
  const tgObj = chRes.official_telegram && typeof chRes.official_telegram === 'object' ? (chRes.official_telegram as AnyRec) : null;
  return {
    channels,
    tg_bot_username: typeof tgObj?.bot_username === 'string' ? tgObj.bot_username : null,
    tg_bound: Boolean(tgObj?.bound || tgObj?.connected),
    official_telegram: parseOfficialTelegram(tgObj),
    pref_defaults: parsePrefDefaults(chRes.pref_defaults),
  };
}

export function fetchDeliveryPreferences() {
  return apiRequest<{
    has_channels?: boolean;
    preferences?: DeliveryChannel | null;
    pref_defaults?: DeliveryPrefDefaults | null;
  }>('/api/v1/delivery/preferences');
}

export function initTgDeliveryBind(timezone = 'Asia/Shanghai') {
  return apiRequest<{
    deep_link: string;
    bot_username: string;
    token: string;
    expires_at?: string;
    ttl_seconds?: number;
  }>('/api/v1/delivery/official-tg/init', {
    method: 'POST',
    body: JSON.stringify({ timezone }),
  });
}

export function fetchOfficialTgStatus() {
  return apiRequest<OfficialTelegramStatus>('/api/v1/delivery/official-tg/status');
}

export function updateOfficialTgPreferences(patch: Record<string, unknown>) {
  return apiRequest<OfficialTelegramStatus>('/api/v1/delivery/official-tg/preferences', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function unbindOfficialTg() {
  return apiRequest<{ unbound?: boolean; channel_id?: string; deleted_outbox?: number }>('/api/v1/delivery/official-tg', {
    method: 'DELETE',
  });
}

export function createDeliveryChannel(payload: {
  channel_type: 'web' | 'feishu' | 'telegram';
  label: string;
  enabled?: boolean;
  target?: string;
  secret?: string;
  bot_token?: string;
  chat_id?: string;
  topic_id?: string;
  watchlist_only?: boolean;
  push_scope?: PushScopeMode;
  daily_push_cap?: number;
  quiet_hours_start?: string;
  quiet_hours_end?: string;
  daily_digest_time?: string;
  bypass_quiet_for_critical?: boolean;
}) {
  const scope = payload.push_scope ?? (payload.watchlist_only ? 'watchlist_only' : 'watchlist_plus_s');
  const config =
    payload.channel_type === 'web'
      ? { mode: 'browser_notification' }
      : payload.channel_type === 'telegram'
        ? {
            bot_token: payload.bot_token || '',
            chat_id: payload.chat_id || '',
            ...(payload.topic_id ? { topic_id: payload.topic_id } : {}),
          }
        : {
            webhook_url: payload.target || '',
            ...(payload.secret ? { secret: payload.secret } : {}),
          };
  const backendChannelType =
    payload.channel_type === 'web'
      ? 'web_browser'
      : payload.channel_type === 'feishu'
        ? 'feishu_webhook'
        : 'telegram';
  return apiRequest<{ channel: DeliveryChannel }>('/api/v1/delivery/channels', {
    method: 'POST',
    body: JSON.stringify({
      name: payload.label,
      channel_type: backendChannelType,
      config,
      ...(payload.enabled !== undefined ? { enabled: payload.enabled } : {}),
      watchlist_only: scope === 'watchlist_only',
      push_scope: scope,
      topic_filter: scope === 'watchlist_only' ? ['watchlist'] : ['all'],
      ...(payload.daily_push_cap !== undefined ? { daily_push_cap: payload.daily_push_cap } : {}),
      ...(payload.quiet_hours_start !== undefined ? { quiet_hours_start: payload.quiet_hours_start } : {}),
      ...(payload.quiet_hours_end !== undefined ? { quiet_hours_end: payload.quiet_hours_end } : {}),
      ...(payload.daily_digest_time !== undefined ? { daily_digest_time: payload.daily_digest_time } : {}),
      ...(payload.bypass_quiet_for_critical !== undefined ? { bypass_quiet_for_critical: payload.bypass_quiet_for_critical } : {}),
    }),
  });
}

export function updateDeliveryChannel(
  id: string,
  patch: Partial<{
    enabled: boolean;
    name: string;
    config: Record<string, unknown>;
    watchlist_only: boolean;
    push_scope: PushScopeMode;
    daily_push_cap: number;
    quiet_start_hour: number | null;
    quiet_end_hour: number | null;
    quiet_hours_start: string;
    quiet_hours_end: string;
    bypass_quiet_for_critical: boolean;
    alert_prefs: DeliveryChannel['alert_prefs'];
    daily_digest_time: string;
    label: string;
  }>
) {
  return apiRequest<{ channel: DeliveryChannel }>(`/api/v1/delivery/channels/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function updateAllDeliveryPreferences(patch: object) {
  return apiRequest<{
    updated: number;
    channels: DeliveryChannel[];
    defaults?: DeliveryPrefDefaults | null;
    has_channels?: boolean;
  }>('/api/v1/delivery/preferences', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function deleteDeliveryChannel(id: string) {
  return apiRequest<{ deleted?: boolean }>(`/api/v1/delivery/channels/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function sendDeliveryTestPush(channelId: string) {
  return apiRequest<{
    sent?: boolean;
    delivered?: boolean;
    mode?: string;
    detail?: string;
    channel_type?: string;
    outbox_id?: number;
    preview?: { title?: string; summary?: string };
  }>('/api/v1/delivery/test', {
    method: 'POST',
    body: JSON.stringify({ channel_id: channelId }),
  });
}
