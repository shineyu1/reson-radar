import { useCallback, useEffect, useMemo, useState } from 'react';
import { Flame, Globe, RefreshCw, Search, X } from 'lucide-react';
import { fetchTrackingList, patchUserProjectState } from '../../lib/api';
import {
  emptyChainsBoardResponse,
  fetchChainsBoardSafe,
  peekChainsBoard,
} from '../../lib/board-api';
import {
  CHAIN_BOARD_COLUMNS_META,
  filterChainBoardColumns,
  resolveChainLaunchpadSlug,
  sortChainBoardCards,
} from '../../lib/board-helpers';
import { useI18n } from '../../lib/i18n';
import type {
  AuthMeResponse,
  ProjectDetail,
  ProjectSummary,
  UserProjectState,
} from '../../types/api';
import type {
  BoardSortKey,
  ChainBoardCardItem,
  ChainBoardResponse,
} from '../../types/board';
import { ChainBoardCard } from './ChainBoardCard';
import { ProjectInspectorDrawer } from './ProjectInspectorDrawer';
import { ThreeColBoardShell, type ThreeColColumnDef } from './ThreeColBoardShell';

export interface ChainBoardViewProps {
  authMe?: AuthMeResponse;
  onFocusProject: (handle: string) => void;
  onOpenChainLaunchpads?: (chainSlug: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade?: () => void;
  onOpenAuth?: () => void;
  onTrackingSynced?: (count: number) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function ChainBoardView({
  authMe,
  onFocusProject,
  onOpenChainLaunchpads,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onTrackingSynced,
  onToast,
}: ChainBoardViewProps) {
  const { lang } = useI18n();
  const isPro = Boolean(authMe && authMe.plan_tier !== 'free');
  const isOwner = Boolean(
    authMe?.authenticated &&
      (authMe.plan_tier === 'owner' ||
        authMe.user?.role === 'owner' ||
        authMe.user?.role === 'admin'),
  );

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [heatingOnly, setHeatingOnly] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [drawerHandle, setDrawerHandle] = useState<string | null>(null);
  const [trackedHandles, setTrackedHandles] = useState<Set<string>>(() => new Set());
  const [sortByCol, setSortByCol] = useState<Record<string, BoardSortKey>>({
    mature_active: 'default',
    upcoming_mainnet: 'default',
    newly_discovered: 'default',
  });

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 220);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const queryParams = useMemo(
    () => ({ q: debouncedQuery || undefined, limit_per_col: 40 }),
    [debouncedQuery],
  );

  const [board, setBoard] = useState<ChainBoardResponse>(
    () => peekChainsBoard(queryParams) ?? emptyChainsBoardResponse(),
  );
  const [loading, setLoading] = useState<boolean>(() => !peekChainsBoard(queryParams));
  const [degraded, setDegraded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = reloadNonce > 0;
    const cached = !forceRefresh ? peekChainsBoard(queryParams) : undefined;
    if (cached) {
      setBoard(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setDegraded(false);

    fetchChainsBoardSafe(queryParams, { forceRefresh }).then((res) => {
      if (cancelled) return;
      if (!res.degraded) setBoard(res.data);
      else if (!cached) setBoard(res.data);
      setDegraded(res.degraded);
      setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, [queryParams, reloadNonce]);

  useEffect(() => {
    if (!authMe?.authenticated && !isPro) {
      setTrackedHandles(new Set());
      return;
    }
    let cancelled = false;
    fetchTrackingList(lang)
      .then((res) => {
        if (!cancelled) {
          const next = new Set(res.items.map((i) => i.handle.toLowerCase()));
          setTrackedHandles(next);
          onTrackingSynced?.(next.size);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [authMe?.authenticated, isPro, lang, onTrackingSynced]);

  const handleSortChange = useCallback((colKey: string, nextSort: BoardSortKey) => {
    setSortByCol((prev) => ({ ...prev, [colKey]: nextSort }));
  }, []);

  const handleToggleTrack = useCallback(
    async (rawHandle: string) => {
      const clean = rawHandle.replace(/^@+/, '').toLowerCase();
      if (!authMe?.authenticated && !isPro) {
        onOpenAuth?.();
        return;
      }
      if (!isPro) {
        onOpenUpgrade?.();
        return;
      }
      const nextTracked = !trackedHandles.has(clean);
      try {
        await patchUserProjectState(clean, { is_tracked: nextTracked });
        setTrackedHandles((prev) => {
          const next = new Set(prev);
          if (nextTracked) next.add(clean);
          else next.delete(clean);
          onTrackingSynced?.(next.size);
          return next;
        });
        onToast(nextTracked ? '已加入我的跟进' : '已取消跟进', 'success');
      } catch (err) {
        onToast(err instanceof Error ? err.message : '更新跟进状态失败', 'error');
      }
    },
    [authMe?.authenticated, isPro, onOpenAuth, onOpenUpgrade, onToast, onTrackingSynced, trackedHandles],
  );

  const handleStateUpdated = useCallback(
    (handle: string, next: UserProjectState) => {
      const clean = handle.toLowerCase();
      setTrackedHandles((prev) => {
        const s = new Set(prev);
        if (next.is_tracked) s.add(clean);
        else s.delete(clean);
        onTrackingSynced?.(s.size);
        return s;
      });
    },
    [onTrackingSynced],
  );

  const handleOpenChainLaunchpads = useCallback(
    (item: ChainBoardCardItem) => {
      const slug = resolveChainLaunchpadSlug(item);
      if (onOpenChainLaunchpads) {
        onOpenChainLaunchpads(slug);
      } else {
        window.history.pushState({}, '', `/?tab=launchpads&chain=${encodeURIComponent(slug)}`);
      }
    },
    [onOpenChainLaunchpads],
  );

  const filteredCols = useMemo(
    () =>
      filterChainBoardColumns(board.columns, {
        q: searchInput,
        heatingOnly,
      }),
    [board.columns, searchInput, heatingOnly],
  );

  const columns = useMemo<ThreeColColumnDef<ChainBoardCardItem>[]>(
    () =>
      CHAIN_BOARD_COLUMNS_META.map((meta) => {
        const sorted = sortChainBoardCards(filteredCols[meta.key], sortByCol[meta.key] ?? 'default');
        return {
          key: meta.key,
          title: meta.title,
          shortTitle: meta.shortTitle,
          emoji: meta.emoji,
          tone: meta.tone,
          count: sorted.length,
          items: sorted,
          emptyText: meta.emptyText,
          getItemKey: (it, idx) => `${meta.key}:${it.slug}:${idx}`,
        };
      }),
    [filteredCols, sortByCol],
  );

  const toolbar = (
    <header
      data-testid="chain-board-toolbar"
      className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
          <Globe size={14} strokeWidth={2.1} />
        </span>
        <h1 className="text-[15.5px] font-bold tracking-[-0.02em] text-[var(--ink)] whitespace-nowrap">
          公链看板
        </h1>
        {board.counts.total > 0 && (
          <span className="hidden sm:inline-flex items-center rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] px-1.5 py-0.5 text-[11px] font-semibold mono-num text-[var(--muted)]">
            {board.counts.total} 条公链
          </span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0 flex-wrap sm:flex-nowrap">
        <div className="relative w-[150px] sm:w-[210px]">
          <Search
            size={13}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]"
          />
          <input
            type="text"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="搜索公链名称 / 叙事…"
            aria-label="搜索公链"
            data-testid="chain-board-search"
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

        <div
          role="group"
          aria-label="升温筛选"
          data-testid="chain-board-heating-filter"
          className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5"
        >
          <button
            type="button"
            data-testid="chain-filter-all"
            aria-pressed={!heatingOnly}
            onClick={() => setHeatingOnly(false)}
            className={`h-6.5 px-2.5 rounded-lg text-[12px] whitespace-nowrap ar-ease ${
              !heatingOnly
                ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            全部
          </button>
          <button
            type="button"
            data-testid="chain-filter-heating"
            aria-pressed={heatingOnly}
            onClick={() => setHeatingOnly(true)}
            className={`h-6.5 px-2.5 rounded-lg text-[12px] whitespace-nowrap inline-flex items-center gap-1 ar-ease ${
              heatingOnly
                ? 'bg-[var(--surface)] text-[var(--rose)] font-semibold shadow-[var(--shadow-sm)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <Flame size={12} />
            <span>仅看升温</span>
          </button>
        </div>

        <button
          type="button"
          data-testid="chain-board-refresh"
          onClick={() => setReloadNonce((n) => n + 1)}
          disabled={loading}
          title="刷新公链看板"
          aria-label="刷新公链看板"
          className="h-7.5 w-7.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center disabled:opacity-60 ar-ease shrink-0"
        >
          <RefreshCw size={13} className={loading ? 'animate-spin text-[var(--brand)]' : ''} />
        </button>
      </div>
    </header>
  );

  return (
    <div data-testid="warroom-view" className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <ThreeColBoardShell
        testId="chain-3col-board"
        toolbar={toolbar}
        columns={columns}
        sortByCol={sortByCol}
        onSortChange={handleSortChange}
        loading={loading}
        degraded={degraded}
        degradedNotice="公链三栏看板接口暂未响应，已自动降级为空态展示，请稍后重试"
        onRetry={() => setReloadNonce((n) => n + 1)}
        renderCard={(item) => (
          <ChainBoardCard
            item={item}
            onSelectProject={(h) => setDrawerHandle(h)}
            onOpenChainLaunchpads={handleOpenChainLaunchpads}
          />
        )}
      />

      <ProjectInspectorDrawer
        handle={drawerHandle}
        isPro={isPro}
        isOwner={isOwner}
        onClose={() => setDrawerHandle(null)}
        onToggleTrack={(it) => void handleToggleTrack(it.handle)}
        onStateUpdated={handleStateUpdated}
        onFocusHandle={onFocusProject}
        onOpenSharePoster={onOpenSharePoster}
        onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onToast={onToast}
      />
    </div>
  );
}
