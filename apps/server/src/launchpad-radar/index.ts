/**
 * Launchpad Radar Module Barrel & Scheduler Job Registration.
 * Registers staggered $0 X official patrol (1m) and head-launchpad probe patrol (8m).
 */

import type { DatabaseSync } from 'node:sqlite';
import { loadActiveTrackedLaunchpadCanonicalIds } from '../domain/launchpad-candidates.js';
import type { BuiltinScheduler } from '../scheduler/index.js';
import { createLaunchpadModeLlmJudge } from './mode-llm-judge.js';
import {
  runLaunchpadHeadProbePatrolOnce,
  runLaunchpadOfficialXPatrolOnce,
} from './patrol-engine.js';

export * from './launchpad-db.js';
export * from './evidence-ledger.js';
export * from './noise-funnel.js';
export * from './mode-llm-judge.js';
export * from './head-probes.js';
export * from './patrol-engine.js';
export * from './emerging-launchpads.js';

export interface RegisterLaunchpadRadarJobsDeps {
  appDb?: DatabaseSync | null;
  intelDb: DatabaseSync;
  env: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn: () => number;
  sensorsEnabled: boolean;
  allowWarmup: boolean;
}

export function registerLaunchpadRadarJobs(
  scheduler: BuiltinScheduler,
  deps: RegisterLaunchpadRadarJobsDeps,
): void {
  const { appDb, intelDb, env, fetchFn, nowFn, sensorsEnabled, allowWarmup } = deps;
  // Standalone launchpad workbench patrol paused by default (2026-12-16);
  // new launchpad discovery continues in the main Discover pipeline.
  // Set LAUNCHPAD_WORKBENCH_PATROL_ENABLED=1 to re-enable legacy 69-venue patrol.
  const patrolEnabled = sensorsEnabled && env.LAUNCHPAD_WORKBENCH_PATROL_ENABLED === '1';
  const confirmFn = createLaunchpadModeLlmJudge({ env, fetchFn });

  // Layer A: $0 Official + Founder X smooth serial patrol (2m tick, 6 accounts/tick, 400ms gap, staggered 25s)
  scheduler.register({
    name: 'launchpad_official_x_patrol',
    intervalMs: 120 * 1000,
    enabled: patrolEnabled,
    staggerMs: allowWarmup ? 25_000 : 0,
    handler: () =>
      runLaunchpadOfficialXPatrolOnce({
        intelDb,
        env,
        fetchFn,
        nowFn,
        batchSize: 6,
        minGapMs: 400,
        boostedIds: loadActiveTrackedLaunchpadCanonicalIds(appDb),
        confirmFn,
      }),
  });

  // Layer B: Head-launchpad structural probe patrol (8m tick, staggered 55s)
  scheduler.register({
    name: 'launchpad_head_probe_patrol',
    intervalMs: 8 * 60 * 1000,
    enabled: patrolEnabled,
    staggerMs: allowWarmup ? 55_000 : 0,
    handler: () =>
      runLaunchpadHeadProbePatrolOnce({
        intelDb,
        fetchFn,
        nowFn,
        confirmFn,
      }),
  });
}
