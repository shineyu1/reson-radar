/**
 * Wave 20 Idempotent Schema Migrations (`wave20-migrations.ts`, <60 lines).
 * Safe to run repeatedly on BOTH fresh `:memory:` databases and existing live
 * `./data/app.db` / `intel.db` files (`PRAGMA table_info` guard before every `ALTER TABLE`).
 */

import type { DatabaseSync } from 'node:sqlite';

function ensureColumns(db: DatabaseSync, table: string, columns: ReadonlyArray<readonly [string, string]>): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (rows.length === 0) return;
  const existing = new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  for (const [colName, colDef] of columns) {
    if (!existing.has(colName.toLowerCase())) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function applyWave20AppMigrations(db: DatabaseSync): void {
  ensureColumns(db, 'users', [
    ['play_profile_json', "TEXT NOT NULL DEFAULT '{}'"],
  ]);

  ensureColumns(db, 'user_project_states', [
    ['outcome_verdict', "TEXT NOT NULL DEFAULT ''"],
    ['outcome_note', "TEXT NOT NULL DEFAULT ''"],
    ['outcome_updated_at', "TEXT NOT NULL DEFAULT ''"],
  ]);
}

export function applyWave20IntelMigrations(db: DatabaseSync): void {
  ensureColumns(db, 'projects', [
    ['deep_research_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['deep_research_at', "TEXT NOT NULL DEFAULT ''"],
    ['token_status', "TEXT NOT NULL DEFAULT 'pre_tge'"],
    ['campaign_gen', "TEXT NOT NULL DEFAULT 'genesis_s1'"],
  ]);
}
