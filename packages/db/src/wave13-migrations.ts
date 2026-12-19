/**
 * Wave 13 Idempotent Schema Migrations (`wave13-migrations.ts`, <140 lines).
 * Safe to run repeatedly on BOTH fresh `:memory:` databases and existing live
 * `./data/app.db` / `intel.db` files (`PRAGMA table_info` guard before every `ALTER TABLE`).
 */

import type { DatabaseSync } from 'node:sqlite';

export const WAVE13_INTEL_TABLES = ['project_state_transitions'] as const;
export const WAVE13_APP_TABLES = ['user_project_feedback', 'user_missed_reports'] as const;

function ensureColumns(db: DatabaseSync, table: string, columns: ReadonlyArray<readonly [string, string]>): void {
  const existingRows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (existingRows.length === 0) return;
  const existing = new Set(existingRows.map((r) => String(r.name || '').toLowerCase()));
  for (const [colName, colDef] of columns) {
    if (!existing.has(colName.toLowerCase())) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function ensureHeavyweightProjectColumns(db: DatabaseSync): void {
  ensureColumns(db, 'projects', [
    ['funding_amount_usd', 'REAL DEFAULT NULL'],
    ['funding_label_zh', "TEXT NOT NULL DEFAULT ''"],
    ['lead_investors_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['entry_play_tag_zh', "TEXT NOT NULL DEFAULT ''"],
  ]);
}

export function applyWave13IntelMigrations(db: DatabaseSync): void {
  ensureColumns(db, 'projects', [
    ['signal_layer', "TEXT NOT NULL DEFAULT ''"],
    ['pool_reason_zh', "TEXT NOT NULL DEFAULT ''"],
    ['pool_reason_en', "TEXT NOT NULL DEFAULT ''"],
    ['last_rewake_at', "TEXT NOT NULL DEFAULT ''"],
    ['zombie_flagged_at', "TEXT NOT NULL DEFAULT ''"],
    ['campaign_phase_zh', "TEXT NOT NULL DEFAULT ''"],
    ['campaign_phase_en', "TEXT NOT NULL DEFAULT ''"],
    ['campaign_summary_zh', "TEXT NOT NULL DEFAULT ''"],
    ['campaign_summary_en', "TEXT NOT NULL DEFAULT ''"],
    ['last_x_polled_at', "TEXT NOT NULL DEFAULT ''"],
  ]);
  ensureHeavyweightProjectColumns(db);

  ensureColumns(db, 'project_milestones', [
    ['milestone_kind', "TEXT NOT NULL DEFAULT 'dated'"],
    ['progress_text_zh', "TEXT NOT NULL DEFAULT ''"],
    ['progress_text_en', "TEXT NOT NULL DEFAULT ''"],
    ['change_note_zh', "TEXT NOT NULL DEFAULT ''"],
    ['change_note_en', "TEXT NOT NULL DEFAULT ''"],
    ['stage_order', 'INTEGER NOT NULL DEFAULT 0'],
  ]);

  db.exec(`
    CREATE TABLE IF NOT EXISTS project_state_transitions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      transition_type TEXT NOT NULL
        CHECK(transition_type IN (
          'pool_promotion',
          'pool_demotion',
          'rewake_triggered',
          'verdict_change',
          'milestone_reschedule',
          'stage_unlock',
          'zombie_sunk'
        )),
      from_value TEXT NOT NULL DEFAULT '',
      to_value TEXT NOT NULL DEFAULT '',
      reason_zh TEXT NOT NULL DEFAULT '',
      reason_en TEXT NOT NULL DEFAULT '',
      source_url TEXT NOT NULL DEFAULT '',
      actor TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_proj_transitions_handle
      ON project_state_transitions(project_handle, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_proj_transitions_created
      ON project_state_transitions(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_x_poll
      ON projects(pool_tier, grade, last_x_polled_at);
  `);
}

export function applyWave13AppMigrations(db: DatabaseSync): void {
  ensureColumns(db, 'user_project_states', [
    ['last_viewed_at', "TEXT NOT NULL DEFAULT ''"],
  ]);

  ensureColumns(db, 'user_delivery_channels', [
    ['alert_prefs_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['daily_digest_time', "TEXT NOT NULL DEFAULT ''"],
    ['last_digest_sent_date', "TEXT NOT NULL DEFAULT ''"],
  ]);

  db.exec(`
    CREATE TABLE IF NOT EXISTS user_project_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      feedback_kind TEXT NOT NULL
        CHECK(feedback_kind IN (
          'useful',
          'not_useful',
          'already_knew',
          'ended_sold_out',
          'ended_expired',
          'ended_rug'
        )),
      note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, project_handle)
    );

    CREATE INDEX IF NOT EXISTS idx_user_proj_feedback_handle
      ON user_project_feedback(project_handle, feedback_kind);
    CREATE INDEX IF NOT EXISTS idx_user_proj_feedback_user
      ON user_project_feedback(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS user_missed_reports (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      handle TEXT NOT NULL,
      x_url TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued', 'accepted', 'duplicate', 'rejected')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_user_missed_reports_user
      ON user_missed_reports(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_user_missed_reports_handle
      ON user_missed_reports(handle, created_at DESC);
  `);
}
