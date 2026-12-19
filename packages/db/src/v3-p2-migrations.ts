/**
 * Reson V3 Wave P2 — Idempotent Data Migrations (`v3-p2-migrations.ts`, <= 280L):
 *  1. `v3_backfill_smart_account_roles_r1`:
 *     - Backfills `entity_type='vc_fund'` -> `signal_role='vc_institution'`
 *     - Backfills `PINNED_SEED_HANDLES`, `CURATED_EARLY_BIRD_HANDLES`, and proven non-VC/non-noisy hunters
 *       (`hit_count + delta_hit_count >= 2` or `early_hits >= 2`) -> `signal_role='trusted_hunter'` + `trusted_qualified_at`
 *     - Flags low-follower (`0 < followers < 5000`) early finders -> `is_low_follower_early_finder = 1`
 *     - Unpauses false-404 paused high-yield hunters (`status='paused'`, historical hits >= 1 OR >= 3 featured/tracked hits
 *       in last 14d via `endorsement_edges`/`scout_mentions`, including `erjie22`/`sly_xbt`/`thevoldron`)
 *     - Compresses 0-hit consecutive-404 or watery/high-noise non-core accounts into `radar_tier='vault_only'`
 *  2. `v3_pipeline_purity_recheck_r1`:
 *     - Moves `featured` accounts with `followers >= 100,000` (non-exempt launchpad) or explicit `token_status='post_tge'`
 *       to `pool_tier='archived'` (never deletes rows) to align with V3 Pre-TGE Featured Constitution.
 */

import type { DatabaseSync } from 'node:sqlite';
import { CURATED_EARLY_BIRD_HANDLES, PINNED_SEED_HANDLES, isDisabledSmartAccountHandle, isMemeLaunchpadCandidate } from '@reson/core';

export const V3_BACKFILL_ROLES_MIGRATION_KEY = 'v3_backfill_smart_account_roles_r1';
export const V3_PURITY_RECHECK_MIGRATION_KEY = 'v3_pipeline_purity_recheck_r1';

const KNOWN_RESCUE_PAUSED_HUNTERS = new Set(['erjie22', 'sly_xbt', 'thevoldron']);

export interface V3BackfillSmartAccountRolesResult {
  skipped: boolean;
  vc_institution_backfilled: number;
  trusted_hunter_backfilled: number;
  low_follower_early_finder_flagged: number;
  unpaused_hunters: string[];
  demoted_to_vault_only: number;
}

export interface V3PipelinePurityRecheckResult {
  skipped: boolean;
  archived_giants: string[];
  archived_post_tge: string[];
  total_archived: number;
}

function getTableCols(db: DatabaseSync, table: string): Set<string> {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  } catch {
    return new Set();
  }
}

function hasMigrationMark(db: DatabaseSync, key: string): boolean {
  try {
    return Boolean(db.prepare(`SELECT 1 FROM v3_migration_marks WHERE migration_key = ? LIMIT 1`).get(key));
  } catch {
    return false;
  }
}

function writeMigrationMark(db: DatabaseSync, key: string, nowIso: string): void {
  db.exec(`CREATE TABLE IF NOT EXISTS v3_migration_marks (migration_key TEXT PRIMARY KEY, applied_at TEXT NOT NULL);`);
  db.prepare(`INSERT OR IGNORE INTO v3_migration_marks (migration_key, applied_at) VALUES (?, ?)`).run(key, nowIso);
}

export function runV3BackfillSmartAccountRolesMigration(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): V3BackfillSmartAccountRolesResult {
  const empty: V3BackfillSmartAccountRolesResult = {
    skipped: true,
    vc_institution_backfilled: 0,
    trusted_hunter_backfilled: 0,
    low_follower_early_finder_flagged: 0,
    unpaused_hunters: [],
    demoted_to_vault_only: 0,
  };
  if (hasMigrationMark(intelDb, V3_BACKFILL_ROLES_MIGRATION_KEY)) return empty;

  const cols = getTableCols(intelDb, 'smart_accounts');
  if (cols.size === 0 || !cols.has('signal_role')) return empty;

  const nowIso = new Date(nowMs).toISOString();
  const cutoff14dIso = new Date(nowMs - 14 * 86_400_000).toISOString();

  // Load compounding_source_scores map
  const cssMap = new Map<string, { earlyHits: number; noiseRatio: number; sampleCount: number }>();
  if (getTableCols(intelDb, 'compounding_source_scores').size > 0) {
    try {
      for (const r of intelDb
        .prepare(`SELECT LOWER(handle) AS h, COALESCE(early_hits, 0) AS early_hits, COALESCE(noise_ratio, 0) AS noise_ratio, COALESCE(sample_count, 0) AS sample_count FROM compounding_source_scores`)
        .all() as Array<{ h?: string; early_hits?: number; noise_ratio?: number; sample_count?: number }>) {
        if (r.h) cssMap.set(r.h, { earlyHits: Number(r.early_hits || 0), noiseRatio: Number(r.noise_ratio || 0), sampleCount: Number(r.sample_count || 0) });
      }
    } catch { /* ignore */ }
  }

  // Load recent 14d featured/tracked hits per scout from endorsement_edges + scout_mentions
  const recentFeaturedHits = new Map<string, Set<string>>();
  const addRecentHit = (scout: string, target: string) => {
    const s = String(scout || '').trim().toLowerCase();
    const t = String(target || '').trim().toLowerCase();
    if (!s || !t) return;
    let set = recentFeaturedHits.get(s);
    if (!set) { set = new Set(); recentFeaturedHits.set(s, set); }
    set.add(t);
  };
  if (getTableCols(intelDb, 'projects').size > 0) {
    if (getTableCols(intelDb, 'endorsement_edges').size > 0) {
      try {
        for (const r of intelDb.prepare(
          `SELECT LOWER(e.entity_handle) AS s, LOWER(e.target_handle) AS t
           FROM endorsement_edges e
           INNER JOIN projects p ON LOWER(p.handle) = LOWER(e.target_handle)
           WHERE p.pool_tier IN ('featured', 'tracked')
             AND COALESCE(e.last_seen_at, e.first_seen_at, '') >= ?`,
        ).all(cutoff14dIso) as Array<{ s?: string; t?: string }>) {
          if (r.s && r.t) addRecentHit(r.s, r.t);
        }
      } catch { /* ignore */ }
    }
    if (getTableCols(intelDb, 'scout_mentions').size > 0) {
      try {
        for (const r of intelDb.prepare(
          `SELECT LOWER(m.scout_handle) AS s, LOWER(m.target_handle) AS t
           FROM scout_mentions m
           INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.target_handle)
           WHERE p.pool_tier IN ('featured', 'tracked')
             AND COALESCE(NULLIF(m.target_handle, ''), '') != ''
             AND COALESCE(m.posted_at, m.captured_at, '') >= ?`,
        ).all(cutoff14dIso) as Array<{ s?: string; t?: string }>) {
          if (r.s && r.t) addRecentHit(r.s, r.t);
        }
      } catch { /* ignore */ }
    }
  }

  const selHit = cols.has('hit_count') ? `COALESCE(hit_count, 0)` : `0`;
  const selDeltaHit = cols.has('delta_hit_count') ? `COALESCE(delta_hit_count, 0)` : `0`;
  const selHygiene = cols.has('hygiene_tier') ? `COALESCE(hygiene_tier, 'normal')` : `'normal'`;
  const selFollowers = cols.has('followers') ? `COALESCE(followers, 0)` : `0`;
  const sel404 = cols.has('consecutive_404_count') ? `COALESCE(consecutive_404_count, 0)` : `0`;
  const selRadarTier = cols.has('radar_tier') ? `COALESCE(radar_tier, 'vault_only')` : `'vault_only'`;
  const selOwner = cols.has('owner_customized') ? `COALESCE(owner_customized, 0)` : `0`;
  const selQual = cols.has('trusted_qualified_at') ? `trusted_qualified_at` : `NULL`;
  const selLow = cols.has('is_low_follower_early_finder') ? `COALESCE(is_low_follower_early_finder, 0)` : `0`;
  const selEt = cols.has('entity_type') ? `COALESCE(entity_type, 'community_hunter')` : `'community_hunter'`;

  type Row = {
    handle: string; status: string; entity_type: string; signal_role: string;
    trusted_qualified_at: string | null; is_low_follower_early_finder: number;
    hit_count: number; delta_hit_count: number; hygiene_tier: string;
    followers: number; c404: number; radar_tier: string; owner_customized: number;
  };
  const rows = intelDb.prepare(
    `SELECT handle, COALESCE(status, 'active') AS status, ${selEt} AS entity_type,
            COALESCE(signal_role, 'standard') AS signal_role, ${selQual} AS trusted_qualified_at,
            ${selLow} AS is_low_follower_early_finder, ${selHit} AS hit_count, ${selDeltaHit} AS delta_hit_count,
            ${selHygiene} AS hygiene_tier, ${selFollowers} AS followers, ${sel404} AS c404,
            ${selRadarTier} AS radar_tier, ${selOwner} AS owner_customized
     FROM smart_accounts`,
  ).all() as unknown as Row[];

  let vcBackfilled = 0;
  let trustedBackfilled = 0;
  let lowFinderFlagged = 0;
  const unpausedHunters: string[] = [];
  let demotedToVault = 0;

  const updVc = intelDb.prepare(`UPDATE smart_accounts SET signal_role = 'vc_institution', updated_at = ? WHERE handle = ?`);
  const updTrusted = intelDb.prepare(
    `UPDATE smart_accounts SET signal_role = 'trusted_hunter', trusted_qualified_at = COALESCE(NULLIF(trusted_qualified_at, ''), ?), updated_at = ? WHERE handle = ?`,
  );
  const updLow = intelDb.prepare(`UPDATE smart_accounts SET is_low_follower_early_finder = 1, updated_at = ? WHERE handle = ?`);
  const updUnpause = cols.has('consecutive_404_count') && cols.has('demote_reason')
    ? intelDb.prepare(`UPDATE smart_accounts SET status = 'active', consecutive_404_count = 0, demote_reason = '', updated_at = ? WHERE handle = ?`)
    : intelDb.prepare(`UPDATE smart_accounts SET status = 'active', updated_at = ? WHERE handle = ?`);
  const updVault = cols.has('radar_tier')
    ? intelDb.prepare(`UPDATE smart_accounts SET radar_tier = 'vault_only', updated_at = ? WHERE handle = ?`)
    : null;

  for (const r of rows) {
    const h = String(r.handle || '').trim().toLowerCase();
    if (!h) continue;
    const status = String(r.status || 'active').toLowerCase();
    if (status === 'rejected' || isDisabledSmartAccountHandle(h)) continue;

    const et = String(r.entity_type || '').toLowerCase();
    const css = cssMap.get(h);
    const totalHits = Math.max(Number(r.hit_count || 0) + Number(r.delta_hit_count || 0), css?.earlyHits ?? 0);
    const noiseRatio = css?.noiseRatio ?? 0;
    const sampleCount = Math.max(css?.sampleCount ?? 0, totalHits);
    const isWatery = String(r.hygiene_tier || '').toLowerCase() === 'watery';
    const isHighNoise = isWatery || (sampleCount >= 8 && noiseRatio >= 0.65);
    const isSeedOrCurated = PINNED_SEED_HANDLES.has(h) || CURATED_EARLY_BIRD_HANDLES.has(h);

    let effectiveRole = String(r.signal_role || 'standard').toLowerCase();

    // 1. VC entity -> vc_institution
    if (et === 'vc_fund' && effectiveRole !== 'vc_institution') {
      updVc.run(nowIso, r.handle);
      effectiveRole = 'vc_institution';
      vcBackfilled += 1;
    }

    // 2. Proven non-VC, non-noisy hunter or seed/curated -> trusted_hunter
    const qualifiesTrusted =
      et !== 'vc_fund' &&
      effectiveRole !== 'vc_institution' &&
      !isHighNoise &&
      (isSeedOrCurated || totalHits >= 2);
    if (qualifiesTrusted && effectiveRole !== 'trusted_hunter') {
      updTrusted.run(nowIso, nowIso, r.handle);
      effectiveRole = 'trusted_hunter';
      trustedBackfilled += 1;
    } else if (effectiveRole === 'trusted_hunter' && !r.trusted_qualified_at) {
      updTrusted.run(nowIso, nowIso, r.handle);
    }

    // 3. Low-follower (<5000) early finder
    const followers = Number(r.followers || 0);
    const qualifiesLowFinder =
      et !== 'vc_fund' &&
      effectiveRole !== 'vc_institution' &&
      !isHighNoise &&
      followers > 0 &&
      followers < 5_000 &&
      (totalHits >= 1 || CURATED_EARLY_BIRD_HANDLES.has(h));
    if (qualifiesLowFinder && Number(r.is_low_follower_early_finder || 0) !== 1) {
      updLow.run(nowIso, r.handle);
      lowFinderFlagged += 1;
    }

    // 4. Unpause false-404 paused high-yield hunters
    const recentFeatCount = recentFeaturedHits.get(h)?.size ?? 0;
    if (status === 'paused' && (totalHits >= 1 || recentFeatCount >= 3 || KNOWN_RESCUE_PAUSED_HUNTERS.has(h))) {
      updUnpause.run(nowIso, r.handle);
      unpausedHunters.push(h);
    }

    // 5. Compress 0-hit consecutive-404 or high-noise non-core accounts into vault_only
    const isCore = isSeedOrCurated || effectiveRole === 'trusted_hunter' || Number(r.owner_customized || 0) === 1;
    const isZeroHitDeadOrNoisy = totalHits === 0 && (Number(r.c404 || 0) >= 3 || isHighNoise);
    if (updVault && !isCore && isZeroHitDeadOrNoisy && String(r.radar_tier || '') !== 'vault_only') {
      updVault.run(nowIso, r.handle);
      demotedToVault += 1;
    }
  }

  writeMigrationMark(intelDb, V3_BACKFILL_ROLES_MIGRATION_KEY, nowIso);
  return {
    skipped: false,
    vc_institution_backfilled: vcBackfilled,
    trusted_hunter_backfilled: trustedBackfilled,
    low_follower_early_finder_flagged: lowFinderFlagged,
    unpaused_hunters: unpausedHunters,
    demoted_to_vault_only: demotedToVault,
  };
}

export function runV3PipelinePurityRecheckMigration(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): V3PipelinePurityRecheckResult {
  const empty: V3PipelinePurityRecheckResult = {
    skipped: true,
    archived_giants: [],
    archived_post_tge: [],
    total_archived: 0,
  };
  if (hasMigrationMark(intelDb, V3_PURITY_RECHECK_MIGRATION_KEY)) return empty;

  const cols = getTableCols(intelDb, 'projects');
  if (cols.size === 0 || !cols.has('pool_tier')) return empty;

  const nowIso = new Date(nowMs).toISOString();
  const selFirstFol = cols.has('first_seen_followers') ? `COALESCE(first_seen_followers, 0)` : `0`;
  const selCurrFol = cols.has('current_followers') ? `COALESCE(current_followers, 0)` : `0`;
  const selToken = cols.has('token_status') ? `COALESCE(token_status, '')` : `''`;
  const selOneLiner = cols.has('one_liner_zh') ? `COALESCE(one_liner_zh, '')` : `''`;
  const selWebsite = cols.has('website_url') ? `COALESCE(website_url, '')` : `''`;
  const selIndLp = cols.has('is_independent_launchpad') ? `is_independent_launchpad` : `NULL`;
  const hasPoolReason = cols.has('pool_reason_zh');

  type ProjRow = {
    handle: string; current_followers: number; first_seen_followers: number;
    token_status: string; one_liner_zh: string; website_url: string; is_independent_launchpad: number | null;
  };
  const featured = intelDb.prepare(
    `SELECT handle, ${selCurrFol} AS current_followers, ${selFirstFol} AS first_seen_followers,
            ${selToken} AS token_status, ${selOneLiner} AS one_liner_zh, ${selWebsite} AS website_url,
            ${selIndLp} AS is_independent_launchpad
     FROM projects
     WHERE LOWER(COALESCE(pool_tier, '')) = 'featured'`,
  ).all() as unknown as ProjRow[];

  const updStmt = hasPoolReason
    ? intelDb.prepare(`UPDATE projects SET pool_tier = 'archived', pool_reason_zh = ?, updated_at = ? WHERE handle = ?`)
    : intelDb.prepare(`UPDATE projects SET pool_tier = 'archived', updated_at = ? WHERE handle = ?`);

  const archivedGiants: string[] = [];
  const archivedPostTge: string[] = [];

  for (const p of featured) {
    const h = String(p.handle || '').trim().toLowerCase();
    if (!h) continue;
    const effFollowers = Math.max(Number(p.current_followers || 0), Number(p.first_seen_followers || 0));
    const tokenStatus = String(p.token_status || '').trim().toLowerCase();
    const isExemptNewLaunchpad =
      Number(p.is_independent_launchpad) === 1 ||
      (effFollowers < 100_000 && isMemeLaunchpadCandidate({ handle: h, one_liner_zh: p.one_liner_zh, website: p.website_url }));

    if (tokenStatus === 'post_tge') {
      if (hasPoolReason) updStmt.run('V3 精选纯度复检：已发币（post_tge）项目移出 Pre-TGE 精选池', nowIso, p.handle);
      else updStmt.run(nowIso, p.handle);
      archivedPostTge.push(h);
      continue;
    }

    if (effFollowers >= 100_000 && !isExemptNewLaunchpad) {
      if (hasPoolReason) updStmt.run('V3 精选纯度复检：粉丝 >= 100k 非新发射台成熟巨头移出精选池', nowIso, p.handle);
      else updStmt.run(nowIso, p.handle);
      archivedGiants.push(h);
    }
  }

  writeMigrationMark(intelDb, V3_PURITY_RECHECK_MIGRATION_KEY, nowIso);
  return {
    skipped: false,
    archived_giants: archivedGiants,
    archived_post_tge: archivedPostTge,
    total_archived: archivedGiants.length + archivedPostTge.length,
  };
}
