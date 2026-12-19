import { CheckCheck, Download } from 'lucide-react';
import { useI18n } from '../lib/i18n';

export type TrackingFocusFilter = 'fresh' | 'deadline' | 'alert';
export type TrackingSortMode = 'heating' | 'latest_signal' | 'deadline' | 'grade';

interface TrackingFilterToolbarProps {
  totalCount: number;
  focusFilter: TrackingFocusFilter | null;
  focusCounts: { fresh: number; deadline: number; alert: number };
  sortMode: TrackingSortMode;
  markingAllRead: boolean;
  onChangeFocus: (next: TrackingFocusFilter | null) => void;
  onChangeSort: (next: TrackingSortMode) => void;
  onMarkAllRead: () => void;
  onExportMd: () => void;
}

export function TrackingFilterToolbar({
  totalCount,
  focusFilter,
  focusCounts,
  sortMode,
  markingAllRead,
  onChangeFocus,
  onChangeSort,
  onMarkAllRead,
  onExportMd,
}: TrackingFilterToolbarProps) {
  const { pick } = useI18n();
  const toggleFocus = (f: TrackingFocusFilter) => onChangeFocus(focusFilter === f ? null : f);

  return (
    <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 space-y-2">
      {/* Row 1: Full-width Filter Pills (zero clipping) */}
      <div className="ar-sunken flex items-center gap-0.5 w-full overflow-x-auto no-scrollbar">
        <button
          type="button"
          data-testid="tracking-filter-all"
          onClick={() => onChangeFocus(null)}
          className={`flex-1 h-6 px-2 rounded text-2xs whitespace-nowrap ar-ease ${
            focusFilter === null
              ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-sm'
              : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
        >
          {pick('全部', 'All')} <span className="mono-num opacity-80">{totalCount}</span>
        </button>
        <button
          type="button"
          data-testid="tracking-focus-fresh"
          onClick={() => toggleFocus('fresh')}
          className={`flex-1 h-6 px-2 rounded text-2xs whitespace-nowrap ar-ease ${
            focusFilter === 'fresh'
              ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-sm'
              : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
        >
          {pick('24h异动', '24h')} {focusCounts.fresh > 0 && <span className="mono-num opacity-80">{focusCounts.fresh}</span>}
        </button>
        <button
          type="button"
          data-testid="tracking-focus-deadline"
          onClick={() => toggleFocus('deadline')}
          className={`flex-1 h-6 px-2 rounded text-2xs whitespace-nowrap ar-ease ${
            focusFilter === 'deadline'
              ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-sm'
              : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
        >
          {pick('临近截止', 'DDL')} {focusCounts.deadline > 0 && <span className="mono-num opacity-80">{focusCounts.deadline}</span>}
        </button>
        <button
          type="button"
          data-testid="tracking-focus-alert"
          onClick={() => toggleFocus('alert')}
          className={`flex-1 h-6 px-2 rounded text-2xs whitespace-nowrap ar-ease ${
            focusFilter === 'alert'
              ? 'bg-[var(--rose-soft)] font-semibold text-[var(--rose)]'
              : focusCounts.alert > 0
                ? 'font-medium text-[var(--rose)] hover:bg-[var(--rose-soft)]'
                : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
        >
          {pick('风险', 'Risk')} {focusCounts.alert > 0 && <span className="mono-num">{focusCounts.alert}</span>}
        </button>
      </div>

      {/* Row 2: Sort + Mark-All-Read + Export */}
      <div className="flex items-center justify-between gap-2">
        <select
          aria-label={pick('排序方式', 'Sort')}
          data-testid="tracking-sort-select"
          value={sortMode}
          onChange={(e) => onChangeSort(e.target.value as TrackingSortMode)}
          className="h-6 rounded border border-[var(--border)] bg-[var(--bg)] px-2 text-2xs font-medium text-[var(--ink-2)] focus:outline-none focus:border-[var(--brand)]"
        >
          <option value="heating">{pick('升温优先', 'Heating')}</option>
          <option value="latest_signal">{pick('最新动态', 'Latest')}</option>
          <option value="deadline">{pick('截止时间', 'Deadline')}</option>
          <option value="grade">{pick('综合评级', 'Grade')}</option>
        </select>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="tracking-mark-all-read-btn"
            disabled={markingAllRead || totalCount === 0}
            onClick={onMarkAllRead}
            title={pick('全部标为已读', 'Mark all read')}
            className="h-6 px-2 rounded border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--hover)] text-2xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1 whitespace-nowrap ar-ease disabled:opacity-45"
          >
            <CheckCheck size={10.5} />
            <span>{pick('全部已读', 'Read all')}</span>
          </button>
          <button
            type="button"
            data-testid="export-md-btn"
            onClick={onExportMd}
            title={pick('导出追踪清单', 'Export Watchlist')}
            className="h-6 px-2 rounded border border-[var(--border)] bg-[var(--bg)] hover:bg-[var(--hover)] text-2xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1 whitespace-nowrap ar-ease"
          >
            <Download size={10} />
            <span>{pick('导出', 'Export')}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
