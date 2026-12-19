/**
 * Modular 3-Stage Signal Pipeline Contracts.
 * Stage 1 (RuleFilter) -> Stage 2 (AiAnalyzer) -> SignalPool (SSOT) -> Stage 3 (SelectivePushGate).
 * Every stage is pluggable & independently replaceable without glue-code coupling.
 */

import type { SignalCertainty, SignalPoolRecord, SignalPoolStatus, TranslationQuality } from '@reson/db';
import type { FastEventInput } from '@reson/brain-contract';

export interface SignalCandidate {
  eventId: string;
  dedupKey: string;
  projectHandle: string;
  sourceType: FastEventInput['sourceType'] | 'milestone' | 'manual';
  authorHandle?: string;
  rawText: string;
  parentContextText?: string;
  sourceUrl?: string;
  externalUrls?: string[];
  photoUrls?: string[];
  repliesLocked?: boolean;
  lockedRootDomain?: string;
  extraAllowedDomains?: ReadonlySet<string>;
  capturedAt: string;
}

export interface ProjectContextSnapshot {
  handle: string;
  displayName: string;
  chainLabel: string;
  sectorLabel: string;
  grade: string;
  poolTier: string;
  oneLinerZh: string;
  oneLinerEn: string;
  howToPlayZh: string;
  riskNoteZh: string;
  websiteUrl: string;
  lockedRootDomain: string;
}

export interface RuleTraceEntry {
  ruleId: string;
  verdict: 'drop' | 'security_fast_track' | 'hint' | 'pass';
  certaintyHint?: SignalCertainty;
  reason: string;
}

export interface SignalRuleContext {
  candidate: SignalCandidate;
  sanitizedText: string;
  strippedUrls: string[];
  foreignDomains: string[];
  allExternalDomains: string[];
  promptInjectionDetected: boolean;
}

export interface SignalRule {
  id: string;
  name: string;
  priority: number;
  evaluate(ctx: SignalRuleContext): RuleTraceEntry | null;
}

export interface RuleFilterResult {
  verdict: 'drop' | 'pass_to_ai' | 'security_fast_track';
  certaintyHint: SignalCertainty | null;
  securityBreaker: boolean;
  promptInjectionDetected: boolean;
  sanitizedText: string;
  strippedUrls: string[];
  foreignDomains: string[];
  allExternalDomains: string[];
  ruleTrace: RuleTraceEntry[];
}

export interface AnalyzedSignal {
  certainty: SignalCertainty;
  translationQuality: TranslationQuality;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  actionUrl: string | null;
  isClaimLike: boolean;
  rawAction: 'push_fast' | 'security_alert' | 'enqueue_deep' | 'ignore';
  stepsUsed: number;
}

export interface PushPolicyConfig {
  version: string;
  allowSecurityAlert: boolean;
  allowConfirmedActionable: boolean;
  allowUncertainTeaser: boolean;
  allowRoutineEngagement: boolean;
  requireVerifiedZh: boolean;
}

export interface PushDecision {
  shouldPush: boolean;
  poolStatus: SignalPoolStatus;
  pushReason: string;
  buttonMode: 'claim' | 'inspect';
  formattedTitleZh: string;
  formattedTitleEn: string;
  formattedSummaryZh: string;
  formattedSummaryEn: string;
  actionUrl: string | null;
}

export interface SignalPipelineResult {
  stage1: RuleFilterResult;
  stage2: AnalyzedSignal | null;
  stage3: PushDecision;
  record: SignalPoolRecord | null;
  projectContext: ProjectContextSnapshot | null;
  elapsedMs: number;
}

/** Runtime feature flag for the legacy `uncertain_teaser` ("早期风声") pipeline (default OFF). */
export function isEarlyTeaserPipelineEnabled(env?: Record<string, string | undefined>): boolean {
  const raw = env ? env.ENABLE_EARLY_TEASER_PIPELINE : process.env.ENABLE_EARLY_TEASER_PIPELINE;
  return String(raw ?? '').trim() === '1';
}
