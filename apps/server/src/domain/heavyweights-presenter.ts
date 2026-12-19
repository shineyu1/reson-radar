/**
 * Wave 17 — Heavyweights (`大毛精选`) Presenter & Shared Funding Field Projection (<260L).
 * Zero time-decay ranking via `@reson/tools`'s `evaluateHeavyweightEligibility` &
 * `computeEvergreenHeavyweightScore`, returning ProjectSummary-compatible rows for `<ProjectInspector />`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { evaluatePreTgePurityGate, normalizeUserSearchQuery, resolveProjectLaunchStage, sanitizeUserFacingText } from '@reson/core';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import {
  classifyHeavyweightPlayCategory, computeEvergreenHeavyweightScore,
  evaluateHeavyweightEligibility, inferFundingFromProjectText,
  matchesHeavyweightFundingTier, sanitizeEffectiveFundingUsd,
  type HeavyweightFundingTier, type HeavyweightPlayCategory,
} from '@reson/tools';
import { evaluateUrgent48hProject, type CalendarMilestoneLike } from './calendar-utils.js';
import { resolveDisplaySignalScore, sanitizeCostBreakdownForProject } from './copy-hygiene.js';
import {
  buildDiscoverChainFacets, loadLatestSignalsByHandles, normalizeCanonicalChain, selectNextMilestoneForProject,
} from './project-detail-helpers.js';
import { buildWave13CardExtras, computeWave13RowFlags, loadWave13ListContext } from './project-discover-wave13.js';
import { withDbReadCache } from './read-cache.js';
import { hasUserSkippedProjects, matchesDiscoverTimeframe, overlayUserStateOnHeavyweightsResult } from './discover-user-overlay.js';
import {
  attachDiscoverInboxCandidates, computeInboxCounts, evaluateProjectInboxState,
  loadBatchProjectCatalystContext, matchesInboxMode, normalizeInboxMode, resolveProjectLatestCatalystMs,
} from './project-inbox-policy.js';
import { loadBatchProjectMaterialUpdateContext, resolveProjectMaterialUpdate } from './project-material-update.js';
import { loadLiveEndorsementsByHandles, projectUserStateDto, safeJsonParse, sanitizeEndorsementsSummary } from './tracking-export.js';
import { matchesNormalizedProjectSearch } from './project-search.js';
import { hasFreshBoundedMilestone } from './project-playing-now.js';
import type { ProjectRow } from './project-types.js';

export type HeavyweightUserBucket = 'joined_needs_action' | 'unacted' | 'joined_waiting';

export interface HeavyweightListQuery {
  play_category?: string; funding_tier?: HeavyweightFundingTier | string;
  pulse_only?: boolean; tracked_only?: boolean;
  chain?: string; ecosystem?: string; time_window?: string; pre_launch_only?: boolean;
  sort?: string; q?: string; skipped?: boolean;
  inbox_mode?: string; unread_only?: boolean;
  limit?: number; offset?: number; lang: 'zh' | 'en'; isPro: boolean; userId: string | null; nowMs?: number;
}

export function extractHeavyweightFields(row: ProjectRow): {
  funding_amount_usd: number | null; funding_label_zh: string; lead_investors: string[]; entry_play_tag_zh: string;
} {
  const rawLabel = String(row.funding_label_zh || '').trim();
  const usd = sanitizeEffectiveFundingUsd(row.funding_amount_usd, rawLabel);
  const parsedLeads = safeJsonParse<unknown>(row.lead_investors_json || '[]', []);
  let leadInvestors = Array.isArray(parsedLeads) ? parsedLeads.map((x) => String(x || '').trim()).filter(Boolean) : [];
  let fundingLabel = rawLabel;
  if (!usd && !fundingLabel && leadInvestors.length === 0) {
    const inferred = inferFundingFromProjectText([row.one_liner_zh, row.why_worth_zh, row.one_liner_en].filter(Boolean).join(' '));
    if (inferred.hasTextTier1Vc) {
      leadInvestors = inferred.inferredInvestors;
      fundingLabel = inferred.inferredLabelZh;
    }
  }
  return {
    funding_amount_usd: usd,
    funding_label_zh: fundingLabel,
    lead_investors: leadInvestors,
    entry_play_tag_zh: String(row.entry_play_tag_zh || '').trim(),
  };
}

/** SSOT mutual-exclusion check: returns true iff project belongs exclusively in `融资项目` (not `精选早鸟`). */
export function isExclusiveFundedProject(row: ProjectRow): boolean {
  const hw = extractHeavyweightFields(row);
  const fundingText = [row.one_liner_zh, row.why_worth_zh, row.one_liner_en].filter(Boolean).join(' ');
  const elig = evaluateHeavyweightEligibility({
    handle: row.handle, tokenStatus: row.token_status, poolTier: row.pool_tier, grade: row.grade,
    currentFollowers: row.current_followers, firstSeenFollowers: row.first_seen_followers,
    fundingAmountUsd: hw.funding_amount_usd, fundingVerificationStatus: row.funding_verification_status,
    fundingLabelZh: hw.funding_label_zh, leadInvestors: hw.lead_investors, text: fundingText,
  });
  return elig.eligible;
}

function resolveUserBucket(
  userState: UserProjectStateRecord | null, hasUnreadUpdate: boolean, justRewaked: boolean,
): HeavyweightUserBucket {
  if (!userState) return 'unacted';
  const ws = String(userState.workState || '').toLowerCase();
  const cap = String(userState.progressCapsule || '').toLowerCase();
  const isJoined =
    ws === 'tracking' || ws === 'participated' || ws === 'claimable' || ws === 'claimed' ||
    cap === 'participated' || cap === 'claimable' || cap === 'claimed';
  if (!isJoined) return 'unacted';
  return hasUnreadUpdate || justRewaked ? 'joined_needs_action' : 'joined_waiting';
}

export function listHeavyweightProjects(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  query: HeavyweightListQuery,
): ReturnType<typeof listHeavyweightProjectsUncached> {
  const nowMs = query.nowMs ?? Date.now();
  const hasUserInboxFilter = Boolean(normalizeInboxMode(query.inbox_mode) || query.unread_only);
  if (query.userId && !query.skipped && !hasUserInboxFilter && !hasUserSkippedProjects(appDb, query.userId)) {
    const shared = listHeavyweightProjects(appDb, intelDb, { ...query, userId: null, tracked_only: false });
    return overlayUserStateOnHeavyweightsResult(appDb, shared, query.userId, { trackedOnly: query.tracked_only, nowMs });
  }
  const key = `heavyweights:${query.play_category || 'all'}:${query.funding_tier || 'all'}:${query.pulse_only ? 1 : 0}:${query.tracked_only ? 1 : 0}:${query.chain || query.ecosystem || 'all'}:${query.time_window || 'all'}:${query.pre_launch_only ? 1 : 0}:${query.sort || 'evergreen'}:${query.q || ''}:${query.skipped ? 1 : 0}:${query.inbox_mode || ''}:${query.unread_only ? 1 : 0}:${query.offset || 0}:${query.limit || 60}:${query.lang}:${query.isPro ? 1 : 0}:${query.userId || ''}`;
  return withDbReadCache(intelDb, key, 20_000, nowMs, () => listHeavyweightProjectsUncached(appDb, intelDb, query));
}

function listHeavyweightProjectsUncached(appDb: DatabaseSync, intelDb: DatabaseSync, query: HeavyweightListQuery) {
  const nowMs = query.nowMs ?? Date.now();
  const isEn = query.lang === 'en';
  const rows = intelDb.prepare(`
    SELECT * FROM projects
    WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
    ORDER BY signal_score DESC, updated_at DESC LIMIT 2000
  `).all() as unknown as ProjectRow[];

  const w13Ctx = loadWave13ListContext(intelDb, nowMs);
  const catalystCtx = loadBatchProjectCatalystContext(intelDb, nowMs);
  const materialCtx = loadBatchProjectMaterialUpdateContext(intelDb, nowMs);
  const inboxMode = normalizeInboxMode(query.inbox_mode);
  const useLegacyUnreadOnly = !inboxMode && Boolean(query.unread_only);
  const userStateMap = new Map<string, UserProjectStateRecord>();
  if (query.userId) {
    for (const s of new UserProjectStateRepository(appDb).listByUser(query.userId)) {
      userStateMap.set(s.projectHandle.toLowerCase(), s);
    }
  }

  const msByHandle = new Map<string, CalendarMilestoneLike[]>();
  const msRows = intelDb.prepare(`SELECT * FROM project_milestones WHERE status != 'ended'`).all() as unknown as Array<
    CalendarMilestoneLike & { project_handle: string }
  >;
  for (const m of msRows) {
    const h = String(m.project_handle || '').toLowerCase();
    const list = msByHandle.get(h) ?? [];
    list.push(m);
    msByHandle.set(h, list);
  }

  const eligible: Array<{
    row: ProjectRow; userState: UserProjectStateRecord | null;
    urgentEval: ReturnType<typeof evaluateUrgent48hProject>; costTier: string; costObj: Record<string, unknown>;
    chainInfo: ReturnType<typeof normalizeCanonicalChain>; flags: ReturnType<typeof computeWave13RowFlags>;
    hwFields: ReturnType<typeof extractHeavyweightFields>; evergreenScore: number;
    playCategory: HeavyweightPlayCategory; stagePulseActive: boolean; userBucket: HeavyweightUserBucket;
    latestCatalystMs: number; materialUpdate: ReturnType<typeof resolveProjectMaterialUpdate>;
    inbox: ReturnType<typeof evaluateProjectInboxState>;
    launchStage: ReturnType<typeof resolveProjectLaunchStage>; isPreLaunch: boolean; totalSmart: number;
  }> = [];

  for (const p of rows) {
    const h = p.handle.toLowerCase();
    const userState = userStateMap.get(h) ?? null;
    const isSkipped = userState?.workState === 'skipped';
    if (query.skipped) { if (!isSkipped) continue; } else if (isSkipped) { continue; }

    const hwFields = extractHeavyweightFields(p);
    const fundingText = [p.one_liner_zh, p.why_worth_zh, p.one_liner_en].filter(Boolean).join(' ');
    const elig = evaluateHeavyweightEligibility({
      handle: p.handle, tokenStatus: p.token_status, poolTier: p.pool_tier, grade: p.grade,
      currentFollowers: p.current_followers, firstSeenFollowers: p.first_seen_followers,
      fundingAmountUsd: hwFields.funding_amount_usd, fundingVerificationStatus: p.funding_verification_status,
      fundingLabelZh: hwFields.funding_label_zh, leadInvestors: hwFields.lead_investors, text: fundingText,
    });
    if (!elig.eligible) continue;

    if (!p.is_old_protocol_whitelist) {
      const purity = evaluatePreTgePurityGate({
        handle: p.handle, tokenStatus: p.token_status, campaignGen: p.campaign_gen,
        poolTier: p.pool_tier, opportunityKind: p.opportunity_kind,
        followers: p.current_followers, firstSeenFollowers: p.first_seen_followers,
        oneLinerZh: p.one_liner_zh, oneLinerEn: p.one_liner_en, whyWorthZh: p.why_worth_zh,
        whyWorthEn: p.why_worth_en, howToPlayZh: p.how_to_play_zh, howToPlayEn: p.how_to_play_en,
        riskNoteZh: p.risk_note_zh, riskNoteEn: p.risk_note_en,
        campaignPhaseZh: p.campaign_phase_zh, campaignSummaryZh: p.campaign_summary_zh,
      });
      if (!purity.allowInMainDiscover) continue;
    }

    const milestones = msByHandle.get(h) ?? [];
    const urgentEval = evaluateUrgent48hProject(
      { handle: p.handle, pool_tier: p.pool_tier, grade: p.grade, stage: p.stage, window_text: p.window_text_zh, one_liner: p.one_liner_zh },
      nowMs, milestones,
    );
    const costObj = safeJsonParse<Record<string, unknown>>(p.cost_breakdown_json, {});
    const costTier = String(costObj.tier || 'unknown');
    const chainInfo = normalizeCanonicalChain(p.chain_slug, p.chain_label);
    const hasActiveMilestone = hasFreshBoundedMilestone(milestones, nowMs);
    const latestCatalystMs = resolveProjectLatestCatalystMs(p, catalystCtx, nowMs);
    const materialUpdate = resolveProjectMaterialUpdate(p, materialCtx, nowMs);
    const inbox = evaluateProjectInboxState(userState, latestCatalystMs, materialUpdate, nowMs);
    const launchStage = resolveProjectLaunchStage({ ...p, milestones: milestones as Array<Record<string, unknown>> });
    const isPreLaunch = launchStage === 'pre_launch';
    const flags = computeWave13RowFlags(p, userState, w13Ctx, nowMs, {
      isUrgent48h: urgentEval.isUrgent48h, hasActiveMilestone, inbox,
    });

    const playText = [p.one_liner_zh, p.how_to_play_zh, p.window_text_zh, p.stage].filter(Boolean).join(' ');
    const playCategory = classifyHeavyweightPlayCategory(playText, hwFields.entry_play_tag_zh);
    const totalSmart = Math.max(w13Ctx.totalSmartMap.get(h) ?? 0, Number(safeJsonParse<Record<string, unknown>>(p.endorsement_summary_json, {}).total || 0));
    const scored = computeEvergreenHeavyweightScore({
      fundingAmountUsd: hwFields.funding_amount_usd, fundingVerificationStatus: p.funding_verification_status,
      fundingLabelZh: hwFields.funding_label_zh, leadInvestors: hwFields.lead_investors,
      playCategory, entryPlayTagZh: hwFields.entry_play_tag_zh, text: playText,
      justRewaked7d: flags.justRewaked, hasConfirmedActionable48h: w13Ctx.confirmedActionable48hSet.has(h),
      isUrgent48h: urgentEval.isUrgent48h, hasActiveDatedMilestone: hasActiveMilestone, totalSmartScouts: totalSmart,
    });
    const stagePulseActive = Boolean(flags.justRewaked || flags.hasUnreadUpdate || urgentEval.isUrgent48h);
    const userBucket = resolveUserBucket(userState, flags.hasUnreadUpdate, flags.justRewaked);
    eligible.push({
      row: p, userState, urgentEval, costTier, costObj, chainInfo, flags, hwFields,
      evergreenScore: scored.evergreenScore, playCategory, stagePulseActive, userBucket,
      latestCatalystMs, materialUpdate, inbox, launchStage, isPreLaunch, totalSmart,
    });
  }

  const playCounts = { all: eligible.length, deposit_points: 0, testnet: 0, role_quest: 0, waitlist: 0 };
  const fundingTierCounts = { all: eligible.length, mega_10m: 0, tier1_vc: 0, early_under_10m: 0 };
  const bucketCounts = { total: eligible.length, unacted: 0, joined_needs_action: 0, joined_waiting: 0, joined_total: 0, pulse_total: 0 };
  for (const e of eligible) {
    playCounts[e.playCategory] += 1;
    bucketCounts[e.userBucket] += 1;
    if (e.userBucket !== 'unacted') bucketCounts.joined_total += 1;
    if (e.stagePulseActive) bucketCounts.pulse_total += 1;
    const tierInput = {
      fundingAmountUsd: e.hwFields.funding_amount_usd,
      fundingLabelZh: e.hwFields.funding_label_zh,
      leadInvestors: e.hwFields.lead_investors,
    };
    if (matchesHeavyweightFundingTier('mega_10m', tierInput)) fundingTierCounts.mega_10m += 1;
    if (matchesHeavyweightFundingTier('tier1_vc', tierInput)) fundingTierCounts.tier1_vc += 1;
    if (matchesHeavyweightFundingTier('early_under_10m', tierInput)) fundingTierCounts.early_under_10m += 1;
  }
  const chainFacets = buildDiscoverChainFacets(eligible);

  const parsedQ = normalizeUserSearchQuery(query.q);
  const playFilter = String(query.play_category || 'all').trim().toLowerCase();
  const tierFilter = String(query.funding_tier || 'all').trim().toLowerCase();
  const chainRaw = String(query.ecosystem && query.ecosystem !== 'all' ? query.ecosystem : (query.chain || 'all')).trim().toLowerCase();
  const chainFilter = chainRaw && chainRaw !== 'all' ? (normalizeCanonicalChain(chainRaw, chainRaw)?.slug || chainRaw) : '';
  const timeWindowRaw = String(query.time_window || 'all').trim().toLowerCase();

  const filteredBase = eligible.filter((e) => {
    if (query.pre_launch_only && !e.isPreLaunch) return false;
    if (playFilter && playFilter !== 'all' && e.playCategory !== playFilter) return false;
    if (tierFilter && tierFilter !== 'all' && !matchesHeavyweightFundingTier(tierFilter, {
      fundingAmountUsd: e.hwFields.funding_amount_usd,
      fundingLabelZh: e.hwFields.funding_label_zh,
      leadInvestors: e.hwFields.lead_investors,
    })) return false;
    if (query.pulse_only && !e.stagePulseActive) return false;
    if (query.tracked_only && e.userBucket === 'unacted') return false;
    if (chainFilter && (e.chainInfo?.slug || e.row.chain_slug.toLowerCase()) !== chainFilter) return false;
    if (timeWindowRaw && timeWindowRaw !== 'all') {
      const matchedTime = timeWindowRaw === 'today' || timeWindowRaw === '24h' || timeWindowRaw === '1d'
        ? e.flags.isTodayNew || matchesDiscoverTimeframe(e.row.first_seen_at || e.row.created_at, timeWindowRaw, nowMs)
        : matchesDiscoverTimeframe(e.row.first_seen_at || e.row.created_at, timeWindowRaw, nowMs);
      if (!matchedTime) return false;
    }
    const extraHay = `${e.hwFields.funding_label_zh} ${e.hwFields.lead_investors.join(' ')} ${e.hwFields.entry_play_tag_zh}`;
    return matchesNormalizedProjectSearch(e.row, e.chainInfo, parsedQ, extraHay);
  });
  const inboxCounts = computeInboxCounts(filteredBase.map((e) => e.inbox.user_inbox_status));
  const filtered = inboxMode
    ? filteredBase.filter((e) => matchesInboxMode(e.inbox.user_inbox_status, inboxMode))
    : useLegacyUnreadOnly
      ? filteredBase.filter((e) => e.inbox.is_inbox_unread)
      : filteredBase;

  const sortMode = String(query.sort || 'recommended').trim().toLowerCase();
  filtered.sort((a, b) => {
    if (sortMode === 'funding') {
      const fd = (b.hwFields.funding_amount_usd ?? 0) - (a.hwFields.funding_amount_usd ?? 0);
      if (fd !== 0) return fd;
    } else if (sortMode === 'heating' || sortMode === 'playing_now' || sortMode === 'pulse') {
      if (b.flags.playingNowScore !== a.flags.playingNowScore) return b.flags.playingNowScore - a.flags.playingNowScore;
      const pd = (b.stagePulseActive ? 1 : 0) - (a.stagePulseActive ? 1 : 0);
      if (pd !== 0) return pd;
      if (b.flags.latestUpdateMs !== a.flags.latestUpdateMs) return b.flags.latestUpdateMs - a.flags.latestUpdateMs;
    } else if (sortMode === 'latest' || sortMode === 'newest') {
      const fsDiff = (Date.parse(b.row.first_seen_at || b.row.created_at || '') || 0) - (Date.parse(a.row.first_seen_at || a.row.created_at || '') || 0);
      if (fsDiff !== 0) return fsDiff;
    }
    if (b.evergreenScore !== a.evergreenScore) return b.evergreenScore - a.evergreenScore;
    const fd = (b.hwFields.funding_amount_usd ?? 0) - (a.hwFields.funding_amount_usd ?? 0);
    return fd !== 0 ? fd : Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0);
  });

  const offset = Math.max(0, Number(query.offset || 0));
  const limit = Math.min(200, Math.max(1, Number(query.limit || 100)));
  const page = filtered.slice(offset, offset + limit);
  const latestSignalMap = loadLatestSignalsByHandles(intelDb, page.map((e) => e.row.handle));
  const liveEndorsementsMap = loadLiveEndorsementsByHandles(intelDb, page.map((e) => e.row));

  const items = page.map(({ row, userState, urgentEval, costTier, costObj, chainInfo, flags, hwFields, evergreenScore, playCategory, stagePulseActive, userBucket, launchStage, isPreLaunch, totalSmart }) => {
    const hLower = row.handle.toLowerCase();
    const endorsements = liveEndorsementsMap.get(hLower) ?? sanitizeEndorsementsSummary(row.endorsement_summary_json);
    const latestSig = latestSignalMap.get(hLower) ?? null;
    const ctxSigMs = w13Ctx.latestSignalAtMap.get(hLower) ?? 0;
    const trueActivityAt = latestSig?.occurred_at || (ctxSigMs > 0 ? new Date(ctxSigMs).toISOString() : '') || row.last_rewake_at || row.first_seen_at || row.updated_at;
    const oneLiner = sanitizeUserFacingText(isEn ? (row.one_liner_en || row.one_liner_zh) : row.one_liner_zh, { lang: query.lang });
    const windowText = sanitizeUserFacingText(isEn ? (row.window_text_en || row.window_text_zh) : row.window_text_zh, { lang: query.lang });
    const projMilestones = (msByHandle.get(hLower) ?? []) as Array<CalendarMilestoneLike & Record<string, unknown>>;
    const followersNum = row.current_followers ?? row.first_seen_followers ?? 0;

    return {
      handle: row.handle, project_handle: row.handle, display_name: row.display_name || row.handle,
      avatar_url: row.avatar_url || '', grade: row.grade, pool_tier: row.pool_tier,
      chain: chainInfo?.slug || row.chain_slug, chain_label: chainInfo?.name || row.chain_label || row.chain_slug,
      opportunity_type: row.opportunity_kind, cost_tier: costTier,
      cost_breakdown: sanitizeCostBreakdownForProject(costObj, row.how_to_play_zh || ''),
      sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
      one_liner: oneLiner, website_url: row.website_url || '', twitter_url: `https://x.com/${row.handle}`,
      anchor: {
        kind: urgentEval.isUrgent48h ? 'window' : 'stage',
        label: urgentEval.isUrgent48h ? (windowText || (isEn ? 'Within 48h' : '48h 急单')) : (windowText || row.stage || (isEn ? 'Evergreen' : '长线埋伏')),
        urgent: urgentEval.isUrgent48h,
      },
      endorsements, signal_score: resolveDisplaySignalScore(row.signal_score, row.grade),
      smart_followers: Math.max(totalSmart, Number(endorsements.total || 0)),
      resonance_score: flags.recommendScore,
      followers: followersNum, followers_count: followersNum, first_seen_followers: row.first_seen_followers ?? 0,
      followers_24h_delta: row.followers_24h_delta, followers_24h_pct: row.followers_24h_pct,
      first_seen_at: row.first_seen_at, latest_activity_at: trueActivityAt, latest_signal: latestSig,
      next_milestone: selectNextMilestoneForProject(projMilestones, nowMs),
      veto_badges: safeJsonParse<unknown>(row.veto_badges_json, {}),
      domain_verification: safeJsonParse<unknown>(row.domain_verification_json, null),
      security_alert: safeJsonParse<unknown>(row.security_alert_json, null),
      funding_verification_status: row.funding_verification_status,
      ...hwFields, evergreen_score: evergreenScore, play_category: playCategory,
      stage_pulse_active: stagePulseActive, pulse_locked_for_free: Boolean(!query.isPro && stagePulseActive), user_bucket: userBucket,
      ...buildWave13CardExtras(row, costObj, flags, isEn), is_pre_launch: isPreLaunch, launch_stage: launchStage,
      user_state: projectUserStateDto(userState), paywall_locked: false, locked_meta: null,
    };
  });

  const unreadCount = filtered.filter((e) => e.inbox.is_inbox_unread).length;
  const todayNewCount = filteredBase.filter((e) => e.flags.isTodayNew).length;
  const todayActiveCount = filteredBase.filter((e) => e.flags.isUpdated || (e.flags.latestUpdateMs > 0 && nowMs - e.flags.latestUpdateMs <= 24 * 3600_000)).length;
  const result = {
    items, total: filtered.length, unread_count: unreadCount, inbox_counts: inboxCounts,
    today_new_count: todayNewCount, today_active_count: todayActiveCount,
    offset, limit, has_more: offset + page.length < filtered.length,
    chains: chainFacets, counts: bucketCounts,
    facets: { chains: chainFacets, play_counts: playCounts, funding_tier_counts: fundingTierCounts, inbox_counts: inboxCounts },
  };
  attachDiscoverInboxCandidates(result, filteredBase.map((e) => ({ handle: e.row.handle.toLowerCase(), latestCatalystMs: e.latestCatalystMs, materialUpdate: e.materialUpdate })));
  return result;
}
