/**
 * Wave 13 Module M1 — Modular Discover Pool/Digest Filtering, Card Signals & Observation Sorting (<180 lines).
 */

import type { DatabaseSync } from 'node:sqlite';
import { evaluatePreTgePurityGate } from '@reson/core';
import type { UserProjectStateRecord } from '@reson/db';
import {
  classifyProjectCost, evaluateHeavyweightEligibility, evaluateProjectMomentum,
  evaluateRecommendedScore, type StructuredCostDisplay,
} from '@reson/tools';
import { compareDiscoverProjects, matchesDiscoverSubtab } from './project-detail-helpers.js';
import { computeSurgingEffectiveMomentum } from './wave21-discover-extras.js';
import { safeJsonParse } from './tracking-export.js';
import { isTrueSilenceZombie } from './project-vitality-policy.js';
import { evaluateProjectPlayingNow, isSurgingObservationDarkHorse } from './project-playing-now.js';
import { loadWave13ListContext, loadWave13ListContextAsync, type Wave13ListContext } from './project-discover-wave13-loader.js';
import type { ProjectInboxState } from './project-inbox-policy.js';
import type { ProjectRow } from './project-types.js';

export { loadWave13ListContext, loadWave13ListContextAsync, type Wave13ListContext };

const HOUR_MS = 3600_000;
const DAY_MS = 86_400_000;

export type DiscoverPoolMode = 'selected' | 'observation' | 'parked' | 'removed_7d' | 'featured' | 'tracked';

export interface Wave13RowFlags {
  justPromoted: boolean; justRewaked: boolean; latestUpdateMs: number;
  hasUnreadUpdate: boolean; zombieWarning: boolean; isTodayNew: boolean;
  isUpdated: boolean; isUnread: boolean; isRemoved7d: boolean;
  momentumScore: number; recommendScore: number; isWarming: boolean;
  playingNowScore: number; playingNowReasonZh: string; playingNowLatestMs: number;
  mentionScouts72h: number; mentionScouts24h: number; followScouts72h: number; followScouts24h: number;
  costDisplay: StructuredCostDisplay; inbox: ProjectInboxState;
}

const POOL_MODES = new Set<DiscoverPoolMode>(['observation', 'parked', 'removed_7d', 'featured', 'tracked']);
export function normalizeDiscoverPoolMode(rawPool?: string): DiscoverPoolMode {
  const p = String(rawPool || '').trim().toLowerCase() as DiscoverPoolMode;
  return POOL_MODES.has(p) ? p : 'selected';
}

export function buildWave13DiscoverWhereSql(tab: string, rawPool?: string): string {
  if (tab === 'tracking') return `WHERE pool_tier != 'dropped'`;
  const mode = normalizeDiscoverPoolMode(rawPool);
  if (mode === 'observation') return `WHERE pool_tier = 'observation' AND UPPER(grade) IN ('S', 'A', 'B')`;
  if (mode === 'parked') return `WHERE pool_tier = 'parked'`;
  if (mode === 'removed_7d') return `WHERE pool_tier IN ('archived', 'dropped', 'parked', 'wild')`;
  if (mode === 'selected' && (tab === 'all' || tab === 'hot' || tab === 'surging')) return `WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(grade) IN ('S', 'A', 'B')`;
  return `WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')`;
}

export function computeWave13RowFlags(
  row: ProjectRow, userState: UserProjectStateRecord | null, ctx: Wave13ListContext,
  nowMs: number, opts: { isUrgent48h?: boolean; hasActiveMilestone?: boolean; inbox?: ProjectInboxState } = {},
): Wave13RowFlags {
  const h = row.handle.toLowerCase();
  const promotedMs = ctx.promotedAtMap.get(h) ?? 0;
  const justPromoted = promotedMs > 0 && nowMs - promotedMs <= 72 * HOUR_MS;
  const rewakeMs = row.last_rewake_at ? Date.parse(row.last_rewake_at) : NaN;
  const justRewaked = Number.isFinite(rewakeMs) && nowMs - rewakeMs <= 7 * DAY_MS;

  const trMs = ctx.latestTransitionAtMap.get(h) ?? 0;
  const rawSigMs = ctx.latestSignalAtMap.get(h) ?? 0;
  const sigMs = rawSigMs >= nowMs - 7 * DAY_MS ? rawSigMs : 0;
  const latestUpdateMs = Math.max(trMs, sigMs, Number.isFinite(rewakeMs) ? rewakeMs : 0);

  const lastViewedMs = userState?.lastViewedAt ? Date.parse(userState.lastViewedAt) : NaN;
  const firstSeenMs = Date.parse(row.first_seen_at || '');
  const createdMs = Date.parse(row.created_at || '');
  const isTodayNew =
    (Number.isFinite(firstSeenMs) && nowMs - firstSeenMs <= 24 * HOUR_MS) ||
    (promotedMs > 0 && nowMs - promotedMs <= 24 * HOUR_MS);
  const inbox: ProjectInboxState = opts.inbox ?? {
    seen_at: userState?.lastSeenAt || userState?.lastViewedAt || null, is_seen: Boolean(userState?.isRead),
    has_fresh_catalyst: false, is_inbox_unread: !userState?.isRead && !userState?.mutedAt,
    user_inbox_status: userState?.mutedAt ? 'muted' : userState?.isRead ? 'seen' : 'unread', has_material_update: false, last_material_update_at: null, material_update_reason_zh: null, muted_at: userState?.mutedAt || null,
  };
  const isUpdated = latestUpdateMs > 0 && (Number.isFinite(lastViewedMs) ? latestUpdateMs > lastViewedMs : nowMs - latestUpdateMs <= 24 * HOUR_MS);
  const hasUnreadUpdate = isUpdated || inbox.has_fresh_catalyst;
  const isUnread = inbox.is_inbox_unread;

  const updMs = Date.parse(row.updated_at || '');
  const zombieMs = row.zombie_flagged_at ? Date.parse(row.zombie_flagged_at) : NaN;
  const isRemoved7d =
    ['archived', 'dropped', 'parked', 'wild'].includes(String(row.pool_tier || '').toLowerCase()) &&
    ((Number.isFinite(updMs) && nowMs - updMs <= 7 * DAY_MS) || (Number.isFinite(zombieMs) && nowMs - zombieMs <= 7 * DAY_MS));
  const zombieWarning = isTrueSilenceZombie(row);

  const costObj = safeJsonParse<Record<string, unknown>>(row.cost_breakdown_json, {});
  const costDisplay = classifyProjectCost({
    costBreakdown: costObj, howToPlayZh: row.how_to_play_zh, howToPlayEn: row.how_to_play_en,
    riskNoteZh: row.risk_note_zh, riskNoteEn: row.risk_note_en, oneLinerZh: row.one_liner_zh,
    stage: row.stage, poolTier: row.pool_tier,
  });
  const endSummary = safeJsonParse<Record<string, unknown>>(row.endorsement_summary_json, {});
  const totalSmart = Math.max(ctx.totalSmartMap.get(h) ?? 0, Number(endSummary.total || 0));
  const institutionalCount = Math.max(ctx.totalInsiderMap.get(h) ?? 0, Number(endSummary.institutional_count || 0));
  const recent72hSmart = ctx.recent7dSmartMap.get(h) ?? 0;
  const recent72hInsider = ctx.recent7dInsiderMap.get(h) ?? 0;
  const hasConf48h = ctx.confirmedActionable48hSet.has(h);

  const evidenceCandidates = [firstSeenMs, createdMs, ctx.earliestEvidenceMsMap.get(h) ?? NaN]
    .filter((ms) => Number.isFinite(ms) && ms > 0 && ms <= nowMs);
  const earliestMs = evidenceCandidates.length > 0 ? Math.min(...evidenceCandidates) : nowMs;
  const effectiveAgeDays = Math.max(0, (nowMs - earliestMs) / DAY_MS);

  const capMs = (ms: number) => (Number.isFinite(ms) && ms <= nowMs + 300_000 ? ms : 0);
  const freshActMs = Math.max(capMs(Date.parse(row.last_tweet_at || '')), capMs(rawSigMs), capMs(rewakeMs), capMs(firstSeenMs));
  const pn = evaluateProjectPlayingNow({
    metrics: ctx.playingNowMap.get(h), poolTier: row.pool_tier, grade: row.grade,
    currentFollowers: row.current_followers ?? row.first_seen_followers, sybilStatus: row.sybil_status,
    opportunityKind: row.opportunity_kind, tokenStatus: row.token_status, isOldProtocolWhitelist: row.is_old_protocol_whitelist,
    latestActivityAt: freshActMs > 0 ? freshActMs : null, nowMs,
    hasConfirmedActionable72h: hasConf48h, hasActiveMilestone: Boolean(opts.hasActiveMilestone),
  });
  const momentum = evaluateProjectMomentum({
    recent7dSmartScouts: recent72hSmart, recent7dInsiderScouts: recent72hInsider, totalSmartScouts: totalSmart,
    recent72hMentionScouts: pn.mention_scouts_72h, playingNowScore: pn.playing_now_score,
    latestSignalMs: sigMs, hasConfirmedActionable48h: hasConf48h, hasActiveDatedMilestone: Boolean(opts.hasActiveMilestone),
    isUrgent48h: Boolean(opts.isUrgent48h), justPromoted72h: justPromoted, justRewaked7d: justRewaked,
    signalScore: row.signal_score, followers24hDelta: row.followers_24h_delta, followers24hPct: row.followers_24h_pct, nowMs,
  });
  const isVerifiedHeavyweight = evaluateHeavyweightEligibility({
    handle: row.handle, tokenStatus: row.token_status, poolTier: row.pool_tier, grade: row.grade,
    currentFollowers: row.current_followers, firstSeenFollowers: row.first_seen_followers,
    fundingAmountUsd: row.funding_amount_usd, fundingVerificationStatus: row.funding_verification_status,
    fundingLabelZh: row.funding_label_zh, leadInvestors: row.lead_investors_json,
  }).eligible;
  const rec = evaluateRecommendedScore({
    signalScore: row.signal_score, grade: row.grade, totalSmartScouts: totalSmart, institutionalCount,
    recent72hSmartScouts: recent72hSmart, recent72hInsiderScouts: recent72hInsider,
    recent72hMentionScouts: pn.mention_scouts_72h, playingNowScore: pn.playing_now_score,
    hasConfirmedActionable48h: hasConf48h, isUrgent48h: Boolean(opts.isUrgent48h),
    hasActiveDatedMilestone: Boolean(opts.hasActiveMilestone), justPromoted72h: justPromoted, justRewaked7d: justRewaked,
    effectiveAgeDays, costMode: costDisplay.mode, opportunityKind: row.opportunity_kind, isVerifiedHeavyweight,
    text: [row.one_liner_zh, row.one_liner_en, row.how_to_play_zh, row.how_to_play_en, row.window_text_zh].filter(Boolean).join(' '),
    stage: row.stage, mechanismType: row.mechanism_type,
  });

  return {
    justPromoted, justRewaked, latestUpdateMs, hasUnreadUpdate,
    zombieWarning, isTodayNew, isUpdated, isUnread, isRemoved7d,
    momentumScore: momentum.momentumScore, recommendScore: rec.recommendScore, isWarming: momentum.isWarming,
    playingNowScore: pn.playing_now_score, playingNowReasonZh: pn.playing_now_reason_zh, playingNowLatestMs: pn.latest_activity_ms,
    mentionScouts72h: pn.mention_scouts_72h, mentionScouts24h: pn.mention_scouts_24h, followScouts72h: pn.follow_scouts_72h, followScouts24h: pn.follow_scouts_24h,
    costDisplay, inbox,
  };
}

export function matchesDiscoverCostTier(queryCostTier: string | undefined, costTier: string, mode: string): boolean {
  if (!queryCostTier) return true;
  const q = queryCostTier.trim().toLowerCase();
  if (q === 'free_gas') return mode === 'free' || mode === 'gas_only';
  if (q === 'capital') return mode === 'fixed_price' || mode === 'flexible_capital' || mode === 'paid_tba';
  return costTier.trim().toLowerCase() === q;
}

export function matchesDiscoverTabAndCost(
  row: ProjectRow, flags: Wave13RowFlags, tab: string, nowMs: number,
  queryCostTier: string | undefined, costTier: string, _costObj: Record<string, unknown>,
): boolean {
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  if ((tier === 'featured' || tier === 'tracked') && !row.is_old_protocol_whitelist) {
    const purity = evaluatePreTgePurityGate({
      handle: row.handle, tokenStatus: row.token_status, campaignGen: row.campaign_gen,
      poolTier: tier, opportunityKind: row.opportunity_kind,
      followers: row.current_followers, firstSeenFollowers: row.first_seen_followers,
      oneLinerZh: row.one_liner_zh, oneLinerEn: row.one_liner_en, whyWorthZh: row.why_worth_zh,
      whyWorthEn: row.why_worth_en, howToPlayZh: row.how_to_play_zh, howToPlayEn: row.how_to_play_en,
      riskNoteZh: row.risk_note_zh, riskNoteEn: row.risk_note_en,
      campaignPhaseZh: row.campaign_phase_zh, campaignSummaryZh: row.campaign_summary_zh,
    });
    if (!purity.allowInMainDiscover) return false;
  }
  if (tab === 'hot' || tab === 'surging') {
    if (tier === 'observation') {
      if (!isSurgingObservationDarkHorse({ poolTier: row.pool_tier, grade: row.grade, sybilStatus: row.sybil_status, playingNowScore: flags.playingNowScore, mentionScouts24h: flags.mentionScouts24h, followScouts24h: flags.followScouts24h })) return false;
    } else {
      const grade = String(row.grade || '').trim().toUpperCase();
      if ((tier !== 'featured' && tier !== 'tracked') || (grade !== 'S' && grade !== 'A')) return false;
      const d24 = Number(row.followers_24h_delta || 0), pct24 = Number(row.followers_24h_pct || 0);
      const sm24 = Number(row.smart_delta_24h || 0), fol = Number(row.current_followers ?? 0);
      const hasBuzz = flags.playingNowScore >= 25 || flags.mentionScouts72h >= 2;
      if (!hasBuzz && (!flags.isWarming || d24 < 0)) return false;
      if (!hasBuzz && fol > 5000 && sm24 < 1 && d24 < 20 && pct24 < 3) return false;
      if (!hasBuzz && fol > 150_000 && sm24 < 2 && pct24 < 5) return false;
    }
  } else if (tab !== 'all' && !matchesDiscoverSubtab(row, tab, nowMs)) {
    return false;
  }
  return matchesDiscoverCostTier(queryCostTier, costTier, flags.costDisplay.mode);
}

export function buildWave13CardExtras(
  row: ProjectRow, _costObj: Record<string, unknown>, flags: Wave13RowFlags, isEn: boolean,
) {
  return {
    signal_layer: String(row.signal_layer || ''),
    pool_reason: String(isEn ? (row.pool_reason_en || row.pool_reason_zh || '') : (row.pool_reason_zh || row.pool_reason_en || '')).replace(/高权信源/g, '聪明账号').replace(/\s*[·，,]?\s*待(?:进一步|深度|共振)?(?:核验|研判)[^。.]*[。.]?/g, '').trim(),
    campaign_phase: isEn ? String(row.campaign_phase_en || row.campaign_phase_zh || '') : String(row.campaign_phase_zh || row.campaign_phase_en || ''),
    cost_display: flags.costDisplay, recommend_score: flags.recommendScore, momentum_score: flags.momentumScore,
    playing_now_score: flags.playingNowScore, playing_now_reason_zh: flags.playingNowReasonZh, mention_scouts_72h: flags.mentionScouts72h,
    just_promoted: flags.justPromoted, just_rewaked: flags.justRewaked,
    has_unread_update: flags.hasUnreadUpdate, zombie_warning: flags.zombieWarning,
    seen_at: flags.inbox.seen_at, is_seen: flags.inbox.is_seen, has_fresh_catalyst: flags.inbox.has_fresh_catalyst, user_inbox_status: flags.inbox.user_inbox_status, has_material_update: flags.inbox.has_material_update, last_material_update_at: flags.inbox.last_material_update_at, material_update_reason_zh: flags.inbox.material_update_reason_zh, muted_at: flags.inbox.muted_at,
  };
}

const LAYER_RANK: Readonly<Record<string, number>> = Object.freeze({ L1_resonance: 0, L2_watch_seed: 1, L3_low_signal: 2 });
const SURGING_SORTS = new Set(['playing_now', 'growth', 'hot', 'momentum', 'rising', 'trending']);

export function compareWave13Projects(
  a: { row: ProjectRow; flags: Wave13RowFlags; urgent: boolean },
  b: { row: ProjectRow; flags: Wave13RowFlags; urgent: boolean },
  tab: string, poolMode: DiscoverPoolMode, rawSort?: string,
): number {
  if (poolMode === 'observation' && !rawSort) {
    const la = LAYER_RANK[String(a.row.signal_layer || '')] ?? 3;
    const lb = LAYER_RANK[String(b.row.signal_layer || '')] ?? 3;
    if (la !== lb) return la - lb;
    const wa = Number(safeJsonParse<Record<string, unknown>>(a.row.endorsement_summary_json, {}).total_weight || 0);
    const wb = Number(safeJsonParse<Record<string, unknown>>(b.row.endorsement_summary_json, {}).total_weight || 0);
    if (wa !== wb) return wb - wa;
    return (Date.parse(b.row.first_seen_at || '') || 0) - (Date.parse(a.row.first_seen_at || '') || 0);
  }
  if (poolMode === 'parked' && !rawSort) {
    const sd = Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0);
    return sd !== 0 ? sd : (Date.parse(b.row.updated_at || '') || 0) - (Date.parse(a.row.updated_at || '') || 0);
  }
  if (poolMode === 'removed_7d' && !rawSort) return (Date.parse(b.row.updated_at || '') || 0) - (Date.parse(a.row.updated_at || '') || 0);
  if (tab === 'tracking' && !rawSort) {
    const aHot = a.urgent || a.flags.hasUnreadUpdate || a.flags.justRewaked ? 1 : 0;
    const bHot = b.urgent || b.flags.hasUnreadUpdate || b.flags.justRewaked ? 1 : 0;
    if (aHot !== bHot) return bHot - aHot;
    if (a.flags.latestUpdateMs !== b.flags.latestUpdateMs) return b.flags.latestUpdateMs - a.flags.latestUpdateMs;
  }
  const effectiveSort = String(rawSort || '').trim().toLowerCase();
  if (effectiveSort === 'latest' || effectiveSort === 'newest') return compareDiscoverProjects(a.row, b.row, tab, effectiveSort);
  if (SURGING_SORTS.has(effectiveSort) || (!effectiveSort && (tab === 'hot' || tab === 'surging'))) {
    if (b.flags.playingNowScore !== a.flags.playingNowScore) return b.flags.playingNowScore - a.flags.playingNowScore;
    if (b.flags.playingNowLatestMs !== a.flags.playingNowLatestMs) return b.flags.playingNowLatestMs - a.flags.playingNowLatestMs;
    const scoutsDiff = (b.flags.mentionScouts72h + b.flags.followScouts72h) - (a.flags.mentionScouts72h + a.flags.followScouts72h);
    if (scoutsDiff !== 0) return scoutsDiff;
    if (b.flags.mentionScouts72h !== a.flags.mentionScouts72h) return b.flags.mentionScouts72h - a.flags.mentionScouts72h;
    if (effectiveSort === 'playing_now' && b.flags.recommendScore !== a.flags.recommendScore) return b.flags.recommendScore - a.flags.recommendScore;
    const effDiff = computeSurgingEffectiveMomentum(b.flags.momentumScore, b.row.sybil_status) - computeSurgingEffectiveMomentum(a.flags.momentumScore, a.row.sybil_status);
    if (effDiff !== 0) return effDiff;
    const dDiff = Number(b.row.followers_24h_delta || 0) - Number(a.row.followers_24h_delta || 0);
    if (dDiff !== 0) return dDiff;
    if (b.flags.latestUpdateMs !== a.flags.latestUpdateMs) return b.flags.latestUpdateMs - a.flags.latestUpdateMs;
  }
  const useRecommend =
    effectiveSort === 'recommend' || effectiveSort === 'recommended' ||
    (!effectiveSort && (poolMode === 'selected' || poolMode === 'featured' || poolMode === 'tracked') && (tab === 'selected' || tab === 'top'));
  if (useRecommend) {
    if (a.flags.zombieWarning !== b.flags.zombieWarning) return a.flags.zombieWarning ? 1 : -1;
    if (b.flags.recommendScore !== a.flags.recommendScore) return b.flags.recommendScore - a.flags.recommendScore;
    if (b.flags.momentumScore !== a.flags.momentumScore) return b.flags.momentumScore - a.flags.momentumScore;
    const fsDiff = (Date.parse(b.row.first_seen_at || '') || 0) - (Date.parse(a.row.first_seen_at || '') || 0);
    if (fsDiff !== 0) return fsDiff;
  }
  return compareDiscoverProjects(a.row, b.row, tab, rawSort);
}
