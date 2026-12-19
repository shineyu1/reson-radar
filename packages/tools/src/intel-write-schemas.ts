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

export const CleanTextField = z
  .string()
  .trim()
  .min(1)
  .superRefine((val, ctx) => {
    const jargon = containsInternalJargon(val);
    if (jargon.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Forbidden internal jargon: ${jargon.join(', ')}` });
    }
    const rel = containsRelativeTimeWords(val);
    if (rel.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Relative time word forbidden: ${rel.join(', ')}` });
    }
  });

export const OptionalCleanTextField = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    if (!val) return;
    const jargon = containsInternalJargon(val);
    if (jargon.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Forbidden internal jargon: ${jargon.join(', ')}` });
    }
    const rel = containsRelativeTimeWords(val);
    if (rel.length > 0) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Relative time word forbidden: ${rel.join(', ')}` });
    }
  });

const ToolEvidenceRefZod = z.object({
  source_type: z.string().trim().min(1),
  source_url: z.string().trim().min(1),
  tool_name: z.string().trim().min(1),
  fetched_at: z.string().trim().min(1),
  ok: z.literal(true),
  error_code: z.undefined().optional(),
  hash: z.string().optional(),
  excerpt: z.string().max(400).optional(),
});

const ContractEvidenceRefZod = z.object({
  sourceType: z.string().trim().min(1),
  url: z.string().url().optional(),
  refId: z.string().trim().min(1),
  capturedAt: z.string().trim().min(1),
  excerpt: z.string().max(400).optional(),
  toolOk: z.literal(true),
  error_code: z.undefined().optional(),
});

export const VerifiedEvidenceRefSchema = z.union([ToolEvidenceRefZod, ContractEvidenceRefZod]);
export const RequiredEvidenceRefsSchema = z
  .array(VerifiedEvidenceRefSchema)
  .min(1, 'At least one verified tool evidence_ref with ok=true is required');

export const WriteProjectMemoryInputSchema = z.object({
  project_handle: z.string().trim().min(1),
  expected_version: z.number().int().min(0),
  merge_on_conflict: z.boolean().default(false),
  summary_zh: CleanTextField,
  summary_en: OptionalCleanTextField.default(''),
  living_doc_patch: z.record(z.unknown()).default({}),
  provenance_patch: z.record(z.unknown()).default({}),
  updated_by_agent: z.string().trim().min(1),
  change_note: z.string().trim().max(200).optional(),
  chain_slug: z.string().trim().optional(),
  evidence_ref: RequiredEvidenceRefsSchema,
  now_iso: z.string().optional(),
});

export const UpsertProjectInputSchema = z.object({
  handle: z.string().trim().min(1),
  display_name: z.string().trim().optional(),
  avatar_url: z.string().trim().default(''),
  pool_tier: z.enum(POOL_TIERS).default('observation'),
  grade: z.enum(PROJECT_GRADES).default('PENDING'),
  opportunity_kind: z.enum(OPPORTUNITY_KINDS).default('new_project'),
  chain_slug: z.string().trim().default(''),
  chain_label: z.string().trim().default(''),
  sector_narrative: z.string().trim().default(''),
  one_liner_zh: CleanTextField,
  one_liner_en: OptionalCleanTextField.default(''),
  why_worth_zh: OptionalCleanTextField.default(''),
  why_worth_en: OptionalCleanTextField.default(''),
  how_to_play_zh: OptionalCleanTextField.default(''),
  how_to_play_en: OptionalCleanTextField.default(''),
  risk_note_zh: OptionalCleanTextField.default(''),
  risk_note_en: OptionalCleanTextField.default(''),
  website_url: z.string().trim().default(''),
  canonical_root_domain: z.string().trim().default(''),
  frontend_fingerprint: z.string().trim().default(''),
  docs_url: z.string().trim().default(''),
  github_url: z.string().trim().default(''),
  contract_address: z.string().trim().default(''),
  contract_chain: z.string().trim().default(''),
  tg_channel_url: z.string().trim().default(''),
  health_status: z.enum(['healthy', 'degraded', 'confirmed_gone']).default('healthy'),
  confidence: z.number().int().min(0).max(100).default(50),
  current_followers: z.number().int().min(0).nullable().optional(),
  first_seen_followers: z.number().int().min(0).nullable().optional(),
  account_created_at: z.string().trim().default(''),
  signal_score: z.number().min(0).max(100).nullable().optional(),
  campaign_phase_zh: OptionalCleanTextField.default(''),
  campaign_phase_en: OptionalCleanTextField.default(''),
  campaign_summary_zh: OptionalCleanTextField.default(''),
  campaign_summary_en: OptionalCleanTextField.default(''),
  pool_reason_zh: OptionalCleanTextField.default(''),
  pool_reason_en: OptionalCleanTextField.default(''),
  token_status: z.enum(TOKEN_STATUSES).optional(),
  campaign_gen: z.enum(CAMPAIGN_GENS).optional(),
  entity_kind: z.enum(['protocol_or_product', 'founder_personal', 'personal_kol', 'content_or_media', 'single_meme_token', 'ended_no_path', 'synthetic_placeholder']).nullable().optional(),
  affiliated_project_handle: z.string().trim().max(40).default(''),
  is_independent_launchpad: z.union([z.boolean(), z.number().int().min(0).max(1)]).nullable().optional(),
  stage: z.string().trim().optional(),
  launch_timing_status: z.enum(['confirmed_pre_launch', 'launch_time_unknown', 'live_open', 'post_tge']).optional(),
  window_text_zh: OptionalCleanTextField.optional(),
  cost_breakdown_json: z.string().optional(),
  veto_badges_json: z.string().optional(),
  last_researched_at: z.string().optional(),
  evidence_ref: RequiredEvidenceRefsSchema,
  now_iso: z.string().optional(),
});

export const WriteOpportunityInputSchema = z.object({
  id: z.string().trim().optional(),
  project_handle: z.string().trim().min(1),
  kind: z.enum(OPPORTUNITY_KINDS),
  title_zh: CleanTextField,
  title_en: OptionalCleanTextField.default(''),
  summary_zh: CleanTextField,
  summary_en: OptionalCleanTextField.default(''),
  action_url: z.string().trim().default(''),
  source_tweet_url: z.string().trim().default(''),
  chain_slug: z.string().trim().default(''),
  grade: z.enum(PROJECT_GRADES).default('PENDING'),
  pool_tier: z.enum(POOL_TIERS).default('observation'),
  signal_score: z.number().min(0).max(100).default(0),
  is_security_alert: z.boolean().default(false),
  strip_external_links: z.boolean().default(false),
  evidence_ref: RequiredEvidenceRefsSchema,
  published_at: z.string().optional(),
});

export const WriteMilestoneInputSchema = z
  .object({
    project_handle: z.string().trim().min(1),
    stage_key: z.string().trim().min(1).max(64),
    stage_name_zh: CleanTextField,
    stage_name_en: OptionalCleanTextField.default(''),
    starts_at: z.string().nullable().optional(),
    ends_at: z.string().nullable().optional(),
    previous_starts_at: z.string().nullable().optional(),
    time_label_zh: CleanTextField,
    time_label_en: OptionalCleanTextField.default(''),
    status: z.enum(MILESTONE_STATUSES),
    milestone_kind: z.enum(['dated', 'condition']).default('dated'),
    progress_text_zh: OptionalCleanTextField.default(''),
    progress_text_en: OptionalCleanTextField.default(''),
    change_note_zh: OptionalCleanTextField.default(''),
    change_note_en: OptionalCleanTextField.default(''),
    stage_order: z.number().int().min(0).max(99).default(0),
    entry_url: z.string().trim().default(''),
    source: z.string().trim().default('official_tweet'),
    source_url: z.string().trim().default(''),
    evidence_ref: RequiredEvidenceRefsSchema,
    now_iso: z.string().optional(),
  })
  .superRefine((m, ctx) => {
    if (m.starts_at && !m.ends_at && m.status === 'ended') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['status'],
        message: 'Open-ended milestone (starts_at set without ends_at) must be ongoing/upcoming/live, never ended',
      });
    }
  });

export const WriteEntityLinkInputSchema = z.object({
  source_handle: z.string().trim().min(1),
  target_handle: z.string().trim().min(1),
  link_type: z.enum([
    'same_founder',
    'same_github',
    'same_frontend_fp',
    'same_deployer_funding',
    'ecosystem_sibling',
    'shill_ring',
  ]),
  confidence: z.number().int().min(0).max(100).default(70),
  discovered_by_agent: z.string().trim().default('patrol'),
  evidence_ref: RequiredEvidenceRefsSchema,
});

export const WriteWarroomSitrepInputSchema = z.object({
  chain_slug: z.string().trim().min(1),
  summary_zh: CleanTextField,
  summary_en: OptionalCleanTextField.default(''),
  rankings: z.array(z.record(z.unknown())).default([]),
  anomalies: z.array(z.record(z.unknown())).default([]),
  blindspots: z.array(z.record(z.unknown())).default([]),
  generated_by_agent: z.string().trim().default('patrol'),
  evidence_ref: RequiredEvidenceRefsSchema,
});

export const CreateAgentTaskInputSchema = z.object({
  id: z.string().trim().optional(),
  task_type: z.string().trim().min(1),
  assigned_role: z.enum(AGENT_ROLES),
  target_handle: z.string().trim().default(''),
  chain_slug: z.string().trim().default(''),
  priority: z.number().int().min(1).max(100).default(50),
  max_steps: z.number().int().min(1).max(20).default(8),
  timeout_ms: z.number().int().min(1_000).max(300_000).default(60_000),
  payload: z.record(z.unknown()).default({}),
  created_by: z.string().trim().default('chief'),
});

export const UpdateAgentTaskInputSchema = z.object({
  id: z.string().trim().min(1),
  status: z.enum(['queued', 'running', 'completed', 'failed', 'cancelled']),
  steps_used: z.number().int().min(0).optional(),
  result: z.record(z.unknown()).optional(),
  error_text: z.string().optional(),
});

export const ReportAgentIssueInputSchema = z.object({
  id: z.string().trim().optional(),
  severity: z.enum(['info', 'warn', 'error', 'critical']).default('warn'),
  source_role: z.string().trim().min(1),
  category: z.string().trim().min(1),
  project_handle: z.string().trim().default(''),
  chain_slug: z.string().trim().default(''),
  title: z.string().trim().min(1),
  detail: z.record(z.unknown()).default({}),
});
