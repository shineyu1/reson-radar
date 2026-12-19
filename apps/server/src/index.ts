/**
 * `@reson/server` Public Exports & Standalone Production Entrypoint.
 * Performs Fail-Fast environment validation (`parseEnv`) & read-only `SOUL.md` integrity verification
 * before binding HTTP port.
 */

import { pathToFileURL } from 'node:url';
import { assertSoulIntegrity, parseEnv } from '@reson/core';
import { createServerApp } from './app.js';
import { getSpotlightEcosystemDetail, listSpotlightEcosystems } from './domain/ecosystem-hub-service.js';
import { listHeavyweightProjects } from './domain/heavyweights-presenter.js';
import { listOfficialIcmProjects } from './domain/icm-presenter.js';
import { getOracleSummary } from './domain/oracle-service.js';
import { listProjectsWithFilters } from './domain/project-presenter.js';
import { warmDiscoverBaseUniverseAsync } from './domain/discover-universe-cache.js';
import { syncWave21ProjectTelemetry } from './domain/wave21-discover-extras.js';
import { withDbReadCache } from './domain/read-cache.js';
import { buildLiveResonanceFeed } from './domain/live-resonance-service.js';
import { listChainOpportunities } from './agent-loop/chain-opportunity-scoring.js';
import { buildChainBoard } from './domain/chain-board.js';
import { warmWarroomRouteCaches } from './routes/warrooms.js';
import { resolveResonRole, isWebBackgroundWarmupEnabled } from './role-config.js';
import { runDailyRetentionCheck } from './auth/campaign-access-service.js';
import { isLaunchpadLabPollingEnabled, runLaunchpadIntelAgentTick } from './delivery/launchpad-agent.js';
import { isTgGroupBroadcastEnabled, runTgGroupBroadcastTick } from './delivery/tg-group-broadcaster.js';
import { bootstrapServerEnv } from './env-loader.js';
import { createStaticWebHandler } from './static-web.js';

export * from './app.js';
export * from './role-config.js';
export * from './worker-internal-server.js';
export * from './worker-internal-client.js';
export * from './brain-factory.js';
export * from './env-loader.js';
export * from './static-web.js';
export * from './router.js';
export * from './types.js';
export * from './middleware/client-ip.js';
export * from './middleware/security-guards.js';
export * from './middleware/rate-limit.js';
export * from './middleware/envelope.js';
export * from './middleware/auth-context.js';
export * from './auth/smtp-mailer.js';
export * from './auth/auth-service.js';
export * from './billing/bepusdt-client.js';
export * from './billing/orders-service.js';
export * from './domain/calendar-utils.js';
export * from './domain/paywall.js';
export * from './domain/fast-lane.js';
export * from './domain/project-presenter.js';
export * from './domain/heavyweights-presenter.js';
export * from './domain/founder-entity-binding.js';
export * from './domain/launchpad-board.js';
export * from './domain/chain-board.js';
export * from './domain/project-vitality.js';
export * from './domain/project-monitoring-state.js';
export * from './domain/pool-level-resolver.js';
export * from './domain/milestone-sync.js';
export * from './domain/rejection-classifier.js';
export * from './domain/icm-presenter.js';
export * from './domain/wave21-discover-extras.js';
export * from './domain/oracle-service.js';
export * from './domain/oracle-auto-archiver.js';
export { enqueueAutoSGradeMilestoneReminders } from './routes/projects-wave21.js';
export * from './agent-loop/index.js';
export * from './signal-pipeline/index.js';
export * from './delivery/feishu-webhook.js';
export * from './delivery/telegram-transport.js';
export * from './delivery/telegram-bot.js';
export * from './delivery/official-tg-bot.js';
export * from './delivery/official-tg-poller.js';
export * from './delivery/push-cooldown.js';
export * from './delivery/outbox.js';
export * from './delivery/featured-project-alerts.js';
export * from './delivery/milestone-alarm.js';
export * from './delivery/monthly-receipt.js';
export * from './delivery/boss-feishu-notifier.js';
export { isLaunchpadLabPollingEnabled } from './delivery/launchpad-agent.js';
export * from './scheduler/index.js';
export * from './scheduler/compounding-jobs.js';
export * from './scheduler/live-runtime-jobs.js';
export * from './scheduler/live-sensor-ingest.js';
export * from './scheduler/team-enrichment-job.js';
export * from './scheduler/lifecycle-revive.js';
export * from './scheduler/v21-queue-purge.js';
export * from './scheduler/v21-ngo-dirty-cleanup.js';
export * from './scheduler/v21-launchpad-wave1-bootstrap.js';
export * from './scheduler/v21-launchpad-rescue-r2.js';
export * from './scheduler/v21-launchpad-rescue-r3.js';
export * from './scheduler/v21-launchpad-placeholder-backfill.js';
export * from './scheduler/v22-launchpad-purity-cleanup.js';
export * from './scheduler/v23-entity-ssot-cleanup.js';
export * from './scheduler/v3-launchpad-purity-cleanup.js';
export * from './scheduler/profile-template-self-heal.js';

import { backfillAllCuratedMilestonesOnce } from './domain/milestone-sync.js';
import { recomputeAllSmartAccountProfilesAndScoresAsync } from './agent-loop/pod1-scout-profile-sync.js';
import { assignActiveRadarTiersAsync, enforceDisabledSmartAccountsOnce } from './agent-loop/radar-tier-allocator.js';
import { purgeDirtyQueuedTasksOnce } from './scheduler/v21-queue-purge.js';
import { cleanupDirtyNonCryptoNgoOnce } from './scheduler/v21-ngo-dirty-cleanup.js';
import { seedLaunchpadWave1ScoutsOnce } from './scheduler/v21-launchpad-wave1-bootstrap.js';
import { backfillPlaceholderLaunchpadsOnce } from './scheduler/v21-launchpad-placeholder-backfill.js';
import { runV22LaunchpadPurityCleanupOnce } from './scheduler/v22-launchpad-purity-cleanup.js';
import { runV23EntitySsotCleanupOnce } from './scheduler/v23-entity-ssot-cleanup.js';
import { runV3LaunchpadPurityCleanupOnce } from './scheduler/v3-launchpad-purity-cleanup.js';
import { runProfileTemplateSelfHealOnce } from './scheduler/profile-template-self-heal.js';

async function main(): Promise<void> {
  const boot = bootstrapServerEnv(process.env);
  const parsed = parseEnv(process.env);
  if (parsed.NODE_ENV === 'production') {
    assertSoulIntegrity(parsed.GOVERNANCE_DIR);
  }

  const role = resolveResonRole(process.env);
  const app = createServerApp({
    appDbPath: parsed.resolvedAppDbPath,
    intelDbPath: parsed.resolvedIntelDbPath,
    governanceDir: parsed.GOVERNANCE_DIR,
    webDistDir: boot.webDistDir,
    env: process.env,
    role,
    autoStartBackground: true,
  });

  const yieldTick = () => new Promise<void>((r) => { const t = setTimeout(r, 25); t.unref?.(); });

  const runWorkerBootCleanups = async () => {
    const nowMs = Date.now();
    const bootIso = new Date(nowMs).toISOString();
    try { enforceDisabledSmartAccountsOnce(app.deps.intelDb, bootIso); } catch { /* isolated */ }
    try { seedLaunchpadWave1ScoutsOnce(app.deps.intelDb, bootIso); } catch { /* isolated */ }
    try { runV3LaunchpadPurityCleanupOnce(app.deps.intelDb, { nowIso: bootIso }); } catch { /* isolated */ }
    try { backfillPlaceholderLaunchpadsOnce(app.deps.intelDb, { nowIso: bootIso }); } catch { /* isolated */ }
    try { runV22LaunchpadPurityCleanupOnce(app.deps.intelDb, { nowIso: bootIso }); } catch { /* isolated */ }
    try { runV23EntitySsotCleanupOnce(app.deps.intelDb, { nowIso: bootIso }); } catch { /* isolated */ }
    if (String(process.env.PROFILE_SELF_HEAL_ENABLED || '').trim() !== '0') {
      try { runProfileTemplateSelfHealOnce(app.deps.intelDb, { nowIso: bootIso }); } catch { /* isolated */ }
    }
    try { await recomputeAllSmartAccountProfilesAndScoresAsync(app.deps.intelDb, bootIso); } catch { /* isolated */ }
    await yieldTick();
    try { await assignActiveRadarTiersAsync(app.deps.intelDb, nowMs); } catch { /* isolated */ }
    await yieldTick();
    try { purgeDirtyQueuedTasksOnce(app.deps.intelDb, bootIso); } catch { /* isolated */ }
    try { cleanupDirtyNonCryptoNgoOnce(app.deps.intelDb, bootIso); } catch { /* isolated */ }
    try { backfillAllCuratedMilestonesOnce(app.deps.intelDb, nowMs); } catch { /* isolated */ }
  };

  const startWorkerAuxiliaryTimers = () => {
    const runRetention = () => {
      void runDailyRetentionCheck(app.deps.appDb).then((r) => {
        if (r.checked > 0) {
          console.log(`[reson-campaign] retention check: checked=${r.checked} graduated=${r.graduated} revoked=${r.revoked}`);
        }
      }).catch(() => {});
    };
    setTimeout(runRetention, 120_000).unref();
    setInterval(runRetention, 24 * 60 * 60 * 1000).unref();

    if (isTgGroupBroadcastEnabled(app.deps.env)) {
      const runTgBroadcast = () => {
        void runTgGroupBroadcastTick(app.deps.appDb, app.deps.intelDb, app.deps.env).then((r) => {
          if (r.flap + r.newchain + r.signals > 0) {
            console.log(`[reson-tg-broadcast] sent flap=${r.flap} newchain=${r.newchain} signals=${r.signals}`);
          }
        }).catch(() => {});
      };
      setTimeout(runTgBroadcast, 8_000).unref();
      setInterval(runTgBroadcast, 2 * 60 * 1000).unref();
    }

    const runLaunchpadAgent = () => {
      if (!isLaunchpadLabPollingEnabled(app.deps.appDb, app.deps.env)) return;
      void runLaunchpadIntelAgentTick(app.deps.appDb, app.deps.intelDb, app.deps.env).then((r) => {
        if (r.new_reports > 0) {
          console.log(`[reson-launchpad-agent] checked=${r.checked} new_reports=${r.new_reports}`);
        }
      }).catch(() => {});
    };
    setTimeout(runLaunchpadAgent, 15_000).unref();
    setInterval(runLaunchpadAgent, 5 * 60 * 1000).unref();
  };

  let warming = false;
  const warmWebReadSnapshots = async (includeTelemetryWrite: boolean) => {
    if (warming) return;
    warming = true;
    try {
      const nowMs = Date.now();
      try { await warmDiscoverBaseUniverseAsync(app.deps.intelDb, nowMs); } catch { /* isolated */ }
      await yieldTick();
      const tasks: Array<() => void> = [
        ...(includeTelemetryWrite ? [() => syncWave21ProjectTelemetry(app.deps.intelDb, nowMs)] : []),
        () => listChainOpportunities(app.deps.intelDb, { nowMs, tier: 'all', limit: 30 }),
        () => buildChainBoard(app.deps.intelDb, { limitPerCol: 40, nowMs }),
        () => buildLiveResonanceFeed(app.deps.intelDb, { window: '3d', isPro: true, nowMs }),
        () => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', lang: 'zh', isPro: true, isOwner: true, userId: null, limit: 40, offset: 0, nowMs }),
        () => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', lang: 'zh', isPro: true, isOwner: true, userId: null, limit: 100, offset: 0, nowMs }),
        () => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', sort: 'score', lang: 'zh', isPro: true, isOwner: true, userId: null, limit: 40, offset: 0, nowMs }),
      ];
      for (const isPro of [true, false]) {
        for (const sort of [undefined, 'score']) {
          tasks.push(() => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', sort, lang: 'zh', isPro, userId: null, limit: 40, offset: 0, nowMs }));
          tasks.push(() => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', sort, lang: 'zh', isPro, userId: null, limit: 100, offset: 0, nowMs }));
        }
        tasks.push(() => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'selected', pool: 'selected', lang: 'zh', isPro, userId: null, limit: 40, offset: 0, nowMs }));
      }
      tasks.push(
        () => listProjectsWithFilters(app.deps.appDb, app.deps.intelDb, { tab: 'observation', pool: 'observation', lang: 'zh', isPro: true, userId: null, limit: 40, offset: 0, nowMs }),
        () => listSpotlightEcosystems(app.deps.intelDb, { isPro: true, lang: 'zh', nowMs }),
        () => getSpotlightEcosystemDetail(app.deps.intelDb, 'bitcoin', { isPro: true, isOwner: true, lang: 'zh', nowMs }),
        () => getSpotlightEcosystemDetail(app.deps.intelDb, 'bitcoin', { isPro: true, isOwner: false, lang: 'zh', nowMs }),
      );
      for (const isPro of [true, false]) {
        tasks.push(
          () => withDbReadCache(app.deps.intelDb, `icm::::0:0:40:zh:${isPro ? 1 : 0}:`, 300_000, nowMs, () =>
            listOfficialIcmProjects(app.deps.appDb, app.deps.intelDb, { lang: 'zh', isPro, userId: null, limit: 40, offset: 0, nowMs })),
          () => withDbReadCache(app.deps.intelDb, `icm_route:all:icm_score::0:0:60:zh:${isPro ? 1 : 0}:`, 300_000, nowMs, () =>
            listOfficialIcmProjects(app.deps.appDb, app.deps.intelDb, { chain: 'all', sort: 'icm_score', lang: 'zh', isPro, userId: null, limit: 60, offset: 0, nowMs })),
          () => listHeavyweightProjects(app.deps.appDb, app.deps.intelDb, { play_category: 'all', funding_tier: 'all', chain: 'all', sort: 'evergreen', limit: 100, offset: 0, lang: 'zh', isPro, userId: null, nowMs }),
        );
      }
      tasks.push(
        () => getOracleSummary(app.deps.appDb, app.deps.intelDb, { lang: 'zh' }),
      );
      for (const runTask of tasks) {
        try { runTask(); } catch { /* isolated */ }
        await yieldTick();
      }
      await warmWarroomRouteCaches(app.deps.intelDb, nowMs, yieldTick);
    } finally {
      warming = false;
    }
  };

  if (role === 'worker') {
    app.workerInternalServer!.listen(app.workerConfig.port, '127.0.0.1', () => {
      console.log(
        `[alpharadar-worker] listening on http://127.0.0.1:${app.workerConfig.port} ` +
          `(role=worker, env=${parsed.NODE_ENV}, brain=${app.deps.brain.engineName}, ` +
          `jobs=${app.scheduler.getHealth().total_jobs}, intelDb=${parsed.resolvedIntelDbPath})`,
      );
      setTimeout(() => { void runWorkerBootCleanups(); }, 500).unref();
      startWorkerAuxiliaryTimers();
    });
  } else {
    const spaReady = createStaticWebHandler({ webDistDir: boot.webDistDir, env: process.env }).isAvailable();
    app.server.listen(parsed.PORT, parsed.HOST, () => {
      console.log(
        `[alpharadar-server] listening on http://${parsed.HOST}:${parsed.PORT} ` +
          `(role=${role}, env=${parsed.NODE_ENV}, brain=${app.deps.brain.engineName}, spa=${spaReady ? 'ready' : 'missing'}, ` +
          `dotenv=${boot.dotEnvLoaded ? boot.keysLoaded : 0}, intelDb=${parsed.resolvedIntelDbPath})`,
      );
      if (role === 'all') {
        let v21BootCleaned = false;
        const warmAll = async () => {
          if (!v21BootCleaned) {
            v21BootCleaned = true;
            await runWorkerBootCleanups();
          }
          await warmWebReadSnapshots(true);
        };
        setTimeout(() => { void warmAll(); }, 200).unref();
        setInterval(() => { void warmAll(); }, 4 * 60 * 1000).unref();
        startWorkerAuxiliaryTimers();
      } else if (isWebBackgroundWarmupEnabled(process.env)) {
        // Explicit opt-in heavy warm loop (default OFF on RESON_ROLE=web to protect limited RAM/event loop).
        setTimeout(() => { void warmWebReadSnapshots(false); }, 3_000).unref();
        setInterval(() => { void warmWebReadSnapshots(false); }, 4 * 60 * 1000).unref();
      } else {
        // RESON_ROLE=web default: lightweight HTTP tier. Only warm the chunked/yielding Discover
        // universe once so first `/api/v1/projects` request does not sync-build it on the event loop.
        // No periodic multi-endpoint warm loop and no heavy warroom precomputation in the web process.
        setTimeout(() => {
          void warmDiscoverBaseUniverseAsync(app.deps.intelDb, Date.now()).catch(() => {});
        }, 3_000).unref();
      }
    });
  }

  const shutdown = async () => {
    await app.close();
    process.exit(0);
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
