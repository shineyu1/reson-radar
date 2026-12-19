/**
 * Strict Brain-Agnostic Zod Output & Input Contracts.
 * Enforces Day-1 CN+EN bilingual fields, mandatory tool-verified evidence_ref,
 * zero relative time words (今日/明天/today/tomorrow), zero internal jargon,
 * and `starts_at` without `ends_at` => `ongoing` (never `ended`).
 */

import { z } from 'zod';
import {
  AGENT_ROLES,
  CAMPAIGN_GENS,
  MILESTONE_STATUSES,
  OPPORTUNITY_KINDS,
  POOL_TIERS,
  PROJECT_GRADES,
  TOKEN_STATUSES,
  containsInternalJargon,
  containsRelativeTimeWords,
} from '@reson/core';

export const CleanUserTextSchema = z
  .string()
  .trim()
  .min(1)
  .superRefine((val, ctx) => {
    const jargon = containsInternalJargon(val);
    if (jargon.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Forbidden internal jargon detected: ${jargon.join(', ')}`,
      });
    }
    const relTime = containsRelativeTimeWords(val);
    if (relTime.length > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: `Relative time word forbidden (use concrete date/ISO): ${relTime.join(', ')}`,
      });
    }
  });

export const BilingualTextSchema = z.object({
  zh: CleanUserTextSchema,
  en: CleanUserTextSchema,
});

export const EvidenceRefSchema = z.object({
  sourceType: z.enum([
    'tweet',
    'website',
    'github',
    'contract',
    'tg_channel',
    'docs',
    'funding',
    'profile',
    'endorsement',
    'tool_result',
  ]),
  url: z.string().url().optional(),
  refId: z.string().trim().min(1),
  capturedAt: z.string().datetime({ offset: true }),
  excerpt: z.string().max(400).optional(),
  toolOk: z.literal(true),
});

export const MilestoneProposalSchema = z
  .object({
    stageKey: z.string().trim().min(1).max(64),
    stageName: BilingualTextSchema,
    startsAt: z.string().datetime({ offset: true }).nullable().optional(),
    endsAt: z.string().datetime({ offset: true }).nullable().optional(),
    previousStartsAt: z.string().datetime({ offset: true }).nullable().optional(),
    status: z.enum(MILESTONE_STATUSES),
    timeLabel: BilingualTextSchema,
    entryUrl: z.string().url().optional(),
    source: z.enum(['website', 'official_tweet', 'docs', 'tg_channel', 'calendar', 'contract']),
    evidenceRef: EvidenceRefSchema,
  })
  .superRefine((m, ctx) => {
    // Hard Rule: starts_at without ends_at must NEVER be marked 'ended' (must be ongoing/upcoming/live).
    if (m.startsAt && !m.endsAt && m.status === 'ended') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['status'],
        message: 'Open-ended milestone (startsAt set, endsAt missing) must be ongoing/upcoming/live, never ended',
      });
    }
  });

export const VetoBadgesSchema = z.object({
  kycRequired: z.boolean().nullable(),
  geoRestricted: z.boolean().nullable(),
  lockupRequired: z.boolean().nullable(),
  fcfsCap: z.boolean().nullable(),
});

export const Gameplay4ElementsSchema = z.object({
  entryCost: BilingualTextSchema,
  steps: BilingualTextSchema,
  profitLogic: BilingualTextSchema,
  coreRisk: BilingualTextSchema,
});

export const FastEventInputSchema = z.object({
  eventId: z.string().trim().min(1),
  projectHandle: z.string().trim().min(1),
  sourceType: z.enum(['bell_push', 'tracked_tweet', 'web_diff', 'docs_diff', 'contract_flip', 'tg_public']),
  text: z.string(),
  sourceUrl: z.string().url().optional(),
  lockedRootDomain: z.string().trim().optional(),
  externalDomains: z.array(z.string().trim()).default([]),
  repliesLocked: z.boolean().default(false),
  photoUrls: z.array(z.string().url()).default([]),
  capturedAt: z.string().datetime({ offset: true }),
});

export const FastTriageOutputSchema = z.object({
  action: z.enum(['push_fast', 'security_alert', 'enqueue_deep', 'ignore']),
  opportunityKind: z.enum(OPPORTUNITY_KINDS),
  stripExternalLinks: z.boolean(),
  suspectedCompromised: z.boolean(),
  promptInjectionDetected: z.boolean(),
  title: BilingualTextSchema,
  summary: BilingualTextSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1),
  stepsUsed: z.number().int().min(1).max(2),
});

export const AgentTaskRecordSchema = z.object({
  id: z.string().trim().min(1),
  taskType: z.string().trim().min(1),
  assignedRole: z.enum(AGENT_ROLES),
  targetHandle: z.string().trim().optional(),
  chainSlug: z.string().trim().optional(),
  priority: z.number().int().min(1).max(100).default(50),
  maxSteps: z.number().int().min(1).max(20).default(8),
  timeoutMs: z.number().int().min(1000).max(300_000).default(60_000),
  payload: z.record(z.unknown()).default({}),
  createdAt: z.string().datetime({ offset: true }),
});

export const ENTITY_KINDS = [
  'protocol_or_product',
  'founder_personal',
  'personal_kol',
  'content_or_media',
  'single_meme_token',
  'ended_no_path',
  'synthetic_placeholder',
] as const;

export type EntityKind = (typeof ENTITY_KINDS)[number];

export const AnalystDecisionOutputSchema = z
  .object({
    projectHandle: z.string().trim().min(1),
    poolTier: z.enum(POOL_TIERS),
    grade: z.enum(PROJECT_GRADES),
    opportunityKind: z.enum(OPPORTUNITY_KINDS),
    chainSlug: z.string().trim().min(1),
    sectorNarrative: z.string().trim().min(1),
    oneLiner: BilingualTextSchema,
    whyWorth: BilingualTextSchema,
    gameplay: Gameplay4ElementsSchema,
    milestones: z.array(MilestoneProposalSchema),
    vetoBadges: VetoBadgesSchema,
    memorySummary: BilingualTextSchema,
    promptInjectionDetected: z.boolean(),
    securityWarning: BilingualTextSchema.nullable().optional(),
    confidence: z.number().int().min(0).max(100),
    evidenceRefs: z.array(EvidenceRefSchema).min(1),
    stepsUsed: z.number().int().min(1).max(8),
    tokenStatus: z.enum(TOKEN_STATUSES).default('pre_tge'),
    campaignGen: z.enum(CAMPAIGN_GENS).default('genesis_s1'),
    extractedNewHandles: z.array(z.string().trim().max(32)).max(5).default([]),
    entityKind: z.enum(ENTITY_KINDS).optional(),
    entity_kind: z.enum(ENTITY_KINDS).optional(),
    affiliatedProjectHandle: z.string().trim().max(40).nullable().optional(),
    affiliated_project_handle: z.string().trim().max(40).nullable().optional(),
    isIndependentLaunchpad: z.boolean().nullable().optional(),
    is_independent_launchpad: z.union([z.boolean(), z.number().int().min(0).max(1)]).nullable().optional(),
  })
  .transform((val) => {
    const { entity_kind, affiliated_project_handle, is_independent_launchpad, ...rest } = val;
    const resolvedEntityKind = rest.entityKind ?? entity_kind;
    const rawAff = String(rest.affiliatedProjectHandle ?? affiliated_project_handle ?? '').trim().replace(/^@+/, '').toLowerCase();
    const rawInd = rest.isIndependentLaunchpad ?? is_independent_launchpad;
    const resolvedInd = rawInd === true || rawInd === 1 ? true : rawInd === false || rawInd === 0 ? false : undefined;
    return {
      ...rest,
      ...(resolvedEntityKind ? { entityKind: resolvedEntityKind } : {}),
      ...(rawAff ? { affiliatedProjectHandle: rawAff } : {}),
      ...(resolvedInd !== undefined ? { isIndependentLaunchpad: resolvedInd } : {}),
    };
  });

export const PatrolRankingEntrySchema = z.object({
  projectHandle: z.string().trim().min(1),
  sector: z.string().trim().min(1),
  rank: z.number().int().min(1),
  score: z.number().min(0).max(100),
  isOfficialAnchorMatch: z.boolean(),
  rationale: BilingualTextSchema,
});

export const PatrolCycleOutputSchema = z.object({
  chainSlug: z.string().trim().min(1),
  sitrep: BilingualTextSchema,
  rankings: z.array(PatrolRankingEntrySchema),
  discoveredLinks: z.array(
    z.object({
      sourceHandle: z.string().trim().min(1),
      targetHandle: z.string().trim().min(1),
      linkType: z.enum([
        'same_founder',
        'same_github',
        'same_frontend_fp',
        'same_deployer_funding',
        'ecosystem_sibling',
        'shill_ring',
      ]),
      confidence: z.number().int().min(0).max(100),
      evidenceRef: EvidenceRefSchema,
    }),
  ),
  blindspotTasks: z.array(
    z.object({
      targetHandle: z.string().trim().min(1),
      reason: BilingualTextSchema,
      priority: z.number().int().min(1).max(100),
    }),
  ),
  shillClusterAlerts: z.array(
    z.object({
      clusterId: z.string().trim().min(1),
      handles: z.array(z.string().trim().min(1)).min(2),
      summary: BilingualTextSchema,
    }),
  ),
  evidenceRefs: z.array(EvidenceRefSchema).min(1),
  stepsUsed: z.number().int().min(1).max(12),
});

export const ChiefTriggerSchema = z.object({
  kind: z.enum(['scheduled_patrol', 'issue_triage', 'source_health_audit', 'boss_directive', 'daily_retro']),
  detail: z.string().trim().default(''),
  chainSlug: z.string().trim().optional(),
  issueIds: z.array(z.string()).default([]),
  triggeredAt: z.string().datetime({ offset: true }),
});

export const ChiefReviewOutputSchema = z.object({
  triggerKind: ChiefTriggerSchema.shape.kind,
  summary: BilingualTextSchema,
  dispatchedTasks: z.array(
    z.object({
      assignedRole: z.enum(['analyst', 'patrol']),
      taskType: z.string().trim().min(1),
      targetHandle: z.string().trim().optional(),
      chainSlug: z.string().trim().optional(),
      priority: z.number().int().min(1).max(100),
      reason: BilingualTextSchema,
    }),
  ),
  poolTransitions: z.array(
    z.object({
      projectHandle: z.string().trim().min(1),
      targetPool: z.enum(POOL_TIERS),
      reason: BilingualTextSchema,
      evidenceRef: EvidenceRefSchema,
    }),
  ),
  smartAccountDemotions: z.array(
    z.object({
      handle: z.string().trim().min(1),
      reason: BilingualTextSchema,
      evidenceRef: EvidenceRefSchema,
    }),
  ),
  bossEscalations: z.array(
    z.object({
      severity: z.enum(['warn', 'error', 'critical']),
      title: BilingualTextSchema,
      detail: BilingualTextSchema,
    }),
  ),
  evidenceRefs: z.array(EvidenceRefSchema).min(1),
});

export const EvolutionFeedbackSchema = z.object({
  feedbackId: z.string().trim().min(1),
  source: z.enum(['boss_correction', 'd7_backtest', 'd30_backtest', 'oracle_win', 'rug_postmortem']),
  targetSkillPath: z.string().trim().min(1),
  projectHandle: z.string().trim().optional(),
  note: z.string().trim().min(1),
  evidenceRefs: z.array(EvidenceRefSchema).min(1),
});

export const SkillPatchProposalSchema = z.object({
  targetSkillPath: z
    .string()
    .trim()
    .min(1)
    .refine((p) => p.endsWith('.md') && !p.includes('..') && !p.startsWith('soul/'), {
      message: 'Skill patch must target a .md file inside governance/skills (never soul/)',
    }),
  rationale: BilingualTextSchema,
  proposedRuleLine: CleanUserTextSchema,
  expectedEffect: BilingualTextSchema,
  evidenceRefs: z.array(EvidenceRefSchema).min(1),
});

export type FastEventInput = z.infer<typeof FastEventInputSchema>;
export type FastTriageOutput = z.infer<typeof FastTriageOutputSchema>;
export type AgentTaskRecord = z.infer<typeof AgentTaskRecordSchema>;
export type AnalystDecisionOutput = z.input<typeof AnalystDecisionOutputSchema>;
export type ParsedAnalystDecisionOutput = z.output<typeof AnalystDecisionOutputSchema>;
export type PatrolCycleOutput = z.infer<typeof PatrolCycleOutputSchema>;
export type ChiefTrigger = z.infer<typeof ChiefTriggerSchema>;
export type ChiefReviewOutput = z.infer<typeof ChiefReviewOutputSchema>;
export type EvolutionFeedback = z.infer<typeof EvolutionFeedbackSchema>;
export type SkillPatchProposal = z.infer<typeof SkillPatchProposalSchema>;
export type MilestoneProposal = z.infer<typeof MilestoneProposalSchema>;
export type VetoBadges = z.infer<typeof VetoBadgesSchema>;
export type Gameplay4Elements = z.infer<typeof Gameplay4ElementsSchema>;
