/**
 * Reson V2.1 — Unified Lifecycle Archival Executor & Hygiene Sweep (`project-lifecycle-hygiene.ts`, `<= 280L`).
 * Delegates 100% of sink/archive policy to the SSOT (`project-vitality.ts`):
 * - `observation` / `parked`: requires all 3 signals silent >14d AND zero active milestones
 * - `featured`: unified 21d silence threshold (zero conflict with `pod3-tier-hygiene.ts`)
 * - `tracked` (Level 4): strictly immune, NEVER auto-retired
 * NEVER touches `app.db.user_project_states`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { ProjectTransitionRepository } from '@reson/db';
import { parseRawTimestampMs, type CalendarMilestoneLike } from '../domain/calendar-utils.js';
import {
  DAY_MS,
  assessBatchProjectVitality,
  evaluateProjectArchiveDecision,
  type ProjectVitalityInput,
} from '../domain/project-vitality.js';
import { runPod3DossierHygieneOnce, runPod3DossierHygieneOnceAsync, yieldEventLoop } from './pod3-hygiene.js';

interface LifecycleCandidateRow extends ProjectVitalityInput {
  pool_tier: string;
  health_status: string;
}

interface MilestoneRow extends CalendarMilestoneLike {
  project_handle: string;
}

export interface LifecycleHygieneSummary {
  featured_scanned: number;
  zombie_sunk_count: number;
  milestones_retired: number;
  sunk_handles: string[];
}

export interface ArchiveProjectToWildInput {
  handle: string;
  fromTier: string;
  reasonZh: string;
  reasonEn: string;
  actor: string;
  nowMs: number;
  cooldownDays?: number;
}

function prepareLifecycleSinkUpdateStmt(intelDb: DatabaseSync): {
  stmt: ReturnType<DatabaseSync['prepare']>;
  mode: 'full' | 'legacy_cooldown' | 'minimal';
} {
  try {
    return {
      mode: 'full',
      stmt: intelDb.prepare(
        `UPDATE projects
         SET pool_tier = 'archived', zombie_flagged_at = ?, pool_reason_zh = ?, pool_reason_en = ?,
             released_to_wild_at = ?, cooldown_until = ?, pool_level = 0, pool_sub_tag = 'wild_ocean', updated_at = ?
         WHERE handle = ?`,
      ),
    };
  } catch {
    try {
      return {
        mode: 'legacy_cooldown',
        stmt: intelDb.prepare(
          `UPDATE projects
           SET pool_tier = 'archived', zombie_flagged_at = ?, pool_reason_zh = ?, pool_reason_en = ?, cooldown_until = ?, updated_at = ?
           WHERE handle = ?`,
        ),
      };
    } catch {
      return {
        mode: 'minimal',
        stmt: intelDb.prepare(`UPDATE projects SET pool_tier = 'archived', updated_at = ? WHERE handle = ?`),
      };
    }
  }
}

function executeArchiveWrite(
  intelDb: DatabaseSync,
  transitionRepo: ProjectTransitionRepository,
  updater: ReturnType<typeof prepareLifecycleSinkUpdateStmt>,
  input: {
    handle: string; fromTier: string; reasonZh: string; reasonEn: string;
    actor: string; nowIso: string; cooldownUntilIso: string;
  },
): void {
  try {
    if (updater.mode === 'full') {
      updater.stmt.run(input.nowIso, input.reasonZh, input.reasonEn, input.nowIso, input.cooldownUntilIso, input.nowIso, input.handle);
    } else if (updater.mode === 'legacy_cooldown') {
      updater.stmt.run(input.nowIso, input.reasonZh, input.reasonEn, input.cooldownUntilIso, input.nowIso, input.handle);
    } else {
      updater.stmt.run(input.nowIso, input.handle);
    }
  } catch {
    try {
      intelDb
        .prepare(`UPDATE projects SET pool_tier = 'archived', zombie_flagged_at = ?, pool_reason_zh = ?, pool_reason_en = ?, updated_at = ? WHERE handle = ?`)
        .run(input.nowIso, input.reasonZh, input.reasonEn, input.nowIso, input.handle);
    } catch {
      intelDb.prepare(`UPDATE projects SET pool_tier = 'archived', updated_at = ? WHERE handle = ?`).run(input.nowIso, input.handle);
    }
  }
  try {
    transitionRepo.record({
      projectHandle: input.handle,
      transitionType: 'zombie_sunk',
      fromValue: input.fromTier || 'featured',
      toValue: 'archived',
      reasonZh: input.reasonZh,
      reasonEn: input.reasonEn,
      actor: input.actor,
      createdAt: input.nowIso,
    });
  } catch { /* ignore minimal legacy schema */ }
}

/** Single authoritative archival executor shared by lifecycle hygiene, observation patrol, and pod3 featured sweep. */
export function archiveProjectToWildOcean(intelDb: DatabaseSync, input: ArchiveProjectToWildInput): void {
  const nowIso = new Date(input.nowMs).toISOString();
  const cooldownUntilIso = new Date(input.nowMs + (input.cooldownDays ?? 7) * DAY_MS).toISOString();
  const updater = prepareLifecycleSinkUpdateStmt(intelDb);
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  executeArchiveWrite(intelDb, transitionRepo, updater, {
    handle: input.handle,
    fromTier: input.fromTier,
    reasonZh: input.reasonZh,
    reasonEn: input.reasonEn,
    actor: input.actor,
    nowIso,
    cooldownUntilIso,
  });
}

function loadLifecycleLookups(intelDb: DatabaseSync, nowMs: number) {
  const msByHandle = new Map<string, MilestoneRow[]>();
  try {
    for (const m of intelDb
      .prepare(
        `SELECT project_handle, status, starts_at, ends_at
         FROM project_milestones
         WHERE LOWER(COALESCE(status, '')) != 'ended'`,
      )
      .all() as unknown as MilestoneRow[]) {
      const h = String(m.project_handle || '').toLowerCase();
      if (!h) continue;
      const list = msByHandle.get(h) ?? [];
      list.push(m);
      msByHandle.set(h, list);
    }
  } catch { /* minimal schema */ }

  // Only signals within 35d can affect 14d/21d silence thresholds; avoids full historical signal_pool scan
  const signalCutoffIso = new Date(nowMs - 35 * DAY_MS).toISOString();
  const latestSignalByHandle = new Map<string, string>();
  try {
    for (const s of intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, MAX(event_occurred_at) AS latest_at
         FROM signal_pool
         WHERE certainty != 'noise' AND pool_status != 'dismissed' AND event_occurred_at >= ?
         GROUP BY LOWER(project_handle)`,
      )
      .all(signalCutoffIso) as Array<{ h?: string; latest_at?: string }>) {
      if (s.h && s.latest_at) latestSignalByHandle.set(s.h, s.latest_at);
    }
  } catch { /* minimal schema */ }

  return { msByHandle, latestSignalByHandle };
}

function loadLifecycleCandidates(intelDb: DatabaseSync): LifecycleCandidateRow[] {
  try {
    return intelDb
      .prepare(
        `SELECT handle, COALESCE(pool_tier, 'featured') AS pool_tier,
                COALESCE(health_status, '') AS health_status,
                COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(first_seen_at, '') AS first_seen_at,
                COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at,
                COALESCE(account_created_at, '') AS account_created_at,
                first_seen_followers, current_followers,
                COALESCE(last_manual_refresh_at, '') AS last_manual_refresh_at
         FROM projects
         WHERE pool_tier IN ('featured', 'observation', 'parked')`,
      )
      .all() as unknown as LifecycleCandidateRow[];
  } catch {
    return intelDb
      .prepare(
        `SELECT handle, COALESCE(pool_tier, 'featured') AS pool_tier,
                COALESCE(health_status, '') AS health_status,
                COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(first_seen_at, '') AS first_seen_at,
                COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at
         FROM projects
         WHERE pool_tier IN ('featured', 'observation', 'parked')`,
      )
      .all() as unknown as LifecycleCandidateRow[];
  }
}

function retireExpiredMilestonesSync(intelDb: DatabaseSync, nowMs: number, nowIso: string): number {
  let retired = 0;
  try {
    const openTimed = intelDb
      .prepare(`SELECT id, ends_at FROM project_milestones WHERE ends_at IS NOT NULL AND ends_at != '' AND LOWER(COALESCE(status, '')) != 'ended'`)
      .all() as Array<{ id: number; ends_at: string }>;
    const retireStmt = intelDb.prepare(`UPDATE project_milestones SET status = 'ended', updated_at = ? WHERE id = ?`);
    for (const row of openTimed) {
      const endMs = parseRawTimestampMs(row.ends_at, nowMs);
      if (endMs !== null && endMs < nowMs) {
        retireStmt.run(nowIso, row.id);
        retired += 1;
      }
    }
  } catch { /* minimal legacy schema */ }
  return retired;
}

function loadActiveUserTrackedHandleSet(appDb?: DatabaseSync): Set<string> {
  const out = new Set<string>();
  if (!appDb) return out;
  try {
    const rows = appDb
      .prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM user_project_states WHERE work_state IN ('tracking', 'participated', 'claimable')`)
      .all() as Array<{ h?: string }>;
    for (const r of rows) {
      const h = String(r.h || '').trim().toLowerCase();
      if (h) out.add(h);
    }
  } catch { /* minimal test schema */ }
  return out;
}

export function runProjectLifecycleHygieneOnce(
  intelDb: DatabaseSync,
  nowMs: number,
  appDb?: DatabaseSync,
): LifecycleHygieneSummary {
  const nowIso = new Date(nowMs).toISOString();
  const milestonesRetired = retireExpiredMilestonesSync(intelDb, nowMs, nowIso);
  const candidates = loadLifecycleCandidates(intelDb);

  const userTrackedHandles = loadActiveUserTrackedHandleSet(appDb);
  if (candidates.length === 0) {
    try { runPod3DossierHygieneOnce(intelDb, nowMs, userTrackedHandles); } catch { /* ignore */ }
    return { featured_scanned: 0, zombie_sunk_count: 0, milestones_retired: milestonesRetired, sunk_handles: [] };
  }

  const { msByHandle, latestSignalByHandle } = loadLifecycleLookups(intelDb, nowMs);
  const vitalityMap = assessBatchProjectVitality(intelDb, candidates, nowMs);
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const cooldownUntilIso = new Date(nowMs + 7 * DAY_MS).toISOString();
  const updater = prepareLifecycleSinkUpdateStmt(intelDb);

  const sunkHandles: string[] = [];
  for (const proj of candidates) {
    const key = proj.handle.toLowerCase();
    if (userTrackedHandles.has(key)) continue;
    const vitality = vitalityMap.get(key);
    if (!vitality) continue;
    const decision = evaluateProjectArchiveDecision({
      poolTier: proj.pool_tier,
      healthStatus: proj.health_status,
      milestones: msByHandle.get(key) ?? [],
      vitality,
      latestSignalAt: latestSignalByHandle.get(key) || '',
      firstSeenAt: proj.first_seen_at,
      createdAt: proj.created_at,
      nowMs,
    });
    if (!decision.shouldArchive) continue;
    executeArchiveWrite(intelDb, transitionRepo, updater, {
      handle: proj.handle,
      fromTier: decision.fromTier,
      reasonZh: decision.reasonZh,
      reasonEn: decision.reasonEn,
      actor: 'lifecycle_hygiene',
      nowIso,
      cooldownUntilIso,
    });
    sunkHandles.push(proj.handle);
  }

  try { runPod3DossierHygieneOnce(intelDb, nowMs, userTrackedHandles); } catch { /* ignore */ }
  return {
    featured_scanned: candidates.length,
    zombie_sunk_count: sunkHandles.length,
    milestones_retired: milestonesRetired,
    sunk_handles: sunkHandles,
  };
}

export async function runProjectLifecycleHygieneOnceAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  batchSize = 100,
  appDb?: DatabaseSync,
): Promise<LifecycleHygieneSummary> {
  const chunk = Math.max(1, Math.floor(batchSize));
  const nowIso = new Date(nowMs).toISOString();
  let milestonesRetired = 0;
  try {
    const openTimed = intelDb
      .prepare(`SELECT id, ends_at FROM project_milestones WHERE ends_at IS NOT NULL AND ends_at != '' AND LOWER(COALESCE(status, '')) != 'ended'`)
      .all() as Array<{ id: number; ends_at: string }>;
    const retireStmt = intelDb.prepare(`UPDATE project_milestones SET status = 'ended', updated_at = ? WHERE id = ?`);
    for (let i = 0; i < openTimed.length; i += 1) {
      const row = openTimed[i]!;
      const endMs = parseRawTimestampMs(row.ends_at, nowMs);
      if (endMs !== null && endMs < nowMs) {
        retireStmt.run(nowIso, row.id);
        milestonesRetired += 1;
      }
      if ((i + 1) % chunk === 0) await yieldEventLoop();
    }
  } catch { /* minimal legacy schema */ }

  await yieldEventLoop();
  const candidates = loadLifecycleCandidates(intelDb);
  const userTrackedHandles = loadActiveUserTrackedHandleSet(appDb);
  if (candidates.length === 0) {
    try { await runPod3DossierHygieneOnceAsync(intelDb, nowMs, userTrackedHandles); } catch { /* ignore */ }
    return { featured_scanned: 0, zombie_sunk_count: 0, milestones_retired: milestonesRetired, sunk_handles: [] };
  }

  await yieldEventLoop();
  const { msByHandle, latestSignalByHandle } = loadLifecycleLookups(intelDb, nowMs);
  const vitalityMap = new Map<string, ReturnType<typeof assessBatchProjectVitality> extends Map<string, infer V> ? V : never>();
  const vitalityChunk = Math.min(chunk, 25);
  for (let i = 0; i < candidates.length; i += vitalityChunk) {
    const slice = candidates.slice(i, i + vitalityChunk);
    const part = assessBatchProjectVitality(intelDb, slice, nowMs);
    for (const [k, v] of part) vitalityMap.set(k, v);
    if (i + vitalityChunk < candidates.length) await yieldEventLoop();
  }
  await yieldEventLoop();

  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const cooldownUntilIso = new Date(nowMs + 7 * DAY_MS).toISOString();
  const updater = prepareLifecycleSinkUpdateStmt(intelDb);

  const sunkHandles: string[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const proj = candidates[i]!;
    const key = proj.handle.toLowerCase();
    if (userTrackedHandles.has(key)) continue;
    const vitality = vitalityMap.get(key);
    if (vitality) {
      const decision = evaluateProjectArchiveDecision({
        poolTier: proj.pool_tier,
        healthStatus: proj.health_status,
        milestones: msByHandle.get(key) ?? [],
        vitality,
        latestSignalAt: latestSignalByHandle.get(key) || '',
        firstSeenAt: proj.first_seen_at,
        createdAt: proj.created_at,
        nowMs,
      });
      if (decision.shouldArchive) {
        executeArchiveWrite(intelDb, transitionRepo, updater, {
          handle: proj.handle,
          fromTier: decision.fromTier,
          reasonZh: decision.reasonZh,
          reasonEn: decision.reasonEn,
          actor: 'lifecycle_hygiene',
          nowIso,
          cooldownUntilIso,
        });
        sunkHandles.push(proj.handle);
      }
    }
    if ((i + 1) % chunk === 0) await yieldEventLoop();
  }

  await yieldEventLoop();
  try { await runPod3DossierHygieneOnceAsync(intelDb, nowMs, userTrackedHandles); } catch { /* ignore */ }
  return {
    featured_scanned: candidates.length,
    zombie_sunk_count: sunkHandles.length,
    milestones_retired: milestonesRetired,
    sunk_handles: sunkHandles,
  };
}
