/**
 * Stage 5 — Cross-Pod RL Credit Assignment Engine (`rl-cross-pod-credit.ts`, <220L).
 * Propagates a single high-conviction Owner / Crowd-Consensus outcome (`profit` / `useful` / `noise` / `rekt`)
 * simultaneously across Pod 1 (Catcher source scores), Pod 3 (Hypotheses & Official Wins funnel),
 * and Pod 4 (DDL reminder silence & reversible L1 `handle_mute` rule).
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  DynamicRuleRepository,
  OwnerFeedbackRepository,
  ProjectTransitionRepository,
  RlLoopRepository,
} from '@reson/db';
import {
  applySourceGoodBoost,
  applySourceNoisePenalty,
  cleanFeedbackHandle,
  collectAssociatedSources,
} from './feedback-helpers.js';

export type CanonicalCreditVerdict = 'profit' | 'useful' | 'noise' | 'rekt';

export interface CrossPodCreditInput {
  appDb?: DatabaseSync | null;
  intelDb: DatabaseSync;
  userId?: string;
  handle: string;
  verdict: string;
  note?: string;
  actor?: string;
  feedbackId?: string;
  nowIso?: string;
}

export interface CrossPodCreditSummary {
  verdict: CanonicalCreditVerdict | null;
  boosted_sources: string[];
  penalized_sources: string[];
  hypothesis_status: 'validated' | 'rejected' | null;
  pool_tier: string | null;
  auto_rule_id: string | null;
  negative_exemplar_written: boolean;
  win_lead_created: boolean;
  push_silenced: boolean;
  summary_zh: string;
}

export function normalizeCreditVerdict(raw: string): CanonicalCreditVerdict | null {
  const v = String(raw || '').trim().toLowerCase();
  if (v === 'profit') return 'profit';
  if (v === 'useful' || v === 'good') return 'useful';
  if (v === 'rekt' || v === 'ended_rug') return 'rekt';
  if (v === 'noise' || v === 'useless' || v === 'not_useful' || v === 'ended_sold_out' || v === 'ended_expired') {
    return 'noise';
  }
  return null;
}

function listNonImmuneSources(intelDb: DatabaseSync, sources: string[]): string[] {
  if (sources.length === 0) return [];
  const immune = new Set<string>();
  try {
    const placeholders = sources.map(() => '?').join(',');
    const rows = intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE LOWER(handle) IN (${placeholders}) AND pinned_immune = 1`)
      .all(...sources) as Array<{ h?: string }>;
    for (const r of rows) if (r.h) immune.add(r.h);
  } catch { /* ignore minimal schema */ }
  return sources.filter((s) => !immune.has(s));
}

function writePod2NegativeExemplar(
  intelDb: DatabaseSync,
  entry: {
    handle: string;
    verdict: 'rekt' | 'noise';
    note: string;
    one_liner_zh: string;
    chain_slug: string;
    actor: string;
    created_at: string;
  },
): boolean {
  try {
    const existingRow = intelDb
      .prepare(`SELECT value_json FROM agent_policies WHERE key = 'pod2_negative_exemplars' LIMIT 1`)
      .get() as { value_json?: string } | undefined;
    let list: Array<Record<string, unknown>> = [];
    if (existingRow?.value_json) {
      const parsed = JSON.parse(existingRow.value_json) as unknown;
      if (Array.isArray(parsed)) list = parsed as Array<Record<string, unknown>>;
    }
    const filtered = list.filter((item) => String(item.handle || '').toLowerCase() !== entry.handle);
    filtered.unshift(entry);
    const trimmed = filtered.slice(0, 40);
    intelDb
      .prepare(
        `INSERT INTO agent_policies (key, value_json, updated_by, updated_at)
         VALUES ('pod2_negative_exemplars', ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(JSON.stringify(trimmed), entry.actor, entry.created_at);
    return true;
  } catch {
    return false;
  }
}

export function applyCrossPodOutcomeCredit(input: CrossPodCreditInput): CrossPodCreditSummary {
  const verdict = normalizeCreditVerdict(input.verdict);
  const empty: CrossPodCreditSummary = {
    verdict,
    boosted_sources: [],
    penalized_sources: [],
    hypothesis_status: null,
    pool_tier: null,
    auto_rule_id: null,
    negative_exemplar_written: false,
    win_lead_created: false,
    push_silenced: false,
    summary_zh: '',
  };
  const handle = cleanFeedbackHandle(input.handle);
  if (!verdict || !handle) return empty;

  const nowIso = input.nowIso || new Date().toISOString();
  const actor = String(input.actor || 'owner').trim() || 'owner';
  const note = String(input.note || '').trim();

  // 1. Pod 1 (Catcher): source boost (+2 on profit, +1 on useful) or penalty (respecting pinned_immune = 1)
  let firstDiscoverer = '';
  let currentPoolTier = '';
  let oneLinerZh = '';
  let chainSlug = '';
  try {
    const proj = input.intelDb
      .prepare(
        `SELECT first_discoverer, COALESCE(pool_tier, '') AS pool_tier,
                COALESCE(one_liner_zh, '') AS one_liner_zh, COALESCE(chain_slug, '') AS chain_slug
         FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(handle) as { first_discoverer?: string; pool_tier?: string; one_liner_zh?: string; chain_slug?: string } | undefined;
    firstDiscoverer = String(proj?.first_discoverer || '').trim();
    currentPoolTier = String(proj?.pool_tier || '').trim().toLowerCase();
    oneLinerZh = String(proj?.one_liner_zh || '').trim();
    chainSlug = String(proj?.chain_slug || '').trim();
  } catch { /* ignore */ }
  let nextPoolTier: string | null = currentPoolTier || null;

  const sources = collectAssociatedSources(input.intelDb, handle, firstDiscoverer);
  const boostedSources: string[] = [];
  const penalizedSources: string[] = [];
  if (sources.length > 0) {
    if (verdict === 'profit') {
      applySourceGoodBoost(input.intelDb, sources, nowIso);
      applySourceGoodBoost(input.intelDb, sources, nowIso);
      boostedSources.push(...sources);
    } else if (verdict === 'useful') {
      applySourceGoodBoost(input.intelDb, sources, nowIso);
      boostedSources.push(...sources);
    } else {
      const nonImmune = listNonImmuneSources(input.intelDb, sources);
      applySourceNoisePenalty(input.intelDb, sources, nowIso);
      penalizedSources.push(...nonImmune);
    }
  }

  // 2. Pod 3 (Dossier / Hypotheses + Official Wins funnel)
  let hypothesisStatus: 'validated' | 'rejected' | null = null;
  let winLeadCreated = false;
  try {
    const rlRepo = new RlLoopRepository(input.intelDb);
    const openHyps = input.intelDb
      .prepare(`SELECT id FROM project_hypotheses WHERE LOWER(project_handle) = ? AND status IN ('proposed', 'active')`)
      .all(handle) as Array<{ id: string }>;
    const targetStatus: 'validated' | 'rejected' = verdict === 'profit' || verdict === 'useful' ? 'validated' : 'rejected';
    const rewardScore = verdict === 'profit' ? 60 : verdict === 'useful' ? 25 : verdict === 'noise' ? -25 : -50;
    const outcomeNoteZh =
      verdict === 'profit'
        ? '老板真实反馈：已赚 (+60)'
        : verdict === 'useful'
          ? '老板反馈：有价值 (+25)'
          : verdict === 'noise'
            ? '老板反馈：噪音 (-25)'
            : '老板真实反馈：反撸/假盘 (-50)';
    for (const h of openHyps) {
      rlRepo.transitionHypothesis(h.id, targetStatus, { rewardScore, outcomeNoteZh, nowIso });
      hypothesisStatus = targetStatus;
    }
  } catch { /* ignore minimal schema */ }

  if (verdict === 'profit' && input.appDb) {
    try {
      const existingLead = input.appDb
        .prepare(`SELECT id FROM win_candidate_leads WHERE LOWER(project_handle) = ? LIMIT 1`)
        .get(handle) as { id?: number } | undefined;
      if (!existingLead?.id) {
        input.appDb
          .prepare(
            `INSERT INTO win_candidate_leads (
              project_handle, lead_tweet_id, author_handle, author_tier, tweet_text,
              lead_confidence, review_status, review_note, created_at, updated_at
            ) VALUES (?, ?, ?, 'owner', ?, 95, 'pending', ?, ?, ?)`,
          )
          .run(
            handle,
            `owner_profit_${handle}`,
            actor,
            note || `老板真实反馈 @${handle} 已赚`,
            '跨舱 RL 自动收录（老板已赚确认）',
            nowIso,
            nowIso,
          );
        winLeadCreated = true;
      }
    } catch { /* ignore if table absent */ }
  }

  // 3. Pod 2/3/4 on rekt/noise: reversible pool demotion (NEVER delete) + Pod 2 negative exemplar + silence reminders + L1 mute
  let pushSilenced = false;
  let autoRuleId: string | null = null;
  let negativeExemplarWritten = false;
  if (verdict === 'noise' || verdict === 'rekt') {
    if (
      currentPoolTier === 'featured' ||
      currentPoolTier === 'tracked' ||
      (verdict === 'rekt' && currentPoolTier === 'observation')
    ) {
      const reasonZh =
        verdict === 'rekt'
          ? '站长标记反撸/假盘，已移出精选池（7日内可撤回）'
          : '站长判定噪音，已移出精选池（7日内可撤回）';
      const reasonEn =
        verdict === 'rekt'
          ? 'Owner marked rekt/scam; demoted from curated pool (reversible within 7d)'
          : 'Owner marked noise; demoted from curated pool (reversible within 7d)';
      try {
        input.intelDb
          .prepare(
            `UPDATE projects
             SET pool_tier = 'dropped',
                 grade = CASE WHEN ? = 'rekt' THEN 'REJECT' ELSE grade END,
                 pool_reason_zh = ?,
                 pool_reason_en = ?,
                 updated_at = ?
             WHERE LOWER(handle) = ?`,
          )
          .run(verdict, reasonZh, reasonEn, nowIso, handle);
        nextPoolTier = 'dropped';
      } catch {
        try {
          input.intelDb
            .prepare(`UPDATE projects SET pool_tier = 'dropped', updated_at = ? WHERE LOWER(handle) = ?`)
            .run(nowIso, handle);
          nextPoolTier = 'dropped';
        } catch { /* ignore */ }
      }
      try {
        new ProjectTransitionRepository(input.intelDb).record({
          projectHandle: handle,
          transitionType: 'pool_demotion',
          fromValue: currentPoolTier,
          toValue: 'dropped',
          reasonZh,
          reasonEn,
          actor: `owner_verdict_${verdict}`,
          createdAt: nowIso,
        });
      } catch { /* ignore minimal schema */ }
    }

    negativeExemplarWritten = writePod2NegativeExemplar(input.intelDb, {
      handle,
      verdict,
      note: note || (verdict === 'rekt' ? '站长标记反撸/假盘' : '站长判定噪音'),
      one_liner_zh: oneLinerZh.slice(0, 200),
      chain_slug: chainSlug,
      actor,
      created_at: nowIso,
    });

    if (input.appDb) {
      try {
        const res = input.userId
          ? input.appDb
              .prepare(`UPDATE user_project_states SET stop_ddl_reminders = 1, updated_at = ? WHERE user_id = ? AND LOWER(project_handle) = ?`)
              .run(nowIso, input.userId, handle)
          : input.appDb
              .prepare(`UPDATE user_project_states SET stop_ddl_reminders = 1, updated_at = ? WHERE LOWER(project_handle) = ?`)
              .run(nowIso, handle);
        pushSilenced = Number(res.changes || 0) > 0;
      } catch { /* ignore */ }
    }

    try {
      const noiseCntRow = input.intelDb
        .prepare(`SELECT COUNT(*) AS cnt FROM owner_feedback WHERE LOWER(project_handle) = ? AND feedback_kind = 'noise' AND status = 'applied'`)
        .get(handle) as { cnt?: number } | undefined;
      const noiseCount = Number(noiseCntRow?.cnt || 0);
      if (verdict === 'rekt' || noiseCount >= 2) {
        const existingMute = input.intelDb
          .prepare(`SELECT id FROM dynamic_signal_rules WHERE rule_kind = 'handle_mute' AND LOWER(pattern) = ? AND enabled = 1 LIMIT 1`)
          .get(handle) as { id?: string } | undefined;
        if (!existingMute?.id) {
          const rule = new DynamicRuleRepository(input.intelDb).createRule({
            ruleKind: 'handle_mute',
            pattern: handle,
            description: verdict === 'rekt' ? '老板标记反撸/假盘，自动静音屏蔽' : '累计噪音反馈 ≥ 2 次，自动静音屏蔽',
            sourceFeedbackId: input.feedbackId || '',
            createdBy: actor,
            nowIso,
          });
          autoRuleId = rule.id;
          if (input.feedbackId) {
            new OwnerFeedbackRepository(input.intelDb).updateStatus(input.feedbackId, 'applied', {
              rollbackRef: rule.id,
              nowIso,
            });
          }
        } else {
          autoRuleId = existingMute.id;
        }
      }
    } catch { /* ignore */ }
  }

  const summaryZh =
    verdict === 'profit'
      ? `已记为已赚：加权 ${boostedSources.length} 个信源${winLeadCreated ? '，已入历史战绩候选' : ''}`
      : verdict === 'useful'
        ? `已记为有价值：加权 ${boostedSources.length} 个信源`
        : verdict === 'rekt'
          ? `已标为反撸：已移出精选池（7日内可撤回）、降权 ${penalizedSources.length} 个信源并记入研判排雷样本`
          : `已判为噪音：已移出精选池（7日内可撤回）、降权 ${penalizedSources.length} 个信源并记入研判排雷样本`;

  return {
    verdict,
    boosted_sources: boostedSources,
    penalized_sources: penalizedSources,
    hypothesis_status: hypothesisStatus,
    pool_tier: nextPoolTier,
    auto_rule_id: autoRuleId,
    negative_exemplar_written: negativeExemplarWritten,
    win_lead_created: winLeadCreated,
    push_silenced: pushSilenced,
    summary_zh: summaryZh,
  };
}
