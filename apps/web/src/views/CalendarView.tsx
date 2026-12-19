import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { CalendarBucketsPanel } from '../components/calendar/CalendarBucketsPanel';
import { CalendarCampaignsSection } from '../components/calendar/CalendarCampaignsSection';
import { CalendarInspectorPane } from '../components/calendar/CalendarInspectorPane';
import { CalendarMiniRail } from '../components/calendar/CalendarMiniRail';
import { CalendarToolbar } from '../components/calendar/CalendarToolbar';
import { FreePlanGate } from '../components/FreePlanGate';
import {
  fetchCalendar, fetchProjectDetail, fetchTrackingList,
  patchUserProjectState, peekProjectDetailCache, setProjectDetailCache,
} from '../lib/api';
import { peekSwrCache } from '../lib/api-swr-cache';
import { exportMilestonesToIcs } from '../lib/calendar-ics';
import {
  applyCalendarRowSelection,
  CALENDAR_DESKTOP_3COL_MIN_WIDTH,
  filterCalendarBucketsBySearch,
  filterCalendarBucketsByStatus,
  reconcileCalendarSelection,
  resolveCalendarLayoutMode,
  type CalendarLayoutMode,
  type CalendarSelection,
  type CalendarStatusFilter,
} from '../lib/calendar-layout-helpers';
import { getLocalTimezoneLabel } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { matchCalendarItemOnDay } from '../lib/reson-v21-helpers';
import type {
  AuthMeResponse, CalendarActionCategory, CalendarResponse, MilestoneItem,
  ProjectDetail, ProjectSummary, UserProjectState,
} from '../types/api';

interface CalendarViewProps {
  authMe: AuthMeResponse;
  onFocusProject: (handle: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onTrackingSynced?: (count: number) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export default function CalendarView({
  authMe, onFocusProject, onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth, onTrackingSynced, onToast,
}: CalendarViewProps) {
  const { lang, pick } = useI18n();
  const initCal = peekSwrCache<CalendarResponse>(`calendar:scope=all&lang=${lang}`);
  const [scope, setScope] = useState<'all' | 'mine'>('all');
  const [chain, setChain] = useState<string>('all');
  const [onlySA, setOnlySA] = useState(false);
  const [actionFilter, setActionFilter] = useState<'all' | CalendarActionCategory>('all');
  const [statusFilter, setStatusFilter] = useState<CalendarStatusFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [data, setData] = useState<CalendarResponse | null>(() => initCal ?? null);
  const [loading, setLoading] = useState<boolean>(() => !initCal);

  const [layoutMode, setLayoutMode] = useState<CalendarLayoutMode>(() =>
    resolveCalendarLayoutMode(typeof window !== 'undefined' ? window.innerWidth : CALENDAR_DESKTOP_3COL_MIN_WIDTH),
  );
  const [trackedHandles, setTrackedHandles] = useState<Set<string>>(() => new Set());
  const [selectedEvent, setSelectedEvent] = useState<CalendarSelection | null>(null);
  const [selectedDetail, setSelectedDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const tzLabel = getLocalTimezoneLabel();
  const isPro = authMe.plan_tier !== 'free';
  const isOwner = Boolean(
    authMe.authenticated && (authMe.plan_tier === 'owner' || authMe.user?.role === 'owner' || authMe.user?.role === 'admin'),
  );
  const selectedHandle = selectedEvent?.handle ?? null;

  useEffect(() => {
    const onResize = () => {
      const next = resolveCalendarLayoutMode(window.innerWidth);
      setLayoutMode(next);
      if (next === 'desktop_3col') setMobileDrawerOpen(false);
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const load = useCallback(async () => {
    if (scope === 'mine' && !isPro) { setLoading(false); return; }
    const qs = new URLSearchParams({ scope, lang, ...(chain !== 'all' ? { chain } : {}) }).toString();
    const cached = peekSwrCache<CalendarResponse>(`calendar:${qs}`);
    if (cached) { setData(cached); setLoading(false); } else if (!data) { setLoading(true); }
    try {
      const res = await fetchCalendar({ chain, trackedOnly: scope === 'mine' }, lang);
      setData(res);
      setTrackedHandles((prev) => {
        const next = new Set(prev);
        for (const m of [...res.buckets.urgent_48h, ...res.buckets.this_week, ...res.buckets.later, ...res.buckets.ongoing, ...res.buckets.tba]) {
          if (m.handle && m.is_tracked) next.add(m.handle.toLowerCase());
        }
        return next;
      });
    } catch (err) {
      if (!cached) onToast(err instanceof Error ? err.message : pick('加载项目日程失败', 'Failed to load calendar'), 'error');
    } finally {
      setLoading(false);
    }
  }, [scope, chain, isPro, lang, onToast, pick]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!authMe.authenticated && !isPro) { setTrackedHandles(new Set()); return; }
    let cancelled = false;
    fetchTrackingList(lang).then((res) => {
      if (!cancelled) {
        const next = new Set(res.items.map((i) => i.handle.toLowerCase()));
        setTrackedHandles(next);
        onTrackingSynced?.(next.size);
      }
    }).catch(() => {});
    return () => { cancelled = true; };
  }, [authMe.authenticated, isPro, lang, onTrackingSynced]);

  const applyBaseFilter = useCallback((list: MilestoneItem[]) =>
    list.filter((m) => {
      if (onlySA && !['S', 'A'].includes((m.grade || '').toUpperCase())) return false;
      if (actionFilter !== 'all' && m.action_category !== actionFilter) return false;
      return true;
    }), [actionFilter, onlySA]);

  const baseFiltered = useMemo(() => {
    if (!data) return null;
    const raw = {
      urgent_48h: applyBaseFilter(data.buckets.urgent_48h),
      this_week: applyBaseFilter(data.buckets.this_week),
      later: applyBaseFilter(data.buckets.later || []),
      ongoing: applyBaseFilter(data.buckets.ongoing),
      tba: applyBaseFilter(data.buckets.tba),
      recently_ended: applyBaseFilter(data.buckets.recently_ended || []),
    };
    return filterCalendarBucketsBySearch(raw, searchQuery);
  }, [applyBaseFilter, data, searchQuery]);

  const dayFiltered = useMemo(() => {
    if (!baseFiltered) return null;
    if (!selectedDayKey) return baseFiltered;
    const matchDay = (list: MilestoneItem[]) => list.filter((m) => matchCalendarItemOnDay(m, selectedDayKey));
    return {
      urgent_48h: matchDay(baseFiltered.urgent_48h),
      this_week: matchDay(baseFiltered.this_week),
      later: matchDay(baseFiltered.later),
      ongoing: matchDay(baseFiltered.ongoing),
      tba: [],
      recently_ended: [],
    };
  }, [baseFiltered, selectedDayKey]);

  const displayedBuckets = useMemo(
    () => (dayFiltered ? filterCalendarBucketsByStatus(dayFiltered, statusFilter) : null),
    [dayFiltered, statusFilter],
  );

  const isLockedMineGate = scope === 'mine' && !isPro;

  useEffect(() => {
    if (isLockedMineGate) { setSelectedEvent(null); setMobileDrawerOpen(false); return; }
    setSelectedEvent((prev) => {
      const next = reconcileCalendarSelection(prev, displayedBuckets, layoutMode);
      if (prev?.handle === next?.handle && String(prev?.eventId ?? '') === String(next?.eventId ?? '')) return prev;
      return next;
    });
  }, [displayedBuckets, isLockedMineGate, layoutMode]);

  useEffect(() => {
    if (!selectedHandle) { setSelectedDetail(null); setDetailLoading(false); return; }
    let cancelled = false;
    const cached = peekProjectDetailCache(selectedHandle, lang);
    if (cached) { setSelectedDetail(cached); setDetailLoading(false); } else { setSelectedDetail(null); setDetailLoading(true); }
    fetchProjectDetail(selectedHandle, lang)
      .then((d) => { if (!cancelled) setSelectedDetail(d); })
      .catch((err) => {
        if (!cancelled && !cached) {
          onToast(err instanceof Error ? err.message : pick('加载项目详情失败', 'Failed to load project details'), 'error');
        }
      })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedHandle, lang, onToast, pick]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen]);

  const handleSelectEvent = useCallback((item: MilestoneItem) => {
    const width = typeof window !== 'undefined' ? window.innerWidth : CALENDAR_DESKTOP_3COL_MIN_WIDTH;
    const outcome = applyCalendarRowSelection(item, width);
    if (outcome.requiresUpgrade) { onOpenUpgrade(); return; }
    if (outcome.selection) {
      setSelectedEvent(outcome.selection);
      if (outcome.openDrawer) setMobileDrawerOpen(true);
    }
  }, [onOpenUpgrade]);

  const handleToggleTrack = useCallback(async (rawHandle: string) => {
    const clean = rawHandle.replace(/^@+/, '').toLowerCase();
    if (!isPro) { if (!authMe.authenticated) onOpenAuth(); else onOpenUpgrade(); return; }
    const nextTracked = !trackedHandles.has(clean);
    try {
      await patchUserProjectState(clean, { is_tracked: nextTracked });
      setTrackedHandles((prev) => {
        const next = new Set(prev);
        if (nextTracked) next.add(clean); else next.delete(clean);
        onTrackingSynced?.(next.size);
        return next;
      });
      setSelectedDetail((prev) =>
        prev && prev.handle.toLowerCase() === clean
          ? { ...prev, user_state: { ...(prev.user_state || { is_skipped: false, action_status: 'watching', user_note: '' }), is_tracked: nextTracked } }
          : prev,
      );
      onToast(nextTracked ? pick('已加入我的追踪', 'Added to Tracking') : pick('已取消追踪', 'Removed from Tracking'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('更新追踪状态失败', 'Failed to update tracking'), 'error');
    }
  }, [authMe.authenticated, isPro, onOpenAuth, onOpenUpgrade, onToast, onTrackingSynced, pick, trackedHandles]);

  const handleStateUpdated = useCallback((handle: string, next: UserProjectState) => {
    const clean = handle.toLowerCase();
    setTrackedHandles((prev) => {
      const s = new Set(prev);
      if (next.is_tracked) s.add(clean); else s.delete(clean);
      onTrackingSynced?.(s.size);
      return s;
    });
    setSelectedDetail((prev) => (prev && prev.handle.toLowerCase() === clean ? { ...prev, user_state: next } : prev));
  }, [onTrackingSynced]);

  const handleDetailRefreshed = useCallback((nextDetail: ProjectDetail) => {
    setProjectDetailCache(nextDetail, lang);
    setSelectedDetail(nextDetail);
  }, [lang]);

  const totalCount = displayedBuckets
    ? displayedBuckets.urgent_48h.length + displayedBuckets.this_week.length + displayedBuckets.later.length +
      displayedBuckets.ongoing.length + displayedBuckets.tba.length + displayedBuckets.recently_ended.length
    : 0;

  const handleExportIcs = () => {
    if (!baseFiltered) return;
    const count = exportMilestonesToIcs([...baseFiltered.urgent_48h, ...baseFiltered.this_week, ...baseFiltered.later, ...baseFiltered.ongoing]);
    onToast(count > 0 ? pick(`已导出 ${count} 条日程至 .ics 日历文件`, `Exported ${count} events to .ics`) : pick('当前筛选下没有可导出的具体日期日程。', 'No dated events to export.'), count > 0 ? 'success' : 'info');
  };

  return (
    <div data-testid="calendar-view" className="flex-1 h-full min-h-0 flex overflow-hidden bg-[var(--surface)]">
      <CalendarMiniRail
        filtered={baseFiltered} displayed={dayFiltered} selectedDayKey={selectedDayKey} onSelectDayKey={setSelectedDayKey}
        statusFilter={statusFilter} onChangeStatusFilter={setStatusFilter} scope={scope} onChangeScope={setScope}
        isPro={isPro} onExportIcs={handleExportIcs} tzLabel={tzLabel}
      />

      <div className="flex-1 min-w-0 h-full min-h-0 flex flex-col overflow-hidden bg-[var(--surface)] xl:border-r xl:border-[var(--border-soft)]">
        <CalendarToolbar
          scope={scope} onChangeScope={setScope} isPro={isPro} onlySA={onlySA} onChangeOnlySA={setOnlySA}
          actionFilter={actionFilter} onChangeActionFilter={setActionFilter} chain={chain} chains={data?.chains || []}
          onChangeChain={setChain} searchQuery={searchQuery} onChangeSearchQuery={setSearchQuery}
          totalCount={totalCount} urgentCount={displayedBuckets?.urgent_48h.length || 0}
        />

        <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-4 py-3 sm:py-3.5 bg-[var(--bg)]/40">
          <div className="max-w-4xl mx-auto space-y-3.5">
            {displayedBuckets && !isLockedMineGate && (
              <div data-testid="calendar-top-summary" className="grid grid-cols-3 gap-2">
                {[
                  { id: 'cal-section-urgent_48h', key: 'urgent_48h' as const, label: pick('48h 急件', 'Within 48h'), count: (dayFiltered || displayedBuckets).urgent_48h.length, dot: 'bg-[var(--rose)]', valCls: (dayFiltered || displayedBuckets).urgent_48h.length > 0 ? 'text-[var(--rose)]' : 'text-[var(--muted)]' },
                  { id: 'cal-section-ongoing', key: 'ongoing' as const, label: pick('进行中', 'Ongoing'), count: (dayFiltered || displayedBuckets).ongoing.length, dot: 'bg-[var(--green)]', valCls: (dayFiltered || displayedBuckets).ongoing.length > 0 ? 'text-[var(--green)]' : 'text-[var(--muted)]' },
                  { id: 'cal-section-this_week', key: 'upcoming' as const, label: pick('即将开放', 'Upcoming'), count: (dayFiltered || displayedBuckets).this_week.length + (dayFiltered || displayedBuckets).later.length + (dayFiltered || displayedBuckets).tba.length, dot: 'bg-[var(--amber)]', valCls: 'text-[var(--ink)]' },
                ].map((stat) => {
                  const active = statusFilter === stat.key;
                  return (
                    <button
                      key={stat.id} type="button" onClick={() => setStatusFilter(active ? 'all' : stat.key)}
                      className={`rounded-xl border px-3 py-2 text-left transition-colors ${active ? 'border-[var(--selected-border)] bg-[var(--selected)]' : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)]'}`}
                    >
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--muted)]">
                        <span className={`ar-dot ${stat.dot}`} />
                        <span className="truncate">{stat.label}</span>
                      </div>
                      <div className={`mt-1 text-base sm:text-lg font-bold mono-num leading-none ${stat.valCls}`}>{stat.count}</div>
                    </button>
                  );
                })}
              </div>
            )}

            {isLockedMineGate ? (
              <FreePlanGate scene="calendar" onUpgradeToPro={onOpenUpgrade} onSignIn={onOpenAuth} />
            ) : loading && !displayedBuckets ? (
              <div className="py-16 text-center text-sm text-[var(--muted)] flex items-center justify-center gap-2">
                <RefreshCw size={14} className="animate-spin" />
                <span>{pick('正在加载项目日程…', 'Loading project calendar…')}</span>
              </div>
            ) : displayedBuckets ? (
              totalCount === 0 && (data?.calendar_campaigns?.length ?? 0) === 0 ? (
                <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] py-14 px-6 text-center space-y-2">
                  <div className="ar-heading text-sm font-semibold text-[var(--ink)]">
                    {selectedDayKey ? pick(`${selectedDayKey} 暂无排期活动`, `No scheduled events on ${selectedDayKey}`) : pick('当前筛选条件下暂无相关日程', 'No scheduled events match this filter')}
                  </div>
                  <div className="text-xs text-[var(--muted)]">
                    {selectedDayKey ? pick('点击左侧「全部」或选择带圆点的日期查看活动。', 'Click Reset or choose another dotted date.') : pick('可尝试清除搜索词、切换状态或公链筛选。', 'Try clearing search or switching status/chain filters.')}
                  </div>
                </div>
              ) : (
                <CalendarBucketsPanel
                  filtered={displayedBuckets} isPro={isPro} trackedHandles={trackedHandles} selectedEvent={selectedEvent}
                  forceExpandEnded={statusFilter === 'ended'}
                  forceExpandTba={statusFilter === 'upcoming' && displayedBuckets.this_week.length === 0 && displayedBuckets.later.length === 0}
                  onSelectEvent={handleSelectEvent} onToggleTrack={(h) => void handleToggleTrack(h)} onOpenUpgrade={onOpenUpgrade}
                />
              )
            ) : null}

            {!isLockedMineGate && (data?.calendar_campaigns?.length ?? 0) > 0 && (
              <CalendarCampaignsSection
                campaigns={data?.calendar_campaigns || []}
                trackedHandles={trackedHandles}
                isPro={isPro}
                onSelectProject={(handle) => {
                  setSelectedEvent({ handle, eventId: `cmp:${handle}` });
                  if (layoutMode !== 'desktop_3col') setMobileDrawerOpen(true);
                }}
                onToggleTrack={(h) => void handleToggleTrack(h)}
              />
            )}
          </div>
        </div>
      </div>

      <CalendarInspectorPane
        selectedHandle={selectedHandle} detail={selectedDetail} detailLoading={detailLoading} calendarLoading={loading}
        isLockedMineGate={isLockedMineGate} isPro={isPro} isOwner={isOwner} layoutMode={layoutMode}
        mobileDrawerOpen={mobileDrawerOpen} onCloseMobileDrawer={() => setMobileDrawerOpen(false)}
        onToggleTrack={(it) => void handleToggleTrack(it.handle)} onStateUpdated={handleStateUpdated}
        onDetailRefreshed={handleDetailRefreshed} onProjectRemoved={() => { setMobileDrawerOpen(false); void load(); }}
        onOpenSharePoster={(it) => onOpenSharePoster?.(it)} onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
        onOpenUpgrade={onOpenUpgrade} onOpenAuth={onOpenAuth} onFocusHandle={onFocusProject} onToast={onToast}
      />
    </div>
  );
}
