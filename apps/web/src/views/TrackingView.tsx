import { useCallback, useEffect, useMemo, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { FreePlanGate } from '../components/FreePlanGate';
import { ProjectInspector } from '../components/ProjectInspector';
import { TrackingDeliveryStatusStrip } from '../components/TrackingDeliveryStatusStrip';
import { TrackingFilterToolbar, type TrackingFocusFilter, type TrackingSortMode } from '../components/TrackingFilterToolbar';
import { TrackingManualAddBar } from '../components/TrackingManualAddBar';
import { isFreshSignal24h, TrackingWatchlistCard } from '../components/TrackingWatchlistCard';
import { fetchDeliveryChannels, fetchProjectDetail, fetchTrackingList, patchUserProjectState, peekProjectDetailCache } from '../lib/api';
import { markAllTrackingRead } from '../lib/api-wave21';
import { peekSwrCache } from '../lib/api-swr-cache';
import { buildWatchlistExport, triggerFileDownload } from '../lib/copy-guard';
import { useI18n } from '../lib/i18n';
import type {
  AuthMeResponse,
  ProjectDetail,
  ProjectSummary,
  UserProjectState,
} from '../types/api';

interface TrackingViewProps {
  authMe: AuthMeResponse;
  onFocusProject: (handle: string) => void;
  onOpenDelivery?: () => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onTrackingSynced?: (count: number, hasAlerts: boolean) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const GRADE_RANK: Record<string, number> = { S: 4, A: 3, B: 2, C: 1 };
const HEAT_RANK: Record<string, number> = { heating: 3, steady: 2, cooling: 1 };

function hasItemAlert(p: ProjectSummary): boolean {
  return Boolean(
    p.user_state?.has_rule_change_alert ||
      p.user_state?.has_security_alert ||
      p.security_alert?.active ||
      p.domain_verification?.status === 'changed_alert'
  );
}

export default function TrackingView({
  authMe, onFocusProject, onOpenDelivery, onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth, onTrackingSynced, onToast,
}: TrackingViewProps) {
  const { lang, pick } = useI18n();
  const initTrack = peekSwrCache<{ items: ProjectSummary[]; total: number }>(`tracking:lang=${encodeURIComponent(lang)}`);
  const [items, setItems] = useState<ProjectSummary[]>(() => initTrack?.items ?? []);
  const [loading, setLoading] = useState<boolean>(() => !initTrack);
  const [enabledChannelCount, setEnabledChannelCount] = useState<number | null>(null);
  const [focusFilter, setFocusFilter] = useState<TrackingFocusFilter | null>(null);
  const [sortMode, setSortMode] = useState<TrackingSortMode>('heating');
  const [allReadAt, setAllReadAt] = useState<number>(0);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [selectedHandle, setSelectedHandle] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const isPro = authMe.plan_tier !== 'free';
  const isOwner = Boolean(
    authMe.authenticated &&
      (authMe.plan_tier === 'owner' || authMe.user?.role === 'owner' || authMe.user?.role === 'admin')
  );

  useEffect(() => {
    if (!isPro) {
      setEnabledChannelCount(null);
      return;
    }
    let cancelled = false;
    fetchDeliveryChannels()
      .then((res) => {
        if (!cancelled) {
          setEnabledChannelCount(res.channels.filter((c) => c.enabled).length);
        }
      })
      .catch(() => {
        if (!cancelled) setEnabledChannelCount(0);
      });
    return () => { cancelled = true; };
  }, [isPro]);

  const load = useCallback(async () => {
    if (!isPro) {
      setLoading(false);
      return;
    }
    const cached = peekSwrCache<{ items: ProjectSummary[]; total: number }>(`tracking:lang=${encodeURIComponent(lang)}`);
    if (cached) {
      setItems(cached.items);
      setLoading(false);
    } else {
      setLoading((prev) => (items.length > 0 ? prev : true));
    }
    try {
      const res = await fetchTrackingList(lang);
      setItems(res.items);
      setSelectedHandle((prev) =>
        prev && res.items.some((p) => p.handle.toLowerCase() === prev.toLowerCase())
          ? prev
          : res.items[0]?.handle || null
      );
      onTrackingSynced?.(res.items.length, res.items.some(hasItemAlert));
    } catch (err) {
      if (!cached) onToast(err instanceof Error ? err.message : pick('加载我的追踪失败', 'Failed to load watchlist'), 'error');
    } finally {
      setLoading(false);
    }
  }, [isPro, lang, onTrackingSynced, onToast, pick]);

  useEffect(() => {
    void load();
  }, [load]);

  const focusCounts = useMemo(() => {
    let fresh = 0;
    let deadline = 0;
    let alert = 0;
    for (const p of items) {
      if (isFreshSignal24h(p.latest_signal?.occurred_at)) fresh += 1;
      const ms = p.next_milestone;
      const endMs = ms?.ends_at ? Date.parse(ms.ends_at) : NaN;
      if (ms && ms.status !== 'ended' && !(Number.isFinite(endMs) && endMs < Date.now())) deadline += 1;
      if (hasItemAlert(p)) alert += 1;
    }
    return { fresh, deadline, alert };
  }, [items]);

  const filtered = useMemo(() => {
    const list = items.filter((p) => {
      if (focusFilter === 'fresh' && !isFreshSignal24h(p.latest_signal?.occurred_at)) return false;
      if (focusFilter === 'deadline' && (!p.next_milestone || p.next_milestone.status === 'ended')) return false;
      if (focusFilter === 'alert' && !hasItemAlert(p)) return false;
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortMode === 'heating') {
        const hd = (HEAT_RANK[b.heat_status || 'steady'] || 2) - (HEAT_RANK[a.heat_status || 'steady'] || 2);
        if (hd !== 0) return hd;
        const sd = (b.smart_delta_7d ?? b.smart_delta_24h ?? 0) - (a.smart_delta_7d ?? a.smart_delta_24h ?? 0);
        if (sd !== 0) return sd;
        const fd = (b.followers_24h_delta ?? 0) - (a.followers_24h_delta ?? 0);
        if (fd !== 0) return fd;
      }
      if (sortMode === 'grade') {
        const gd = (GRADE_RANK[b.grade.toUpperCase()] || 0) - (GRADE_RANK[a.grade.toUpperCase()] || 0);
        return gd !== 0 ? gd : b.signal_score - a.signal_score;
      }
      if (sortMode === 'deadline') {
        const am = a.next_milestone?.starts_at ? Date.parse(a.next_milestone.starts_at) : Number.MAX_SAFE_INTEGER;
        const bm = b.next_milestone?.starts_at ? Date.parse(b.next_milestone.starts_at) : Number.MAX_SAFE_INTEGER;
        return am - bm;
      }
      const at = Date.parse(a.latest_signal?.occurred_at || a.latest_activity_at || '') || 0;
      const bt = Date.parse(b.latest_signal?.occurred_at || b.latest_activity_at || '') || 0;
      return bt - at;
    });
  }, [items, focusFilter, sortMode]);

  const selectedPreview = useMemo(
    () => items.find((p) => p.handle.toLowerCase() === (selectedHandle || '').toLowerCase()) || filtered[0] || null,
    [items, filtered, selectedHandle]
  );

  useEffect(() => {
    const h = selectedPreview?.handle;
    if (!h || !isPro) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const cachedDetail = peekProjectDetailCache(h, lang);
    if (cachedDetail) {
      setDetail(cachedDetail);
      setDetailLoading(false);
    } else {
      setDetail(null);
      setDetailLoading(true);
    }
    fetchProjectDetail(h, lang)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch(() => { if (!cancelled && !cachedDetail) setDetail(null); })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedPreview?.handle, isPro, lang]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen]);

  const handleStateUpdated = (handle: string, nextState: UserProjectState) => {
    setItems((prev) => prev.map((p) => (p.handle === handle ? { ...p, user_state: nextState } : p)));
    setDetail((prev) => (prev && prev.handle === handle ? { ...prev, user_state: nextState } : prev));
  };

  const handleUntrack = async (item: ProjectSummary) => {
    if (!item.handle) return;
    try {
      await patchUserProjectState(item.handle, { is_tracked: false });
      setItems((prev) => {
        const next = prev.filter((p) => p.handle !== item.handle);
        onTrackingSynced?.(next.length, next.some(hasItemAlert));
        if (selectedHandle === item.handle) setSelectedHandle(next[0]?.handle || null);
        return next;
      });
      onToast(pick(`已取消追踪 ${item.display_name || item.handle}`, `Untracked ${item.display_name || item.handle}`), 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('取消追踪失败', 'Untrack failed'), 'error');
    }
  };

  const handleProjectRemoved = (handle: string) => {
    const clean = handle.replace(/^@+/, '').toLowerCase();
    setItems((prev) => {
      const next = prev.filter((p) => (p.handle || '').toLowerCase() !== clean);
      onTrackingSynced?.(next.length, next.some(hasItemAlert));
      if ((selectedHandle || '').toLowerCase() === clean) setSelectedHandle(next[0]?.handle || null);
      return next;
    });
    setDetail((prev) => (prev && (prev.handle || '').toLowerCase() === clean ? null : prev));
  };

  const handleMarkAllRead = async () => {
    if (markingAllRead || items.length === 0) return;
    setMarkingAllRead(true);
    try {
      const res = await markAllTrackingRead();
      const nowIso = res.marked_at || new Date().toISOString();
      setAllReadAt(Date.parse(nowIso) || Date.now());
      setItems((prev) => prev.map((p) => (p.user_state ? { ...p, has_unread_update: false, user_state: { ...p.user_state, last_viewed_at: nowIso } } : p)));
      onToast(pick('已全部标为已读', 'All marked as read'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('操作失败', 'Action failed'), 'error');
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleExport = (format: 'csv' | 'md' | 'json') => {
    if (items.length === 0) {
      onToast(pick('请先追踪至少 1 个项目再导出', 'Track at least 1 project before exporting'), 'info');
      return;
    }
    const { content, filename, mime } = buildWatchlistExport(items, format, lang);
    triggerFileDownload(content, filename, mime);
    onToast(pick(`已导出 ${filename}`, `Exported ${filename}`), 'success');
  };

  if (!isPro) {
    return (
      <div data-testid="tracking-view" className="flex-1 overflow-y-auto bg-[var(--bg)]">
        <FreePlanGate scene="tracking" onUpgradeToPro={onOpenUpgrade} onSignIn={onOpenAuth} />
      </div>
    );
  }

  return (
    <div data-testid="tracking-view" className="flex-1 min-h-0 flex overflow-hidden bg-[var(--bg)]">
      {/* Left Column: Tight Romer Watchlist Command Rail */}
      <div className="w-full lg:w-[440px] xl:w-[480px] shrink-0 h-full min-h-0 flex flex-col border-r border-[var(--border)] bg-[var(--surface)]">
        <TrackingDeliveryStatusStrip enabledChannelCount={enabledChannelCount} onOpenDelivery={onOpenDelivery} />
        <TrackingManualAddBar
          enabledChannelCount={enabledChannelCount}
          onOpenDelivery={onOpenDelivery}
          onAdded={(handle) => {
            setSelectedHandle(handle);
            void load();
          }}
          onToast={onToast}
        />

        <TrackingFilterToolbar
          totalCount={items.length}
          focusFilter={focusFilter}
          focusCounts={focusCounts}
          sortMode={sortMode}
          markingAllRead={markingAllRead}
          onChangeFocus={setFocusFilter}
          onChangeSort={setSortMode}
          onMarkAllRead={() => void handleMarkAllRead()}
          onExportMd={() => handleExport('md')}
        />

        {/* Scrollable Romer Hairline Rows */}
        <div className="flex-1 min-h-0 overflow-y-auto">
          {loading && items.length === 0 ? (
            <div className="py-10 text-center text-sm text-[var(--muted)] flex items-center justify-center gap-2">
              <RefreshCw size={14} className="animate-spin" />
              <span>{pick('正在加载我的追踪…', 'Loading your watchlist…')}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--muted)]">
              {pick('暂无匹配的追踪项目，可在「项目发现」或「行动日历」点击「+ 追踪」加入。', 'No tracked projects match this filter.')}
            </div>
          ) : (
            filtered.map((item) => (
              <TrackingWatchlistCard
                key={item.handle || item.id}
                item={item}
                selected={item.handle.toLowerCase() === (selectedPreview?.handle || '').toLowerCase()}
                allReadAt={allReadAt}
                onSelect={() => {
                  setSelectedHandle(item.handle);
                  if (window.innerWidth < 1024) setMobileDrawerOpen(true);
                }}
                onUntrack={handleUntrack}
              />
            ))
          )}
        </div>
      </div>

      {/* Right Column: Seamless Architectural ProjectInspector */}
      <aside className="hidden lg:block flex-1 h-full min-h-0 overflow-hidden bg-[var(--surface)]">
        <ProjectInspector
          preview={selectedPreview} detail={detail} loading={detailLoading} isPro={isPro} isOwner={isOwner} showTrackingTelemetry
          onToggleTrack={handleUntrack} onStateUpdated={handleStateUpdated} onProjectRemoved={handleProjectRemoved}
          onOpenSharePoster={(it) => onOpenSharePoster?.(it)} onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
          onOpenUpgrade={onOpenUpgrade} onOpenAuth={onOpenAuth} onFocusHandle={onFocusProject} onToast={onToast}
        />
      </aside>

      {/* Mobile Drawer */}
      {mobileDrawerOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMobileDrawerOpen(false); }}
        >
          <div className="w-full max-w-[540px] h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden">
            <ProjectInspector
              preview={selectedPreview} detail={detail} loading={detailLoading} isPro={isPro} isOwner={isOwner} showTrackingTelemetry
              isDrawer onCloseDrawer={() => setMobileDrawerOpen(false)}
              onToggleTrack={handleUntrack} onStateUpdated={handleStateUpdated} onProjectRemoved={handleProjectRemoved}
              onOpenSharePoster={(it) => onOpenSharePoster?.(it)} onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
              onOpenUpgrade={onOpenUpgrade} onOpenAuth={onOpenAuth} onFocusHandle={onFocusProject} onToast={onToast}
            />
          </div>
        </div>
      )}
    </div>
  );
}
