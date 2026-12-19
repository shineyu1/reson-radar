import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LaunchpadModeStreamPane } from '../components/launchpad/LaunchpadModeStreamPane';
import { LaunchpadWorkbenchFilterBar } from '../components/launchpad/LaunchpadWorkbenchFilterBar';
import { LaunchpadWorkbenchHeader } from '../components/launchpad/LaunchpadWorkbenchHeader';
import { LaunchpadWorkbenchInspector } from '../components/launchpad/LaunchpadWorkbenchInspector';
import { LaunchpadWorkbenchList } from '../components/launchpad/LaunchpadWorkbenchList';
import type { ToastPushFn } from '../components/Toast';
import {
  fetchLaunchpadUnifiedDetail,
  fetchLaunchpadWorkbench,
  peekLaunchpadWorkbench,
  setLaunchpadReadState,
  toggleLaunchpadSpecialTrack,
} from '../lib/launchpad-workbench-api';
import type { AuthMeResponse, ProjectDetail, ProjectSummary } from '../types/api';
import type {
  LaunchpadDaysFilter,
  LaunchpadReadFilter,
  LaunchpadUnifiedDetailResponse,
  LaunchpadWorkbenchItemDto,
  LaunchpadWorkbenchResponse,
  LaunchpadWorkbenchTab,
} from '../types/launchpad-workbench';

export interface LaunchpadsViewProps {
  authMe?: AuthMeResponse;
  initialLaunchpadId?: string | null;
  onFocusProject?: (handle: string) => void;
  onTrackingDelta?: (delta: number) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade?: () => void;
  onOpenAuth?: () => void;
  onToast?: ToastPushFn;
}

const EMPTY_WORKBENCH: LaunchpadWorkbenchResponse = {
  summary: {
    total_unified: 0,
    new_24h_count: 0,
    upcoming_confirmed_count: 0,
    mature_events_7d_count: 0,
    tracked_changes_count: 0,
    patrol_health: {
      status: 'stale',
      last_success_at: '',
      rate_limited_count: 0,
      degraded_count: 0,
      stale_count: 0,
      is_realtime: false,
    },
  },
  recommended: [],
  overview_sections: { upcoming_preview: [], new_preview: [], mature_changes_preview: [] },
  tab_counts: { overview: 0, upcoming: 0, new: 0, open: 0, mature: 0, tracked: 0 },
  chain_facets: [],
  upcoming_groups: { exact_time_count: 0, window_clue_count: 0, overdue_pending_count: 0, unknown_count: 0 },
  pagination: { page: 1, page_size: 24, total: 0, total_pages: 1 },
  items: [],
  updated_at: '',
};

function readInitialParam(key: string, fallback: string): string {
  try {
    return String(new URLSearchParams(window.location.search).get(key) || '').trim().toLowerCase() || fallback;
  } catch {
    return fallback;
  }
}

export default function LaunchpadsView({
  initialLaunchpadId,
  onTrackingDelta,
  onToast,
}: LaunchpadsViewProps) {
  const [activeTab, setActiveTab] = useState<LaunchpadWorkbenchTab>(() => {
    const raw = readInitialParam('lp_tab', 'overview');
    return raw === 'upcoming' || raw === 'new' || raw === 'open' || raw === 'mature' || raw === 'tracked'
      ? raw
      : 'overview';
  });
  const [chain, setChain] = useState<string>(() => readInitialParam('chain', 'all'));
  const [days, setDays] = useState<LaunchpadDaysFilter>('all');
  const [readState, setReadState] = useState<LaunchpadReadFilter>('all');
  const [q, setQ] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const [reloadNonce, setReloadNonce] = useState<number>(0);
  const [showMatureEvents, setShowMatureEvents] = useState<boolean>(false);

  const [selectedId, setSelectedId] = useState<string | null>(() => {
    const direct = String(initialLaunchpadId || '').trim();
    if (direct) return direct;
    try {
      return String(new URLSearchParams(window.location.search).get('launchpad') || '').trim() || null;
    } catch {
      return null;
    }
  });
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const queryParams = useMemo(
    () => ({ tab: activeTab, chain, days, read_state: readState, q, page, page_size: 24 }),
    [activeTab, chain, days, readState, q, page],
  );

  const [wbData, setWbData] = useState<LaunchpadWorkbenchResponse>(
    () => peekLaunchpadWorkbench(queryParams) ?? EMPTY_WORKBENCH,
  );
  const [wbLoading, setWbLoading] = useState<boolean>(() => !peekLaunchpadWorkbench(queryParams));
  const [wbError, setWbError] = useState<string | null>(null);

  const [detailData, setDetailData] = useState<LaunchpadUnifiedDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetryNonce, setDetailRetryNonce] = useState<number>(0);

  const wbReqSeqRef = useRef<number>(0);
  const detailReqSeqRef = useRef<number>(0);

  useEffect(() => {
    const seq = ++wbReqSeqRef.current;
    const forceRefresh = reloadNonce > 0;
    const cached = peekLaunchpadWorkbench(queryParams);
    if (cached && !forceRefresh) setWbData(cached);
    setWbLoading(!cached || forceRefresh);
    setWbError(null);

    fetchLaunchpadWorkbench(queryParams, { forceRefresh })
      .then((res) => {
        if (seq === wbReqSeqRef.current) {
          setWbData(res);
          setWbLoading(false);
        }
      })
      .catch((err) => {
        if (seq === wbReqSeqRef.current) {
          setWbLoading(false);
          setWbError(err instanceof Error ? err.message : '加载发射台总览失败');
          onToast?.('发射台数据加载失败，请稍后重试', 'error');
        }
      });
  }, [queryParams, reloadNonce, onToast]);

  useEffect(() => {
    if (wbData.items.length === 0) {
      // Clear stale inspector selection immediately when current tab/filter has 0 results
      setSelectedId(null);
      setDetailData(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    if (!selectedId || !wbData.items.some((it) => it.id === selectedId)) {
      if (typeof window === 'undefined' || window.innerWidth >= 1024) {
        setSelectedId(wbData.items[0].id);
      } else {
        setSelectedId(null);
      }
    }
  }, [wbData.items, selectedId]);

  useEffect(() => {
    const seq = ++detailReqSeqRef.current;
    if (!selectedId) {
      setDetailData(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    setDetailLoading(true);
    setDetailError(null);
    fetchLaunchpadUnifiedDetail(selectedId, { forceRefresh: detailRetryNonce > 0 || reloadNonce > 0 })
      .then((res) => {
        if (seq === detailReqSeqRef.current) {
          setDetailData(res);
          setDetailLoading(false);
        }
      })
      .catch((err) => {
        if (seq === detailReqSeqRef.current) {
          setDetailLoading(false);
          setDetailError(err instanceof Error ? err.message : '加载详情失败');
        }
      });
  }, [selectedId, detailRetryNonce, reloadNonce]);

  const selectedItem = useMemo(
    () =>
      wbData.items.length === 0
        ? null
        : wbData.items.find((it) => it.id === selectedId) ?? wbData.recommended.find((it) => it.id === selectedId) ?? null,
    [wbData.items, wbData.recommended, selectedId],
  );

  const handleTabChange = useCallback((next: LaunchpadWorkbenchTab) => {
    setActiveTab(next);
    setPage(1);
    if (next !== 'mature') setShowMatureEvents(false);
  }, []);

  const handleResetFilters = useCallback(() => {
    setChain('all');
    setDays('all');
    setReadState('all');
    setQ('');
    setPage(1);
  }, []);

  const handleToggleTrack = useCallback(
    async (item: LaunchpadWorkbenchItemDto) => {
      const nextTracked = !item.is_tracked;
      const target = item.x_handle || item.id;
      try {
        await toggleLaunchpadSpecialTrack(target, nextTracked);
        onTrackingDelta?.(nextTracked ? 1 : -1);
        onToast?.(nextTracked ? `已特别追踪 ${item.name}` : `已取消追踪 ${item.name}`, 'success');
        setReloadNonce((n) => n + 1);
        setDetailRetryNonce((n) => n + 1);
      } catch (err) {
        onToast?.(err instanceof Error ? err.message : '更新追踪状态失败', 'error');
      }
    },
    [onToast, onTrackingDelta],
  );

  const handleToggleRead = useCallback(
    async (item: LaunchpadWorkbenchItemDto) => {
      const action = item.is_unread ? 'seen' : 'unread';
      const target = item.x_handle || item.id;
      try {
        await setLaunchpadReadState(target, action);
        setReloadNonce((n) => n + 1);
        setDetailRetryNonce((n) => n + 1);
      } catch (err) {
        onToast?.(err instanceof Error ? err.message : '更新已阅状态失败', 'error');
      }
    },
    [onToast],
  );

  const hasActiveFilters = chain !== 'all' || days !== 'all' || readState !== 'all' || q.trim().length > 0;

  return (
    <div data-testid="launchpads-view" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]">
      <LaunchpadWorkbenchHeader
        activeTab={activeTab}
        summary={wbData.summary}
        tabCounts={wbData.tab_counts}
        loading={wbLoading}
        showMatureEvents={showMatureEvents}
        onTabChange={handleTabChange}
        onToggleMatureEvents={() => setShowMatureEvents((v) => !v)}
        onRefresh={() => setReloadNonce((n) => n + 1)}
      />

      {wbError && wbData.items.length === 0 && (
        <div className="mx-3.5 sm:mx-5 mt-2.5 rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-2 flex items-center justify-between gap-2 text-[12px] text-[var(--rose)]">
          <span>{wbError}</span>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="h-7 px-2.5 rounded-lg border border-[var(--rose-border)] bg-[var(--surface)] text-[var(--ink)] font-medium"
          >
            重试
          </button>
        </div>
      )}

      {activeTab === 'mature' && showMatureEvents ? (
        <LaunchpadModeStreamPane
          activeTab="events"
          activeChain={chain}
          deepLinkId={null}
          onTabChange={() => setShowMatureEvents(false)}
          onChainChange={(nextChain) => {
            setChain(nextChain);
            setPage(1);
          }}
          onToast={onToast}
        />
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden flex flex-col">
            <LaunchpadWorkbenchFilterBar
              chain={chain}
              days={days}
              readState={readState}
              q={q}
              total={wbData.pagination.total}
              chainFacets={wbData.chain_facets}
              onChainChange={(v) => { setChain(v); setPage(1); }}
              onDaysChange={(v) => { setDays(v); setPage(1); }}
              onReadStateChange={(v) => { setReadState(v); setPage(1); }}
              onQueryChange={(v) => { setQ(v); setPage(1); }}
              onReset={handleResetFilters}
            />

            <LaunchpadWorkbenchList
              activeTab={activeTab}
              items={wbData.items}
              recommended={wbData.recommended}
              overviewSections={wbData.overview_sections}
              newGroups={wbData.new_groups}
              selectedId={selectedId}
              pagination={wbData.pagination}
              loading={wbLoading}
              hasActiveFilters={hasActiveFilters}
              onSelect={(it) => {
                setSelectedId(it.id);
                setMobileInspectorOpen(true);
              }}
              onJumpTab={handleTabChange}
              onToggleTrack={handleToggleTrack}
              onPageChange={setPage}
              onResetFilters={handleResetFilters}
            />
          </div>

          <LaunchpadWorkbenchInspector
            selectedItem={selectedItem}
            detail={detailData}
            loading={detailLoading}
            error={detailError}
            mobileOpen={mobileInspectorOpen}
            onCloseMobile={() => setMobileInspectorOpen(false)}
            onRetry={() => setDetailRetryNonce((n) => n + 1)}
            onToggleTrack={handleToggleTrack}
            onToggleRead={handleToggleRead}
          />
        </div>
      )}
    </div>
  );
}
