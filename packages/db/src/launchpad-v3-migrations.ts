/**
 * Reson Launchpad V3 P0/P1 Idempotent DB Migrations (`intel.db`, `<= 260L`).
 * Adds:
 *   - `launchpad_mode_events`: `event_kind`, `received_at`, `first_visible_at`, `is_historical_backfill`, `evidence_tier`
 *   - `launchpad_watch_states`: `monitoring_tier`, `last_success_at`, `rate_limit_until`, `is_stale`, `probe_history_json`
 *   - `launchpad_evidence_ledger`: immutable per-launchpad evidence timeline (public / received / ingested / visible / probe / mainnet / first_token / delivery)
 *   - `launchpad_core_nominations`: core-tier nomination workflow requiring explicit manual confirmation
 *   - One-time idempotent backfill of `event_kind` on existing `launchpad_mode_events` rows (preserving historical records without deletion).
 */

import type { DatabaseSync } from 'node:sqlite';
import { classifyLaunchpadEventKind } from '@reson/core';

export const LP_V3_EVENT_KIND_BACKFILL_KV_KEY = 'v3_launchpad_event_kind_backfill_r1';

function hasColumn(db: DatabaseSync, table: string, column: string): boolean {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  return cols.some((c) => String(c.name || '').toLowerCase() === column.toLowerCase());
}

export function ensureLaunchpadV3Schema(intelDb: DatabaseSync, nowMs: number = Date.now()): void {
  // 1. Extend launchpad_mode_events
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'event_kind')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN event_kind TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'received_at')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN received_at TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'first_visible_at')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN first_visible_at TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'is_historical_backfill')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN is_historical_backfill INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!hasColumn(intelDb, 'launchpad_mode_events', 'evidence_tier')) {
    intelDb.exec(`ALTER TABLE launchpad_mode_events ADD COLUMN evidence_tier TEXT NOT NULL DEFAULT 'tier2_ecosystem_or_probe';`);
  }

  // 2. Extend launchpad_watch_states
  if (!hasColumn(intelDb, 'launchpad_watch_states', 'monitoring_tier')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN monitoring_tier TEXT NOT NULL DEFAULT 'standard';`);
  }
  if (!hasColumn(intelDb, 'launchpad_watch_states', 'last_success_at')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN last_success_at TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_watch_states', 'rate_limit_until')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN rate_limit_until TEXT NOT NULL DEFAULT '';`);
  }
  if (!hasColumn(intelDb, 'launchpad_watch_states', 'is_stale')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN is_stale INTEGER NOT NULL DEFAULT 0;`);
  }
  if (!hasColumn(intelDb, 'launchpad_watch_states', 'probe_history_json')) {
    intelDb.exec(`ALTER TABLE launchpad_watch_states ADD COLUMN probe_history_json TEXT NOT NULL DEFAULT '[]';`);
  }

  // 3. Create launchpad_evidence_ledger & launchpad_core_nominations
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS launchpad_evidence_ledger (
      id TEXT PRIMARY KEY,
      canonical_id TEXT NOT NULL,
      handle TEXT NOT NULL DEFAULT '',
      chain TEXT NOT NULL DEFAULT '',
      node_type TEXT NOT NULL,
      occurred_at TEXT NOT NULL DEFAULT '',
      received_at TEXT NOT NULL DEFAULT '',
      source_channel TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      summary_zh TEXT NOT NULL DEFAULT '',
      is_historical_backfill INTEGER NOT NULL DEFAULT 0,
      meta_json TEXT NOT NULL DEFAULT '{}',
      dedup_key TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_lp_evidence_canonical
      ON launchpad_evidence_ledger(canonical_id, COALESCE(NULLIF(occurred_at, ''), received_at, created_at) ASC);

    CREATE INDEX IF NOT EXISTS idx_lp_evidence_handle
      ON launchpad_evidence_ledger(LOWER(handle), created_at DESC);

    CREATE TABLE IF NOT EXISTS launchpad_core_nominations (
      canonical_id TEXT PRIMARY KEY,
      handle TEXT NOT NULL DEFAULT '',
      brand_name TEXT NOT NULL DEFAULT '',
      primary_chain TEXT NOT NULL DEFAULT '',
      nomination_reason_code TEXT NOT NULL DEFAULT 'none',
      nomination_reason_zh TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'nominated',
      nominated_at TEXT NOT NULL,
      confirmed_by TEXT NOT NULL DEFAULT '',
      confirmed_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_lme_event_kind
      ON launchpad_mode_events(event_kind);
  `);

  runLaunchpadEventKindBackfillR1(intelDb, nowMs);
}

export function runLaunchpadEventKindBackfillR1(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): { alreadyRan: boolean; updated: number } {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);

  const marker = intelDb
    .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
    .get(LP_V3_EVENT_KIND_BACKFILL_KV_KEY) as { value?: string } | undefined;
  if (marker?.value) return { alreadyRan: true, updated: 0 };

  const nowIso = new Date(nowMs).toISOString();
  const rows = intelDb
    .prepare(`
      SELECT id, event_stage, event_kind, source_channel, mode_name, summary_zh, raw_text, published_at, detected_at, received_at
      FROM launchpad_mode_events
    `)
    .all() as Array<{
      id: string;
      event_stage: string;
      event_kind: string;
      source_channel: string;
      mode_name: string;
      summary_zh: string;
      raw_text: string;
      published_at: string;
      detected_at: string;
      received_at: string;
    }>;

  const updateStmt = intelDb.prepare(`
    UPDATE launchpad_mode_events
    SET event_kind = ?,
        received_at = CASE WHEN COALESCE(TRIM(received_at), '') = '' THEN ? ELSE received_at END,
        is_historical_backfill = CASE WHEN ? = 1 THEN 1 ELSE is_historical_backfill END
    WHERE id = ?
  `);

  let updated = 0;
  for (const row of rows) {
    const kind = classifyLaunchpadEventKind({
      event_kind: row.event_kind,
      event_stage: row.event_stage,
      source_channel: row.source_channel,
      mode_name: row.mode_name,
      summary_zh: row.summary_zh,
      raw_text: row.raw_text,
    });
    // If detected_at is identical to published_at (legacy backfill artifact), do not fabricate real-time receipt
    const sameSecondLegacy = Boolean(row.published_at && row.detected_at && row.published_at === row.detected_at);
    const nextReceivedAt = row.received_at || (sameSecondLegacy ? '' : row.detected_at || '');
    if (row.event_kind !== kind || (!row.received_at && nextReceivedAt) || sameSecondLegacy) {
      updateStmt.run(kind, nextReceivedAt, sameSecondLegacy ? 1 : 0, row.id);
      updated += 1;
    }
  }

  intelDb
    .prepare(`
      INSERT INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `)
    .run(LP_V3_EVENT_KIND_BACKFILL_KV_KEY, JSON.stringify({ updated }), nowIso);

  return { alreadyRan: false, updated };
}
