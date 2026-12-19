/**
 * Reson V3 Wave 2A — Full-Range Orthogonal Filtering, Accurate Counts & 6-Mode Sorting SSOT (`<= 300` lines).
 */

import {
  isEarlyMemeProject,
  isMechanismProject,
  isMemeLaunchpadSector,
  isNftSector,
  type LaunchTimingStatus,
} from '@reson/core';
import type { RouteDef } from '../types.js';
import { isBitcoinEcosystemProject, type CanonicalChainInfo } from './chain-ecosystem-ssot.js';
import { passesMemeLaunchpadQuickViewGate } from './discover-quick-views.js';
import type { ProjectCampaignRow } from './project-campaigns.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';
import { compareWave13Projects, type DiscoverPoolMode, type Wave13RowFlags } from './project-discover-wave13.js';
import type { ProjectFilterQuery, ProjectRow } from './project-types.js';
import { evaluateV3RiskSignals, type V3RiskSignalsDto } from './v3-risk-signals.js';
import {
  resolveProjectTimingAndActionable,
  type ActiveMilestoneTimingLike,
  type ResolvedLaunchTiming,
} from './v3-timing-ssot.js';
import {
  loadExtraCampaignProjectRows,
  loadV3ListEnrichmentContext,
  type V3ListEnrichmentContext,
} from './v3-list-context.js';
import type { V3ParticipationProfileDto } from './v3-participation-profile.js';

export { loadExtraCampaignProjectRows, loadV3ListEnrichmentContext, type V3ListEnrichmentContext };

const DAY_MS = 86_400_000;

export interface V3CategoryFlags {
  meme_launchpad: boolean;
  gamefi: boolean;
  btc_eco: boolean;
  nft: boolean;
  mechanism: boolean;
  early_meme: boolean;
}

export interface V3FilterableEntry {
  row: ProjectRow;
  chainInfo: CanonicalChainInfo | null;
  chainTags?: CanonicalChainInfo[];
  sectorSlug: string;
  timingStatus: LaunchTimingStatus;
  resolvedTiming: ResolvedLaunchTiming;
  activeCampaign: ProjectCampaignRow | null;
  nextMilestoneStartsAt: string | null;
  firstObservedAt: string | null;
  surfacedAt: string | null;
  hunters24h: number;
  independentSignalCount: number;
  riskSignals: V3RiskSignalsDto;
  signalSources: Set<string>;
  flags: Wave13RowFlags;
  urgent: boolean;
  categoryFlags?: V3CategoryFlags;
  participationProfile?: V3ParticipationProfileDto;
}

export function parseCsvValues(raw?: string | null): string[] {
  if (!raw) return [];
  return String(raw).split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
}

export function normalizeV3Category(raw?: string | null): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s || s === 'all') return '';
  if (s === 'btc_ecosystem' || s === 'btc_eco' || s === 'bitcoin') return 'btc_eco';
  if (s === 'launchpad' || s === 'meme_launchpad') return 'meme_launchpad';
  return s;
}

export function parseDiscoverQuery(ctx: Parameters<RouteDef['handler']>[0]): ProjectFilterQuery {
  const sp = ctx.url.searchParams;
  const rawTab = sp.get('tab') || 'selected';
  const rawPool = sp.get('pool') || undefined;
  const isOwner = Boolean(ctx.auth.is_owner || ctx.adminActor);
  const safePool = !isOwner && (rawPool === 'observation' || rawPool === 'removed_7d') ? 'selected' : rawPool;
  const safeTab = !isOwner && (rawTab === 'observation' || rawTab === 'removed_7d') ? 'selected' : rawTab;
  const rawFirstDays = Number(sp.get('first_observed_days') || 0);
  return {
    tab: safeTab,
    ecosystem: sp.get('ecosystem') || sp.get('chain') || undefined,
    chains: sp.get('chains') || undefined,
    sector: sp.get('sector') || undefined,
    category: sp.get('category') || undefined,
    quick_view: sp.get('quick_view') || undefined,
    mechanism: sp.get('mechanism') === '1' || sp.get('mechanism') === 'true',
    early_meme: sp.get('early_meme') === '1' || sp.get('early_meme') === 'true',
    signal_source: sp.get('signal_source') || undefined,
    rating: sp.get('rating') || undefined,
    risk: sp.get('risk') || undefined,
    stage: sp.get('stage') || undefined,
    access: sp.get('access') || undefined,
    include_unknown: sp.get('include_unknown') === '1' || sp.get('include_unknown') === 'true',
    first_observed_days: Number.isFinite(rawFirstDays) && rawFirstDays > 0 ? Math.floor(rawFirstDays) : undefined,
    exclude_sybil: sp.get('exclude_sybil') === '1' || sp.get('exclude_sybil') === 'true',
    pool: safePool,
    digest: sp.get('digest') || undefined,
    timeframe: sp.get('timeframe') || sp.get('window') || undefined,
    opportunity_type: sp.get('opportunity_type') || sp.get('play_type') || undefined,
    cost_tier: sp.get('cost_tier') || undefined,
    endorsement: sp.get('endorsement') || undefined,
    min_smart: Number(sp.get('min_smart') || 0) || undefined,
    urgent_48h: sp.get('urgent_48h') === '1' || sp.get('urgent_48h') === 'true',
    early_1k: sp.get('early_1k') === '1' || sp.get('early_1k') === 'true',
    skipped: sp.get('skipped') === '1' || sp.get('skipped') === 'true',
    unread_only: sp.get('unread_only') === '1' || sp.get('unread_only') === 'true',
    inbox_mode: sp.get('inbox_mode') || undefined,
    pre_launch_only: sp.get('pre_launch_only') === '1' || sp.get('pre_launch_only') === 'true',
    has_funding: sp.get('has_funding') === '1' || sp.get('has_funding') === 'true',
    sort: sp.get('sort') || undefined,
    q: sp.get('q') || undefined,
    limit: Number(sp.get('limit') || 40),
    offset: Number(sp.get('offset') || 0),
    lang: ctx.auth.lang,
    isPro: ctx.auth.is_pro,
    isOwner,
    userId: ctx.auth.activeUserId,
    nowMs: ctx.deps.nowFn(),
    env: ctx.deps.env,
  };
}

export function buildDiscoverCacheKey(q: ProjectFilterQuery): string {
  return [
    'discover', q.tab || 'selected', q.pool || '', q.ecosystem || '', q.chains || '',
    q.sector || '', q.category || '', q.quick_view || '', q.mechanism ? 1 : 0, q.early_meme ? 1 : 0,
    q.signal_source || '', q.rating || '', q.risk || '', q.stage || '', q.access || '', q.include_unknown ? 1 : 0, q.first_observed_days || 0,
    q.exclude_sybil ? 1 : 0, q.urgent_48h ? 1 : 0, q.early_1k ? 1 : 0, q.cost_tier || '',
    q.endorsement || '', q.min_smart || 0, q.opportunity_type || '', q.digest || '', q.timeframe || '',
    q.skipped ? 1 : 0, q.unread_only ? 1 : 0, q.inbox_mode || '', q.pre_launch_only ? 1 : 0,
    q.has_funding ? 1 : 0, q.sort || '', q.q || '', q.offset || 0, q.limit || 40,
    q.lang, q.isPro ? 1 : 0, q.isOwner ? 1 : 0, q.userId || '',
  ].join(':');
}

export function resolveRequestedChainSlugs(
  query: ProjectFilterQuery,
  opts: { skipCategory?: boolean } = {},
): string[] {
  const out = new Set<string>();
  for (const raw of [...parseCsvValues(query.chains), ...parseCsvValues(query.ecosystem)]) {
    const norm = normalizeCanonicalChain(raw, raw)?.slug || raw;
    if (norm && norm !== 'all') out.add(norm);
  }
  if (!opts.skipCategory) {
    const cat = normalizeV3Category(query.category || query.quick_view || query.sector);
    if (cat === 'btc_eco') out.add('bitcoin');
  }
  return [...out];
}

export function resolveEntryTimingStatus(
  row: ProjectRow,
  activeCampaign: ProjectCampaignRow | null,
  nextMilestone: ActiveMilestoneTimingLike | string | null,
  launchStage: 'pre_launch' | 'live_operating' | 'post_tge' | null = null,
  nowMs = Date.now(),
): ResolvedLaunchTiming {
  const msObj: ActiveMilestoneTimingLike | null =
    typeof nextMilestone === 'string' ? { starts_at: nextMilestone } : nextMilestone;
  return resolveProjectTimingAndActionable({
    row,
    activeCampaign,
    nextMilestone: msObj,
    launchStage,
    nowMs,
  });
}

export function matchesV3Category(
  row: ProjectRow,
  chainInfo: CanonicalChainInfo | null,
  sectorSlug: string,
  category: string,
  flags?: Pick<Wave13RowFlags, 'playingNowScore' | 'mentionScouts72h' | 'followScouts72h'>,
): boolean {
  const cat = normalizeV3Category(category);
  if (!cat) return true;
  if (cat === 'meme_launchpad') {
    return passesMemeLaunchpadQuickViewGate({
      row,
      chainInfo,
      w21: {
        sector_slug: sectorSlug,
        sector_label_zh: '',
        sector_label_en: '',
        sybil_status: 'unknown',
        sybil_confidence: 0,
        sybil_reason_zh: '',
        smart_delta_24h: 0,
        momentum_quadrant: 'steady',
      },
      flags,
    });
  }
  if (cat === 'gamefi') return sectorSlug === 'gamefi';
  if (cat === 'btc_eco') return (chainInfo?.slug || String(row.chain_slug || '').toLowerCase()) === 'bitcoin' || isBitcoinEcosystemProject(row);
  if (cat === 'nft') return sectorSlug === 'nft' || isNftSector(row);
  if (cat === 'mechanism') return isMechanismProject(row);
  if (cat === 'early_meme') return isEarlyMemeProject(row, isMemeLaunchpadSector);
  return sectorSlug === cat;
}

export function computeEntryCategoryFlags(
  row: ProjectRow,
  chainInfo: CanonicalChainInfo | null,
  sectorSlug: string,
  flags?: Pick<Wave13RowFlags, 'playingNowScore' | 'mentionScouts72h' | 'followScouts72h'>,
): V3CategoryFlags {
  return {
    meme_launchpad: matchesV3Category(row, chainInfo, sectorSlug, 'meme_launchpad', flags),
    gamefi: sectorSlug === 'gamefi',
    btc_eco: (chainInfo?.slug || String(row.chain_slug || '').toLowerCase()) === 'bitcoin' || isBitcoinEcosystemProject(row),
    nft: sectorSlug === 'nft' || isNftSector(row),
    mechanism: isMechanismProject(row),
    early_meme: isEarlyMemeProject(row, isMemeLaunchpadSector),
  };
}

export function matchesEntryV3Category(entry: V3FilterableEntry, category: string): boolean {
  const cat = normalizeV3Category(category);
  if (!cat) return true;
  const cf = entry.categoryFlags;
  if (cf) {
    if (cat === 'meme_launchpad') return cf.meme_launchpad;
    if (cat === 'gamefi') return cf.gamefi;
    if (cat === 'btc_eco') return cf.btc_eco;
    if (cat === 'nft') return cf.nft;
    if (cat === 'mechanism') return cf.mechanism;
    if (cat === 'early_meme') return cf.early_meme;
  }
  return matchesV3Category(entry.row, entry.chainInfo, entry.sectorSlug, cat, entry.flags);
}

export function matchesV3OrthogonalFilters(
  entry: V3FilterableEntry,
  query: ProjectFilterQuery,
  nowMs: number,
  opts: { skipCategory?: boolean; skipStage?: boolean; skipAccess?: boolean } = {},
): boolean {
  const requestedChains = resolveRequestedChainSlugs(query, { skipCategory: opts.skipCategory });
  if (requestedChains.length > 0) {
    const entrySlugs =
      entry.chainTags && entry.chainTags.length > 0
        ? entry.chainTags.map((c) => c.slug)
        : [entry.chainInfo?.slug || String(entry.row.chain_slug || '').toLowerCase()].filter(Boolean);
    const isBtcHit = requestedChains.includes('bitcoin') && (entry.categoryFlags ? entry.categoryFlags.btc_eco : isBitcoinEcosystemProject(entry.row));
    if (!requestedChains.some((rc) => entrySlugs.includes(rc)) && !isBtcHit) return false;
  }

  const cat = normalizeV3Category(query.category || query.sector || query.quick_view);
  if (!opts.skipCategory && cat && !matchesEntryV3Category(entry, cat)) return false;
  if (query.mechanism && !(entry.categoryFlags ? entry.categoryFlags.mechanism : isMechanismProject(entry.row))) return false;
  if (query.early_meme && !(entry.categoryFlags ? entry.categoryFlags.early_meme : isEarlyMemeProject(entry.row, isMemeLaunchpadSector))) return false;

  const ratings = parseCsvValues(query.rating).map((r) => r.toUpperCase());
  if (ratings.length > 0 && !ratings.includes(String(entry.row.grade || '').toUpperCase())) return false;

  const stages = parseCsvValues(query.stage);
  if (!opts.skipStage && stages.length > 0 && !stages.includes(entry.timingStatus)) return false;

  const accessMode = String(query.access || '').trim().toLowerCase();
  if (!opts.skipAccess && accessMode === 'public_open') {
    const st = entry.participationProfile?.access_status ?? 'unknown';
    if (st !== 'public_open' && !(query.include_unknown && st === 'unknown')) return false;
  }

  const sigSources = parseCsvValues(query.signal_source);
  if (sigSources.length > 0) {
    const hasSite = Boolean(entry.row.website_url && /^https?:\/\//i.test(entry.row.website_url));
    if (!sigSources.some((s) => (s === 'official_site' ? hasSite : entry.signalSources.has(s)))) return false;
  }

  const risks = parseCsvValues(query.risk);
  if (risks.length > 0) {
    const r = entry.riskSignals;
    const isClean = !r.twitter_change.changed && !r.engagement_anomaly.flagged && !r.promo_or_same_source.flagged;
    const ok = risks.some((code) =>
      code === 'clean' ? isClean
        : code === 'twitter_change' ? r.twitter_change.changed
        : code === 'engagement_anomaly' ? r.engagement_anomaly.flagged
        : code === 'promo_or_same_source' ? r.promo_or_same_source.flagged : false,
    );
    if (!ok) return false;
  }

  if (query.first_observed_days && query.first_observed_days > 0) {
    const firstMs = Date.parse(entry.firstObservedAt || entry.row.first_seen_at || entry.row.created_at || '');
    if (!Number.isFinite(firstMs) || nowMs - firstMs > query.first_observed_days * DAY_MS) return false;
  }
  return true;
}

export function computeV3CategoryCounts(entries: ReadonlyArray<V3FilterableEntry>) {
  let meme_launchpad = 0, gamefi = 0, btc_eco = 0, nft = 0, mechanism = 0, early_meme = 0;
  for (const e of entries) {
    const cf = e.categoryFlags;
    if (cf) {
      if (cf.meme_launchpad) meme_launchpad += 1;
      if (cf.gamefi) gamefi += 1;
      if (cf.btc_eco) btc_eco += 1;
      if (cf.nft) nft += 1;
      if (cf.mechanism) mechanism += 1;
      if (cf.early_meme) early_meme += 1;
    } else {
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'meme_launchpad', e.flags)) meme_launchpad += 1;
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'gamefi', e.flags)) gamefi += 1;
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'btc_eco', e.flags)) btc_eco += 1;
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'nft', e.flags)) nft += 1;
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'mechanism', e.flags)) mechanism += 1;
      if (matchesV3Category(e.row, e.chainInfo, e.sectorSlug, 'early_meme', e.flags)) early_meme += 1;
    }
  }
  return { meme_launchpad, gamefi, btc_eco, nft, mechanism, early_meme };
}

export function computeV3StageCounts(entries: ReadonlyArray<V3FilterableEntry>) {
  return {
    confirmed_pre_launch: entries.filter((e) => e.timingStatus === 'confirmed_pre_launch').length,
    launch_time_unknown: entries.filter((e) => e.timingStatus === 'launch_time_unknown').length,
    live_open: entries.filter((e) => e.timingStatus === 'live_open').length,
    post_tge: entries.filter((e) => e.timingStatus === 'post_tge').length,
  };
}

export function resolveUpcomingOpenMs(entry: V3FilterableEntry): number | null {
  if (entry.timingStatus !== 'confirmed_pre_launch') return null;
  return entry.resolvedTiming.upcoming_open_ms;
}

export function compareV3Projects(
  a: V3FilterableEntry,
  b: V3FilterableEntry,
  tab: string,
  poolMode: DiscoverPoolMode,
  rawSort?: string,
  effectiveCategory?: string,
): number {
  const s = String(rawSort || '').trim().toLowerCase();
  const cat = normalizeV3Category(effectiveCategory);
  const sortMode = s || (tab === 'all' || cat === 'meme_launchpad' ? 'first_observed' : '');

  if (sortMode === 'first_observed' || sortMode === 'latest' || sortMode === 'newest') {
    const ams = Date.parse(a.firstObservedAt || a.row.first_seen_at || a.row.created_at || '') || 0;
    const bms = Date.parse(b.firstObservedAt || b.row.first_seen_at || b.row.created_at || '') || 0;
    return bms !== ams ? bms - ams : a.row.handle.localeCompare(b.row.handle);
  }
  if (sortMode === 'surfaced') {
    const ams = Date.parse(a.surfacedAt || a.row.surfaced_at || a.row.first_seen_at || a.row.created_at || '') || 0;
    const bms = Date.parse(b.surfacedAt || b.row.surfaced_at || b.row.first_seen_at || b.row.created_at || '') || 0;
    return bms !== ams ? bms - ams : a.row.handle.localeCompare(b.row.handle);
  }
  if (sortMode === 'upcoming') {
    const aMs = resolveUpcomingOpenMs(a);
    const bMs = resolveUpcomingOpenMs(b);
    if (aMs !== null && bMs !== null && aMs !== bMs) return aMs - bMs;
    if (aMs !== null && bMs === null) return -1;
    if (aMs === null && bMs !== null) return 1;
    return a.row.handle.localeCompare(b.row.handle);
  }
  if (sortMode === 'recent_update') {
    const aMs = Math.max(Date.parse(a.row.last_material_update_at || '') || 0, a.flags.latestUpdateMs, Date.parse(a.row.updated_at || '') || 0);
    const bMs = Math.max(Date.parse(b.row.last_material_update_at || '') || 0, b.flags.latestUpdateMs, Date.parse(b.row.updated_at || '') || 0);
    return bMs !== aMs ? bMs - aMs : a.row.handle.localeCompare(b.row.handle);
  }
  if (sortMode === 'hunters_24h') {
    if (b.hunters24h !== a.hunters24h) return b.hunters24h - a.hunters24h;
    if (b.independentSignalCount !== a.independentSignalCount) return b.independentSignalCount - a.independentSignalCount;
    return a.row.handle.localeCompare(b.row.handle);
  }
  return compareWave13Projects(
    { row: a.row, flags: a.flags, urgent: a.urgent },
    { row: b.row, flags: b.flags, urgent: b.urgent },
    tab, poolMode, sortMode || undefined,
  );
}

export function buildEntryRiskSignals(row: ProjectRow, v3Ctx: V3ListEnrichmentContext, nowMs: number): V3RiskSignalsDto {
  const mRisk = v3Ctx.mentionRiskByHandle.get(row.handle.toLowerCase());
  return evaluateV3RiskSignals(row, {
    nowMs, hasReferralMention: mRisk?.hasRef, hasSameSourceRtOnly: mRisk?.hasSameSourceRtOnly,
  });
}
