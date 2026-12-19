/**
 * Official Telegram Bot (@your_reson_bot) Bind, Preferences & Update Handler.
 * Preserves all Pitfall #5 & #7 fixes:
 * - NEVER hardcodes fake bot username
 * - NEVER auto-upgrades Free users to Pro tier upon TG binding
 * - Strict AND check (`telegram_chat_id = ? AND telegram_user_id = ?`) on `cb:claimed:<handle>`
 * - Never persists `bot_token` inside `user_delivery_channels.config_json`
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { UserProjectStateRepository } from '@reson/db';
import { HttpError } from '../middleware/envelope.js';
import { computeUserPlanAndQuotas, type UserRow } from '../middleware/auth-context.js';
import type { EnvMap } from '../middleware/client-ip.js';
import { resolveOfficialBotUsername } from '../auth/auth-service.js';
import { mergeAlertPrefs, parseAlertPrefs } from './alert-prefs.js';
import { resolveInheritedChannelRules } from './user-pref-defaults.js';
import { isOfficialManagedTelegramChannel } from './channel-config.js';
import { readChannelConfig } from './channel-secrets.js';
import { callTelegramApi, isValidHhMm, isValidTimeZone } from './official-tg-utils.js';

export * from './official-tg-utils.js';

export const TG_BIND_TTL_SECONDS = 10 * 60;
export const TG_BIND_INIT_RATE_LIMIT_PER_MIN = 5;

export function initTelegramBind(
  appDb: DatabaseSync,
  userId: string,
  opts: { timezone?: string; nowMs?: number; botUsername?: string; env?: EnvMap } = {}
) {
  if (!userId) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const userRow = appDb.prepare(`SELECT * FROM users WHERE id = ? LIMIT 1`).get(userId) as unknown as UserRow | undefined;
  if (userRow && !computeUserPlanAndQuotas(userRow, nowMs).quotas.official_tg_allowed) {
    throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Official Telegram binding is not available on the current plan');
  }
  const botUsername = resolveOfficialBotUsername(opts.botUsername, env);
  if (!botUsername) {
    throw new HttpError(503, 'TG_BOT_NOT_CONFIGURED', 'Official Telegram Bot is not configured');
  }

  const oneMinAgoIso = new Date(nowMs - 60_000).toISOString();
  const recent = appDb.prepare(`
    SELECT COUNT(*) AS c FROM telegram_bind_tokens
    WHERE user_id = ? AND purpose = 'bind_push' AND created_at >= ?
  `).get(userId, oneMinAgoIso) as { c?: number };

  if (Number(recent?.c || 0) >= TG_BIND_INIT_RATE_LIMIT_PER_MIN) {
    throw new HttpError(429, 'RATE_LIMITED', 'Too many Telegram bind requests, please retry after 1 minute');
  }

  appDb.prepare(`
    UPDATE telegram_bind_tokens SET status = 'expired'
    WHERE user_id = ? AND purpose = 'bind_push' AND status = 'pending'
  `).run(userId);

  const token = crypto.randomBytes(18).toString('base64url');
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + TG_BIND_TTL_SECONDS * 1000).toISOString();

  appDb.prepare(`
    INSERT INTO telegram_bind_tokens (
      token, user_id, purpose, status, telegram_user_id, telegram_chat_id,
      telegram_username, telegram_first_name, created_at, expires_at, consumed_at
    ) VALUES (?, ?, 'bind_push', 'pending', '', '', '', '', ?, ?, '')
  `).run(token, userId, createdAt, expiresAt);

  return {
    token,
    bind_token: token,
    deep_link: `https://t.me/${botUsername}?start=bind_${token}`,
    bot_username: botUsername,
    timezone: isValidTimeZone(opts.timezone) ? String(opts.timezone) : 'Asia/Shanghai',
    expires_at: expiresAt,
    ttl_seconds: TG_BIND_TTL_SECONDS,
  };
}

function findOfficialTelegramRow(
  appDb: DatabaseSync,
  userId: string,
  env: EnvMap = process.env,
): Record<string, unknown> | undefined {
  const rows = appDb.prepare(`
    SELECT * FROM user_delivery_channels
    WHERE user_id = ? AND channel_type = 'telegram_official'
    ORDER BY updated_at DESC
  `).all(userId) as Array<Record<string, unknown>>;
  return rows.find((row) => isOfficialManagedTelegramChannel(row, env));
}

export function getTelegramBindStatus(
  appDb: DatabaseSync,
  userId: string,
  opts: { botUsername?: string; env?: EnvMap } = {}
) {
  const env = opts.env ?? process.env;
  const botUsername = resolveOfficialBotUsername(opts.botUsername, env);
  if (!userId) return { bound: false, binding: null, bot_username: botUsername };

  const row = findOfficialTelegramRow(appDb, userId, env);

  if (!row) return { bound: false, binding: null, bot_username: botUsername };
  const cfg = readChannelConfig(row.config_json, env);

  return {
    bound: true,
    bot_username: botUsername,
    binding: {
      user_id: String(row.user_id),
      channel_id: String(row.id),
      telegram_user_id: String(cfg.telegram_user_id || ''),
      telegram_chat_id: String(cfg.chat_id || ''),
      telegram_username: String(cfg.username || ''),
      quiet_hours_start: String(row.quiet_hours_start || ''),
      quiet_hours_end: String(row.quiet_hours_end || ''),
      timezone: String(row.timezone || 'Asia/Shanghai'),
      bypass_quiet_for_critical: Number(row.bypass_quiet_for_critical ?? 1) === 1,
      alert_prefs: parseAlertPrefs(row.alert_prefs_json),
      daily_digest_time: String(row.daily_digest_time || ''),
      enabled: Number(row.enabled ?? 1) === 1,
      tier: String(row.tier || 'free'),
      updated_at: String(row.updated_at || ''),
    },
  };
}

export function updateTelegramBindPreferences(
  appDb: DatabaseSync,
  userId: string,
  patch: Record<string, unknown>,
  opts: { nowMs?: number; env?: EnvMap } = {}
) {
  const env = opts.env ?? process.env;
  const existing = findOfficialTelegramRow(appDb, userId, env);

  if (!existing) throw new HttpError(404, 'TELEGRAM_NOT_BOUND', 'Telegram is not bound for this user');

  const disableQuiet = patch.quiet_hours_enabled === false;
  const quietStart = disableQuiet ? '' : String(patch.quiet_hours_start ?? existing.quiet_hours_start ?? '').trim();
  const quietEnd = disableQuiet ? '' : String(patch.quiet_hours_end ?? existing.quiet_hours_end ?? '').trim();
  const timezone = String(patch.timezone ?? existing.timezone ?? 'Asia/Shanghai').trim();
  const bypassCritical = patch.bypass_quiet_for_critical !== undefined
    ? (patch.bypass_quiet_for_critical ? 1 : 0)
    : Number(existing.bypass_quiet_for_critical ?? 1);
  const enabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : Number(existing.enabled ?? 1);

  if (!isValidHhMm(quietStart) || !isValidHhMm(quietEnd)) {
    throw new HttpError(400, 'INVALID_QUIET_HOURS', 'quiet_hours_start and quiet_hours_end must be HH:MM or empty');
  }
  if (!isValidTimeZone(timezone)) {
    throw new HttpError(400, 'INVALID_TIMEZONE', `Invalid timezone: ${timezone}`);
  }
  const digestTime = patch.daily_digest_time !== undefined
    ? String(patch.daily_digest_time || '').trim()
    : String(existing.daily_digest_time || '').trim();
  if (!isValidHhMm(digestTime)) {
    throw new HttpError(400, 'INVALID_DIGEST_TIME', 'daily_digest_time must be HH:MM or empty');
  }
  const alertPrefsJson = JSON.stringify(mergeAlertPrefs(existing.alert_prefs_json, patch.alert_prefs));

  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString();
  appDb.prepare(`
    UPDATE user_delivery_channels
    SET quiet_hours_start = ?, quiet_hours_end = ?, timezone = ?,
        bypass_quiet_for_critical = ?, alert_prefs_json = ?, daily_digest_time = ?, enabled = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(quietStart, quietEnd, timezone, bypassCritical, alertPrefsJson, digestTime, enabled, nowIso, existing.id as string, userId);

  return getTelegramBindStatus(appDb, userId, { env: opts.env });
}

export function unbindTelegram(
  appDb: DatabaseSync,
  userId: string,
  opts: { env?: EnvMap } = {}
) {
  const env = opts.env ?? process.env;
  const existing = findOfficialTelegramRow(appDb, userId, env);

  if (!existing) return { unbound: false, deleted_outbox: 0 };

  appDb.exec('BEGIN IMMEDIATE');
  try {
    appDb.prepare(`DELETE FROM user_delivery_channels WHERE id = ? AND user_id = ?`).run(String(existing.id), userId);
    const outRes = appDb.prepare(`DELETE FROM delivery_outbox WHERE channel_id = ? AND user_id = ? AND status = 'pending'`).run(String(existing.id), userId);
    appDb.exec('COMMIT');
    return { unbound: true, channel_id: String(existing.id), deleted_outbox: Number(outRes.changes || 0) };
  } catch (err) {
    try { appDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}

export async function handleOfficialTelegramUpdate(
  appDb: DatabaseSync,
  update: Record<string, unknown>,
  opts: { botToken?: string; fetchFn?: typeof globalThis.fetch; dryRun?: boolean; nowMs?: number; env?: EnvMap } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const nowIso = new Date(nowMs).toISOString();
  const outgoing: Array<{ method: string; payload: Record<string, unknown>; result: unknown }> = [];

  const sendReply = async (chatId: string, text: string) => {
    const payload = { chat_id: chatId, text };
    const result = await callTelegramApi('sendMessage', payload, opts);
    outgoing.push({ method: 'sendMessage', payload, result });
    return result;
  };

  const cb = update.callback_query as Record<string, unknown> | undefined;
  if (cb) {
    const data = String(cb.data || '').trim();
    const fromUserId = String((cb.from as Record<string, unknown> | undefined)?.id || '').trim();
    const msgObj = cb.message as Record<string, unknown> | undefined;
    const chatId = String((msgObj?.chat as Record<string, unknown> | undefined)?.id || '').trim();

    if (data.startsWith('cb:claimed:')) {
      const handle = data.slice('cb:claimed:'.length).trim().replace(/^@+/, '').toLowerCase();
      const channels = appDb.prepare(`
        SELECT user_id, config_json FROM user_delivery_channels
        WHERE channel_type = 'telegram_official' AND enabled = 1
      `).all() as Array<{ user_id: string; config_json: string }>;

      let matchedUserId = '';
      for (const ch of channels) {
        try {
          const cfg = readChannelConfig(ch.config_json, env);
          if (String(cfg.chat_id || '') === chatId && String(cfg.telegram_user_id || '') === fromUserId) {
            matchedUserId = ch.user_id;
            break;
          }
        } catch { /* ignore */ }
      }

      if (!matchedUserId || !handle) {
        const payload = { callback_query_id: String(cb.id || ''), text: '未找到绑定账号，请先在网页端绑定 Telegram' };
        const result = await callTelegramApi('answerCallbackQuery', payload, opts);
        outgoing.push({ method: 'answerCallbackQuery', payload, result });
        return { ok: true, action: 'callback_unmapped', outgoing };
      }

      const stateRepo = new UserProjectStateRepository(appDb);
      stateRepo.upsertState(matchedUserId, handle, {
        workState: 'claimed',
        progressCapsule: 'claimed',
        stopDdlReminders: true,
        nowIso,
      });

      const payload = { callback_query_id: String(cb.id || ''), text: '已标记为「已领取」，本项目后续提醒已停止' };
      const result = await callTelegramApi('answerCallbackQuery', payload, opts);
      outgoing.push({ method: 'answerCallbackQuery', payload, result });
      return { ok: true, action: 'marked_claimed', user_id: matchedUserId, project_handle: handle, outgoing };
    }
    return { ok: true, action: 'callback_ignored', outgoing };
  }

  const msg = update.message as Record<string, unknown> | undefined;
  const text = String(msg?.text || '').trim();
  if (!msg || !text) return { ok: true, action: 'ignored', outgoing };

  const chatId = String((msg.chat as Record<string, unknown> | undefined)?.id || '').trim();
  const fromObj = msg.from as Record<string, unknown> | undefined;
  const tgUserId = String(fromObj?.id || chatId).trim();
  const tgUsername = String(fromObj?.username || '').trim();
  const tgFirstName = String(fromObj?.first_name || '').trim();

  const bindMatch = text.match(/^\/start(?:@\S+)?\s+bind_([A-Za-z0-9_-]{8,128})$/);
  if (bindMatch) {
    const token = bindMatch[1]!;
    const res = appDb.prepare(`
      UPDATE telegram_bind_tokens
      SET status = 'consumed', consumed_at = ?,
          telegram_user_id = ?, telegram_chat_id = ?, telegram_username = ?, telegram_first_name = ?
      WHERE token = ? AND purpose = 'bind_push' AND status = 'pending' AND expires_at > ?
    `).run(nowIso, tgUserId, chatId, tgUsername, tgFirstName, token, nowIso);

    if (Number(res.changes || 0) !== 1) {
      await sendReply(chatId, '⚠️ 绑定链接已失效或过期，请返回网页端重新生成。');
      return { ok: true, action: 'bind_rejected', reason: 'invalid_or_expired', outgoing };
    }

    const tokenRow = appDb.prepare(`SELECT user_id FROM telegram_bind_tokens WHERE token = ?`).get(token) as { user_id: string };
    const targetUserId = tokenRow.user_id;
    const userRow = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(targetUserId) as unknown as UserRow | undefined;
    const planInfo = computeUserPlanAndQuotas(userRow, nowMs);
    if (!planInfo.quotas.official_tg_allowed) {
      await sendReply(chatId, '⚠️ 当前账号暂不支持绑定官方提醒。');
      return { ok: true, action: 'bind_plan_blocked', reason: 'official_tg_not_allowed', outgoing };
    }
    const channelTier = planInfo.plan_tier;
    const delaySeconds = planInfo.is_pro ? 0 : 720;

    const channelId = `ch_tg_official_${targetUserId}`;
    const safeConfigJson = JSON.stringify({
      chat_id: chatId,
      telegram_user_id: tgUserId,
      username: tgUsername,
      managed_by_official_bot: true,
    });

    // Inherit the rules the user saved BEFORE binding any channel (user-level defaults), else the
    // built-in unified defaults (quiet 23:30–08:00, digest 09:00, tracked alerts on, featured off).
    const inherited = resolveInheritedChannelRules(appDb, targetUserId);

    appDb.prepare(`
      INSERT INTO user_delivery_channels (
        id, user_id, name, channel_type, tier, delay_seconds, enabled, config_json,
        topic_filter_json, quiet_hours_start, quiet_hours_end, timezone,
        bypass_quiet_for_critical, alert_prefs_json, daily_digest_time, lang, created_at, updated_at
      ) VALUES (?, ?, 'Reson Official Telegram', 'telegram_official', ?, ?, 1, ?,
        '["tracking_only"]', ?, ?, 'Asia/Shanghai', ?, ?, ?, 'zh', ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        tier = excluded.tier,
        delay_seconds = excluded.delay_seconds,
        enabled = 1,
        config_json = excluded.config_json,
        updated_at = excluded.updated_at
    `).run(
      channelId, targetUserId, channelTier, delaySeconds, safeConfigJson,
      inherited.quietStart, inherited.quietEnd, inherited.bypass ? 1 : 0,
      inherited.alertPrefsJson, inherited.digestTime, nowIso, nowIso,
    );

    await sendReply(chatId, '✅ Reson 官方提醒已绑定成功！您跟踪的项目进入关键时间窗口或新进展时将第一时间通知到此对话。');
    return { ok: true, action: 'bound', user_id: targetUserId, channel_id: channelId, tier: channelTier, outgoing };
  }

  const loginMatch = text.match(/^\/start(?:@\S+)?\s+login_([A-Za-z0-9_-]{8,128})$/);
  if (loginMatch) {
    const token = loginMatch[1]!;
    const upd = appDb.prepare(`
      UPDATE telegram_bind_tokens
      SET telegram_user_id = ?, telegram_chat_id = ?, telegram_username = ?, telegram_first_name = ?
      WHERE token = ? AND purpose = 'login' AND status = 'pending' AND expires_at > ? AND telegram_user_id = ''
    `).run(tgUserId, chatId, tgUsername, tgFirstName, token, nowIso);

    if (Number(upd.changes || 0) !== 1) {
      await sendReply(chatId, '⚠️ 登录链接已失效或过期，请返回网页端重新发起 Telegram 登录。');
      return { ok: true, action: 'login_rejected', reason: 'invalid_or_expired', outgoing };
    }

    await sendReply(chatId, '✅ 已确认 Telegram 一键登录！请切回浏览器完成自动登录。');
    return { ok: true, action: 'login_ready', token, telegram_user_id: tgUserId, outgoing };
  }

  return { ok: true, action: 'ignored', outgoing };
}
