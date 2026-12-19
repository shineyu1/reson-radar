/**
 * Shared Discover / Special Pool List Item Card Builder (`<= 220` lines).
 * Extracted from `project-presenter.ts` so normal Discover lists and bounded
 * special-pool pages (parked / removed_7d) render byte-identical card fields.
 */

import { resolveLaunchpadBoardColumn, sanitizeDisplayName, sanitizeUserFacingText } from '@reson/core';
import { deriveVetoBadges, evaluateProjectActivityStatus, extractParticipationGates, isMilestoneExpiredByTextOrDate, stripFeedOverlapFromNarrative } from '@reson/tools';
import type { DiscoverEnrichedEntry } from './discover-universe-cache.js';
import type { Wave13ListContext } from './project-discover-wave13-loader.js';
import type { CalendarMilestoneLike } from './calendar-utils.js';
import { resolveMilestoneStatus } from './calendar-utils.js';
import { resolveDisplaySignalScore, sanitizeCostBreakdownForProject } from './copy-hygiene.js';
import { extractHeavyweightFields } from './heavyweights-presenter.js';
import { extractWave19ProjectExtras } from './icm-presenter.js';
import { stripProjectItemForFreePaywall, evaluateProjectPaywall } from './paywall.js';
import { selectNextMilestoneForProject, loadLatestSignalsByHandles } from './project-detail-helpers.js';
import { buildWave13CardExtras } from './project-discover-wave13.js';
import { buildProjectMonitoringState } from './project-monitoring-state.js';
import { resolveProjectPoolLevel } from './pool-level-resolver.js';
import { assessBatchProjectVitality } from './project-vitality.js';
import { loadLiveEndorsementsByHandles, projectUserStateDto, safeJsonParse, sanitizeEndorsementsSummary } from './tracking-export.js';
import { buildV3ListCardFields } from './v3-discover-assembly.js';

export interface DiscoverListItemsArgs {
  page: DiscoverEnrichedEntry[];
  latestSignalMap: ReturnType<typeof loadLatestSignalsByHandles>;
  liveEndorsementsMap: ReturnType<typeof loadLiveEndorsementsByHandles>;
  vitalityMap: ReturnType<typeof assessBatchProjectVitality>;
  w13Ctx: Wave13ListContext;
  msByHandle: Map<string, CalendarMilestoneLike[]>;
  isEn: boolean;
  lang: 'zh' | 'en';
  isPro: boolean;
  offset: number;
  nowMs: number;
  env?: Record<string, string | undefined>;
}

export function buildDiscoverListItems(args: DiscoverListItemsArgs): Array<Record<string, unknown>> {
  const { page, latestSignalMap, liveEndorsementsMap, vitalityMap, w13Ctx, msByHandle, isEn, lang, isPro, offset, nowMs, env } = args;
  return page.map((entry, idx) => {
    const { row, userState, urgentEval, costTier, costObj, chainInfo, flags, w21, isPreLaunch, launchStage } = entry;
    const hLower = row.handle.toLowerCase();
    const endorsements = liveEndorsementsMap.get(hLower) ?? sanitizeEndorsementsSummary(row.endorsement_summary_json);
    const latestSig = latestSignalMap.get(hLower) ?? null;
    const sigOccMs = latestSig?.occurred_at ? Date.parse(latestSig.occurred_at) : NaN;
    const ctxSigMs = w13Ctx.latestSignalAtMap.get(hLower) ?? 0;
    const trueActivityAt =
      (Number.isFinite(sigOccMs) && sigOccMs <= nowMs + 300_000 ? latestSig!.occurred_at : '') ||
      (ctxSigMs > 0 ? new Date(ctxSigMs).toISOString() : '') ||
      row.last_rewake_at ||
      row.first_seen_at ||
      row.updated_at;
    const paywall = evaluateProjectPaywall(
      { first_seen_at: row.first_seen_at, created_at: row.created_at, grade: row.grade, pool_tier: row.pool_tier, followers: row.current_followers, first_seen_followers: row.first_seen_followers },
      { isPro, nowMs },
    );

    if (paywall.locked) {
      return stripProjectItemForFreePaywall(
        {
          chain: chainInfo?.slug || row.chain_slug, grade: row.grade, pool_tier: row.pool_tier,
          opportunity_type: row.opportunity_kind, cost_tier: costTier, followers: row.current_followers,
          first_seen_followers: row.first_seen_followers, first_seen_at: row.first_seen_at,
          latest_activity_at: trueActivityAt, sector_narrative: row.sector_narrative, is_pre_launch: isPreLaunch, launch_stage: launchStage,
        },
        {
          lang, smartEndorserCount: endorsements.total,
          institutionalCount: endorsements.institutional_count,
          availableForFreeAt: paywall.available_for_free_at || new Date(nowMs + 48 * 3600 * 1000).toISOString(),
          indexHint: offset + idx,
        }
      );
    }

    const oneLinerRaw = sanitizeUserFacingText(isEn ? (row.one_liner_en || row.one_liner_zh) : row.one_liner_zh, { lang });
    const windowText = sanitizeUserFacingText(isEn ? (row.window_text_en || row.window_text_zh) : row.window_text_zh, { lang });
    const projMilestones = (msByHandle.get(hLower) ?? []) as Array<CalendarMilestoneLike & Record<string, unknown>>;
    const followersNum = row.current_followers ?? row.first_seen_followers ?? 0;
    const nextMs = selectNextMilestoneForProject(projMilestones, nowMs);
    const persistedVeto = safeJsonParse<Record<string, unknown>>(row.veto_badges_json, {});
    const derivedVeto = deriveVetoBadges({
      veto_badges_json: row.veto_badges_json,
      how_to_play: row.how_to_play_zh || row.how_to_play_en,
      one_liner: row.one_liner_zh || row.one_liner_en,
      risk_note: row.risk_note_zh || row.risk_note_en,
      cost_breakdown_json: row.cost_breakdown_json,
    });
    const mergedVeto: Record<string, unknown> = { ...persistedVeto };
    for (const v of derivedVeto.all) {
      if (v.state === 'yes' && !mergedVeto[v.key]) mergedVeto[v.key] = 'yes';
    }
    const participationGates = extractParticipationGates({
      vetoBadges: mergedVeto,
      costDisplay: flags.costDisplay,
      costBreakdown: costObj,
      texts: [row.one_liner_zh, row.one_liner_en, row.how_to_play_zh, row.how_to_play_en, row.risk_note_zh, row.campaign_summary_zh, row.window_text_zh, row.entry_play_tag_zh],
    });
    const expiredProjMilestones = projMilestones
      .filter((m) => {
        const st = resolveMilestoneStatus(m, nowMs);
        return st === 'ended' || isMilestoneExpiredByTextOrDate({
          status: st, starts_at: m.starts_at ? String(m.starts_at) : null, ends_at: m.ends_at ? String(m.ends_at) : null,
          stage_name: String(m.stage_name_zh || m.stage_name || ''), time_label: String(m.time_label_zh || m.time_label || ''),
        }, nowMs);
      })
      .map((m) => ({
        status: 'ended', starts_at: m.starts_at ? String(m.starts_at) : null, ends_at: m.ends_at ? String(m.ends_at) : null,
        stage_name: String(m.stage_name_zh || m.stage_name || ''), time_label: String(m.time_label_zh || m.time_label || ''),
      }));
    const activityStatus = evaluateProjectActivityStatus({
      poolTier: row.pool_tier,
      zombieWarning: flags.zombieWarning,
      activeMilestones: nextMs ? [nextMs] : [],
      endedMilestones: expiredProjMilestones,
      texts: [row.one_liner_zh, row.one_liner_en, row.window_text_zh, row.campaign_summary_zh, row.how_to_play_zh, row.stage],
      stage: row.stage,
      latestSignalAt: latestSig?.occurred_at || null,
      nowMs,
    });
    const oneLiner = stripFeedOverlapFromNarrative(
      oneLinerRaw,
      latestSig ? [latestSig.summary_zh, latestSig.summary_en, latestSig.title_zh, latestSig.title_en].filter(Boolean) : [],
      { handle: row.handle, displayName: row.display_name || row.handle, lang },
    );

    const vitality = vitalityMap.get(hLower) ?? {
      tweet_active: false, follower_growth_active: false, community_active: false,
      last_tweet_at: null, follower_growth_at: null, last_community_at: null, last_vitality_at: null,
      all_three_silent_14d: false, poll_step_days: 3 as const, poll_interval_ms: 3 * 86_400_000, pool_sub_tag: 'obs_step_3d' as const,
    };
    const poolResolved = resolveProjectPoolLevel({
      poolTier: row.pool_tier, grade: row.grade, isUrgent48h: urgentEval.isUrgent48h, isWarming: flags.isWarming,
      backingScore: endorsements.backing_quality?.backing_score, milestones: projMilestones,
      lastVitalityAt: vitality.last_vitality_at, firstSeenAt: row.first_seen_at || row.created_at, nowMs,
    });
    const monitoringState = buildProjectMonitoringState({
      poolTier: row.pool_tier, grade: row.grade, healthStatus: row.health_status,
      zombieFlaggedAt: row.zombie_flagged_at, poolReasonZh: row.pool_reason_zh, poolReasonEn: row.pool_reason_en,
      tokenStatus: row.token_status, sybilStatus: row.sybil_status, boughtAccountScore: row.bought_account_score,
      userWorkState: userState?.workState, hasRecentFeed: Boolean(latestSig), vitality,
    });

    return {
      handle: row.handle, project_handle: row.handle, display_name: sanitizeDisplayName(row.display_name, row.handle),
      avatar_url: row.avatar_url || '', grade: row.grade, pool_tier: row.pool_tier,
      entity_kind: row.entity_kind ?? null, is_independent_launchpad: row.is_independent_launchpad ?? null,
      v3_featured_status: row.v3_featured_status ?? null,
      ...buildV3ListCardFields(entry, endorsements.total),
      pool_level: poolResolved.pool_level, pool_sub_tag: poolResolved.pool_sub_tag,
      chain: chainInfo?.slug || row.chain_slug, chain_label: chainInfo?.name || row.chain_label || row.chain_slug,
      opportunity_type: row.opportunity_kind, cost_tier: costTier,
      cost_breakdown: sanitizeCostBreakdownForProject(costObj, row.how_to_play_zh || ''),
      sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
      one_liner: oneLiner, website_url: row.website_url || '', twitter_url: row.handle ? `https://x.com/${row.handle}` : '',
      anchor: {
        kind: urgentEval.isUrgent48h ? 'window' : 'stage',
        label: urgentEval.isUrgent48h ? (windowText || (isEn ? 'Within 48h' : '48h 急单')) : (windowText || row.stage || (isEn ? 'Watching' : '持续跟踪')),
        urgent: urgentEval.isUrgent48h,
      },
      endorsements, signal_score: resolveDisplaySignalScore(row.signal_score, row.grade),
      followers: followersNum, followers_count: followersNum, first_seen_followers: row.first_seen_followers ?? 0,
      followers_24h_delta: row.followers_24h_delta, followers_24h_pct: row.followers_24h_pct,
      first_seen_at: row.first_seen_at, latest_activity_at: trueActivityAt, latest_signal: latestSig,
      next_milestone: nextMs,
      veto_badges: mergedVeto,
      participation_gates: participationGates,
      activity_status: activityStatus,
      monitoring_mode: monitoringState.mode,
      monitoring_state: monitoringState,
      domain_verification: safeJsonParse<unknown>(row.domain_verification_json, null),
      security_alert: safeJsonParse<unknown>(row.security_alert_json, null),
      funding_verification_status: row.funding_verification_status,
      ...extractHeavyweightFields(row), ...extractWave19ProjectExtras(row, env), ...w21,
      ...buildWave13CardExtras(row, costObj, flags, isEn), is_pre_launch: isPreLaunch, launch_stage: launchStage,
      ...(w21.sector_slug === 'meme_launchpad' ? { launchpad_bucket: resolveLaunchpadBoardColumn({ ...row, launch_stage: launchStage, has_upcoming_milestone: Boolean(nextMs), recent_activity_text: latestSig?.summary_zh || latestSig?.title_zh || '' }) } : {}),
      user_state: projectUserStateDto(userState), paywall_locked: false, locked_meta: null,
    };
  });
}
