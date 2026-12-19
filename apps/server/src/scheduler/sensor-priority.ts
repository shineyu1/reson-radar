/**
 * Priority X-Poll Candidate Selector (`<= 220` lines).
 * - Fast lane (`trackedOnly=true`, every 45s): 100% dedicated to user-tracked projects
 *   (`tracking` / `participated` / `claimable`).
 * - General lane (`trackedOnly=false`, every 3m):
 *   1. Fair round-robin across ALL `featured`/`tracked` projects sorted by `last_x_polled_at ASC` FIRST
 *      (eliminating grade-lexicographical starvation where 193/342 projects waited >7d).
 *   2. Dedicated rotation slots for emerging `meme_launchpad` (including `observation`, e.g. `@starkpad_strk`)
 *      and non-B active `observation` projects (6–24h cadence), closing 0-tweet blindspots.
 *   3. Respects `x_poll_health_state.backoff_until` so failing handles rotate out without corrupting `last_x_polled_at`.
 */

import type { DatabaseSync } from 'node:sqlite';

export interface XPollProjectRow {
  handle: string;
  pool_tier: string;
  chain_slug: string;
  website_url: string;
  canonical_root_domain: string;
  profile_json: string;
  last_tracker_tweet_id: string;
  last_tweet_at?: string | null;
  first_seen_followers?: number | null;
  current_followers?: number | null;
}

const BACKOFF_FILTER_SQL =
  `NOT EXISTS (SELECT 1 FROM x_poll_health_state xh WHERE LOWER(xh.handle) = LOWER(p.handle) AND xh.backoff_until IS NOT NULL AND xh.backoff_until > ?)`;

function safeQueryRows(
  intelDb: DatabaseSync,
  sqlWithBackoff: string,
  sqlFallback: string,
  paramsWithBackoff: Array<string | number>,
  paramsFallback: Array<string | number>,
): XPollProjectRow[] {
  try {
    return intelDb.prepare(sqlWithBackoff).all(...paramsWithBackoff) as unknown as XPollProjectRow[];
  } catch {
    try {
      return intelDb.prepare(sqlFallback).all(...paramsFallback) as unknown as XPollProjectRow[];
    } catch {
      return [];
    }
  }
}

function loadUserTrackedRows(
  intelDb: DatabaseSync,
  appDb: DatabaseSync | undefined,
  nowIso: string,
  limit: number,
): XPollProjectRow[] {
  if (!appDb || limit <= 0) return [];
  try {
    const tracked = (appDb
      .prepare(
        `SELECT DISTINCT LOWER(project_handle) AS h
         FROM user_project_states
         WHERE work_state IN ('tracking', 'participated', 'claimable')
         LIMIT 200`,
      )
      .all() as Array<{ h?: string }>)
      .map((r) => String(r.h || '').trim())
      .filter(Boolean);
    if (tracked.length === 0) return [];
    const ph = tracked.map(() => '?').join(',');
    return safeQueryRows(
      intelDb,
      `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.last_tweet_at, p.first_seen_followers, p.current_followers
       FROM projects p
       WHERE LOWER(p.handle) IN (${ph}) AND p.health_status != 'confirmed_gone' AND COALESCE(p.pool_tier, '') NOT IN ('wild', 'archived', 'dropped')
         AND ${BACKOFF_FILTER_SQL}
       ORDER BY COALESCE(p.last_x_polled_at, '') ASC
       LIMIT ?`,
      `SELECT handle, pool_tier, chain_slug, website_url, canonical_root_domain, profile_json, last_tracker_tweet_id, first_seen_followers, current_followers
       FROM projects
       WHERE LOWER(handle) IN (${ph}) AND health_status != 'confirmed_gone' AND COALESCE(pool_tier, '') NOT IN ('wild', 'archived', 'dropped')
       ORDER BY COALESCE(last_x_polled_at, '') ASC
       LIMIT ?`,
      [...tracked, nowIso, limit],
      [...tracked, limit],
    );
  } catch {
    return [];
  }
}

function loadActiveStakeoutRows(intelDb: DatabaseSync, nowIso: string, limit: number): XPollProjectRow[] {
  if (limit <= 0) return [];
  return safeQueryRows(
    intelDb,
    `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.last_tweet_at, p.first_seen_followers, p.current_followers
     FROM project_hypotheses h
     INNER JOIN projects p ON LOWER(p.handle) = LOWER(h.project_handle)
     WHERE h.status = 'active' AND p.pool_tier IN ('observation', 'parked') AND p.health_status != 'confirmed_gone'
       AND ${BACKOFF_FILTER_SQL}
     ORDER BY COALESCE(p.last_x_polled_at, '') ASC, h.updated_at DESC
     LIMIT ?`,
    `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.first_seen_followers, p.current_followers
     FROM project_hypotheses h
     INNER JOIN projects p ON LOWER(p.handle) = LOWER(h.project_handle)
     WHERE h.status = 'active' AND p.pool_tier IN ('observation', 'parked') AND p.health_status != 'confirmed_gone'
     ORDER BY COALESCE(p.last_x_polled_at, '') ASC, h.updated_at DESC
     LIMIT ?`,
    [nowIso, limit],
    [limit],
  );
}

/** Fair round-robin across ALL featured/tracked projects: oldest `last_x_polled_at` ALWAYS wins before grade! */
function loadCuratedPoolRows(intelDb: DatabaseSync, nowIso: string, limit: number): XPollProjectRow[] {
  if (limit <= 0) return [];
  return safeQueryRows(
    intelDb,
    `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.last_tweet_at, p.first_seen_followers, p.current_followers
     FROM projects p
     WHERE p.pool_tier IN ('tracked', 'featured') AND p.health_status != 'confirmed_gone'
       AND ${BACKOFF_FILTER_SQL}
     ORDER BY
       CASE WHEN COALESCE(p.last_x_polled_at, '') = '' THEN 0 ELSE 1 END,
       COALESCE(p.last_x_polled_at, '') ASC,
       CASE WHEN UPPER(p.grade) = 'S' OR p.pool_tier = 'tracked' THEN 0 WHEN UPPER(p.grade) = 'A' THEN 1 ELSE 2 END
     LIMIT ?`,
    `SELECT handle, pool_tier, chain_slug, website_url, canonical_root_domain, profile_json, last_tracker_tweet_id, first_seen_followers, current_followers
     FROM projects
     WHERE pool_tier IN ('tracked', 'featured') AND health_status != 'confirmed_gone'
     ORDER BY COALESCE(last_x_polled_at, '') ASC, updated_at ASC
     LIMIT ?`,
    [nowIso, limit],
    [limit],
  );
}

/** Emerging `meme_launchpad` projects in `observation` (6h+ rotation, closes `@starkpad_strk` blindspot). */
function loadEmergingLaunchpadRows(intelDb: DatabaseSync, nowIso: string, cutoff6hIso: string, limit: number): XPollProjectRow[] {
  if (limit <= 0) return [];
  return safeQueryRows(
    intelDb,
    `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.last_tweet_at, p.first_seen_followers, p.current_followers
     FROM projects p
     WHERE p.pool_tier = 'observation' AND p.health_status != 'confirmed_gone'
       AND UPPER(COALESCE(p.grade, '')) != 'REJECT'
       AND (LOWER(COALESCE(p.sector_narrative, '')) = 'meme_launchpad' OR COALESCE(p.is_independent_launchpad, 0) = 1)
       AND (COALESCE(p.last_x_polled_at, '') = '' OR p.last_x_polled_at <= ?)
       AND ${BACKOFF_FILTER_SQL}
     ORDER BY COALESCE(p.last_x_polled_at, '') ASC, p.signal_score DESC
     LIMIT ?`,
    `SELECT handle, pool_tier, chain_slug, website_url, canonical_root_domain, profile_json, last_tracker_tweet_id, first_seen_followers, current_followers
     FROM projects
     WHERE pool_tier = 'observation' AND health_status != 'confirmed_gone'
       AND UPPER(COALESCE(grade, '')) != 'REJECT'
       AND LOWER(COALESCE(sector_narrative, '')) = 'meme_launchpad'
       AND (COALESCE(last_x_polled_at, '') = '' OR last_x_polled_at <= ?)
     ORDER BY COALESCE(last_x_polled_at, '') ASC
     LIMIT ?`,
    [cutoff6hIso, nowIso, limit],
    [cutoff6hIso, limit],
  );
}

/** Active non-B `observation` projects (S / A / PENDING, 6-24h rotation). */
function loadActiveObservationNonBRows(intelDb: DatabaseSync, nowIso: string, cutoff6hIso: string, limit: number): XPollProjectRow[] {
  if (limit <= 0) return [];
  return safeQueryRows(
    intelDb,
    `SELECT p.handle, p.pool_tier, p.chain_slug, p.website_url, p.canonical_root_domain, p.profile_json, p.last_tracker_tweet_id, p.last_tweet_at, p.first_seen_followers, p.current_followers
     FROM projects p
     WHERE p.pool_tier = 'observation' AND p.health_status != 'confirmed_gone'
       AND UPPER(COALESCE(p.grade, '')) IN ('S', 'A', 'PENDING')
       AND (COALESCE(p.last_x_polled_at, '') = '' OR p.last_x_polled_at <= ?)
       AND ${BACKOFF_FILTER_SQL}
     ORDER BY COALESCE(p.last_x_polled_at, '') ASC, p.signal_score DESC
     LIMIT ?`,
    `SELECT handle, pool_tier, chain_slug, website_url, canonical_root_domain, profile_json, last_tracker_tweet_id, first_seen_followers, current_followers
     FROM projects
     WHERE pool_tier = 'observation' AND health_status != 'confirmed_gone'
       AND UPPER(COALESCE(grade, '')) IN ('S', 'A', 'PENDING')
       AND (COALESCE(last_x_polled_at, '') = '' OR last_x_polled_at <= ?)
     ORDER BY COALESCE(last_x_polled_at, '') ASC
     LIMIT ?`,
    [cutoff6hIso, nowIso, limit],
    [cutoff6hIso, limit],
  );
}

export function selectProjectsForXPoll(
  intelDb: DatabaseSync,
  appDb: DatabaseSync | undefined,
  maxX: number,
  trackedOnly = false,
  nowMs = Date.now(),
): XPollProjectRow[] {
  const nowIso = new Date(nowMs).toISOString();
  const cutoff6hIso = new Date(nowMs - 6 * 3_600_000).toISOString();
  const out: XPollProjectRow[] = [];
  const seen = new Set<string>();
  const pushUnique = (rows: XPollProjectRow[], cap: number) => {
    let added = 0;
    for (const row of rows) {
      if (out.length >= maxX || added >= cap) break;
      const key = row.handle.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(row);
        added += 1;
      }
    }
  };

  if (trackedOnly) {
    pushUnique(loadUserTrackedRows(intelDb, appDb, nowIso, maxX), maxX);
    return out;
  }

  // Reserve >= 60% for fair curated S/A/B round-robin, plus dedicated slots for tracked, stakeouts, emerging launchpads, & active non-B observation
  const curatedFloor = maxX <= 1 ? 0 : Math.min(maxX - 1, Math.ceil(maxX * 0.6));
  const extraBudget = Math.max(0, maxX - curatedFloor);
  const trackedQuota = Math.min(2, extraBudget);
  const launchpadQuota = Math.min(2, Math.max(0, extraBudget - trackedQuota));
  const obsActiveQuota = Math.min(2, Math.max(0, extraBudget - trackedQuota - launchpadQuota));
  const stakeoutQuota = Math.min(2, Math.max(0, extraBudget - trackedQuota - launchpadQuota - obsActiveQuota));

  const allTracked = loadUserTrackedRows(intelDb, appDb, nowIso, maxX);
  const allLaunchpads = loadEmergingLaunchpadRows(intelDb, nowIso, cutoff6hIso, Math.min(6, maxX));
  const allObsActive = loadActiveObservationNonBRows(intelDb, nowIso, cutoff6hIso, Math.min(6, maxX));
  const allStakeouts = loadActiveStakeoutRows(intelDb, nowIso, Math.min(6, maxX));
  const allCurated = loadCuratedPoolRows(intelDb, nowIso, maxX + extraBudget);

  pushUnique(allTracked, trackedQuota);
  pushUnique(allLaunchpads, launchpadQuota);
  pushUnique(allObsActive, obsActiveQuota);
  pushUnique(allStakeouts, stakeoutQuota);
  pushUnique(allCurated, maxX - out.length);

  // Backfill any unused slots
  if (out.length < maxX) pushUnique(allLaunchpads, maxX - out.length);
  if (out.length < maxX) pushUnique(allObsActive, maxX - out.length);
  if (out.length < maxX) pushUnique(allTracked, maxX - out.length);
  if (out.length < maxX) pushUnique(allStakeouts, maxX - out.length);
  return out;
}
