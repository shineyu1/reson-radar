import { extractRootDomain, safeExternalUrl } from './format';
import {
  BTC_ECOSYSTEM_CHAIN,
  DISCOVER_QUICK_VIEWS,
  EMPTY_QUICK_VIEW_SNAPSHOTS,
  GAMEFI_SECTOR,
  getChainFacetCount,
  getDiscoverQuickViewSpec,
  getSectorFacetCount,
  hasActiveDiscoverQuickView,
  isDiscoverQuickViewActive,
  MEME_LAUNCHPAD_SECTOR,
  pruneQuickViewSnapshotsOnPatch,
  resolveDiscoverQuickViewCount,
  toggleDiscoverQuickView,
  type DiscoverQuickViewCountSources,
  type DiscoverQuickViewEntrySnapshot,
  type DiscoverQuickViewSharedChrome,
  type DiscoverQuickViewSnapshotState,
  type DiscoverQuickViewSpec,
  type DiscoverQuickViewToggleResult,
  type DiscoverQuickViewTone,
} from './discover-quick-views';
import type {
  DiscoverQuery,
  DiscoverSectorSlug,
  LangCode,
  ProjectSummary,
  SectorFacetItem,
} from '../types/api';

export {
  BTC_ECOSYSTEM_CHAIN,
  DISCOVER_QUICK_VIEWS,
  EMPTY_QUICK_VIEW_SNAPSHOTS,
  GAMEFI_SECTOR,
  getChainFacetCount,
  getDiscoverQuickViewSpec,
  getSectorFacetCount,
  hasActiveDiscoverQuickView,
  isDiscoverQuickViewActive,
  MEME_LAUNCHPAD_SECTOR,
  pruneQuickViewSnapshotsOnPatch,
  resolveDiscoverQuickViewCount,
  toggleDiscoverQuickView,
};
export type {
  DiscoverQuickViewCountSources,
  DiscoverQuickViewEntrySnapshot,
  DiscoverQuickViewSharedChrome,
  DiscoverQuickViewSnapshotState,
  DiscoverQuickViewSpec,
  DiscoverQuickViewToggleResult,
  DiscoverQuickViewTone,
};

export const DEFAULT_DISCOVER_SECTORS: ReadonlyArray<{
  slug: DiscoverSectorSlug;
  label_zh: string;
  label_en: string;
}> = [
  { slug: 'all', label_zh: '全部赛道', label_en: 'All Sectors' },
  { slug: 'meme_launchpad', label_zh: 'Meme 发射台', label_en: 'Meme Launchpad' },
  { slug: 'gamefi', label_zh: 'GameFi', label_en: 'GameFi' },
  { slug: 'infra_chain', label_zh: '公链 & 基建', label_en: 'Chains & Infra' },
  { slug: 'perp_dex', label_zh: 'Perp & 交易', label_en: 'Perp & DEX' },
  { slug: 'stable_yield', label_zh: '稳定币 & 生息', label_en: 'Stable & Yield' },
  { slug: 'ai_agent', label_zh: 'AI & Agent', label_en: 'AI & Agent' },
  { slug: 'prediction', label_zh: '预测市场', label_en: 'Prediction' },
  { slug: 'tcg_rwa', label_zh: 'RWA & 消费应用', label_en: 'RWA & Consumer' },
];

export interface MemeLaunchpadRestoreSnapshot {
  sector: DiscoverSectorSlug;
  subtab: NonNullable<DiscoverQuery['subtab']>;
  sort: DiscoverQuery['sort'];
  pool: DiscoverQuery['pool'];
}

export interface MemeLaunchpadToggleResult {
  activated: boolean;
  patch: Partial<DiscoverQuery>;
  nextQuery: DiscoverQuery;
  nextSnapshot: MemeLaunchpadRestoreSnapshot | null;
}

export function cleanDiscoverSectorLabelZh(raw: string): string {
  return raw.replace('链上抽卡 & 潮玩', 'RWA & 消费应用');
}

export function isMemeLaunchpadActive(query: Pick<DiscoverQuery, 'sector'>): boolean {
  return query.sector === MEME_LAUNCHPAD_SECTOR;
}

export function isGameFiActive(query: Pick<DiscoverQuery, 'sector' | 'quickView'>): boolean {
  return query.quickView === 'gamefi' || query.sector === GAMEFI_SECTOR;
}

export function buildDiscoverSectorOptions(
  sectorFacets: ReadonlyArray<SectorFacetItem> | undefined,
  lang: LangCode,
): Array<{ slug: DiscoverSectorSlug; text: string }> {
  const nonAllFacets = (sectorFacets || []).filter((s) => s.slug !== 'all');
  if (nonAllFacets.length > 0) {
    return [...nonAllFacets]
      .sort((a, b) => b.count - a.count)
      .map((s) => ({
        slug: s.slug,
        text: `${lang === 'en' ? s.label_en : cleanDiscoverSectorLabelZh(s.label_zh)}${s.count > 0 ? ` (${s.count})` : ''}`,
      }));
  }
  return DEFAULT_DISCOVER_SECTORS.slice(1).map((s) => ({
    slug: s.slug,
    text: lang === 'en' ? s.label_en : s.label_zh,
  }));
}

/**
 * Pure SSOT state transition for the top-level "Meme Launchpad" one-click shortcut pill.
 * Kept for backwards compatibility with legacy callers; new UI uses `toggleDiscoverQuickView`.
 */
export function toggleMemeLaunchpadShortcut(
  current: DiscoverQuery,
  previousSnapshot: MemeLaunchpadRestoreSnapshot | null,
): MemeLaunchpadToggleResult {
  if (!isMemeLaunchpadActive(current)) {
    const nextSnapshot: MemeLaunchpadRestoreSnapshot = {
      sector: current.sector && current.sector !== MEME_LAUNCHPAD_SECTOR ? current.sector : 'all',
      subtab: current.subtab || 'featured',
      sort: current.sort,
      pool: current.pool,
    };
    const patch: Partial<DiscoverQuery> = {
      sector: MEME_LAUNCHPAD_SECTOR,
      subtab: 'latest',
      sort: 'latest',
      pool: undefined,
    };
    return {
      activated: true,
      patch,
      nextQuery: { ...current, ...patch },
      nextSnapshot,
    };
  }

  const restoredSector: DiscoverSectorSlug =
    previousSnapshot && previousSnapshot.sector !== MEME_LAUNCHPAD_SECTOR
      ? previousSnapshot.sector
      : 'all';
  const restoredSubtab: NonNullable<DiscoverQuery['subtab']> = previousSnapshot?.subtab || 'featured';
  const restoredSort: DiscoverQuery['sort'] = previousSnapshot
    ? (restoredSubtab === 'featured' && previousSnapshot.sort === undefined ? undefined : previousSnapshot.sort)
    : undefined;
  const restoredPool: DiscoverQuery['pool'] = previousSnapshot ? previousSnapshot.pool : 'selected';
  const patch: Partial<DiscoverQuery> = {
    sector: restoredSector,
    subtab: restoredSubtab,
    sort: restoredSort,
    pool: restoredPool,
  };
  return {
    activated: false,
    patch,
    nextQuery: { ...current, ...patch },
    nextSnapshot: null,
  };
}

const SOCIAL_ONLY_HOSTS = new Set(['x.com', 'twitter.com', 't.co', 'mobile.twitter.com']);

export function resolveRowWebsiteLink(
  item: Pick<ProjectSummary, 'locked' | 'website_url' | 'domain_verification'>,
): { href: string; label: string } | null {
  if (item.locked) return null;
  const href = safeExternalUrl(item.domain_verification?.current_url || item.website_url || undefined);
  if (!href) return null;
  const host = extractRootDomain(href).toLowerCase();
  if (!host || SOCIAL_ONLY_HOSTS.has(host)) return null;
  const canonical = (item.domain_verification?.canonical_root_domain || '').trim().replace(/^www\./i, '');
  return { href, label: canonical || host };
}
