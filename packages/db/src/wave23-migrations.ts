/**
 * Wave 23 Idempotent Schema Migrations (`wave23-migrations.ts`, <= 40L).
 * - `intel.db`: `projects.affiliated_project_handle` + index `idx_projects_affiliated_project_handle`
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

export function applyWave23IntelMigrations(intelDb: DatabaseSync): void {
  ensureColumns(intelDb, 'projects', [
    ['affiliated_project_handle', "TEXT NOT NULL DEFAULT ''"],
  ]);
  try {
    intelDb.exec(
      `CREATE INDEX IF NOT EXISTS idx_projects_affiliated_project_handle ON projects(affiliated_project_handle);`,
    );
  } catch { /* minimal test schema */ }
}
