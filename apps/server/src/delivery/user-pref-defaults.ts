/**
 * User-level Delivery Preference Defaults (`user-pref-defaults.ts`).
 * Background: users with NO Feishu/TG channel still need to see and save the unified alert
 * rules (quiet hours, alert prefs incl. `featured_project_alert`, daily digest). Those values are
 * persisted once per user in `app.db: user_delivery_pref_defaults` and later inherited by every
 * channel the user creates (official TG one-click bind, custom bot, Feishu group webhook).
 * - Idempotent `CREATE TABLE IF NOT EXISTS` migration (called from `applyV3AppMigrations` too).
 * - Single-row upsert per user: no unbounded scans, no full-table loads.
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { isValidHhMm } from './official-tg-utils.js';
import {
  DEFAULT_DIGEST_TIME,
  DEFAULT_QUIET_END,
  DEFAULT_QUIET_START,
  mergeAlertPrefs,
  parseAlertPrefs,
  safeJsonParse,
  type ChannelAlertPrefs,
} from './alert-prefs.js';

export interface UserDeliveryPrefDefaultsRow {
  user_id: string;
  quiet_hours_start: string;
  quiet_hours_end: string;
  bypass_quiet_for_critical: number;
  alert_prefs_json: string;
  daily_digest_time: string;
  updated_at: string;
}

export function ensureUserPrefDefaultsTable(appDb: DatabaseSync): void {
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS user_delivery_pref_defaults (
      user_id TEXT PRIMARY KEY,
      quiet_hours_start TEXT NOT NULL DEFAULT '',
      quiet_hours_end TEXT NOT NULL DEFAULT '',
      bypass_quiet_for_critical INTEGER NOT NULL DEFAULT 1,
      alert_prefs_json TEXT NOT NULL DEFAULT '{}',
      daily_digest_time TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);
}

export function findUserPrefDefaults(appDb: DatabaseSync, userId: string): UserDeliveryPrefDefaultsRow | undefined {
  if (!userId) return undefined;
  try {
    return appDb
      .prepare(`SELECT * FROM user_delivery_pref_defaults WHERE user_id = ? LIMIT 1`)
      .get(userId) as unknown as UserDeliveryPrefDefaultsRow | undefined;
  } catch {
    return undefined;
  }
}

/** Saved defaults shaped like a channel DTO so the settings form can render an unbound user. */
export function readUserPrefDefaultsDto(appDb: DatabaseSync, userId: string) {
  const row = findUserPrefDefaults(appDb, userId);
  if (!row) return null;
  const alertPrefs: ChannelAlertPrefs = parseAlertPrefs(row.alert_prefs_json);
  return {
    quiet_hours_start: String(row.quiet_hours_start || ''),
    quiet_hours_end: String(row.quiet_hours_end || ''),
    bypass_quiet_for_critical: Number(row.bypass_quiet_for_critical ?? 1) === 1,
    alert_prefs: alertPrefs,
    daily_digest_time: String(row.daily_digest_time || ''),
    updated_at: String(row.updated_at || ''),
  };
}

/**
 * Effective user-level defaults for the settings form: the saved row when present, otherwise the
 * built-in unified defaults a brand-new channel would get (quiet 23:30–08:00, digest 09:00,
 * 4 tracked alerts on, featured picks opt-in OFF).
 */
export function readEffectivePrefDefaultsDto(appDb: DatabaseSync, userId: string) {
  return readUserPrefDefaultsDto(appDb, userId) ?? {
    quiet_hours_start: DEFAULT_QUIET_START,
    quiet_hours_end: DEFAULT_QUIET_END,
    bypass_quiet_for_critical: true,
    alert_prefs: parseAlertPrefs('{}'),
    daily_digest_time: DEFAULT_DIGEST_TIME,
    updated_at: '',
  };
}

/**
 * Resolves the unified rules a NEW channel starts with:
 * explicit creation input wins, then the user's saved defaults, then the built-in unified defaults.
 * Used by custom Feishu/TG creation and the official Telegram one-click bind.
 */
export function resolveInheritedChannelRules(
  appDb: DatabaseSync,
  userId: string,
  input: {
    quiet_hours_start?: string;
    quiet_hours_end?: string;
    bypass_quiet_for_critical?: boolean;
    daily_digest_time?: string;
    alert_prefs?: Partial<ChannelAlertPrefs>;
    daily_push_cap?: number;
  } = {},
) {
  const defaults = findUserPrefDefaults(appDb, userId);
  const pickTime = (explicit: string | undefined, saved: string | undefined, fallback: string): string =>
    explicit !== undefined ? String(explicit || '').trim() : String(saved ?? fallback).trim();

  const quietStart = pickTime(input.quiet_hours_start, defaults?.quiet_hours_start, DEFAULT_QUIET_START);
  const quietEnd = pickTime(input.quiet_hours_end, defaults?.quiet_hours_end, DEFAULT_QUIET_END);
  const digestTime = pickTime(input.daily_digest_time, defaults?.daily_digest_time, DEFAULT_DIGEST_TIME);
  const bypass = input.bypass_quiet_for_critical !== undefined
    ? input.bypass_quiet_for_critical
    : Number(defaults?.bypass_quiet_for_critical ?? 1) === 1;
  // Inherit the rule flags, but not a possibly channel-specific daily_push_cap: new channels keep
  // the unified cap default unless the caller explicitly passes one.
  const savedPrefs = parseAlertPrefs(defaults?.alert_prefs_json ?? '{}');
  const baseWithoutCapJson = JSON.stringify({ ...savedPrefs, daily_push_cap: undefined });
  const alertPrefsJson = JSON.stringify(
    mergeAlertPrefs(baseWithoutCapJson, input.alert_prefs, input.daily_push_cap),
  );
  return { quietStart, quietEnd, digestTime, bypass, alertPrefsJson, inherited: Boolean(defaults) };
}

export function saveUserPrefDefaults(
  appDb: DatabaseSync,
  userId: string,
  patch: Record<string, unknown>,
  nowMs = Date.now(),
) {
  ensureUserPrefDefaultsTable(appDb);
  const existing = findUserPrefDefaults(appDb, userId);
  const base = safeJsonParse<Record<string, unknown>>(existing?.alert_prefs_json, {});
  const nextQuietStart = String(patch.quiet_hours_start ?? existing?.quiet_hours_start ?? '').trim();
  const nextQuietEnd = String(patch.quiet_hours_end ?? existing?.quiet_hours_end ?? '').trim();
  if (!isValidHhMm(nextQuietStart) || !isValidHhMm(nextQuietEnd)) {
    throw new HttpError(400, 'INVALID_QUIET_HOURS', 'quiet_hours_start and quiet_hours_end must be HH:MM or empty');
  }
  const nextDigestTime = patch.daily_digest_time !== undefined
    ? String(patch.daily_digest_time || '').trim()
    : String(existing?.daily_digest_time || '').trim();
  if (!isValidHhMm(nextDigestTime)) {
    throw new HttpError(400, 'INVALID_DIGEST_TIME', 'daily_digest_time must be HH:MM or empty');
  }
  const nextAlertPrefsJson = JSON.stringify(mergeAlertPrefs(existing?.alert_prefs_json ?? base, patch.alert_prefs));
  const nextBypass = patch.bypass_quiet_for_critical !== undefined
    ? (patch.bypass_quiet_for_critical ? 1 : 0)
    : Number(existing?.bypass_quiet_for_critical ?? 1);
  const nowIso = new Date(nowMs).toISOString();

  appDb.prepare(`
    INSERT INTO user_delivery_pref_defaults (
      user_id, quiet_hours_start, quiet_hours_end, bypass_quiet_for_critical,
      alert_prefs_json, daily_digest_time, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET
      quiet_hours_start = excluded.quiet_hours_start,
      quiet_hours_end = excluded.quiet_hours_end,
      bypass_quiet_for_critical = excluded.bypass_quiet_for_critical,
      alert_prefs_json = excluded.alert_prefs_json,
      daily_digest_time = excluded.daily_digest_time,
      updated_at = excluded.updated_at
  `).run(userId, nextQuietStart, nextQuietEnd, nextBypass, nextAlertPrefsJson, nextDigestTime, nowIso);

  return readUserPrefDefaultsDto(appDb, userId);
}
