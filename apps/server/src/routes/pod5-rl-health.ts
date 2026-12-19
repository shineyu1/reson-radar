/**
 * Stage 5 — 5-Pod Unified Health Endpoint, "Teach Once, Learn Forever" Rule Compiler &
 * Owner 1-Click Project Verdict API (`pod5-rl-health.ts`, <260L).
 * Routes (all strictly `access: 'admin'`):
 *  - GET  /api/v1/admin/rl-health
 *  - POST /api/v1/admin/teach-rule
 *  - POST /api/v1/admin/dynamic-rules/:id/toggle
 *  - POST /api/v1/admin/projects/:handle/verdict
 */

import type { DatabaseSync } from 'node:sqlite';
import { DynamicRuleRepository, type DynamicRuleKind } from '@reson/db';
import { cleanFeedbackHandle } from '../agent-loop/feedback-helpers.js';
import {
  executeOwnerProjectVerdict,
  executeTeachRuleAndRetroSweep,
} from '../agent-loop/pod5-teach-and-verdict.js';
import { runPod1SelfQaAudit } from '../agent-loop/smart-money-lifecycle.js';
import { runPod2SelfQaAudit } from '../agent-loop/pod2-qa.js';
import { runPod4SelfQaAudit } from '../delivery/pod4-push-guard.js';
import { runPod3SelfQaAudit } from '../scheduler/pod3-hygiene.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export type PodHealthStatus = 'ok' | 'warn' | 'critical';

export interface PodHealthEntry {
  id: 'pod1_catcher' | 'pod2_analyst' | 'pod3_dossier' | 'pod4_push' | 'pod5_evolution';
  name_zh: string;
  status: PodHealthStatus;
  headline_zh: string;
  metrics: Record<string, unknown>;
  issues: string[];
}

const VALID_RULE_KINDS = new Set<DynamicRuleKind>([
  'noise_pattern', 'teaser_pattern', 'actionable_pattern', 'handle_mute',
]);

export function compileOwnerRuleInstruction(
  instruction: string,
  explicitKind?: string,
  explicitPattern?: string,
): { ruleKind: DynamicRuleKind; pattern: string; description: string } {
  const text = String(instruction || '').trim();
  const rawKind = String(explicitKind || '').trim().toLowerCase() as DynamicRuleKind;
  const handleMatch = text.match(/@([A-Za-z0-9_]{2,30})/);

  let ruleKind: DynamicRuleKind;
  if (VALID_RULE_KINDS.has(rawKind)) {
    ruleKind = rawKind;
  } else if (handleMatch || /拉黑|屏蔽|静音|封禁|\bmute\b|\bban\b|\bblock\b/i.test(text)) {
    ruleKind = 'handle_mute';
  } else if (/预告|画饼|悬念|待定|\bteaser\b/i.test(text)) {
    ruleKind = 'teaser_pattern';
  } else if (/必推|重点放行|重点关注|主网|空投申领|\bactionable\b/i.test(text)) {
    ruleKind = 'actionable_pattern';
  } else {
    ruleKind = 'noise_pattern';
  }

  let pattern = String(explicitPattern || '').trim();
  if (!pattern) {
    if (ruleKind === 'handle_mute' && handleMatch?.[1]) {
      pattern = handleMatch[1].toLowerCase();
    } else {
      const quoted = text.match(/[「“"']([^」”"']{2,60})[」”"']/);
      if (quoted?.[1]) {
        pattern = quoted[1].trim();
      } else {
        const cleaned = text
          .replace(/^(?:以后|请把|把|所有|凡是|遇到)\s*/g, '')
          .replace(/(?:都|一律|直接)?(?:判噪音|当噪音|判定为噪音|拦截|过滤|设为预告|仅当预告|重点放行|必推|拉黑|屏蔽)\s*$/g, '')
          .trim();
        pattern = (cleaned || text).slice(0, 120);
      }
    }
  }
  if (ruleKind === 'handle_mute') {
    pattern = pattern.replace(/^@+/, '').trim().toLowerCase();
  }
  return { ruleKind, pattern, description: text.slice(0, 240) };
}

function buildFivePodHealthReport(appDb: DatabaseSync, intelDb: DatabaseSync, nowMs: number) {
  const p1 = runPod1SelfQaAudit(intelDb, nowMs);
  const p2 = runPod2SelfQaAudit(intelDb, nowMs);
  const p3 = runPod3SelfQaAudit(intelDb, nowMs);
  const p4 = runPod4SelfQaAudit(appDb, intelDb, nowMs);

  const since30dIso = new Date(nowMs - 30 * 86_400_000).toISOString();
  const countQuery = (sql: string, ...args: Array<string | number>): number => {
    try {
      const row = intelDb.prepare(sql).get(...args) as { cnt?: number } | undefined;
      return Number(row?.cnt || 0);
    } catch {
      return 0;
    }
  };
  const p5Metrics = {
    active_dynamic_rules: countQuery(`SELECT COUNT(*) AS cnt FROM dynamic_signal_rules WHERE enabled = 1`),
    pending_proposals: countQuery(`SELECT COUNT(*) AS cnt FROM owner_feedback WHERE target_type = 'proposal' AND status = 'pending_approval'`),
    validated_hypotheses: countQuery(`SELECT COUNT(*) AS cnt FROM project_hypotheses WHERE status = 'validated'`),
    owner_hard_feedback_30d: countQuery(`SELECT COUNT(*) AS cnt FROM owner_feedback WHERE status = 'applied' AND created_at >= ?`, since30dIso),
    skill_versions_count: countQuery(`SELECT COUNT(*) AS cnt FROM skill_versions`),
  };

  const p1Issues: string[] = [];
  if (p1.active_sa_never_scanned > 0) p1Issues.push(`有 ${p1.active_sa_never_scanned} 个重点信源尚未首轮扫描`);
  if (p1.raw_events_24h_missing_ts > 0) p1Issues.push(`近 24 小时有 ${p1.raw_events_24h_missing_ts} 条线索缺少发布时间`);
  if (p1.rootdata_social_website_leaks > 0) p1Issues.push(`有 ${p1.rootdata_social_website_leaks} 个融资项目官网误填社媒链接`);
  if (p1.duplicate_chain_slugs.length > 0) p1Issues.push(`存在重复启用的公链别名：${p1.duplicate_chain_slugs.join('、')}`);
  const p1Status: PodHealthStatus = p1.overall_status === 'pass' ? 'ok' : p1.active_sa_never_scanned >= 5 ? 'critical' : 'warn';

  const p2Issues: string[] = [];
  if (p2.pending_retranslate_count > 0) p2Issues.push(`${p2.pending_retranslate_count} 条英文线索等待自动补译`);
  if (p2.bought_gt70_s_grade_count > 0) p2Issues.push(`${p2.bought_gt70_s_grade_count} 个疑似买号项目评级过高待降级`);
  if (p2.failed_tasks_24h >= 5) p2Issues.push(`近 24 小时有 ${p2.failed_tasks_24h} 次研判任务异常`);
  if (p2.fallback_raw_24h >= 5) p2Issues.push(`近 24 小时有 ${p2.fallback_raw_24h} 条待补译英文回退`);
  const p2Status: PodHealthStatus = p2.overall_status === 'pass' ? 'ok' : p2.bought_gt70_s_grade_count > 0 ? 'critical' : 'warn';

  const p3Issues: string[] = [];
  if (p3.projects_over_milestone_cap > 0) p3Issues.push(`${p3.projects_over_milestone_cap} 个项目展示节点超过 4 个上限`);
  if (p3.semantic_duplicate_milestones > 0) p3Issues.push(`${p3.semantic_duplicate_milestones} 条重复节点待合并`);
  if (p3.stuck_observation_grade_a > 0) p3Issues.push(`${p3.stuck_observation_grade_a} 个高评级项目滞留观察池`);
  if (p3.orphan_pending_count > 0) p3Issues.push(`${p3.orphan_pending_count} 个待核验项目暂无研究任务`);
  if (p3.curated_social_or_empty_website > 0) p3Issues.push(`${p3.curated_social_or_empty_website} 个精选项目官网缺失或误填社媒链接`);
  if (p3.curated_unknown_chain > 0) p3Issues.push(`${p3.curated_unknown_chain} 个精选项目公链待归类`);
  const p3Status: PodHealthStatus = p3.overall_status === 'ok' ? 'ok' : 'warn';

  const p4Issues: string[] = [];
  if (p4.channels_with_noise_scope > 0) p4Issues.push(`${p4.channels_with_noise_scope} 个通道仍处于全站轰炸模式`);
  if (p4.sent_24h_untracked_non_s > 0) p4Issues.push(`近 24 小时外推了 ${p4.sent_24h_untracked_non_s} 条非追踪普通动态`);
  if (p4.dirty_title_leaks_24h > 0) p4Issues.push(`近 24 小时出现 ${p4.dirty_title_leaks_24h} 条脏标题`);
  if (p4.active_channels > 0 && p4.channels_with_quiet_hours === 0) p4Issues.push('已启用推送通道尚未设置夜间免打扰');
  const p4Status: PodHealthStatus = p4.overall_status === 'ok' ? 'ok' : p4.dirty_title_leaks_24h > 0 ? 'critical' : 'warn';

  const p5Issues: string[] = [];
  if (p5Metrics.pending_proposals > 0) p5Issues.push(`有 ${p5Metrics.pending_proposals} 条进化提案待你拍板`);
  const p5Status: PodHealthStatus = p5Metrics.pending_proposals > 0 ? 'warn' : 'ok';

  const pods: PodHealthEntry[] = [
    {
      id: 'pod1_catcher', name_zh: '① 捕手舱', status: p1Status,
      headline_zh: p1Issues[0] || `信源捕手运转平稳（活跃 ${p1.active_smart_accounts} 个）`,
      metrics: { ...p1 }, issues: p1Issues,
    },
    {
      id: 'pod2_analyst', name_zh: '② 研判舱', status: p2Status,
      headline_zh: p2Issues[0] || `研判与翻译质检正常（有效规则 ${p2.active_dynamic_rules_count} 条）`,
      metrics: { ...p2 }, issues: p2Issues,
    },
    {
      id: 'pod3_dossier', name_zh: '③ 档案舱', status: p3Status,
      headline_zh: p3Issues[0] || '档案与时间线干净整洁，无滞留堆积',
      metrics: p3, issues: p3Issues,
    },
    {
      id: 'pod4_push', name_zh: '④ 推送舱', status: p4Status,
      headline_zh: p4Issues[0] || `精准推送防打扰正常（活跃通道 ${p4.active_channels} 个）`,
      metrics: p4, issues: p4Issues,
    },
    {
      id: 'pod5_evolution', name_zh: '⑤ RL进化中枢', status: p5Status,
      headline_zh: p5Issues[0] || `已记住 ${p5Metrics.active_dynamic_rules} 条规则 · 验真 ${p5Metrics.validated_hypotheses} 个假设`,
      metrics: p5Metrics, issues: p5Issues,
    },
  ];

  const overallStatus: PodHealthStatus = pods.some((p) => p.status === 'critical')
    ? 'critical'
    : pods.some((p) => p.status === 'warn')
      ? 'warn'
      : 'ok';

  return { overall_status: overallStatus, generated_at: new Date(nowMs).toISOString(), pods };
}

export const pod5RlHealthRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/rl-health',
    access: 'admin',
    handler: (ctx) => ({
      data: buildFivePodHealthReport(ctx.deps.appDb, ctx.deps.intelDb, ctx.deps.nowFn()),
    }),
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/teach-rule',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ instruction?: string; rule_kind?: string; pattern?: string }>(ctx.req);
      const instruction = String(body.instruction || '').trim();
      if (!instruction && !String(body.pattern || '').trim()) {
        throw new HttpError(400, 'INVALID_INSTRUCTION', 'instruction or pattern is required');
      }
      const compiled = compileOwnerRuleInstruction(instruction || String(body.pattern || ''), body.rule_kind, body.pattern);
      if (!compiled.pattern) {
        throw new HttpError(400, 'INVALID_PATTERN', 'Could not extract a valid rule pattern from instruction');
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const actor = ctx.adminActor || 'owner';
      const result = executeTeachRuleAndRetroSweep({
        intelDb: ctx.deps.intelDb,
        governanceDir: ctx.deps.governanceDir,
        instruction,
        ruleKind: compiled.ruleKind,
        pattern: compiled.pattern,
        description: compiled.description,
        actor,
        nowIso,
      });

      return { status: 201, data: result };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/dynamic-rules/:id/toggle',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const repo = new DynamicRuleRepository(ctx.deps.intelDb);
      const existing = repo.getById(id);
      if (!existing) throw new HttpError(404, 'RULE_NOT_FOUND', `Dynamic rule not found: ${id}`);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const updated = repo.setRuleEnabled(id, !existing.enabled, nowIso)!;
      return { data: { rule: updated } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/projects/:handle/verdict',
    access: 'admin',
    handler: async (ctx) => {
      const handle = cleanFeedbackHandle(ctx.params.handle || '');
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Project handle is required');
      const body = await readJsonBody<{ verdict?: string; note?: string }>(ctx.req);
      const verdict = String(body.verdict || '').trim().toLowerCase();
      if (verdict !== 'profit' && verdict !== 'rekt' && verdict !== 'noise') {
        throw new HttpError(400, 'INVALID_VERDICT', 'verdict must be one of: profit, rekt, noise');
      }
      const exists = ctx.deps.intelDb
        .prepare(`SELECT handle FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { handle?: string } | undefined;
      if (!exists?.handle) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${handle}`);
      }
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const result = executeOwnerProjectVerdict({
        appDb: ctx.deps.appDb,
        intelDb: ctx.deps.intelDb,
        handle: exists.handle,
        verdict,
        note: body.note,
        actor: ctx.adminActor || 'owner',
        nowIso,
      });
      return { data: result };
    },
  },
];
