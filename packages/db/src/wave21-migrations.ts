/**
 * Wave 21 Idempotent Schema Migrations (`wave21-migrations.ts`, <140 lines).
 * Safe to run repeatedly on BOTH fresh `:memory:` databases and existing live
 * `./data/app.db` / `intel.db` files (`PRAGMA table_info` guard before every `ALTER TABLE`).
 */

import type { DatabaseSync } from 'node:sqlite';

export const WAVE21_APP_TABLES = ['public_teaser_broadcasts'] as const;
export const WAVE21_INTEL_TABLES = ['project_bio_diffs'] as const;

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

export function applyWave21AppMigrations(appDb: DatabaseSync): void {
  ensureColumns(appDb, 'billing_orders', [
    ['billing_cycle', "TEXT NOT NULL DEFAULT 'monthly'"],
  ]);

  ensureColumns(appDb, 'users', [
    ['auto_remind_s_milestones', 'INTEGER NOT NULL DEFAULT 0'],
  ]);

  appDb.exec(`
    CREATE TABLE IF NOT EXISTS public_teaser_broadcasts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL UNIQUE,
      broadcast_kind TEXT NOT NULL DEFAULT 'delayed_alpha',
      sent_at TEXT NOT NULL
    );
  `);
}

export function applyWave21IntelMigrations(intelDb: DatabaseSync): void {
  ensureColumns(intelDb, 'projects', [
    ['sybil_status', "TEXT NOT NULL DEFAULT 'unknown'"],
    ['sybil_confidence', 'INTEGER NOT NULL DEFAULT 0'],
    ['sybil_reason_zh', "TEXT NOT NULL DEFAULT ''"],
    ['last_bio_snapshot', "TEXT NOT NULL DEFAULT ''"],
    ['last_manual_refresh_at', "TEXT NOT NULL DEFAULT ''"],
    ['smart_delta_24h', 'INTEGER NOT NULL DEFAULT 0'],
    ['momentum_quadrant', "TEXT NOT NULL DEFAULT 'steady'"],
    ['cooldown_until', "TEXT NOT NULL DEFAULT ''"],
    ['released_to_wild_at', "TEXT NOT NULL DEFAULT ''"],
    ['pool_level', 'INTEGER NOT NULL DEFAULT 2'],
    ['pool_sub_tag', "TEXT NOT NULL DEFAULT ''"],
  ]);

  ensureColumns(intelDb, 'smart_accounts', [
    ['last_tweet_scanned_at', "TEXT NOT NULL DEFAULT ''"],
    ['last_bio_scanned_at', "TEXT NOT NULL DEFAULT ''"],
    ['scout_power_score', 'REAL NOT NULL DEFAULT 0'],
    ['role_axis', "TEXT NOT NULL DEFAULT ''"],
    ['chain_tags_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['play_tags_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['social_circle', "TEXT NOT NULL DEFAULT ''"],
    ['hygiene_tier', "TEXT NOT NULL DEFAULT 'normal'"],
    ['owner_customized', 'INTEGER NOT NULL DEFAULT 0'],
    ['web3_purity', 'INTEGER NOT NULL DEFAULT 1'],
    ['watcher_quality_score', 'INTEGER NOT NULL DEFAULT 0'],
    ['radar_tier', "TEXT NOT NULL DEFAULT ''"],
    ['radar_manual_override', 'INTEGER NOT NULL DEFAULT 0'],
  ]);

  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS system_kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_bio_diffs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      field_name TEXT NOT NULL DEFAULT 'bio',
      old_value TEXT NOT NULL DEFAULT '',
      new_value TEXT NOT NULL DEFAULT '',
      summary_zh TEXT NOT NULL DEFAULT '',
      summary_en TEXT NOT NULL DEFAULT '',
      detected_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_project_bio_diffs_handle_time
      ON project_bio_diffs(project_handle, detected_at DESC);
  `);

  // Expression & lookup indexes to eliminate full-table scans on Discover, Detail & Calendar queries
  const perfIndexes = [
    `CREATE INDEX IF NOT EXISTS idx_projects_lower_handle ON projects(LOWER(handle))`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_lower_target ON endorsement_edges(LOWER(target_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_lower_entity ON endorsement_edges(LOWER(entity_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_scout ON scout_mentions(LOWER(scout_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_signal_pool_lower_handle_time ON signal_pool(LOWER(project_handle), event_occurred_at)`,
    `CREATE INDEX IF NOT EXISTS idx_project_milestones_lower_handle_status ON project_milestones(LOWER(project_handle), status)`,
    `CREATE INDEX IF NOT EXISTS idx_project_state_transitions_created ON project_state_transitions(created_at)`,
    `CREATE INDEX IF NOT EXISTS idx_smart_accounts_lower_handle ON smart_accounts(LOWER(handle))`,
    `CREATE INDEX IF NOT EXISTS idx_smart_accounts_radar_quality ON smart_accounts(radar_tier, watcher_quality_score DESC, scout_power_score DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_smart_accounts_power_desc ON smart_accounts(scout_power_score DESC, watcher_quality_score DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_smart_accounts_status_power ON smart_accounts(status, scout_power_score DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_compounding_source_scores_lower_handle ON compounding_source_scores(LOWER(handle))`,
    `CREATE INDEX IF NOT EXISTS idx_follower_snapshots_lower_project ON follower_snapshots(LOWER(project_handle), captured_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_domain ON scout_mentions(LOWER(mentioned_domain), posted_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_project_team_members_lower_person ON project_team_members(LOWER(person_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_project_team_members_lower_project ON project_team_members(LOWER(project_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_project_bio_diffs_lower_handle_time ON project_bio_diffs(LOWER(project_handle), detected_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_profile_changes_lower_handle_field ON profile_changes(LOWER(project_handle), field_name, id DESC)`,
  ];
  for (const sql of perfIndexes) {
    try { intelDb.exec(sql); } catch { /* minimal test schema */ }
  }

  // Idempotent historical cleanup: collapse duplicate normalized bio/URL diffs (keep latest row per project+change)
  try {
    const rows = intelDb.prepare(`
      SELECT id, project_handle, field_name, old_value, new_value
      FROM project_bio_diffs
      ORDER BY detected_at DESC, id DESC
    `).all() as Array<{ id: number; project_handle: string; field_name: string; old_value: string; new_value: string }>;
    if (rows.length > 1) {
      const canonUrl = (raw: string): string => {
        const s = String(raw || '').trim();
        if (!s) return '';
        try {
          const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
          for (const k of Array.from(u.searchParams.keys())) {
            const kl = k.toLowerCase();
            if (kl.startsWith('utm_') || ['ref', 'fbclid', 'gclid', 'mc_cid', 'mc_eid', 's', 't'].includes(kl)) {
              u.searchParams.delete(k);
            }
          }
          const qs: Array<[string, string]> = Array.from(u.searchParams.entries())
            .map(([k, v]): [string, string] => [k.toLowerCase(), v.trim().toLowerCase()])
            .sort(([a], [b]) => a.localeCompare(b));
          const host = u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
          const path = u.pathname.replace(/\/+$/, '').toLowerCase();
          return `${host}${path}${qs.length ? `?${new URLSearchParams(qs).toString()}` : ''}`;
        } catch {
          return s.replace(/^https?:\/\//i, '').replace(/^www\./i, '').replace(/#.*$/, '').replace(/\/+$/, '').toLowerCase();
        }
      };
      const seen = new Set<string>();
      const staleIds: number[] = [];
      for (const r of rows) {
        const h = String(r.project_handle || '').trim().toLowerCase();
        const f = String(r.field_name || 'bio').trim().toLowerCase();
        const isUrl = /url|domain|link|website/i.test(f);
        const o = isUrl ? canonUrl(r.old_value) : String(r.old_value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        const n = isUrl ? canonUrl(r.new_value) : String(r.new_value || '').replace(/\s+/g, ' ').trim().toLowerCase();
        if (isUrl && (!n || o === n)) {
          staleIds.push(Number(r.id));
          continue;
        }
        const key = `${h}|${isUrl ? 'website' : f}|${o}->${n}`;
        if (seen.has(key)) staleIds.push(Number(r.id));
        else seen.add(key);
      }
      if (staleIds.length > 0) {
        const del = intelDb.prepare(`DELETE FROM project_bio_diffs WHERE id = ?`);
        for (const id of staleIds) del.run(id);
      }
    }
  } catch { /* read-only DB or minimal test schema */ }
}
