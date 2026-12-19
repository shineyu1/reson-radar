/**
 * Reson V3 Wave P1 — Idempotent Timestamp Normalization & Post-TGE Alignment Migrations (`<= 160` lines).
 * 1. `v3_normalize_rfc2822_timestamps_r1`:
 *    Normalizes all RFC2822 / non-ISO timestamps in `projects.last_tweet_at`, `projects.account_created_at`,
 *    `tracked_tweet_artifacts.captured_at`, `raw_events.received_at`, `project_milestones.(starts_at,ends_at,created_at,updated_at)`,
 *    and `scout_mentions.(posted_at,event_occurred_at)` to canonical UTC ISO-8601 (`YYYY-MM-DDTHH:mm:ss.sssZ`).
 * 2. `v3_align_post_tge_timing_r1`:
 *    Eliminates contradictory `live_open | post_tge` rows (`token_status IN ('post_tge','launched')` or `stage='post_tge'`),
 *    forcing `launch_timing_status = 'post_tge'` and retiring non-whitelisted post-TGE rows from Pre-TGE `featured`
 *    unless they hold an active featured decoupled campaign.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isCanonicalUtcIsoTimestamp, normalizeIsoTimestamp } from '@reson/core';

export interface Rfc2822MigrationStats {
  already_applied: boolean;
  total_normalized: number;
  by_table_column: Record<string, number>;
}

export interface PostTgeAlignmentStats {
  already_applied: boolean;
  timing_fixed: number;
  featured_demoted: number;
}

const TIMESTAMP_TARGETS: ReadonlyArray<{ table: string; pk: string; columns: readonly string[] }> = [
  { table: 'projects', pk: 'handle', columns: ['last_tweet_at', 'account_created_at'] },
  { table: 'tracked_tweet_artifacts', pk: 'tweet_id', columns: ['captured_at'] },
  { table: 'raw_events', pk: 'id', columns: ['received_at'] },
  { table: 'project_milestones', pk: 'id', columns: ['starts_at', 'ends_at', 'created_at', 'updated_at'] },
  { table: 'scout_mentions', pk: 'id', columns: ['posted_at', 'event_occurred_at'] },
];

function hasTableAndColumn(db: DatabaseSync, table: string, col: string): boolean {
  try {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return cols.some((c) => String(c.name || '').toLowerCase() === col.toLowerCase());
  } catch {
    return false;
  }
}

export function runV3NormalizeRfc2822TimestampsMigration(
  intelDb: DatabaseSync,
  opts: { force?: boolean; nowIso?: string } = {},
): Rfc2822MigrationStats {
  const key = 'v3_normalize_rfc2822_timestamps_r1';
  if (!opts.force) {
    try {
      const done = intelDb.prepare(`SELECT 1 FROM v3_migration_marks WHERE migration_key = ? LIMIT 1`).get(key);
      if (done) return { already_applied: true, total_normalized: 0, by_table_column: {} };
    } catch { /* proceed */ }
  }

  const byTableCol: Record<string, number> = {};
  let totalNormalized = 0;

  for (const target of TIMESTAMP_TARGETS) {
    if (!hasTableAndColumn(intelDb, target.table, target.pk)) continue;
    for (const col of target.columns) {
      if (!hasTableAndColumn(intelDb, target.table, col)) continue;
      let updated = 0;
      try {
        const rows = intelDb
          .prepare(
            `SELECT ${target.pk} AS pk, ${col} AS val
             FROM ${target.table}
             WHERE ${col} IS NOT NULL AND TRIM(${col}) != ''
               AND ${col} NOT LIKE '____-__-__T__:__:__%Z'`,
          )
          .all() as Array<{ pk: string | number; val: string }>;
        if (rows.length > 0) {
          const updStmt = intelDb.prepare(`UPDATE ${target.table} SET ${col} = ? WHERE ${target.pk} = ?`);
          for (const r of rows) {
            if (isCanonicalUtcIsoTimestamp(r.val)) continue;
            const norm = normalizeIsoTimestamp(r.val);
            if (!norm || norm === r.val) continue;
            updStmt.run(norm, r.pk);
            updated += 1;
          }
        }
      } catch { /* optional table in minimal fixture */ }
      if (updated > 0) {
        byTableCol[`${target.table}.${col}`] = updated;
        totalNormalized += updated;
      }
    }
  }

  try {
    intelDb
      .prepare(`INSERT OR REPLACE INTO v3_migration_marks (migration_key, applied_at) VALUES (?, ?)`)
      .run(key, opts.nowIso || new Date().toISOString());
  } catch { /* ignore */ }

  return { already_applied: false, total_normalized: totalNormalized, by_table_column: byTableCol };
}

export function runV3AlignPostTgeTimingMigration(
  intelDb: DatabaseSync,
  opts: { force?: boolean; nowIso?: string } = {},
): PostTgeAlignmentStats {
  const key = 'v3_align_post_tge_timing_r1';
  if (!opts.force) {
    try {
      const done = intelDb.prepare(`SELECT 1 FROM v3_migration_marks WHERE migration_key = ? LIMIT 1`).get(key);
      if (done) return { already_applied: true, timing_fixed: 0, featured_demoted: 0 };
    } catch { /* proceed */ }
  }

  const nowIso = opts.nowIso || new Date().toISOString();
  let timingFixed = 0;
  let featuredDemoted = 0;

  if (hasTableAndColumn(intelDb, 'projects', 'token_status') && hasTableAndColumn(intelDb, 'projects', 'launch_timing_status')) {
    try {
      const res1 = intelDb
        .prepare(
          `UPDATE projects
           SET launch_timing_status = 'post_tge',
               stage = CASE WHEN LOWER(COALESCE(stage, '')) IN ('', 'live', 'live_open', 'confirmed_pre_launch') THEN 'post_tge' ELSE stage END,
               updated_at = ?
           WHERE (LOWER(COALESCE(token_status, '')) IN ('post_tge', 'launched')
                  OR LOWER(COALESCE(stage, '')) IN ('post_tge', 'tge_live'))
             AND LOWER(COALESCE(launch_timing_status, '')) != 'post_tge'`,
        )
        .run(nowIso);
      timingFixed = Number(res1.changes || 0);
    } catch { /* minimal schema */ }

    try {
      const hasCampaigns = hasTableAndColumn(intelDb, 'project_campaigns', 'featured_eligible');
      const hasWhitelist = hasTableAndColumn(intelDb, 'projects', 'is_old_protocol_whitelist');
      const campaignClause = hasCampaigns
        ? `AND NOT EXISTS (SELECT 1 FROM project_campaigns c WHERE LOWER(c.project_handle) = LOWER(projects.handle) AND c.featured_eligible = 1 AND c.status NOT IN ('ended','full','cancelled'))`
        : '';
      const whitelistClause = hasWhitelist ? `AND COALESCE(is_old_protocol_whitelist, 0) = 0` : '';
      const res2 = intelDb
        .prepare(
          `UPDATE projects
           SET pool_tier = 'archived',
               pool_reason_zh = COALESCE(NULLIF(pool_reason_zh, ''), '已发币 (post_tge)，自动退出 Pre-TGE 精选'),
               updated_at = ?
           WHERE pool_tier = 'featured'
             AND LOWER(COALESCE(token_status, '')) IN ('post_tge', 'launched')
             ${whitelistClause}
             ${campaignClause}`,
        )
        .run(nowIso);
      featuredDemoted = Number(res2.changes || 0);
    } catch { /* minimal schema */ }
  }

  try {
    intelDb
      .prepare(`INSERT OR REPLACE INTO v3_migration_marks (migration_key, applied_at) VALUES (?, ?)`)
      .run(key, nowIso);
  } catch { /* ignore */ }

  return { already_applied: false, timing_fixed: timingFixed, featured_demoted: featuredDemoted };
}
