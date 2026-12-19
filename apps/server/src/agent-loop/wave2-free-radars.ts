/**
 * Reson V2.1 Wave 2 — Unified Scheduler Registration & Barrel for $0 Free Non-X Launchpad Radars:
 *  1. `ct_log_launchpad_radar` (30m, default enabled, env `CT_LOG_LAUNCHPAD_RADAR_ENABLED=0` to disable)
 *  2. `github_web3_radar` (90m, default enabled, env `GITHUB_WEB3_RADAR_ENABLED=0` to disable)
 *  3. `chain_portal_launchpad_radar` (60m, default enabled, env `CHAIN_PORTAL_RADAR_ENABLED=0` to disable)
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BuiltinScheduler } from '../scheduler/index.js';
import {
  CT_LOG_LAUNCHPAD_RADAR_INTERVAL_MS,
  isCtLogLaunchpadRadarEnabled,
  runCtLogLaunchpadRadarOnce,
} from './ct-log-launchpad-radar.js';
import { runGitHubWeb3RadarOnce } from './dev-ecosystem-radar.js';
import {
  GITHUB_WEB3_RADAR_INTERVAL_MS,
  isGitHubWeb3RadarEnabled,
} from './github-launchpad-radar.js';
import {
  CHAIN_PORTAL_RADAR_INTERVAL_MS,
  isChainPortalLaunchpadRadarEnabled,
  runChainPortalLaunchpadRadarOnce,
} from './chain-portal-launchpad-radar.js';
import {
  CHAIN_OPPORTUNITY_RADAR_INTERVAL_MS,
  isChainOpportunityRadarEnabled,
  runChainOpportunityRadarOnce,
} from './chain-opportunity-radar.js';

export * from './free-launchpad-discovery-shared.js';
export * from './ct-log-launchpad-radar.js';
export * from './github-launchpad-radar.js';
export * from './chain-portal-launchpad-radar.js';
export * from './chain-opportunity-radar.js';

export interface Wave2FreeRadarsDeps {
  intelDb: DatabaseSync;
  env: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn: () => number;
  sensorsEnabled: boolean;
  allowWarmup: boolean;
}

export function registerWave2FreeLaunchpadRadars(
  scheduler: BuiltinScheduler,
  deps: Wave2FreeRadarsDeps,
): void {
  const { intelDb, env, fetchFn, nowFn, sensorsEnabled, allowWarmup } = deps;

  // Wave 2 Source 1: $0 Free SSL Certificate Transparency (crt.sh) Launchpad Radar (30m)
  scheduler.register({
    name: 'ct_log_launchpad_radar',
    intervalMs: CT_LOG_LAUNCHPAD_RADAR_INTERVAL_MS,
    enabled: isCtLogLaunchpadRadarEnabled(env, sensorsEnabled),
    staggerMs: allowWarmup ? 6 * 60 * 1000 : 0,
    handler: () => runCtLogLaunchpadRadarOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Wave 2 Source 2: $0 Free GitHub Launchpad + Web3 Repo & Watchlist Org Radar (90m; enabled by default)
  scheduler.register({
    name: 'github_web3_radar',
    intervalMs: GITHUB_WEB3_RADAR_INTERVAL_MS,
    enabled: isGitHubWeb3RadarEnabled(env, sensorsEnabled),
    staggerMs: allowWarmup ? 9 * 60 * 1000 : 0,
    handler: () => runGitHubWeb3RadarOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Wave 2 Source 3: $0 Free Official Chain Ecosystem Portal Diff Radar (60m)
  scheduler.register({
    name: 'chain_portal_launchpad_radar',
    intervalMs: CHAIN_PORTAL_RADAR_INTERVAL_MS,
    enabled: isChainPortalLaunchpadRadarEnabled(env, sensorsEnabled),
    staggerMs: allowWarmup ? 12 * 60 * 1000 : 0,
    handler: () => runChainPortalLaunchpadRadarOnce({ intelDb, env, fetchFn, nowFn }),
  });

  // Wave 3: $0 Free Emerging-Chain Signal Lamp & Opportunity Radar (60m; staggered initialDelay avoids boot spike)
  scheduler.register({
    name: 'chain_opportunity_radar',
    intervalMs: CHAIN_OPPORTUNITY_RADAR_INTERVAL_MS,
    enabled: isChainOpportunityRadarEnabled(env, sensorsEnabled),
    initialDelayMs: allowWarmup ? 185_000 : 0,
    staggerMs: allowWarmup ? 13 * 60 * 1000 : 0,
    handler: () => runChainOpportunityRadarOnce({ intelDb, env, fetchFn, nowFn, triggerPortalScan: true }),
  });
}
