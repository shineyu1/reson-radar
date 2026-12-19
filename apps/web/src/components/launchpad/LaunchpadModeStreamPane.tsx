import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  fetchLaunchpadDetail,
  fetchLaunchpadEvents,
  fetchLaunchpadsList,
  peekLaunchpadDetail,
  peekLaunchpadEvents,
  peekLaunchpadsList,
} from '../../lib/launchpad-api';
import { filterLaunchpadEvents, filterLaunchpadItems } from '../../lib/launchpad-helpers';
import type {
  LaunchpadDetailResponse,
  LaunchpadEventItem,
  LaunchpadEventsDays,
  LaunchpadEventStageFilter,
  LaunchpadEventsResponse,
  LaunchpadListResponse,
  LaunchpadMainTab,
} from '../../types/launchpad';
import { LaunchpadDetailDrawer } from './LaunchpadDetailDrawer';
import { LaunchpadDirectoryGrid } from './LaunchpadDirectoryGrid';
import { LaunchpadEventInspector } from './LaunchpadEventInspector';
import { LaunchpadEventsFeed } from './LaunchpadEventsFeed';
import { LaunchpadSummaryHeader } from './LaunchpadSummaryHeader';

const EMPTY_SUMMARY = {
  total_launchpads: 0,
  head_launchpads: 0,
  emerging_launchpads_count: 0,
  events_7d_count: 0,
  live_7d_count: 0,
  teaser_7d_count: 0,
};

export interface LaunchpadModeStreamPaneProps {
  activeTab: 'events' | 'directory';
  activeChain: string;
  deepLinkId: string | null;
  onTabChange: (tab: LaunchpadMainTab) => void;
  onChainChange: (chain: string) => void;
  onToast?: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function LaunchpadModeStreamPane({
  activeTab,
  activeChain,
  deepLinkId,
  onTabChange,
  onChainChange,
  onToast,
}: LaunchpadModeStreamPaneProps) {
  const deepLinkResolvedRef = useRef<boolean>(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [eventStage, setEventStage] = useState<LaunchpadEventStageFilter>('all');
  const [eventDays, setEventDays] = useState<LaunchpadEventsDays>(7);
  const [eventHeadOnly, setEventHeadOnly] = useState(false);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);

  const [headOnly, setHeadOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDirectoryId, setSelectedDirectoryId] = useState<string | null>(null);

  const [listData, setListData] = useState<LaunchpadListResponse | null>(() => peekLaunchpadsList({}) ?? null);
  const [listLoading, setListLoading] = useState<boolean>(() => !peekLaunchpadsList({}));
  const [listError, setListError] = useState<string | null>(null);

  const [eventsData, setEventsData] = useState<LaunchpadEventsResponse | null>(
    () => peekLaunchpadEvents({ days: 7, limit: 80 }) ?? null,
  );
  const [eventsLoading, setEventsLoading] = useState<boolean>(() => !peekLaunchpadEvents({ days: 7, limit: 80 }));

  const [detailData, setDetailData] = useState<LaunchpadDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetryNonce, setDetailRetryNonce] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = reloadNonce > 0;
    const listQuery = headOnly ? { tier: 'head' as const } : {};
    const cached = peekLaunchpadsList(listQuery);
    if (cached && !forceRefresh) setListData(cached);
    setListLoading(!cached || forceRefresh);
    setListError(null);

    fetchLaunchpadsList(listQuery, { forceRefresh })
      .then((res) => {
        if (!cancelled) {
          setListData(res);
          setListLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setListLoading(false);
          setListError(err instanceof Error ? err.message : '加载发射台目录失败');
          onToast?.('发射台数据加载失败，请稍后重试', 'error');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [headOnly, reloadNonce, onToast]);

  useEffect(() => {
    let cancelled = false;
    const forceRefresh = reloadNonce > 0;
    const query = {
      chain: activeChain,
      ...(eventHeadOnly ? { tier: 'head' as const } : {}),
      stage: eventStage === 'migration' ? ('all' as const) : eventStage,
      days: eventDays,
      limit: 80,
    };
    const cached = peekLaunchpadEvents(query);
    if (cached && !forceRefresh) setEventsData(cached);
    setEventsLoading(!cached || forceRefresh);

    fetchLaunchpadEvents(query, { forceRefresh })
      .then((res) => {
        if (!cancelled) {
          setEventsData(res);
          setEventsLoading(false);
        }
      })
      .catch(() => {
        if (!cancelled) setEventsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeChain, eventHeadOnly, eventStage, eventDays, reloadNonce]);

  const summary = listData?.summary ?? EMPTY_SUMMARY;
  const chainFacets = listData?.chain_facets ?? [];
  const allItems = useMemo(() => {
    const base = listData?.items ?? [];
    const emerging = listData?.emerging_launchpads ?? [];
    if (emerging.length === 0) return base;
    const seen = new Set(base.map((it) => it.id));
    const extras = emerging.filter((it) => it.id && !seen.has(it.id));
    return extras.length > 0 ? [...base, ...extras] : base;
  }, [listData]);

  const visibleEvents = useMemo(
    () =>
      filterLaunchpadEvents(eventsData?.items ?? [], {
        chain: activeChain,
        stage: eventStage,
        tier: eventHeadOnly ? 'head' : 'all',
      }),
    [eventsData, activeChain, eventStage, eventHeadOnly],
  );

  const filteredDirectoryItems = useMemo(
    () =>
      filterLaunchpadItems(allItems, {
        chain: activeChain,
        tier: headOnly ? 'head' : 'all',
        q: searchQuery,
      }),
    [allItems, activeChain, headOnly, searchQuery],
  );

  useEffect(() => {
    if (!deepLinkId || deepLinkResolvedRef.current || eventsLoading) return;
    deepLinkResolvedRef.current = true;
    const matchedEvent = visibleEvents.find((ev) => ev.launchpad_id === deepLinkId);
    if (matchedEvent) {
      onTabChange('events');
      setSelectedEventId(matchedEvent.id);
      setMobileInspectorOpen(true);
    } else {
      onTabChange('directory');
      setSelectedDirectoryId(deepLinkId);
    }
  }, [deepLinkId, eventsLoading, visibleEvents, onTabChange]);

  useEffect(() => {
    if (visibleEvents.length === 0) {
      setSelectedEventId(null);
      return;
    }
    if (!selectedEventId || !visibleEvents.some((ev) => ev.id === selectedEventId)) {
      setSelectedEventId(visibleEvents[0].id);
    }
  }, [visibleEvents, selectedEventId]);

  useEffect(() => {
    if (activeTab !== 'directory' || filteredDirectoryItems.length === 0) return;
    if (!selectedDirectoryId || !filteredDirectoryItems.some((it) => it.id === selectedDirectoryId)) {
      if (typeof window === 'undefined' || window.innerWidth >= 1024) {
        setSelectedDirectoryId(filteredDirectoryItems[0].id);
      }
    }
  }, [activeTab, filteredDirectoryItems, selectedDirectoryId]);

  const selectedEvent = useMemo<LaunchpadEventItem | null>(
    () => (selectedEventId ? visibleEvents.find((ev) => ev.id === selectedEventId) ?? null : null),
    [visibleEvents, selectedEventId],
  );

  const activeDetailId =
    activeTab === 'events' ? selectedEvent?.launchpad_id ?? null : selectedDirectoryId;

  useEffect(() => {
    if (!activeDetailId || activeDetailId.startsWith('emerging_')) {
      setDetailData(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    let cancelled = false;
    const forceRefresh = detailRetryNonce > 0 || reloadNonce > 0;
    const cached = peekLaunchpadDetail(activeDetailId);
    if (cached && !forceRefresh) setDetailData(cached);
    else setDetailData(null);
    setDetailLoading(!cached || forceRefresh);
    setDetailError(null);

    fetchLaunchpadDetail(activeDetailId, { forceRefresh })
      .then((res) => {
        if (!cancelled) {
          setDetailData(res);
          setDetailLoading(false);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setDetailLoading(false);
          setDetailError(err instanceof Error ? err.message : '加载发射台详情失败，请稍后重试');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeDetailId, detailRetryNonce, reloadNonce]);

  const handleCloseDirectoryDrawer = useCallback(() => {
    setSelectedDirectoryId(null);
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.has('launchpad')) {
        params.delete('launchpad');
        window.history.replaceState(null, '', `/?${params.toString()}`);
      }
    } catch {
      /* ignore */
    }
  }, []);

  const previewItem = useMemo(
    () => (selectedDirectoryId ? allItems.find((it) => it.id === selectedDirectoryId) ?? null : null),
    [allItems, selectedDirectoryId],
  );

  const hasDirectoryFilter = activeChain !== 'all' || headOnly || searchQuery.trim().length > 0;

  return (
    <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
      <LaunchpadSummaryHeader
        activeTab={activeTab}
        summary={summary}
        loading={listLoading || eventsLoading}
        onTabChange={onTabChange}
        onRefresh={() => setReloadNonce((n) => n + 1)}
      />

      {listError && allItems.length === 0 && (
        <div className="mx-3.5 sm:mx-5 mt-3 rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] px-4 py-2.5 flex items-center justify-between gap-3 text-[12.5px] text-[var(--rose)] shrink-0">
          <span>{listError}</span>
          <button
            type="button"
            onClick={() => setReloadNonce((n) => n + 1)}
            className="h-7 px-2.5 rounded-lg border border-[var(--rose-border)] bg-[var(--surface)] text-[12px] font-medium text-[var(--ink)] shrink-0"
          >
            重试
          </button>
        </div>
      )}

      {activeTab === 'events' ? (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden">
            <LaunchpadEventsFeed
              events={visibleEvents}
              selectedEventId={selectedEventId}
              stage={eventStage}
              days={eventDays}
              chain={activeChain}
              headOnly={eventHeadOnly}
              chainFacets={chainFacets}
              loading={eventsLoading}
              onStageChange={setEventStage}
              onDaysChange={setEventDays}
              onChainChange={onChainChange}
              onToggleHeadOnly={() => setEventHeadOnly((v) => !v)}
              onSelectEvent={(ev) => {
                setSelectedEventId(ev.id);
                setMobileInspectorOpen(true);
              }}
            />
          </div>

          <LaunchpadEventInspector
            event={selectedEvent}
            detail={detailData}
            detailLoading={detailLoading}
            detailError={detailError}
            chainFacets={chainFacets}
            mobileOpen={mobileInspectorOpen}
            onCloseMobile={() => setMobileInspectorOpen(false)}
            onRetryDetail={() => setDetailRetryNonce((n) => n + 1)}
          />
        </div>
      ) : (
        <div className="flex-1 min-h-0 flex overflow-hidden">
          <div className="flex-1 min-w-0 min-h-0 overflow-y-auto overflow-x-hidden">
            <LaunchpadDirectoryGrid
              items={filteredDirectoryItems}
              totalCount={summary.total_launchpads || allItems.length}
              headCount={summary.head_launchpads}
              emergingCount={summary.emerging_launchpads_count}
              chainFacets={chainFacets}
              selectedChain={activeChain}
              selectedId={selectedDirectoryId}
              searchQuery={searchQuery}
              headOnly={headOnly}
              loading={listLoading}
              hasActiveFilter={hasDirectoryFilter}
              onSelectChain={onChainChange}
              onSearchChange={setSearchQuery}
              onToggleHeadOnly={() => setHeadOnly((v) => !v)}
              onSelectLaunchpad={setSelectedDirectoryId}
              onResetFilters={() => {
                onChainChange('all');
                setHeadOnly(false);
                setSearchQuery('');
              }}
            />
          </div>

          <LaunchpadDetailDrawer
            selectedId={selectedDirectoryId}
            previewItem={previewItem}
            detail={detailData}
            loading={detailLoading}
            error={detailError}
            chainFacets={chainFacets}
            onClose={handleCloseDirectoryDrawer}
            onRetry={() => setDetailRetryNonce((n) => n + 1)}
          />
        </div>
      )}
    </div>
  );
}
