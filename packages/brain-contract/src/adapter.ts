/**
 * Brain-Agnostic Pluggable Slot Interface.
 * Wave 1-4 builds strictly against this contract; Wave 5 drops in the winning engine
 * (Mastra or Hermes) into `packages/brain-runtime` without touching business modules.
 */

import type { ZodType, ZodTypeDef } from 'zod';
import type {
  AgentTaskRecord,
  AnalystDecisionOutput,
  ChiefReviewOutput,
  ChiefTrigger,
  EvolutionFeedback,
  FastEventInput,
  FastTriageOutput,
  PatrolCycleOutput,
  SkillPatchProposal,
} from './schemas.js';

export type BrainEngineName = 'stub' | 'mastra' | 'hermes';

export interface PatrolCycleContext {
  knownProjectHandles?: string[];
  officialAnchors?: Record<string, unknown>;
  nowIso?: string;
}

export interface BrainAdapter {
  readonly engineName: BrainEngineName;
  healthCheck(): Promise<{ ok: boolean; detail?: string }>;
  triageFastEvent(input: FastEventInput): Promise<FastTriageOutput>;
  runAnalystTask(task: AgentTaskRecord): Promise<AnalystDecisionOutput>;
  runPatrolCycle(chainSlug: string, context?: PatrolCycleContext): Promise<PatrolCycleOutput>;
  runChiefReview(trigger: ChiefTrigger): Promise<ChiefReviewOutput>;
  proposeSkillPatch(feedback: EvolutionFeedback): Promise<SkillPatchProposal>;
}

export function validateBrainOutput<T>(schema: ZodType<T, ZodTypeDef, unknown>, raw: unknown, label: string): T {
  const result = schema.safeParse(raw);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.') || 'root'}: ${i.message}`);
    const err = new Error(`BrainContract validation failed (${label}): ${issues.join('; ')}`);
    (err as Error & { code: string; issues: string[] }).code = 'BRAIN_CONTRACT_VIOLATION';
    (err as Error & { issues: string[] }).issues = issues;
    throw err;
  }
  return result.data;
}
