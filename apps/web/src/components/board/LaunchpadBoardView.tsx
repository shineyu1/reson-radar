import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { ChainIcon } from '../ChainIcon';
import {
  emptyLaunchpadsBoardResponse,
  fetchLaunchpadsBoardSafe,
  peekLaunchpadsBoard,
} from '../../lib/board-api';
import {
  filterLaunchpadBoardColumns,
  LAUNCHPAD_BOARD_COLUMNS_META,
  sortLaunchpadBoardCards,
} from '../../lib/board-helpers';
import type {
  BoardSortKey,
  LaunchpadBoardBucket,
  LaunchpadBoardCardItem,
  LaunchpadBoardResponse,
} from '../../types/board';
import { LaunchpadBoardCard } from './LaunchpadBoardCard';
import { ThreeColBoardShell, type ThreeColColumnDef } from './ThreeColBoardShell';

export interface LaunchpadBoardViewProps {
  activeChain: string;
  onChainChange: (chain: string) => void;
  subViewSwitcher: ReactNode;
  subStrip?: ReactNode;
  trackedHandles: Set<string>;
  onToggleTrack: (handle: string) => void;
  onSelectProject: (handle: string) => void;
}

export function LaunchpadBoardView({
  activeChain,
  onChainChange,
  subViewSwitcher,
  subStrip,
  trackedHandles,
  onToggleTrack,
  onSelectProject,
}: LaunchpadBoardViewProps) {
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [sortByCol, setSortByCol] = useState<Record<string, BoardSortKey>>({
    mature_live: 'default',
    upcoming_launch: 'default',
    newly_discovered: 'default',
  });

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 220);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const queryParams = useMemo(
    () => ({
      chain: activeChain || 'all',
      q: debouncedQuery || undefined,
      unread_only: unreadOnly || undefined,
      limit_per_col: 60,
    }),
    [activeChain, debouncedQuery, unreadOnly],
  );

  const [board, setBoard] = useState<LaunchpadBoardResponse>(
    () => peekLaunchpadsBoard(queryParams) ?? emptyLaunchpadsBoardResponse(),
  );
  const [loading, setLoading] = useState<boolean>(() => !peekLaunchpadsBoard(queryParams));
  const [degraded, setDegraded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = reloadNonce > 0;
    const cached = !forceRefresh ? peekLaunchpadsBoard(queryParams) : undefined;
    if (cached) {
      setBoard(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setDegraded(false);

    fetchLaunchpadsBoardSafe(queryParams, { forceRefresh }).then((res) => {
      if (cancelled) return;
      if (!res.degraded) {
        setBoard(res.data);
      } else if (!cached) {
        setBoard(res.data);
      }
      setDegraded(res.degraded);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [queryParams, reloadNonce]);

  const handleSortChange = useCallback((colKey: string, nextSort: BoardSortKey) => {
    setSortByCol((prev) => ({ ...prev, [colKey]: nextSort }));
  }, []);

  const filteredCols = useMemo(
    () =>
      filterLaunchpadBoardColumns(board.columns, {
        chain: activeChain,
        q: searchInput,
        unreadOnly,
      }),
    [board.columns, activeChain, searchInput, unreadOnly],
  );

  const columns = useMemo<ThreeColColumnDef<LaunchpadBoardCardItem>[]>(
    () =>
      LAUNCHPAD_BOARD_COLUMNS_META.map((meta) => {
        const rawItems = filteredCols[meta.key];
        const sorted = sortLaunchpadBoardCards(rawItems, sortByCol[meta.key] ?? 'default');
        return {
          key: meta.key,
          title: meta.title,
          shortTitle: meta.shortTitle,
          emoji: meta.emoji,
          tone: meta.tone,
          count: sorted.length,
          items: sorted,
          emptyText: meta.emptyText,
          getItemKey: (it, idx) => `${meta.key}:${it.handle || it.name}:${idx}`,
        };
      }),
    [filteredCols, sortByCol],
  );

  const normalizedChain = (activeChain || 'all').toLowerCase();
  const chainFacets = board.chain_facets;

  const toolbar = (
    <header
      data-testid="launchpad-board-toolbar"
      className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3 sm:px-4 py-2 flex flex-wrap lg:flex-nowrap items-center justify-between gap-2 min-w-0"
    >
      {/* Left: Sub-view switcher */}
      <div className="shrink-0 flex items-center gap-2">{subViewSwitcher}</div>

      {/* Center: Chain fast-filter pills */}
      <div
        role="tablist"
        aria-label="发射台公链快切"
        data-testid="launchpad-board-chain-pills"
        className="order-3 lg:order-2 w-full lg:w-auto lg:flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar py-0.5"
      >
        <button
          type="button"
          data-testid="launchpad-chain-pill-all"
          onClick={() => onChainChange('all')}
          className={`h-7 px-2.5 rounded-full border text-[12px] whitespace-nowrap shrink-0 ar-ease ${
            normalizedChain === 'all'
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
              : 'border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
          }`}
        >
          全部
          {board.counts.total > 0 && (
            <span className="ml-1 text-[10.5px] mono-num opacity-80">{board.counts.total}</span>
          )}
        </button>

        {chainFacets.map((facet) => {
          const active = normalizedChain === facet.slug.toLowerCase();
          return (
            <button
              key={facet.slug}
              type="button"
              data-testid={`launchpad-chain-pill-${facet.slug}`}
              onClick={() => onChainChange(active ? 'all' : facet.slug)}
              className={`h-7 px-2.5 rounded-full border text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease ${
                active
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                  : 'border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
              }`}
            >
              <ChainIcon slug={facet.slug} name={facet.label} size={13} />
              <span>{facet.label}</span>
              <span className="text-[10.5px] mono-num opacity-75">{facet.count}</span>
            </button>
          );
        })}
      </div>

      {/* Right: Compact search + unread toggle + refresh */}
      <div className="order-2 lg:order-3 flex items-center gap-1.5 shrink-0">
        <div className="relative w-[136px] sm:w-[168px]">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]"
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜发射台 / 链…"
            aria-label="搜索发射台"
            data-testid="launchpad-board-search"
            className="w-full h-7.5 pl-7 pr-6 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:border-[var(--brand-border)] focus:bg-[var(--surface)] outline-none ar-ease"
          />
          {searchInput && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => setSearchInput('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)] p-0.5"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <button
          type="button"
          data-testid="launchpad-board-unread-toggle"
          aria-pressed={unreadOnly}
          onClick={() => setUnreadOnly((v) => !v)}
          className={`h-7.5 px-2.5 rounded-lg border text-[12px] whitespace-nowrap inline-flex items-center gap-1.5 ar-ease ${
            unreadOnly
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
              : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
          }`}
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              unreadOnly ? 'bg-[var(--brand)]' : 'bg-[var(--muted-2)]'
            }`}
          />
          <span>只看未读</span>
        </button>

        <button
          type="button"
          data-testid="launchpad-board-refresh"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={loading}
          title="刷新看板"
          aria-label="刷新发射台看板"
          className="h-7.5 w-7.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center disabled:opacity-60 ar-ease shrink-0"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin text-[var(--brand)]' : ''} />
        </button>
      </div>
    </header>
  );

  return (
    <ThreeColBoardShell
      testId="launchpad-3col-board"
      toolbar={toolbar}
      subStrip={subStrip}
      columns={columns}
      sortByCol={sortByCol}
      onSortChange={handleSortChange}
      loading={loading}
      degraded={degraded}
      degradedNotice="发射台三栏看板接口暂未响应，已降级为空态展示，可切换至「⚡ 新模式异动流」或稍后重试"
      onRetry={() => setReloadNonce((n) => n + 1)}
      renderCard={(item, colKey) => (
        <LaunchpadBoardCard
          item={item}
          bucket={colKey as LaunchpadBoardBucket}
          tracked={item.is_tracked || trackedHandles.has(item.handle.toLowerCase())}
          onSelectProject={onSelectProject}
          onToggleTrack={onToggleTrack}
        />
      )}
    />
  );
}
