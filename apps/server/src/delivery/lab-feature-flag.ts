/**
 * Shared `site_feature_flags.lab_enabled` contract across Admin API,
 * Lab public overview/flap routes, and Launchpad background polling.
 */

import type { DatabaseSync } from 'node:sqlite';

const initializedFlagDbs = new WeakSet<DatabaseSync>();

export function ensureFeatureFlagsTable(appDb: DatabaseSync): void {
  if (initializedFlagDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS site_feature_flags (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '0',
      updated_at TEXT NOT NULL DEFAULT ''
    );
  `);
  initializedFlagDbs.add(appDb);
}

export function getLabEnabledSetting(
  appDb: DatabaseSync,
  env: Record<string, string | undefined> = process.env
): { lab_enabled: boolean; updated_at: string } {
  const envFlag = String(env.LAB_ENABLED ?? env.LAUNCHPAD_LAB_ENABLED ?? '').trim().toLowerCase();
  if (envFlag === '1' || envFlag === 'true' || envFlag === 'on') {
    return { lab_enabled: true, updated_at: '' };
  }
  if (envFlag === '0' || envFlag === 'false' || envFlag === 'off') {
    return { lab_enabled: false, updated_at: '' };
  }
  ensureFeatureFlagsTable(appDb);
  const row = appDb
    .prepare(`SELECT value, updated_at FROM site_feature_flags WHERE key = 'lab_enabled'`)
    .get() as { value?: string; updated_at?: string } | undefined;
  return {
    lab_enabled: row?.value === '1' || row?.value === 'true',
    updated_at: String(row?.updated_at || ''),
  };
}

export function setLabEnabledSetting(
  appDb: DatabaseSync,
  enabled: boolean,
  nowIso: string
): { lab_enabled: boolean; updated_at: string } {
  ensureFeatureFlagsTable(appDb);
  const val = enabled ? '1' : '0';
  appDb
    .prepare(
      `INSERT INTO site_feature_flags (key, value, updated_at) VALUES ('lab_enabled', ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .run(val, nowIso);
  return { lab_enabled: enabled, updated_at: nowIso };
}
