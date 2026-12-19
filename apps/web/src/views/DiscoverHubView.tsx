import { useCallback, useEffect, useState } from 'react';
import { Gamepad2, Image, Layers, Rocket } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import {
  applyV3ChainRadarJump,
  applyV3SelectCategory,
  applyV3SelectScope,
  createInitialV3DiscoverState,
  V3_TOP_NAV_TABS,
  type V3DiscoverFilterState,
} from '../lib/v3-discover-state';
import type {
  DiscoverHubMode,
  DiscoverNavigationIntent,
  ProjectDetail,
  ProjectSummary,
  V3DiscoverCategory,
  V3DiscoverCountsContract,
  V3DiscoverSort,
  V3DiscoverTopNavId,
} from '../types/api';
import type { ToastPushFn } from '../components/Toast';
import DiscoverView from './DiscoverView';

export type { DiscoverHubMode };

interface DiscoverHubViewProps {
  initialMode?: DiscoverHubMode;
  initialSort?: V3DiscoverSort;
  navigationIntent?: DiscoverNavigationIntent | null;
  focusHandle: string | null;
  isPro?: boolean;
  isOwner?: boolean;
  onFocusHandled?: () => void;
  onTrackingDelta?: (delta: number) => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onToast: ToastPushFn;
}

function buildInitialStateFromUrl(
  initialMode: DiscoverHubMode,
  initialSort?: V3DiscoverSort,
): V3DiscoverFilterState {
  let state = createInitialV3DiscoverState();
  try {
    const params = new URLSearchParams(window.location.search);
    const qv = (params.get('category') || params.get('quick_view') || '').trim().toLowerCase();
    const chainRaw = (params.get('chains') || params.get('ecosystem') || params.get('chain') || '').trim().toLowerCase();
    const chains = chainRaw && chainRaw !== 'all'
      ? chainRaw.split(',').map((s) => s.trim()).filter(Boolean)
      : [];

    if (
      qv === 'meme_launchpad' ||
      qv === 'gamefi' ||
      qv === 'btc_eco' ||
      qv === 'btc_ecosystem' ||
      qv === 'nft'
    ) {
      const cat: V3DiscoverCategory = qv === 'btc_ecosystem' ? 'btc_eco' : (qv as V3DiscoverCategory);
      state = applyV3SelectCategory(state, cat);
    } else if (initialMode === 'meme_launchpad') {
      state = applyV3SelectCategory(state, 'meme_launchpad');
    }
    if (chains.length > 0) {
      state = {
        ...state,
        scope: 'all',
        inboxMode: 'all',
        chains: Array.from(new Set(chains)).sort(),
        sort: 'first_observed',
      };
    }
    if (params.get('has_funding') === '1' || initialMode === 'funding') {
      state = {
        ...state,
        scope: 'all',
        inboxMode: 'all',
        hasFunding: true,
        sort: 'first_observed',
      };
    }
    if (initialSort === 'hunters_24h') {
      state = { ...state, scope: 'all', inboxMode: 'all', sort: 'hunters_24h' };
    }
  } catch {
    if (initialMode === 'funding') {
      state = { ...state, scope: 'all', inboxMode: 'all', hasFunding: true, sort: 'first_observed' };
    } else if (initialSort === 'hunters_24h') {
      state = { ...state, scope: 'all', inboxMode: 'all', sort: 'hunters_24h' };
    }
  }
  return state;
}

export default function DiscoverHubView({
  initialMode = 'early',
  initialSort,
  navigationIntent = null,
  focusHandle,
  isPro = true,
  isOwner = false,
  onFocusHandled,
  onTrackingDelta,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onToast,
}: DiscoverHubViewProps) {
  const { pick } = useI18n();
  const [filterState, setFilterState] = useState<V3DiscoverFilterState>(() =>
    buildInitialStateFromUrl(initialMode, initialSort),
  );
  const [scopeCounts, setScopeCounts] = useState<V3DiscoverCountsContract['scope_counts'] | undefined>(undefined);
  const [categoryCounts, setCategoryCounts] = useState<V3DiscoverCountsContract['category_counts'] | undefined>(undefined);

  useEffect(() => {
    if (initialSort === 'hunters_24h') {
      setFilterState((prev) => ({ ...prev, scope: 'all', inboxMode: 'all', sort: 'hunters_24h' }));
    }
  }, [initialSort]);

  useEffect(() => {
    if (!navigationIntent) return;
    setFilterState((prev) => {
      const chainSlug = navigationIntent.chainSlug?.trim().toLowerCase() || '';
      if (navigationIntent.hubMode === 'meme_launchpad') {
        return chainSlug
          ? applyV3ChainRadarJump(prev, chainSlug, 'launchpads')
          : applyV3SelectCategory(prev, 'meme_launchpad');
      }
      if (navigationIntent.hubMode === 'gamefi') return applyV3SelectCategory(prev, 'gamefi');
      if (navigationIntent.hubMode === 'btc_ecosystem') return applyV3SelectCategory(prev, 'btc_eco');
      if (navigationIntent.hubMode === 'funding') {
        return {
          ...prev,
          scope: 'all',
          inboxMode: 'all',
          hasFunding: true,
          chains: chainSlug ? [chainSlug] : prev.chains,
          sort: 'first_observed',
        };
      }
      if (chainSlug) return applyV3ChainRadarJump(prev, chainSlug, 'projects');
      return applyV3SelectScope(prev, 'selected');
    });
  }, [navigationIntent]);

  const handleCountsUpdated = useCallback(
    (payload: {
      scopeCounts?: V3DiscoverCountsContract['scope_counts'];
      categoryCounts?: V3DiscoverCountsContract['category_counts'];
    }) => {
      if (payload.scopeCounts) setScopeCounts(payload.scopeCounts);
      if (payload.categoryCounts) setCategoryCounts(payload.categoryCounts);
    },
    [],
  );

  const handleTopNavClick = (id: V3DiscoverTopNavId) => {
    setFilterState((prev) => {
      if (id === 'all') {
        return {
          ...prev,
          category: null,
          sort: prev.scope === 'selected' ? 'recommend' : 'first_observed',
        };
      }
      if (id === 'selected') return applyV3SelectScope(prev, 'selected');
      return applyV3SelectCategory(prev, id);
    });
  };

  const resolveTopNavCount = (id: V3DiscoverTopNavId): number | undefined => {
    if (id === 'all') return filterState.scope === 'selected' ? scopeCounts?.selected : scopeCounts?.all;
    if (id === 'meme_launchpad') return categoryCounts?.meme_launchpad;
    if (id === 'gamefi') return categoryCounts?.gamefi;
    if (id === 'btc_eco') return categoryCounts?.btc_eco;
    if (id === 'nft') return categoryCounts?.nft;
    return undefined;
  };

  const renderIcon = (id: V3DiscoverTopNavId, active: boolean) => {
    const cls = active ? 'text-[var(--brand)] shrink-0' : 'text-[var(--muted)] shrink-0';
    if (id === 'all') return <Layers size={13.5} strokeWidth={1.85} className={cls} />;
    if (id === 'meme_launchpad') return <Rocket size={13.5} strokeWidth={1.85} className={cls} />;
    if (id === 'gamefi') return <Gamepad2 size={13.5} strokeWidth={1.85} className={cls} />;
    if (id === 'nft') return <Image size={13.5} strokeWidth={1.85} className={cls} />;
    return (
      <span
        aria-hidden="true"
        className={`text-[12px] font-bold leading-none shrink-0 ${active ? 'text-[var(--amber-ink)]' : 'text-[var(--muted)]'}`}
      >
        ₿
      </span>
    );
  };

  return (
    <div data-testid="discover-hub" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]">
      {/* Row 1: Pure Type Tabs (All | Launchpads | GameFi | BTC Eco | NFT) — strictly Pre-TGE focused */}
      <div
        data-testid="discover-hub-top-tabs"
        role="tablist"
        aria-label={pick('项目类型筛选', 'Project type tabs')}
        className="shrink-0 min-h-11 px-3.5 sm:px-5 border-b border-[var(--border-soft)] bg-[var(--surface)] flex items-center gap-0.5 overflow-x-auto no-scrollbar"
      >
        {V3_TOP_NAV_TABS.map((tab) => {
          const active = tab.id === 'all' ? filterState.category === null : filterState.category === tab.id;
          const count = resolveTopNavCount(tab.id);
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              data-active={active ? 'true' : 'false'}
              data-testid={`discover-subtab-${tab.id}`}
              onClick={() => handleTopNavClick(tab.id)}
              className={`relative h-11 px-2.5 sm:px-3 text-[13px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease ${
                active
                  ? 'text-[var(--ink)] font-semibold'
                  : 'text-[var(--muted)] hover:text-[var(--ink-2)] font-medium'
              }`}
            >
              {renderIcon(tab.id, active)}
              <span>{pick(tab.labelZh, tab.labelEn)}</span>
              {typeof count === 'number' && (
                <span
                  data-testid={`discover-subtab-count-${tab.id}`}
                  className={`rounded-full px-1.5 py-0.5 text-[10.5px] leading-none mono-num ${
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                      : 'bg-[var(--surface-sub)] text-[var(--muted)]'
                  }`}
                >
                  {count}
                </span>
              )}
              {active && (
                <span
                  aria-hidden="true"
                  data-testid={`discover-category-underline-${tab.id}`}
                  className="absolute bottom-0 left-2.5 right-2.5 h-[2px] rounded-t-full bg-[var(--brand)]"
                />
              )}
            </button>
          );
        })}
      </div>

      <DiscoverView
        filterState={filterState}
        onFilterStateChange={setFilterState}
        focusHandle={focusHandle}
        isPro={isPro}
        isOwner={isOwner}
        onCountsUpdated={handleCountsUpdated}
        onFocusHandled={onFocusHandled}
        onTrackingDelta={onTrackingDelta}
        onOpenSharePoster={onOpenSharePoster}
        onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onToast={onToast}
      />
    </div>
  );
}
