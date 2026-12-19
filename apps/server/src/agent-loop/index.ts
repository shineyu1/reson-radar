/**
 * Wave 8 Autonomous Agent Loop Barrel & HTTP-Free Scheduler Registration.
 * Re-exports Phase A/B/C modules + all 5 Zero-Key Discovery Routes and registers autonomous jobs.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { runCampaignStateSyncBatch, runDeepDetectiveBatch, runLivingDossierRefreshBatch } from '@reson/brain-runtime';
import { AgentGoalRepository } from '@reson/db';
import type { BuiltinScheduler } from '../scheduler/index.js';
import { runProfileAvatarHydratorOnce } from '../scheduler/profile-hydrator-job.js';
import { listMissingDeepResearchCuratedHandles } from '../scheduler/analyst-post-hook.js';
import { runObservationFreshnessPatrolOnce } from '../scheduler/observation-freshness-job.js';
import { syncProjectCampaignsFromMilestonesAsync } from '../domain/campaign-auto-sync.js';
import { dispatchDueUserDailyDigests } from '../delivery/user-daily-digest.js';
import { dispatchTrackedTransitionAlerts } from '../delivery/tracked-change-notifier.js';
import { runSignalRetranslateWorkerOnce } from '../signal-pipeline/retranslate-worker.js';
import { isEarlyTeaserPipelineEnabled } from '../signal-pipeline/index.js';
import { runFarcasterRadarOnce } from './dev-ecosystem-radar.js';
import { registerWave2FreeLaunchpadRadars } from './wave2-free-radars.js';
import { runOldProjectRewakeScannerOnce } from './old-project-rewake.js';
import {
  runDefiLlamaNewProtocolsOnce,
  runFounderBioWatchOnce,
  runScoutAndLaunchpadTweetScanOnce,
  type FounderBioBrainLike,
} from './discovery-faucets.js';
import { runSmartFollowDeltaSyncOnce } from './follow-delta-sync.js';
import { runGoalWakeupWorkerOnce, type GoalWorkerFastLane } from './goal-worker.js';
import { dispatchOwnerDailyBriefIfDue } from './owner-daily-brief.js';
import { hydrateNewSmartAccountsOnce } from './pod1-scout-profile-sync.js';
import { runProactiveHunterOnce } from './proactive-hunter-job.js';
import { runRlApprovalProposerOnce } from './rl-approval-dispatcher.js';
import { runRewardBacktestOnce } from './rl-reward-backtester.js';
import { syncFocusChainDeepRadarOnce } from './chain-deep-radar.js';
import { runBtcBuilderSpinoffRadarOnce } from './btc-builder-spinoff-radar.js';
import { recoverMisdroppedDomainProjects } from '../scheduler/pod3-maturity-hygiene.js';
import { runOfficialIcmInboundRadarOnce } from './icm-inbound-radar.js';
import { broadcastDelayedPublicTeaserIfConfigured } from '../domain/oracle-auto-archiver.js';
import { enqueueAutoSGradeMilestoneReminders } from '../routes/projects-wave21.js';
import { dispatchLevel3And4MilestoneAlerts } from '../domain/milestone-sync.js';
import { RadarService } from '../radar/index.js';
import { WalletRadarService } from '../wallet-radar/index.js';
import { syncMainnetReadinessOnce } from '../domain/mainnet-readiness-service.js';
import { runZeroChainDeployWatchOnce } from '../radar/zero-chain-deploy-monitor.js';
import {
  LAUNCHPAD_KEYWORD_SCOUT_INTERVAL_MS,
  isLaunchpadKeywordScoutEnabled,
  runLaunchpadKeywordScoutOnce,
} from './launchpad-keyword-scout.js';
import { registerLaunchpadRadarJobs } from '../launchpad-radar/index.js';

export * from './catcher-noise-gate.js';
export * from './chain-deep-radar.js';
export * from './curated-smart-accounts-sync.js';
export * from './icm-inbound-radar.js';
export * from './insider-pinning-sync.js';
export * from './pod1-scout-profile-sync.js';
export * from './radar-tier-allocator.js';
export * from './follow-delta-resonance.js';
export * from './feedback-engine.js';
export * from './goal-worker.js';
export * from './proactive-hunter-job.js';
export * from './owner-daily-brief.js';
export * from './discovery-faucets.js';
export * from './follow-delta-sync.js';
export * from './dev-ecosystem-radar.js';
export * from './rl-reward-backtester.js';
export * from './rl-approval-dispatcher.js';
export * from './old-project-rewake.js';
export * from './smart-money-lifecycle.js';
export * from './pod2-qa.js';
export * from './launchpad-keyword-scout.js';
export * from './wave2-free-radars.js';

export interface AutonomousAgentJobsDeps {
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  brain?: FounderBioBrainLike & Partial<Pick<BrainAdapter, 'triageFastEvent'>>;
  fastLane: GoalWorkerFastLane;
  env: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn: () => number;
  sensorsEnabled: boolean;
}

export function registerAutonomousAgentJobs(
  scheduler: BuiltinScheduler,
  deps: AutonomousAgentJobsDeps,
): void {
  const { appDb, intelDb, brain, fastLane, env, fetchFn, nowFn, sensorsEnabled } = deps;
  const earlyTeaserEnabled = isEarlyTeaserPipelineEnabled(env);
  const allowWarmup = sensorsEnabled && String(env.NODE_ENV || '').trim().toLowerCase() !== 'test';

  scheduler.register({
    name: 'goal_wakeup_worker',
    intervalMs: 2 * 60 * 1000,
    handler: () =>
      runGoalWakeupWorkerOnce({
        appDb, intelDb, fastLane, env, fetchFn, nowFn, enableLiveX: sensorsEnabled, earlyTeaserEnabled,
      }),
  });

  scheduler.register({
    name: 'proactive_hunter',
    intervalMs: 120 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 21 * 60 * 1000 : 0,
    handler: () => runProactiveHunterOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Route 1: Smart Account Follow-Delta Sync (2m, 25 accounts/tick, 350ms gap; staggered off 0s mark)
  scheduler.register({
    name: 'smart_follow_delta_sync',
    intervalMs: 2 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 65_000 : 0,
    staggerMs: allowWarmup ? 11_000 : 0,
    handler: () => runSmartFollowDeltaSyncOnce({ intelDb, appDb, env, fetchFn, nowFn, maxAccounts: 25, minGapMs: 350 }),
  });

  // Route 2: Scout & Launchpad Tweet Scan + Shill Burst Radar (3m, 15 accounts/tick, 280ms gap; staggered)
  scheduler.register({
    name: 'scout_launchpad_scan',
    intervalMs: 3 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 80_000 : 0,
    staggerMs: allowWarmup ? 29_000 : 0,
    handler: () => runScoutAndLaunchpadTweetScanOnce({ intelDb, env, fetchFn, nowFn, maxAccounts: 15, minGapMs: 280 }),
  });

  // Route 3: 0-Token Founder Bio-Diff Watch (5m, 25 accounts/tick, strictly 0-LLM deterministic diff; staggered)
  scheduler.register({
    name: 'founder_bio_watch',
    intervalMs: 5 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 95_000 : 0,
    staggerMs: allowWarmup ? 37_000 : 0,
    handler: () => runFounderBioWatchOnce({ intelDb, brain: undefined, env, fetchFn, nowFn, maxAccounts: 25, minGapMs: 280, earlyTeaserEnabled }),
  });

  // Route 4: RootData Raises + Dynamic Chain Auto-Seeding (DeFiLlama new-protocol discovery off by default; 3h, staggered)
  scheduler.register({
    name: 'defillama_new_protocols',
    intervalMs: 3 * 60 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 24 * 60 * 1000 : 0,
    handler: () => runDefiLlamaNewProtocolsOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Route 5A: Farcaster Dev & Builder Channel Radar (2h; disabled by default for token conservation)
  scheduler.register({
    name: 'farcaster_dev_radar',
    intervalMs: 2 * 60 * 60 * 1000,
    enabled: env.AI_DEV_RADAR_ENABLED === '1' && sensorsEnabled,
    handler: () => runFarcasterRadarOnce({ intelDb, fetchFn, nowFn }),
  });

  // Wave 2: Three $0 Free Non-X Launchpad Radars (CT Log 30m, GitHub 90m, Official Chain Portals 60m)
  registerWave2FreeLaunchpadRadars(scheduler, { intelDb, env, fetchFn, nowFn, sensorsEnabled, allowWarmup });

  scheduler.register({
    name: 'owner_daily_brief',
    intervalMs: 15 * 60 * 1000,
    enabled: env.OWNER_DAILY_BRIEF_ENABLED !== '0' && sensorsEnabled,
    handler: () => dispatchOwnerDailyBriefIfDue(appDb, intelDb, { nowMs: nowFn(), fetchFn, env }),
  });

  scheduler.register({
    name: 'active_memory_outcome_review',
    intervalMs: 6 * 60 * 60 * 1000,
    enabled: sensorsEnabled,
    handler: () => {
      const nowMs = nowFn();
      const nowIso = new Date(nowMs).toISOString();
      const bjDate = new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
      const goalRepo = new AgentGoalRepository(intelDb);
      const res = goalRepo.scheduleGoal({
        dedupKey: `outcome_review:${bjDate}`,
        goalType: 'outcome_review',
        priority: 40,
        maxAttempts: 2,
        scheduledFor: nowIso,
        payload: { beijing_date: bjDate },
        createdBy: 'scheduler',
        nowIso,
      });
      return { dedup_key: `outcome_review:${bjDate}`, created: res.created, goal_id: res.goal.id };
    },
  });

  // Wave 9 RL Feedback Loop: 4h objective reward backtest & 6h Owner approval proposer (staggered)
  scheduler.register({
    name: 'rl_reward_backtest',
    intervalMs: 4 * 60 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 26 * 60 * 1000 : 0,
    handler: () => runRewardBacktestOnce({ appDb, intelDb, nowFn }),
  });

  scheduler.register({
    name: 'rl_approval_proposer',
    intervalMs: 6 * 60 * 60 * 1000,
    enabled: env.AI_RL_AUTO_ENABLED === '1' && sensorsEnabled,
    handler: () => runRlApprovalProposerOnce({ appDb, intelDb, fetchFn, env, nowFn }),
  });

  // Wave 12 Maintenance: 30m free keyless profile/avatar hydration & new smart-account auto-profiling (staggered)
  scheduler.register({
    name: 'profile_avatar_hydrator',
    intervalMs: 30 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 7 * 60 * 1000 : 0,
    handler: async () => {
      const projects = await runProfileAvatarHydratorOnce(intelDb, { limit: 25, concurrency: 4 });
      const smartAccounts = await hydrateNewSmartAccountsOnce(intelDb, { env, fetchFn, nowFn, limit: 25 });
      return { projects, smartAccounts };
    },
  });

  // V2.1: Permanently disabled — replaced by wild-ocean cooldown recapture loop
  scheduler.register({ name: 'old_project_rewake_scanner', intervalMs: 45 * 60 * 1000, enabled: false, handler: () => runOldProjectRewakeScannerOnce({ intelDb, env, fetchFn, nowFn }) });

  // V2: Daily 09:00 AM Curated S/A & Urgent Window Morning Brief (silent when nothing new)
  scheduler.register({ name: 'user_daily_digest', intervalMs: 15 * 60 * 1000, enabled: env.USER_DAILY_DIGEST_ENABLED !== '0', handler: () => dispatchDueUserDailyDigests(appDb, intelDb, { nowMs: nowFn() }) });

  const listActiveTrackedHandles = (): string[] => {
    try {
      return (appDb.prepare(
        `SELECT DISTINCT LOWER(project_handle) AS h FROM user_project_states WHERE work_state IN ('tracking','participated','claimable') LIMIT 30`
      ).all() as Array<{ h?: string }>).map((r) => String(r.h || '')).filter(Boolean);
    } catch { return []; }
  };

  // V3 Wave P1: Deterministic 0-LLM `project_campaigns` sync + periodic expiry (keeps reson-web 100% pure-read)
  scheduler.register({
    name: 'campaign_state_sync',
    intervalMs: 15 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 65_000 : 0,
    handler: () => syncProjectCampaignsFromMilestonesAsync(intelDb, { nowMs: nowFn() }),
  });

  // Wave 15+20+V3 P1: 30m Living Dossier Refresh Batch (8/tick = 16/hr, reserves quota for untracked featured)
  scheduler.register({
    name: 'living_dossier_refresh',
    intervalMs: 30 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 165_000 : 0,
    staggerMs: allowWarmup ? 5 * 60 * 1000 : 0,
    handler: async () => {
      const sinceIso = new Date(nowFn() - 1000).toISOString();
      const res = await runLivingDossierRefreshBatch({ intelDb, env, fetchFn, nowFn }, { limit: 8, priorityHandles: listActiveTrackedHandles() });
      const tracked_alerts = res.handles.length > 0 && res.transitions_logged > 0
        ? dispatchTrackedTransitionAlerts(appDb, intelDb, { handles: res.handles, sinceIso, nowMs: nowFn() })
        : { transitions_scanned: 0, transitions_notified: 0, total_enqueued: 0 };
      return { ...res, tracked_alerts };
    },
  });

  // Wave 20 + Pod 2: 60m Autonomous Deep Detective Batch (disabled for V1 token conservation)
  scheduler.register({
    name: 'deep_detective_batch',
    intervalMs: 60 * 60 * 1000,
    enabled: false,
    handler: () =>
      runDeepDetectiveBatch(
        { intelDb, env, fetchFn, nowFn },
        {
          limit: 2,
          priorityHandles: [
            ...listMissingDeepResearchCuratedHandles(intelDb, 20),
            ...listActiveTrackedHandles(),
          ],
        },
      ),
  });

  // V2 Pure-Chinese: Signal Retranslate Worker disabled by default (set AI_RETRANSLATE_ENABLED=1 to opt in)
  scheduler.register({
    name: 'signal_retranslate_worker',
    intervalMs: 15 * 60 * 1000,
    enabled: env.AI_RETRANSLATE_ENABLED === '1' && sensorsEnabled,
    handler: () =>
      runSignalRetranslateWorkerOnce({
        intelDb,
        brain: brain && typeof brain.triageFastEvent === 'function' ? { triageFastEvent: brain.triageFastEvent.bind(brain) } : null,
        env,
        nowFn,
        limit: 6,
      }),
  });

  // Observation Freshness & Anti-Zombie Patrol (Job #33, 60m, 15 Grade-B observation projects/tick)
  scheduler.register({
    name: 'observation_freshness_patrol',
    intervalMs: 60 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 8 * 60 * 1000 : 0,
    handler: () => runObservationFreshnessPatrolOnce({ intelDb, env, fetchFn, nowFn, limit: 15 }),
  });

  // Wave 2 Focus Chain 3-Layer Deep Penetration Radar (Job #34, 60m: zero / giwa / elysium; initialDelay fixes runs=0)
  scheduler.register({
    name: 'chain_deep_pulse_sync',
    intervalMs: 60 * 60 * 1000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 110_000 : 0,
    staggerMs: allowWarmup ? 11 * 60 * 1000 : 0,
    handler: () => syncFocusChainDeepRadarOnce({ intelDb, fetchFn, nowFn }),
  });

  // V2.1: Permanently disabled — archive is terminal, no automatic spinoff task spawning
  scheduler.register({
    name: 'btc_builder_spinoff_radar',
    intervalMs: 60 * 60 * 1000,
    enabled: false,
    handler: async () => {
      const recovered = recoverMisdroppedDomainProjects(intelDb, nowFn());
      const spinoff = await runBtcBuilderSpinoffRadarOnce({ intelDb, env, fetchFn, nowFn });
      return { recovered, spinoff };
    },
  });

  // Wave 19: Official-X ICM Inbound Radar paused (ICM subtab removed; avoids unnecessary X API usage).
  scheduler.register({
    name: 'icm_inbound_elite_radar',
    intervalMs: 20 * 60 * 1000,
    enabled: false,
    handler: () => runOfficialIcmInboundRadarOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Wave 21 + V2.1: S-Grade Auto Milestone Reminders + Layer 5 Level 3/4 Countdown Alerts (5m)
  scheduler.register({
    name: 's_grade_auto_milestone_remind',
    intervalMs: 5 * 60 * 1000,
    handler: () => {
      const nowMs = nowFn();
      const sGrade = enqueueAutoSGradeMilestoneReminders(appDb, intelDb, nowMs);
      const l5Alerts = dispatchLevel3And4MilestoneAlerts(appDb, intelDb, nowMs);
      return { s_grade: sGrade, layer5_alerts: l5Alerts };
    },
  });

  // Wave 21: Optional Delayed (>48h) Public Telegram Teaser Broadcast (60m, no-op unless channel configured)
  scheduler.register({
    name: 'delayed_public_teaser_broadcast',
    intervalMs: 60 * 60 * 1000,
    enabled: sensorsEnabled,
    staggerMs: allowWarmup ? 14 * 60 * 1000 : 0,
    handler: () => broadcastDelayedPublicTeaserIfConfigured(appDb, intelDb, env, nowFn(), fetchFn),
  });

  // Track A & B paused per product slim-down
  const radarService = new RadarService({ intelDb, fetchFn, nowFn });
  scheduler.register({ name: 'launchpad_radar_sync', intervalMs: 5 * 60 * 1000, enabled: false, handler: () => radarService.syncSources() });
  const walletRadarService = new WalletRadarService({ intelDb, fetchFn, nowFn, env });
  scheduler.register({ name: 'wallet_radar_profile_discover', intervalMs: 6 * 60 * 60 * 1000, enabled: false, handler: () => walletRadarService.discoverPublicWalletsFromProfiles() });
  scheduler.register({ name: 'wallet_radar_onchain_sync', intervalMs: 10 * 60 * 1000, enabled: false, handler: () => walletRadarService.syncOnchainTrades({ limitWallets: 25, lookbackHours: 48 }) });

  // V2.1 L1: Controlled Low-Cost X Launchpad Keyword Scout (15m, pure API-key, 0 login, <=3/tick)
  scheduler.register({
    name: 'launchpad_keyword_scout',
    intervalMs: LAUNCHPAD_KEYWORD_SCOUT_INTERVAL_MS,
    enabled: isLaunchpadKeywordScoutEnabled(env, sensorsEnabled),
    staggerMs: allowWarmup ? 4 * 60 * 1000 : 0,
    handler: () => runLaunchpadKeywordScoutOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // 0-Token Pre-Mainnet Chain Readiness Monitor (10m RPC check; short tx + event-loop yield)
  scheduler.register({
    name: 'mainnet_readiness_sync',
    intervalMs: 600_000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 18_000 : 0,
    handler: () => syncMainnetReadinessOnce({ intelDb, appDb, fetchFn, nowFn }),
  });

  // Zero Chain (33002) Whitelisted Contract Deployment Monitor (10s batch scan; pruned-node safe)
  scheduler.register({
    name: 'zero_chain_contract_deploy_watch',
    intervalMs: 10_000,
    enabled: sensorsEnabled,
    initialDelayMs: allowWarmup ? 12_000 : 0,
    handler: () => runZeroChainDeployWatchOnce({ appDb, env, fetchFn, nowFn }),
  });

  registerLaunchpadRadarJobs(scheduler, { appDb, intelDb, env, fetchFn, nowFn, sensorsEnabled, allowWarmup });
}
