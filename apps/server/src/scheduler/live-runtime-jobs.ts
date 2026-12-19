/**
 * Live Runtime Built-in Scheduler Jobs:
 * 1. `analyst_task_worker` (60s, default max 4 tasks/tick, concurrency 2, re-entry locked):
 *    Dequeues queued `'analyst'` tasks from `intel.db.agent_tasks`, executes `brain.runAnalystTask`,
 *    persists results, and logs redacted errors + `agent_issues` + private Feishu Boss alerts on failure.
 * 2. `live_sensor_ingest` (10m, disabled cleanly in `:memory:` / test mode or `LIVE_SENSORS_ENABLED=0`):
 *    Delegates to fault-isolated `runLiveSensorIngestOnce` (Public TG + XFetcher + FastLane).
 * 3. `pool_3tier_poll` (10m):
 *    Gentle auto-demotion hygiene + real pool counts + latest live ingest stats.
 * 4. `chief_review` (2h):
 *    Runs `brain.runChiefReview`, escalates boss alerts, and protects `PINNED_SEED_HANDLES` / `pinned_immune=1`.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { PINNED_SEED_HANDLES, redactSecrets } from '@reson/core';
import { syncAllLaunchpadFeaturedEligibility } from '@reson/tools';
import type { BossFeishuNotifier } from '../delivery/boss-feishu-notifier.js';
import type { EnvMap } from '../middleware/client-ip.js';
import { runProjectLifecycleHygieneOnce, runProjectLifecycleHygieneOnceAsync } from './project-lifecycle-hygiene.js';
import { autoExpireStaleScoutDiscoveryQueue, yieldEventLoop } from './pod3-hygiene.js';
import {
  runZeroAiHighResonanceResurrectionSweepOnce,
  runZeroAiHighResonanceResurrectionSweepOnceAsync,
} from './zero-ai-resurrection.js';

export {
  ANALYST_WORKER_DEFAULTS,
  ANALYST_WORKER_POLL_INTERVAL_MS,
  computeAdaptiveAnalystDrainPlan,
  resetAnalystWorkerStateForTest,
  runAnalystTaskWorkerOnce,
  type AdaptiveDrainPlan,
  type AdaptiveDrainTier,
  type AnalystWorkerDeps,
  type AnalystWorkerSummary,
} from './analyst-task-worker.js';
export { runLiveSensorIngestOnce, type LiveSensorIngestDeps, type LiveSensorIngestSummary } from './live-sensor-ingest.js';
export { runFounderTeamEnrichOnce, type FounderTeamEnrichDeps, type FounderTeamEnrichSummary } from './team-enrichment-job.js';
export { runProfileAvatarHydratorOnce, type ProfileAvatarHydratorSummary } from './profile-hydrator-job.js';
export {
  runZeroAiHighResonanceResurrectionSweepOnce,
  runZeroAiHighResonanceResurrectionSweepOnceAsync,
  tryResurrectZeroAiProjectOnHighResonance,
  type ZeroAiResurrectionSweepSummary,
} from './zero-ai-resurrection.js';

export function drainQueuedPatrolTasksForChain(
  intelDb: DatabaseSync,
  chainSlug: string,
  summaryZh: string,
  nowIso: string,
): number {
  const rows = intelDb
    .prepare(
      `SELECT id FROM agent_tasks
       WHERE assigned_role = 'patrol' AND status = 'queued'
         AND (LOWER(chain_slug) = LOWER(?) OR chain_slug = '')
       ORDER BY priority DESC, created_at ASC
       LIMIT 20`,
    )
    .all(chainSlug) as Array<{ id: string }>;

  let drained = 0;
  for (const row of rows) {
    const claimed = intelDb
      .prepare(`UPDATE agent_tasks SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'`)
      .run(nowIso, row.id);
    if (Number(claimed.changes || 0) === 0) continue;
    intelDb
      .prepare(
        `UPDATE agent_tasks
         SET status = 'completed', steps_used = 1, result_json = ?, error_text = '', finished_at = ?
         WHERE id = ?`,
      )
      .run(
        JSON.stringify({
          chain_slug: chainSlug,
          summary_zh: summaryZh.slice(0, 300),
          drained_by: 'dynamic_chain_patrol',
        }),
        nowIso,
        row.id,
      );
    drained += 1;
  }
  return drained;
}

export function isLiveSensorsEnabled(env: EnvMap, intelDbPath?: string): boolean {
  const flag = String(env.LIVE_SENSORS_ENABLED ?? '').trim().toLowerCase();
  if (flag === '0' || flag === 'false' || flag === 'off') return false;
  if (flag === '1' || flag === 'true' || flag === 'on') return true;
  if (String(env.NODE_ENV || '').trim().toLowerCase() === 'test') return false;
  const dbPath = String(intelDbPath ?? env.INTEL_DB_PATH ?? '').trim();
  if (!dbPath || dbPath === ':memory:') return false;
  return true;
}

export function cleanupExpiredProcessedRawEvents(
  intelDb: DatabaseSync,
  nowMs: number,
  retentionDays = 14,
  maxDeletePerTick = 1000,
): number {
  const cutoffIso = new Date(nowMs - retentionDays * 86_400_000).toISOString();
  const limit = Math.max(1, Math.floor(maxDeletePerTick));
  try {
    const res = intelDb
      .prepare(
        `DELETE FROM raw_events
         WHERE rowid IN (
           SELECT rowid FROM raw_events
           WHERE processed_status = 'processed' AND received_at < ?
           LIMIT ?
         )`,
      )
      .run(cutoffIso, limit);
    return Number(res.changes || 0);
  } catch {
    return 0;
  }
}

export function runPool3TierPollOnce(intelDb: DatabaseSync, nowMs: number, appDb?: DatabaseSync) {
  const nowIso = new Date(nowMs).toISOString();
  const droppedRejected = intelDb
    .prepare(
      `UPDATE projects SET pool_tier = 'dropped', updated_at = ?
       WHERE pool_tier = 'observation' AND grade = 'REJECT'`,
    )
    .run(nowIso);
  const archivedGone = intelDb
    .prepare(
      `UPDATE projects SET pool_tier = 'archived', updated_at = ?
       WHERE pool_tier IN ('observation', 'featured') AND health_status = 'confirmed_gone'`,
    )
    .run(nowIso);
  const zombieHygiene = runProjectLifecycleHygieneOnce(intelDb, nowMs, appDb);
  const staleScoutQueue = autoExpireStaleScoutDiscoveryQueue(intelDb, nowMs, 48);
  const launchpadEligibility = syncAllLaunchpadFeaturedEligibility(intelDb, nowMs, 120);
  const rawEventsPurged = cleanupExpiredProcessedRawEvents(intelDb, nowMs, 14);
  const zeroAiResurrection = runZeroAiHighResonanceResurrectionSweepOnce(intelDb, { appDb, nowMs });

  return {
    ...buildPool3TierPollResult(
      intelDb,
      Number(droppedRejected.changes || 0),
      Number(archivedGone.changes || 0),
      zombieHygiene.zombie_sunk_count,
      zombieHygiene.milestones_retired,
      staleScoutQueue.expired_count,
    ),
    launchpad_eligibility: launchpadEligibility,
    raw_events_purged: rawEventsPurged,
    zero_ai_resurrection: zeroAiResurrection,
  };
}

export async function runPool3TierPollOnceAsync(intelDb: DatabaseSync, nowMs: number, appDb?: DatabaseSync) {
  const nowIso = new Date(nowMs).toISOString();
  const droppedRejected = intelDb
    .prepare(
      `UPDATE projects SET pool_tier = 'dropped', updated_at = ?
       WHERE pool_tier = 'observation' AND grade = 'REJECT'`,
    )
    .run(nowIso);
  await yieldEventLoop();
  const archivedGone = intelDb
    .prepare(
      `UPDATE projects SET pool_tier = 'archived', updated_at = ?
       WHERE pool_tier IN ('observation', 'featured') AND health_status = 'confirmed_gone'`,
    )
    .run(nowIso);
  await yieldEventLoop();
  const zombieHygiene = await runProjectLifecycleHygieneOnceAsync(intelDb, nowMs, 40, appDb);
  await yieldEventLoop();
  const staleScoutQueue = autoExpireStaleScoutDiscoveryQueue(intelDb, nowMs, 48);
  await yieldEventLoop();
  const launchpadEligibility = syncAllLaunchpadFeaturedEligibility(intelDb, nowMs, 120);
  const rawEventsPurged = cleanupExpiredProcessedRawEvents(intelDb, nowMs, 14);
  await yieldEventLoop();
  const zeroAiResurrection = await runZeroAiHighResonanceResurrectionSweepOnceAsync(intelDb, { appDb, nowMs });
  await yieldEventLoop();

  return {
    ...buildPool3TierPollResult(
      intelDb,
      Number(droppedRejected.changes || 0),
      Number(archivedGone.changes || 0),
      zombieHygiene.zombie_sunk_count,
      zombieHygiene.milestones_retired,
      staleScoutQueue.expired_count,
    ),
    launchpad_eligibility: launchpadEligibility,
    raw_events_purged: rawEventsPurged,
    zero_ai_resurrection: zeroAiResurrection,
  };
}

function buildPool3TierPollResult(
  intelDb: DatabaseSync,
  observationRejectedDropped: number,
  confirmedGoneArchived: number,
  zombieSunkCount: number,
  milestonesRetired: number,
  staleScoutQueueExpired: number,
) {
  const poolCounts = intelDb
    .prepare(`SELECT pool_tier, COUNT(*) AS cnt FROM projects GROUP BY pool_tier`)
    .all();
  const rawEventsRow = intelDb.prepare(`SELECT COUNT(*) AS cnt FROM raw_events`).get() as { cnt?: number } | undefined;
  const queuedRow = intelDb
    .prepare(`SELECT COUNT(*) AS cnt FROM agent_tasks WHERE status = 'queued'`)
    .get() as { cnt?: number } | undefined;
  const artifactsRow = intelDb
    .prepare(`SELECT COUNT(*) AS cnt FROM tracked_tweet_artifacts`)
    .get() as { cnt?: number } | undefined;

  return {
    pool_counts: poolCounts,
    hygiene: {
      observation_rejected_dropped: observationRejectedDropped,
      confirmed_gone_archived: confirmedGoneArchived,
      zombie_sunk_count: zombieSunkCount,
      milestones_retired: milestonesRetired,
      stale_scout_queue_expired: staleScoutQueueExpired,
    },
    live_stats: {
      raw_events_total: Number(rawEventsRow?.cnt || 0),
      queued_tasks: Number(queuedRow?.cnt || 0),
      tracked_artifacts_total: Number(artifactsRow?.cnt || 0),
    },
  };
}

export async function runChiefReviewJobOnce(deps: {
  intelDb: DatabaseSync;
  brain: BrainAdapter;
  bossNotifier: BossFeishuNotifier;
  nowFn?: () => number;
}) {
  const nowFn = deps.nowFn ?? (() => Date.now());
  const nowIso = new Date(nowFn()).toISOString();
  const openIssues = deps.intelDb
    .prepare(`SELECT id FROM agent_issues WHERE status = 'open' ORDER BY created_at DESC LIMIT 20`)
    .all() as Array<{ id?: string }>;
  const out = await deps.brain.runChiefReview({
    kind: 'source_health_audit',
    detail: 'Scheduled Chief Agent review across tasks, open issues, and source quality',
    issueIds: openIssues.map((r) => String(r.id || '')).filter(Boolean),
    triggeredAt: nowIso,
  });
  for (const esc of out.bossEscalations.slice(0, 4)) {
    const issueId = `iss_chief_${Date.now().toString(36)}`;
    await deps.bossNotifier.notifyAgentIssue({
      issueId,
      agentRole: 'chief',
      severity: esc.severity,
      summary: redactSecrets(esc.title.zh),
      detail: redactSecrets(esc.detail.zh),
      nowMs: nowFn(),
    });
  }
  const immuneRows = deps.intelDb
    .prepare(
      `SELECT handle FROM smart_accounts
       WHERE pinned_immune = 1
          OR UPPER(tier) = 'S'
          OR LOWER(entity_type) IN ('vc_fund', 'chain_official', 'launchpad_exchange')`,
    )
    .all() as Array<{ handle?: string }>;
  const immuneSet = new Set<string>([
    ...PINNED_SEED_HANDLES,
    ...immuneRows.map((r) => String(r.handle || '').trim().toLowerCase()).filter(Boolean),
  ]);
  for (const dem of out.smartAccountDemotions.slice(0, 5)) {
    const h = String(dem.handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!h || immuneSet.has(h)) continue;
    await deps.bossNotifier.notifySmartAccountDemotion({
      handle: h,
      reason: redactSecrets(dem.reason.zh),
      wilsonScore: 0,
      spamRatio: 0.7,
      nowMs: nowFn(),
    });
  }
  return {
    engine: deps.brain.engineName,
    dispatched_tasks: out.dispatchedTasks.length,
    escalations: out.bossEscalations.length,
    demotions: out.smartAccountDemotions.length,
  };
}
