/**
 * Idempotent Schema Migrations for the Independent Launchpad Radar Section (`intel.db`).
 * Creates `launchpad_watch_states` and `launchpad_mode_events` without touching any legacy tables.
 */

import type { DatabaseSync } from 'node:sqlite';
import { getLaunchpadById } from '@reson/core';
import {
  LME_AVATAR_AND_ZH_R4_KV_KEY,
  LME_RESCORE_AND_ZH_R3_KV_KEY,
  runLaunchpadAvatarAndZhR4,
  runLaunchpadRescoreAndZhR3,
  type LaunchpadR3CleanupResult,
  type LaunchpadR4MigrationResult,
} from './launchpad-radar-migrations-r3.js';
import {
  LME_EVENTS_CLEANUP_R5_KV_KEY,
  runLaunchpadEventsCleanupR5,
  type LaunchpadR5CleanupResult,
} from './launchpad-radar-migrations-r5.js';
import { ensureLaunchpadV3Schema } from './launchpad-v3-migrations.js';

export {
  LME_AVATAR_AND_ZH_R4_KV_KEY,
  LME_EVENTS_CLEANUP_R5_KV_KEY,
  LME_RESCORE_AND_ZH_R3_KV_KEY,
  runLaunchpadAvatarAndZhR4,
  runLaunchpadEventsCleanupR5,
  runLaunchpadRescoreAndZhR3,
  type LaunchpadR3CleanupResult,
  type LaunchpadR4MigrationResult,
  type LaunchpadR5CleanupResult,
};

export const LAUNCHPAD_RADAR_INTEL_TABLES = [
  'launchpad_watch_states',
  'launchpad_mode_events',
] as const;

export const LME_ANCIENT_CLEANUP_KV_KEY = 'v21_lme_ancient_cleanup_r1';
export const LME_ISO_NORMALIZE_CLEANUP_R2_KV_KEY = 'v21_lme_iso_normalize_and_cleanup_r2';
export const LME_FRESHNESS_MAX_AGE_MS = 14 * 86_400_000;

const TRUNCATED_MODE_FRAGMENT_RE =
  /^(?:of|to|the|a|an|is|are|in|on|for|at|by|with|from|as|and|or)\s+[A-Za-z0-9]/i;
const DEGRADED_STALE_PROBE_ERR_RE = /(?:sitemap|llms|\b404\b|\b403\b|\bprobe\b)/i;
const STALE_PROBE_KEY_RE = /(?:_sitemap|_llms)/i;

const initializedLaunchpadDbs = new WeakSet<DatabaseSync>();

/** Normalizes parseable dates (incl. RFC 2822) into UTC ISO 8601; falls back to `fallbackIso`. */
export function toUtcIsoTimestamp(raw: string | null | undefined, fallbackIso: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return fallbackIso;
  const ms = Date.parse(trimmed);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return cols.some((c) => String(c.name || '').toLowerCase() === column.toLowerCase());
}

/** One-time R1 cleanup (`v21_lme_ancient_cleanup_r1`): purges >14d rows & truncated fragments. */
export function runLaunchpadAncientEventCleanup(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): { alreadyRan: boolean; cleanedEvents: number; dismissedSignals: number } {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LME_ANCIENT_CLEANUP_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) {
    return { alreadyRan: true, cleanedEvents: 0, dismissedSignals: 0 };
  }

  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - LME_FRESHNESS_MAX_AGE_MS).toISOString();
  const rows = intelDb
    .prepare(`
      SELECT id, mode_name, summary_zh, signal_pool_id, published_at, detected_at
      FROM launchpad_mode_events
    `)
    .all() as Array<{
      id: string;
      mode_name: string;
      summary_zh: string;
      signal_pool_id: string;
      published_at: string;
      detected_at: string;
    }>;

  const dirtyIds: string[] = [];
  const signalIdsToDismiss: string[] = [];
  for (const row of rows) {
    const effectiveIso = (row.published_at || '').trim() || (row.detected_at || '').trim();
    const isAncient = Boolean(effectiveIso && effectiveIso < cutoffIso);
    const isTruncated = TRUNCATED_MODE_FRAGMENT_RE.test(String(row.mode_name || '').trim());
    if (isAncient || isTruncated) {
      dirtyIds.push(row.id);
      if (row.signal_pool_id && row.signal_pool_id.trim()) {
        signalIdsToDismiss.push(row.signal_pool_id.trim());
      }
    }
  }

  let dismissedSignals = 0;
  if (dirtyIds.length > 0) {
    const delStmt = intelDb.prepare(`DELETE FROM launchpad_mode_events WHERE id = ?`);
    for (const id of dirtyIds) {
      delStmt.run(id);
    }
    if (signalIdsToDismiss.length > 0) {
      try {
        const dismissStmt = intelDb.prepare(`
          UPDATE signal_pool
          SET pool_status = 'dismissed',
              push_reason = 'v21_lme_ancient_cleanup_r1',
              updated_at = ?
          WHERE id = ? AND pool_status != 'dismissed'
        `);
        for (const sigId of signalIdsToDismiss) {
          const res = dismissStmt.run(nowIso, sigId);
          dismissedSignals += Number(res.changes || 0);
        }
      } catch {
        // signal_pool table may not exist in minimal standalone unit test DBs
      }
    }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(
      LME_ANCIENT_CLEANUP_KV_KEY,
      JSON.stringify({ cleanedEvents: dirtyIds.length, dismissedSignals, cutoffIso }),
      nowIso,
    );

  return { alreadyRan: false, cleanedEvents: dirtyIds.length, dismissedSignals };
}

export interface LaunchpadR2CleanupResult {
  alreadyRan: boolean;
  normalizedEvents: number;
  normalizedSignals: number;
  cleanedEvents: number;
  dismissedSignals: number;
  recoveredStates: number;
}

/**
 * Idempotent one-time migration (`system_kv: v21_lme_iso_normalize_and_cleanup_r2`):
 *  a) Normalizes all `launchpad_mode_events.published_at` (including RFC 2822) to UTC ISO 8601
 *     and syncs linked `signal_pool.event_occurred_at`.
 *  b) Deletes `launchpad_mode_events` older than 14 days by UTC ISO 8601 and marks linked
 *     `signal_pool` rows as `dismissed`.
 *  c) Recovers `launchpad_watch_states` stuck in `degraded` due to removed fake probes
 *     (`sitemap`/`llms`/`404`/`403`/`probe`) and prunes obsolete `_sitemap`/`_llms` keys.
 */
export function runLaunchpadIsoNormalizeAndCleanupR2(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadR2CleanupResult {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LME_ISO_NORMALIZE_CLEANUP_R2_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) {
    return { alreadyRan: true, normalizedEvents: 0, normalizedSignals: 0, cleanedEvents: 0, dismissedSignals: 0, recoveredStates: 0 };
  }

  const nowIso = new Date(nowMs).toISOString();
  const cutoffMs = nowMs - LME_FRESHNESS_MAX_AGE_MS;
  const cutoff14dIso = new Date(cutoffMs).toISOString();
  const eventRows = intelDb
    .prepare(`SELECT id, signal_pool_id, published_at, detected_at FROM launchpad_mode_events`)
    .all() as Array<{ id: string; signal_pool_id: string; published_at: string; detected_at: string }>;

  const updatePubStmt = intelDb.prepare(`UPDATE launchpad_mode_events SET published_at = ? WHERE id = ?`);
  const delEventStmt = intelDb.prepare(`DELETE FROM launchpad_mode_events WHERE id = ?`);

  let normalizedEvents = 0;
  let normalizedSignals = 0;
  let cleanedEvents = 0;
  let dismissedSignals = 0;
  const staleEventIds: string[] = [];
  const staleSignalIds: string[] = [];
  const signalTimeUpdates: Array<{ id: string; iso: string }> = [];

  for (const row of eventRows) {
    const fallbackIso = toUtcIsoTimestamp(row.detected_at, nowIso);
    const normalizedIso = toUtcIsoTimestamp(row.published_at, fallbackIso);
    if (row.published_at !== normalizedIso) {
      updatePubStmt.run(normalizedIso, row.id);
      normalizedEvents += 1;
    }
    const sigId = String(row.signal_pool_id || '').trim();
    if (sigId) signalTimeUpdates.push({ id: sigId, iso: normalizedIso });
    const parsedMs = Date.parse(normalizedIso);
    if (normalizedIso < cutoff14dIso || (Number.isFinite(parsedMs) && parsedMs < cutoffMs)) {
      staleEventIds.push(row.id);
      if (sigId) staleSignalIds.push(sigId);
    }
  }

  if (signalTimeUpdates.length > 0) {
    try {
      const syncSigStmt = intelDb.prepare(
        `UPDATE signal_pool SET event_occurred_at = ?, updated_at = ? WHERE id = ? AND event_occurred_at != ?`,
      );
      for (const item of signalTimeUpdates) {
        normalizedSignals += Number(syncSigStmt.run(item.iso, nowIso, item.id, item.iso).changes || 0);
      }
    } catch { /* signal_pool absent in minimal standalone DBs */ }
  }

  if (staleEventIds.length > 0) {
    for (const id of staleEventIds) {
      delEventStmt.run(id);
      cleanedEvents += 1;
    }
    if (staleSignalIds.length > 0) {
      try {
        const dismissStmt = intelDb.prepare(`
          UPDATE signal_pool
          SET pool_status = 'dismissed', push_reason = 'v21_lme_iso_normalize_and_cleanup_r2', updated_at = ?
          WHERE id = ? AND pool_status != 'dismissed'
        `);
        for (const sigId of staleSignalIds) {
          dismissedSignals += Number(dismissStmt.run(nowIso, sigId).changes || 0);
        }
      } catch { /* signal_pool absent in minimal standalone DBs */ }
    }
  }

  const stateRows = intelDb
    .prepare(`SELECT launchpad_id, health_status, last_error, probe_snapshots_json FROM launchpad_watch_states`)
    .all() as Array<{ launchpad_id: string; health_status: string; last_error: string; probe_snapshots_json: string }>;
  const updateStateStmt = intelDb.prepare(`
    UPDATE launchpad_watch_states
    SET health_status = ?, last_error = ?, probe_snapshots_json = ?, updated_at = ?
    WHERE launchpad_id = ?
  `);

  let recoveredStates = 0;
  for (const st of stateRows) {
    const activeProbeKeys = new Set((getLaunchpadById(st.launchpad_id)?.probes || []).map((p) => p.key));
    let parsed: Record<string, unknown> = {};
    let hadStaleKeys = false;
    try {
      const obj = JSON.parse(st.probe_snapshots_json || '{}');
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        parsed = { ...(obj as Record<string, unknown>) };
        for (const key of Object.keys(parsed)) {
          if (STALE_PROBE_KEY_RE.test(key) && !activeProbeKeys.has(key)) {
            delete parsed[key];
            hadStaleKeys = true;
          }
        }
      }
    } catch { parsed = {}; }

    const shouldRecoverDegraded =
      st.health_status === 'degraded' &&
      (DEGRADED_STALE_PROBE_ERR_RE.test(st.last_error || '') || hadStaleKeys);
    if (shouldRecoverDegraded || hadStaleKeys) {
      updateStateStmt.run(
        shouldRecoverDegraded ? 'ok' : st.health_status,
        shouldRecoverDegraded ? '' : st.last_error,
        hadStaleKeys ? JSON.stringify(parsed) : st.probe_snapshots_json,
        nowIso,
        st.launchpad_id,
      );
      if (shouldRecoverDegraded) recoveredStates += 1;
    }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(
      LME_ISO_NORMALIZE_CLEANUP_R2_KV_KEY,
      JSON.stringify({ normalizedEvents, normalizedSignals, cleanedEvents, dismissedSignals, recoveredStates, cutoff14dIso }),
      nowIso,
    );

  return { alreadyRan: false, normalizedEvents, normalizedSignals, cleanedEvents, dismissedSignals, recoveredStates };
}

export function ensureLaunchpadRadarSchema(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): void {
  if (initializedLaunchpadDbs.has(intelDb)) return;

  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS launchpad_watch_states (
      launchpad_id TEXT PRIMARY KEY,
      last_x_polled_at TEXT NOT NULL DEFAULT '',
      last_tweet_id TEXT NOT NULL DEFAULT '',
      last_tweet_at TEXT NOT NULL DEFAULT '',
      last_probe_polled_at TEXT NOT NULL DEFAULT '',
      probe_snapshots_json TEXT NOT NULL DEFAULT '{}',
      health_status TEXT NOT NULL DEFAULT 'idle',
      last_error TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS launchpad_mode_events (
      id TEXT PRIMARY KEY,
      launchpad_id TEXT NOT NULL,
      chain TEXT NOT NULL,
      source_channel TEXT NOT NULL,
      event_stage TEXT NOT NULL,
      mode_name TEXT NOT NULL,
      summary_zh TEXT NOT NULL,
      raw_text TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      signal_pool_id TEXT NOT NULL DEFAULT '',
      published_at TEXT NOT NULL DEFAULT '',
      detected_at TEXT NOT NULL,
      dedup_key TEXT NOT NULL UNIQUE
    );

    CREATE INDEX IF NOT EXISTS idx_lme_detected_at
      ON launchpad_mode_events(detected_at DESC);

    CREATE INDEX IF NOT EXISTS idx_lme_lp_chain
      ON launchpad_mode_events(launchpad_id, chain);
  `);

  if (!hasColumn(intelDb, 'launchpad_watch_states', 'avatar_url')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN avatar_url TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'published_at')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN published_at TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'raw_text')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN raw_text TEXT NOT NULL DEFAULT '';`);
  }

  intelDb.exec(`
    CREATE INDEX IF NOT EXISTS idx_lme_published_at
      ON launchpad_mode_events(published_at DESC);
    CREATE INDEX IF NOT EXISTS idx_launchpad_mode_events_effective_at_desc
      ON launchpad_mode_events(COALESCE(NULLIF(published_at, ''), detected_at) DESC);
    CREATE INDEX IF NOT EXISTS idx_launchpad_mode_events_lp_effective_at
      ON launchpad_mode_events(launchpad_id, COALESCE(NULLIF(published_at, ''), detected_at) DESC);

    UPDATE launchpad_mode_events
    SET published_at = detected_at
    WHERE COALESCE(TRIM(published_at), '') = '' AND COALESCE(TRIM(detected_at), '') != '';
  `);

  runLaunchpadAncientEventCleanup(intelDb, nowMs);
  runLaunchpadIsoNormalizeAndCleanupR2(intelDb, nowMs);
  runLaunchpadRescoreAndZhR3(intelDb, nowMs);
  runLaunchpadAvatarAndZhR4(intelDb, nowMs);
  runLaunchpadEventsCleanupR5(intelDb, nowMs);
  ensureLaunchpadV3Schema(intelDb, nowMs);

  initializedLaunchpadDbs.add(intelDb);
}

export function applyLaunchpadRadarMigrations(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadR2CleanupResult {
  ensureLaunchpadRadarSchema(intelDb, nowMs);
  runLaunchpadAncientEventCleanup(intelDb, nowMs);
  const r2 = runLaunchpadIsoNormalizeAndCleanupR2(intelDb, nowMs);
  runLaunchpadRescoreAndZhR3(intelDb, nowMs);
  runLaunchpadAvatarAndZhR4(intelDb, nowMs);
  runLaunchpadEventsCleanupR5(intelDb, nowMs);
  return r2;
}
