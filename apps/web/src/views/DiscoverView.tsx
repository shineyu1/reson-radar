import { useEffect, useMemo, useRef, useState } from 'react';
import { DiscoverFilterBar } from '../components/DiscoverFilterBar';
import { DiscoverProjectList } from '../components/DiscoverProjectList';
import { ProjectInspector } from '../components/ProjectInspector';
import type { ToastPushFn } from '../components/Toast';
import { useDiscoverFeed } from '../hooks/useDiscoverFeed';
import {
  fetchProjectDetail,
  patchUserProjectState,
  peekProjectDetailCache,
  setProjectDetailCache,
} from '../lib/api';
import { fetchProjectSharePreview } from '../lib/api-wave21';
import { useI18n } from '../lib/i18n';
import {
  applyV3ChainRadarJump, applyV3ClearFilters, applyV3SearchInAllScope,
  applyV3ToggleChain, applyV3ToggleIncludeUnknownAccess, applyV3TogglePublicAccess,
  applyV3ToggleRating, applyV3ToggleRisk, applyV3ToggleSelectedOnly,
  applyV3ToggleSignalSource, applyV3ToggleStage, createInitialV3DiscoverState,
  removeV3ActiveFilterChip, toV3DiscoverQuery, type V3DiscoverFilterState,
} from '../lib/v3-discover-state';
import type {
  InboxAction,
  InboxMode,
  ProjectDetail,
  ProjectSummary,
  SharePreviewDto,
  UserProjectState,
  V3DiscoverCountsContract,
} from '../types/api';

interface DiscoverViewProps {
  filterState?: V3DiscoverFilterState;
  onFilterStateChange?: React.Dispatch<React.SetStateAction<V3DiscoverFilterState>>;
  focusHandle: string | null;
  isPro?: boolean;
  isOwner?: boolean;
  onCountsUpdated?: (payload: {
    scopeCounts?: V3DiscoverCountsContract['scope_counts'];
    categoryCounts?: V3DiscoverCountsContract['category_counts'];
  }) => void;
  onFocusHandled?: () => void;
  onTrackingDelta?: (delta: number) => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onToast: ToastPushFn;
}

export default function DiscoverView({
  filterState: externalState,
  onFilterStateChange,
  focusHandle,
  isPro = true,
  isOwner = false,
  onCountsUpdated,
  onFocusHandled,
  onTrackingDelta,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onToast,
}: DiscoverViewProps) {
  const { lang, pick } = useI18n();
  const [localState, setLocalState] = useState<V3DiscoverFilterState>(() => createInitialV3DiscoverState());
  const state = externalState ?? localState;
  const setState = onFilterStateChange ?? setLocalState;

  const query = useMemo(() => toV3DiscoverQuery(state), [state]);
  const pinnedFocusRef = useRef<string | null>(focusHandle ? focusHandle.replace(/^@+/, '').toLowerCase() : null);
  const [selectedKey, setSelectedKey] = useState<string | null>(() =>
    focusHandle ? focusHandle.replace(/^@+/, '').toLowerCase() : null,
  );
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [sharePreview, setSharePreview] = useState<SharePreviewDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetrySeq, setDetailRetrySeq] = useState(0);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [viewedKeys, setViewedKeys] = useState<Set<string>>(() => new Set());

  const {
    items, setItems, total, inboxCounts, loading, transitionLoading, loadError, loadingMore,
    chains, scopeCounts, categoryCounts, stageCounts, accessCounts,
    loadList, handleLoadMore, performInboxAction, performInboxBatch,
  } = useDiscoverFeed({ query, lang, selectedKey, pinnedFocusRef, setSelectedKey, onToast, pick });

  useEffect(() => {
    if (!onCountsUpdated) return;
    onCountsUpdated({ scopeCounts, categoryCounts });
  }, [scopeCounts, categoryCounts, onCountsUpdated]);

  useEffect(() => {
    if (!focusHandle) return;
    const clean = focusHandle.replace(/^@+/, '').toLowerCase();
    pinnedFocusRef.current = clean;
    setSelectedKey(clean);
    if (window.innerWidth < 1024) setMobileDrawerOpen(true);
    onFocusHandled?.();
  }, [focusHandle, onFocusHandled]);

  const selectedPreview =
    items.find((it) => (it.handle || it.id).toLowerCase() === (selectedKey || '').toLowerCase()) || null;

  useEffect(() => {
    if (!selectedKey) {
      setDetail(null);
      setSharePreview(null);
      return;
    }
    const targetHandle = selectedPreview?.handle || selectedKey;
    const isSyntheticLock = !targetHandle || targetHandle.startsWith('locked-');
    if (selectedPreview?.locked || isSyntheticLock) {
      setDetail(null);
      const deepHandle = pinnedFocusRef.current;
      if (deepHandle && !deepHandle.startsWith('locked-')) {
        fetchProjectSharePreview(deepHandle).then((sp) => setSharePreview(sp)).catch(() => setSharePreview(null));
      } else {
        setSharePreview(null);
      }
      return;
    }

    let cancelled = false;
    const ctrl = new AbortController();
    const cachedDetail = peekProjectDetailCache(targetHandle, lang);
    setSharePreview(null);
    setDetailError(null);
    if (cachedDetail && detailRetrySeq === 0) {
      setDetail({
        ...cachedDetail,
        recommend_score: cachedDetail.recommend_score ?? selectedPreview?.recommend_score,
        momentum_score: cachedDetail.momentum_score ?? selectedPreview?.momentum_score,
      });
      setDetailLoading(false);
    } else {
      setDetail(null);
      setDetailLoading(true);
    }

    fetchProjectDetail(targetHandle, lang, ctrl.signal)
      .then((d) => {
        if (!cancelled) {
          setDetailError(null);
          setDetail({
            ...d,
            recommend_score: d.recommend_score ?? selectedPreview?.recommend_score,
            momentum_score: d.momentum_score ?? selectedPreview?.momentum_score,
          });
        }
      })
      .catch((err) => {
        if (cancelled || ctrl.signal.aborted) return;
        if (!cachedDetail) {
          setDetail(null);
          setDetailError(err instanceof Error ? err.message : pick('加载项目详情超时，请重试', 'Failed to load details'));
        }
        if (pinnedFocusRef.current || !isPro) {
          fetchProjectSharePreview(targetHandle)
            .then((sp) => { if (!cancelled) setSharePreview(sp); })
            .catch(() => { if (!cancelled) setSharePreview(null); });
        }
      })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; ctrl.abort(); };
  }, [selectedKey, selectedPreview?.handle, selectedPreview?.locked, lang, isPro, detailRetrySeq, pick]);

  useEffect(() => {
    if (!pinnedFocusRef.current || !selectedKey) return;
    const el = document.querySelector(`[data-testid="project-row-${CSS.escape(selectedKey)}"]`);
    if (el) el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [selectedKey, items.length]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      if (active && (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)) return;
      if (document.querySelector('[role="dialog"]')) return;
      if (e.key !== 'j' && e.key !== 'J' && e.key !== 'k' && e.key !== 'K') return;
      if (items.length === 0) return;
      e.preventDefault();
      const delta = e.key === 'j' || e.key === 'J' ? 1 : -1;
      const curIdx = items.findIndex((it) => (it.handle || it.id).toLowerCase() === (selectedKey || '').toLowerCase());
      const nextItem = items[curIdx < 0 ? 0 : Math.max(0, Math.min(items.length - 1, curIdx + delta))];
      if (!nextItem) return;
      const nextKey = nextItem.handle || nextItem.id;
      pinnedFocusRef.current = null;
      setSelectedKey(nextKey);
      document.querySelector(`[data-testid="project-row-${CSS.escape(nextKey)}"]`)?.scrollIntoView({ block: 'nearest' });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [items, selectedKey]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen]);

  const handleToggleTrack = async (item: ProjectSummary) => {
    if (!item.handle) return;
    const nextTracked = !item.user_state?.is_tracked;
    try {
      const nextState = await patchUserProjectState(item.handle, { is_tracked: nextTracked });
      setItems((prev) => prev.map((p) => (p.handle === item.handle ? { ...p, user_state: nextState } : p)));
      setDetail((prev) => (prev && prev.handle === item.handle ? { ...prev, user_state: nextState } : prev));
      onTrackingDelta?.(nextTracked ? 1 : -1);
      onToast(nextTracked ? pick('已加入追踪', 'Added to Tracking') : pick('已取消追踪', 'Removed from Tracking'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('请先登录 Pro 使用追踪功能', 'Sign in to track'), 'error');
    }
  };

  const handleStateUpdated = (handle: string, nextState: UserProjectState) => {
    setItems((prev) => prev.map((p) => (p.handle === handle ? { ...p, user_state: nextState } : p)));
    setDetail((prev) => (prev && prev.handle === handle ? { ...prev, user_state: nextState } : prev));
  };

  const handleDetailRefreshed = (nextDetail: ProjectDetail) => {
    setProjectDetailCache(nextDetail, lang);
    setDetail((prev) => ({
      ...nextDetail,
      recommend_score: nextDetail.recommend_score ?? prev?.recommend_score ?? selectedPreview?.recommend_score,
      momentum_score: nextDetail.momentum_score ?? prev?.momentum_score ?? selectedPreview?.momentum_score,
    }));
    setItems((prev) =>
      prev.map((p) =>
        p.handle.toLowerCase() === nextDetail.handle.toLowerCase()
          ? { ...p, followers_now: nextDetail.followers_now ?? p.followers_now, sybil_status: nextDetail.sybil_status ?? p.sybil_status, sybil_confidence: nextDetail.sybil_confidence ?? p.sybil_confidence }
          : p,
      ),
    );
  };

  const handleProjectRemoved = (handle: string) => {
    const clean = handle.replace(/^@+/, '').toLowerCase();
    setItems((prev) => {
      const next = prev.filter((p) => (p.handle || '').toLowerCase() !== clean);
      setSelectedKey((cur) => (cur && cur.toLowerCase() === clean ? next[0]?.handle || next[0]?.id || null : cur));
      return next;
    });
    setDetail((prev) => (prev && (prev.handle || '').toLowerCase() === clean ? null : prev));
  };

  const handleSelectRow = (item: ProjectSummary) => {
    pinnedFocusRef.current = null;
    const key = (item.handle || item.id).toLowerCase();
    setSelectedKey(item.handle || item.id);
    if (key) setViewedKeys((prev) => (prev.has(key) ? prev : new Set(prev).add(key)));
    if (window.innerWidth < 1024) setMobileDrawerOpen(true);
  };

  const handleFocusHandle = (handle: string) => {
    const clean = handle.replace(/^@+/, '').toLowerCase();
    pinnedFocusRef.current = clean;
    setSelectedKey(clean);
    if (window.innerWidth < 1024) setMobileDrawerOpen(true);
  };

  const handleInboxModeChange = (nextMode: InboxMode) => {
    pinnedFocusRef.current = null;
    setState((prev) => ({ ...prev, inboxMode: nextMode }));
  };

  const handleInspectorInboxAction = (item: ProjectSummary, action: InboxAction) => {
    performInboxAction(item, action);
    if (detail && detail.handle.toLowerCase() === item.handle.toLowerCase()) {
      const nextSt = action === 'seen' ? 'seen' : action === 'mute' ? 'muted' : 'unread';
      setDetail((prev) => (prev ? { ...prev, user_inbox_status: nextSt, has_material_update: false } : prev));
    }
  };

  const handleClearFilters = () => {
    pinnedFocusRef.current = null;
    setState((prev) => applyV3ClearFilters(prev));
  };

  const handleSearchInAllScope = () => {
    pinnedFocusRef.current = null;
    setState((prev) => applyV3SearchInAllScope(prev));
  };

  const inspectorProps = {
    preview: selectedPreview, detail, sharePreview, loading: detailLoading,
    loadError: detailError, onRetryDetail: () => setDetailRetrySeq((n) => n + 1),
    isPro, isOwner, inboxMode: state.inboxMode,
    onToggleTrack: handleToggleTrack, onInboxAction: handleInspectorInboxAction,
    onStateUpdated: handleStateUpdated, onDetailRefreshed: handleDetailRefreshed,
    onProjectRemoved: handleProjectRemoved, onOpenSharePoster, onOpenCuratorBrief,
    onOpenUpgrade, onOpenAuth, onFocusHandle: handleFocusHandle, onToast,
  };

  return (
    <div data-testid="discover-view" className="flex-1 min-h-0 flex overflow-hidden bg-[var(--surface)]">
      <div className="w-full lg:w-[56%] xl:w-[58%] h-full min-h-0 flex flex-col border-r border-[var(--border-soft)] bg-[var(--surface)]">
        <DiscoverFilterBar
          state={state}
          inboxCounts={inboxCounts}
          scopeCounts={scopeCounts}
          stageCounts={stageCounts}
          accessCounts={accessCounts}
          chains={chains}
          onChangeSearch={(q) => setState((prev) => ({ ...prev, q }))}
          onToggleSelectedOnly={() => setState((prev) => applyV3ToggleSelectedOnly(prev))}
          onTogglePublicAccess={() => setState((prev) => applyV3TogglePublicAccess(prev))}
          onToggleIncludeUnknown={() => setState((prev) => applyV3ToggleIncludeUnknownAccess(prev))}
          onToggleChain={(slug) => setState((prev) => applyV3ToggleChain(prev, slug))}
          onClearChains={() => setState((prev) => ({ ...prev, chains: [] }))}
          onJumpChainProjects={(slug) => setState((prev) => applyV3ChainRadarJump(prev, slug, 'projects'))}
          onJumpChainLaunchpads={(slug) => setState((prev) => applyV3ChainRadarJump(prev, slug, 'launchpads'))}
          onToggleStage={(stage) => setState((prev) => applyV3ToggleStage(prev, stage))}
          onChangeInboxMode={handleInboxModeChange}
          onChangeSort={(sort) => setState((prev) => ({ ...prev, sort }))}
          onToggleMechanism={() => setState((prev) => ({ ...prev, mechanism: !prev.mechanism }))}
          onToggleEarlyMeme={() => setState((prev) => ({ ...prev, earlyMeme: !prev.earlyMeme }))}
          onToggleHasFunding={() => setState((prev) => ({ ...prev, hasFunding: !prev.hasFunding }))}
          onToggleSignalSource={(src) => setState((prev) => applyV3ToggleSignalSource(prev, src))}
          onToggleRating={(r) => setState((prev) => applyV3ToggleRating(prev, r))}
          onToggleRisk={(rk) => setState((prev) => applyV3ToggleRisk(prev, rk))}
          onSelectObservedDays={(days) => setState((prev) => ({ ...prev, firstObservedDays: days }))}
          onRemoveChip={(chip) => setState((prev) => removeV3ActiveFilterChip(prev, chip))}
          onClearFilters={handleClearFilters}
        />

        <DiscoverProjectList
          query={query}
          inboxMode={state.inboxMode}
          items={items}
          total={total}
          loading={loading}
          transitionLoading={transitionLoading}
          loadError={loadError}
          loadingMore={loadingMore}
          selectedKey={selectedKey}
          viewedKeys={viewedKeys}
          onRetry={() => void loadList(true)}
          onReset={handleClearFilters}
          onSearchInAll={handleSearchInAllScope}
          onViewSeen={() => handleInboxModeChange('seen')}
          onSelectRow={handleSelectRow}
          onToggleTrack={handleToggleTrack}
          onInboxAction={performInboxAction}
          onCollapseGroup={(handles, label) => performInboxBatch(handles, 'seen', label)}
          onLoadMore={() => void handleLoadMore()}
        />
      </div>

      <aside className="hidden lg:block lg:w-[44%] xl:w-[42%] h-full min-h-0 overflow-hidden bg-[var(--surface)]">
        <ProjectInspector {...inspectorProps} />
      </aside>

      {mobileDrawerOpen && (
        <div
          data-testid="mobile-inspector-drawer"
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/45 backdrop-blur-sm"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMobileDrawerOpen(false); }}
        >
          <div className="w-full max-w-[540px] h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden">
            <ProjectInspector {...inspectorProps} isDrawer onCloseDrawer={() => setMobileDrawerOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
