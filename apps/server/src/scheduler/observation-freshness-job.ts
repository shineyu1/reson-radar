/**
 * Observation Freshness & Anti-Zombie Patrol (`observation-freshness-job.ts`, `<= 360L`).
 * Hourly lightweight 0-Token patrol (15 observation Grade-B projects/tick):
 * - Dynamic tiered polling via SSOT (`3d -> 7d -> 14d` based on `last_vitality_at`)
 * - 0-Token lightweight trace to `tracked_tweet_artifacts` + `signal_pool` when <14d official tweet found
 * - Three-signal all-silent >14d archival gate via SSOT (`evaluateProjectArchiveDecision` + `archiveProjectToWildOcean`)
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import { getSharedXFetcher } from '@reson/tools';
import { HARD_ACTIONABLE_RE } from '../signal-pipeline/stage1-rules.js';
import { checkCatcherNoiseGate, loadCatcherNoiseGateContext } from '../agent-loop/catcher-noise-gate.js';
import type { CalendarMilestoneLike } from '../domain/calendar-utils.js';
import {
  DAY_MS,
  assessBatchProjectVitality,
  assessProjectVitality,
  evaluateProjectArchiveDecision,
  parseValidTimestampMs,
  type ProjectVitalityInput,
} from '../domain/project-vitality.js';
import { countDistinctSmartResonance, evaluateBackgroundAnalystGate, isGateActiveForDb } from './analyst-task-gate.js';
import { recordObservationTweetTraceZeroToken } from './lifecycle-revive.js';
import { archiveProjectToWildOcean } from './project-lifecycle-hygiene.js';

const FRESH_ACTIONABLE_MS = 7 * DAY_MS;
const STAKEOUT_POLL_INTERVAL_MS = 12 * 3_600_000;
const STALE_PENDING_AGE_MS = 2 * 3_600_000;
export const DEFAULT_PENDING_RESCUE_LIMIT = 24;
export const PENDING_STALE_RESCUE_PRIORITY = 88;
const MAX_PENDING_RESCUE_LIMIT = 60;

function resolvePendingRescueLimit(
  explicit: number | undefined,
  env: Record<string, string | undefined> | undefined,
): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(0, Math.min(MAX_PENDING_RESCUE_LIMIT, Math.floor(explicit)));
  }
  const rawEnv = env?.PENDING_STALE_RESCUE_LIMIT ?? process.env.PENDING_STALE_RESCUE_LIMIT;
  if (rawEnv !== undefined && String(rawEnv).trim() !== '') {
    const parsed = Number(rawEnv);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(MAX_PENDING_RESCUE_LIMIT, Math.floor(parsed)));
    }
  }
  return DEFAULT_PENDING_RESCUE_LIMIT;
}

export interface ObservationFreshnessOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  limit?: number;
  pendingRescueLimit?: number;
  minGapMs?: number;
}

export interface ObservationFreshnessSummary {
  scanned: number;
  updated_tweet_at: number;
  traced_handles: string[];
  archived_handles: string[];
  woken_handles: string[];
  rescued_pending_handles: string[];
  errors: string[];
}

interface ObsCandidateRow extends ProjectVitalityInput {
  chain_slug: string;
  pool_tier: string;
  health_status: string;
  last_x_polled_at: string;
  is_stakeout?: number;
}

function loadObservationCandidatePool(intelDb: DatabaseSync, scanCap: number): ObsCandidateRow[] {
  try {
    return intelDb
      .prepare(
        `SELECT p.handle, COALESCE(p.chain_slug, '') AS chain_slug,
                COALESCE(p.pool_tier, 'observation') AS pool_tier,
                COALESCE(p.health_status, 'healthy') AS health_status,
                COALESCE(p.last_tweet_at, '') AS last_tweet_at,
                COALESCE(p.last_x_polled_at, '') AS last_x_polled_at,
                COALESCE(p.account_created_at, '') AS account_created_at,
                COALESCE(p.first_seen_at, p.created_at) AS first_seen_at,
                COALESCE(p.created_at, '') AS created_at,
                COALESCE(p.updated_at, '') AS updated_at,
                p.first_seen_followers, p.current_followers,
                COALESCE(p.last_manual_refresh_at, '') AS last_manual_refresh_at,
                EXISTS (SELECT 1 FROM project_hypotheses h WHERE LOWER(h.project_handle) = LOWER(p.handle) AND h.status = 'active') AS is_stakeout
         FROM projects p
         WHERE (p.pool_tier = 'observation' AND UPPER(p.grade) = 'B')
            OR (p.pool_tier IN ('observation', 'parked')
                AND EXISTS (SELECT 1 FROM project_hypotheses h WHERE LOWER(h.project_handle) = LOWER(p.handle) AND h.status = 'active'))
         ORDER BY is_stakeout DESC, COALESCE(p.last_x_polled_at, '') ASC, p.first_seen_at ASC
         LIMIT ?`,
      )
      .all(scanCap) as unknown as ObsCandidateRow[];
  } catch {
    return intelDb
      .prepare(
        `SELECT handle, COALESCE(chain_slug, '') AS chain_slug,
                COALESCE(pool_tier, 'observation') AS pool_tier,
                COALESCE(health_status, 'healthy') AS health_status,
                COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(last_x_polled_at, '') AS last_x_polled_at,
                COALESCE(account_created_at, '') AS account_created_at,
                COALESCE(first_seen_at, created_at) AS first_seen_at,
                COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at,
                first_seen_followers, current_followers
         FROM projects
         WHERE pool_tier = 'observation' AND UPPER(grade) = 'B'
         ORDER BY COALESCE(last_x_polled_at, '') ASC, first_seen_at ASC
         LIMIT ?`,
      )
      .all(scanCap) as unknown as ObsCandidateRow[];
  }
}

export function selectDueObservationCandidates(
  intelDb: DatabaseSync,
  nowMs: number,
  limit: number,
): Array<{ row: ObsCandidateRow; pollIntervalMs: number; poolSubTag: string }> {
  const pool = loadObservationCandidatePool(intelDb, Math.max(limit * 8, 120));
  if (pool.length === 0) return [];
  const vitalityMap = assessBatchProjectVitality(intelDb, pool, nowMs);
  const due: Array<{ row: ObsCandidateRow; pollIntervalMs: number; poolSubTag: string }> = [];

  for (const row of pool) {
    const vit = vitalityMap.get(row.handle.toLowerCase());
    const tieredMs = vit?.poll_interval_ms ?? 3 * DAY_MS;
    const isStakeout = Number(row.is_stakeout || 0) > 0;
    const effectiveIntervalMs = isStakeout ? Math.min(STAKEOUT_POLL_INTERVAL_MS, tieredMs) : tieredMs;
    const lastPolledMs = parseValidTimestampMs(row.last_x_polled_at, nowMs);
    const isDue = lastPolledMs === null || nowMs - lastPolledMs >= effectiveIntervalMs;
    if (!isDue) continue;
    due.push({ row, pollIntervalMs: effectiveIntervalMs, poolSubTag: vit?.pool_sub_tag ?? 'obs_step_3d' });
    if (due.length >= limit) break;
  }
  return due;
}

function rescueStalePendingObservationProjects(
  intelDb: DatabaseSync,
  nowMs: number,
  nowIso: string,
  pendingRescueLimit: number,
  summary: ObservationFreshnessSummary,
): void {
  if (pendingRescueLimit <= 0) return;
  try {
    const pendingCutoffIso = new Date(nowMs - STALE_PENDING_AGE_MS).toISOString();
    const recentFailCutoffIso = new Date(nowMs - DAY_MS).toISOString();
    const stalePendingRows = intelDb
      .prepare(
        `SELECT p.handle, COALESCE(p.chain_slug, '') AS chain_slug,
                COALESCE(p.display_name, '') AS display_name,
                COALESCE(p.one_liner_zh, '') AS one_liner_zh,
                COALESCE(p.one_liner_en, '') AS one_liner_en,
                COALESCE(p.first_discoverer, '') AS first_discoverer,
                COALESCE(p.website_url, '') AS website_url,
                COALESCE(p.canonical_root_domain, '') AS canonical_root_domain
         FROM projects p
         WHERE p.pool_tier = 'observation' AND UPPER(p.grade) = 'PENDING'
           AND COALESCE(NULLIF(p.updated_at, ''), p.first_seen_at, p.created_at) < ?
           AND NOT EXISTS (
             SELECT 1 FROM agent_tasks t
             WHERE LOWER(t.target_handle) = LOWER(p.handle)
               AND (t.assigned_role = 'analyst' OR t.task_type = 'pending_stale_rescue')
               AND t.status IN ('queued', 'running')
           )
         ORDER BY COALESCE(p.signal_score, 0) DESC, COALESCE(p.first_seen_at, p.created_at) ASC
         LIMIT ?`,
      )
      .all(pendingCutoffIso, Math.max(pendingRescueLimit * 3, 24)) as Array<{
        handle: string; chain_slug: string; display_name: string; one_liner_zh: string; one_liner_en: string;
        first_discoverer: string; website_url: string; canonical_root_domain: string;
      }>;
    const noiseGate = loadCatcherNoiseGateContext(intelDb);
    const recentFailStmt = intelDb.prepare(
      `SELECT COUNT(*) AS c FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status = 'failed'
         AND COALESCE(NULLIF(finished_at, ''), created_at) >= ?`,
    );
    const insertPendingRescueStmt = intelDb.prepare(
      `INSERT INTO agent_tasks (
         id, task_type, assigned_role, target_handle, chain_slug, priority, status,
         max_steps, timeout_ms, payload_json, created_by, created_at
       ) VALUES (?, 'pending_stale_rescue', 'analyst', ?, ?, ?, 'queued', ?, ?, ?, 'observation_freshness_patrol', ?)`,
    );

    const seenRescueHandles = new Set<string>();
    for (const sp of stalePendingRows) {
      if (summary.rescued_pending_handles.length >= pendingRescueLimit) break;
      const normHandle = String(sp.handle || '').trim().toLowerCase();
      if (!normHandle || seenRescueHandles.has(normHandle)) continue;
      seenRescueHandles.add(normHandle);
      const failCnt = Number((recentFailStmt.get(sp.handle, recentFailCutoffIso) as { c?: number } | undefined)?.c || 0);
      if (failCnt >= 3) continue;
      const rescueText = [sp.display_name, sp.website_url, sp.one_liner_zh, sp.one_liner_en].filter(Boolean).join(' ');
      if (checkCatcherNoiseGate(noiseGate, { handle: sp.handle, text: rescueText }).suppress) continue;
      const rescuePayload = {
        trigger: 'pending_stale_rescue', website_url: sp.website_url,
        mentioned_domain: sp.canonical_root_domain || '',
        ...(sp.first_discoverer ? { discoverer: sp.first_discoverer } : {}),
      };
      const gate = evaluateBackgroundAnalystGate(intelDb, {
        targetHandle: sp.handle, taskType: 'pending_stale_rescue',
        payload: { ...rescuePayload, display_name: sp.display_name, text: rescueText }, nowMs,
      });
      if (!gate.allow) continue;
      const taskId = `task_pnd_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      insertPendingRescueStmt.run(
        taskId, sp.handle, sp.chain_slug, PENDING_STALE_RESCUE_PRIORITY,
        Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        JSON.stringify(rescuePayload), nowIso,
      );
      summary.rescued_pending_handles.push(sp.handle);
    }
  } catch (err) {
    summary.errors.push(`pending_rescue:${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function runObservationFreshnessPatrolOnce(
  opts: ObservationFreshnessOptions,
): Promise<ObservationFreshnessSummary> {
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const limit = Math.max(1, Math.min(30, opts.limit ?? 15));
  const { intelDb } = opts;

  const summary: ObservationFreshnessSummary = {
    scanned: 0, updated_tweet_at: 0, traced_handles: [], archived_handles: [], woken_handles: [], rescued_pending_handles: [], errors: [],
  };

  rescueStalePendingObservationProjects(intelDb, nowMs, nowIso, resolvePendingRescueLimit(opts.pendingRescueLimit, opts.env), summary);

  const dueCandidates = selectDueObservationCandidates(intelDb, nowMs, limit);
  if (dueCandidates.length === 0) return summary;

  const fetcher = getSharedXFetcher({
    env: opts.env,
    fetchFn: opts.fetchFn,
    nowFn: opts.nowFn,
    minGapMs: opts.minGapMs ?? (opts.fetchFn ? 0 : 400),
  });
  const milestonesStmt = intelDb.prepare(`SELECT status, starts_at, ends_at FROM project_milestones WHERE LOWER(project_handle) = LOWER(?)`);
  const dupTaskStmt = intelDb.prepare(
    `SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`,
  );
  const enqueueStmt = intelDb.prepare(
    `INSERT INTO agent_tasks (
       id, task_type, assigned_role, target_handle, chain_slug, priority, status,
       max_steps, timeout_ms, payload_json, created_by, created_at
     ) VALUES (?, 'observation_actionable_wakeup', 'analyst', ?, ?, ?, 'queued', ?, ?, ?, 'observation_freshness_patrol', ?)`,
  );

  for (const { row } of dueCandidates) {
    summary.scanned += 1;
    if (/^web__[a-z0-9_]+$/i.test(row.handle)) {
      try { intelDb.prepare(`UPDATE projects SET last_x_polled_at = ?, updated_at = ? WHERE handle = ?`).run(nowIso, nowIso, row.handle); } catch { /* ignore */ }
      continue;
    }
    try {
      const res = await fetcher.fetchUserTweets(row.handle, 5);
      if (!res.ok) {
        if (res.error) summary.errors.push(`${row.handle}:${res.error}`);
        continue;
      }

      const tweets = res.data?.tweets ?? [];
      let newestMs: number | null = null;
      let actionableTweet: { id?: string; text: string; createdAt: string } | null = null;
      for (const tw of tweets) {
        const ms = parseValidTimestampMs(tw.createdAt, nowMs);
        if (ms !== null) {
          if (newestMs === null || ms > newestMs) newestMs = ms;
          if (!actionableTweet && nowMs - ms <= FRESH_ACTIONABLE_MS && HARD_ACTIONABLE_RE.test(String(tw.text || ''))) {
            actionableTweet = { id: tw.id, text: String(tw.text || '').slice(0, 260), createdAt: String(tw.createdAt || '') };
          }
        }
      }

      const prevTweetMs = parseValidTimestampMs(row.last_tweet_at, nowMs);
      const effectiveTweetMs = newestMs !== null && (prevTweetMs === null || newestMs > prevTweetMs) ? newestMs : prevTweetMs;
      const effectiveTweetIso = effectiveTweetMs !== null ? new Date(effectiveTweetMs).toISOString() : String(row.last_tweet_at || '');

      if (newestMs !== null) summary.updated_tweet_at += 1;

      // 0-Token lightweight trace to tracked_tweet_artifacts + signal_pool for <14d official tweet
      const trace = recordObservationTweetTraceZeroToken(intelDb, row.handle, tweets, nowMs, 'observation_patrol');
      if (trace.recorded) summary.traced_handles.push(row.handle);

      const postVitality = assessProjectVitality(
        intelDb,
        { ...row, last_tweet_at: effectiveTweetIso },
        nowMs,
        { emptyTweetsConfirmed: tweets.length === 0 },
      );

      try {
        intelDb.prepare(
          `UPDATE projects
           SET last_x_polled_at = ?, last_tweet_at = ?,
               zombie_flagged_at = CASE WHEN ? = 1 THEN '' ELSE zombie_flagged_at END,
               pool_level = 1, pool_sub_tag = ?, updated_at = ?
           WHERE handle = ?`,
        ).run(nowIso, effectiveTweetIso, postVitality.tweet_active ? 1 : 0, postVitality.pool_sub_tag, nowIso, row.handle);
      } catch {
        intelDb
          .prepare(`UPDATE projects SET last_x_polled_at = ?, last_tweet_at = ?, updated_at = ? WHERE handle = ?`)
          .run(nowIso, effectiveTweetIso, nowIso, row.handle);
      }

      let milestones: CalendarMilestoneLike[] = [];
      try { milestones = milestonesStmt.all(row.handle) as unknown as CalendarMilestoneLike[]; } catch { milestones = []; }

      const archiveDecision = evaluateProjectArchiveDecision({
        poolTier: row.pool_tier,
        healthStatus: row.health_status,
        milestones,
        vitality: postVitality,
        firstSeenAt: row.first_seen_at,
        createdAt: row.created_at,
        nowMs,
      });
      if (archiveDecision.shouldArchive) {
        archiveProjectToWildOcean(intelDb, {
          handle: row.handle,
          fromTier: archiveDecision.fromTier,
          reasonZh: archiveDecision.reasonZh,
          reasonEn: archiveDecision.reasonEn,
          actor: 'observation_freshness_patrol',
          nowMs,
        });
        summary.archived_handles.push(row.handle);
        continue;
      }

      const allowWakeTask =
        !isGateActiveForDb(intelDb) ||
        opts.env?.AI_OBS_WAKEUP_ENABLED === '1' ||
        countDistinctSmartResonance(intelDb, row.handle) >= 3;
      if (actionableTweet && allowWakeTask && !dupTaskStmt.get(row.handle)) {
        const taskId = `task_obs_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
        const priority = Number(row.is_stakeout || 0) > 0 ? 92 : 88;
        enqueueStmt.run(
          taskId, row.handle, row.chain_slug, priority,
          AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
          JSON.stringify({ trigger: 'observation_actionable_wakeup', is_stakeout: Number(row.is_stakeout || 0) > 0, tweet: actionableTweet }), nowIso,
        );
        summary.woken_handles.push(row.handle);
      }
    } catch (err) {
      summary.errors.push(`${row.handle}:${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return summary;
}
