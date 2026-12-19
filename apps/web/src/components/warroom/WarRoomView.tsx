import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { ProjectInspector } from '../ProjectInspector';
import { fetchProjectDetail, fetchTrackingList, patchUserProjectState, peekProjectDetailCache } from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import { fetchSmartMoneyRadar, fetchWarRoomOverview, fetchWarRoomPulse, peekWarRoomOverviewCache, peekWarRoomPulseCache, toggleChainLaunchAlert } from '../../lib/warroom-pulse-api';
import type { AuthMeResponse, ProjectDetail, ProjectSummary, UserProjectState } from '../../types/api';
import type { AllChainsOverviewResponse, WarRoomPulseDetailPayload } from '../../types/warroom-pulse';
import { SPOTLIGHT_PREFIX, useEcosystemSpotlights } from '../../hooks/useEcosystemSpotlights';
import { FOCUS_NEW_CHAIN_SET } from './ecosystem-meta';
import { WarRoomChainPulsePanel } from './WarRoomChainPulsePanel';
import { WarRoomChainSidebar } from './WarRoomChainSidebar';
import { WarRoomIncubateModal } from './WarRoomIncubateModal';
import { WarRoomOverviewPanel } from './WarRoomOverviewPanel';
import { WarRoomSpotlightPanel } from './WarRoomSpotlightPanel';

export interface WarRoomViewProps {
  authMe?: AuthMeResponse;
  onFocusProject: (handle: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade?: () => void;
  onOpenAuth?: () => void;
  onTrackingSynced?: (count: number) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

function getInitialChainSlug(): string {
  try {
    const raw = new URLSearchParams(window.location.search).get('chain') || '';
    return raw.trim().toLowerCase() || 'overview';
  } catch {
    return 'overview';
  }
}

export default function WarRoomView({
  authMe,
  onFocusProject,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onTrackingSynced,
  onToast,
}: WarRoomViewProps) {
  const { lang, pick } = useI18n();
  const isPro = Boolean(authMe && authMe.plan_tier !== 'free');
  const isOwner = Boolean(
    authMe?.authenticated &&
      (authMe.plan_tier === 'owner' || authMe.user?.role === 'owner' || authMe.user?.role === 'admin')
  );
  const contentScrollRef = useRef<HTMLDivElement | null>(null);

  const initOverview = peekWarRoomOverviewCache(lang);
  const [overview, setOverview] = useState<AllChainsOverviewResponse>(() =>
    initOverview ?? { chains: [], focus_chains: [], top_surging_chains: [], top_smart_money_chains: [], global_hot_feed: [] }
  );
  const [activeSlug, setActiveSlug] = useState<string>(getInitialChainSlug);
  const [loadingOverview, setLoadingOverview] = useState<boolean>(() => !initOverview);
  const [pulsePayload, setPulsePayload] = useState<WarRoomPulseDetailPayload | null>(() => peekWarRoomPulseCache(getInitialChainSlug(), lang) ?? null);
  const [loadingPulse, setLoadingPulse] = useState(false);
  const [trackedHandles, setTrackedHandles] = useState<Set<string>>(() => new Set());
  const [drawerHandle, setDrawerHandle] = useState<string | null>(null);
  const [drawerDetail, setDrawerDetail] = useState<ProjectDetail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);
  const [incubateOpen, setIncubateOpen] = useState(false);
  const retryOnceRef = useRef(false);

  const loadOverview = useCallback(async (isRetry = false) => {
    const cached = !isRetry ? peekWarRoomOverviewCache(lang) : undefined;
    if (cached) {
      setOverview(cached);
      setLoadingOverview(false);
    } else {
      setLoadingOverview(true);
    }
    try {
      const data = await fetchWarRoomOverview({ forceRefresh: isRetry, lang });
      setOverview(data);
      if (data.chains.length === 0 && !isRetry && !retryOnceRef.current) {
        retryOnceRef.current = true;
        window.setTimeout(() => { void loadOverview(true); }, 900);
      }
    } catch (err) {
      if (!isRetry && !retryOnceRef.current) {
        retryOnceRef.current = true;
        window.setTimeout(() => { void loadOverview(true); }, 900);
      } else {
        onToast(err instanceof Error ? err.message : pick('加载全链风向失败', 'Failed to load chain overview'), 'error');
      }
    } finally {
      setLoadingOverview(false);
    }
  }, [onToast, pick]);

  useEffect(() => {
    retryOnceRef.current = false;
    void loadOverview(false);
  }, [loadOverview]);

  useEffect(() => {
    if (!authMe?.authenticated && !isPro) {
      setTrackedHandles(new Set());
      return;
    }
    let cancelled = false;
    fetchTrackingList(lang)
      .then((res) => {
        if (!cancelled) {
          setTrackedHandles(new Set(res.items.map((i) => i.handle.toLowerCase())));
          onTrackingSynced?.(res.items.length);
        }
      })
      .catch(() => { /* non-blocking */ });
    return () => { cancelled = true; };
  }, [authMe?.authenticated, isPro, lang, onTrackingSynced]);

  const prefetchChain = useCallback((slug: string) => {
    if (!slug || slug === 'overview') return;
    if (!peekWarRoomPulseCache(slug, lang)) {
      void fetchWarRoomPulse(slug, lang).catch(() => {});
    }
  }, [lang]);

  useEffect(() => {
    if (overview.chains.length === 0) return;
    const timer = window.setTimeout(() => {
      void fetchSmartMoneyRadar().catch(() => {});
      for (const s of ['zero', 'giwa', 'robinhood', 'hyperevm', 'monad', 'canton']) {
        if (!peekWarRoomPulseCache(s, lang)) void fetchWarRoomPulse(s, lang).catch(() => {});
      }
    }, 280);
    return () => window.clearTimeout(timer);
  }, [overview.chains.length, lang]);

  const selectChain = useCallback((slug: string) => {
    if (slug !== 'overview' && !slug.startsWith(SPOTLIGHT_PREFIX)) {
      const cachedPulse = peekWarRoomPulseCache(slug, lang);
      if (cachedPulse) {
        setPulsePayload(cachedPulse);
        setLoadingPulse(false);
      } else {
        setLoadingPulse(true);
      }
    } else {
      setLoadingPulse(false);
    }
    setActiveSlug(slug);
    contentScrollRef.current?.scrollTo({ top: 0, behavior: 'auto' });
    window.scrollTo({ top: 0, behavior: 'auto' });
    document.querySelector('main')?.scrollTo({ top: 0, behavior: 'auto' });
    try {
      const url = new URL(window.location.href);
      if (slug === 'overview') url.searchParams.delete('chain');
      else url.searchParams.set('chain', slug);
      window.history.replaceState({}, '', `${url.pathname}?${url.searchParams.toString()}`);
    } catch { /* ignore */ }
  }, [lang]);

  const { spotlights, candidates, spotlightSlug, spotlightDetail, loadingSpotlight, reloadSpotlights, reloadSpotlightDetail, handleArchiveSpotlight } =
    useEcosystemSpotlights(activeSlug, lang, selectChain, onToast);

  useEffect(() => {
    if (!activeSlug || activeSlug === 'overview' || activeSlug.startsWith(SPOTLIGHT_PREFIX)) {
      return;
    }
    let cancelled = false;
    const cachedPulse = peekWarRoomPulseCache(activeSlug, lang);
    if (cachedPulse) {
      setPulsePayload(cachedPulse);
      setLoadingPulse(false);
    } else {
      setLoadingPulse(true);
    }
    fetchWarRoomPulse(activeSlug, lang)
      .then((data) => { if (!cancelled) setPulsePayload(data); })
      .catch((err) => {
        if (!cancelled && !cachedPulse) onToast(err instanceof Error ? err.message : pick('加载公链动态失败', 'Failed to load chain pulse'), 'error');
      })
      .finally(() => { if (!cancelled) setLoadingPulse(false); });
    return () => { cancelled = true; };
  }, [activeSlug, lang, onToast, pick]);

  useEffect(() => {
    if (!drawerHandle) { setDrawerDetail(null); return; }
    let cancelled = false;
    const cachedDetail = peekProjectDetailCache(drawerHandle, lang);
    if (cachedDetail) { setDrawerDetail(cachedDetail); setDrawerLoading(false); } else { setDrawerLoading(true); }
    fetchProjectDetail(drawerHandle, lang)
      .then((d) => { if (!cancelled) setDrawerDetail(d); })
      .catch((err) => { if (!cancelled) { onToast(err instanceof Error ? err.message : pick('加载项目详情失败', 'Failed to load dossier'), 'error'); setDrawerHandle(null); } })
      .finally(() => { if (!cancelled) setDrawerLoading(false); });
    return () => { cancelled = true; };
  }, [drawerHandle, lang, onToast, pick]);

  useEffect(() => {
    if (!drawerHandle) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setDrawerHandle(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerHandle]);

  const handleToggleTrack = useCallback(
    async (rawHandle: string) => {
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
        setDrawerDetail((prev) =>
          prev && prev.handle.toLowerCase() === clean
            ? { ...prev, user_state: { ...(prev.user_state || { is_skipped: false, action_status: 'watching', user_note: '' }), is_tracked: nextTracked } }
            : prev
        );
        onToast(nextTracked ? pick('已加入我的追踪', 'Added to Tracking') : pick('已取消追踪', 'Removed from Tracking'), 'success');
      } catch (err) {
        onToast(err instanceof Error ? err.message : pick('更新追踪状态失败', 'Failed to update tracking'), 'error');
      }
    },
    [authMe?.authenticated, isPro, onOpenAuth, onOpenUpgrade, onToast, onTrackingSynced, pick, trackedHandles]
  );

  const handleToggleLaunchAlert = useCallback(
    async (slug: string, subscribed: boolean) => {
      if (!authMe?.authenticated && !isPro) { onOpenAuth?.(); return; }
      if (!isPro) { onOpenUpgrade?.(); return; }
      try {
        const res = await toggleChainLaunchAlert(slug, subscribed);
        setPulsePayload((prev) =>
          prev && prev.pulse ? { ...prev, pulse: { ...prev.pulse, launch_alert_subscribed: res.subscribed } } : prev,
        );
        onToast(
          res.subscribed
            ? pick('已开启主网开闸提醒，合约就位或公共网络开放时第一时间通知你', 'Mainnet launch alert enabled')
            : pick('已关闭该链的主网开闸提醒', 'Mainnet launch alert turned off'),
          res.subscribed ? 'success' : 'info',
        );
      } catch (err) {
        onToast(err instanceof Error ? err.message : pick('更新提醒状态失败', 'Failed to update alert'), 'error');
      }
    },
    [authMe?.authenticated, isPro, onOpenAuth, onOpenUpgrade, onToast, pick],
  );

  const handleStateUpdated = useCallback((handle: string, next: UserProjectState) => {
    const clean = handle.toLowerCase();
    setTrackedHandles((prev) => {
      const s = new Set(prev);
      if (next.is_tracked) s.add(clean);
      else s.delete(clean);
      onTrackingSynced?.(s.size);
      return s;
    });
    setDrawerDetail((prev) => (prev && prev.handle.toLowerCase() === clean ? { ...prev, user_state: next } : prev));
  }, [onTrackingSynced]);

  const focusedOverview = useMemo<AllChainsOverviewResponse>(() => {
    const focusChains = overview.chains.filter((c) => FOCUS_NEW_CHAIN_SET.has(c.slug));
    const displayChains = focusChains.length > 0 ? focusChains : overview.chains;
    const focusFeed = overview.global_hot_feed.filter((item) => !item.chain_slug || FOCUS_NEW_CHAIN_SET.has(item.chain_slug));
    return {
      ...overview,
      chains: displayChains,
      focus_chains: (overview.focus_chains || []).filter((c) => FOCUS_NEW_CHAIN_SET.has(c.slug)),
      global_hot_feed: focusFeed.length > 0 ? focusFeed : overview.global_hot_feed,
    };
  }, [overview]);

  return (
    <div data-testid="warroom-view" className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-[248px_minmax(0,1fr)] overflow-hidden bg-[var(--bg)]">
      <WarRoomChainSidebar
        chains={focusedOverview.chains}
        focusChains={focusedOverview.focus_chains}
        spotlights={spotlights}
        isOwner={isOwner}
        activeSlug={activeSlug}
        loading={loadingOverview}
        onSelectChain={selectChain}
        onHoverChain={prefetchChain}
        onOpenIncubate={() => setIncubateOpen(true)}
      />

      <div ref={contentScrollRef} className="flex-1 min-h-0 overflow-y-auto p-4 sm:p-5 relative">
        {loadingPulse && pulsePayload && activeSlug !== 'overview' && !spotlightSlug && (
          <div className="sticky top-0 left-0 right-0 z-20 h-0.5 -mt-4 sm:-mt-5 mb-3.5 sm:mb-4.5 bg-[var(--brand)]/25 overflow-hidden">
            <div className="h-full w-1/3 bg-[var(--brand)] animate-pulse" />
          </div>
        )}
        <div className={`max-w-6xl mx-auto transition-opacity duration-150 ${loadingPulse && pulsePayload && activeSlug !== 'overview' && !spotlightSlug ? 'opacity-75' : 'opacity-100'}`}>
          {activeSlug === 'overview' ? (
            <WarRoomOverviewPanel
              overview={focusedOverview}
              spotlights={spotlights}
              emergingCandidates={candidates}
              isOwner={isOwner}
              loading={loadingOverview}
              trackedHandles={trackedHandles}
              onSelectChain={selectChain}
              onOpenProject={(h) => setDrawerHandle(h)}
              onOpenUpgrade={() => onOpenUpgrade?.()}
              onOpenIncubate={() => setIncubateOpen(true)}
              onRefresh={() => { void loadOverview(true); void reloadSpotlights(true); }}
            />
          ) : spotlightSlug ? (
            spotlightDetail ? (
              <WarRoomSpotlightPanel
                detail={spotlightDetail}
                isOwner={isOwner}
                trackedHandles={trackedHandles}
                onOpenProject={(h) => setDrawerHandle(h)}
                onToggleTrack={(h) => void handleToggleTrack(h)}
                onOpenUpgrade={() => onOpenUpgrade?.()}
                onArchive={handleArchiveSpotlight}
                onSeedAdded={() => { void reloadSpotlightDetail(); void reloadSpotlights(true); }}
                onToast={onToast}
              />
            ) : loadingSpotlight ? (
              <div className="py-16 text-center text-sm text-[var(--muted)] flex items-center justify-center gap-2">
                <RefreshCw size={15} className="animate-spin" />
                <span>{pick('正在加载生态专题…', 'Loading ecosystem…')}</span>
              </div>
            ) : null
          ) : pulsePayload ? (
            <WarRoomChainPulsePanel
              payload={pulsePayload}
              isPro={isPro}
              trackedHandles={trackedHandles}
              onOpenProject={(h) => setDrawerHandle(h)}
              onToggleTrack={(h) => void handleToggleTrack(h)}
              onToggleLaunchAlert={handleToggleLaunchAlert}
              onOpenUpgrade={() => onOpenUpgrade?.()}
              onToast={onToast}
            />
          ) : loadingPulse ? (
            <div className="py-16 text-center text-sm text-[var(--muted)] flex items-center justify-center gap-2">
              <RefreshCw size={15} className="animate-spin" />
              <span>{pick('正在加载公链动态…', 'Loading chain feed…')}</span>
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-sm text-[var(--muted)]">
              {pick('请在左侧选择一条公链查看详情。', 'Select a chain on the left to inspect its live feed.')}
            </div>
          )}
        </div>
      </div>

      {isOwner && (
        <WarRoomIncubateModal
          open={incubateOpen}
          candidates={candidates}
          onClose={() => setIncubateOpen(false)}
          onCreated={(slug) => {
            void reloadSpotlights(true);
            selectChain(`${SPOTLIGHT_PREFIX}${slug}`);
          }}
          onToast={onToast}
        />
      )}

      {drawerHandle && (
        <div className="fixed inset-0 z-40 flex justify-end bg-black/50 backdrop-blur-[1px]" onClick={() => setDrawerHandle(null)}>
          <div className="w-full max-w-2xl h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-2xl overflow-hidden" onClick={(e) => e.stopPropagation()}>
            <ProjectInspector
              preview={null}
              detail={drawerDetail}
              loading={drawerLoading}
              isPro={isPro}
              isOwner={isOwner}
              isDrawer
              onCloseDrawer={() => setDrawerHandle(null)}
              onToggleTrack={(it) => void handleToggleTrack(it.handle)}
              onStateUpdated={handleStateUpdated}
              onProjectRemoved={() => setDrawerHandle(null)}
              onOpenSharePoster={(it) => onOpenSharePoster?.(it)}
              onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
              onOpenUpgrade={() => onOpenUpgrade?.()}
              onOpenAuth={() => onOpenAuth?.()}
              onFocusHandle={(h) => onFocusProject(h)}
              onToast={onToast}
            />
          </div>
        </div>
      )}
    </div>
  );
}
