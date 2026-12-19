/**
 * Brain Engine Factory (`BRAIN_ENGINE=stub | mastra`).
 * - Defaults strictly to `StubBrainAdapter` when `BRAIN_ENGINE` is unset or `'stub'`
 *   so Wave 1-4 offline security/billing/resilience test suites stay 100% deterministic.
 * - Switches seamlessly to live `MastraBrainAdapter` (`@reson/brain-runtime`)
 *   when `BRAIN_ENGINE=mastra`, wiring `intelDb`, `governanceDir`, `env` (defaulting
 *   to free local Magpie `http://127.0.0.1:3425/v1` / `group/group` and 1-line switchable
 *   via `.env`), and Private Feishu Boss Diff notifications.
 */

import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { StubBrainAdapter, type BrainAdapter } from '@reson/brain-contract';
import {
  createMastraBrainAdapter,
  type MastraBrainAdapterOptions,
  type SkillPatchGovernanceArtifact,
} from '@reson/brain-runtime';
import { redactSecrets } from '@reson/core';
import type { BossFeishuNotifier } from './delivery/boss-feishu-notifier.js';
import type { EnvMap } from './middleware/client-ip.js';

export type ServerBrainEngine = 'stub' | 'mastra';

export interface CreateBrainAdapterFromEnvOptions {
  env?: EnvMap;
  intelDb?: DatabaseSync | null;
  governanceDir?: string;
  bossNotifier?: BossFeishuNotifier;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  engineOverride?: ServerBrainEngine;
  autoApplySkillPatches?: boolean;
  mastraOptions?: Partial<MastraBrainAdapterOptions>;
}

export function resolveBrainEngineFromEnv(env: EnvMap = process.env): ServerBrainEngine {
  const raw = String(env.BRAIN_ENGINE || 'stub').trim().toLowerCase();
  if (raw === 'mastra') return 'mastra';
  return 'stub';
}

export function createBrainAdapterFromEnv(
  options: CreateBrainAdapterFromEnvOptions = {},
): BrainAdapter {
  const env: EnvMap = options.env ?? process.env;
  const engine = options.engineOverride ?? resolveBrainEngineFromEnv(env);

  if (engine !== 'mastra') {
    return new StubBrainAdapter();
  }

  const governanceDir = path.resolve(options.governanceDir || env.GOVERNANCE_DIR || './governance');
  const nowFn = options.nowFn ?? (() => Date.now());
  const bossNotifier = options.bossNotifier;

  const onBossSkillPatchDiff = bossNotifier
    ? async (artifact: SkillPatchGovernanceArtifact) => {
        await bossNotifier.notifySkillPatchDiff({
          skillName: artifact.targetSkillPath,
          versionId: artifact.versionId || `proposed_${Date.now().toString(36)}`,
          previousVersionId: artifact.previousVersionId || undefined,
          rationale: redactSecrets(
            artifact.feishuBossDiff.rationaleZh ||
              artifact.feishuBossDiff.rationaleEn ||
              'Chief Agent skill evolution update',
          ),
          beforeContent: artifact.beforeContent,
          afterContent: artifact.afterContent,
          actor: 'chief_agent',
          nowMs: nowFn(),
        });
      }
    : undefined;

  return createMastraBrainAdapter({
    intelDb: options.intelDb ?? null,
    governanceDir,
    env,
    publicAppUrl: env.PUBLIC_APP_URL,
    autoApplySkillPatches:
      options.autoApplySkillPatches ?? String(env.AUTO_APPLY_SKILL_PATCHES || '').trim() === '1',
    fetchFn: options.fetchFn,
    nowFn,
    ...(onBossSkillPatchDiff ? { onBossSkillPatchDiff } : {}),
    ...(options.mastraOptions || {}),
  });
}
