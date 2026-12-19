import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Globe, RefreshCw, Search, X } from 'lucide-react';
import type { ToastPushFn } from '../Toast';
import { fetchTrackingList, patchUserProjectState } from '../../lib/api';
import { emptyChainsBoardResponse, fetchChainsBoardSafe, peekChainsBoard } from '../../lib/board-api';
import { resolveChainLaunchpadSlug } from '../../lib/board-helpers';
import { useI18n } from '../../lib/i18n';
import type { AuthMeResponse, ProjectDetail, ProjectSummary, UserProjectState } from '../../types/api';
import type { ChainBoardBucket, ChainBoardCardItem, ChainBoardResponse } from '../../types/board';
import { ChainRadarDetailPane, ChainRadarListRow } from './ChainRadarDetailPane';
import { ProjectInspectorDrawer } from './ProjectInspectorDrawer';

export type ChainRadarBucketFilter = 'all' | ChainBoardBucket;

export interface ChainRadarViewProps {
  authMe?: AuthMeResponse;
  onFocusProject: (handle: string) => void;
  onOpenChainLaunchpads?: (chainSlug: string) => void;
  onOpenChainEarlyProjects?: (chainSlug: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade?: () => void;
  onOpenAuth?: () => void;
  onTrackingSynced?: (count: number) => void;
  onToast: ToastPushFn;
}

const BUCKET_FILTERS: ReadonlyArray<{ id: ChainRadarBucketFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'mature_active', label: '🔥 成熟/异动' },
  { id: 'upcoming_mainnet', label: '⏰ 预告上主网' },
  { id: 'newly_discovered', label: '🆕 新发现' },
];

function readInitialChainSlug(): string | null {
  try {
    const raw = new URLSearchParams(window.location.search).get('chain');
    const clean = String(raw || '').trim().toLowerCase();
    return clean && clean !== 'all' && clean !== 'overview' ? clean : null;
  } catch {
    return null;
  }
}

export function ChainRadarView({
  authMe,
  onFocusProject,
  onOpenChainLaunchpads,
  onOpenChainEarlyProjects,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onTrackingSynced,
  onToast,
}: ChainRadarViewProps) {
  const { lang, pick } = useI18n();
  const isPro = Boolean(authMe && authMe.plan_tier !== 'free');
  const isOwner = Boolean(
    authMe?.authenticated &&
      (authMe.plan_tier === 'owner' || authMe.user?.role === 'owner' || authMe.user?.role === 'admin'),
  );

  const [bucketFilter, setBucketFilter] = useState<ChainRadarBucketFilter>('all');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [selectedSlug, setSelectedSlug] = useState<string | null>(readInitialChainSlug);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [projectDrawerHandle, setProjectDrawerHandle] = useState<string | null>(null);
  const [trackedHandles, setTrackedHandles] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(searchInput.trim()), 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const queryParams = useMemo(() => ({ q: debouncedQuery || undefined, limit_per_col: 60 }), [debouncedQuery]);
  const [board, setBoard] = useState<ChainBoardResponse>(
    () => peekChainsBoard(queryParams) ?? emptyChainsBoardResponse(),
  );
  const [loading, setLoading] = useState<boolean>(() => !peekChainsBoard(queryParams));
  const [loadError, setLoadError] = useState<string | null>(null);
  const boardReqIdRef = useRef(0);
  const onTrackingSyncedRef = useRef(onTrackingSynced);
  onTrackingSyncedRef.current = onTrackingSynced;

  useEffect(() => {
    const reqId = ++boardReqIdRef.current;
    let cancelled = false;
    const forceRefresh = reloadNonce > 0;
    const cached = !forceRefresh ? peekChainsBoard(queryParams) : undefined;
    if (cached) {
      setBoard(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    fetchChainsBoardSafe(queryParams, { forceRefresh })
      .then((res) => {
        if (cancelled || reqId !== boardReqIdRef.current) return;
        if (!res.degraded || !cached) setBoard(res.data);
        setLoadError(res.degraded && !cached ? (res.error || 'BOARD_UNAVAILABLE') : null);
      })
      .catch((err) => {
        if (!cancelled && reqId === boardReqIdRef.current && !cached) {
          setLoadError(err instanceof Error ? err.message : 'BOARD_UNAVAILABLE');
        }
      })
      .finally(() => {
        if (!cancelled && reqId === boardReqIdRef.current) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [queryParams, reloadNonce]);

  useEffect(() => {
    if (!authMe?.authenticated && !isPro) { setTrackedHandles(new Set()); return; }
    let cancelled = false;
    fetchTrackingList(lang)
      .then((res) => {
        if (!cancelled) {
          const next = new Set(res.items.map((i) => i.handle.toLowerCase()));
          setTrackedHandles(next);
          onTrackingSyncedRef.current?.(next.size);
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [authMe?.authenticated, isPro, lang]);

  const flatChains = useMemo<ChainBoardCardItem[]>(() => {
    const rawList: ChainBoardCardItem[] =
      bucketFilter === 'all'
        ? [
            ...board.columns.mature_active,
            ...board.columns.upcoming_mainnet,
            ...board.columns.newly_discovered,
          ]
        : [...board.columns[bucketFilter]];

    const q = searchInput.trim().toLowerCase();
    const seen = new Set<string>();
    const out: ChainBoardCardItem[] = [];
    for (const item of rawList) {
      const slug = resolveChainLaunchpadSlug(item);
      if (!slug || seen.has(slug)) continue;
      if (q) {
        const hay = `${slug} ${item.display_name} ${item.display_name_zh} ${item.one_liner_zh} ${item.ignition_reason_zh}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      seen.add(slug);
      out.push(item);
    }
    return out;
  }, [board.columns, bucketFilter, searchInput]);

  useEffect(() => {
    if (flatChains.length === 0) {
      setSelectedSlug(null);
      return;
    }
    if (!selectedSlug || !flatChains.some((c) => resolveChainLaunchpadSlug(c) === selectedSlug)) {
      setSelectedSlug(resolveChainLaunchpadSlug(flatChains[0]));
    }
  }, [flatChains, selectedSlug]);

  const selectedChain = useMemo(
    () => flatChains.find((c) => resolveChainLaunchpadSlug(c) === selectedSlug) ?? null,
    [flatChains, selectedSlug],
  );

  const handleOpenChainLaunchpads = useCallback((slug: string) => {
    const clean = String(slug || '').trim().toLowerCase();
    if (onOpenChainLaunchpads) onOpenChainLaunchpads(clean);
    else window.history.pushState({}, '', `/?tab=discover&quick_view=meme_launchpad&ecosystem=${encodeURIComponent(clean)}`);
  }, [onOpenChainLaunchpads]);

  const handleOpenChainEarly = useCallback((slug: string) => {
    const clean = String(slug || '').trim().toLowerCase();
    if (onOpenChainEarlyProjects) onOpenChainEarlyProjects(clean);
    else window.history.pushState({}, '', `/?tab=discover&ecosystem=${encodeURIComponent(clean)}`);
  }, [onOpenChainEarlyProjects]);

  const handleToggleTrack = useCallback(async (rawHandle: string) => {
    const clean = rawHandle.replace(/^@+/, '').toLowerCase();
    if (!authMe?.authenticated && !isPro) { onOpenAuth?.(); return; }
    if (!isPro) { onOpenUpgrade?.(); return; }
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
  }, [authMe?.authenticated, isPro, onOpenAuth, onOpenUpgrade, onToast, onTrackingSynced, trackedHandles]);

  const handleStateUpdated = useCallback((handle: string, next: UserProjectState) => {
    const clean = handle.toLowerCase();
    setTrackedHandles((prev) => {
      const s = new Set(prev);
      if (next.is_tracked) s.add(clean);
      else s.delete(clean);
      onTrackingSynced?.(s.size);
      return s;
    });
  }, [onTrackingSynced]);

  const bucketCount = (id: ChainRadarBucketFilter): number => {
    if (id === 'all') return board.counts.total;
    return board.counts[id];
  };

  return (
    <div data-testid="warroom-view" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]">
      {/* Minimalist Single-Row Toolbar */}
      <header
        data-testid="chain-radar-toolbar"
        className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
      >
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
              <Globe size={14} strokeWidth={2.1} />
            </span>
            <h1 className="text-[15.5px] font-bold tracking-[-0.02em] text-[var(--ink)] whitespace-nowrap">
              公链雷达
            </h1>
          </div>

          <div
            role="tablist"
            aria-label="公链状态筛选"
            data-testid="chain-radar-bucket-tabs"
            className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5 max-w-full overflow-x-auto no-scrollbar"
          >
            {BUCKET_FILTERS.map((f) => {
              const active = bucketFilter === f.id;
              const cnt = bucketCount(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-testid={`chain-radar-filter-${f.id}`}
                  onClick={() => setBucketFilter(f.id)}
                  className={`h-7 px-2.5 rounded-lg text-[12px] inline-flex items-center gap-1 whitespace-nowrap ar-ease ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                  }`}
                >
                  <span>{f.label}</span>
                  {cnt > 0 && <span className="mono-num text-[10.5px] text-[var(--muted)]">{cnt}</span>}
                </button>
              );
            })}
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="relative w-[160px] sm:w-[210px]">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜索公链名称 / 叙事…"
              aria-label="搜索公链"
              data-testid="chain-radar-search"
              className="w-full h-8 pl-8 pr-6 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink)] placeholder:text-[var(--muted-2)] focus:border-[var(--brand-border)] focus:bg-[var(--surface)] outline-none ar-ease"
            />
            {searchInput && (
              <button type="button" aria-label="清空搜索" onClick={() => setSearchInput('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)] p-0.5">
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            data-testid="chain-radar-refresh"
            onClick={() => setReloadNonce((n) => n + 1)}
            disabled={loading}
            title="刷新公链雷达"
            aria-label="刷新公链雷达"
            className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center disabled:opacity-60 ar-ease shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-[var(--brand)]' : ''} />
          </button>
        </div>
      </header>

      {/* Unified Left List + Right Permanent Detail Panel */}
      <div data-testid="chain-radar-split" className="flex-1 min-h-0 flex overflow-hidden">
        <div data-testid="chain-radar-list" className="w-full lg:w-[46%] xl:w-[44%] h-full min-h-0 overflow-y-auto border-r border-[var(--border-soft)] bg-[var(--surface)]">
          {loading && flatChains.length === 0 ? (
            <div className="p-10 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
              <RefreshCw size={13} className="animate-spin" />
              <span>{pick('正在加载公链雷达…', 'Loading chain radar…')}</span>
            </div>
          ) : loadError && flatChains.length === 0 ? (
            <div data-testid="chain-radar-error" className="p-10 text-center space-y-2.5">
              <div className="text-sm font-semibold text-[var(--ink)]">{pick('公链雷达加载失败', 'Failed to load chain radar')}</div>
              <div className="text-xs text-[var(--muted)]">{pick('请检查网络连接后重试', 'Please check your network and retry')}</div>
              <button
                type="button"
                data-testid="chain-radar-retry-btn"
                onClick={() => setReloadNonce((n) => n + 1)}
                className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)]"
              >
                {pick('重新加载', 'Retry')}
              </button>
            </div>
          ) : flatChains.length === 0 ? (
            <div className="p-10 text-center space-y-2.5">
              <div className="text-sm font-semibold text-[var(--ink)]">{pick('当前筛选下暂无公链', 'No matching chains')}</div>
              <button
                type="button"
                onClick={() => { setBucketFilter('all'); setSearchInput(''); }}
                className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)]"
              >
                {pick('查看全部公链', 'View all chains')}
              </button>
            </div>
          ) : (
            flatChains.map((item) => {
              const slug = resolveChainLaunchpadSlug(item);
              return (
                <ChainRadarListRow
                  key={slug}
                  item={item}
                  slug={slug}
                  selected={slug === selectedSlug}
                  onSelect={() => {
                    setSelectedSlug(slug);
                    if (window.innerWidth < 1024) setMobileDetailOpen(true);
                  }}
                />
              );
            })
          )}
        </div>

        <aside className="hidden lg:block lg:w-[54%] xl:w-[56%] h-full min-h-0 overflow-hidden bg-[var(--surface)]">
          <ChainRadarDetailPane
            chain={selectedChain}
            onOpenChainLaunchpads={handleOpenChainLaunchpads}
            onOpenChainEarlyProjects={handleOpenChainEarly}
            onSelectProject={(h) => setProjectDrawerHandle(h)}
          />
        </aside>
      </div>

      {mobileDetailOpen && selectedChain && (
        <div
          data-testid="chain-radar-mobile-drawer"
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMobileDetailOpen(false); }}
        >
          <div className="w-full max-w-[540px] h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden">
            <ChainRadarDetailPane
              chain={selectedChain}
              isDrawer
              onCloseDrawer={() => setMobileDetailOpen(false)}
              onOpenChainLaunchpads={handleOpenChainLaunchpads}
              onOpenChainEarlyProjects={handleOpenChainEarly}
              onSelectProject={(h) => setProjectDrawerHandle(h)}
            />
          </div>
        </div>
      )}

      <ProjectInspectorDrawer
        handle={projectDrawerHandle} isPro={isPro} isOwner={isOwner}
        onClose={() => setProjectDrawerHandle(null)} onToggleTrack={(it) => void handleToggleTrack(it.handle)}
        onStateUpdated={handleStateUpdated} onFocusHandle={onFocusProject}
        onOpenSharePoster={onOpenSharePoster} onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade} onOpenAuth={onOpenAuth} onToast={onToast}
      />
    </div>
  );
}
