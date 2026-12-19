/** HTTP-Free Standalone Autonomous Agent Worker Entrypoint (no HTTP server bound). */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertSoulIntegrity, parseEnv } from '@reson/core';
import { openDualDatabases } from '@reson/db';
import { registerAutonomousAgentJobs } from './agent-loop/index.js';
import { createBrainAdapterFromEnv } from './brain-factory.js';
import { createFastLaneEngine, isEarlyTeaserPipelineEnabled } from './domain/fast-lane.js';
import { bootstrapServerEnv } from './env-loader.js';
import { createBuiltinScheduler } from './scheduler/index.js';
import { isLiveSensorsEnabled } from './scheduler/live-runtime-jobs.js';

export function createStandaloneAgentWorker(env: Record<string, string | undefined> = process.env) {
  bootstrapServerEnv(env);
  const parsed = parseEnv(env);
  if (parsed.NODE_ENV === 'production') assertSoulIntegrity(parsed.GOVERNANCE_DIR);
  const dbHandle = openDualDatabases({ appDbPath: parsed.resolvedAppDbPath, intelDbPath: parsed.resolvedIntelDbPath });
  const nowFn = () => Date.now();
  const governanceDir = path.resolve(parsed.GOVERNANCE_DIR);
  const brain = createBrainAdapterFromEnv({ env, intelDb: dbHandle.intelDb, governanceDir, nowFn });
  const fastLane = createFastLaneEngine({
    brain,
    intelDb: dbHandle.intelDb,
    earlyTeaserEnabled: isEarlyTeaserPipelineEnabled(env),
  });
  const scheduler = createBuiltinScheduler();
  const sensorsEnabled = isLiveSensorsEnabled(env, parsed.resolvedIntelDbPath);
  registerAutonomousAgentJobs(scheduler, {
    appDb: dbHandle.appDb,
    intelDb: dbHandle.intelDb,
    fastLane,
    env,
    nowFn,
    sensorsEnabled,
  });
  return {
    scheduler,
    start: () => scheduler.start(),
    close: () => { scheduler.stop(); dbHandle.close(); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const worker = createStandaloneAgentWorker(process.env);
  worker.start();
  console.log('[alpharadar-agent-worker] standalone autonomous scheduler started (HTTP-free)');
  const stop = () => { worker.close(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}
