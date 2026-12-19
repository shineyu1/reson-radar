/**
 * Registers all built-in server background scheduler jobs (`RESON_ROLE=all | worker`).
 * Never invoked when `RESON_ROLE=web`.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { DELIVERY_LIMITS, verifySoulIntegrity } from '@reson/core';
import { ChainRosterRepository } from '@reson/db';
import type { BepusdtClient } from './billing/bepusdt-client.js';
import { reconcilePendingOrdersOnce } from './billing/orders-service.js';
import type { BossFeishuNotifier } from './delivery/boss-feishu-notifier.js';
import { deliverPendingOutbox } from './delivery/outbox.js';
import { runFeaturedProjectAlertsTick } from './delivery/featured-project-alerts.js';
import { tickMilestoneAlarms } from './delivery/milestone-alarm.js';
import { runV3AlertEngineTickOnce } from './delivery/v3-alert-engine.js';
import { dispatchDueDay27Receipts } from './delivery/monthly-receipt.js';
import { registerAutonomousAgentJobs } from './agent-loop/index.js';
import type { FastLaneDecision, IncomingFastEvent } from './domain/fast-lane.js';
import type { EnvMap } from './middleware/client-ip.js';
import { runSafeWalCheckpoint, type BuiltinScheduler } from './scheduler/index.js';
import { runProfileTemplateSelfHealOnceAsync } from './scheduler/profile-template-self-heal.js';
import { runCompoundingJobsOnceAsync } from './scheduler/compounding-jobs.js';
import { runDeletedArtifactsCheckJobOnce } from './scheduler/deleted-artifacts-job.js';
import {
  ANALYST_WORKER_POLL_INTERVAL_MS,
  drainQueuedPatrolTasksForChain,
  isLiveSensorsEnabled,
  runAnalystTaskWorkerOnce,
  runChiefReviewJobOnce,
  runFounderTeamEnrichOnce,
  runLiveSensorIngestOnce,
  runPool3TierPollOnceAsync,
} from './scheduler/live-runtime-jobs.js';

export interface RegisterAllServerJobsInput {
  scheduler: BuiltinScheduler;
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  brain: BrainAdapter;
  env: EnvMap;
  governanceDir: string;
  bepusdtClient: BepusdtClient;
  bossNotifier: BossFeishuNotifier;
  fastLane: { processEvent(input: IncomingFastEvent, nowMs?: number): Promise<FastLaneDecision> };
  earlyTeaserEnabled: boolean;
  resolvedIntelPathForSensors?: string;
  nowFn: () => number;
  fetchFn: typeof globalThis.fetch;
}

const CORE_PATROL_SLUGS = new Set([
  'robinhood', 'hyperevm', 'monad', 'base', 'solana', 'zero', 'giwa', 'ethereum', 'bsc', 'arbitrum',
]);

export function registerAllServerJobs(input: RegisterAllServerJobsInput): void {
  const {
    scheduler, appDb, intelDb, brain, env, governanceDir,
    bepusdtClient, bossNotifier, fastLane, earlyTeaserEnabled,
    resolvedIntelPathForSensors, nowFn, fetchFn,
  } = input;

  // 1. 15s Outbox Delivery Loop
  scheduler.register({
    name: 'outbox_deliver',
    intervalMs: DELIVERY_LIMITS.outboxIntervalMs,
    enabled: env.OUTBOX_LOOP_ENABLED !== '0',
    handler: () => deliverPendingOutbox(appDb, { nowMs: nowFn(), fetchFn, env }),
  });

  // 2. 15s BEpusdt Billing Reconciler
  scheduler.register({
    name: 'billing_reconciler',
    intervalMs: 15_000,
    handler: () => reconcilePendingOrdersOnce(appDb, { client: bepusdtClient, nowMs: nowFn() }),
  });

  const liveWarmup = String(env.NODE_ENV || '').trim().toLowerCase() !== 'test';

  // 3. Hourly non-blocking WAL Checkpoint (PASSIVE) across both app.db & intel.db (staggered off :00 pileup)
  scheduler.register({
    name: 'wal_checkpoint',
    intervalMs: 60 * 60 * 1000,
    staggerMs: liveWarmup ? 29 * 60 * 1000 : 0,
    handler: () => ({
      app: runSafeWalCheckpoint(appDb, 'app.db'),
      intel: runSafeWalCheckpoint(intelDb, 'intel.db'),
    }),
  });

  // 4. 30s Milestone Alarm Catch-up Tick
  scheduler.register({
    name: 'milestone_alarm_tick',
    intervalMs: 30_000,
    handler: () => tickMilestoneAlarms(appDb, intelDb, { nowMs: nowFn(), recordTeaserMilestones: earlyTeaserEnabled }),
  });

  // 4b. 30s V3 6-Scenario Alert Engine Tick (`pending_confirm` + due tracked alerts)
  scheduler.register({
    name: 'v3_alert_engine_tick',
    intervalMs: 30_000,
    handler: () => runV3AlertEngineTickOnce(appDb, intelDb, nowFn()),
  });

  // 4c. 5m Opt-in Featured Project Pick Alerts (newly featured S/A projects; default OFF per user, <=3/day)
  scheduler.register({
    name: 'featured_project_pick_alerts',
    intervalMs: 5 * 60 * 1000,
    enabled: env.FEATURED_PICK_ALERTS_ENABLED !== '0',
    initialDelayMs: liveWarmup ? 55_000 : 0,
    handler: () => runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: nowFn() }),
  });

  // 5. Dynamic Chain Patrol Scheduler
  scheduler.register({
    name: 'dynamic_chain_patrol',
    intervalMs: 60 * 60 * 1000,
    enabled: String(env.NODE_ENV || '').trim().toLowerCase() === 'test' || env.AI_CHAIN_PATROL_ENABLED === '1',
    handler: async () => {
      const repo = new ChainRosterRepository(intelDb);
      const nowMs = nowFn();
      const isLive = String(env.NODE_ENV || '').trim().toLowerCase() !== 'test';
      const due = repo.listDueForPatrol(nowMs).filter((r) => {
        if (!isLive) return true;
        if (!CORE_PATROL_SLUGS.has(r.slug.toLowerCase())) return false;
        const lastMs = r.lastPatrolledAt ? Date.parse(r.lastPatrolledAt) : 0;
        return !Number.isFinite(lastMs) || nowMs - lastMs >= 24 * 3_600_000;
      });
      const patrolled: string[] = [];
      let patrolTasksDrained = 0;
      for (const roster of due) {
        const beforeRow = intelDb.prepare(`SELECT MAX(id) AS max_id FROM warroom_sitreps WHERE chain_slug = ?`).get(roster.slug) as { max_id?: number } | undefined;
        const beforeMaxId = Number(beforeRow?.max_id ?? 0);
        const out = await brain.runPatrolCycle(roster.slug, {
          officialAnchors: roster.officialAnchors as unknown as Record<string, unknown>,
          nowIso: new Date(nowFn()).toISOString(),
        });
        const nowIso = new Date(nowFn()).toISOString();
        const afterRow = intelDb.prepare(`SELECT MAX(id) AS max_id FROM warroom_sitreps WHERE chain_slug = ?`).get(roster.slug) as { max_id?: number } | undefined;
        if (Number(afterRow?.max_id ?? 0) <= beforeMaxId) {
          intelDb.prepare(`
            INSERT INTO warroom_sitreps (
              chain_slug, summary_zh, summary_en, rankings_json, anomalies_json,
              blindspots_json, evidence_refs_json, generated_by_agent, generated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, 'patrol', ?)
          `).run(
            roster.slug, out.sitrep.zh, out.sitrep.en, JSON.stringify(out.rankings),
            JSON.stringify(out.shillClusterAlerts), JSON.stringify(out.blindspotTasks), JSON.stringify(out.evidenceRefs), nowIso,
          );
        }
        repo.markPatrolled(roster.slug, nowIso);
        patrolTasksDrained += drainQueuedPatrolTasksForChain(intelDb, roster.slug, out.sitrep.zh, nowIso);
        patrolled.push(roster.slug);
      }
      return { due_chains: due.length, patrolled, patrol_tasks_drained: patrolTasksDrained };
    },
  });

  // 6. 3-Tier Pool Polling Heartbeat (exempts active user-tracked projects from 21d retirement; staggered to avoid LCM thundering herd)
  scheduler.register({
    name: 'pool_3tier_poll',
    intervalMs: 10 * 60 * 1000,
    initialDelayMs: liveWarmup ? 50_000 : 0,
    staggerMs: liveWarmup ? 47_000 : 0,
    handler: () => runPool3TierPollOnceAsync(intelDb, nowFn(), appDb),
  });

  // 7. Offline 4-Table Compounding Moat Computation (silent background scoring; staggered off heavy peers)
  scheduler.register({
    name: 'compounding_moat',
    intervalMs: 60 * 60 * 1000,
    initialDelayMs: liveWarmup ? 145_000 : 0,
    staggerMs: liveWarmup ? 17 * 60 * 1000 : 0,
    handler: () => runCompoundingJobsOnceAsync(intelDb, appDb, nowFn()),
  });

  // 8. Day-27 Monthly Avoidance Receipt Dispatch
  scheduler.register({
    name: 'day27_monthly_receipt',
    intervalMs: 6 * 60 * 60 * 1000,
    handler: () => dispatchDueDay27Receipts(appDb, intelDb, { nowMs: nowFn() }),
  });

  // 9. SOUL.md Read-Only Integrity Watchdog
  scheduler.register({
    name: 'soul_integrity_check',
    intervalMs: 30 * 60 * 1000,
    handler: async () => {
      const res = verifySoulIntegrity(governanceDir);
      if (!res.ok) {
        await bossNotifier.notifyAgentIssue({
          issueId: `soul_tamper_${Date.now()}`,
          agentRole: 'chief',
          severity: 'critical',
          summary: 'SOUL.md 完整性校验失败！检测到只读核心红线文件异常',
          detail: JSON.stringify(res.mismatches),
          nowMs: nowFn(),
        });
      }
      return res;
    },
  });

  // 10. Chief Agent Governance Review
  scheduler.register({
    name: 'chief_review',
    intervalMs: 2 * 60 * 60 * 1000,
    enabled: env.AI_CHIEF_AUTO_ENABLED === '1',
    handler: () => runChiefReviewJobOnce({ intelDb, brain, bossNotifier, nowFn }),
  });

  // 11. Analyst Task Queue Worker
  scheduler.register({
    name: 'analyst_task_worker',
    intervalMs: ANALYST_WORKER_POLL_INTERVAL_MS,
    handler: () => runAnalystTaskWorkerOnce({ intelDb, brain, bossNotifier, nowFn }),
  });

  // 12A & 12B. Live Sensor Ingestion
  const sensorsEnabled = isLiveSensorsEnabled(env, resolvedIntelPathForSensors);
  scheduler.register({
    name: 'tracked_x_fast_poll',
    intervalMs: 45_000,
    enabled: sensorsEnabled,
    initialDelayMs: sensorsEnabled && liveWarmup ? 15_000 : 0,
    handler: () => runLiveSensorIngestOnce({ intelDb, appDb, fastLane, env, fetchFn, nowFn, trackedOnly: true, maxTgChannels: 0, maxXProjects: 16, xConcurrency: 3, minGapMs: 180 }),
  });

  scheduler.register({
    name: 'live_sensor_ingest',
    intervalMs: 3 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: sensorsEnabled && liveWarmup ? 38_000 : 0,
    staggerMs: sensorsEnabled && liveWarmup ? 19_000 : 0,
    handler: () => runLiveSensorIngestOnce({ intelDb, appDb, fastLane, env, fetchFn, nowFn, maxXProjects: 20, xConcurrency: 2, minGapMs: 220 }),
  });

  // 13. Founder & Core Team Enrichment
  scheduler.register({
    name: 'founder_team_enrich',
    intervalMs: 15 * 60 * 1000,
    enabled: sensorsEnabled,
    handler: () => runFounderTeamEnrichOnce({ intelDb, env, fetchFn, nowFn, maxLiveProjects: 3, enableLiveX: sensorsEnabled }),
  });

  // 13B. V2.3 AI Profile Template Self-Healing Pipeline (async chunked + staggered off :00 pileup)
  scheduler.register({
    name: 'profile_template_self_heal',
    intervalMs: 30 * 60 * 1000,
    enabled: String(env.PROFILE_SELF_HEAL_ENABLED ?? '').trim() !== '0',
    initialDelayMs: liveWarmup ? 125_000 : 0,
    staggerMs: liveWarmup ? 18 * 60 * 1000 : 0,
    handler: () => runProfileTemplateSelfHealOnceAsync(intelDb, { nowIso: new Date(nowFn()).toISOString() }),
  });

  // 13C. V3 Wave P1 Low-Frequency Deleted-Artifact Risk Audit (2h, small batch, staggered & event-loop friendly)
  scheduler.register({
    name: 'deleted_artifacts_check',
    intervalMs: 2 * 60 * 60 * 1000,
    enabled: sensorsEnabled && String(env.DELETED_ARTIFACTS_CHECK_ENABLED ?? '').trim() !== '0',
    initialDelayMs: liveWarmup ? 220_000 : 0,
    staggerMs: liveWarmup ? 23 * 60 * 1000 : 0,
    handler: () => runDeletedArtifactsCheckJobOnce({ intelDb, env, fetchFn, nowFn, limit: 10 }),
  });

  // 14-17. Autonomous Agent Loop Jobs
  registerAutonomousAgentJobs(scheduler, { appDb, intelDb, brain, fastLane, env, fetchFn, nowFn, sensorsEnabled });
}
