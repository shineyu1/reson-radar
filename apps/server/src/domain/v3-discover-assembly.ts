/**
 * Reson V3 Wave 2A — Discover Pipeline Assembly Helper (`<= 180` lines).
 * Keeps `project-presenter.ts` strictly `<= 400` lines while providing:
 * - Full-range scope & orthogonal category/stage counts before pagination
 * - Active campaign auto-merge into `tab=selected` (and auto-withdrawal on expiry/full/cancel)
 * - List card 2-line summary fields (`independent_signal_count`, `launch_timing_status`, `beijing_time_text_zh`, `risk_badges`, `active_campaign`)
 */

import type { DatabaseSync } from 'node:sqlite';
import { isMajorInfraOrChainHandle, isNonProtocolEntityKind, isSoftDiscontinuedOrNoRetailOpportunity, isWatchlistLaunchpadHandle, passesForegroundAiGate } from '@reson/core';
import type { ProjectCampaignRow } from './project-campaigns.js';
import type { DiscoverPoolMode } from './project-discover-wave13.js';
import { computeInboxCounts, matchesInboxMode, type InboxFilterMode, type ProjectInboxState } from './project-inbox-policy.js';
import type { ProjectFilterQuery, ProjectRow } from './project-types.js';
import {
  buildEntryRiskSignals,
  compareV3Projects,
  computeEntryCategoryFlags,
  computeV3CategoryCounts,
  computeV3StageCounts,
  matchesV3OrthogonalFilters,
  normalizeV3Category,
  resolveEntryTimingStatus,
  type V3FilterableEntry,
  type V3ListEnrichmentContext,
} from './v3-project-filters.js';
import {
  buildProjectRiskBadges,
  toActiveCampaignSummary,
} from './v3-inspector-presenter.js';
import { deriveV3ParticipationProfile } from './v3-participation-profile.js';
import { resolveEarliestValidIso, type ActiveMilestoneTimingLike } from './v3-timing-ssot.js';

export interface V3ScopeCountsDto {
  selected: number;
  all: number;
}

export interface V3CategoryCountsDto {
  meme_launchpad: number;
  gamefi: number;
  btc_eco: number;
  nft: number;
  mechanism: number;
  early_meme: number;
}

export interface V3StageCountsDto {
  confirmed_pre_launch: number;
  launch_time_unknown: number;
  live_open: number;
  post_tge: number;
}

export interface V3AccessCountsDto {
  public_open: number;
  unknown: number;
  gated_or_restricted: number;
}

export function isV3SelectedRow(
  row: ProjectRow,
  activeFeaturedCampaign: ProjectCampaignRow | null,
  matureRegistryHandles?: ReadonlySet<string>,
): boolean {
  if (isNonProtocolEntityKind(row.entity_kind) || !passesForegroundAiGate(row) || isSoftDiscontinuedOrNoRetailOpportunity(row)) return false;
  if (Number(row.is_old_protocol_whitelist || 0) !== 1 && isMajorInfraOrChainHandle(row.handle, matureRegistryHandles)) return false;
  if (activeFeaturedCampaign && Number(activeFeaturedCampaign.featured_eligible || 0) === 1) {
    const hasEnd = Boolean(String(activeFeaturedCampaign.ends_at || '').trim());
    const hasFund =
      Number(activeFeaturedCampaign.has_funding_badge || 0) === 1 ||
      Number(row.has_funding_badge || 0) === 1 ||
      Number(row.funding_amount_usd || 0) > 0;
    const isGenericElig = /^(?:按官方入口参与|official\s*entry)$/i.test(
      String(activeFeaturedCampaign.eligibility_zh || '').trim(),
    );
    const kind = String(activeFeaturedCampaign.campaign_kind || '').toLowerCase();
    const isGenericUndated = (kind === 'other' || kind === 'whitelist') && isGenericElig && !hasEnd;
    if (hasFund || !isGenericUndated) return true;
  }
  // Pre-TGE boundary: post_tge projects auto-archive out of active Selected pool unless a new featured opportunity exists
  const ts = String(row.token_status || '').trim().toLowerCase();
  const st = String(row.stage || '').trim().toLowerCase();
  if (ts === 'post_tge' || ts === 'launched' || st === 'post_tge' || st === 'tge_live') return false;
  if (String(row.v3_featured_status || '').toLowerCase() === 'featured') return true;
  const tier = String(row.pool_tier || '').toLowerCase();
  const grade = String(row.grade || '').toUpperCase();
  return (tier === 'featured' || tier === 'tracked') && (grade === 'S' || grade === 'A');
}

export function isV3AllForegroundRow(row: ProjectRow, matureRegistryHandles?: ReadonlySet<string>): boolean {
  if (isNonProtocolEntityKind(row.entity_kind) || !passesForegroundAiGate(row)) return false;
  if (Number(row.is_old_protocol_whitelist || 0) !== 1 && isMajorInfraOrChainHandle(row.handle, matureRegistryHandles)) return false;
  const tier = String(row.pool_tier || '').toLowerCase();
  const grade = String(row.grade || '').toUpperCase();
  return (tier === 'featured' || tier === 'tracked' || tier === 'observation') && (grade === 'S' || grade === 'A' || grade === 'B');
}

export function loadAllQualifiedScopeRows(intelDb: DatabaseSync): ProjectRow[] {
  try {
    return intelDb
      .prepare(`SELECT * FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(grade) IN ('S', 'A', 'B')`)
      .all() as unknown as ProjectRow[];
  } catch {
    return [];
  }
}

export function enrichV3EntryMeta<
  T extends {
    row: ProjectRow;
    chainInfo: V3FilterableEntry['chainInfo'];
    w21: { sector_slug: string };
    flags: V3FilterableEntry['flags'];
    urgentEval: { isUrgent48h: boolean };
    inbox: ProjectInboxState;
    launchStage?: 'pre_launch' | 'live_operating' | 'post_tge';
  },
>(
  entry: T,
  v3Ctx: V3ListEnrichmentContext,
  nextMilestone: ActiveMilestoneTimingLike | string | null,
  nowMs: number,
): T & V3FilterableEntry {
  const h = entry.row.handle.toLowerCase();
  const activeCampaign = v3Ctx.activeCampaignsByHandle.get(h) ?? null;
  const audit = v3Ctx.auditByHandle.get(h);
  const resolvedTiming = resolveEntryTimingStatus(
    entry.row,
    activeCampaign,
    nextMilestone,
    entry.launchStage ?? null,
    nowMs,
  );
  const nextMilestoneStartsAt =
    typeof nextMilestone === 'string' ? nextMilestone : (nextMilestone?.starts_at ?? null);
  const riskSignals = buildEntryRiskSignals(entry.row, v3Ctx, nowMs);
  const categoryFlags = computeEntryCategoryFlags(
    entry.row,
    entry.chainInfo,
    entry.w21.sector_slug,
    entry.flags,
  );
  const participationProfile = deriveV3ParticipationProfile({
    row: entry.row,
    activeCampaign,
    timingStatus: resolvedTiming.timing_status,
    isLaunchpad: categoryFlags.meme_launchpad,
    nowMs,
  });
  return {
    ...entry,
    sectorSlug: entry.w21.sector_slug,
    timingStatus: resolvedTiming.timing_status,
    resolvedTiming,
    activeCampaign,
    nextMilestoneStartsAt,
    firstObservedAt: resolveEarliestValidIso(nowMs, entry.row.first_seen_at, entry.row.created_at, audit?.firstObservedAt),
    surfacedAt: entry.row.surfaced_at || audit?.surfacedAt || entry.row.first_seen_at || entry.row.created_at || null,
    hunters24h: v3Ctx.hunters24hByHandle.get(h) ?? 0,
    independentSignalCount: v3Ctx.independentSignalCountByHandle.get(h) ?? 0,
    riskSignals,
    signalSources: v3Ctx.signalSourcesByHandle.get(h) ?? new Set<string>(),
    urgent: entry.urgentEval.isUrgent48h,
    categoryFlags,
    participationProfile,
  };
}

export function applyV3FilterCountsAndSort<T extends V3FilterableEntry & { inbox: ProjectInboxState }>(opts: {
  entries: T[];
  categoryEntries?: T[];
  scopeCounts: V3ScopeCountsDto;
  query: ProjectFilterQuery;
  tab: string;
  poolMode: DiscoverPoolMode;
  inboxMode: InboxFilterMode | null;
  nowMs: number;
}): {
  filtered: T[];
  inboxCounts: ReturnType<typeof computeInboxCounts>;
  scopeCounts: V3ScopeCountsDto;
  categoryCounts: V3CategoryCountsDto;
  stageCounts: V3StageCountsDto;
  accessCounts: V3AccessCountsDto;
} {
  const { entries, categoryEntries, scopeCounts, query, tab, poolMode, inboxMode, nowMs } = opts;
  const matchesEffectiveInbox = (e: T): boolean => {
    if (inboxMode) return matchesInboxMode(e.inbox.user_inbox_status, inboxMode);
    if (!query.skipped) return e.inbox.user_inbox_status !== 'muted';
    return true;
  };

  const catSource = categoryEntries ?? entries;
  const preCategory = catSource.filter(
    (e) =>
      matchesEffectiveInbox(e) &&
      matchesV3OrthogonalFilters(e, query, nowMs, { skipCategory: true, skipStage: false }),
  );
  const categoryCounts = computeV3CategoryCounts(preCategory);

  const preStage = entries.filter(
    (e) =>
      matchesEffectiveInbox(e) &&
      matchesV3OrthogonalFilters(e, query, nowMs, { skipCategory: false, skipStage: true }),
  );
  const stageCounts = computeV3StageCounts(preStage);

  const preAccess = entries.filter(
    (e) =>
      matchesEffectiveInbox(e) &&
      matchesV3OrthogonalFilters(e, query, nowMs, { skipCategory: false, skipStage: false, skipAccess: true }),
  );
  let publicOpen = 0, unknownAccess = 0, gatedOrRestricted = 0;
  for (const e of preAccess) {
    const st = e.participationProfile?.access_status ?? 'unknown';
    if (st === 'public_open') publicOpen += 1;
    else if (st === 'unknown') unknownAccess += 1;
    else gatedOrRestricted += 1;
  }
  const accessCounts: V3AccessCountsDto = {
    public_open: publicOpen,
    unknown: unknownAccess,
    gated_or_restricted: gatedOrRestricted,
  };

  const filteredBeforeInbox = entries.filter((e) =>
    matchesV3OrthogonalFilters(e, query, nowMs, { skipCategory: false, skipStage: false }),
  );
  const inboxCounts = computeInboxCounts(filteredBeforeInbox.map((e) => e.inbox.user_inbox_status));
  const filtered = filteredBeforeInbox.filter(matchesEffectiveInbox);

  const effectiveCat = normalizeV3Category(query.category || query.sector || query.quick_view);
  filtered.sort((a, b) => compareV3Projects(a, b, tab, poolMode, query.sort, effectiveCat));

  return { filtered, inboxCounts, scopeCounts, categoryCounts, stageCounts, accessCounts };
}

export function buildV3SignalLedgerFields(
  row: Pick<ProjectRow, 'handle' | 'website_url' | 'pool_reason_zh'> & { first_discoverer?: string | null },
  independentSignalCount: number,
  smartMoneyCount: number,
): {
  independent_signal_count: number;
  smart_money_count: number;
  signal_breakdown_zh: string | null;
  discovery_channel_label_zh: string | null;
} {
  const ind = Math.max(0, Math.floor(Number(independentSignalCount || 0)));
  const sm = Math.max(0, Math.floor(Number(smartMoneyCount || 0)));

  let signal_breakdown_zh: string | null = null;
  if (ind > 0 && sm > 0 && ind !== sm) {
    signal_breakdown_zh = ind > sm
      ? `独立信号 ${ind} 人（含 ${sm} 位聪明钱）`
      : `独立信号 ${ind} 人（聪明钱记录 ${sm} 位）`;
  }

  let discovery_channel_label_zh: string | null = null;
  if (ind === 0) {
    const discoverer = String((row as Record<string, unknown>).first_discoverer || '').trim().toLowerCase();
    const hasSite = Boolean(row.website_url && /^https?:\/\//i.test(row.website_url));
    if (isWatchlistLaunchpadHandle(row.handle) || discoverer === 'chain_portal_radar' || discoverer === 'github_web3_radar') {
      discovery_channel_label_zh = '生态直录';
    } else if (hasSite || discoverer === 'ct_log_radar') {
      discovery_channel_label_zh = '官网收录';
    } else {
      discovery_channel_label_zh = '生态直录';
    }
  }

  return {
    independent_signal_count: ind,
    smart_money_count: sm,
    signal_breakdown_zh,
    discovery_channel_label_zh,
  };
}

export function buildV3ListCardFields(entry: V3FilterableEntry, smartMoneyCount = 0) {
  const cmp = entry.activeCampaign;
  const ledger = buildV3SignalLedgerFields(entry.row, entry.independentSignalCount, smartMoneyCount);
  return {
    ...ledger,
    launch_timing_status: entry.resolvedTiming.timing_status,
    beijing_time_text_zh: entry.resolvedTiming.beijing_time_text_zh,
    is_live_confirmed: entry.resolvedTiming.is_live_confirmed,
    risk_badges: buildProjectRiskBadges(entry.riskSignals),
    active_campaign: toActiveCampaignSummary(cmp),
    has_funding_badge:
      Number(entry.row.has_funding_badge || 0) === 1 ||
      Number(entry.row.funding_amount_usd || 0) > 0 ||
      Number(cmp?.has_funding_badge || 0) === 1,
    first_observed_at: entry.firstObservedAt,
    surfaced_at: entry.surfacedAt,
    hunters_24h_count: entry.hunters24h,
    ...(entry.chainTags && entry.chainTags.length > 0 ? { chain_tags: entry.chainTags } : {}),
    ...(entry.participationProfile ? { participation_profile: entry.participationProfile } : {}),
  };
}
