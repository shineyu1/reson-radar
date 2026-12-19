/**
 * Action Calendar & Today Summary Routes (`/api/v1/calendar`, `/api/v1/today`).
 * - Deduplicates milestones per `(project_handle, normalized_day)` & normalized TBA title
 * - Enriches every item with action category, cost tier, avatar/website, effective_at, is_tracked
 * - Moves stale one-shot milestones out of `ongoing` into `recently_ended`, filters TBA noise
 * - Strictly sorts dated buckets chronologically (`effective_at ASC`, tie-breaking by Grade)
 */

import { isSoftDiscontinuedOrNoRetailOpportunity, sanitizeUserFacingText } from '@reson/core';
import { UserProjectStateRepository } from '@reson/db';
import {
  buildCalendarDedupKey,
  classifyCalendarActionType,
  cleanCalendarStageCopy,
  computeEffectiveAt,
  gradeSortRank,
  inferCalendarCostTag,
  isLowValueCalendarPromo,
  isNonActionableCalendarNoise,
  isNonExecutableCalendarPromo,
  isStaleOneShotMilestone,
  normalizeCalendarTimestampIso,
  sortCalendarItemsChronologically,
} from '../domain/calendar-enricher.js';
import {
  loadActiveCalendarMilestoneRows,
  loadSynthesizedProjectCalendarRows,
  type MilestoneWithProject,
} from '../domain/calendar-project-sync.js';
import {
  classifyCalendarBucket,
  parseRawTimestampMs,
  resolveMilestoneStatus,
  type CalendarMilestoneLike,
} from '../domain/calendar-utils.js';
import { evaluateProjectPaywall, formatFollowersBand } from '../domain/paywall.js';
import { buildDiscoverChainFacets, normalizeCanonicalChain } from '../domain/project-detail-helpers.js';
import { withDbReadCache } from '../domain/read-cache.js';
import { listProjectCampaigns } from '../domain/project-campaigns.js';
import { normalizeUtcToBeijingCopy } from '../domain/v3-timing-ssot.js';
import type { RouteDef } from '../types.js';

interface CalendarItem {
  id: number | string; project_handle: string | null; display_name: string;
  avatar_url: string | null; website_url: string | null; chain: string; chain_label: string;
  grade: string; stage_key?: string; stage_name: string; time_label?: string;
  action_category: string; action_label_zh: string; action_label_en: string;
  cost_tier: string; cost_label_zh: string; status: string;
  starts_at: string | null; ends_at: string | null; effective_at: string | null;
  previous_time_iso: string | null; rescheduled?: boolean; entry_url: string | null;
  is_urgent_48h: boolean; is_tracked: boolean; paywall_locked: boolean;
  locked_meta?: { followers_band: string; available_for_free_at: string | null };
}

function buildCalendarPayload(
  ctx: Parameters<RouteDef['handler']>[0],
  scope: 'all' | 'mine',
  chainFilter: string
) {
  const nowMs = ctx.deps.nowFn();
  const key = `calendar:${scope}:${chainFilter || 'all'}:${ctx.auth.lang}:${ctx.auth.is_pro ? 1 : 0}:${ctx.auth.activeUserId || ''}`;
  return withDbReadCache(ctx.deps.intelDb, key, 20_000, nowMs, () => buildCalendarPayloadUncached(ctx, scope, chainFilter));
}

function buildCalendarPayloadUncached(
  ctx: Parameters<RouteDef['handler']>[0],
  scope: 'all' | 'mine',
  chainFilter: string
) {
  const nowMs = ctx.deps.nowFn();
  const isEn = ctx.auth.lang === 'en';
  const normFilter = chainFilter
    ? (normalizeCanonicalChain(chainFilter, chainFilter)?.slug || chainFilter)
    : '';

  const trackedSet = new Set<string>();
  if (ctx.auth.activeUserId) {
    const repo = new UserProjectStateRepository(ctx.deps.appDb);
    for (const s of repo.listByUser(ctx.auth.activeUserId)) {
      if (['tracking', 'participated', 'claimable'].includes(s.workState)) {
        trackedSet.add(s.projectHandle.toLowerCase());
      }
    }
  }

  const rows = loadActiveCalendarMilestoneRows(ctx.deps.intelDb);

  const urgent_48h: CalendarItem[] = [];
  const today_24h: CalendarItem[] = [];
  const this_week: CalendarItem[] = [];
  const ongoing: CalendarItem[] = [];
  const later: CalendarItem[] = [];
  const tba: CalendarItem[] = [];
  const recently_ended: CalendarItem[] = [];
  const seenStageDay = new Set<string>();
  const seenHandleTitle = new Set<string>();
  const coveredHandles = new Set<string>();
  const promotedHandles = new Set<string>();
  const urgentHandleTimes = new Map<string, number[]>();
  const weekRawHandle = new WeakMap<CalendarItem, string>();
  const chainRowsForFacets: Array<{ chainInfo: ReturnType<typeof normalizeCanonicalChain> }> = [];

  const ingestRow = (r: MilestoneWithProject, isSynthesized: boolean) => {
    const handleLower = r.project_handle.toLowerCase();
    if (scope === 'mine' && !trackedSet.has(handleLower)) return;
    if (!trackedSet.has(handleLower) && isSoftDiscontinuedOrNoRetailOpportunity({ one_liner_zh: r.one_liner_zh })) return;

    const status = resolveMilestoneStatus(r, nowMs);
    if (status === 'ended') return;

    const classified = classifyCalendarBucket(
      {
        handle: r.project_handle,
        pool_tier: r.pool_tier,
        grade: r.grade,
        stage: r.stage_name_zh || r.stage_name_en || r.project_stage || undefined,
        window_text: r.window_text_zh || undefined,
        one_liner: r.one_liner_zh || undefined,
        starts_at: r.starts_at,
        ends_at: r.ends_at,
      },
      nowMs,
      [r as CalendarMilestoneLike]
    );
    if (classified.bucket === 'expired') return;

    const rawStage = isEn ? (r.stage_name_en || r.stage_name_zh) : r.stage_name_zh;
    if (scope === 'all' && !trackedSet.has(handleLower) && isLowValueCalendarPromo(r.stage_name_zh || r.stage_name_en, handleLower)) {
      return;
    }
    const rawTime = isEn ? (r.time_label_en || r.time_label_zh) : r.time_label_zh;
    const isStaleOngoing = classified.bucket === 'ongoing' && isStaleOneShotMilestone(r, nowMs);
    if (!classified.isUrgent48h && classified.bucket === 'tba' && isNonActionableCalendarNoise(rawStage, r.stage_key)) {
      return;
    }

    const dedupKey = buildCalendarDedupKey(handleLower, r.starts_at, r.ends_at, r.stage_key, r.stage_name_zh || r.stage_name_en, nowMs);
    const titleFp = cleanCalendarStageCopy(String(r.stage_name_zh || r.stage_name_en || ''), nowMs)
      .toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 22);
    const handleTitleKey = titleFp ? `${handleLower}:${isStaleOngoing ? 'ended' : classified.bucket}:${titleFp}` : '';
    if ((!isStaleOngoing && seenStageDay.has(dedupKey)) || (handleTitleKey && seenHandleTitle.has(handleTitleKey))) return;
    if (!isStaleOngoing) seenStageDay.add(dedupKey);
    if (handleTitleKey) seenHandleTitle.add(handleTitleKey);

    const chainInfo = normalizeCanonicalChain(r.chain_slug, r.chain_label);
    if (!isStaleOngoing) chainRowsForFacets.push({ chainInfo });
    const canonicalSlug = chainInfo?.slug || String(r.chain_slug || '').toLowerCase();
    const canonicalLabel = chainInfo?.name || (r.chain_label && /^[a-z0-9-]+$/.test(r.chain_label)
      ? r.chain_label.replace(/(^|-)([a-z])/g, (_, sep: string, c: string) => `${sep ? ' ' : ''}${c.toUpperCase()}`)
      : (r.chain_label || canonicalSlug));
    if (normFilter && canonicalSlug !== normFilter) return;

    const paywall = evaluateProjectPaywall(
      {
        first_seen_at: r.first_seen_at,
        grade: r.grade,
        pool_tier: r.pool_tier,
        followers: r.current_followers,
        first_seen_followers: r.first_seen_followers,
      },
      { isPro: ctx.auth.is_pro, nowMs }
    );

    const isPromoNonExec = isNonExecutableCalendarPromo(r.stage_name_zh || r.stage_name_en, r.stage_key);
    const effectiveUrgent48h = classified.isUrgent48h && !isPromoNonExec;
    const normStartsAt = normalizeCalendarTimestampIso(r.starts_at, nowMs);
    const normEndsAt = normalizeCalendarTimestampIso(r.ends_at, nowMs);
    const effectiveAt = computeEffectiveAt(normStartsAt, normEndsAt, nowMs);
    const actionMeta = classifyCalendarActionType(r.stage_name_zh || r.stage_name_en, r.stage_key, r.one_liner_zh || undefined);
    const costMeta = inferCalendarCostTag(r.stage_name_zh || r.stage_name_en, r.cost_breakdown_json, r.how_to_play_zh);

    const item: CalendarItem = paywall.locked
      ? {
          id: `locked_ms_${r.id}`,
          project_handle: null,
          display_name: isEn ? 'Early Project Event (Pro 48h)' : '早期项目活动（48h Pro 窗口）',
          avatar_url: null,
          website_url: null,
          chain: canonicalSlug,
          chain_label: canonicalLabel,
          grade: r.grade,
          stage_name: isEn ? 'Upcoming Milestone' : '关键节点',
          action_category: 'other',
          action_label_zh: '生态动态',
          action_label_en: 'Eco Event',
          cost_tier: 'unknown',
          cost_label_zh: '',
          status: isStaleOngoing ? 'ended' : status,
          starts_at: normStartsAt,
          ends_at: normEndsAt,
          effective_at: effectiveAt,
          previous_time_iso: null,
          entry_url: null,
          is_urgent_48h: effectiveUrgent48h,
          is_tracked: false,
          paywall_locked: true,
          locked_meta: {
            followers_band: formatFollowersBand(r.first_seen_followers ?? r.current_followers),
            available_for_free_at: paywall.available_for_free_at,
          },
        }
      : {
          id: r.id,
          project_handle: r.project_handle,
          display_name: r.display_name || r.project_handle,
          avatar_url: r.avatar_url || null,
          website_url: r.website_url || null,
          chain: canonicalSlug,
          chain_label: canonicalLabel,
          grade: r.grade,
          stage_key: r.stage_key,
          stage_name: normalizeUtcToBeijingCopy(cleanCalendarStageCopy(sanitizeUserFacingText(rawStage, { lang: ctx.auth.lang }), nowMs)),
          time_label: normalizeUtcToBeijingCopy(cleanCalendarStageCopy(sanitizeUserFacingText(rawTime, { lang: ctx.auth.lang }), nowMs)),
          action_category: actionMeta.category,
          action_label_zh: actionMeta.label_zh,
          action_label_en: actionMeta.label_en,
          cost_tier: costMeta.cost_tier,
          cost_label_zh: costMeta.cost_label_zh,
          status: isStaleOngoing ? 'ended' : status,
          starts_at: normStartsAt,
          ends_at: normEndsAt,
          effective_at: effectiveAt,
          previous_time_iso: r.previous_starts_at || null,
          rescheduled: Boolean(r.previous_starts_at && normStartsAt && r.previous_starts_at !== normStartsAt),
          entry_url: r.entry_url || null,
          is_urgent_48h: effectiveUrgent48h,
          is_tracked: trackedSet.has(handleLower),
          paywall_locked: false,
        };

    if (isStaleOngoing) {
      coveredHandles.add(handleLower);
      recently_ended.push(item);
    } else if (effectiveUrgent48h) {
      coveredHandles.add(handleLower);
      if (isSynthesized) promotedHandles.add(handleLower);
      urgent_48h.push(item);
      const effMs = parseRawTimestampMs(effectiveAt, nowMs);
      if (effMs !== null) {
        const arr = urgentHandleTimes.get(handleLower) ?? [];
        arr.push(effMs);
        urgentHandleTimes.set(handleLower, arr);
      }
      if (classified.bucket === 'today_24h') today_24h.push(item);
    } else if (classified.isUrgent48h && isPromoNonExec) {
      coveredHandles.add(handleLower);
      if (classified.bucket === 'ongoing') ongoing.push(item);
      else { weekRawHandle.set(item, handleLower); this_week.push(item); }
    } else if (classified.bucket === 'today_24h') {
      coveredHandles.add(handleLower);
      if (isSynthesized) promotedHandles.add(handleLower);
      today_24h.push(item);
    } else if (classified.bucket === 'this_week') {
      coveredHandles.add(handleLower);
      if (isSynthesized) promotedHandles.add(handleLower);
      weekRawHandle.set(item, handleLower);
      this_week.push(item);
    } else if (classified.bucket === 'ongoing') {
      coveredHandles.add(handleLower);
      if (isSynthesized) promotedHandles.add(handleLower);
      ongoing.push(item);
    } else if (classified.bucket === 'later') {
      coveredHandles.add(handleLower);
      if (isSynthesized) promotedHandles.add(handleLower);
      later.push(item);
    } else {
      tba.push(item);
    }
  };

  for (const r of rows) ingestRow(r, false);
  for (const r of loadSynthesizedProjectCalendarRows(ctx.deps.intelDb, nowMs, coveredHandles)) {
    ingestRow(r, true);
  }

  const dedupedTba = promotedHandles.size > 0
    ? tba.filter((item) => !item.project_handle || !promotedHandles.has(item.project_handle.toLowerCase()))
    : tba;

  const dedupedWeek = this_week.filter((item) => {
    const h = weekRawHandle.get(item) || String(item.project_handle || '').toLowerCase();
    const uTimes = h ? urgentHandleTimes.get(h) : undefined;
    if (!uTimes || uTimes.length === 0) return true;
    const wMs = parseRawTimestampMs(item.effective_at || item.starts_at || item.ends_at, nowMs);
    if (wMs === null) return true;
    return !uTimes.some((uMs) => Math.abs(wMs - uMs) <= 36 * 3600_000);
  });

  const sortedUrgent = sortCalendarItemsChronologically(urgent_48h, nowMs);
  const sortedToday = sortCalendarItemsChronologically(today_24h, nowMs);
  const sortedWeek = sortCalendarItemsChronologically(dedupedWeek, nowMs);
  const sortedLater = sortCalendarItemsChronologically(later, nowMs);
  const sortedOngoing = [...ongoing].sort((a, b) => {
    const gr = gradeSortRank(a.grade) - gradeSortRank(b.grade);
    if (gr !== 0) return gr;
    const aMs = parseRawTimestampMs(a.starts_at, nowMs) ?? 0;
    const bMs = parseRawTimestampMs(b.starts_at, nowMs) ?? 0;
    return bMs - aMs;
  });
  const sortedTba = [...dedupedTba].sort((a, b) => gradeSortRank(a.grade) - gradeSortRank(b.grade));
  const sortedEnded = [...recently_ended]
    .sort((a, b) => {
      const aMs = parseRawTimestampMs(a.ends_at || a.starts_at, nowMs) ?? 0;
      const bMs = parseRawTimestampMs(b.ends_at || b.starts_at, nowMs) ?? 0;
      return bMs - aMs;
    })
    .slice(0, 20);

  let calendarCampaigns: ReturnType<typeof listProjectCampaigns> = [];
  try {
    calendarCampaigns = listProjectCampaigns(ctx.deps.intelDb, { calendarOnly: true, nowMs });
    if (scope === 'mine') calendarCampaigns = calendarCampaigns.filter((c) => trackedSet.has(c.project_handle.toLowerCase()));
  } catch { /* minimal test schema */ }

  return {
    scope,
    timezone: 'UTC+8',
    chains: buildDiscoverChainFacets(chainRowsForFacets),
    urgent_48h: sortedUrgent,
    today_24h: sortedToday,
    this_week: sortedWeek,
    ongoing: sortedOngoing,
    later: sortedLater,
    tba: sortedTba,
    recently_ended: sortedEnded,
    calendar_campaigns: calendarCampaigns,
    counts: {
      urgent_48h: sortedUrgent.length,
      today_24h: sortedToday.length,
      this_week: sortedWeek.length,
      ongoing: sortedOngoing.length,
      later: sortedLater.length,
      tba: sortedTba.length,
      recently_ended: sortedEnded.length,
      campaigns: calendarCampaigns.length,
    },
  };
}

export const calendarRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/calendar',
    access: 'public',
    handler: (ctx) => {
      const scope = ctx.url.searchParams.get('scope') === 'mine' ? 'mine' : 'all';
      const chain = (ctx.url.searchParams.get('chain') || ctx.url.searchParams.get('ecosystem') || '').trim().toLowerCase();
      return { data: buildCalendarPayload(ctx, scope, chain) };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/today',
    access: 'public',
    handler: (ctx) => {
      const cal = buildCalendarPayload(ctx, 'all', '');
      return {
        data: {
          urgent_48h: cal.urgent_48h.slice(0, 12),
          ongoing_count: cal.counts.ongoing,
          counts: cal.counts,
        },
      };
    },
  },
];
