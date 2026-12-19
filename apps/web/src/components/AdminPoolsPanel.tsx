import { useCallback, useEffect, useMemo, useState } from 'react';
import { Archive, ArrowUpRight, Eye, Loader2, RefreshCw, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { fetchAdminPoolProjects, rescueAdminPoolProject } from '../lib/admin-api';
import { fetchProjectDetail, patchUserProjectState } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { normalizeUserSearchQuery } from '../lib/search-query';
import type { DigestCounts, ProjectDetail, ProjectSummary, UserProjectState } from '../types/api';
import { ProjectInspector } from './ProjectInspector';
import { ProjectRow } from './ProjectRow';
import {
  extractInterceptionInfo,
  interceptionBadgeClass,
  matchesReasonFilter,
  REASON_FILTERS,
  type ReasonFilterId,
} from './admin-pools-helpers';

interface AdminPoolsPanelProps {
  adminToken?: string;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onFocusHandle?: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function AdminPoolsPanel({
  adminToken,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onFocusHandle,
  onToast,
}: AdminPoolsPanelProps) {
  const { lang, pick } = useI18n();
  const [pool, setPool] = useState<'observation' | 'parked' | 'removed_7d'>('removed_7d');
  const [chain, setChain] = useState('all');
  const [sort, setSort] = useState<'score' | 'latest'>('latest');
  const [reasonFilter, setReasonFilter] = useState<ReasonFilterId>('all');
  const [searchInput, setSearchInput] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [items, setItems] = useState<ProjectSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [chains, setChains] = useState<Array<{ slug: string; name: string; count: number }>>([]);
  const [digestCounts, setDigestCounts] = useState<DigestCounts | undefined>();
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [rescuingHandle, setRescuingHandle] = useState<string | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminPoolProjects(
        pool,
        { chain, q: searchTerm, sort, limit: 40, offset: 0, lang },
        adminToken
      );
      setItems(res.items);
      setTotal(res.total);
      setChains(res.chains);
      if (res.digest_counts) setDigestCounts(res.digest_counts);
      setSelectedKey((prev) => {
        if (prev && res.items.some((it) => (it.handle || it.id).toLowerCase() === prev.toLowerCase())) {
          return prev;
        }
        return res.items[0] ? (res.items[0].handle || res.items[0].id) : null;
      });
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('加载项目池失败', 'Failed to load pool'), 'error');
    } finally {
      setLoading(false);
    }
  }, [pool, chain, searchTerm, sort, lang, adminToken, onToast, pick]);

  useEffect(() => { void loadList(); }, [loadList]);

  const visibleItems = useMemo(() => {
    if (reasonFilter === 'all') return items;
    return items.filter((it) => matchesReasonFilter(it, reasonFilter));
  }, [items, reasonFilter]);

  const handleLoadMore = async () => {
    if (loadingMore || items.length >= total) return;
    setLoadingMore(true);
    try {
      const res = await fetchAdminPoolProjects(
        pool,
        { chain, q: searchTerm, sort, limit: 40, offset: items.length, lang },
        adminToken
      );
      setItems((prev) => {
        const seen = new Set(prev.map((x) => (x.handle || x.id).toLowerCase()));
        return [...prev, ...res.items.filter((x) => !seen.has((x.handle || x.id).toLowerCase()))];
      });
      setTotal(res.total);
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('加载更多失败', 'Load more failed'), 'error');
    } finally {
      setLoadingMore(false);
    }
  };

  const handleRescue = async (target: ProjectSummary) => {
    if (!target.handle || rescuingHandle) return;
    setRescuingHandle(target.handle);
    try {
      await rescueAdminPoolProject(target.handle, adminToken);
      const clean = target.handle.toLowerCase();
      setItems((prev) => {
        const next = prev.filter((it) => (it.handle || '').toLowerCase() !== clean);
        setSelectedKey((cur) => (cur && cur.toLowerCase() === clean ? next[0]?.handle || next[0]?.id || null : cur));
        return next;
      });
      setTotal((t) => Math.max(0, t - 1));
      onToast(`已将 @${target.handle} 捞回「项目精选」`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '捞回精选失败', 'error');
    } finally {
      setRescuingHandle(null);
    }
  };

  const selectedPreview =
    visibleItems.find((it) => (it.handle || it.id).toLowerCase() === (selectedKey || '').toLowerCase()) ||
    items.find((it) => (it.handle || it.id).toLowerCase() === (selectedKey || '').toLowerCase()) ||
    null;

  useEffect(() => {
    if (!selectedKey) { setDetail(null); return; }
    const targetHandle = selectedPreview?.handle || selectedKey;
    let cancelled = false;
    setDetailLoading(true);
    fetchProjectDetail(targetHandle, lang)
      .then((res) => { if (!cancelled) setDetail(res); })
      .catch(() => { if (!cancelled) setDetail(null); })
      .finally(() => { if (!cancelled) setDetailLoading(false); });
    return () => { cancelled = true; };
  }, [selectedKey, selectedPreview?.handle, lang]);

  const handleStateUpdated = (handle: string, nextState: UserProjectState) => {
    setItems((prev) => prev.map((it) => (it.handle === handle ? { ...it, user_state: nextState } : it)));
    setDetail((prev) => (prev && prev.handle === handle ? { ...prev, user_state: nextState } : prev));
  };

  const handleToggleTrack = async (target: ProjectSummary) => {
    if (!target.handle) return;
    const nextTracked = !target.user_state?.is_tracked;
    try {
      const next = await patchUserProjectState(target.handle, {
        is_tracked: nextTracked,
        action_status: nextTracked ? target.user_state?.action_status || 'watching' : undefined,
      });
      handleStateUpdated(target.handle, next);
      onToast(nextTracked ? `已追踪 @${target.handle}` : `已取消追踪 @${target.handle}`, 'success');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '更新追踪状态失败', 'error');
    }
  };

  const handleToggleSkip = async (target: ProjectSummary) => {
    if (!target.handle) return;
    const nextSkipped = !target.user_state?.is_skipped;
    try {
      const next = await patchUserProjectState(target.handle, { is_skipped: nextSkipped });
      handleStateUpdated(target.handle, next);
      onToast(nextSkipped ? `已略过 @${target.handle}` : `已恢复 @${target.handle}`, 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : '操作失败', 'error');
    }
  };

  return (
    <div data-testid="admin-pools-panel" className="h-full min-h-0 flex overflow-hidden">
      <div className="w-full lg:w-[54%] xl:w-[56%] h-full min-h-0 flex flex-col border-r border-[var(--border)] bg-[var(--surface)]">
        <div className="shrink-0 border-b border-[var(--border)] px-3 py-2.5 space-y-2 bg-[var(--surface-sub)]/45">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] p-0.5 gap-0.5">
              <button
                type="button"
                data-testid="admin-pool-removed_7d"
                onClick={() => { setPool('removed_7d'); setChain('all'); setReasonFilter('all'); }}
                className={`h-7 px-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1 transition-colors ${
                  pool === 'removed_7d' ? 'bg-[var(--ink)] text-[var(--surface)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Trash2 size={12} />
                <span>近7天移出</span>
                {digestCounts?.removed_7d_count != null && <span className="mono-num opacity-80">({digestCounts.removed_7d_count})</span>}
              </button>
              <button
                type="button"
                data-testid="admin-pool-observation"
                onClick={() => { setPool('observation'); setChain('all'); setReasonFilter('all'); }}
                className={`h-7 px-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1 transition-colors ${
                  pool === 'observation' ? 'bg-[var(--ink)] text-[var(--surface)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Eye size={12} />
                <span>待观察</span>
                {digestCounts?.observation_count != null && <span className="mono-num opacity-80">({digestCounts.observation_count})</span>}
              </button>
              <button
                type="button"
                data-testid="admin-pool-parked"
                onClick={() => { setPool('parked'); setChain('all'); setReasonFilter('all'); }}
                className={`h-7 px-2.5 rounded-md text-xs font-bold inline-flex items-center gap-1 transition-colors ${
                  pool === 'parked' ? 'bg-[var(--ink)] text-[var(--surface)] shadow-sm' : 'text-[var(--muted)] hover:text-[var(--ink)]'
                }`}
              >
                <Archive size={12} />
                <span>潜伏种子库</span>
                {digestCounts?.parked_count != null && <span className="mono-num opacity-80">({digestCounts.parked_count})</span>}
              </button>
            </div>

            <span className="text-[11px] text-[var(--muted)]">
              前置拦截死因透视 · 共 <strong className="mono-num text-[var(--ink)]">{total}</strong> 个
            </span>
          </div>

          {/* Quick Reason Filter Pills */}
          <div className="flex items-center gap-1.5 flex-wrap">
            {REASON_FILTERS.map((rf) => {
              const active = reasonFilter === rf.id;
              return (
                <button
                  key={rf.id}
                  type="button"
                  data-testid={`admin-reason-filter-${rf.id}`}
                  onClick={() => setReasonFilter(rf.id)}
                  className={`h-6 px-2 rounded-md text-[11px] font-medium border ar-ease ${
                    active
                      ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                      : 'border-[var(--border-soft)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  {rf.label}
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = normalizeUserSearchQuery(searchInput);
                setSearchTerm(parsed.explicitHandle ? parsed.extractedHandle : parsed.normalizedQuery || parsed.rawTrimmed);
              }}
              className="flex-1 min-w-[160px] flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 h-7"
            >
              <Search size={12} className="text-[var(--muted)] shrink-0" />
              <input
                type="text"
                value={searchInput}
                onChange={(e) => {
                  setSearchInput(e.target.value);
                  if (!e.target.value.trim()) setSearchTerm('');
                }}
                placeholder="搜索项目名、@handle 或拦截关键词…"
                className="flex-1 min-w-0 bg-transparent text-xs text-[var(--ink)] focus:outline-none"
              />
            </form>

            <select
              value={chain}
              onChange={(e) => setChain(e.target.value)}
              className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]"
            >
              <option value="all">全部公链</option>
              {chains.map((c) => <option key={c.slug} value={c.slug}>{c.name} ({c.count})</option>)}
            </select>

            <select
              value={sort}
              onChange={(e) => setSort(e.target.value as 'score' | 'latest')}
              className="h-7 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-xs text-[var(--ink-2)]"
            >
              <option value="latest">按最新拦截</option>
              <option value="score">按综合分</option>
            </select>

            <button
              type="button"
              onClick={() => void loadList()}
              className="h-7 w-7 rounded-md border border-[var(--border)] bg-[var(--surface)] inline-flex items-center justify-center text-[var(--ink-2)] hover:bg-[var(--hover)]"
              title="刷新"
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--border-soft)]">
          {loading ? (
            <div className="p-8 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
              <RefreshCw size={13} className="animate-spin" />
              <span>正在加载站长审阅池…</span>
            </div>
          ) : visibleItems.length === 0 ? (
            <div className="p-8 text-center text-xs text-[var(--muted)]">当前筛选条件下暂无项目</div>
          ) : (
            <>
              {visibleItems.map((item) => {
                const key = item.handle || item.id;
                const interception = extractInterceptionInfo(item);
                const isRescuing = rescuingHandle === item.handle;
                return (
                  <div key={key} className="group">
                    <ProjectRow
                      item={item}
                      poolMode={pool}
                      selected={key.toLowerCase() === (selectedKey || '').toLowerCase()}
                      onSelect={() => setSelectedKey(key)}
                      onToggleTrack={handleToggleTrack}
                      onToggleSkip={handleToggleSkip}
                    />
                    <div
                      data-testid="admin-pool-reason"
                      data-rejection-category={interception.category}
                      className="px-4 py-2 bg-[var(--surface-sub)]/65 border-t border-[var(--border-soft)]/70 flex items-center justify-between gap-2.5"
                    >
                      <div className="min-w-0 flex items-center gap-1.5 text-[11.5px] text-[var(--ink-2)]">
                        <ShieldAlert size={12.5} className="text-[var(--amber-ink)] shrink-0" />
                        <span
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none whitespace-nowrap ${interceptionBadgeClass(interception.category)}`}
                        >
                          {interception.categoryLabelZh}
                        </span>
                        <span className="truncate" title={interception.subtitleText}>{interception.subtitleText}</span>
                      </div>
                      {item.handle && (
                        <button
                          type="button"
                          disabled={isRescuing}
                          data-testid="admin-pool-rescue-btn"
                          onClick={(e) => { e.stopPropagation(); void handleRescue(item); }}
                          className="shrink-0 h-6 px-2.5 rounded-md border border-[var(--green-border)] bg-[var(--green-soft)] hover:bg-[var(--green)] hover:text-white text-[11px] font-semibold text-[var(--green)] inline-flex items-center gap-1 ar-ease disabled:opacity-50"
                        >
                          {isRescuing ? <Loader2 size={10.5} className="animate-spin" /> : <ArrowUpRight size={11} />}
                          <span>捞回精选</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
              {items.length < total && (
                <div className="p-3 text-center bg-[var(--surface-sub)]/40">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                    className="h-8 px-4 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-semibold text-[var(--ink)] inline-flex items-center gap-1.5 disabled:opacity-50"
                  >
                    {loadingMore && <RefreshCw size={12} className="animate-spin" />}
                    <span>加载更多（已显示 {items.length} / {total}）</span>
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      <aside className="hidden lg:block flex-1 h-full min-h-0 overflow-hidden">
        <ProjectInspector
          preview={selectedPreview}
          detail={detail}
          loading={detailLoading}
          isPro
          isOwner
          onToggleTrack={handleToggleTrack}
          onStateUpdated={handleStateUpdated}
          onProjectRemoved={(handle) => {
            const clean = handle.replace(/^@+/, '').toLowerCase();
            setItems((prev) => {
              const next = prev.filter((p) => (p.handle || '').toLowerCase() !== clean);
              setSelectedKey((cur) => (cur && cur.toLowerCase() === clean ? next[0]?.handle || next[0]?.id || null : cur));
              return next;
            });
            setDetail((prev) => (prev && (prev.handle || '').toLowerCase() === clean ? null : prev));
          }}
          onOpenSharePoster={(it) => onOpenSharePoster?.(it)}
          onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
          onOpenUpgrade={() => {}}
          onOpenAuth={() => {}}
          onFocusHandle={onFocusHandle}
          onToast={onToast}
        />
      </aside>
    </div>
  );
}
