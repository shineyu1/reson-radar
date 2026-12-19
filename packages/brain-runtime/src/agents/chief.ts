/**
 * Mastra Chief Agent (`<= 8` steps) — Operations Governance & Task/Issue Review.
 * Inspects `agent_tasks`, `agent_issues`, and `compounding_source_scores`,
 * strictly respecting `pinned_immune = 1` (13 PINNED_SEEDS can NEVER be demoted).
 */

import type { DatabaseSync } from 'node:sqlite';
import { Agent } from '@mastra/core/agent';
import {
  ChiefReviewOutputSchema,
  ChiefTriggerSchema,
  validateBrainOutput,
  type ChiefReviewOutput,
  type ChiefTrigger,
} from '@reson/brain-contract';
import {
  PINNED_SEED_HANDLES,
  POOL_TIERS,
  assertSoulIntegrity,
  extractHandleString,
} from '@reson/core';
import type { IntelWriteGate } from '@reson/tools';
import {
  ROLE_LIMITS,
  type ResolvedBrainRuntimeConfig,
  type SkillPatchGovernanceArtifact,
} from '../config.js';
import { TurnEvidenceCollector } from '../evidence.js';
import type { MastraGatewayClient } from '../gateway.js';
import { loadRoleSystemPrompt } from '../governance-loader.js';
import { extractJsonObject, sanitizeBilingual, trimToolPayload } from '../payload-trimmer.js';
import { createDbMastraTools } from '../tools/db-tools.js';
import { createGovernanceMastraTools } from '../tools/gov-tools.js';

export {
  applyProposedSkillPatchToDisk,
  executeProposeSkillPatch,
  rollbackAppliedSkillPatch,
  type MastraSkillPatchProposal,
  type RollbackSkillPatchResult,
} from './skill-evolution.js';

export interface ChiefRunContext {
  config: ResolvedBrainRuntimeConfig;
  gateway: MastraGatewayClient;
  intelDb?: DatabaseSync | null;
  writeGate?: IntelWriteGate | null;
  onBossSkillPatchDiff?: (artifact: SkillPatchGovernanceArtifact) => Promise<void> | void;
}

const VALID_POOLS = new Set<string>(POOL_TIERS);
const VALID_SEVERITIES = new Set(['warn', 'error', 'critical']);

function loadPinnedImmuneHandles(intelDb: DatabaseSync | null | undefined): Set<string> {
  const immune = new Set<string>(PINNED_SEED_HANDLES);
  if (!intelDb) return immune;
  try {
    const rows = intelDb
      .prepare(
        `SELECT handle FROM smart_accounts
          WHERE pinned_immune = 1
             OR UPPER(tier) = 'S'
             OR LOWER(entity_type) IN ('vc_fund', 'chain_official', 'launchpad_exchange')
         UNION SELECT handle FROM compounding_source_scores WHERE pinned_immune = 1`,
      )
      .all() as Array<{ handle?: string }>;
    for (const r of rows) {
      const h = String(r.handle || '').trim().toLowerCase();
      if (h) immune.add(h);
    }
  } catch {
    // ignore if table empty
  }
  return immune;
}

export async function executeChiefReview(
  ctx: ChiefRunContext,
  rawTrigger: ChiefTrigger,
): Promise<ChiefReviewOutput> {
  assertSoulIntegrity(ctx.config.governanceDir);
  const trigger = ChiefTriggerSchema.parse(rawTrigger);
  const nowIso = trigger.triggeredAt || new Date(ctx.config.nowFn()).toISOString();
  const collector = new TurnEvidenceCollector();
  const immuneSet = loadPinnedImmuneHandles(ctx.intelDb);

  const boardSnapshot = (() => {
    if (!ctx.intelDb) return { tasks: [], issues: [], degradedSources: [] };
    try {
      const tasks = ctx.intelDb
        .prepare(
          `SELECT id, task_type, assigned_role, target_handle, chain_slug, priority, status, error_text
           FROM agent_tasks WHERE status IN ('queued','running','failed') ORDER BY priority DESC LIMIT 10`,
        )
        .all();
      const issues = ctx.intelDb
        .prepare(
          `SELECT id, severity, source_role, category, project_handle, chain_slug, title, status
           FROM agent_issues WHERE status = 'open' ORDER BY created_at DESC LIMIT 10`,
        )
        .all();
      const scores = ctx.intelDb
        .prepare(
          `SELECT handle, pinned_immune, sample_count, early_hits, wilson_lower_95, noise_ratio, status
           FROM compounding_source_scores WHERE noise_ratio >= 0.55 ORDER BY noise_ratio DESC LIMIT 10`,
        )
        .all() as Array<Record<string, unknown>>;
      const degradedSources = scores.map((s) => {
        const h = String(s.handle || '').toLowerCase();
        const isImmune = Number(s.pinned_immune) === 1 || immuneSet.has(h);
        return { ...s, pinned_immune: isImmune ? 1 : 0, demotion_forbidden: isImmune };
      });
      return { tasks, issues, degradedSources };
    } catch {
      return { tasks: [], issues: [], degradedSources: [] };
    }
  })();

  collector.addContractRef({
    sourceType: 'tool_result',
    refId: `chief_review:${trigger.kind}:${nowIso}`,
    capturedAt: nowIso,
    excerpt: `Board snapshot: ${boardSnapshot.tasks.length} tasks, ${boardSnapshot.issues.length} open issues, ${boardSnapshot.degradedSources.length} flagged sources`,
    toolOk: true,
  });

  const instructions = loadRoleSystemPrompt(ctx.config.governanceDir, 'CHIEF');
  const dbTools = createDbMastraTools({
    intelDb: ctx.intelDb,
    writeGate: ctx.writeGate,
    collector,
    nowFn: ctx.config.nowFn,
  });
  const govTools = createGovernanceMastraTools({
    governanceDir: ctx.config.governanceDir,
    collector,
    nowFn: ctx.config.nowFn,
  });

  const prompt = [
    `Execute Chief governance review for trigger kind="${trigger.kind}" (chainSlug="${trigger.chainSlug || 'all'}", triggeredAt=${nowIso}).`,
    `Trigger detail: ${trigger.detail || '(none)'}`,
    `Current intel.db operations board:\n${JSON.stringify(trimToolPayload(boardSnapshot, 4200))}`,
    `HARD RULES:`,
    `1. Any account with pinned_immune=1 or demotion_forbidden=true (including S-tier seeds, vc_fund, chain_official, launchpad_exchange) MUST NEVER appear in smartAccountDemotions!`,
    `2. Every dispatchedTask with assignedRole="analyst" MUST have a concrete non-empty targetHandle (NEVER dispatch blank targetHandle for analyst!).`,
    `3. Return dispatchedTasks in the final JSON (do not duplicate via repeated create_agent_task calls).`,
    `Return ONLY valid JSON (Day-1 CN+EN bilingual, zero relative time words, zero internal jargon):`,
    `{"triggerKind":"${trigger.kind}","summary":{"zh":"...","en":"..."},"dispatchedTasks":[{"assignedRole":"analyst|patrol","taskType":"...","targetHandle":"...","chainSlug":"...","priority":75,"reason":{"zh":"...","en":"..."}}],"poolTransitions":[],"smartAccountDemotions":[{"handle":"non_pinned_only","reason":{"zh":"...","en":"..."}}],"bossEscalations":[{"severity":"warn|error|critical","title":{"zh":"...","en":"..."},"detail":{"zh":"...","en":"..."}}]}`,
  ].join('\n\n');

  let parsed: Record<string, unknown> | null = null;
  try {
    const llmRun = await ctx.gateway.runWithModelFallback(
      { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.CHIEF.priority, maxAttempts: 3, caller: 'chief-review' },
      async ({ model }) => {
        const agent = new Agent({
          id: 'chief',
          name: 'AlphaRadar Chief',
          instructions,
          model,
          tools: {
            read_chief_board: dbTools.read_chief_board,
            get_project_context: dbTools.get_project_context,
            search_intel_fts: dbTools.search_intel_fts,
            create_agent_task: dbTools.create_agent_task,
            report_agent_issue: dbTools.report_agent_issue,
            verify_soul_integrity: govTools.verify_soul_integrity,
            lint_skills: govTools.lint_skills,
          },
        });
        return agent.generate(prompt, {
          maxSteps: ROLE_LIMITS.CHIEF.maxSteps,
          abortSignal: AbortSignal.timeout(ROLE_LIMITS.CHIEF.timeoutMs),
          modelSettings: { temperature: 0.1, maxOutputTokens: ctx.config.maxOutputTokens },
        });
      },
    );
    parsed = extractJsonObject<Record<string, unknown>>(llmRun.value.text || '');
  } catch {
    parsed = null;
  }

  const evidenceRefs = collector.getContractRefs({
    sourceType: 'tool_result',
    refId: `chief:${trigger.kind}:${nowIso}`,
    capturedAt: nowIso,
    toolOk: true,
  });

  const seenDispatchedKeys = new Set<string>();
  const dispatchedTasks: ChiefReviewOutput['dispatchedTasks'] = Array.isArray(parsed?.dispatchedTasks)
    ? parsed.dispatchedTasks
        .slice(0, 6)
        .map((t) => {
          const obj = (t && typeof t === 'object' ? t : {}) as Record<string, unknown>;
          const role: 'analyst' | 'patrol' = obj.assignedRole === 'patrol' ? 'patrol' : 'analyst';
          const taskType = String(obj.taskType || 'follow_up_review').trim() || 'follow_up_review';
          const targetHandle = extractHandleString(obj.targetHandle) || undefined;
          const chainSlug =
            typeof obj.chainSlug === 'string' && obj.chainSlug.trim() ? obj.chainSlug.trim().toLowerCase() : undefined;
          if (role === 'analyst' && !targetHandle) return null;
          const dedupKey =
            role === 'analyst' && targetHandle
              ? `analyst:${targetHandle}`
              : `${role}:${taskType.toLowerCase()}:${targetHandle || ''}:${chainSlug || ''}`;
          if (seenDispatchedKeys.has(dedupKey)) return null;
          seenDispatchedKeys.add(dedupKey);
          return {
            assignedRole: role,
            taskType,
            ...(targetHandle ? { targetHandle } : {}),
            ...(chainSlug ? { chainSlug } : {}),
            priority: Math.max(1, Math.min(100, Math.round(Number(obj.priority ?? 70) || 70))),
            reason: sanitizeBilingual(obj.reason, nowIso, {
              zh: `根据 ${trigger.kind} 复核结果派发跟进工单。`,
              en: `Follow-up task dispatched from ${trigger.kind} review.`,
            }),
          };
        })
        .filter((x): x is ChiefReviewOutput['dispatchedTasks'][number] => x !== null)
        .slice(0, 4)
    : [];

  const poolTransitions: ChiefReviewOutput['poolTransitions'] = Array.isArray(parsed?.poolTransitions)
    ? parsed.poolTransitions
        .slice(0, 4)
        .map((pt) => {
          const obj = (pt && typeof pt === 'object' ? pt : {}) as Record<string, unknown>;
          const projectHandle = extractHandleString(obj.projectHandle);
          const targetPool = String(obj.targetPool || '');
          if (!projectHandle || !VALID_POOLS.has(targetPool)) return null;
          return {
            projectHandle,
            targetPool: targetPool as ChiefReviewOutput['poolTransitions'][number]['targetPool'],
            reason: sanitizeBilingual(obj.reason, nowIso, {
              zh: `基于核验结果调整 @${projectHandle} 分层。`,
              en: `Pool transition for @${projectHandle} based on verified evidence.`,
            }),
            evidenceRef: evidenceRefs[0]!,
          };
        })
        .filter((x): x is ChiefReviewOutput['poolTransitions'][number] => x !== null)
    : [];

  const smartAccountDemotions: ChiefReviewOutput['smartAccountDemotions'] = Array.isArray(parsed?.smartAccountDemotions)
    ? parsed.smartAccountDemotions
        .slice(0, 5)
        .map((d) => {
          const obj = (d && typeof d === 'object' ? d : {}) as Record<string, unknown>;
          const handle = extractHandleString(obj.handle);
          if (!handle || immuneSet.has(handle)) return null;
          return {
            handle,
            reason: sanitizeBilingual(obj.reason, nowIso, {
              zh: '非核心信源高噪音低命中，建议进入 14 天观察降权。',
              en: 'Non-pinned source degraded with high noise; flagged for 14-day review.',
            }),
            evidenceRef: evidenceRefs[0]!,
          };
        })
        .filter((x): x is ChiefReviewOutput['smartAccountDemotions'][number] => x !== null)
    : [];

  const bossEscalations: ChiefReviewOutput['bossEscalations'] = Array.isArray(parsed?.bossEscalations)
    ? parsed.bossEscalations.slice(0, 4).map((e) => {
        const obj = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
        const severity = VALID_SEVERITIES.has(String(obj.severity || ''))
          ? (String(obj.severity) as 'warn' | 'error' | 'critical')
          : 'warn';
        return {
          severity,
          title: sanitizeBilingual(obj.title, nowIso, { zh: '系统运营治理提醒', en: 'Operations Governance Notice' }),
          detail: sanitizeBilingual(obj.detail, nowIso, {
            zh: `已完成 ${trigger.kind} 异常核查。`,
            en: `Completed ${trigger.kind} anomaly inspection.`,
          }),
        };
      })
    : [];

  const validated = validateBrainOutput(
    ChiefReviewOutputSchema,
    {
      triggerKind: trigger.kind,
      summary: sanitizeBilingual(parsed?.summary, nowIso, {
        zh: `已完成 ${trigger.kind} 治理复核：巡检 ${boardSnapshot.tasks.length} 项任务、${boardSnapshot.issues.length} 项告警，核心免死信源 100% 受保护。`,
        en: `Completed ${trigger.kind} review across ${boardSnapshot.tasks.length} tasks and ${boardSnapshot.issues.length} open issues with pinned immune seeds protected.`,
      }),
      dispatchedTasks,
      poolTransitions,
      smartAccountDemotions,
      bossEscalations,
      evidenceRefs,
    },
    'runChiefReview',
  );

  if (ctx.writeGate) {
    for (const dt of validated.dispatchedTasks.slice(0, 3)) {
      const cleanHandle = (dt.targetHandle || '').trim().replace(/^@+/, '').toLowerCase();
      const cleanChain = (dt.chainSlug || '').trim().toLowerCase();
      const cleanType = dt.taskType.trim().toLowerCase();
      if (dt.assignedRole === 'analyst' && !cleanHandle) continue;

      const taskKey = `${dt.assignedRole}:${cleanType}:${cleanHandle}:${cleanChain}`;
      if (
        collector.createdTaskKeys.has(taskKey) ||
        (dt.assignedRole === 'analyst' && cleanHandle && collector.createdTaskHandles.has(cleanHandle))
      ) {
        continue;
      }

      if (ctx.intelDb) {
        const dup =
          dt.assignedRole === 'analyst' && cleanHandle
            ? (ctx.intelDb
                .prepare(
                  `SELECT id FROM agent_tasks
                   WHERE status IN ('queued', 'running') AND assigned_role = 'analyst' AND LOWER(target_handle) = ?
                   LIMIT 1`,
                )
                .get(cleanHandle) as { id?: string } | undefined)
            : (ctx.intelDb
                .prepare(
                  `SELECT id FROM agent_tasks
                   WHERE status IN ('queued', 'running')
                     AND LOWER(task_type) = ? AND LOWER(target_handle) = ? AND LOWER(chain_slug) = ?
                   LIMIT 1`,
                )
                .get(cleanType, cleanHandle, cleanChain) as { id?: string } | undefined);
        if (dup?.id) {
          collector.createdTaskKeys.add(taskKey);
          if (cleanHandle) collector.createdTaskHandles.add(cleanHandle);
          continue;
        }
      }

      ctx.writeGate.createTask({
        task_type: dt.taskType,
        assigned_role: dt.assignedRole,
        target_handle: cleanHandle,
        chain_slug: cleanChain,
        priority: dt.priority,
        payload: { reason_zh: dt.reason.zh, reason_en: dt.reason.en },
        created_by: 'chief',
      });
      collector.createdTaskKeys.add(taskKey);
      if (cleanHandle) collector.createdTaskHandles.add(cleanHandle);
    }
  }

  return validated;
}
