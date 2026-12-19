/**
 * Unified Discover Vertical Quick-Views Cross-Pool SSOT (`<= 220` lines).
 * Replaces ad-hoc per-vertical glue with one declarative registry (`meme_launchpad`, `btc_ecosystem`, `gamefi`):
 * - Surfaces active `featured + tracked + observation` (grades S/A/B) when `poolMode === 'selected' && tab !== 'tracking'`.
 * - Strictly excludes `archived` / `wild` / `dropped` / `parked` / `REJECT` and NEVER mutates DB `pool_tier`.
 * - Respects explicit `pool=*` and `tab=tracking`, and keeps top quick-view counts consistent before & after toggle.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  classifyProjectSector,
  hasExplicitLaunchpadNegation,
  hasRealAiSummary,
  isNonProjectOrNonLaunchpadUrl,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isThirdPartyLaunchpadHostUrl,
  isWatchlistLaunchpadHandle,
  isZeroAiPlaceholderSummary,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';
import { isBitcoinEcosystemProject, type CanonicalChainInfo } from './chain-ecosystem-ssot.js';
import type { DiscoverPoolMode } from './project-discover-wave13.js';
import type { ProjectRow } from './project-types.js';
import type { Wave21ProjectExtrasDto } from './wave21-discover-extras.js';

export type DiscoverQuickViewKey = 'meme_launchpad' | 'btc_ecosystem' | 'gamefi';

export interface DiscoverQuickViewCounts {
  meme_launchpad: number;
  btc_ecosystem: number;
  gamefi: number;
}

export interface DiscoverQuickViewCandidate {
  row: ProjectRow;
  chainInfo: CanonicalChainInfo | null;
  w21: Wave21ProjectExtrasDto;
  flags?: { playingNowScore?: number; mentionScouts72h?: number; followScouts72h?: number };
}

export interface DiscoverQuickViewFilters {
  sectorFilter: string;
  ecoFilterSlug: string;
}

interface DiscoverQuickViewSpec {
  key: DiscoverQuickViewKey;
  isRequested: (filters: DiscoverQuickViewFilters) => boolean;
  matchesEntry: (entry: DiscoverQuickViewCandidate) => boolean;
  matchesRow: (row: ProjectRow) => boolean;
}

const ACTIVE_CROSS_POOL_TIERS = new Set(['featured', 'tracked', 'observation']);
const ACTIVE_CROSS_POOL_GRADES = new Set(['S', 'A', 'B']);

const OBS_MEME_LAUNCHPAD_MIN_FOLLOWERS = 200;
const OBS_MEME_LAUNCHPAD_MIN_BUZZ_72H = 2;
const FAST_LANE_DISCOVERERS = new Set([
  'ct_log_radar', 'github_web3_radar', 'chain_portal_radar', 'bio_revival_radar',
]);
const RESCUED_LAUNCHPAD_REASON_RE = /Wave1|Wave2|Wave3|自动回捞|老号改\s*Bio|发射台快车道/i;

export function passesMemeLaunchpadQuickViewGate(entry: DiscoverQuickViewCandidate): boolean {
  if (isNonProtocolEntityKind(entry.row.entity_kind)) return false;
  if (normalizeIndependentLaunchpadFlag(entry.row.is_independent_launchpad) === 0) return false;
  if (entry.w21.sector_slug !== 'meme_launchpad') return false;
  if (isPersonalOrNonPlayableAccount(entry.row) || hasExplicitLaunchpadNegation(entry.row)) return false;
  if (isNonProjectOrNonLaunchpadUrl(entry.row.website_url)) return false;
  if (isThirdPartyLaunchpadHostUrl(entry.row.handle, entry.row.website_url)) return false;
  if (
    !isWatchlistLaunchpadHandle(entry.row.handle) &&
    (isZeroAiPlaceholderSummary(entry.row.one_liner_zh) || !hasRealAiSummary(entry.row.one_liner_zh, entry.row.one_liner_en))
  ) {
    return false;
  }
  const tier = String(entry.row.pool_tier || '').trim().toLowerCase();
  if (tier !== 'observation') return true;
  if (normalizeIndependentLaunchpadFlag(entry.row.is_independent_launchpad) === 1) return true;
  const followers = Math.max(Number(entry.row.current_followers || 0), Number(entry.row.first_seen_followers || 0));
  const buzz72h = (entry.flags?.mentionScouts72h ?? 0) + (entry.flags?.followScouts72h ?? 0);
  if (followers >= OBS_MEME_LAUNCHPAD_MIN_FOLLOWERS || buzz72h >= OBS_MEME_LAUNCHPAD_MIN_BUZZ_72H) return true;
  const discoverer = String((entry.row as unknown as Record<string, unknown>).first_discoverer || '').trim().toLowerCase();
  const reasonZh = String(entry.row.pool_reason_zh || '');
  return FAST_LANE_DISCOVERERS.has(discoverer) || RESCUED_LAUNCHPAD_REASON_RE.test(reasonZh) || Number(entry.row.signal_score || 0) >= 64;
}

export const DISCOVER_QUICK_VIEWS: ReadonlyArray<DiscoverQuickViewSpec> = Object.freeze([
  {
    key: 'meme_launchpad',
    isRequested: ({ sectorFilter }) => sectorFilter === 'meme_launchpad',
    matchesEntry: (entry) => passesMemeLaunchpadQuickViewGate(entry),
    matchesRow: (row) => {
      if (isNonProtocolEntityKind(row.entity_kind)) return false;
      if (normalizeIndependentLaunchpadFlag(row.is_independent_launchpad) === 0) return false;
      if (isPersonalOrNonPlayableAccount(row) || hasExplicitLaunchpadNegation(row)) return false;
      if (isNonProjectOrNonLaunchpadUrl(row.website_url)) return false;
      if (isThirdPartyLaunchpadHostUrl(row.handle, row.website_url)) return false;
      if (
        !isWatchlistLaunchpadHandle(row.handle) &&
        (isZeroAiPlaceholderSummary(row.one_liner_zh) || !hasRealAiSummary(row.one_liner_zh, row.one_liner_en))
      ) return false;
      return classifyProjectSector({
        handle: row.handle,
        display_name: row.display_name,
        website_url: row.website_url,
        sector_narrative: row.sector_narrative,
        mechanism_type: row.mechanism_type,
        sub_narrative: row.sub_narrative,
        one_liner_zh: row.one_liner_zh,
        one_liner_en: row.one_liner_en,
        risk_note_zh: row.risk_note_zh,
        risk_note_en: row.risk_note_en,
        entity_kind: row.entity_kind,
        is_independent_launchpad: row.is_independent_launchpad,
      }) === 'meme_launchpad';
    },
  },
  {
    key: 'btc_ecosystem',
    isRequested: ({ ecoFilterSlug }) => ecoFilterSlug === 'bitcoin',
    matchesEntry: ({ row, chainInfo }) => (chainInfo?.slug || String(row.chain_slug || '').toLowerCase()) === 'bitcoin',
    matchesRow: (row) => isBitcoinEcosystemProject(row),
  },
  {
    key: 'gamefi',
    isRequested: ({ sectorFilter }) => sectorFilter === 'gamefi',
    matchesEntry: (entry) => entry.w21.sector_slug === 'gamefi',
    matchesRow: (row) =>
      classifyProjectSector({
        handle: row.handle,
        display_name: row.display_name,
        website_url: row.website_url,
        sector_narrative: row.sector_narrative,
        mechanism_type: row.mechanism_type,
        sub_narrative: row.sub_narrative,
        one_liner_zh: row.one_liner_zh,
        one_liner_en: row.one_liner_en,
      }) === 'gamefi',
  },
]);

const QUICK_VIEW_BY_KEY: Readonly<Record<DiscoverQuickViewKey, DiscoverQuickViewSpec>> = {
  meme_launchpad: DISCOVER_QUICK_VIEWS[0]!,
  btc_ecosystem: DISCOVER_QUICK_VIEWS[1]!,
  gamefi: DISCOVER_QUICK_VIEWS[2]!,
};

export function canUseCrossPoolQuickViews(poolMode: DiscoverPoolMode, tab: string): boolean {
  return poolMode === 'selected' && tab !== 'tracking';
}

export function isCrossPoolActiveProjectRow(row: Pick<ProjectRow, 'pool_tier' | 'grade' | 'entity_kind'>): boolean {
  if (isNonProtocolEntityKind(row.entity_kind)) return false;
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  const grade = String(row.grade || '').trim().toUpperCase();
  return ACTIVE_CROSS_POOL_TIERS.has(tier) && ACTIVE_CROSS_POOL_GRADES.has(grade);
}

export function loadObservationQuickViewRows(
  intelDb: DatabaseSync,
  excludeHandles: ReadonlySet<string>,
): ProjectRow[] {
  try {
    const obsRows = intelDb
      .prepare(
        `SELECT * FROM projects
         WHERE pool_tier = 'observation' AND UPPER(grade) IN ('S', 'A', 'B')
         ORDER BY first_seen_at DESC, created_at DESC`,
      )
      .all() as unknown as ProjectRow[];
    return obsRows.filter((row) => {
      const h = String(row.handle || '').toLowerCase();
      if (!h || excludeHandles.has(h)) return false;
      return DISCOVER_QUICK_VIEWS.some((qv) => qv.matchesRow(row));
    });
  } catch {
    return [];
  }
}

export interface DiscoverQuickViewResolution<T extends DiscoverQuickViewCandidate> {
  activeCrossPoolViews: DiscoverQuickViewKey[];
  filteredBase: T[];
  chainFacetBase: T[];
  quickViewCounts: DiscoverQuickViewCounts;
  sectorCountOverrides?: Partial<Record<string, number>>;
  chainCountOverrides?: Readonly<Record<string, { name: string; count: number }>>;
}

export function resolveDiscoverQuickViews<T extends DiscoverQuickViewCandidate>(opts: {
  allowCrossPool: boolean;
  filters: DiscoverQuickViewFilters;
  defaultEntries: T[];
  crossPoolUniverse: T[];
  matchesPostFilters: (entry: T) => boolean;
}): DiscoverQuickViewResolution<T> {
  const { allowCrossPool, filters, defaultEntries, crossPoolUniverse, matchesPostFilters } = opts;
  const countSource = allowCrossPool ? crossPoolUniverse : defaultEntries;
  const memeEntries = countSource.filter((e) => QUICK_VIEW_BY_KEY.meme_launchpad.matchesEntry(e));
  const btcEntries = countSource.filter((e) => QUICK_VIEW_BY_KEY.btc_ecosystem.matchesEntry(e));
  const gamefiEntries = countSource.filter((e) => QUICK_VIEW_BY_KEY.gamefi.matchesEntry(e));

  const quickViewCounts: DiscoverQuickViewCounts = {
    meme_launchpad: memeEntries.filter(matchesPostFilters).length,
    btc_ecosystem: btcEntries.filter(matchesPostFilters).length,
    gamefi: gamefiEntries.filter(matchesPostFilters).length,
  };

  if (!allowCrossPool) {
    return {
      activeCrossPoolViews: [],
      filteredBase: defaultEntries,
      chainFacetBase: defaultEntries,
      quickViewCounts,
    };
  }

  const activeCrossPoolViews = DISCOVER_QUICK_VIEWS
    .filter((qv) => qv.isRequested(filters))
    .map((qv) => qv.key);

  const sectorCountOverrides: Partial<Record<string, number>> = {
    meme_launchpad: quickViewCounts.meme_launchpad,
    gamefi: quickViewCounts.gamefi,
  };
  const btcChainOverride: Readonly<Record<string, { name: string; count: number }>> = {
    bitcoin: { name: 'Bitcoin', count: quickViewCounts.btc_ecosystem },
  };

  if (activeCrossPoolViews.length === 0) {
    return {
      activeCrossPoolViews,
      filteredBase: defaultEntries,
      chainFacetBase: defaultEntries,
      quickViewCounts,
      sectorCountOverrides,
      chainCountOverrides: btcChainOverride,
    };
  }

  const activeSpecs = activeCrossPoolViews.map((k) => QUICK_VIEW_BY_KEY[k]);
  const filteredBase = crossPoolUniverse.filter((entry) => activeSpecs.every((spec) => spec.matchesEntry(entry)));
  const activeSectorEntries = activeCrossPoolViews.includes('meme_launchpad')
    ? memeEntries
    : activeCrossPoolViews.includes('gamefi')
      ? gamefiEntries
      : null;

  return {
    activeCrossPoolViews,
    filteredBase,
    chainFacetBase: activeSectorEntries ?? defaultEntries,
    quickViewCounts,
    sectorCountOverrides,
    ...(activeSectorEntries ? {} : { chainCountOverrides: btcChainOverride }),
  };
}
