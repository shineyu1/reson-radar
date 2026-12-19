import { Check, CheckCircle2, RefreshCw } from 'lucide-react';
import { groupDiscoverItemsByCaptureTime } from '../lib/discover-inbox-helpers';
import { useI18n } from '../lib/i18n';
import type { InboxAction, InboxMode, ProjectSummary } from '../types/api';
import { HeavyweightProjectRow } from './HeavyweightProjectRow';

interface HeavyweightsProjectListProps {
  items: ProjectSummary[];
  inboxMode: InboxMode;
  useTimeGroups: boolean;
  loading: boolean;
  loadError: string | null;
  selectedKey: string | null;
  isPro: boolean;
  onRetry: () => void;
  onReset: () => void;
  onViewSeen: () => void;
  onSelectRow: (item: ProjectSummary) => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction: (item: ProjectSummary, action: InboxAction) => void;
  onCollapseGroup: (handles: string[], groupLabel: string) => void;
  onOpenUpgrade: () => void;
}

export function HeavyweightsProjectList({
  items,
  inboxMode,
  useTimeGroups,
  loading,
  loadError,
  selectedKey,
  isPro,
  onRetry,
  onReset,
  onViewSeen,
  onSelectRow,
  onToggleTrack,
  onInboxAction,
  onCollapseGroup,
  onOpenUpgrade,
}: HeavyweightsProjectListProps) {
  const { lang, pick } = useI18n();
  const grouped = useTimeGroups ? groupDiscoverItemsByCaptureTime(items, Date.now(), lang) : null;

  const renderRow = (item: ProjectSummary) => {
    const key = item.handle || item.id;
    return (
      <HeavyweightProjectRow
        key={key}
        item={item}
        inboxMode={inboxMode}
        selected={key.toLowerCase() === (selectedKey || '').toLowerCase()}
        isPro={isPro}
        onSelect={() => onSelectRow(item)}
        onToggleTrack={onToggleTrack}
        onInboxAction={onInboxAction}
        onOpenUpgrade={onOpenUpgrade}
      />
    );
  };

  return (
    <div data-testid="heavyweights-list" className="flex-1 min-h-0 overflow-y-auto">
      <div className="sticky top-0 z-10 bg-[var(--surface)]/95 backdrop-blur-sm border-b border-[var(--border-soft)] border-l-[2.5px] border-l-transparent px-4 py-2 text-[11.5px] font-medium text-[var(--muted)] hidden lg:flex items-center gap-2 select-none">
        <div className="flex-1 min-w-0">{pick('项目与融资亮点', 'Project & Funding')}</div>
        <span className="xl:w-[84px] shrink-0 text-right whitespace-nowrap">{pick('生态', 'Chain')}</span>
        <span className="w-[68px] shrink-0 text-right whitespace-nowrap">{pick('实力/共振', 'Score')}</span>
        <span className="w-[116px] shrink-0 text-right whitespace-nowrap">{pick('操作', 'Action')}</span>
      </div>

      {loading && items.length === 0 ? (
        <div className="p-12 text-center text-xs text-[var(--muted)] flex items-center justify-center gap-2">
          <RefreshCw size={13} strokeWidth={1.6} className="animate-spin" />
          <span>{pick('正在加载融资项目…', 'Loading funded projects…')}</span>
        </div>
      ) : loadError && items.length === 0 ? (
        <div className="p-12 text-center space-y-3">
          <div className="text-xs font-medium text-[var(--rose)]">{loadError}</div>
          <button
            type="button"
            onClick={onRetry}
            className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
          >
            <RefreshCw size={12} strokeWidth={1.6} />
            <span>{pick('重新加载', 'Retry')}</span>
          </button>
        </div>
      ) : items.length === 0 ? (
        <div data-testid="inbox-zero-empty" className="p-12 text-center space-y-3">
          {inboxMode === 'pending' ? (
            <>
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-full bg-[var(--green-soft)] text-[var(--green)] mx-auto">
                <CheckCircle2 size={20} strokeWidth={1.85} />
              </div>
              <div className="text-sm font-semibold text-[var(--ink)]">
                {pick('待看队列已清零', 'Inbox Zero — All caught up')}
              </div>
              <div className="text-xs text-[var(--muted)] max-w-sm mx-auto leading-relaxed">
                {pick('暂时没有未看或新异动的融资项目，有新进展会自动浮现。', 'No unread funded projects right now.')}
              </div>
              <button
                type="button"
                data-testid="inbox-zero-view-seen-btn"
                onClick={onViewSeen}
                className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease"
              >
                {pick('查看已阅', 'View Seen')}
              </button>
            </>
          ) : (
            <>
              <div className="text-sm font-semibold text-[var(--ink)]">
                {inboxMode === 'muted'
                  ? pick('暂无已忽略融资项目', 'No muted funded projects')
                  : inboxMode === 'seen'
                    ? pick('暂无已阅融资项目', 'No seen funded projects')
                    : pick('当前筛选条件下暂无匹配的融资项目', 'No matching funded projects')}
              </div>
              <button
                type="button"
                onClick={onReset}
                className="h-8 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease"
              >
                {pick('重置筛选条件', 'Reset filters')}
              </button>
            </>
          )}
        </div>
      ) : (
        <div className={loading ? 'opacity-65 transition-opacity duration-150' : ''}>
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
                      {inboxMode === 'pending' && groupHandles.length > 0 && (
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
        </div>
      )}
    </div>
  );
}
