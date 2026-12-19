/**
 * Wave 13 — Real Underwater Stakeout Hypothesis Seeder & Auto-Reveal Wakeup (`stakeout-hypothesis-seeder.ts`, <200L).
 * Replaces legacy indiscriminate boilerplate hypotheses with high-signal underwater stakeouts:
 *  - Case A (`stealth_stakeout`): >=2 vetted scouts or score>=50 still underwater (no website / PENDING / B w/o milestone)
 *  - Case B (`founder_stealth_watch`): founder bio cascade still in observation/parked without website
 *  - Case C (`scout_discourse_resonance`): populated by `scout-discourse-hunter.ts`
 *  - Case D (`spinoff_watch_lead`): unverified spinoff partner leads still in observation/parked
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, INFRA_HANDLES, MATURE_INFRA_AND_CHAIN_HANDLES, evaluatePreTgePurityGate } from '@reson/core';
import { ProjectTransitionRepository, RlLoopRepository } from '@reson/db';
import { detectGradeBWakeupTrigger, isSocialWebsiteUrl } from '@reson/tools';

export const STAKEOUT_SOURCE_ROUTES = new Set<string>([
  'stealth_stakeout',
  'founder_stealth_watch',
  'scout_discourse_resonance',
  'spinoff_watch_lead',
]);

export const STAKEOUT_ROUTE_LABELS_ZH: Readonly<Record<string, string>> = Object.freeze({
  stealth_stakeout: '水下强关注蹲点',
  founder_stealth_watch: '联创隐身新盘',
  scout_discourse_resonance: '跨圈言论暗流',
  spinoff_watch_lead: '老盘孵新线索',
  social_outcome_consensus: '社交交叉取证',
});

interface UnderwaterCandidateRow {
  handle: string;
  pool_tier: string;
  grade: string;
  opportunity_kind: string;
  token_status?: string;
  campaign_gen?: string;
  signal_score: number;
  website_url: string;
  first_discoverer: string;
  first_seen_followers: number | null;
  current_followers: number | null;
  first_seen_at: string;
  created_at: string;
  one_liner_zh: string;
  risk_note_zh: string;
  is_old_protocol_whitelist: number;
  vetted_scouts: number;
  has_founder_task: number;
  has_spinoff_task: number;
  has_live_milestone: number;
}

const UNDERWATER_QUERY_FULL = `
  SELECT p.handle, p.pool_tier, COALESCE(p.grade, 'PENDING') AS grade,
         COALESCE(p.opportunity_kind, 'new_project') AS opportunity_kind,
         COALESCE(p.token_status, 'pre_tge') AS token_status,
         COALESCE(p.campaign_gen, 'genesis_s1') AS campaign_gen,
         COALESCE(p.signal_score, 0) AS signal_score,
         COALESCE(p.website_url, '') AS website_url,
         COALESCE(p.first_discoverer, '') AS first_discoverer,
         p.first_seen_followers, p.current_followers,
         COALESCE(p.first_seen_at, p.created_at) AS first_seen_at,
         COALESCE(p.created_at, '') AS created_at,
         COALESCE(p.one_liner_zh, '') AS one_liner_zh,
         COALESCE(p.risk_note_zh, '') AS risk_note_zh,
         COALESCE(p.is_old_protocol_whitelist, 0) AS is_old_protocol_whitelist,
         (SELECT COUNT(DISTINCT LOWER(e.entity_handle))
          FROM endorsement_edges e
          INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
          WHERE LOWER(e.target_handle) = LOWER(p.handle)
            AND LOWER(COALESCE(s.status, 'active')) IN ('active', 'probation')
            AND (COALESCE(s.scout_power_score, 0) >= 50 OR COALESCE(s.pinned_immune, 0) = 1 OR COALESCE(s.weight, 0) >= 8)) AS vetted_scouts,
         EXISTS (SELECT 1 FROM agent_tasks t WHERE LOWER(t.target_handle) = LOWER(p.handle)
                 AND t.task_type IN ('founder_cascade_research', 'founder_bio_ai_cascade')) AS has_founder_task,
         EXISTS (SELECT 1 FROM agent_tasks t WHERE LOWER(t.target_handle) = LOWER(p.handle)
                 AND t.task_type = 'spinoff_partner_extract') AS has_spinoff_task,
         EXISTS (SELECT 1 FROM project_milestones m WHERE LOWER(m.project_handle) = LOWER(p.handle)
                 AND LOWER(COALESCE(m.status, '')) IN ('live', 'ongoing', 'upcoming')
                 AND (COALESCE(TRIM(m.starts_at), '') != '' OR COALESCE(TRIM(m.ends_at), '') != '')) AS has_live_milestone
  FROM projects p
  WHERE p.pool_tier IN ('observation', 'parked')
    AND LOWER(COALESCE(p.token_status, 'pre_tge')) = 'pre_tge'
    AND UPPER(COALESCE(p.grade, 'PENDING')) != 'REJECT'
    AND COALESCE(p.current_followers, p.first_seen_followers, 0) < 35000
    AND NOT EXISTS (SELECT 1 FROM project_hypotheses ph WHERE LOWER(ph.project_handle) = LOWER(p.handle))
  ORDER BY has_spinoff_task DESC, has_founder_task DESC,
           CASE WHEN COALESCE(TRIM(p.website_url), '') = '' THEN 0 ELSE 1 END ASC,
           vetted_scouts DESC, p.signal_score DESC
  LIMIT 120`;

const UNDERWATER_QUERY_BASE = UNDERWATER_QUERY_FULL
  .replace(/COALESCE\(p\.token_status, 'pre_tge'\) AS token_status,\s*/g, `'pre_tge' AS token_status, `)
  .replace(/COALESCE\(p\.campaign_gen, 'genesis_s1'\) AS campaign_gen,\s*/g, `'genesis_s1' AS campaign_gen, `)
  .replace(/AND LOWER\(COALESCE\(p\.token_status, 'pre_tge'\)\) = 'pre_tge'\s*/g, '')
  .replace(/COALESCE\(s\.scout_power_score, 0\) >= 50 OR /g, '');

const MAX_STAKEOUT_FOLLOWERS = 35_000;
const NON_STAKEOUT_HANDLES = new Set([
  'meta', 'wallet', 'okx', 'binance', 'coinbase', 'twitter', 'x', 'google', 'apple', 'openai', 'anthropic',
  'cookie3', 'cryptoquant_com', 'therollupco', 'moltbook', 'primeintellect', 'myriadmarkets', 'spindl_xyz', 'lightspark', 'codos_ai', 'uselegion',
  'trustwalletzh', 'gmx_io', 'kybernetwork', 'lfj_gg', 'megaeth', 'canton', 'phoenixtrade', 'app', '0xdeployer', 'apruden08',
]);
const MATURE_MEDIA_OR_ACQUIRED_RE =
  /已被.{0,16}收购|acquired\s+by|成立于\s*20(?:1\d|2[0-3])|访谈型|加密媒体|播客|数据与交易所资金流分析平台|\b(?:podcast|media\s+outlet|analytics\s+platform)\b/i;
const STEALTH_UNDERWATER_COPY_RE =
  /宣言页|隐身|stealth|尚未披露|待核验|暂未|未公布|候补|待定|水下|早期关注|概念阶段/i;

function hasValidWebsite(url: string): boolean {
  const clean = String(url || '').trim();
  return Boolean(clean && /^https?:\/\//i.test(clean) && !isSocialWebsiteUrl(clean));
}

export function seedUnderwaterStakeoutHypotheses(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  maxActiveTotal = 40,
): { seededCount: number; seededHandles: string[] } {
  const nowIso = new Date(nowMs).toISOString();
  const rlRepo = new RlLoopRepository(intelDb);
  const existingActive = Number(
    (intelDb.prepare(`SELECT COUNT(*) AS c FROM project_hypotheses WHERE status IN ('proposed', 'active')`).get() as { c?: number } | undefined)?.c || 0,
  );
  const budget = Math.max(0, maxActiveTotal - existingActive);
  if (budget === 0) return { seededCount: 0, seededHandles: [] };

  let rows: UnderwaterCandidateRow[] = [];
  for (const sql of [UNDERWATER_QUERY_FULL, UNDERWATER_QUERY_BASE]) {
    try { rows = intelDb.prepare(sql).all() as unknown as UnderwaterCandidateRow[]; break; } catch { /* fallback */ }
  }

  const seededHandles: string[] = [];
  for (const r of rows) {
    if (seededHandles.length >= budget) break;
    const h = String(r.handle || '').trim().toLowerCase();
    const fol = Number(r.current_followers ?? r.first_seen_followers ?? 0);
    if (!h || h.length < 4 || HARD_INFRA_HANDLES.has(h) || INFRA_HANDLES.has(h) || MATURE_INFRA_AND_CHAIN_HANDLES.has(h) || NON_STAKEOUT_HANDLES.has(h)) continue;
    if (fol >= MAX_STAKEOUT_FOLLOWERS || MATURE_MEDIA_OR_ACQUIRED_RE.test(`${r.one_liner_zh} ${r.risk_note_zh}`)) continue;

    const purity = evaluatePreTgePurityGate({
      handle: h, tokenStatus: r.token_status, campaignGen: r.campaign_gen, poolTier: r.pool_tier,
      opportunityKind: r.opportunity_kind, followers: r.current_followers, firstSeenFollowers: r.first_seen_followers,
      isOldProtocolWhitelist: Number(r.is_old_protocol_whitelist || 0) === 1,
      oneLinerZh: r.one_liner_zh, riskNoteZh: r.risk_note_zh,
    });
    if (!purity.allowInMainDiscover) continue;

    const hasWeb = hasValidWebsite(r.website_url);
    const hasMs = Number(r.has_live_milestone || 0) > 0;
    const grade = String(r.grade || 'PENDING').toUpperCase();
    const scouts = Number(r.vetted_scouts || 0);
    const score = Number(r.signal_score || 0);
    const isSpinoff = Number(r.has_spinoff_task || 0) > 0 || String(r.first_discoverer || '').toLowerCase().startsWith('spinoff:');
    const isFounder = Number(r.has_founder_task || 0) > 0 || String(r.first_discoverer || '').toLowerCase().includes('founder');
    const isGenuinelyUnderwater = !hasWeb || grade === 'PENDING' || STEALTH_UNDERWATER_COPY_RE.test(String(r.one_liner_zh || ''));

    let sourceRoute = '';
    let hypothesisTextZh = '';
    let validationCriteriaZh = '亮出独立官网、发布测试网/白单/打新窗口并经研判晋升精选，14天无动静自动撤单';

    if (isSpinoff && (!hasWeb || !hasMs)) {
      sourceRoute = 'spinoff_watch_lead';
      hypothesisTextZh = `由老盘合作/孵化动态剥离出的未发币新核 @${h}，高频蹲守其独立官网、测试网与打新窗口。`;
    } else if (isFounder && !hasWeb && !hasMs) {
      sourceRoute = 'founder_stealth_watch';
      hypothesisTextZh = '核心建设者简介异动关联水下新号，高频蹲守其首条产品推文与官网亮牌。';
    } else if ((scouts >= 2 || score >= 50) && isGenuinelyUnderwater && !hasMs) {
      sourceRoute = 'stealth_stakeout';
      const leadLabel = scouts >= 2 ? `获 ${scouts} 位高权聪明钱提前关注` : `早期信号分达 ${Math.round(score)}`;
      hypothesisTextZh = `${leadLabel}但尚未亮出官网/交互窗口，已列入高频蹲点，待首次公布官网或测试网/打新入口自动转正。`;
    } else {
      continue;
    }

    const baseFol = Math.max(0, Number(r.first_seen_followers ?? r.current_followers ?? 0));
    const res = rlRepo.upsertHypothesis({
      projectHandle: h,
      sourceRoute,
      hypothesisTextZh,
      validationCriteriaZh,
      status: 'active',
      baselineFollowers: baseFol,
      latestFollowers: Math.max(baseFol, Number(r.current_followers ?? baseFol)),
      expectedDays: 14,
      expiresAt: new Date(nowMs + 14 * 86_400_000).toISOString(),
      nowIso,
    });
    if (res.inserted) seededHandles.push(h);
  }
  return { seededCount: seededHandles.length, seededHandles };
}

export function scanStakeoutAutoRevealWakeups(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  maxWakeups = 8,
): { wokenHandles: string[]; tasksEnqueued: number } {
  const nowIso = new Date(nowMs).toISOString();
  const since72hIso = new Date(nowMs - 72 * 3_600_000).toISOString();
  const wokenHandles: string[] = [];
  let tasksEnqueued = 0;

  let activeRows: Array<{ handle: string; pool_tier: string; chain_slug: string; website_url: string; source_route: string }> = [];
  try {
    activeRows = intelDb.prepare(`
      SELECT p.handle, p.pool_tier, COALESCE(p.chain_slug, '') AS chain_slug,
             COALESCE(p.website_url, '') AS website_url, h.source_route
      FROM project_hypotheses h
      INNER JOIN projects p ON LOWER(p.handle) = LOWER(h.project_handle)
      WHERE h.status = 'active' AND p.pool_tier IN ('observation', 'parked')
      ORDER BY h.updated_at DESC LIMIT 60
    `).all() as typeof activeRows;
  } catch { return { wokenHandles, tasksEnqueued }; }

  const dupStmt = intelDb.prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running') LIMIT 1`);
  const rawStmt = intelDb.prepare(`SELECT payload_json FROM raw_events WHERE LOWER(project_handle) = LOWER(?) AND received_at >= ? ORDER BY received_at DESC LIMIT 5`);
  const insertStmt = intelDb.prepare(`
    INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
    VALUES (?, 'stakeout_reveal_wakeup', 'analyst', ?, ?, 92, 'queued', ?, ?, ?, 'stakeout_auto_reveal', ?)`);
  const transitionRepo = new ProjectTransitionRepository(intelDb);

  for (const r of activeRows) {
    if (tasksEnqueued >= maxWakeups) break;
    let triggerReason = hasValidWebsite(r.website_url) ? `website_revealed:${r.website_url}` : '';
    if (!triggerReason) {
      try {
        const evs = rawStmt.all(r.handle, since72hIso) as Array<{ payload_json?: string }>;
        for (const ev of evs) {
          const hit = detectGradeBWakeupTrigger(String(ev.payload_json || ''));
          if (hit.wake) { triggerReason = `raw_event_window:${hit.matchedReason || 'actionable'}`; break; }
        }
      } catch { /* ignore */ }
    }
    if (!triggerReason) continue;

    if (String(r.pool_tier || '').toLowerCase() === 'parked') {
      intelDb.prepare(`UPDATE projects SET pool_tier = 'observation', last_rewake_at = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(nowIso, nowIso, r.handle);
      try {
        transitionRepo.record({
          projectHandle: r.handle, transitionType: 'pool_promotion', fromValue: 'parked', toValue: 'observation',
          reasonZh: '水下蹲点目标新亮牌/出现可参与窗口，自动唤醒深度研判',
          reasonEn: 'Underwater stakeout target revealed website/window; woken for priority analyst review.',
          actor: 'stakeout_auto_reveal', createdAt: nowIso,
        });
      } catch { /* ignore */ }
    }
    const allowLegacyWakeup =
      String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test' ||
      process.env.AI_LEGACY_TASKS_ENABLED === '1';
    if (allowLegacyWakeup && !dupStmt.get(r.handle)) {
      const taskId = `task_rev_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      insertStmt.run(
        taskId, r.handle, r.chain_slug, AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        JSON.stringify({ source: 'stakeout_auto_reveal', source_route: r.source_route, trigger: triggerReason }), nowIso,
      );
      tasksEnqueued += 1;
      wokenHandles.push(r.handle);
    }
  }
  return { wokenHandles, tasksEnqueued };
}
