/**
 * AlphaRadar Server Application Factory (`createServerApp`).
 * Supports physical Web/Worker role isolation via `RESON_ROLE=web | worker | all` (default `all`).
 */

import http from 'node:http';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { openDualDatabases, type DualDbHandle } from '@reson/db';
import { createBrainAdapterFromEnv, type ServerBrainEngine } from './brain-factory.js';
import { type BepusdtClient } from './billing/bepusdt-client.js';
import { createPaymentGatewayFromEnv } from './billing/payment-factory.js';
import { createBossFeishuNotifier, type BossFeishuNotifier } from './delivery/boss-feishu-notifier.js';
import { enqueueDeliveryEvent } from './delivery/outbox.js';
import { migrateUserDeliveryChannelSecrets } from './delivery/channel-secrets.js';
import { createMilestonePrecisionAlarmEngine } from './delivery/milestone-alarm.js';
import {
  createOfficialTelegramPoller,
  shouldAutoStartOfficialTgPoller,
} from './delivery/official-tg-poller.js';
import {
  createOwnerFeedbackEngine,
  repairInboundEliteFalsePositives,
  syncCuratedEarlyBirdHunters,
} from './agent-loop/index.js';
import { createFastLaneEngine, isEarlyTeaserPipelineEnabled } from './domain/fast-lane.js';
import { createBuiltinScheduler } from './scheduler/index.js';
import { runV21LifecycleReviveBootOnce } from './scheduler/lifecycle-revive.js';
import { cleanupDirtyNonCryptoNgoOnce } from './scheduler/v21-ngo-dirty-cleanup.js';
import { createV1Router } from './router.js';
import { createEventLoopLagMonitor } from './middleware/runtime-perf-monitor.js';
import type { EnvMap } from './middleware/client-ip.js';
import {
  resolveResonRole,
  resolveWorkerInternalConfig,
  type ResonRole,
} from './role-config.js';
import { registerAllServerJobs } from './scheduler-jobs-bootstrap.js';
import { createWorkerInternalServer } from './worker-internal-server.js';
import type { ServerAppDeps } from './types.js';

export interface CreateServerAppOptions {
  appDb?: DatabaseSync;
  intelDb?: DatabaseSync;
  appDbPath?: string;
  intelDbPath?: string;
  brain?: BrainAdapter;
  brainEngine?: ServerBrainEngine;
  env?: EnvMap;
  role?: ResonRole;
  governanceDir?: string;
  webDistDir?: string;
  bepusdtClient?: BepusdtClient;
  bossNotifier?: BossFeishuNotifier;
  nowFn?: () => number;
  fetchFn?: typeof globalThis.fetch;
  autoStartBackground?: boolean;
}

export function createServerApp(options: CreateServerAppOptions = {}) {
  const env: EnvMap = options.env ?? process.env;
  const role: ResonRole = options.role ?? resolveResonRole(env);
  const nowFn = options.nowFn ?? (() => Date.now());
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const governanceDir = path.resolve(options.governanceDir || env.GOVERNANCE_DIR || './governance');

  let ownedDbHandle: DualDbHandle | null = null;
  let appDb: DatabaseSync;
  let intelDb: DatabaseSync;

  if (options.appDb && options.intelDb) {
    appDb = options.appDb;
    intelDb = options.intelDb;
  } else {
    ownedDbHandle = openDualDatabases({
      appDbPath: options.appDbPath || env.APP_DB_PATH || ':memory:',
      intelDbPath: options.intelDbPath || env.INTEL_DB_PATH || ':memory:',
    });
    appDb = ownedDbHandle.appDb;
    intelDb = ownedDbHandle.intelDb;
  }

  // Boot DB repairs & syncs run ONLY in `all` or `worker` mode — never in read-first `web` process
  if (role !== 'web') {
    try { repairInboundEliteFalsePositives(intelDb, new Date(nowFn()).toISOString()); } catch { /* non-fatal boot repair */ }
    try { runV21LifecycleReviveBootOnce(intelDb, nowFn()); } catch { /* non-fatal boot repair */ }
    try { cleanupDirtyNonCryptoNgoOnce(intelDb, new Date(nowFn()).toISOString()); } catch { /* non-fatal boot repair */ }
    try { migrateUserDeliveryChannelSecrets(appDb, env); } catch { /* non-fatal credential encryption migration */ }
    const resolvedBootIntelPath = options.intelDbPath || env.INTEL_DB_PATH || ':memory:';
    if (ownedDbHandle && resolvedBootIntelPath !== ':memory:' && String(env.NODE_ENV || '').trim().toLowerCase() !== 'test') {
      try { syncCuratedEarlyBirdHunters(intelDb, new Date(nowFn()).toISOString()); } catch { /* non-fatal boot sync */ }
    }
  }

  const bepusdtClient: BepusdtClient = options.bepusdtClient ?? createPaymentGatewayFromEnv({ env, fetchFn });

  const bossNotifier: BossFeishuNotifier = options.bossNotifier ?? createBossFeishuNotifier({
    appDb,
    webhookUrl: env.FEISHU_BOSS_WEBHOOK_URL,
    secret: env.FEISHU_BOSS_SIGNING_SECRET,
    publicAppUrl: env.PUBLIC_APP_URL,
    dryRun: env.FEISHU_BOSS_DRY_RUN !== '0',
    fetchFn,
    env,
  });

  const brain: BrainAdapter = options.brain ?? createBrainAdapterFromEnv({
    env,
    intelDb,
    governanceDir,
    bossNotifier,
    fetchFn,
    nowFn,
    engineOverride: options.brainEngine,
  });

  const earlyTeaserEnabled = isEarlyTeaserPipelineEnabled(env);
  const fastLane = createFastLaneEngine({
    brain,
    intelDb,
    earlyTeaserEnabled,
    onDispatchAlert: (decision) => {
      if (decision.security_breaker) return;
      enqueueDeliveryEvent(appDb, {
        dedupKey: `fastlane:${decision.project_handle}:${decision.event_id}`,
        eventType: 'fast_alert',
        projectHandle: decision.project_handle,
        signalPoolId: decision.signal_pool_id || undefined,
        titleZh: decision.title_zh,
        titleEn: decision.title_en,
        summaryZh: decision.summary_zh,
        summaryEn: decision.summary_en,
        actionUrl: decision.clickable_action_url,
        securityBreaker: false,
        showClaimButton: decision.button_mode === 'claim',
        intelDb,
        nowMs: nowFn(),
      });
    },
  });

  const scheduler = createBuiltinScheduler();
  const resolvedIntelPathForSensors = options.intelDbPath ?? (options.intelDb ? ':memory:' : env.INTEL_DB_PATH);

  if (role !== 'web') {
    registerAllServerJobs({
      scheduler,
      appDb,
      intelDb,
      brain,
      env,
      governanceDir,
      bepusdtClient,
      bossNotifier,
      fastLane,
      earlyTeaserEnabled,
      resolvedIntelPathForSensors,
      nowFn,
      fetchFn,
    });
  }

  const alarmEngine = createMilestonePrecisionAlarmEngine(appDb, intelDb, { nowFn, recordTeaserMilestones: earlyTeaserEnabled });
  const feedbackEngine = createOwnerFeedbackEngine({ appDb, intelDb, brain, nowFn, earlyTeaserEnabled });
  const tgPoller = createOfficialTelegramPoller(appDb, {
    botToken: env.OFFICIAL_TG_BOT_TOKEN,
    fetchFn,
    env,
    onOwnerFeedbackCallback: (inp) => feedbackEngine.handleFeedbackCallback(inp),
    onOwnerPrivateMessage: (inp) => feedbackEngine.handleOwnerChatMessage(inp),
  });

  const bellHeartbeats = new Map<string, Record<string, unknown>>();
  const deps: ServerAppDeps = {
    role,
    appDb,
    intelDb,
    brain,
    env,
    governanceDir,
    bepusdtClient,
    bossNotifier,
    scheduler,
    fastLane,
    nowFn,
    fetchFn,
    bellHeartbeats,
  };

  const router = createV1Router(deps, { webDistDir: options.webDistDir });
  const httpServer = http.createServer((req, res) => {
    void router.handle(req, res);
  });

  const workerConfig = resolveWorkerInternalConfig(env);
  const workerInternalServer = role === 'worker'
    ? createWorkerInternalServer({ scheduler, brain, governanceDir, bellHeartbeats, config: workerConfig })
    : null;

  const lagMonitor = createEventLoopLagMonitor();
  if (options.autoStartBackground) {
    lagMonitor.start();
    if (role !== 'web') {
      scheduler.start();
      alarmEngine.start();
      if (shouldAutoStartOfficialTgPoller(env)) { tgPoller.start(); }
    }
  }

  function closeServer(srv: http.Server | null): Promise<void> {
    if (!srv || !srv.listening) return Promise.resolve();
    return new Promise((resolve) => srv.close(() => resolve()));
  }

  async function close(): Promise<void> {
    scheduler.stop();
    alarmEngine.stop();
    tgPoller.stop();
    lagMonitor.stop();
    router.rateLimiter.stop();
    await Promise.all([closeServer(httpServer), closeServer(workerInternalServer)]);
    ownedDbHandle?.close();
  }

  return {
    role,
    deps,
    router,
    handler: router.handle,
    server: httpServer,
    workerInternalServer,
    workerConfig,
    scheduler,
    alarmEngine,
    feedbackEngine,
    tgPoller,
    fastLane,
    bossNotifier,
    bepusdtClient,
    close,
  };
}
