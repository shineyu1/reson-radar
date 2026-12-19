/**
 * Reson V2.1 — DB Lookups & Batch Vitality Evaluator (`<= 175L`).
 * Re-exports all pure SSOT policy helpers from `project-vitality-policy.ts`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  computeProjectVitalityFromLookups,
  parseValidTimestampMs,
  type FollowerSnapshotPoint,
  type ProjectVitalityInput,
  type ProjectVitalityResult,
  type VitalityBatchLookups,
} from './project-vitality-policy.js';

export * from './project-vitality-policy.js';

function setMaxIso(map: Map<string, string>, handleLower: string, rawIso: string | null | undefined, nowMs: number): void {
  const ms = parseValidTimestampMs(rawIso, nowMs);
  if (ms === null) return;
  const prevIso = map.get(handleLower);
  const prevMs = prevIso ? parseValidTimestampMs(prevIso, nowMs) : null;
  if (prevMs === null || ms > prevMs) {
    map.set(handleLower, new Date(ms).toISOString());
  }
}

export function loadBatchVitalityLookups(
  intelDb: DatabaseSync,
  rawHandles: ReadonlyArray<string>,
  nowMs = Date.now(),
): VitalityBatchLookups {
  const latestArtifactTweetAt = new Map<string, string>();
  const snapshotsByHandle = new Map<string, FollowerSnapshotPoint[]>();
  const latestCommunityAt = new Map<string, string>();

  const handles = Array.from(
    new Set(rawHandles.map((h) => String(h || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean)),
  );
  if (handles.length === 0) {
    return { latestArtifactTweetAt, snapshotsByHandle, latestCommunityAt };
  }

  let hasWeb3Purity = false;
  try {
    hasWeb3Purity = (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>)
      .some((c) => String(c.name || '').toLowerCase() === 'web3_purity');
  } catch { /* minimal schema */ }

  const chunkSize = 200;
  for (let i = 0; i < handles.length; i += chunkSize) {
    const slice = handles.slice(i, i + chunkSize);
    const ph = slice.map(() => '?').join(',');

    // 1. tracked_tweet_artifacts
    try {
      const rows = intelDb.prepare(`
        SELECT LOWER(project_handle) AS h, MAX(captured_at) AS latest_at
        FROM tracked_tweet_artifacts
        WHERE LOWER(project_handle) IN (${ph}) AND COALESCE(status, 'alive') != 'deleted'
        GROUP BY LOWER(project_handle)
      `).all(...slice) as Array<{ h?: string; latest_at?: string }>;
      for (const r of rows) {
        if (r.h && r.latest_at) setMaxIso(latestArtifactTweetAt, r.h, r.latest_at, nowMs);
      }
    } catch { /* minimal schema */ }

    // 2. follower_snapshots
    try {
      const rows = intelDb.prepare(`
        SELECT LOWER(project_handle) AS h, followers, captured_at
        FROM follower_snapshots
        WHERE LOWER(project_handle) IN (${ph}) AND followers > 0
        ORDER BY captured_at ASC
      `).all(...slice) as Array<{ h?: string; followers?: number; captured_at?: string }>;
      for (const r of rows) {
        if (!r.h || !r.captured_at) continue;
        const list = snapshotsByHandle.get(r.h) ?? [];
        list.push({ followers: Number(r.followers || 0), captured_at: r.captured_at });
        snapshotsByHandle.set(r.h, list);
      }
    } catch { /* minimal schema */ }

    // 3a. endorsement_edges (excluding web3_purity = 0)
    try {
      const purityJoin = hasWeb3Purity ? `LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)` : '';
      const purityWhere = hasWeb3Purity ? `AND COALESCE(s.web3_purity, 1) != 0` : '';
      const rows = intelDb.prepare(`
        SELECT LOWER(e.target_handle) AS h,
               MAX(COALESCE(NULLIF(e.first_seen_at, ''), e.last_seen_at, '')) AS latest_at
        FROM endorsement_edges e
        ${purityJoin}
        WHERE LOWER(e.target_handle) IN (${ph}) ${purityWhere}
        GROUP BY LOWER(e.target_handle)
      `).all(...slice) as Array<{ h?: string; latest_at?: string }>;
      for (const r of rows) {
        if (r.h && r.latest_at) setMaxIso(latestCommunityAt, r.h, r.latest_at, nowMs);
      }
    } catch { /* minimal schema */ }

    // 3b. scout_mentions (excluding web3_purity = 0)
    try {
      const purityJoin = hasWeb3Purity ? `LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)` : '';
      const purityWhere = hasWeb3Purity ? `AND COALESCE(s.web3_purity, 1) != 0` : '';
      const rows = intelDb.prepare(`
        SELECT LOWER(m.target_handle) AS h,
               MAX(COALESCE(NULLIF(m.posted_at, ''), m.captured_at, '')) AS latest_at
        FROM scout_mentions m
        ${purityJoin}
        WHERE LOWER(m.target_handle) IN (${ph}) ${purityWhere}
        GROUP BY LOWER(m.target_handle)
      `).all(...slice) as Array<{ h?: string; latest_at?: string }>;
      for (const r of rows) {
        if (r.h && r.latest_at) setMaxIso(latestCommunityAt, r.h, r.latest_at, nowMs);
      }
    } catch { /* minimal schema */ }

    // 3c. raw_events mention stream (excluding tracked_tweet backfills)
    try {
      const rows = intelDb.prepare(`
        SELECT LOWER(project_handle) AS h, MAX(received_at) AS latest_at
        FROM raw_events
        WHERE LOWER(project_handle) IN (${ph})
          AND source_type IN ('scout_tweet', 'scout_mention', 'tg_public', 'mention')
        GROUP BY LOWER(project_handle)
      `).all(...slice) as Array<{ h?: string; latest_at?: string }>;
      for (const r of rows) {
        if (r.h && r.latest_at) setMaxIso(latestCommunityAt, r.h, r.latest_at, nowMs);
      }
    } catch { /* minimal schema */ }
  }

  return { latestArtifactTweetAt, snapshotsByHandle, latestCommunityAt };
}

export function assessBatchProjectVitality(
  intelDb: DatabaseSync,
  rows: ReadonlyArray<ProjectVitalityInput>,
  nowMs = Date.now(),
): Map<string, ProjectVitalityResult> {
  const lookups = loadBatchVitalityLookups(intelDb, rows.map((r) => r.handle), nowMs);
  const out = new Map<string, ProjectVitalityResult>();
  for (const row of rows) {
    const key = String(row.handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!key) continue;
    out.set(key, computeProjectVitalityFromLookups(row, lookups, nowMs));
  }
  return out;
}

export function assessProjectVitality(
  intelDb: DatabaseSync,
  proj: ProjectVitalityInput,
  nowMs = Date.now(),
  opts: { emptyTweetsConfirmed?: boolean } = {},
): ProjectVitalityResult {
  const lookups = loadBatchVitalityLookups(intelDb, [proj.handle], nowMs);
  return computeProjectVitalityFromLookups(proj, lookups, nowMs, opts);
}
