import { ArrowRight, Check, CheckCircle2, RefreshCw, Search } from 'lucide-react';
import {
  groupDiscoverItemsByCaptureTime,
  isLatestDiscoverySort,
} from '../lib/discover-inbox-helpers';
import { useI18n } from '../lib/i18n';
import type { DiscoverQuery, InboxAction, InboxMode, ProjectSummary } from '../types/api';
import { ProjectRow } from './ProjectRow';

interface DiscoverProjectListProps {
  query: DiscoverQuery;
  inboxMode?: InboxMode;
  items: ProjectSummary[];
  total: number;
  loading: boolean;
  transitionLoading?: boolean;
  loadError: string | null;
  loadingMore: boolean;
  selectedKey: string | null;
  viewedKeys: Set<string>;
  onRetry: () => void;
  onReset: () => void;
  onSearchInAll?: () => void;
  onViewSeen: () => void;
  onSelectRow: (item: ProjectSummary) => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  onCollapseGroup?: (handles: string[], groupLabel: string) => void;
  onLoadMore: () => void;
}

export function DiscoverProjectList({
  query,
  inboxMode = 'pending',
  items,
  total,
  loading,
  transitionLoading = false,
  loadError,
  loadingMore,
  selectedKey,
  viewedKeys,
  onRetry,
  onReset,
  onSearchInAll,
  onViewSeen,
  onSelectRow,
  onToggleTrack,
  onInboxAction,
  onCollapseGroup,
  onLoadMore,
}: DiscoverProjectListProps) {
  const { lang, pick } = useI18n();
  const useTimeGroups = isLatestDiscoverySort(query);
  const grouped = useTimeGroups ? groupDiscoverItemsByCaptureTime(items, Date.now(), lang) : null;
  const trimmedSearch = (query.q || '').trim();
  const isSelectedSearchEmpty = (query.v3Tab ?? 'selected') === 'selected' && Boolean(trimmedSearch);
  const showTransitionBar = transitionLoading && items.length > 0;

  const renderRow = (item: ProjectSummary) => {
    const key = item.handle || item.id;
    return (
      <ProjectRow
        key={key}
        item={item}
        poolMode={query.pool || 'selected'}
        subtab={query.subtab}
        inboxMode={inboxMode}
        selected={key.toLowerCase() === (selectedKey || '').toLowerCase()}
        viewed={viewedKeys.has(key.toLowerCase())}
        onSelect={() => onSelectRow(item)}
        onToggleTrack={onToggleTrack}
        onInboxAction={onInboxAction}
      />
    );
  };

  return (
    <div data-testid="discover-list" className="relative flex-1 min-h-0 overflow-y-auto">
      {showTransitionBar && (
        <div
          data-testid="discover-list-progress-bar"
          className="sticky top-0 z-20 w-full pointer-events-none"
        >
          <div className="h-[2px] w-full overflow-hidden bg-[var(--brand-soft)]">
            <div className="h-full w-2/5 bg-[var(--brand)] animate-pulse rounded-r-full" />
          </div>
          <div className="flex justify-center pt-1.5">
            <span
              data-testid="discover-list-updating-hint"
              className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border)] bg-[var(--surface-elev)]/95 px-2.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] shadow-[var(--shadow-sm)] backdrop-blur-sm"
            >
              <RefreshCw size={10.5} strokeWidth={1.8} className="animate-spin text-[var(--brand)]" />
              <span>{pick('更新列表中…', 'Updating list…')}</span>
            </span>
          </div>
        </div>
      )}

      <div className="sticky top-0 z-10 bg-[var(--surface)]/95 backdrop-blur-sm border-b border-[var(--border-soft)] border-l-[2.5px] border-l-transparent px-4 py-1.5 text-[11px] font-medium text-[var(--muted)] hidden lg:flex items-center justify-between gap-2 select-none">
        <span>{pick('项目 · 公链 · 时间与玩法', 'Project · Chain · Timing & Play')}</span>
        <span>{pick('独立信号 · 操作', 'Independent Signals · Actions')}</span>
      </div>

      {loading && items.length === 0 ? (
        <div className="p-12 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
          <RefreshCw size={13} strokeWidth={1.6} className="animate-spin" />
          <span>{pick('正在加载项目…', 'Loading projects…')}</span>
        </div>
      ) : loadError && items.length === 0 ? (
        <div className="p-12 text-center space-y-3">
          <div className="text-xs font-medium text-[var(--rose)]">{loadError}</div>
          <button
            type="button"
            onClick={onRetry}
            className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease active:scale-[0.98]"
          >
            <RefreshCw size={12} strokeWidth={1.6} />
            <span>{pick('重新加载', 'Retry')}</span>
          </button>
        </div>
      ) : items.length === 0 ? (
        <div data-testid={isSelectedSearchEmpty ? 'selected-search-empty' : 'inbox-zero-empty'} className="p-12 text-center space-y-3">
          {isSelectedSearchEmpty ? (
            <>
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--brand-soft)] text-[var(--brand)] mx-auto">
                <Search size={18} strokeWidth={1.85} />
              </div>
              <div className="text-sm font-semibold text-[var(--ink)]">
                {pick(`「精选早鸟」中未找到 “${trimmedSearch}”`, `No results for "${trimmedSearch}" in Early Gems`)}
              </div>
              <div className="text-xs text-[var(--muted)] max-w-sm mx-auto leading-relaxed">
                {pick(
                  '该项目可能尚未进入精选，可直接扩大到「全部」前台项目中搜索。',
                  'This project may not be in Early Gems yet. Search across all projects instead.',
                )}
              </div>
              <div className="flex items-center justify-center gap-2 flex-wrap pt-1">
                {onSearchInAll && (
                  <button
                    type="button"
                    data-testid="search-in-all-scope-btn"
                    onClick={onSearchInAll}
                    className="h-8 px-3.5 rounded-lg bg-[var(--brand)] text-white hover:opacity-95 text-xs font-semibold inline-flex items-center gap-1.5 shadow-[var(--shadow-sm)] ar-ease active:scale-[0.98]"
                  >
                    <span>{pick(`在「全部」中搜 “${trimmedSearch}”`, `Search "${trimmedSearch}" in All`)}</span>
                    <ArrowRight size={12.5} strokeWidth={2} />
                  </button>
                )}
                <button
                  type="button"
                  onClick={onReset}
                  className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease active:scale-[0.98]"
                >
                  {pick('清空筛选', 'Reset filters')}
                </button>
              </div>
            </>
          ) : inboxMode === 'pending' && !trimmedSearch ? (
            <>
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--green-soft)] text-[var(--green)] mx-auto">
                <CheckCircle2 size={20} strokeWidth={1.85} />
              </div>
              <div className="text-sm font-semibold text-[var(--ink)]">
                {pick('待看队列已清零', 'Inbox Zero — All caught up')}
              </div>
              <div className="text-xs text-[var(--muted)] max-w-sm mx-auto leading-relaxed">
                {pick(
                  '暂时没有未看或新异动项目，有新机会会自动浮现。',
                  'No unread or freshly updated projects right now. New opportunities surface automatically.',
                )}
              </div>
              <button
                type="button"
                data-testid="inbox-zero-view-seen-btn"
                onClick={onViewSeen}
                className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease active:scale-[0.98]"
              >
                {pick('查看已阅', 'View Seen')}
              </button>
            </>
          ) : (
            <>
              <div className="text-sm font-semibold text-[var(--ink)]">
                {trimmedSearch
                  ? pick(`未找到与 “${trimmedSearch}” 匹配的项目`, `No projects matching "${trimmedSearch}"`)
                  : inboxMode === 'muted'
                    ? pick('暂无已忽略项目', 'No muted projects')
                    : inboxMode === 'seen'
                      ? pick('暂无已阅项目', 'No seen projects')
                      : pick('暂无匹配项目', 'No matching projects')}
              </div>
              <button
                type="button"
                onClick={onReset}
                className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease active:scale-[0.98]"
              >
                {pick('重置筛选条件', 'Reset filters')}
              </button>
            </>
          )}
        </div>
      ) : (
        <div
          data-testid="discover-list-rows"
          data-transition-loading={showTransitionBar ? 'true' : 'false'}
          className={showTransitionBar || loading ? 'opacity-60 transition-opacity duration-150' : ''}
        >
          {grouped
            ? grouped.map((group) => {
                const groupHandles = group.items
                  .filter((it) => !it.locked && Boolean(it.handle))
                  .map((it) => it.handle);
                return (
                  <section key={group.key} data-testid={`capture-group-${group.key}`}>
                    <div
                      data-testid={`capture-group-header-${group.key}`}
                      className="flex items-center gap-2 px-3.5 sm:px-4 py-1.5 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/65 select-none"
                    >
                      <span
                        className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                          group.key === 'today'
                            ? 'bg-[var(--green)]'
                            : group.key === 'recent_3d'
                              ? 'bg-[var(--brand)]'
                              : 'bg-[var(--muted-2)]'
                        }`}
                      />
                      <span className="text-[11px] font-semibold tracking-[0.01em] text-[var(--ink-2)]">
                        {group.label}
                      </span>
                      <span className="text-[10.5px] font-semibold mono-num text-[var(--muted)]">
                        ({group.count})
                      </span>
                      <span className="flex-1 h-px bg-[var(--border-soft)]" />
                      {inboxMode === 'pending' && onCollapseGroup && groupHandles.length > 0 && (
                        <button
                          type="button"
                          data-testid={`capture-group-collapse-${group.key}`}
                          onClick={() => onCollapseGroup(groupHandles, group.label)}
                          className="h-6 px-2 rounded-md border border-transparent hover:border-[var(--border)] hover:bg-[var(--surface)] text-[11px] font-medium text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.97]"
                        >
                          <Check size={11} strokeWidth={2.2} />
                          <span>{pick('收起本组', 'Collapse group')}</span>
                        </button>
                      )}
                    </div>
                    {group.items.map(renderRow)}
                  </section>
                );
              })
            : items.map(renderRow)}

          {items.length < total && (
            <div className="py-4 text-center border-t border-[var(--border-soft)] bg-[var(--surface)]">
              <button
                type="button"
                data-testid="discover-load-more-btn"
                disabled={loadingMore}
                onClick={onLoadMore}
                className="h-8 px-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease active:scale-[0.98] disabled:opacity-50"
              >
                {loadingMore && <RefreshCw size={12} strokeWidth={1.6} className="animate-spin" />}
                <span className="mono-num">
                  {loadingMore ? pick('加载中…', 'Loading…') : pick(`加载更多（已显示 ${items.length} / ${total}）`, `Load More (${items.length} / ${total})`)}
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
