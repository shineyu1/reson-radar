import { RefreshCw, Zap } from 'lucide-react';
import type { LaunchpadMainTab, LaunchpadSummaryStats } from '../../types/launchpad';

export interface LaunchpadSummaryHeaderProps {
  activeTab: LaunchpadMainTab;
  summary: LaunchpadSummaryStats;
  loading: boolean;
  onTabChange: (tab: LaunchpadMainTab) => void;
  onRefresh: () => void;
}

export function LaunchpadSummaryHeader({
  activeTab,
  summary,
  loading,
  onTabChange,
  onRefresh,
}: LaunchpadSummaryHeaderProps) {
  const totalCount = summary.total_launchpads || 69;
  const events7dCount = summary.events_7d_count || 0;

  return (
    <header
      data-testid="launchpad-summary-header"
      className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2.5"
    >
      {/* Left: Clean Brand Title + Unified 2-Tab Switcher (动态流 | 监控名单) */}
      <div className="flex flex-wrap items-center gap-2.5 sm:gap-4 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
            <Zap size={14} strokeWidth={2.1} />
          </span>
          <h1 className="text-[15.5px] sm:text-[16.5px] font-bold tracking-[-0.02em] text-[var(--ink)] whitespace-nowrap">
            发射台动态
          </h1>
          <span
            title="头部/关注发射台新模式、预告、规则迁移与 1 秒官网探针实时巡检"
            className="hidden md:inline-flex items-center gap-1 rounded-full border border-[var(--green-border)] bg-[var(--green-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--green)]"
          >
            <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)] animate-pulse" />
            实时巡检
          </span>
        </div>

        <div
          role="tablist"
          aria-label="发射台视图切换"
          data-testid="launchpad-main-tabs"
          className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'events'}
            data-testid="launchpad-main-tab-events"
            onClick={() => onTabChange('events')}
            className={`h-7 px-2.5 sm:px-3 rounded-lg text-[12.5px] inline-flex items-center gap-1.5 whitespace-nowrap ar-ease ${
              activeTab === 'events'
                ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <span>⚡ 新模式动态</span>
            <span
              data-testid="launchpad-tab-events-badge"
              className={`rounded-md px-1.5 py-0.5 text-[10.5px] leading-none mono-num ${
                activeTab === 'events'
                  ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                  : 'bg-[var(--surface)]/80 text-[var(--muted)]'
              }`}
            >
              {events7dCount}
            </span>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'directory'}
            data-testid="launchpad-main-tab-directory"
            onClick={() => onTabChange('directory')}
            className={`h-7 px-2.5 sm:px-3 rounded-lg text-[12.5px] inline-flex items-center gap-1.5 whitespace-nowrap ar-ease ${
              activeTab === 'directory'
                ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <span>监控名单 ({totalCount})</span>
          </button>
        </div>
      </div>

      {/* Right: Compact Refresh Trigger */}
      <button
        type="button"
        data-testid="launchpad-refresh-btn"
        onClick={onRefresh}
        disabled={loading}
        className="h-7.5 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 active:scale-[0.98] disabled:opacity-60 ar-ease shrink-0"
      >
        <RefreshCw size={12.5} className={loading ? 'animate-spin text-[var(--brand)]' : 'text-[var(--muted)]'} />
        <span className="hidden sm:inline">刷新</span>
      </button>
    </header>
  );
}
