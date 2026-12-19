/**
 * 3-Stage Modular Signal Pipeline Orchestrator.
 * Wires: Stage 1 (RuleFilter) -> Stage 2 (AiAnalyzer) -> SignalPoolRepository -> Stage 3 (SelectivePushGate).
 * Each stage can be swapped or extended via constructor options without modifying the orchestrator.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import { redactSecrets } from '@reson/core';
import {
  AgentGoalRepository,
  AgentPolicyRepository,
  DynamicRuleRepository,
  SignalPoolRepository,
  type DynamicSignalRuleRecord,
  type SignalPoolRecord,
} from '@reson/db';
import { createRuleFilterStage } from './stage1-rules.js';
import { createAiAnalyzerStage, lookupProjectContext } from './stage2-analyzer.js';
import { createSelectivePushGate, DEFAULT_PUSH_POLICY } from './stage3-push-gate.js';
import type { PushPolicyConfig, SignalCandidate, SignalPipelineResult, SignalRule } from './types.js';

const INCIDENT_DEDUP_WINDOW_MS = 15 * 60 * 1000;
const RETRANSLATE_DELAY_MS = 3 * 60 * 1000;
const DEFAULT_TEASER_FOLLOWUP_MS = 2 * 60 * 60 * 1000;
const MAX_TEASER_FOLLOWUP_AHEAD_MS = 7 * 24 * 60 * 60 * 1000;
export const SYSTEMIC_TRANSLATION_FALLBACK_BURST_THRESHOLD = 3;
export const SYSTEMIC_TRANSLATION_FALLBACK_WINDOW_MS = 60 * 60 * 1000;

function safeQuery<T>(fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

function resolveTeaserFollowupIso(text: string, nowMs: number): string {
  const m = String(text || '').match(
    /\b(20\d{2})-(\d{2})-(\d{2})[\sT](\d{2}):(\d{2})(?::(\d{2}))?(?:\s*(?:\(?\s*UTC\+8|北京时间|CST))?/i
  );
  if (m) {
    const [, y, mo, d, h, mi, s] = m;
    const targetMs = Date.parse(`${y}-${mo}-${d}T${h}:${mi}:${s || '00'}+08:00`);
    if (Number.isFinite(targetMs) && targetMs > nowMs && targetMs - nowMs <= MAX_TEASER_FOLLOWUP_AHEAD_MS) {
      return new Date(targetMs + 5 * 60 * 1000).toISOString();
    }
  }
  return new Date(nowMs + DEFAULT_TEASER_FOLLOWUP_MS).toISOString();
}

function recordPipelineErrorIncident(
  intelDb: DatabaseSync | null | undefined,
  params: {
    category: 'gateway_timeout' | 'translation_fallback';
    projectHandle: string;
    title: string;
    detail: Record<string, unknown>;
    nowMs: number;
    status?: 'open' | 'resolved';
  }
): void {
  if (!intelDb) return;
  try {
    const targetStatus = params.status ?? 'open';
    const cutoffIso = new Date(params.nowMs - INCIDENT_DEDUP_WINDOW_MS).toISOString();
    const existing = targetStatus === 'open'
      ? intelDb
          .prepare(
            `SELECT id FROM agent_issues
             WHERE LOWER(project_handle) = LOWER(?) AND category = ? AND status = 'open' AND created_at >= ?
             LIMIT 1`
          )
          .get(params.projectHandle, params.category, cutoffIso)
      : intelDb
          .prepare(
            `SELECT id FROM agent_issues
             WHERE LOWER(project_handle) = LOWER(?) AND category = ? AND created_at >= ?
             LIMIT 1`
          )
          .get(params.projectHandle, params.category, cutoffIso);
    if (existing) return;

    const nowIso = new Date(params.nowMs).toISOString();
    const resolvedAt = targetStatus === 'resolved' ? nowIso : '';
    const id = `iss_sig_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    const safeDetail = redactSecrets(JSON.stringify(params.detail));
    intelDb
      .prepare(
        `INSERT INTO agent_issues (
          id, severity, source_role, category, project_handle, chain_slug,
          title, detail_json, status, boss_notified_at, created_at, resolved_at
        ) VALUES (?, 'warn', 'analyst', ?, ?, '', ?, ?, ?, '', ?, ?)`
      )
      .run(
        id,
        params.category,
        params.projectHandle,
        redactSecrets(params.title).slice(0, 220),
        safeDetail,
        targetStatus,
        nowIso,
        resolvedAt,
      );
  } catch {
    // Never block signal pipeline if incident logging fails
  }
}

export interface SignalPipelineDeps {
  brain: BrainAdapter;
  intelDb?: DatabaseSync | null;
  rules?: readonly SignalRule[];
  pushPolicy?: Partial<PushPolicyConfig>;
  earlyTeaserEnabled?: boolean;
  onPushApproved?: (result: SignalPipelineResult) => Promise<void> | void;
}

export function createSignalPipeline(deps: SignalPipelineDeps) {
  const earlyTeaserEnabled = deps.earlyTeaserEnabled ?? true;
  const ruleRepo = deps.intelDb ? new DynamicRuleRepository(deps.intelDb) : null;
  const policyRepo = deps.intelDb ? new AgentPolicyRepository(deps.intelDb) : null;
  const goalRepo = deps.intelDb ? new AgentGoalRepository(deps.intelDb) : null;
  const loadDynamicRules = (): DynamicSignalRuleRecord[] =>
    ruleRepo ? safeQuery(() => ruleRepo.listActiveRules(), []) : [];

  const stage1 = createRuleFilterStage(deps.rules, { loadDynamicRules });
  const stage2 = createAiAnalyzerStage({ brain: deps.brain, intelDb: deps.intelDb, earlyTeaserEnabled });
  const stage3 = createSelectivePushGate(deps.pushPolicy);
  const poolRepo = deps.intelDb ? new SignalPoolRepository(deps.intelDb) : null;

  async function run(candidate: SignalCandidate, nowMs = Date.now()): Promise<SignalPipelineResult> {
    const t0 = Date.now();
    const ingestNowIso = new Date(nowMs).toISOString();
    const eventOccurredIso = candidate.capturedAt || ingestNowIso;
    const projectCtx = lookupProjectContext(deps.intelDb, candidate.projectHandle);
    const enrichedCandidate: SignalCandidate = {
      ...candidate,
      lockedRootDomain: candidate.lockedRootDomain || projectCtx?.lockedRootDomain || '',
    };

    // Stage 1: 0ms Deterministic Rule Filter (+ hot-loaded dynamic Owner rules)
    const r1 = stage1.evaluate(enrichedCandidate, loadDynamicRules());
    if (r1.verdict === 'drop') {
      const stage3Drop = {
        shouldPush: false,
        poolStatus: 'dismissed' as const,
        pushReason: r1.ruleTrace[0]?.reason || '规则引擎过滤（噪音）',
        buttonMode: 'inspect' as const,
        formattedTitleZh: '',
        formattedTitleEn: '',
        formattedSummaryZh: '',
        formattedSummaryEn: '',
        actionUrl: null,
      };
      return {
        stage1: r1,
        stage2: null,
        stage3: stage3Drop,
        record: null,
        projectContext: projectCtx,
        elapsedMs: Date.now() - t0,
      };
    }

    // Stage 2: AI Analysis + Translation Quality Gate
    const { analyzed, gatewayFailed, gatewayError } = await stage2.analyze(enrichedCandidate, r1, projectCtx);

    // When early-teaser pipeline is disabled in runtime, skip DB spam, Error Center noise, and follow-up goals
    if (!earlyTeaserEnabled && analyzed.certainty === 'uncertain_teaser') {
      return {
        stage1: r1,
        stage2: analyzed,
        stage3: {
          shouldPush: false,
          poolStatus: 'dismissed',
          pushReason: '早期风声管线已关闭（未入池、未消耗跟进与补译额度）',
          buttonMode: 'inspect',
          formattedTitleZh: '',
          formattedTitleEn: '',
          formattedSummaryZh: '',
          formattedSummaryEn: '',
          actionUrl: null,
        },
        record: null,
        projectContext: projectCtx,
        elapsedMs: Date.now() - t0,
      };
    }

    // Stage 3: Selective Push Gate (hot-reads optional `push_policy` from agent_policies)
    const dbPolicy = policyRepo
      ? safeQuery(() => policyRepo.getPolicy<Partial<PushPolicyConfig>>('push_policy', {}), {})
      : {};
    const activeStage3 =
      dbPolicy && typeof dbPolicy === 'object' && Object.keys(dbPolicy).length > 0
        ? createSelectivePushGate({ ...DEFAULT_PUSH_POLICY, ...deps.pushPolicy, ...dbPolicy })
        : stage3;

    const pushDecision = activeStage3.evaluate({
      candidate: enrichedCandidate,
      analyzed,
      projectCtx,
      nowMs,
    });

    // Persist into Signal Pool SSOT (every non-dropped signal is saved with raw tweet + certainty + push status!)
    let record: SignalPoolRecord | null = null;
    if (poolRepo) {
      try {
        record = poolRepo.upsert({
          dedupKey: enrichedCandidate.dedupKey,
          projectHandle: enrichedCandidate.projectHandle,
          sourceType: enrichedCandidate.sourceType,
          sourceUrl: enrichedCandidate.sourceUrl || '',
          authorHandle: enrichedCandidate.authorHandle || enrichedCandidate.projectHandle,
          certainty: analyzed.certainty,
          poolStatus: pushDecision.poolStatus,
          translationQuality: analyzed.translationQuality,
          titleZh: analyzed.titleZh,
          titleEn: analyzed.titleEn,
          summaryZh: analyzed.summaryZh,
          summaryEn: analyzed.summaryEn,
          rawText: enrichedCandidate.rawText,
          parentContextText: enrichedCandidate.parentContextText || '',
          ruleTrace: r1.ruleTrace.map((x) => ({ ruleId: x.ruleId, verdict: x.verdict, reason: x.reason })),
          pushReason: pushDecision.pushReason,
          pushPolicyVersion: activeStage3.policy.version,
          actionUrl: pushDecision.actionUrl || enrichedCandidate.sourceUrl || '',
          eventOccurredAt: eventOccurredIso,
          pushedAt: pushDecision.shouldPush ? ingestNowIso : '',
          nowIso: ingestNowIso,
        });
      } catch {
        record = null;
      }
    }

    // Auto-schedule autonomous follow-up / on-demand self-healing goals (0 idle cost when no fallback occurs)
    let retranslateGoalScheduled = false;
    if (goalRepo && record) {
      if (pushDecision.poolStatus === 'pending_retranslate' && process.env.AI_RETRANSLATE_ENABLED !== '0') {
        safeQuery(() => {
          goalRepo.scheduleGoal({
            dedupKey: `retry:${record!.id}`,
            goalType: 'retranslate_retry',
            targetHandle: enrichedCandidate.projectHandle,
            targetRefId: record!.id,
            priority: 80,
            maxAttempts: 3,
            scheduledFor: new Date(nowMs + RETRANSLATE_DELAY_MS).toISOString(),
            payload: { signal_id: record!.id, dedup_key: record!.dedup_key },
            createdBy: 'signal_pipeline',
            nowIso: ingestNowIso,
          });
          retranslateGoalScheduled = true;
        }, undefined);
      } else if (analyzed.certainty === 'uncertain_teaser') {
        safeQuery(() => {
          goalRepo.scheduleGoal({
            dedupKey: `followup:${record!.id}`,
            goalType: 'teaser_followup',
            targetHandle: enrichedCandidate.projectHandle,
            targetRefId: record!.id,
            priority: 55,
            maxAttempts: 3,
            scheduledFor: resolveTeaserFollowupIso(`${analyzed.summaryZh}\n${enrichedCandidate.rawText}`, nowMs),
            payload: { signal_id: record!.id, dedup_key: record!.dedup_key },
            createdBy: 'signal_pipeline',
            nowIso: ingestNowIso,
          });
        }, undefined);
      }
    }

    // Tiered Error Center logging:
    // - Real LLM gateway/auth/network/timeout faults ALWAYS open `gateway_timeout` immediately.
    // - `translation_fallback` opens an active alert ONLY on systemic bursts (>=3 in 60m);
    //   isolated self-healing fallbacks are logged as non-blocking resolved audit entries so
    //   a single transient blip never hangs `overall_status = warning` permanently.
    if (gatewayFailed) {
      recordPipelineErrorIncident(deps.intelDb, {
        category: 'gateway_timeout',
        projectHandle: enrichedCandidate.projectHandle,
        title: `AI 网关超时或异常 (@${enrichedCandidate.projectHandle})`,
        detail: {
          event_id: enrichedCandidate.eventId,
          dedup_key: enrichedCandidate.dedupKey,
          certainty: analyzed.certainty,
          translation_quality: analyzed.translationQuality,
          error: gatewayError,
          self_heal_scheduled: retranslateGoalScheduled,
        },
        nowMs,
        status: 'open',
      });
    } else if (analyzed.certainty !== 'noise' && analyzed.translationQuality !== 'verified_zh') {
      const burstCutoffIso = new Date(nowMs - SYSTEMIC_TRANSLATION_FALLBACK_WINDOW_MS).toISOString();
      const burstStats = safeQuery(
        () =>
          deps.intelDb
            ? (deps.intelDb
                .prepare(
                  `SELECT COUNT(*) AS cnt, COUNT(DISTINCT LOWER(project_handle)) AS handles
                   FROM signal_pool
                   WHERE translation_quality = 'fallback_raw'
                     AND COALESCE(NULLIF(updated_at, ''), created_at) >= ?`
                )
                .get(burstCutoffIso) as { cnt?: number; handles?: number } | undefined)
            : undefined,
        undefined,
      );
      const recentFallbackCount = Math.max(1, Number(burstStats?.cnt || 0));
      const distinctHandles = Math.max(1, Number(burstStats?.handles || 0));
      const isSystemicBurst = recentFallbackCount >= SYSTEMIC_TRANSLATION_FALLBACK_BURST_THRESHOLD;

      recordPipelineErrorIncident(deps.intelDb, {
        category: 'translation_fallback',
        projectHandle: enrichedCandidate.projectHandle,
        title: isSystemicBurst
          ? `AI 中文翻译连续降级突发 (${recentFallbackCount}次/60m · @${enrichedCandidate.projectHandle})`
          : `AI 中文翻译未达标已拦截直推 (@${enrichedCandidate.projectHandle})`,
        detail: {
          event_id: enrichedCandidate.eventId,
          dedup_key: enrichedCandidate.dedupKey,
          certainty: analyzed.certainty,
          translation_quality: analyzed.translationQuality,
          raw_excerpt: enrichedCandidate.rawText.slice(0, 160),
          recent_fallback_count_60m: recentFallbackCount,
          distinct_handles_60m: distinctHandles,
          self_heal_scheduled: retranslateGoalScheduled,
          ...(isSystemicBurst
            ? { systemic_translation_fallback_burst: recentFallbackCount }
            : { disposition: 'isolated_auto_healing' }),
        },
        nowMs,
        status: isSystemicBurst ? 'open' : 'resolved',
      });
    }

    const result: SignalPipelineResult = {
      stage1: r1,
      stage2: analyzed,
      stage3: pushDecision,
      record,
      projectContext: projectCtx,
      elapsedMs: Date.now() - t0,
    };

    if (pushDecision.shouldPush && deps.onPushApproved) {
      await deps.onPushApproved(result);
    }

    return result;
  }

  return {
    stage1,
    stage2,
    stage3,
    poolRepo,
    run,
  };
}
