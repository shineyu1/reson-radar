/**
 * User Delivery Channels CRUD, Studio 5-Channel Cap & Irreversible Secret Masking.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { DELIVERY_LIMITS } from '@reson/core';
import { HttpError } from '../middleware/envelope.js';
import { isValidHhMm } from './official-tg-utils.js';
import { writeChannelConfigJson } from './channel-secrets.js';
import {
  mergeAlertPrefs,
  parseAlertPrefs,
  safeJsonParse,
  type ChannelAlertPrefs,
} from './alert-prefs.js';
import { resolveInheritedChannelRules } from './user-pref-defaults.js';
import {
  applyChannelConfigPatch,
  buildChannelConfigForCreate,
  countUserCustomChannels,
  maskChannelConfig,
  normalizeChannelType,
} from './channel-config.js';
import {
  countAllChannelsTodayPushes,
  countChannelTodayPushes,
  normalizePushScope,
  resolveChannelDailyPushCap,
  resolveChannelPushScope,
  type PushScopeMode,
} from './pod4-push-guard.js';

export { type PushScopeMode };
export {
  DEFAULT_QUIET_START,
  DEFAULT_QUIET_END,
  DEFAULT_DIGEST_TIME,
  DEFAULT_ALERT_PREFS,
  mergeAlertPrefs,
  parseAlertPrefs,
  safeJsonParse,
  type ChannelAlertPrefs,
} from './alert-prefs.js';
export {
  countUserCustomChannels,
  isCustomTelegramChannel,
  isManagedOfficialTelegramConfig,
  maskChannelConfig,
  normalizeChannelType,
} from './channel-config.js';

type EnvMap = Record<string, string | undefined>;

/** User-manageable channels: browser desktop notification (free built-in), Feishu webhook & Telegram. */
export const ALLOWED_USER_CHANNEL_TYPES = Object.freeze(['web_browser', 'telegram_official', 'feishu_webhook'] as const);
export type UserChannelType = (typeof ALLOWED_USER_CHANNEL_TYPES)[number];
export type StoredChannelType = UserChannelType;

export interface DeliveryChannelRow {
  id: string;
  user_id: string;
  name: string;
  channel_type: StoredChannelType;
  tier: 'free' | 'pro_personal' | 'pro_curator';
  delay_seconds: number;
  enabled: number;
  config_json: string;
  topic_filter_json: string;
  quiet_hours_start: string;
  quiet_hours_end: string;
  timezone: string;
  bypass_quiet_for_critical: number;
  alert_prefs_json?: string;
  daily_digest_time?: string;
  last_digest_sent_date?: string;
  lang: 'zh' | 'en';
  created_at: string;
  updated_at: string;
}

function scopeToTopics(scope: PushScopeMode): string[] {
  if (scope === 'watchlist_only') return ['watchlist'];
  if (scope === 'watchlist_plus_s') return ['watchlist_plus_s'];
  return ['all'];
}

export function isWatchlistOnlyTopics(topics: string[]): boolean {
  return topics.includes('watchlist') || topics.includes('tracking_only');
}

export function projectDeliveryChannelDto(
  row: DeliveryChannelRow,
  todaySentCount = 0,
  env: EnvMap = process.env,
) {
  const topicFilter = safeJsonParse<string[]>(row.topic_filter_json, []);
  const pushScope = resolveChannelPushScope(row);
  const dailyPushCap = resolveChannelDailyPushCap(row);
  return {
    id: row.id,
    user_id: row.user_id,
    name: row.name,
    channel_type: row.channel_type,
    tier: row.tier,
    delay_seconds: Number(row.delay_seconds || 0),
    enabled: Number(row.enabled) === 1,
    lang: row.lang || 'zh',
    quiet_hours_start: row.quiet_hours_start || '',
    quiet_hours_end: row.quiet_hours_end || '',
    timezone: row.timezone || 'Asia/Shanghai',
    bypass_quiet_for_critical: Number(row.bypass_quiet_for_critical ?? 1) === 1,
    alert_prefs: parseAlertPrefs(row.alert_prefs_json),
    daily_digest_time: String(row.daily_digest_time || ''),
    last_digest_sent_date: String(row.last_digest_sent_date || ''),
    config_masked: maskChannelConfig(row.channel_type, row.config_json, env),
    topic_filter: topicFilter,
    watchlist_only: pushScope === 'watchlist_only',
    push_scope: pushScope,
    daily_push_cap: dailyPushCap,
    today_sent_count: todaySentCount,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function listUserDeliveryChannels(
  appDb: DatabaseSync,
  userId: string,
  nowMs = Date.now(),
  env: EnvMap = process.env,
) {
  const rows = appDb.prepare(`
    SELECT * FROM user_delivery_channels
    WHERE user_id = ? AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
    ORDER BY CASE WHEN channel_type = 'web_browser' THEN 0 ELSE 1 END, created_at DESC
  `).all(userId) as unknown as DeliveryChannelRow[];
  const todayCounts = countAllChannelsTodayPushes(appDb, userId, nowMs);
  return rows.map((r) => projectDeliveryChannelDto(r, todayCounts.get(r.id) ?? 0, env));
}

export function createUserDeliveryChannel(
  appDb: DatabaseSync,
  userId: string,
  userTier: 'free' | 'pro_personal' | 'pro_curator',
  isOwner: boolean,
  input: {
    name: string;
    channel_type: string;
    config: Record<string, unknown>;
    enabled?: boolean;
    topic_filter?: string[];
    watchlist_only?: boolean;
    push_scope?: PushScopeMode;
    daily_push_cap?: number;
    quiet_hours_start?: string;
    quiet_hours_end?: string;
    timezone?: string;
    bypass_quiet_for_critical?: boolean;
    daily_digest_time?: string;
    alert_prefs?: Partial<ChannelAlertPrefs>;
    lang?: 'zh' | 'en';
  },
  nowMs = Date.now(),
  env: EnvMap = process.env
) {
  const chType = normalizeChannelType(input.channel_type);
  if (chType !== 'web_browser' && chType !== 'feishu_webhook' && chType !== 'telegram_official') {
    throw new HttpError(400, 'UNSUPPORTED_CHANNEL_TYPE', 'Channels only support web_browser, feishu_webhook or telegram');
  }

  // Built-in browser desktop notification channel is FREE for all authenticated users and idempotent (one per user).
  if (chType === 'web_browser') {
    const existingWeb = appDb
      .prepare(`SELECT * FROM user_delivery_channels WHERE user_id = ? AND channel_type = 'web_browser' LIMIT 1`)
      .get(userId) as unknown as DeliveryChannelRow | undefined;
    if (existingWeb) {
      const nextEnabled = input.enabled === false ? 0 : 1;
      const nextName = String(input.name || '').trim() || existingWeb.name || '浏览器桌面通知';
      const nowIso = new Date(nowMs).toISOString();
      appDb
        .prepare(`UPDATE user_delivery_channels SET name = ?, enabled = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
        .run(nextName, nextEnabled, nowIso, existingWeb.id, userId);
      const updated = appDb
        .prepare(`SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?`)
        .get(existingWeb.id, userId) as unknown as DeliveryChannelRow;
      return projectDeliveryChannelDto(updated, countChannelTodayPushes(appDb, existingWeb.id, nowMs), env);
    }
  } else {
    const maxCustom = isOwner
      ? 99
      : userTier === 'pro_curator'
        ? DELIVERY_LIMITS.studioMaxChannels
        : userTier === 'pro_personal'
          ? 2
          : 0;
    if (maxCustom <= 0) {
      throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Custom channels require Pro tier');
    }

    if (countUserCustomChannels(appDb, userId, env) >= maxCustom) {
      throw new HttpError(429, 'CHANNEL_QUOTA_EXCEEDED', `Maximum ${maxCustom} custom channels allowed`);
    }
  }

  const name = String(input.name || (chType === 'web_browser' ? '浏览器桌面通知' : '')).trim();
  if (!name || name.length > 100) {
    throw new HttpError(400, 'INVALID_CHANNEL_NAME', 'Channel name must be 1..100 characters');
  }

  const configPayload = buildChannelConfigForCreate(chType, input.config);
  const id = chType === 'web_browser'
    ? `ch_web_browser_${userId}`
    : chType === 'feishu_webhook'
      ? `ch_feishu_${crypto.randomBytes(5).toString('hex')}`
      : `ch_tg_${crypto.randomBytes(5).toString('hex')}`;
  const nowIso = new Date(nowMs).toISOString();
  const lang = input.lang === 'en' ? 'en' : 'zh';

  const explicitScope = normalizePushScope(input.push_scope);
  const initialTopics = explicitScope
    ? scopeToTopics(explicitScope)
    : input.watchlist_only !== undefined
      ? (input.watchlist_only ? ['watchlist'] : ['all'])
      : Array.isArray(input.topic_filter) && input.topic_filter.length > 0
        ? input.topic_filter.slice(0, 20)
        : ['watchlist_plus_s'];

  // New channels inherit the same unified rule defaults (quiet 23:30–08:00, daily digest 09:00,
  // tracked alerts on, featured picks opt-in OFF) unless the user saved user-level defaults before
  // binding any channel — then those saved values (incl. `featured_project_alert`) win.
  const inherited = resolveInheritedChannelRules(appDb, userId, input);
  const quietStart = inherited.quietStart;
  const quietEnd = inherited.quietEnd;
  if (!isValidHhMm(quietStart) || !isValidHhMm(quietEnd)) {
    throw new HttpError(400, 'INVALID_QUIET_HOURS', 'quiet_hours_start and quiet_hours_end must be HH:MM or empty');
  }
  const digestTime = inherited.digestTime;
  if (!isValidHhMm(digestTime)) {
    throw new HttpError(400, 'INVALID_DIGEST_TIME', 'daily_digest_time must be HH:MM or empty');
  }
  const alertPrefsJson = inherited.alertPrefsJson;

  appDb.prepare(`
    INSERT INTO user_delivery_channels (
      id, user_id, name, channel_type, tier, delay_seconds, enabled, config_json,
      topic_filter_json, quiet_hours_start, quiet_hours_end, timezone,
      bypass_quiet_for_critical, alert_prefs_json, daily_digest_time, lang, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, userId, name, chType, userTier, input.enabled === false ? 0 : 1,
    writeChannelConfigJson(configPayload, env),
    JSON.stringify(initialTopics),
    quietStart, quietEnd,
    String(input.timezone || 'Asia/Shanghai'),
    inherited.bypass ? 1 : 0, alertPrefsJson, digestTime, lang, nowIso, nowIso
  );

  const saved = appDb.prepare(`SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?`).get(id, userId) as unknown as DeliveryChannelRow;
  return projectDeliveryChannelDto(saved, 0, env);
}

export function updateUserDeliveryChannel(
  appDb: DatabaseSync,
  userId: string,
  channelId: string,
  patch: Record<string, unknown>,
  nowMs = Date.now(),
  env: EnvMap = process.env
) {
  const existing = appDb.prepare(`
    SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?
  `).get(channelId, userId) as unknown as DeliveryChannelRow | undefined;
  if (!existing) throw new HttpError(404, 'CHANNEL_NOT_FOUND', `Channel not found: ${channelId}`);

  const nextCfg = applyChannelConfigPatch(existing, patch.config, env);

  const nextName = patch.name !== undefined ? String(patch.name).trim() || existing.name : existing.name;
  const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled;
  const patchScope = normalizePushScope(patch.push_scope);
  const nextTopics = patchScope
    ? JSON.stringify(scopeToTopics(patchScope))
    : patch.watchlist_only !== undefined
      ? JSON.stringify(patch.watchlist_only ? ['watchlist'] : ['all'])
      : Array.isArray(patch.topic_filter)
        ? JSON.stringify(patch.topic_filter.slice(0, 20))
        : existing.topic_filter_json;
  const nextQuietStart = String(patch.quiet_hours_start ?? existing.quiet_hours_start ?? '').trim();
  const nextQuietEnd = String(patch.quiet_hours_end ?? existing.quiet_hours_end ?? '').trim();
  if (!isValidHhMm(nextQuietStart) || !isValidHhMm(nextQuietEnd)) {
    throw new HttpError(400, 'INVALID_QUIET_HOURS', 'quiet_hours_start and quiet_hours_end must be HH:MM or empty');
  }
  const nextDigestTime = patch.daily_digest_time !== undefined
    ? String(patch.daily_digest_time || '').trim()
    : String(existing.daily_digest_time || '').trim();
  if (!isValidHhMm(nextDigestTime)) {
    throw new HttpError(400, 'INVALID_DIGEST_TIME', 'daily_digest_time must be HH:MM or empty');
  }
  const nextAlertPrefsJson = JSON.stringify(mergeAlertPrefs(existing.alert_prefs_json, patch.alert_prefs, patch.daily_push_cap));
  const nowIso = new Date(nowMs).toISOString();

  appDb.prepare(`
    UPDATE user_delivery_channels
    SET name = ?, enabled = ?, config_json = ?, topic_filter_json = ?,
        quiet_hours_start = ?, quiet_hours_end = ?, timezone = ?,
        bypass_quiet_for_critical = ?, alert_prefs_json = ?, daily_digest_time = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(
    nextName, nextEnabled, writeChannelConfigJson(nextCfg, env), nextTopics,
    nextQuietStart, nextQuietEnd,
    String(patch.timezone ?? existing.timezone),
    patch.bypass_quiet_for_critical !== undefined ? (patch.bypass_quiet_for_critical ? 1 : 0) : existing.bypass_quiet_for_critical,
    nextAlertPrefsJson, nextDigestTime,
    nowIso, channelId, userId
  );

  const updated = appDb.prepare(`SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?`).get(channelId, userId) as unknown as DeliveryChannelRow;
  return projectDeliveryChannelDto(updated, countChannelTodayPushes(appDb, channelId, nowMs), env);
}

export function deleteUserDeliveryChannel(appDb: DatabaseSync, userId: string, channelId: string) {
  const existing = appDb
    .prepare(`SELECT id, channel_type FROM user_delivery_channels WHERE id = ? AND user_id = ?`)
    .get(channelId, userId) as { id?: string; channel_type?: string } | undefined;
  if (!existing?.id) throw new HttpError(404, 'CHANNEL_NOT_FOUND', `Channel not found: ${channelId}`);
  if (existing.channel_type === 'web_browser') {
    throw new HttpError(400, 'CANNOT_DELETE_WEB_CHANNEL', 'Built-in web_browser channel cannot be deleted; toggle enabled=false instead');
  }

  appDb.exec('BEGIN IMMEDIATE');
  try {
    const outRes = appDb.prepare(`DELETE FROM delivery_outbox WHERE channel_id = ? AND user_id = ?`).run(channelId, userId);
    appDb.prepare(`DELETE FROM user_delivery_channels WHERE id = ? AND user_id = ?`).run(channelId, userId);
    appDb.exec('COMMIT');
    return { deleted: true, id: channelId, deleted_outbox_count: Number(outRes.changes || 0) };
  } catch (err) {
    try { appDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}
