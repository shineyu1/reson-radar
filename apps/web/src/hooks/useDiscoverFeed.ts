import { useCallback, useEffect, useRef, useState } from 'react';
import { buildDiscoverCacheKey, fetchDiscoverProjects, peekDiscoverCache } from '../lib/api';
import { subscribeSwrKey } from '../lib/api-swr-cache';
import { fetchOfficialIcmProjects, peekOfficialIcmCache } from '../lib/api-wave19';
import { postProjectInboxAction, postProjectInboxBatch } from '../lib/inbox-v22-api';
import {
  applyInboxActionOptimistic,
  applyInboxBatchOptimistic,
  deriveFallbackInboxCounts,
} from '../lib/inbox-v22-helpers';
import type { ToastPushFn } from '../components/Toast';
import type {
  DigestCounts,
  DiscoverMorningBrief,
  DiscoverQuery,
  DiscoverQuickViewCounts,
  DiscoverResponse,
  InboxAction,
  InboxCounts,
  InboxMode,
  LangCode,
  ProjectSummary,
  SectorFacetItem,
  V3DiscoverCountsContract,
} from '../types/api';

interface UseDiscoverFeedOpts {
  query: DiscoverQuery;
  lang: LangCode;
  selectedKey: string | null;
  pinnedFocusRef: React.MutableRefObject<string | null>;
  setSelectedKey: React.Dispatch<React.SetStateAction<string | null>>;
  onToast: ToastPushFn;
  pick: (zh: string, en: string) => string;
}

function resolveInboxCounts(res?: DiscoverResponse): InboxCounts | undefined {
  if (!res) return undefined;
  if (res.inbox_counts) return res.inbox_counts;
  return deriveFallbackInboxCounts(res.items, res.total);
}

const TRANSITION_LOADING_DELAY_MS = 120;

export function useDiscoverFeed({
  query,
  lang,
  selectedKey,
  pinnedFocusRef,
  setSelectedKey,
  onToast,
  pick,
}: UseDiscoverFeedOpts) {
  const initialCached = query.subtab === 'icm' ? peekOfficialIcmCache(query, lang) : peekDiscoverCache(query, lang);

  const [items, setItems] = useState<ProjectSummary[]>(() => initialCached?.items ?? []);
  const [total, setTotal] = useState<number>(() => initialCached?.total ?? 0);
  const [inboxCounts, setInboxCounts] = useState<InboxCounts | undefined>(() => resolveInboxCounts(initialCached));
  const [loadingMore, setLoadingMore] = useState(false);
  const [chains, setChains] = useState<Array<{ slug: string; name: string; count: number }>>(
    () => initialCached?.chains ?? [],
  );
  const [counts, setCounts] = useState<{ urgent48h: number; early1k: number; skipped: number } | undefined>(() =>
    initialCached?.counts
      ? { urgent48h: initialCached.counts.urgent48h, early1k: initialCached.counts.early1k, skipped: initialCached.counts.skipped }
      : undefined,
  );
  const [digestCounts, setDigestCounts] = useState<DigestCounts | undefined>(() => initialCached?.digest_counts);
  const [morningBrief, setMorningBrief] = useState<DiscoverMorningBrief | null>(() => initialCached?.morning_brief ?? null);
  const [sectorFacets, setSectorFacets] = useState<SectorFacetItem[]>(() => initialCached?.sector_facets ?? []);
  const [quickViewCounts, setQuickViewCounts] = useState<DiscoverQuickViewCounts | undefined>(
    () => initialCached?.quick_view_counts,
  );
  const [scopeCounts, setScopeCounts] = useState<V3DiscoverCountsContract['scope_counts'] | undefined>(
    () => initialCached?.scope_counts,
  );
  const [categoryCounts, setCategoryCounts] = useState<V3DiscoverCountsContract['category_counts'] | undefined>(
    () => initialCached?.category_counts,
  );
  const [stageCounts, setStageCounts] = useState<V3DiscoverCountsContract['stage_counts'] | undefined>(
    () => initialCached?.stage_counts,
  );
  const [accessCounts, setAccessCounts] = useState<V3DiscoverCountsContract['access_counts'] | undefined>(
    () => initialCached?.access_counts,
  );
  const [loading, setLoading] = useState<boolean>(() => !initialCached);
  const [transitionLoading, setTransitionLoading] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const reqSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const transitionTimerRef = useRef<number | null>(null);
  const activeKeyRef = useRef<string>(buildDiscoverCacheKey(query, lang));
  const itemsRef = useRef<ProjectSummary[]>(items);
  const countsRef = useRef<InboxCounts | undefined>(inboxCounts);
  const selectedKeyRef = useRef<string | null>(selectedKey);
  activeKeyRef.current = buildDiscoverCacheKey(query, lang);
  itemsRef.current = items;
  countsRef.current = inboxCounts;
  selectedKeyRef.current = selectedKey;

  const clearTransitionTimer = useCallback(() => {
    if (transitionTimerRef.current !== null) {
      window.clearTimeout(transitionTimerRef.current);
      transitionTimerRef.current = null;
    }
  }, []);

  const applyListResult = useCallback(
    (res: DiscoverResponse) => {
      const nextCounts = resolveInboxCounts(res);
      itemsRef.current = res.items;
      countsRef.current = nextCounts;
      setItems(res.items);
      setTotal(res.total);
      setInboxCounts(nextCounts);
      setChains(res.chains);
      if (res.counts) {
        setCounts({
          urgent48h: res.counts.urgent48h,
          early1k: res.counts.early1k,
          skipped: res.counts.skipped,
        });
      }
      if (res.digest_counts) setDigestCounts(res.digest_counts);
      if (res.morning_brief !== undefined) setMorningBrief(res.morning_brief ?? null);
      if (Array.isArray(res.sector_facets)) setSectorFacets(res.sector_facets);
      if (res.quick_view_counts) setQuickViewCounts(res.quick_view_counts);
      if (res.scope_counts) setScopeCounts(res.scope_counts);
      if (res.category_counts) setCategoryCounts(res.category_counts);
      if (res.stage_counts) setStageCounts(res.stage_counts);
      if (res.access_counts) setAccessCounts(res.access_counts);
      setSelectedKey((prev) => {
        if (pinnedFocusRef.current) return pinnedFocusRef.current;
        if (prev && res.items.some((it) => (it.handle || it.id).toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        return res.items[0] ? res.items[0].handle || res.items[0].id : null;
      });
    },
    [pinnedFocusRef, setSelectedKey],
  );

  useEffect(() => {
    if (initialCached?.items?.length) {
      setSelectedKey((prev) => {
        if (pinnedFocusRef.current) return pinnedFocusRef.current;
        if (prev && initialCached.items.some((it) => (it.handle || it.id).toLowerCase() === prev.toLowerCase())) return prev;
        return initialCached.items[0]?.handle || initialCached.items[0]?.id || null;
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadList = useCallback(
    async (forceFresh = false) => {
      abortRef.current?.abort();
      clearTransitionTimer();
      const ctrl = new AbortController();
      abortRef.current = ctrl;
      const seq = ++reqSeqRef.current;

      const cached = !forceFresh
        ? (query.subtab === 'icm' ? peekOfficialIcmCache(query, lang) : peekDiscoverCache(query, lang))
        : undefined;
      if (cached) {
        applyListResult(cached);
        setLoadError(null);
        setLoading(false);
        setTransitionLoading(false);
        const bgFetch = query.subtab === 'icm'
          ? fetchOfficialIcmProjects(query, lang, ctrl.signal)
          : fetchDiscoverProjects(query, lang, ctrl.signal);
        void bgFetch.then((fresh) => {
          if (ctrl.signal.aborted || seq !== reqSeqRef.current) return;
          if (fresh !== cached) applyListResult(fresh);
        }).catch(() => { /* keep cached data */ });
        return;
      }

      const hasExistingItems = itemsRef.current.length > 0;
      if (hasExistingItems) {
        setTransitionLoading(false);
        transitionTimerRef.current = window.setTimeout(() => {
          if (!ctrl.signal.aborted && seq === reqSeqRef.current) {
            setTransitionLoading(true);
          }
        }, TRANSITION_LOADING_DELAY_MS);
      } else {
        setLoading(true);
        setTransitionLoading(false);
      }
      setLoadError(null);
      try {
        const res = query.subtab === 'icm'
          ? await fetchOfficialIcmProjects(query, lang, ctrl.signal)
          : await fetchDiscoverProjects(query, lang, ctrl.signal);
        if (ctrl.signal.aborted || seq !== reqSeqRef.current) return;
        applyListResult(res);
      } catch (err) {
        if (ctrl.signal.aborted || seq !== reqSeqRef.current) return;
        const msg = err instanceof Error ? err.message : pick('加载机会流失败', 'Failed to load feed');
        setLoadError(msg);
        onToast(msg, 'error');
      } finally {
        clearTransitionTimer();
        if (!ctrl.signal.aborted && seq === reqSeqRef.current) {
          setLoading(false);
          setTransitionLoading(false);
        }
      }
    },
    [query, lang, applyListResult, clearTransitionTimer, onToast, pick],
  );

  useEffect(() => {
    void loadList();
    return () => {
      abortRef.current?.abort();
      clearTransitionTimer();
    };
  }, [loadList, clearTransitionTimer]);

  useEffect(() => {
    if (query.subtab === 'icm') return;
    const key = buildDiscoverCacheKey(query, lang);
    return subscribeSwrKey<DiscoverResponse>(key, (fresh) => {
      if (activeKeyRef.current !== key) return;
      clearTransitionTimer();
      applyListResult(fresh);
      setLoading(false);
      setTransitionLoading(false);
    });
  }, [query, lang, applyListResult, clearTransitionTimer]);

  const inboxMode: InboxMode = query.inboxMode || 'pending';

  const performInboxAction = useCallback(
    (item: ProjectSummary, action: InboxAction) => {
      const handle = String(item.handle || '').replace(/^@+/, '').trim();
      if (!handle || item.locked) return;
      const snapshotItems = itemsRef.current;
      const snapshotCounts = countsRef.current;
      const snapshotSelected = selectedKeyRef.current;

      const res = applyInboxActionOptimistic(
        snapshotItems,
        snapshotCounts,
        handle,
        action,
        inboxMode,
        snapshotSelected,
      );
      if (!res.changed) return;

      itemsRef.current = res.items;
      countsRef.current = res.counts;
      setItems(res.items);
      setInboxCounts(res.counts);
      if (res.removed) setTotal((t) => Math.max(0, t - 1));
      if (res.nextSelectedKey !== undefined) setSelectedKey(res.nextSelectedKey);

      void postProjectInboxAction(handle, action);

      const undoAction = () => {
        itemsRef.current = snapshotItems;
        countsRef.current = snapshotCounts;
        setItems(snapshotItems);
        setInboxCounts(snapshotCounts);
        if (res.removed) setTotal((t) => t + 1);
        setSelectedKey(snapshotSelected);
        void postProjectInboxAction(handle, 'unread');
      };

      if (action === 'seen') {
        onToast(
          pick(`已收起 ${item.display_name}`, `Marked ${item.display_name} seen`),
          'info',
          { durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undoAction } },
        );
      } else if (action === 'mute') {
        onToast(
          pick(`已永久忽略 ${item.display_name}`, `Muted ${item.display_name}`),
          'info',
          { durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undoAction } },
        );
      } else {
        onToast(pick(`已恢复 ${item.display_name} 到待看`, `Restored ${item.display_name} to pending`), 'success');
      }
    },
    [inboxMode, onToast, pick, setSelectedKey],
  );

  const performInboxBatch = useCallback(
    (handles: string[], action: InboxAction, groupLabel?: string) => {
      if (handles.length === 0) return;
      const snapshotItems = itemsRef.current;
      const snapshotCounts = countsRef.current;
      const snapshotSelected = selectedKeyRef.current;

      const res = applyInboxBatchOptimistic(
        snapshotItems,
        snapshotCounts,
        handles,
        action,
        inboxMode,
        snapshotSelected,
      );
      if (res.updatedCount === 0) return;

      itemsRef.current = res.items;
      countsRef.current = res.counts;
      setItems(res.items);
      setInboxCounts(res.counts);
      if (inboxMode === 'pending') setTotal((t) => Math.max(0, t - res.updatedCount));
      if (res.nextSelectedKey !== undefined) setSelectedKey(res.nextSelectedKey);

      void postProjectInboxBatch(handles, action);

      const undoBatch = () => {
        itemsRef.current = snapshotItems;
        countsRef.current = snapshotCounts;
        setItems(snapshotItems);
        setInboxCounts(snapshotCounts);
        if (inboxMode === 'pending') setTotal((t) => t + res.updatedCount);
        setSelectedKey(snapshotSelected);
        void postProjectInboxBatch(handles, 'unread');
      };

      const prefix = groupLabel ? `${groupLabel} ` : '';
      onToast(
        pick(`已收起 ${prefix}${res.updatedCount} 个项目`, `Collapsed ${res.updatedCount} projects`),
        'info',
        { durationMs: 4000, action: { label: pick('撤回', 'Undo'), onClick: undoBatch } },
      );
    },
    [inboxMode, onToast, pick, setSelectedKey],
  );

  const handleLoadMore = async () => {
    if (loadingMore || items.length >= total) return;
    const seq = reqSeqRef.current;
    setLoadingMore(true);
    try {
      const nextQuery = { ...query, offset: items.length, limit: 40 };
      const res = query.subtab === 'icm'
        ? await fetchOfficialIcmProjects(nextQuery, lang)
        : await fetchDiscoverProjects(nextQuery, lang);
      if (seq !== reqSeqRef.current) return;
      setTotal(res.total);
      setItems((prev) => {
        const seen = new Set(prev.map((p) => (p.handle || p.id).toLowerCase()));
        const next = res.items.filter((p) => !seen.has((p.handle || p.id).toLowerCase()));
        return [...prev, ...next];
      });
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      onToast(err instanceof Error ? err.message : pick('加载更多失败', 'Failed to load more'), 'error');
    } finally {
      if (seq === reqSeqRef.current) setLoadingMore(false);
    }
  };

  return {
    items,
    setItems,
    total,
    inboxCounts,
    loading,
    transitionLoading,
    loadError,
    loadingMore,
    chains,
    counts,
    digestCounts,
    morningBrief,
    sectorFacets,
    quickViewCounts,
    scopeCounts,
    categoryCounts,
    stageCounts,
    accessCounts,
    loadList,
    handleLoadMore,
    performInboxAction,
    performInboxBatch,
  };
}
