/**
 * Wave 9 Phase 1 — Objective 7d/30d Reward Backtester & Hypothesis Stop-Loss (`<290` lines).
 * HTTP-free autonomous worker:
 * 1. Seeds/syncs `project_hypotheses` for recent projects (last 45d)
 * 2. Backtests open hypotheses against objective evidence (`validated`, `rejected`, or 14d `abandoned` stop-loss)
 * 3. Persists 7d & 30d 5-route SNR ROI snapshots into `route_reward_snapshots`
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  ProjectTransitionRepository,
  RlLoopRepository,
  type RouteRoiSummary,
} from '@reson/db';
import {
  applySourceGoodBoost,
  applySourceNoisePenalty,
  cleanFeedbackHandle,
  collectAssociatedSources,
} from './feedback-helpers.js';
import {
  countCrossCircleFollowOnScouts,
  harvestSocialOutcomeVerdicts,
} from './social-outcome-harvester.js';
import {
  STAKEOUT_SOURCE_ROUTES,
  seedUnderwaterStakeoutHypotheses,
} from './stakeout-hypothesis-seeder.js';

export interface RewardBacktestOptions {
  appDb?: DatabaseSync | null;
  intelDb: DatabaseSync;
  nowFn?: () => number;
}

export interface RewardBacktestSummary {
  seededHypotheses: number;
  evaluatedHypotheses: number;
  validatedCount: number;
  rejectedCount: number;
  abandonedCount: number;
  archivedStaleProjects: number;
  snapshotsSaved7d: number;
  snapshotsSaved30d: number;
  routeRoi7d: RouteRoiSummary[];
  routeRoi30d: RouteRoiSummary[];
}

interface ProjectEvalRow {
  handle: string;
  grade: string;
  pool_tier: string;
  website_url: string;
  token_status?: string;
  funding_verification_status: string;
  first_seen_followers: number | null;
  current_followers: number | null;
  first_discoverer: string;
  first_seen_at: string;
  created_at: string;
}

function getBeijingDate(nowMs: number): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

function loadWinHandleSet(appDb?: DatabaseSync | null): Set<string> {
  const out = new Set<string>();
  if (!appDb) return out;
  try {
    const wins = appDb
      .prepare(`SELECT LOWER(project_handle) AS h FROM official_wins WHERE status = 'published'`)
      .all() as Array<{ h?: string }>;
    for (const r of wins) if (r.h) out.add(r.h);
  } catch { /* ignore minimal appDb */ }
  try {
    const leads = appDb
      .prepare(`SELECT LOWER(project_handle) AS h FROM win_candidate_leads WHERE review_status IN ('pending','approved')`)
      .all() as Array<{ h?: string }>;
    for (const r of leads) if (r.h) out.add(r.h);
  } catch { /* ignore minimal appDb */ }
  return out;
}

function loadOwnerGoodHandleSet(intelDb: DatabaseSync): Set<string> {
  const out = new Set<string>();
  try {
    const rows = intelDb
      .prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM owner_feedback WHERE feedback_kind = 'good' AND status = 'applied' AND project_handle != ''`)
      .all() as Array<{ h?: string }>;
    for (const r of rows) if (r.h) out.add(r.h);
  } catch { /* ignore */ }
  return out;
}

function loadOwnerNoiseHandleMap(intelDb: DatabaseSync): Map<string, boolean> {
  const out = new Map<string, boolean>();
  try {
    const rows = intelDb
      .prepare(`SELECT LOWER(project_handle) AS h, note_text, attribution_json FROM owner_feedback WHERE feedback_kind = 'noise' AND status = 'applied' AND project_handle != ''`)
      .all() as Array<{ h?: string; note_text?: string; attribution_json?: string }>;
    for (const r of rows) {
      if (!r.h) continue;
      const isRekt = /rekt|ended_rug/i.test(`${r.note_text || ''} ${r.attribution_json || ''}`);
      out.set(r.h, Boolean(out.get(r.h) || isRekt));
    }
  } catch { /* ignore */ }
  return out;
}

export function runRewardBacktestOnce(opts: RewardBacktestOptions): RewardBacktestSummary {
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const bjDate = getBeijingDate(nowMs);
  const rlRepo = new RlLoopRepository(opts.intelDb);

  const summary: RewardBacktestSummary = {
    seededHypotheses: 0,
    evaluatedHypotheses: 0,
    validatedCount: 0,
    rejectedCount: 0,
    abandonedCount: 0,
    archivedStaleProjects: 0,
    snapshotsSaved7d: 0,
    snapshotsSaved30d: 0,
    routeRoi7d: [],
    routeRoi30d: [],
  };

  // 1. Seed ONLY real underwater stakeout hypotheses (ZERO boilerplate rows for already-revealed projects!)
  const stakeoutSeed = seedUnderwaterStakeoutHypotheses(opts.intelDb, nowMs, 40);
  summary.seededHypotheses = stakeoutSeed.seededCount;

  // 1b. Harvest Stage-5 social outcome verdicts (crowd_win / crowd_rekt) and ensure targets with verdicts enter evaluation
  const socialVerdicts = harvestSocialOutcomeVerdicts(opts.intelDb, nowMs);
  const projStmt = opts.intelDb.prepare(
    `SELECT handle, grade, pool_tier, COALESCE(website_url, '') AS website_url,
            COALESCE(token_status, 'pre_tge') AS token_status,
            funding_verification_status, first_seen_followers, current_followers,
            first_discoverer, COALESCE(first_seen_at, created_at, '') AS first_seen_at, COALESCE(created_at, '') AS created_at
     FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
  );
  for (const [targetHandle, verdict] of socialVerdicts.entries()) {
    const hasHyp = opts.intelDb.prepare(`SELECT 1 FROM project_hypotheses WHERE LOWER(project_handle) = LOWER(?) LIMIT 1`).get(targetHandle);
    if (hasHyp) continue;
    const proj = projStmt.get(targetHandle) as ProjectEvalRow | undefined;
    if (!proj) continue;
    const baseFol = Math.max(0, Number(proj.first_seen_followers ?? proj.current_followers ?? 0));
    rlRepo.upsertHypothesis({
      projectHandle: proj.handle,
      sourceRoute: 'social_outcome_consensus',
      hypothesisTextZh: verdict.summaryZh,
      validationCriteriaZh: '社交交叉取证（≥3 位跨圈层非广告玩家实盘确认）',
      status: 'active',
      baselineFollowers: baseFol,
      latestFollowers: Math.max(baseFol, Number(proj.current_followers ?? baseFol)),
      expectedDays: 14,
      expiresAt: new Date(nowMs + 14 * 86_400_000).toISOString(),
      nowIso,
    });
  }

  // 2. Evaluate all proposed/active hypotheses against objective outcomes
  const openHypotheses = [
    ...rlRepo.listHypotheses({ status: 'proposed', limit: 200 }),
    ...rlRepo.listHypotheses({ status: 'active', limit: 200 }),
  ];
  const archiveProjStmt = opts.intelDb.prepare(
    `UPDATE projects SET pool_tier = 'archived', updated_at = ?
     WHERE LOWER(handle) = LOWER(?) AND pool_tier = 'observation' AND UPPER(grade) = 'PENDING'`,
  );
  const updateLatestFollowersStmt = opts.intelDb.prepare(
    `UPDATE project_hypotheses SET latest_followers = ?, updated_at = ? WHERE id = ?`,
  );

  const winHandles = loadWinHandleSet(opts.appDb);
  const goodHandles = loadOwnerGoodHandleSet(opts.intelDb);
  const noiseHandles = loadOwnerNoiseHandleMap(opts.intelDb);
  const transitionRepo = new ProjectTransitionRepository(opts.intelDb);
  const archiveRektStmt = opts.intelDb.prepare(
    `UPDATE projects SET pool_tier = 'archived', pool_reason_zh = ?, pool_reason_en = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?) AND pool_tier = 'featured'`,
  );

  for (const h of openHypotheses) {
    summary.evaluatedHypotheses += 1;
    const proj = projStmt.get(h.project_handle) as ProjectEvalRow | undefined;
    if (!proj) continue;

    const handleLower = cleanFeedbackHandle(proj.handle);
    const grade = String(proj.grade || '').trim().toUpperCase();
    const poolTier = String(proj.pool_tier || '').trim().toLowerCase();
    const tokenStatus = String(proj.token_status || 'pre_tge').trim().toLowerCase();
    const baseline = Math.max(0, h.baseline_followers || Number(proj.first_seen_followers || 0));
    const current = Math.max(0, Number(proj.current_followers || proj.first_seen_followers || h.latest_followers || 0));
    const sources = collectAssociatedSources(opts.intelDb, handleLower, proj.first_discoverer);

    // 2.0a Immediate rejection if project is already dropped/archived/REJECT or Post-TGE/No-Token
    if (grade === 'REJECT' || poolTier === 'dropped' || (STAKEOUT_SOURCE_ROUTES.has(String(h.source_route || '').toLowerCase()) && (poolTier === 'archived' || (tokenStatus !== 'pre_tge' && tokenStatus !== 'new_sub_token')))) {
      rlRepo.transitionHypothesis(h.id, 'rejected', {
        latestFollowers: current,
        rewardScore: -15,
        outcomeNoteZh: `客观淘汰：项目标记为 ${grade === 'REJECT' ? 'REJECT' : poolTier === 'dropped' || poolTier === 'archived' ? poolTier : tokenStatus}`,
        nowIso,
      });
      applySourceNoisePenalty(opts.intelDb, sources, nowIso);
      summary.rejectedCount += 1;
      continue;
    }

    // 2.0 Owner Noise / Rekt Hard Veto (beats AI self-grade to prevent reward hacking!)
    if (noiseHandles.has(handleLower)) {
      const isRekt = Boolean(noiseHandles.get(handleLower));
      rlRepo.transitionHypothesis(h.id, 'rejected', {
        latestFollowers: current,
        rewardScore: isRekt ? -50 : -25,
        outcomeNoteZh: isRekt ? '老板真实反馈：反撸/假盘 (-50)' : '老板反馈：噪音淘汰 (-25)',
        nowIso,
      });
      applySourceNoisePenalty(opts.intelDb, sources, nowIso);
      summary.rejectedCount += 1;
      continue;
    }

    // 2.0b Stage-5 Social Outcome Consensus Rekt Veto (>=3 cross-circle non-shill scouts confirm rug/reverse-farm)
    const socialVerdict = socialVerdicts.get(handleLower);
    if (socialVerdict?.verdict === 'crowd_rekt') {
      rlRepo.transitionHypothesis(h.id, 'rejected', {
        latestFollowers: current,
        rewardScore: -40,
        outcomeNoteZh: socialVerdict.summaryZh,
        nowIso,
      });
      applySourceNoisePenalty(opts.intelDb, sources, nowIso);
      if (poolTier === 'featured') {
        try {
          archiveRektStmt.run(socialVerdict.summaryZh, `Auto-archived on crowd_rekt social consensus (${socialVerdict.rektAuthorCount} scouts).`, nowIso, handleLower);
        } catch {
          opts.intelDb.prepare(`UPDATE projects SET pool_tier = 'archived', updated_at = ? WHERE LOWER(handle) = LOWER(?) AND pool_tier = 'featured'`).run(nowIso, handleLower);
        }
        try {
          transitionRepo.record({
            projectHandle: proj.handle, transitionType: 'pool_demotion', fromValue: 'featured', toValue: 'archived',
            reasonZh: socialVerdict.summaryZh, reasonEn: 'Demoted from featured after crowd_rekt social consensus.',
            actor: 'rl_reward_backtester', createdAt: nowIso,
          });
        } catch { /* minimal fixture */ }
      }
      summary.rejectedCount += 1;
      continue;
    }

    // 2a. Strict External-Proof Validated Check (ZERO AI self-grading, ZERO retail follower-surge worship!)
    const reasons: string[] = [];
    let reward = 0;
    if (String(proj.funding_verification_status || '').toLowerCase() === 'verified') {
      reasons.push('融资核验通过');
      reward += 30;
    }
    const followOn = countCrossCircleFollowOnScouts(
      opts.intelDb,
      handleLower,
      proj.first_seen_at || proj.created_at || h.created_at,
      proj.first_discoverer,
    );
    if (followOn.scouts >= 2 && followOn.circles >= 2) {
      reasons.push(`7日内获 ${followOn.scouts} 位跨圈层高权捕手跟进`);
      reward += 35;
    }
    const milestoneRows = opts.intelDb
      .prepare(
        `SELECT stage_key, stage_name_zh FROM project_milestones
         WHERE LOWER(project_handle) = ?
           AND status IN ('live', 'ongoing', 'ended')
           AND (COALESCE(starts_at, '') != '' OR COALESCE(ends_at, '') != '')`,
      )
      .all(handleLower) as Array<{ stage_key?: string; stage_name_zh?: string }>;
    const deliveredMilestone = milestoneRows.find((m) =>
      /mainnet|tge|airdrop|claim|sale|mint|主网|空投|申领|领取|公售|发币/i.test(
        `${m.stage_key || ''} ${m.stage_name_zh || ''}`,
      ),
    );
    if (deliveredMilestone?.stage_name_zh) {
      reasons.push(`关键节点兑现（${deliveredMilestone.stage_name_zh}）`);
      reward += 30;
    }
    if (winHandles.has(handleLower)) { reasons.push('入选历史战绩/候选'); reward += 60; }
    if (goodHandles.has(handleLower)) { reasons.push('站长确认已赚/有价值'); reward += 35; }
    if (socialVerdict?.verdict === 'crowd_win') { reasons.push(socialVerdict.summaryZh); reward += 45; }
    const isStakeoutRevealed =
      STAKEOUT_SOURCE_ROUTES.has(String(h.source_route || '').toLowerCase()) &&
      (poolTier === 'featured' || poolTier === 'tracked') &&
      (grade === 'S' || grade === 'A') &&
      Boolean(String(proj.website_url || '').trim());
    if (isStakeoutRevealed) {
      reasons.push('破案转正：水下蹲点目标已亮牌并验证通过');
      reward += 40;
    }

    if (reasons.length > 0) {
      rlRepo.transitionHypothesis(h.id, 'validated', {
        latestFollowers: current,
        rewardScore: Math.min(100, reward),
        outcomeNoteZh: isStakeoutRevealed && reasons.length === 1
          ? '破案转正：水下蹲点目标已亮牌并验证通过'
          : `验证通过：${reasons.join('、')}`,
        nowIso,
      });
      applySourceGoodBoost(opts.intelDb, sources, nowIso);
      summary.validatedCount += 1;
      continue;
    }

    // 2b. Objective Rejected Check
    if (grade === 'REJECT' || poolTier === 'dropped') {
      rlRepo.transitionHypothesis(h.id, 'rejected', {
        latestFollowers: current,
        rewardScore: -15,
        outcomeNoteZh: `客观淘汰：项目标记为 ${grade === 'REJECT' ? 'REJECT' : 'dropped'}`,
        nowIso,
      });
      applySourceNoisePenalty(opts.intelDb, sources, nowIso);
      summary.rejectedCount += 1;
      continue;
    }

    // 2c. 14d Timeout Stop-Loss Check (based on absence of real validation/scout follow-on, never retail follower growth)
    const expiresMs = Date.parse(h.expires_at || '');
    const isExpired = Number.isFinite(expiresMs) && nowMs >= expiresMs;
    if (isExpired && poolTier === 'observation' && grade === 'PENDING' && followOn.scouts === 0) {
      rlRepo.transitionHypothesis(h.id, 'abandoned', {
        latestFollowers: current,
        rewardScore: -5,
        outcomeNoteZh: '14 天观察期无进展自动止损',
        nowIso,
      });
      const arch = archiveProjStmt.run(nowIso, handleLower);
      if (Number(arch.changes || 0) > 0) summary.archivedStaleProjects += 1;
      summary.abandonedCount += 1;
      continue;
    }

    if (current > h.latest_followers) {
      updateLatestFollowersStmt.run(current, nowIso, h.id);
    }
  }

  // 3. Persist 7d & 30d 5-Route SNR ROI snapshots
  summary.routeRoi7d = rlRepo.computeLiveRouteRoi(7, nowMs, opts.appDb ?? null);
  for (const row of summary.routeRoi7d) {
    rlRepo.saveRouteRewardSnapshot({ ...row, snapshot_date: bjDate, created_at: nowIso });
    summary.snapshotsSaved7d += 1;
  }

  summary.routeRoi30d = rlRepo.computeLiveRouteRoi(30, nowMs, opts.appDb ?? null);
  for (const row of summary.routeRoi30d) {
    rlRepo.saveRouteRewardSnapshot({ ...row, snapshot_date: bjDate, created_at: nowIso });
    summary.snapshotsSaved30d += 1;
  }

  return summary;
}
