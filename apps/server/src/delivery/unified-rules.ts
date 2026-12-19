/**
 * Unified Notification Rule Settings (one setting set applied to all user channels).
 * Writes quiet hours / daily digest / alert prefs across every active Web Browser, Feishu & Telegram
 * channel while keeping per-channel push scope / daily caps / labels / enabled flags untouched.
 *
 * Users without any channel yet still save the same rules as USER-LEVEL DEFAULTS
 * (`user_delivery_pref_defaults`), so the settings form works before binding and every channel
 * created later inherits those values.
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { isValidHhMm } from './official-tg-utils.js';
import {
  listUserDeliveryChannels,
  mergeAlertPrefs,
  type DeliveryChannelRow,
} from './channels-repo.js';
import { readUserPrefDefaultsDto, saveUserPrefDefaults } from './user-pref-defaults.js';

type EnvMap = Record<string, string | undefined>;

export function updateAllUserDeliveryPrefs(
  appDb: DatabaseSync,
  userId: string,
  patch: Record<string, unknown>,
  nowMs = Date.now(),
  env: EnvMap = process.env,
) {
  const rows = appDb.prepare(`
    SELECT * FROM user_delivery_channels
    WHERE user_id = ? AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
  `).all(userId) as unknown as DeliveryChannelRow[];

  // No bound Feishu/TG channel: persist the same rules as user-level defaults so the UI can still
  // save & echo them; they are inherited by whichever channel the user binds later.
  if (rows.length === 0) {
    const defaults = saveUserPrefDefaults(appDb, userId, patch, nowMs);
    return { updated: 0, channels: [], defaults, has_channels: false };
  }

  const nowIso = new Date(nowMs).toISOString();
  const stmt = appDb.prepare(`
    UPDATE user_delivery_channels
    SET quiet_hours_start = ?, quiet_hours_end = ?, bypass_quiet_for_critical = ?,
        alert_prefs_json = ?, daily_digest_time = ?, updated_at = ?
    WHERE id = ? AND user_id = ?
  `);

  let updated = 0;
  appDb.exec('BEGIN IMMEDIATE');
  try {
    for (const existing of rows) {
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
      const nextAlertPrefsJson = JSON.stringify(mergeAlertPrefs(existing.alert_prefs_json, patch.alert_prefs));
      const nextBypass = patch.bypass_quiet_for_critical !== undefined
        ? (patch.bypass_quiet_for_critical ? 1 : 0)
        : existing.bypass_quiet_for_critical;
      stmt.run(nextQuietStart, nextQuietEnd, nextBypass, nextAlertPrefsJson, nextDigestTime, nowIso, existing.id, userId);
      updated += 1;
    }
    appDb.exec('COMMIT');
  } catch (err) {
    try { appDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }

  // Keep user-level defaults aligned with what was just written, so a channel bound LATER
  // inherits the latest saved rules instead of stale defaults. Every channel row now carries the
  // same unified rules, so any persisted row is a faithful snapshot.
  let defaults: ReturnType<typeof readUserPrefDefaultsDto> = null;
  try {
    const first = rows[0];
    const persisted = appDb
      .prepare(`SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?`)
      .get(String(first?.id || ''), userId) as unknown as DeliveryChannelRow | undefined;
    defaults = saveUserPrefDefaults(appDb, userId, {
      quiet_hours_start: persisted?.quiet_hours_start ?? '',
      quiet_hours_end: persisted?.quiet_hours_end ?? '',
      bypass_quiet_for_critical: Number(persisted?.bypass_quiet_for_critical ?? 1) === 1,
      daily_digest_time: String(persisted?.daily_digest_time || ''),
      alert_prefs: mergeAlertPrefs(persisted?.alert_prefs_json, undefined),
    }, nowMs);
  } catch {
    defaults = readUserPrefDefaultsDto(appDb, userId);
  }

  return { updated, channels: listUserDeliveryChannels(appDb, userId, nowMs, env), defaults, has_channels: true };
}
