import type {
  DiscoverQuery,
  DiscoverQuickViewCounts,
  DiscoverQuickViewKey,
  DiscoverSectorSlug,
  SectorFacetItem,
} from '../types/api';

export const MEME_LAUNCHPAD_SECTOR: DiscoverSectorSlug = 'meme_launchpad';
export const BTC_ECOSYSTEM_CHAIN = 'bitcoin';
export const GAMEFI_SECTOR: DiscoverSectorSlug = 'gamefi';

export type DiscoverQuickViewTone = 'brand' | 'btc' | 'gamefi';

export interface DiscoverQuickViewCountSources {
  quickViewCounts?: DiscoverQuickViewCounts;
  sectorFacets?: ReadonlyArray<SectorFacetItem>;
  chains?: ReadonlyArray<{ slug: string; name?: string; count: number }>;
}

export interface DiscoverQuickViewSpec {
  key: DiscoverQuickViewKey;
  testId: string;
  countTestId: string;
  tone: DiscoverQuickViewTone;
  labelZh: string;
  labelEn: string;
  titleActiveZh: string;
  titleActiveEn: string;
  titleInactiveZh: string;
  titleInactiveEn: string;
  defaultPreLaunchOnly: boolean;
  isActive: (query: Pick<DiscoverQuery, 'sector' | 'chain' | 'quickView'>) => boolean;
  captureOwnField: (query: DiscoverQuery) => Partial<DiscoverQuery>;
  activateOwnField: () => Partial<DiscoverQuery>;
  restoreOwnField: (captured: Partial<DiscoverQuery> | undefined) => Partial<DiscoverQuery>;
  isLeftByPatch: (patch: Partial<DiscoverQuery>) => boolean;
  resolveCount: (sources: DiscoverQuickViewCountSources) => number | null;
}

export interface DiscoverQuickViewSharedChrome {
  subtab: NonNullable<DiscoverQuery['subtab']>;
  sort: DiscoverQuery['sort'];
  pool: DiscoverQuery['pool'];
  preLaunchOnly: boolean | undefined;
}

export interface DiscoverQuickViewEntrySnapshot {
  field: Partial<DiscoverQuery>;
  preLaunchOnly: boolean | undefined;
}

export interface DiscoverQuickViewSnapshotState {
  sharedChrome: DiscoverQuickViewSharedChrome | null;
  entries: Partial<Record<DiscoverQuickViewKey, DiscoverQuickViewEntrySnapshot>>;
}

export interface DiscoverQuickViewToggleResult {
  key: DiscoverQuickViewKey;
  activated: boolean;
  patch: Partial<DiscoverQuery>;
  nextQuery: DiscoverQuery;
  nextSnapshots: DiscoverQuickViewSnapshotState;
}

export const EMPTY_QUICK_VIEW_SNAPSHOTS: DiscoverQuickViewSnapshotState = Object.freeze({
  sharedChrome: null,
  entries: Object.freeze({}),
});

function normalizeChainSlug(raw?: string | null): string {
  return String(raw || '').trim().toLowerCase();
}

export function readNonNegativeCount(raw: unknown): number | null {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return null;
  return Math.max(0, Math.floor(raw));
}

export function getSectorFacetCount(
  sectorFacets: ReadonlyArray<SectorFacetItem> | undefined,
  slug: DiscoverSectorSlug,
): number | null {
  if (!Array.isArray(sectorFacets) || sectorFacets.length === 0) return null;
  const hit = sectorFacets.find((item) => item.slug === slug);
  return hit ? readNonNegativeCount(hit.count) : null;
}

export function getChainFacetCount(
  chains: ReadonlyArray<{ slug: string; count: number }> | undefined,
  slug: string,
): number | null {
  if (!Array.isArray(chains) || chains.length === 0) return null;
  const target = normalizeChainSlug(slug);
  const hit = chains.find((item) => normalizeChainSlug(item.slug) === target);
  return hit ? readNonNegativeCount(hit.count) : null;
}

/**
 * Unified Discover Top Quick-View Pills SSOT.
 * Declaratively drives triple quick-view pills ("Meme Launchpad", "BTC Ecosystem", "GameFi")
 * with zero per-pill conditionals, orthogonal stacking, bidirectional filter sync,
 * and zero-jump counts.
 */
export const DISCOVER_QUICK_VIEWS: ReadonlyArray<DiscoverQuickViewSpec> = Object.freeze<DiscoverQuickViewSpec[]>([
  {
    key: 'meme_launchpad',
    testId: 'filter-meme-launchpad-pill',
    countTestId: 'filter-meme-launchpad-count',
    tone: 'brand',
    labelZh: 'Meme 发射台',
    labelEn: 'Meme Launchpad',
    titleActiveZh: '再次点击恢复原赛道与排序',
    titleActiveEn: 'Click again to restore previous sector & sort',
    titleInactiveZh: '一键查看全网新链 Meme 发射台（默认仅看未开盘、按最新冒头排序）',
    titleInactiveEn: 'One-click Meme Launchpad radar (defaults to pre-launch & newest)',
    defaultPreLaunchOnly: true,
    isActive: (query) => query.sector === MEME_LAUNCHPAD_SECTOR,
    captureOwnField: (query) => ({
      sector: query.sector && query.sector !== MEME_LAUNCHPAD_SECTOR ? query.sector : 'all',
    }),
    activateOwnField: () => ({ sector: MEME_LAUNCHPAD_SECTOR, quickView: undefined }),
    restoreOwnField: (captured) => ({
      sector: captured?.sector && captured.sector !== MEME_LAUNCHPAD_SECTOR ? captured.sector : 'all',
    }),
    isLeftByPatch: (patch) => patch.sector !== undefined && patch.sector !== MEME_LAUNCHPAD_SECTOR,
    resolveCount: ({ quickViewCounts, sectorFacets }) =>
      readNonNegativeCount(quickViewCounts?.meme_launchpad) ??
      getSectorFacetCount(sectorFacets, MEME_LAUNCHPAD_SECTOR),
  },
  {
    key: 'btc_ecosystem',
    testId: 'filter-btc-ecosystem-pill',
    countTestId: 'filter-btc-ecosystem-count',
    tone: 'btc',
    labelZh: 'BTC 生态',
    labelEn: 'BTC Ecosystem',
    titleActiveZh: '再次点击恢复原生态与排序',
    titleActiveEn: 'Click again to restore previous ecosystem & sort',
    titleInactiveZh: '一键查看比特币及 L2 / 符文 / 铭文 / BTCFi 生态（按最新冒头排序，可叠加发射台与仅看未开盘）',
    titleInactiveEn: 'One-click Bitcoin, L2, Runes & BTCFi ecosystem radar (newest first, stackable)',
    defaultPreLaunchOnly: false,
    isActive: (query) => normalizeChainSlug(query.chain) === BTC_ECOSYSTEM_CHAIN,
    captureOwnField: (query) => ({
      chain: query.chain && normalizeChainSlug(query.chain) !== BTC_ECOSYSTEM_CHAIN ? query.chain : 'all',
    }),
    activateOwnField: () => ({ chain: BTC_ECOSYSTEM_CHAIN }),
    restoreOwnField: (captured) => ({
      chain: captured?.chain && normalizeChainSlug(captured.chain) !== BTC_ECOSYSTEM_CHAIN ? captured.chain : 'all',
    }),
    isLeftByPatch: (patch) => patch.chain !== undefined && normalizeChainSlug(patch.chain) !== BTC_ECOSYSTEM_CHAIN,
    resolveCount: ({ quickViewCounts, chains }) =>
      readNonNegativeCount(quickViewCounts?.btc_ecosystem) ??
      getChainFacetCount(chains, BTC_ECOSYSTEM_CHAIN),
  },
  {
    key: 'gamefi',
    testId: 'filter-gamefi-pill',
    countTestId: 'filter-gamefi-count',
    tone: 'gamefi',
    labelZh: 'GameFi',
    labelEn: 'GameFi',
    titleActiveZh: '再次点击恢复原赛道与排序',
    titleActiveEn: 'Click again to restore previous sector & sort',
    titleInactiveZh: '一键查看链游 / Web3 游戏与全链游生态（按最新冒头排序，可叠加公链与仅看未开盘）',
    titleInactiveEn: 'One-click GameFi & Web3 gaming radar (newest first, stackable)',
    defaultPreLaunchOnly: false,
    isActive: (query) => query.quickView === 'gamefi' || query.sector === GAMEFI_SECTOR,
    captureOwnField: (query) => ({
      sector: query.sector && query.sector !== GAMEFI_SECTOR ? query.sector : 'all',
      quickView: query.quickView && query.quickView !== 'gamefi' ? query.quickView : undefined,
    }),
    activateOwnField: () => ({ sector: GAMEFI_SECTOR, quickView: 'gamefi' }),
    restoreOwnField: (captured) => ({
      sector: captured?.sector && captured.sector !== GAMEFI_SECTOR ? captured.sector : 'all',
      quickView: captured?.quickView && captured.quickView !== 'gamefi' ? captured.quickView : undefined,
    }),
    isLeftByPatch: (patch) =>
      (patch.quickView !== undefined && patch.quickView !== 'gamefi') ||
      (patch.sector !== undefined && patch.sector !== GAMEFI_SECTOR),
    resolveCount: ({ quickViewCounts, sectorFacets }) =>
      readNonNegativeCount(quickViewCounts?.gamefi) ??
      getSectorFacetCount(sectorFacets, GAMEFI_SECTOR),
  },
]);

export function getDiscoverQuickViewSpec(key: DiscoverQuickViewKey): DiscoverQuickViewSpec {
  const hit = DISCOVER_QUICK_VIEWS.find((qv) => qv.key === key);
  if (!hit) throw new Error(`Unknown discover quick view: ${key}`);
  return hit;
}

export function isDiscoverQuickViewActive(
  query: Pick<DiscoverQuery, 'sector' | 'chain' | 'quickView'>,
  key: DiscoverQuickViewKey,
): boolean {
  return getDiscoverQuickViewSpec(key).isActive(query);
}

export function hasActiveDiscoverQuickView(query: Pick<DiscoverQuery, 'sector' | 'chain' | 'quickView'>): boolean {
  return DISCOVER_QUICK_VIEWS.some((qv) => qv.isActive(query));
}

export function resolveDiscoverQuickViewCount(
  key: DiscoverQuickViewKey,
  sources: DiscoverQuickViewCountSources,
): number | null {
  return getDiscoverQuickViewSpec(key).resolveCount(sources);
}

/**
 * Unified orthogonal toggle transition for any quick view in `DISCOVER_QUICK_VIEWS`.
 * - Activating sets the view's own filter + `sort=latest` (`subtab='latest'`) + unlocked `pool: undefined`
 *   (+ `preLaunchOnly: true` only when `spec.defaultPreLaunchOnly` is true), capturing shared chrome only
 *   when transitioning from zero active quick views.
 * - Deactivating while a sibling quick view remains active ONLY restores this view's own filter (and its
 *   pre-entry `preLaunchOnly` if it owned `defaultPreLaunchOnly`), preserving sibling state intact.
 * - Deactivating the LAST active quick view restores original `subtab`, `sort`, `pool`, and `preLaunchOnly`.
 */
export function toggleDiscoverQuickView(
  key: DiscoverQuickViewKey,
  current: DiscoverQuery,
  previousSnapshots: DiscoverQuickViewSnapshotState = EMPTY_QUICK_VIEW_SNAPSHOTS,
): DiscoverQuickViewToggleResult {
  const spec = getDiscoverQuickViewSpec(key);
  const otherActive = DISCOVER_QUICK_VIEWS.some((qv) => qv.key !== key && qv.isActive(current));

  if (!spec.isActive(current)) {
    const ownActivate = spec.activateOwnField();
    const displaced = DISCOVER_QUICK_VIEWS.filter(
      (qv) => qv.key !== key && qv.isActive(current) && qv.isLeftByPatch(ownActivate),
    );
    const sharedChrome: DiscoverQuickViewSharedChrome | null = otherActive
      ? previousSnapshots.sharedChrome
      : {
          subtab: current.subtab || 'featured',
          sort: current.sort,
          pool: current.pool,
          preLaunchOnly: current.preLaunchOnly,
        };
    const nextEntries: Partial<Record<DiscoverQuickViewKey, DiscoverQuickViewEntrySnapshot>> = {
      ...previousSnapshots.entries,
    };
    let inheritedField: Partial<DiscoverQuery> | undefined;
    let displacedPreLaunchPatch: Partial<DiscoverQuery> = {};
    for (const d of displaced) {
      const snap = previousSnapshots.entries[d.key];
      if (!inheritedField && snap?.field) inheritedField = snap.field;
      if (d.defaultPreLaunchOnly && !spec.defaultPreLaunchOnly) {
        displacedPreLaunchPatch = { preLaunchOnly: snap?.preLaunchOnly };
      }
      delete nextEntries[d.key];
    }
    nextEntries[key] = {
      field: inheritedField ?? spec.captureOwnField(current),
      preLaunchOnly:
        displacedPreLaunchPatch.preLaunchOnly !== undefined
          ? displacedPreLaunchPatch.preLaunchOnly
          : current.preLaunchOnly,
    };
    const nextSnapshots: DiscoverQuickViewSnapshotState = {
      sharedChrome,
      entries: nextEntries,
    };
    const patch: Partial<DiscoverQuery> = {
      ...ownActivate,
      ...displacedPreLaunchPatch,
      subtab: 'latest',
      sort: 'latest',
      pool: undefined,
      ...(spec.defaultPreLaunchOnly ? { preLaunchOnly: true } : {}),
    };
    return {
      key,
      activated: true,
      patch,
      nextQuery: { ...current, ...patch },
      nextSnapshots,
    };
  }

  const entrySnapshot = previousSnapshots.entries[key];
  const nextEntries = { ...previousSnapshots.entries };
  delete nextEntries[key];
  const ownPatch = spec.restoreOwnField(entrySnapshot?.field);

  if (otherActive) {
    const patch: Partial<DiscoverQuery> = {
      ...ownPatch,
      ...(spec.defaultPreLaunchOnly ? { preLaunchOnly: entrySnapshot?.preLaunchOnly } : {}),
    };
    return {
      key,
      activated: false,
      patch,
      nextQuery: { ...current, ...patch },
      nextSnapshots: {
        sharedChrome: previousSnapshots.sharedChrome,
        entries: nextEntries,
      },
    };
  }

  const chrome = previousSnapshots.sharedChrome;
  const restoredSubtab: NonNullable<DiscoverQuery['subtab']> = chrome?.subtab || 'featured';
  const restoredSort: DiscoverQuery['sort'] = chrome
    ? (restoredSubtab === 'featured' && chrome.sort === undefined ? undefined : chrome.sort)
    : undefined;
  const restoredPool: DiscoverQuery['pool'] = chrome ? chrome.pool : 'selected';
  const restoredPreLaunch: boolean | undefined = chrome ? chrome.preLaunchOnly : entrySnapshot?.preLaunchOnly;

  const patch: Partial<DiscoverQuery> = {
    ...ownPatch,
    subtab: restoredSubtab,
    sort: restoredSort,
    pool: restoredPool,
    preLaunchOnly: restoredPreLaunch,
  };
  return {
    key,
    activated: false,
    patch,
    nextQuery: { ...current, ...patch },
    nextSnapshots: EMPTY_QUICK_VIEW_SNAPSHOTS,
  };
}

export function pruneQuickViewSnapshotsOnPatch(
  snapshots: DiscoverQuickViewSnapshotState,
  prevQuery: DiscoverQuery,
  patch: Partial<DiscoverQuery>,
): DiscoverQuickViewSnapshotState {
  const nextQuery: DiscoverQuery = {
    ...prevQuery,
    ...patch,
    ...(patch.sector !== undefined && patch.sector !== GAMEFI_SECTOR && patch.quickView === undefined
      ? { quickView: undefined }
      : {}),
  };
  if (!hasActiveDiscoverQuickView(nextQuery)) return EMPTY_QUICK_VIEW_SNAPSHOTS;
  let changed = false;
  const nextEntries = { ...snapshots.entries };
  for (const qv of DISCOVER_QUICK_VIEWS) {
    if (qv.isLeftByPatch(patch) && nextEntries[qv.key]) {
      delete nextEntries[qv.key];
      changed = true;
    }
  }
  return changed ? { sharedChrome: snapshots.sharedChrome, entries: nextEntries } : snapshots;
}
