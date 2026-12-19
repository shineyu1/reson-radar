import { useCallback, useEffect, useRef, useState } from 'react';
import { HeavyweightsFilterBar } from '../components/HeavyweightsFilterBar';
import { HeavyweightsProjectList } from '../components/HeavyweightsProjectList';
import { ProjectInspector } from '../components/ProjectInspector';
import type { ToastPushFn } from '../components/Toast';
import { fetchProjectDetail, patchUserProjectState, peekProjectDetailCache } from '../lib/api';
import {
  buildHeavyweightsCacheKey,
  fetchHeavyweights,
  peekHeavyweightsCache,
  type HeavyweightsChainFacet,
  type HeavyweightsFundingTierCounts,
  type HeavyweightsQuery,
  type HeavyweightsResponse,
} from '../lib/api-heavyweights';
import { subscribeSwrKey } from '../lib/api-swr-cache';
import { postProjectInboxAction, postProjectInboxBatch } from '../lib/inbox-v22-api';
import {
  applyInboxActionOptimistic,
  applyInboxBatchOptimistic,
  deriveFallbackInboxCounts,
  readInboxModePreference,
  writeInboxModePreference,
} from '../lib/inbox-v22-helpers';
import { useI18n } from '../lib/i18n';
import type { InboxAction, InboxCounts, InboxMode, ProjectDetail, ProjectSummary, UserProjectState } from '../types/api';

interface HeavyweightsViewProps {
  focusHandle: string | null;
  externalChain?: { slug: string; nonce: number } | null;
  isPro?: boolean;
  isOwner?: boolean;
  onCountChange?: (total: number) => void;
  onFocusHandled?: () => void;
  onTrackingDelta?: (delta: number) => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onToast: ToastPushFn;
}

function buildInitialQuery(chainSlug?: string | null, inboxMode?: InboxMode): HeavyweightsQuery {
  return {
    play_category: 'all',
    funding_tier: 'all',
    pulse_only: false,
    tracked_only: false,
    pre_launch_only: false,
    chain: chainSlug || 'all',
    sort: 'recommended',
    time_window: 'all',
    inbox_mode: inboxMode || readInboxModePreference(),
  };
}

export default function HeavyweightsView({
  focusHandle, externalChain = null, isPro = true, isOwner = false, onCountChange,
  onFocusHandled, onTrackingDelta, onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth, onToast,
}: HeavyweightsViewProps) {
  const { lang, pick } = useI18n();
  const [query, setQuery] = useState<HeavyweightsQuery>(() => buildInitialQuery(externalChain?.slug));
  const initHw = peekHeavyweightsCache(query, lang);
  const [items, setItems] = useState<ProjectSummary[]>(() => initHw?.items ?? []);
  const [inboxCounts, setInboxCounts] = useState<InboxCounts | undefined>(() =>
    initHw ? (initHw.inbox_counts ?? deriveFallbackInboxCounts(initHw.items, initHw.total)) : undefined,
  );
  const [chains, setChains] = useState<HeavyweightsChainFacet[]>(() => initHw?.chains ?? []);
  const [tierCounts, setTierCounts] = useState<HeavyweightsFundingTierCounts | undefined>(() => initHw?.funding_tier_counts);
  const [playCounts, setPlayCounts] = useState<Record<string, number> | undefined>(() => initHw?.play_counts);
  const [todayNewCount, setTodayNewCount] = useState<number>(() => initHw?.today_new_count ?? 0);
  const [todayActiveCount, setTodayActiveCount] = useState<number>(() => initHw?.today_active_count ?? 0);
  const [loading, setLoading] = useState<boolean>(() => !initHw);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(() => {
    if (focusHandle) return focusHandle.replace(/^@+/, '').toLowerCase();
    const first = initHw?.items?.[0];
    return first ? (first.handle || first.id) : null;
  });
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const itemsRef = useRef(items);
  const countsRef = useRef(inboxCounts);
  const selectedKeyRef = useRef(selectedKey);
  const appliedChainNonceRef = useRef(externalChain?.nonce ?? 0);
  itemsRef.current = items;
  countsRef.current = inboxCounts;
  selectedKeyRef.current = selectedKey;

  useEffect(() => {
    if (!externalChain || externalChain.nonce === appliedChainNonceRef.current) return;
    appliedChainNonceRef.current = externalChain.nonce;
    setQuery((prev) => ({ ...prev, chain: externalChain.slug || 'all' }));
  }, [externalChain]);

  const applyResponse = useCallback((res: HeavyweightsResponse) => {
    const nextInbox = res.inbox_counts ?? deriveFallbackInboxCounts(res.items, res.total);
    setItems(res.items);
    setInboxCounts(nextInbox);
    setChains(res.chains);
    setTierCounts(res.funding_tier_counts);
    setPlayCounts(res.play_counts);
    setTodayNewCount(res.today_new_count ?? 0);
    setTodayActiveCount(res.today_active_count ?? 0);
    onCountChange?.(res.counts?.total ?? nextInbox.all);
  }, [onCountChange]);

  const loadList = useCallback(async (force = false) => {
    const cached = !force ? peekHeavyweightsCache(query, lang) : undefined;
    if (cached) {
      applyResponse(cached);
      setLoading(false);
    } else if (itemsRef.current.length === 0) {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const res = await fetchHeavyweights(query, lang, { force });
      applyResponse(res);
      setSelectedKey((prev) => {
        if (prev && res.items.some((it) => (it.handle || it.id).toLowerCase() === prev.toLowerCase())) return prev;
        const first = res.items[0];
        return first ? (first.handle || first.id) : null;
      });
    } catch (err) {
      if (!cached) setLoadError(err instanceof Error ? err.message : pick('加载融资项目失败', 'Failed to load funded projects'));
    } finally {
      setLoading(false);
    }
  }, [query, lang, pick, applyResponse]);

  useEffect(() => { void loadList(); }, [loadList]);

  useEffect(() => {
    const key = buildHeavyweightsCacheKey(query, lang);
    return subscribeSwrKey<HeavyweightsResponse>(key, (fresh) => {
      applyResponse(fresh);
      setLoading(false);
    });
  }, [query, lang, applyResponse]);

  useEffect(() => {
    if (!focusHandle) return;
    setSelectedKey(focusHandle.replace(/^@+/, '').toLowerCase());
    if (window.innerWidth < 1024) setMobileDrawerOpen(true);
    onFocusHandled?.();
  }, [focusHandle, onFocusHandled]);

  const selectedPreview = items.find((it) => (it.handle || it.id).toLowerCase() === (selectedKey || '').toLowerCase()) || null;

  useEffect(() => {
    if (!selectedKey || selectedPreview?.locked) { setDetail(null); return; }
    const targetHandle = selectedPreview?.handle || selectedKey;
    if (!targetHandle || targetHandle.startsWith('locked-')) { setDetail(null); return; }
    let cancelled = false;
    const cachedDetail = peekProjectDetailCache(targetHandle, lang);
    if (cachedDetail) { setDetail(cachedDetail); setDetailLoading(false); } else { setDetail(null); setDetailLoading(true); }
    fetchProjectDetail(targetHandle, lang)
      .then((d) => { if (!cancelled) setDetail(d); })
      .catch(() => { if (!cancelled && !cachedDetail) setDetail(null); })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedKey, selectedPreview?.handle, selectedPreview?.locked, lang]);

  useEffect(() => {
    if (!mobileDrawerOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setMobileDrawerOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mobileDrawerOpen]);

  const inboxMode: InboxMode = query.inbox_mode || 'pending';

  const handleInboxModeChange = (nextMode: InboxMode) => {
    writeInboxModePreference(nextMode);
    setQuery((prev) => ({ ...prev, inbox_mode: nextMode }));
  };

  const handleResetFilters = () => setQuery(buildInitialQuery('all', inboxMode));

  const handleInboxAction = useCallback((item: ProjectSummary, action: InboxAction) => {
    const handle = String(item.handle || '').replace(/^@+/, '').trim();
    if (!handle || item.locked) return;
    const snapItems = itemsRef.current;
    const snapCounts = countsRef.current;
    const snapSel = selectedKeyRef.current;
    const res = applyInboxActionOptimistic(snapItems, snapCounts, handle, action, inboxMode, snapSel);
    if (!res.changed) return;

    itemsRef.current = res.items;
    countsRef.current = res.counts;
    setItems(res.items);
    setInboxCounts(res.counts);
    if (res.nextSelectedKey !== undefined) setSelectedKey(res.nextSelectedKey);
    if (detail && detail.handle.toLowerCase() === handle.toLowerCase()) {
      const nextSt = action === 'seen' ? 'seen' : action === 'mute' ? 'muted' : 'unread';
      setDetail((prev) => (prev ? { ...prev, user_inbox_status: nextSt, has_material_update: false } : prev));
    }
    void postProjectInboxAction(handle, action);

    const undo = () => {
      itemsRef.current = snapItems;
      countsRef.current = snapCounts;
      setItems(snapItems);
      setInboxCounts(snapCounts);
      setSelectedKey(snapSel);
      void postProjectInboxAction(handle, 'unread');
    };

    if (action === 'seen') {
      onToast(pick(`已收起 ${item.display_name}`, `Marked ${item.display_name} seen`), 'info', {
        durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undo },
      });
    } else if (action === 'mute') {
      onToast(pick(`已永久忽略 ${item.display_name}`, `Muted ${item.display_name}`), 'info', {
        durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undo },
      });
    } else {
      onToast(pick(`已恢复 ${item.display_name} 到待看`, `Restored ${item.display_name}`), 'success');
    }
  }, [inboxMode, detail, onToast, pick]);

  const handleCollapseGroup = useCallback((handles: string[], groupLabel: string) => {
    if (handles.length === 0) return;
    const snapItems = itemsRef.current;
    const snapCounts = countsRef.current;
    const snapSel = selectedKeyRef.current;
    const res = applyInboxBatchOptimistic(snapItems, snapCounts, handles, 'seen', inboxMode, snapSel);
    if (res.updatedCount === 0) return;

    itemsRef.current = res.items;
    countsRef.current = res.counts;
    setItems(res.items);
    setInboxCounts(res.counts);
    if (res.nextSelectedKey !== undefined) setSelectedKey(res.nextSelectedKey);
    void postProjectInboxBatch(handles, 'seen');

    const undo = () => {
      itemsRef.current = snapItems;
      countsRef.current = snapCounts;
      setItems(snapItems);
      setInboxCounts(snapCounts);
      setSelectedKey(snapSel);
      void postProjectInboxBatch(handles, 'unread');
    };

    onToast(
      pick(`已收起「${groupLabel}」${res.updatedCount} 个项目`, `Marked ${res.updatedCount} projects in ${groupLabel} seen`),
      'info',
      { durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undo } },
    );
  }, [inboxMode, onToast, pick]);

  const updateItemState = (handle: string, nextState: UserProjectState) => {
    setItems((prev) =>
      prev.map((p) => (p.handle === handle ? { ...p, user_state: nextState } : p)).filter((p) => !p.user_state?.is_skipped),
    );
    setDetail((prev) => (prev && prev.handle === handle ? { ...prev, user_state: nextState } : prev));
  };

  const handleToggleTrack = async (item: ProjectSummary) => {
    if (!item.handle) return;
    const currentlyJoined = Boolean(
      item.user_state?.is_tracked ||
        (item.user_state?.action_status && ['joined', 'claimable', 'claimed'].includes(item.user_state.action_status)),
    );
    const nextTracked = !currentlyJoined;
    try {
      const nextState = await patchUserProjectState(item.handle, { is_tracked: nextTracked });
      updateItemState(item.handle, nextState);
      onTrackingDelta?.(nextTracked ? 1 : -1);
      onToast(nextTracked ? pick('已加入我的追踪', 'Added to Tracking') : pick('已取消追踪', 'Removed from Tracking'), 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('请先登录 Pro 使用追踪功能', 'Sign in to track'), 'error');
    }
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

  const inspectorProps = {
    preview: selectedPreview, detail, loading: detailLoading, isPro, isOwner, inboxMode,
    onToggleTrack: handleToggleTrack, onInboxAction: handleInboxAction, onStateUpdated: updateItemState,
    onProjectRemoved: handleProjectRemoved, onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth,
    onFocusHandle: (h: string) => setSelectedKey(h.replace(/^@+/, '').toLowerCase()), onToast,
  };

  return (
    <div data-testid="heavyweights-view" className="flex-1 min-h-0 flex overflow-hidden bg-[var(--surface)]">
      <div className="w-full lg:w-[60%] h-full min-h-0 flex flex-col border-r border-[var(--border-soft)] bg-[var(--surface)]">
        <HeavyweightsFilterBar
          query={query}
          inboxMode={inboxMode}
          inboxCounts={inboxCounts}
          chains={chains}
          fundingTierCounts={tierCounts}
          playCounts={playCounts}
          todayNewCount={todayNewCount}
          todayActiveCount={todayActiveCount}
          onChange={(patch) => setQuery((prev) => ({ ...prev, ...patch }))}
          onChangeInboxMode={handleInboxModeChange}
          onReset={handleResetFilters}
        />

        <HeavyweightsProjectList
          items={items}
          inboxMode={inboxMode}
          useTimeGroups={query.sort === 'latest'}
          loading={loading}
          loadError={loadError}
          selectedKey={selectedKey}
          isPro={isPro}
          onRetry={() => void loadList(true)}
          onReset={handleResetFilters}
          onViewSeen={() => handleInboxModeChange('seen')}
          onSelectRow={(item) => { setSelectedKey(item.handle || item.id); if (window.innerWidth < 1024) setMobileDrawerOpen(true); }}
          onToggleTrack={handleToggleTrack}
          onInboxAction={handleInboxAction}
          onCollapseGroup={handleCollapseGroup}
          onOpenUpgrade={onOpenUpgrade}
        />
      </div>

      <aside className="hidden lg:block lg:w-[40%] h-full min-h-0 overflow-hidden bg-[var(--surface)]">
        <ProjectInspector {...inspectorProps} />
      </aside>

      {mobileDrawerOpen && (
        <div data-testid="mobile-inspector-drawer" className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm" onMouseDown={(e) => { if (e.target === e.currentTarget) setMobileDrawerOpen(false); }}>
          <div className="w-full max-w-[540px] h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden">
            <ProjectInspector {...inspectorProps} isDrawer onCloseDrawer={() => setMobileDrawerOpen(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
