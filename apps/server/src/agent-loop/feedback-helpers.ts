/**
 * Wave 7 Phase A: Pure DB/Domain Helpers for Owner Feedback Self-Evolution Engine.
 * Strictly HTTP/router-free; shared by `feedback-engine.ts`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { OwnerChiefSystemSnapshot } from '@reson/brain-runtime';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import {
  RlLoopRepository,
  type AgentGoalRepository,
  type AgentPolicyRepository,
  type DynamicRuleRepository,
  type OwnerFeedbackRecord,
  type OwnerFeedbackRepository,
  type SignalPoolRecord,
  type SignalPoolRepository,
} from '@reson/db';

export function cleanFeedbackHandle(raw?: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function resolveSignalOrHandle(
  intelDb: DatabaseSync,
  signalRepo: SignalPoolRepository,
  ref: string
): { signal: SignalPoolRecord | null; handle: string } {
  const cleanRef = String(ref || '').trim();
  if (!cleanRef) return { signal: null, handle: '' };
  if (cleanRef.startsWith('h:')) {
    return { signal: null, handle: cleanFeedbackHandle(cleanRef.slice(2)) };
  }
  const exact = signalRepo.getById(cleanRef);
  if (exact) return { signal: exact, handle: cleanFeedbackHandle(exact.project_handle) };
  const prefixRow = intelDb
    .prepare(`SELECT id FROM signal_pool WHERE id LIKE ? ORDER BY created_at DESC LIMIT 1`)
    .get(`${cleanRef}%`) as { id?: string } | undefined;
  if (prefixRow?.id) {
    const sig = signalRepo.getById(prefixRow.id);
    if (sig) return { signal: sig, handle: cleanFeedbackHandle(sig.project_handle) };
  }
  return { signal: null, handle: cleanFeedbackHandle(cleanRef) };
}

export function collectAssociatedSources(intelDb: DatabaseSync, handle: string, authorHandle?: string): string[] {
  const set = new Set<string>();
  if (authorHandle) set.add(cleanFeedbackHandle(authorHandle));
  if (handle) {
    const rows = intelDb
      .prepare(`SELECT DISTINCT LOWER(entity_handle) AS h FROM endorsement_edges WHERE LOWER(target_handle) = ? LIMIT 25`)
      .all(handle) as Array<{ h?: string }>;
    for (const r of rows) {
      if (r.h) set.add(cleanFeedbackHandle(r.h));
    }
  }
  return Array.from(set).filter(Boolean);
}

export function applySourceGoodBoost(intelDb: DatabaseSync, sources: string[], nowIso: string): number {
  let updated = 0;
  const stmt = intelDb.prepare(`
    UPDATE compounding_source_scores
    SET early_hits = early_hits + 1, sample_count = sample_count + 1, computed_at = ?
    WHERE LOWER(handle) = ?
  `);
  const acctStmt = intelDb.prepare(`
    UPDATE smart_accounts
    SET hit_count = hit_count + 1, updated_at = ?
    WHERE LOWER(handle) = ?
  `);
  for (const s of sources) {
    const r1 = stmt.run(nowIso, s);
    const r2 = acctStmt.run(nowIso, s);
    if (Number(r1.changes || 0) > 0 || Number(r2.changes || 0) > 0) updated += 1;
  }
  return updated;
}

export function applySourceNoisePenalty(intelDb: DatabaseSync, sources: string[], nowIso: string): number {
  let penalized = 0;
  const scoreStmt = intelDb.prepare(`
    UPDATE compounding_source_scores
    SET sample_count = sample_count + 1,
        noise_ratio = MIN(1.0, (noise_ratio * sample_count + 1.0) / (sample_count + 1.0)),
        computed_at = ?
    WHERE LOWER(handle) = ? AND pinned_immune = 0
  `);
  const acctStmt = intelDb.prepare(`
    UPDATE smart_accounts
    SET noise_count = noise_count + 1, updated_at = ?
    WHERE LOWER(handle) = ? AND pinned_immune = 0
  `);
  for (const s of sources) {
    const r1 = scoreStmt.run(nowIso, s);
    const r2 = acctStmt.run(nowIso, s);
    if (Number(r1.changes || 0) > 0 || Number(r2.changes || 0) > 0) penalized += 1;
  }
  return penalized;
}

export function buildOwnerSystemSnapshot(deps: {
  intelDb: DatabaseSync;
  signalRepo: SignalPoolRepository;
  feedbackRepo: OwnerFeedbackRepository;
  ruleRepo: DynamicRuleRepository;
  goalRepo: AgentGoalRepository;
}): OwnerChiefSystemSnapshot {
  const openErrs = deps.intelDb
    .prepare(`SELECT id, category, project_handle, title FROM agent_issues WHERE status = 'open' ORDER BY created_at DESC LIMIT 5`)
    .all() as Array<{ id: string; category: string; project_handle: string; title: string }>;
  const openCountRow = deps.intelDb.prepare(`SELECT COUNT(*) AS cnt FROM agent_issues WHERE status = 'open'`).get() as { cnt?: number };
  const openErrorCount = Number(openCountRow?.cnt || 0);
  const recentSignals = deps.signalRepo.list({ limit: 5 }).map((s) => ({
    id: s.id,
    handle: s.project_handle,
    certainty: s.certainty,
    poolStatus: s.pool_status,
    summaryZh: s.summary_zh.slice(0, 120),
  }));
  const recentFeedback = deps.feedbackRepo.listRecent(5).map((f) => ({
    kind: f.feedback_kind,
    handle: f.project_handle,
    note: f.note_text.slice(0, 100),
  }));
  const topProjects = (deps.intelDb
    .prepare(`SELECT handle, grade, chain_slug, one_liner_zh FROM projects WHERE pool_tier IN ('tracked','featured') ORDER BY signal_score DESC LIMIT 5`)
    .all() as Array<{ handle: string; grade: string; chain_slug: string; one_liner_zh: string }>).map((p) => ({
    handle: p.handle,
    grade: p.grade,
    chain: p.chain_slug,
    oneLinerZh: String(p.one_liner_zh || '').slice(0, 100),
  }));
  return {
    healthy: openErrorCount === 0,
    openErrorCount,
    recentErrors: openErrs.map((e) => ({ id: e.id, category: e.category, handle: e.project_handle, title: e.title })),
    recentSignals,
    recentFeedback,
    activeDynamicRuleCount: deps.ruleRepo.listActiveRules().length,
    scheduledGoalCount: deps.goalRepo.getStats().scheduled,
    topProjects,
  };
}

export function enqueueOwnerResearchTask(intelDb: DatabaseSync, handle: string, reasonZh: string, nowIso: string): string {
  const existing = intelDb
    .prepare(`SELECT id FROM agent_tasks WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst' AND status IN ('queued','running') LIMIT 1`)
    .get(handle) as { id?: string } | undefined;
  if (existing?.id) return existing.id;
  const taskId = `task_own_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  intelDb.prepare(`
    INSERT INTO agent_tasks (
      id, task_type, assigned_role, target_handle, status, priority,
      max_steps, timeout_ms, payload_json, created_by, created_at
    ) VALUES (?, 'owner_chat_research', 'analyst', ?, 'queued', 92, ?, ?, ?, 'owner_chat', ?)
  `).run(taskId, handle, AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify({ reason: reasonZh }), nowIso);
  return taskId;
}

export function executeApprovedL2Proposal(
  deps: { appDb: DatabaseSync; intelDb: DatabaseSync; policyRepo: AgentPolicyRepository; feedbackRepo: OwnerFeedbackRepository },
  fb: OwnerFeedbackRecord,
  nowIso: string
): string {
  const act = fb.applied_action as Record<string, unknown>;
  const actionType = String(act.type || '');
  let summary = `已批准执行 ${actionType || fb.id}`;

  if (actionType === 'update_policy') {
    const key = String(act.policyKey || 'owner_policy_update').trim();
    deps.policyRepo.setPolicy(key, act.policyValue ?? true, 'owner', nowIso);
    summary = `已更新策略 ${key}`;
  } else if (actionType === 'toggle_chain_patrol') {
    const slug = String(act.chainSlug || '').trim().toLowerCase();
    const nextStatus = act.enabled === false ? 'paused' : 'active';
    if (slug) {
      deps.intelDb.prepare(`UPDATE chain_rosters SET status = ?, updated_at = ? WHERE LOWER(slug) = ?`).run(nextStatus, nowIso, slug);
      summary = `已将公链 ${slug} 巡逻状态切换为 ${nextStatus}`;
    }
  } else if (actionType === 'promote_win') {
    const handle = cleanFeedbackHandle(String(act.handle || fb.project_handle || ''));
    if (handle) {
      const winId = `win_${handle}_${Date.now().toString(36)}`;
      const proj = deps.intelDb
        .prepare(`SELECT first_seen_at, first_seen_followers, one_liner_zh, one_liner_en FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { first_seen_at?: string; first_seen_followers?: number; one_liner_zh?: string; one_liner_en?: string } | undefined;
      deps.appDb.prepare(`
        INSERT OR IGNORE INTO official_wins (
          win_id, project_handle, first_seen_at, first_seen_followers,
          case_summary_zh, case_summary_en, status, published_by, published_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'published', 'owner', ?, ?)
      `).run(
        winId, handle, proj?.first_seen_at || nowIso, proj?.first_seen_followers ?? null,
        proj?.one_liner_zh || `Owner 批准收录 @${handle}`, proj?.one_liner_en || `Owner approved @${handle}`, nowIso, nowIso
      );
      deps.appDb.prepare(`UPDATE win_candidate_leads SET review_status = 'approved', updated_at = ? WHERE LOWER(project_handle) = ? AND review_status = 'pending'`).run(nowIso, handle);
      summary = `已将 @${handle} 收录至历史战绩`;
    }
  } else if (actionType === 'upgrade_chain_heat') {
    const slug = String(act.chainSlug || act.target_key || '').trim().toLowerCase();
    if (slug) {
      deps.intelDb
        .prepare(`UPDATE chain_rosters SET heat_tier = 'hot', patrol_interval_hours = 6, updated_at = ? WHERE LOWER(slug) = LOWER(?)`)
        .run(nowIso, slug);
      summary = `已将公链「${slug}」升级为热链（6 小时高频巡查）`;
    }
  } else if (actionType === 'promote_hunter_s') {
    const handle = cleanFeedbackHandle(String(act.handle || act.target_key || fb.project_handle || ''));
    if (handle) {
      deps.intelDb
        .prepare(`UPDATE smart_accounts SET tier = 'S', weight = MAX(weight, 85), updated_at = ? WHERE LOWER(handle) = LOWER(?)`)
        .run(nowIso, handle);
      summary = `已将信源 @${handle} 晋升为 S 级高权信源（权重 ≥ 85）`;
    }
  } else if (actionType === 'abandon_hypothesis') {
    const hypId = String(act.hypothesis_id || act.targetId || '').trim();
    if (hypId) {
      new RlLoopRepository(deps.intelDb).transitionHypothesis(hypId, 'abandoned', {
        outcomeNoteZh: '站长批准止损归档',
        nowIso,
      });
      summary = `已将假设 ${hypId} 标记为止损淘汰`;
    }
  } else if (actionType === 'propose_skill_patch') {
    deps.policyRepo.setPolicy(`approved_skill_proposal:${fb.id}`, { ...act, approved_at: nowIso }, 'owner', nowIso);
    summary = `已批准技能补丁提案 ${fb.id}（已登记待治理落盘）`;
  }

  deps.feedbackRepo.updateStatus(fb.id, 'applied', { appliedAction: { ...act, approved_at: nowIso }, nowIso });
  return summary;
}
