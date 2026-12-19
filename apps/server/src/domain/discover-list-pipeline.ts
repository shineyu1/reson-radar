/**
 * Shared Discover List Filtering / Facets / Sorting / Pagination Pipeline (`<= 300` lines).
 * Shared by normal Discover lists and special-pool (parked / removed_7d) responses.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { UserProjectStateRecord } from '@reson/db';
import { isNonProtocolEntityKind, normalizeUserSearchQuery, passesForegroundAiGate } from '@reson/core';
import type { CalendarMilestoneLike } from './calendar-utils.js';
import { buildDiscoverChainFacets, loadLatestSignalsByHandles, normalizeCanonicalChain } from './project-detail-helpers.js';
import { canUseCrossPoolQuickViews, isCrossPoolActiveProjectRow, resolveDiscoverQuickViews } from './discover-quick-views.js';
import { buildDiscoverListItems } from './discover-list-items.js';
import type { DiscoverEnrichedEntry } from './discover-universe-cache.js';
import { isExclusiveFundedProject } from './heavyweights-presenter.js';
import { matchesNormalizedProjectSearch } from './project-search.js';
import { matchesDiscoverCostTier, matchesDiscoverTabAndCost, type DiscoverPoolMode } from './project-discover-wave13.js';
import { assessBatchProjectVitality } from './project-vitality.js';
import { loadLiveEndorsementsByHandles, safeJsonParse } from './tracking-export.js';
import { matchesDiscoverTimeframe } from './discover-user-overlay.js';
import { attachDiscoverInboxCandidates, normalizeInboxMode, type ProjectCatalystContext } from './project-inbox-policy.js';
import type { BatchMaterialUpdateContext } from './project-material-update.js';
import type { ProjectFilterQuery } from './project-types.js';
import type { Wave13ListContext } from './project-discover-wave13-loader.js';
import type { V3ListEnrichmentContext } from './v3-list-context.js';
import { applyV3FilterCountsAndSort, type V3ScopeCountsDto } from './v3-discover-assembly.js';
import { buildWave21DiscoverFacetsAndBrief } from './wave21-discover-extras.js';
import { normalizeV3Category } from './v3-project-filters.js';

export interface DiscoverListPipelineArgs {
  intelDb: DatabaseSync;
  enriched: DiscoverEnrichedEntry[];
  allUniverseEntries: DiscoverEnrichedEntry[];
  userStateMap: Map<string, UserProjectStateRecord>;
  msByHandle: Map<string, CalendarMilestoneLike[]>;
  v3Ctx: V3ListEnrichmentContext;
  w13Ctx: Wave13ListContext;
  catalystCtx: ProjectCatalystContext;
  materialCtx: BatchMaterialUpdateContext;
  query: ProjectFilterQuery;
  tab: string;
  poolMode: DiscoverPoolMode;
  isEn: boolean;
  nowMs: number;
}

export function buildDiscoverListResponse(args: DiscoverListPipelineArgs) {
  const { intelDb, enriched, allUniverseEntries, userStateMap, msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx, query, tab, poolMode, isEn, nowMs } = args;
  void userStateMap; void catalystCtx; void materialCtx;

  let urgentCount = 0;
  let early1kCount = 0;
  for (const e of enriched) {
    if (e.urgentEval.isUrgent48h) urgentCount += 1;
    if (e.isEarly1k) early1kCount += 1;
  }

  const scopeEligible = allUniverseEntries.filter(
    (e) => e.userState?.workState !== 'skipped' && e.inbox.user_inbox_status !== 'muted',
  );
  const scopeCounts: V3ScopeCountsDto = {
    selected: scopeEligible.filter((e) => e.isSelectedForeground).length,
    all: scopeEligible.filter((e) => e.isAllForeground && !e.isSoftDiscontinued).length,
  };

  const parsedQ = normalizeUserSearchQuery(query.q);
  const hasSearchQuery = Boolean(String(query.q || '').trim());
  const qv = normalizeV3Category(query.category || query.quick_view || query.sector);
  const sectorFilter = qv === 'meme_launchpad' || qv === 'gamefi' || qv === 'nft' ? qv : String(query.sector || '').trim().toLowerCase();
  const allowCrossPoolQuickViews = tab !== 'all' && !String(query.category || '').trim() && canUseCrossPoolQuickViews(poolMode, tab);
  const digestFilter = String(query.digest || '').trim().toLowerCase();
  const inboxMode = normalizeInboxMode(query.inbox_mode);
  const useLegacyUnreadOnly = !inboxMode && Boolean(query.unread_only);
  const rawEco = query.ecosystem || (qv === 'btc_eco' ? 'bitcoin' : '');
  const ecoFilterSlug = rawEco ? (normalizeCanonicalChain(rawEco, rawEco)?.slug || rawEco.trim().toLowerCase()) : '';

  const preEcosystemFiltered = enriched.filter((e) => {
    const { row, userState, urgentEval, isEarly1k, costTier, costObj, chainInfo, flags, inbox, isPreLaunch } = e;
    const isSkipped = userState?.workState === 'skipped';
    if (query.skipped) { if (!isSkipped) return false; } else if (isSkipped) { return false; }
    if (isNonProtocolEntityKind(row.entity_kind)) return false;
    if (query.pre_launch_only && !isPreLaunch) return false;
    if (useLegacyUnreadOnly && !inbox.is_inbox_unread) return false;

    if (tab === 'tracking') {
      if (!query.userId || !userState || !['tracking', 'participated', 'claimable', 'claimed'].includes(userState.workState)) return false;
      if (query.cost_tier && !matchesDiscoverTabAndCost(row, flags, 'selected', nowMs, query.cost_tier, costTier, costObj)) return false;
    } else if (poolMode === 'observation') {
      if (row.pool_tier.toLowerCase() !== 'observation') return false;
      if (query.cost_tier && !matchesDiscoverTabAndCost(row, flags, 'selected', nowMs, query.cost_tier, costTier, costObj)) return false;
    } else if (poolMode === 'parked') {
      if (row.pool_tier.toLowerCase() !== 'parked') return false;
    } else if (poolMode === 'removed_7d') {
      if (!flags.isRemoved7d) return false;
    } else if (tab === 'all' && poolMode === 'selected') {
      if (!e.isAllForeground || (!hasSearchQuery && e.isSoftDiscontinued)) return false;
      if (query.cost_tier && !matchesDiscoverCostTier(query.cost_tier, costTier, flags.costDisplay.mode)) return false;
    } else if (tab === 'selected' && poolMode === 'selected' && !hasSearchQuery) {
      if (!e.isSelectedForeground) return false;
      if (query.cost_tier && !matchesDiscoverCostTier(query.cost_tier, costTier, flags.costDisplay.mode)) return false;
    } else {
      if (!e.hasFeaturedCampaign) {
        if (!matchesDiscoverTabAndCost(row, flags, tab, nowMs, query.cost_tier, costTier, costObj)) return false;
        if ((poolMode === 'featured' || poolMode === 'tracked') && row.pool_tier.toLowerCase() !== poolMode) return false;
        if (!hasSearchQuery && tab !== 'all' && isExclusiveFundedProject(row)) return false;
      }
    }

    if (query.opportunity_type && row.opportunity_kind.toLowerCase() !== query.opportunity_type.toLowerCase()) return false;
    if (query.urgent_48h && !urgentEval.isUrgent48h) return false;
    if (query.early_1k && !isEarly1k) return false;
    const hasFundedCamp = Number(v3Ctx.activeCampaignsByHandle.get(row.handle.toLowerCase())?.has_funding_badge || 0) === 1;
    if (query.has_funding && Number(row.has_funding_badge || 0) !== 1 && Number(row.funding_amount_usd || 0) <= 0 && !hasFundedCamp) return false;
    if (!matchesNormalizedProjectSearch(row, chainInfo, parsedQ)) return false;
    return true;
  });

  const crossPoolUniverse = allowCrossPoolQuickViews
    ? allUniverseEntries.filter(({ row, userState, urgentEval, isEarly1k, costTier, chainInfo, flags, inbox, isPreLaunch }) => {
        if (!isCrossPoolActiveProjectRow(row)) return false;
        const isSkipped = userState?.workState === 'skipped';
        if (query.skipped) { if (!isSkipped) return false; } else if (isSkipped) return false;
        if (isNonProtocolEntityKind(row.entity_kind) || !passesForegroundAiGate(row)) return false;
        if (query.pre_launch_only && !isPreLaunch) return false;
        if (useLegacyUnreadOnly && !inbox.is_inbox_unread) return false;
        if (!matchesDiscoverCostTier(query.cost_tier, costTier, flags.costDisplay.mode)) return false;
        if (query.opportunity_type && row.opportunity_kind.toLowerCase() !== query.opportunity_type.toLowerCase()) return false;
        if (query.urgent_48h && !urgentEval.isUrgent48h) return false;
        if (query.early_1k && !isEarly1k) return false;
        if (query.has_funding && Number(row.has_funding_badge || 0) !== 1 && Number(row.funding_amount_usd || 0) <= 0) return false;
        if (!String(query.q || '').trim() && isExclusiveFundedProject(row)) return false;
        return matchesNormalizedProjectSearch(row, chainInfo, parsedQ);
      })
    : [];

  const endorseFilter = String(query.endorsement || '').trim().toLowerCase();
  const matchesPostFilters = (e: (typeof enriched)[number]): boolean => {
    if (query.exclude_sybil && e.w21.sybil_status === 'suspected_farm') return false;
    if (query.min_smart && query.min_smart > 0) {
      const smartCount = Math.max(w13Ctx.totalSmartMap.get(e.row.handle.toLowerCase()) ?? 0, Number(safeJsonParse<Record<string, unknown>>(e.row.endorsement_summary_json, {}).total || 0));
      if (smartCount < query.min_smart) return false;
    }
    if (endorseFilter && endorseFilter !== 'all') {
      const ins = w13Ctx.totalInsiderMap.get(e.row.handle.toLowerCase()) ?? 0;
      const hasFund = Number(e.row.funding_amount_usd || 0) > 0 || Boolean(String(e.row.funding_label_zh || '').trim());
      if ((endorseFilter === 'vc' || endorseFilter === 'funded') && !(hasFund || ins >= 2)) return false;
      if (endorseFilter === 'eco' && !(ins >= 1 || /官方|生态支持|基金会|孵化/i.test(`${e.row.why_worth_zh || ''} ${e.row.funding_label_zh || ''}`))) return false;
    }
    if (query.timeframe && query.timeframe !== 'all') {
      const tfLower = String(query.timeframe).trim().toLowerCase();
      const matched = tfLower === 'today' || tfLower === '24h' || tfLower === '1d'
        ? e.flags.isTodayNew || matchesDiscoverTimeframe(e.row.first_seen_at || e.row.created_at, query.timeframe, nowMs)
        : matchesDiscoverTimeframe(e.row.first_seen_at || e.row.created_at, query.timeframe, nowMs);
      if (!matched) return false;
    }
    if (digestFilter === 'today_new' && !e.flags.isTodayNew) return false;
    if (digestFilter === 'updated' && !e.flags.isUpdated) return false;
    if (digestFilter === 'unread' && !e.flags.isUnread) return false;
    return true;
  };

  const quickViewRes = resolveDiscoverQuickViews({
    allowCrossPool: allowCrossPoolQuickViews,
    filters: { sectorFilter, ecoFilterSlug },
    defaultEntries: preEcosystemFiltered,
    crossPoolUniverse,
    matchesPostFilters,
  });
  const facetBase = quickViewRes.filteredBase;
  const digestCounts = {
    today_new: facetBase.filter((e) => e.flags.isTodayNew).length,
    updated: facetBase.filter((e) => e.flags.isUpdated).length,
    unread: facetBase.filter((e) => e.flags.isUnread).length,
    observation_count: w13Ctx.observationCount,
    parked_count: w13Ctx.parkedCount,
    removed_7d_count: w13Ctx.removed7dCount,
  };
  const chainFacets = buildDiscoverChainFacets(quickViewRes.chainFacetBase, {
    countOverrides: quickViewRes.chainCountOverrides,
  });
  const { sector_facets, morning_brief } = buildWave21DiscoverFacetsAndBrief(
    preEcosystemFiltered.map((e) => ({ row: e.row, isTodayNew: e.flags.isTodayNew, w21: e.w21, flags: e.flags })),
    {
      isPro: query.isPro,
      nowMs,
      ...(quickViewRes.sectorCountOverrides ? { sectorCountOverrides: quickViewRes.sectorCountOverrides } : {}),
    },
  );
  const postFilteredBase = facetBase.filter(matchesPostFilters);
  const categoryFacetEntries = allowCrossPoolQuickViews && quickViewRes.activeCrossPoolViews.length > 0
    ? preEcosystemFiltered.filter(matchesPostFilters)
    : postFilteredBase;
  const { filtered, inboxCounts, scopeCounts: resolvedScopeCounts, categoryCounts, stageCounts, accessCounts } = applyV3FilterCountsAndSort({
    entries: postFilteredBase,
    categoryEntries: categoryFacetEntries,
    scopeCounts,
    query,
    tab,
    poolMode,
    inboxMode,
    nowMs,
  });

  const total = filtered.length;
  const unreadCount = filtered.filter((e) => e.inbox.is_inbox_unread).length;
  const offset = Math.max(0, Number(query.offset || 0));
  const limit = Math.min(300, Math.max(1, Number(query.limit || 40)));
  const page = filtered.slice(offset, offset + limit);
  const latestSignalMap = loadLatestSignalsByHandles(intelDb, page.map((e) => e.row.handle));
  const liveEndorsementsMap = loadLiveEndorsementsByHandles(intelDb, page.map((e) => e.row), { isOwner: Boolean(query.isOwner) });
  const vitalityMap = assessBatchProjectVitality(intelDb, page.map((e) => e.row), nowMs);
  const items = buildDiscoverListItems({ page, latestSignalMap, liveEndorsementsMap, vitalityMap, w13Ctx, msByHandle, isEn, lang: query.lang, isPro: query.isPro, offset, nowMs, env: query.env });

  const result = {
    items, total, unread_count: unreadCount, inbox_counts: inboxCounts,
    today_new_count: digestCounts.today_new, today_active_count: digestCounts.updated,
    offset, limit, has_more: offset + page.length < total, tab,
    morning_brief, sector_facets, quick_view_counts: quickViewRes.quickViewCounts,
    scope_counts: resolvedScopeCounts, category_counts: categoryCounts, stage_counts: stageCounts, access_counts: accessCounts,
    facets: {
      chains: chainFacets, ecosystems: chainFacets.map((c) => c.slug), sectors: sector_facets,
      quick_view_counts: quickViewRes.quickViewCounts, inbox_counts: inboxCounts,
      scope_counts: resolvedScopeCounts, category_counts: categoryCounts, stage_counts: stageCounts, access_counts: accessCounts,
      urgent_48h_count: urgentCount, early_1k_count: early1kCount, digest_counts: digestCounts,
    },
  };
  attachDiscoverInboxCandidates(result, filtered.map((e) => ({ handle: e.row.handle.toLowerCase(), latestCatalystMs: e.latestCatalystMs, materialUpdate: e.materialUpdate })));
  return result;
}
