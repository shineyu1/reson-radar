/**
 * Wave 22 Idempotent Schema Migrations (`wave22-migrations.ts`, <= 60L).
 * - `app.db`: `user_project_states.last_seen_at`, `user_project_states.muted_at`
 * - `intel.db`: `projects.last_material_update_at`, `projects.material_update_reason_zh`
 * Safe to run repeatedly on fresh `:memory:` and existing production SQLite databases.
 */

import type { DatabaseSync } from 'node:sqlite';

function ensureColumns(
  db: DatabaseSync,
  table: string,
  columns: ReadonlyArray<readonly [string, string]>,
): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (rows.length === 0) return;
  const existing = new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  for (const [colName, colDef] of columns) {
    if (!existing.has(colName.toLowerCase())) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function applyWave22AppMigrations(appDb: DatabaseSync): void {
  ensureColumns(appDb, 'user_project_states', [
    ['last_seen_at', "TEXT NOT NULL DEFAULT ''"],
    ['muted_at', "TEXT NOT NULL DEFAULT ''"],
  ]);
}

export function applyWave22IntelMigrations(intelDb: DatabaseSync): void {
  ensureColumns(intelDb, 'projects', [
    ['last_material_update_at', "TEXT NOT NULL DEFAULT ''"],
    ['material_update_reason_zh', "TEXT NOT NULL DEFAULT ''"],
    ['entity_kind', 'TEXT'],
    ['is_independent_launchpad', 'INTEGER'],
  ]);
}
