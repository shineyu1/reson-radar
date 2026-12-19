/**
 * Wave 12B — Proactive Inbox Builder & Chief Action Executor Helpers (`admin-proactive-chief-helpers.ts`, <230L).
 */

import type { DatabaseSync } from 'node:sqlite';
import type { OwnerChiefAction } from '@reson/brain-runtime';
import { evaluatePreTgePurityGate } from '@reson/core';
import {
  DISCOVERY_ROUTE_LABELS_ZH,
  DynamicRuleRepository,
  OwnerFeedbackRepository,
  WatchMandatesRepository,
  normalizeDiscoveryRouteKey,
} from '@reson/db';
import { classifyProjectCost } from '@reson/tools';
import {
  applySourceNoisePenalty,
  cleanFeedbackHandle,
  enqueueOwnerResearchTask,
} from '../agent-loop/feedback-helpers.js';
import { runRetroactiveCuratedPoolSweep } from '../agent-loop/pod5-teach-and-verdict.js';
import { STAKEOUT_ROUTE_LABELS_ZH } from '../agent-loop/stakeout-hypothesis-seeder.js';

export interface ChiefAppliedActionDto {
  type: string;
  level: string;
  label_zh: string;
  summary_zh: string;
  target_id: string;
  status: string;
  requires_approval: boolean;
}

const ACTION_LABELS_ZH: Readonly<Record<string, string>> = Object.freeze({
  create_watch_mandate: '新增盯防契约',
  cancel_watch_mandate: '取消盯防契约',
  add_dynamic_rule: '新增动态规则',
  research_project: '入队深度研判',
  demote_source: '降权信源',
  rollback_action: '撤回最近操作',
  inspect_status: '系统巡检',
  inspect_errors: '异常巡检',
  answer_only: '参谋回复',
});

export function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw || '')) as T; } catch { return fallback; }
}

function splitPrepSteps(howToPlayZh: string, oneLinerZh: string): string[] {
  const raw = String(howToPlayZh || '').trim();
  if (!raw) return oneLinerZh ? [oneLinerZh.slice(0, 72)] : [];
  const pieces = raw
    .split(/(?:\r?\n+|(?:\s|^)\d+[.、)）]\s*|[；;]+|(?<=。)\s*)/)
    .map((s) => s.replace(/^[\d.、)）•·\-\s]+/, '').trim())
    .filter((s) => s.length >= 6);
  return (pieces.length > 0 ? pieces : [raw]).slice(0, 3).map((s) => (s.length > 150 ? `${s.slice(0, 149)}…` : s));
}

export function buildProactiveActionCards(db: DatabaseSync, nowMs: number, nowIso: string): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const cards: Array<Record<string, unknown>> = [];

  const pushCard = (
    kind: 'urgent_window' | 'discourse_resonance' | 'fresh_alpha',
    r: Record<string, unknown>,
    extra: { windowBadge?: string | null; headline?: string; scoutCount?: number | null } = {},
  ) => {
    const h = String(r.handle || '').toLowerCase();
    if (!h || seen.has(h) || cards.length >= 12) return;
    const purity = evaluatePreTgePurityGate({
      handle: h,
      tokenStatus: String(r.token_status || 'pre_tge'),
      campaignGen: String(r.campaign_gen || 'genesis_s1'),
      poolTier: String(r.pool_tier || 'featured'),
      followers: Number(r.current_followers ?? 0) || null,
      isOldProtocolWhitelist: Number(r.is_old_protocol_whitelist || 0) === 1,
      oneLinerZh: String(r.one_liner_zh || ''),
      riskNoteZh: String(r.risk_note_zh || ''),
    });
    if (!purity.allowInMainDiscover) return;

    seen.add(h);
    const costDisplay = classifyProjectCost({
      costBreakdown: safeJsonParse<Record<string, unknown>>(r.cost_breakdown_json, {}),
      howToPlayZh: String(r.how_to_play_zh || ''),
      riskNoteZh: String(r.risk_note_zh || ''),
      oneLinerZh: String(r.one_liner_zh || ''),
      stage: String(r.stage || ''),
      poolTier: String(r.pool_tier || ''),
    });
    const endSummary = safeJsonParse<Record<string, unknown>>(r.endorsement_summary_json, {});
    cards.push({
      id: `${kind}:${h}`,
      kind,
      handle: String(r.handle),
      display_name: String(r.display_name || r.handle),
      avatar_url: String(r.avatar_url || '') || null,
      grade: String(r.grade || 'A').toUpperCase(),
      signal_score: Number(r.signal_score ?? 0) || null,
      chain_slug: String(r.chain_slug || '') || null,
      chain_label: String(r.chain_label || r.chain_slug || '待公布'),
      cost_label_zh: costDisplay.badge_zh || costDisplay.headline_zh || '待公布',
      window_badge_zh: extra.windowBadge ?? null,
      headline_zh: extra.headline || String(r.one_liner_zh || ''),
      prep_steps_zh: splitPrepSteps(String(r.how_to_play_zh || ''), String(r.one_liner_zh || '')),
      website_url: String(r.website_url || '') || null,
      is_tracked: String(r.pool_tier || '') === 'tracked',
      scout_count: extra.scoutCount ?? (Number(endSummary.total || 0) || null),
      created_at: String(r.updated_at || r.created_at || ''),
    });
  };

  const in48hIso = new Date(nowMs + 48 * 3_600_000).toISOString();
  try {
    const urgentRows = db.prepare(
      `SELECT p.*, m.stage_name_zh, m.ends_at, m.starts_at
       FROM project_milestones m INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
       WHERE p.pool_tier IN ('featured', 'tracked')
         AND LOWER(COALESCE(p.token_status, 'pre_tge')) IN ('pre_tge', 'new_sub_token')
         AND LOWER(COALESCE(m.status, '')) IN ('live', 'ongoing', 'upcoming')
         AND COALESCE(NULLIF(m.ends_at, ''), NULLIF(m.starts_at, '')) BETWEEN ? AND ?
       ORDER BY COALESCE(NULLIF(m.ends_at, ''), NULLIF(m.starts_at, '')) ASC LIMIT 4`,
    ).all(nowIso, in48hIso) as Array<Record<string, unknown>>;
    for (const r of urgentRows) {
      const dlMs = Date.parse(String(r.ends_at || r.starts_at || ''));
      const hrs = Number.isFinite(dlMs) ? Math.max(1, Math.round((dlMs - nowMs) / 3_600_000)) : 24;
      pushCard('urgent_window', r, { windowBadge: `${hrs}h 内截止 · ${String(r.stage_name_zh || '窗口临近')}` });
    }
  } catch { /* minimal fixture */ }

  try {
    const discRows = db.prepare(
      `SELECT p.*, h.hypothesis_text_zh
       FROM project_hypotheses h INNER JOIN projects p ON LOWER(p.handle) = LOWER(h.project_handle)
       WHERE h.source_route = 'scout_discourse_resonance' AND h.status IN ('proposed', 'active')
         AND p.pool_tier IN ('featured', 'tracked', 'observation')
       ORDER BY p.signal_score DESC, h.updated_at DESC LIMIT 4`,
    ).all() as Array<Record<string, unknown>>;
    for (const r of discRows) {
      pushCard('discourse_resonance', r, {
        windowBadge: '跨圈言论共振',
        headline: String(r.one_liner_zh || r.hypothesis_text_zh || ''),
      });
    }
  } catch { /* minimal fixture */ }

  try {
    const freshRows = db.prepare(
      `SELECT * FROM projects
       WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
         AND LOWER(COALESCE(token_status, 'pre_tge')) IN ('pre_tge', 'new_sub_token')
       ORDER BY signal_score DESC, first_seen_at DESC LIMIT 16`,
    ).all() as Array<Record<string, unknown>>;
    for (const r of freshRows) pushCard('fresh_alpha', r);
  } catch { /* minimal fixture */ }

  return cards;
}

export function listActiveDiscourseHypotheses(db: DatabaseSync): Array<Record<string, string>> {
  try {
    const rows = db.prepare(
      `SELECT id, project_handle, source_route, hypothesis_text_zh, validation_criteria_zh,
              status, expires_at, updated_at, created_at
       FROM project_hypotheses WHERE status IN ('proposed', 'active')
       ORDER BY CASE WHEN source_route = 'scout_discourse_resonance' THEN 0 ELSE 1 END,
                updated_at DESC, created_at DESC LIMIT 20`,
    ).all() as Array<Record<string, string>>;
    return rows.map((h) => {
      const route = String(h.source_route || 'unknown');
      const canon = normalizeDiscoveryRouteKey(route);
      return {
        id: String(h.id), project_handle: String(h.project_handle), source_route: route,
        route_label_zh: STAKEOUT_ROUTE_LABELS_ZH[route] || DISCOVERY_ROUTE_LABELS_ZH[canon] || route,
        hypothesis_text_zh: String(h.hypothesis_text_zh || ''), validation_criteria_zh: String(h.validation_criteria_zh || ''),
        status: String(h.status || 'active'), expires_at: String(h.expires_at || ''),
        updated_at: String(h.updated_at || h.created_at || ''),
      };
    });
  } catch { return []; }
}

export function executeChiefCommandAction(
  deps: {
    db: DatabaseSync;
    feedbackRepo: OwnerFeedbackRepository;
    ruleRepo: DynamicRuleRepository;
    mandateRepo: WatchMandatesRepository;
    actor: string;
    rawMessage: string;
    nowMs: number;
    nowIso: string;
  },
  act: OwnerChiefAction,
): { applied?: ChiefAppliedActionDto; note?: string; feedbackId?: string } {
  const { db, feedbackRepo, ruleRepo, mandateRepo, actor, rawMessage, nowMs, nowIso } = deps;
  const label = ACTION_LABELS_ZH[act.type] || act.type;

  if (act.level === 'L2' || act.requiresApproval) {
    const fb = feedbackRepo.create({
      targetType: 'proposal', targetId: act.handle || act.chainSlug || act.policyKey || act.type,
      projectHandle: act.handle || '', feedbackKind: 'instruction', noteText: rawMessage.slice(0, 200),
      appliedAction: { ...act }, status: 'pending_approval', nowIso,
    });
    const summary = `L2 提案待审批：${act.reasonZh}`;
    return { feedbackId: fb.id, note: summary, applied: { type: act.type, level: 'L2', label_zh: label, summary_zh: summary, target_id: fb.id, status: 'pending_approval', requires_approval: true } };
  }

  if (act.type === 'create_watch_mandate') {
    const ttlDays = act.mandateKind === 'topic_rescope' ? 3 : 30;
    const { record } = mandateRepo.upsertMandate({
      mandateKind: act.mandateKind || 'spinoff_watch', targetHandle: act.handle || '',
      chainSlug: act.chainSlug || '', patternText: act.pattern || '',
      instructionZh: act.instructionZh || rawMessage.slice(0, 240), priority: 95,
      expiresAt: new Date(nowMs + ttlDays * 86_400_000).toISOString(), createdBy: actor, nowIso,
    });
    const summary = `已写入 L4 盯防契约 ${record.id}（${record.instruction_zh}）`;
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: record.id, status: 'applied', requires_approval: false } };
  }

  if (act.type === 'cancel_watch_mandate') {
    let n = 0;
    const targetId = act.targetId || act.handle || '';
    if (act.targetId && mandateRepo.cancelMandate(act.targetId, nowIso)) n = 1;
    else if (act.handle) n = mandateRepo.cancelByTargetHandle(act.handle, nowIso);
    const summary = n > 0 ? `已取消 ${n} 条盯防契约（${targetId}）` : `未找到生效中的盯防契约（${targetId || '未指定'}）`;
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: targetId, status: n > 0 ? 'applied' : 'noop', requires_approval: false } };
  }

  if (act.type === 'add_dynamic_rule' && act.pattern && act.ruleKind) {
    const rule = ruleRepo.createRule({ ruleKind: act.ruleKind, pattern: act.pattern, description: act.reasonZh, createdBy: actor, nowIso });
    const demoted = runRetroactiveCuratedPoolSweep(db, act.ruleKind, act.pattern, nowIso);
    const sweepNote = demoted.length > 0 ? `，同步清理 ${demoted.length} 个精选项目` : '';
    const summary = `动态规则已生效 ${rule.id}（${rule.rule_kind}: ${rule.pattern}${sweepNote}）`;
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: rule.id, status: 'applied', requires_approval: false } };
  }

  if (act.type === 'research_project' && act.handle) {
    const clean = cleanFeedbackHandle(act.handle);
    const taskId = enqueueOwnerResearchTask(db, clean, act.reasonZh, nowIso);
    const summary = `已入队高优深研任务 ${taskId}（@${clean}）`;
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: taskId, status: 'applied', requires_approval: false } };
  }

  if (act.type === 'demote_source' && act.handle) {
    const h = cleanFeedbackHandle(act.handle);
    const acct = db.prepare(`SELECT pinned_immune FROM smart_accounts WHERE LOWER(handle) = ?`).get(h) as { pinned_immune?: number } | undefined;
    if (Number(acct?.pinned_immune || 0) === 1) {
      const summary = `@${h} 为核心免死信源，受保护不可降权`;
      return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: h, status: 'blocked', requires_approval: false } };
    }
    applySourceNoisePenalty(db, [h], nowIso);
    db.prepare(`UPDATE smart_accounts SET status = 'probation', demoted_at = ?, demote_reason = ?, updated_at = ? WHERE LOWER(handle) = ? AND pinned_immune = 0`).run(nowIso, act.reasonZh, nowIso, h);
    const summary = `信源 @${h} 已记噪音罚分并降权观察`;
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: h, status: 'applied', requires_approval: false } };
  }

  if (act.type === 'rollback_action') {
    const latestRule = ruleRepo.listActiveRules()[0];
    const latestMandate = mandateRepo.listMandates({ status: 'active', limit: 1 })[0];
    let summary = '未找到可撤回的最近动态规则或盯防契约';
    let targetId = '';
    if (latestRule && (!latestMandate || latestRule.created_at >= latestMandate.created_at)) {
      ruleRepo.disableRule(latestRule.id, nowIso);
      targetId = latestRule.id;
      summary = `已停用最近动态规则 ${latestRule.id}（${latestRule.pattern}）`;
    } else if (latestMandate) {
      mandateRepo.cancelMandate(latestMandate.id, nowIso);
      targetId = latestMandate.id;
      summary = `已取消最近盯防契约 ${latestMandate.id}`;
    }
    return { note: summary, applied: { type: act.type, level: 'L1', label_zh: label, summary_zh: summary, target_id: targetId, status: targetId ? 'applied' : 'noop', requires_approval: false } };
  }

  return {};
}
