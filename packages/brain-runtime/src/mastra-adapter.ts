/**
 * Production `MastraBrainAdapter` conforming 100% to `BrainAdapter` (`@reson/brain-contract`).
 * Orchestrates 4 specialized Mastra agents (`fast-lane`, `analyst`, `patrol`, `chief`)
 * bound directly to `@reson/tools`, `@reson/db` (`IntelWriteGate`), and `@reson/core`.
 */

import type { DatabaseSync } from 'node:sqlite';
import type {
  AgentTaskRecord,
  AnalystDecisionOutput,
  BrainAdapter,
  ChiefReviewOutput,
  ChiefTrigger,
  EvolutionFeedback,
  FastEventInput,
  FastTriageOutput,
  PatrolCycleContext,
  PatrolCycleOutput,
  SkillPatchProposal,
} from '@reson/brain-contract';
import { IntelWriteGate, XFetcher } from '@reson/tools';
import { executeAnalystTask } from './agents/analyst.js';
import {
  classifyFounderBioChange,
  type BioDiffInput,
  type BioDiffOutput,
} from './agents/bio-diff-classifier.js';
import {
  applyProposedSkillPatchToDisk,
  executeChiefReview,
  executeProposeSkillPatch,
  rollbackAppliedSkillPatch,
  type MastraSkillPatchProposal,
  type RollbackSkillPatchResult,
} from './agents/chief.js';
import { executeFastTriage } from './agents/fast-lane.js';
import {
  runOwnerChiefChat,
  type OwnerChiefChatInput,
  type OwnerChiefChatOutput,
} from './agents/owner-chief-chat.js';
import { executePatrolCycle } from './agents/patrol.js';
import {
  resolveBrainRuntimeConfig,
  type MastraBrainAdapterOptions,
  type ResolvedBrainRuntimeConfig,
  type SkillPatchGovernanceArtifact,
} from './config.js';
import { MastraGatewayClient } from './gateway.js';
import { checkSoulIntegrity } from './governance-loader.js';
import { redactSecrets } from './redaction.js';
import { runPosterVisionOcr, type VisionOcrInput, type VisionOcrResult } from './vision.js';

export class MastraBrainAdapter implements BrainAdapter {
  readonly engineName = 'mastra' as const;
  readonly config: ResolvedBrainRuntimeConfig;
  readonly gateway: MastraGatewayClient;
  readonly intelDb: DatabaseSync | null;
  readonly writeGate: IntelWriteGate | null;
  readonly xFetcher: XFetcher;
  private readonly onBossSkillPatchDiff?: MastraBrainAdapterOptions['onBossSkillPatchDiff'];
  private lastSkillPatchArtifact: SkillPatchGovernanceArtifact | null = null;

  constructor(options: MastraBrainAdapterOptions = {}) {
    this.config = resolveBrainRuntimeConfig(options);
    this.gateway = new MastraGatewayClient(this.config);
    this.intelDb = options.intelDb ?? null;
    this.writeGate = this.intelDb ? new IntelWriteGate(this.intelDb) : null;
    this.onBossSkillPatchDiff = options.onBossSkillPatchDiff;
    this.xFetcher = new XFetcher({
      fxBase: this.config.fxBase,
      proxyPoolUrls: this.config.proxyPoolUrls,
      twitterApiIoKey: this.config.twitterApiIoKey,
      fetchFn: this.config.fetchFn,
      nowFn: this.config.nowFn,
    });
  }

  async healthCheck(): Promise<{ ok: boolean; detail?: string }> {
    const soul = checkSoulIntegrity(this.config.governanceDir);
    if (!soul.ok) {
      const detail = soul.mismatches.map((m) => `${m.file}(expected=${m.expected},actual=${m.actual})`).join('; ');
      return { ok: false, detail: redactSecrets(`SOUL integrity failed: ${detail}`) };
    }

    const modelRes = await this.gateway.resolveModel({
      forceRefresh: true,
      preferredModel: this.config.primaryModel,
    });

    if (!modelRes.gatewayHealthy) {
      return {
        ok: false,
        detail: redactSecrets(`Gateway unreachable at ${modelRes.baseUrl}: ${modelRes.error || 'unknown error'}`),
      };
    }

    return {
      ok: true,
      detail: redactSecrets(
        `MastraBrainAdapter healthy (model=${modelRes.modelId}, candidates=${modelRes.candidateModels.length}, baseUrl=${modelRes.baseUrl}, latency=${modelRes.latencyMs}ms, soul=verified)`,
      ),
    };
  }

  async triageFastEvent(input: FastEventInput): Promise<FastTriageOutput> {
    return executeFastTriage({ config: this.config, gateway: this.gateway }, input);
  }

  async runAnalystTask(task: AgentTaskRecord): Promise<AnalystDecisionOutput> {
    return executeAnalystTask(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
        xFetcher: this.xFetcher,
      },
      task,
    );
  }

  async runPatrolCycle(chainSlug: string, context?: PatrolCycleContext): Promise<PatrolCycleOutput> {
    return executePatrolCycle(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
      },
      chainSlug,
      context,
    );
  }

  async runChiefReview(trigger: ChiefTrigger): Promise<ChiefReviewOutput> {
    return executeChiefReview(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
        onBossSkillPatchDiff: this.onBossSkillPatchDiff,
      },
      trigger,
    );
  }

  async proposeSkillPatch(feedback: EvolutionFeedback): Promise<MastraSkillPatchProposal> {
    const result = await executeProposeSkillPatch(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
        onBossSkillPatchDiff: this.onBossSkillPatchDiff,
      },
      feedback,
    );
    this.lastSkillPatchArtifact = result.governance;
    return result;
  }

  /**
   * Applies a validated SkillPatchProposal with snapshot, skills_lint check, SOUL verification,
   * intel.db skill_versions record, and Feishu Boss Diff & 1-click rollback metadata.
   */
  async applySkillPatchProposal(
    proposal: SkillPatchProposal,
    opts?: { author?: string; nowIso?: string },
  ): Promise<SkillPatchGovernanceArtifact> {
    const artifact = await applyProposedSkillPatchToDisk(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
        onBossSkillPatchDiff: this.onBossSkillPatchDiff,
      },
      proposal,
      opts,
    );
    this.lastSkillPatchArtifact = artifact;
    return artifact;
  }

  async rollbackSkillPatch(
    skillPath: string,
    targetVersionId: string,
    opts?: { actor?: string; reason?: string; nowIso?: string },
  ): Promise<RollbackSkillPatchResult> {
    return rollbackAppliedSkillPatch(
      {
        config: this.config,
        gateway: this.gateway,
        intelDb: this.intelDb,
        writeGate: this.writeGate,
        onBossSkillPatchDiff: this.onBossSkillPatchDiff,
      },
      skillPath,
      targetVersionId,
      opts,
    );
  }

  async runPosterVisionOcr(input: VisionOcrInput): Promise<VisionOcrResult> {
    return runPosterVisionOcr(this.config, this.gateway, input);
  }

  async chatWithOwnerChief(input: OwnerChiefChatInput): Promise<OwnerChiefChatOutput> {
    return runOwnerChiefChat({ config: this.config, gateway: this.gateway }, input);
  }

  async classifyFounderBioChange(input: BioDiffInput): Promise<BioDiffOutput> {
    return classifyFounderBioChange({ config: this.config, gateway: this.gateway }, input);
  }

  getLastSkillPatchArtifact(): SkillPatchGovernanceArtifact | null {
    return this.lastSkillPatchArtifact;
  }
}

export function createMastraBrainAdapter(options?: MastraBrainAdapterOptions): MastraBrainAdapter {
  return new MastraBrainAdapter(options);
}
