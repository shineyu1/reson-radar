import { RotateCcw, Search, X } from 'lucide-react';
import type {
  LaunchpadDaysFilter,
  LaunchpadReadFilter,
  LaunchpadWorkbenchResponse,
} from '../../types/launchpad-workbench';

export interface LaunchpadWorkbenchFilterBarProps {
  chain: string;
  days: LaunchpadDaysFilter;
  readState: LaunchpadReadFilter;
  q: string;
  total: number;
  chainFacets: LaunchpadWorkbenchResponse['chain_facets'];
  onChainChange: (chain: string) => void;
  onDaysChange: (days: LaunchpadDaysFilter) => void;
  onReadStateChange: (readState: LaunchpadReadFilter) => void;
  onQueryChange: (q: string) => void;
  onReset: () => void;
}

const DAYS_OPTS: Array<{ value: LaunchpadDaysFilter; label: string }> = [
  { value: 'all', label: '全部时间' },
  { value: '1', label: '24h' },
  { value: '7', label: '7天' },
  { value: '14', label: '14天' },
];

const READ_OPTS: Array<{ value: LaunchpadReadFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'unread', label: '未阅' },
  { value: 'seen', label: '已阅' },
];

export function LaunchpadWorkbenchFilterBar({
  chain,
  days,
  readState,
  q,
  total,
  chainFacets,
  onChainChange,
  onDaysChange,
  onReadStateChange,
  onQueryChange,
  onReset,
}: LaunchpadWorkbenchFilterBarProps) {
  const hasFilters = chain !== 'all' || days !== 'all' || readState !== 'all' || q.trim().length > 0;

  return (
    <div
      data-testid="launchpad-workbench-filter-bar"
      className="sticky top-0 z-10 border-b border-[var(--border-soft)] bg-[var(--surface)]/95 backdrop-blur-sm px-3.5 sm:px-5 py-2 flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
        {/* Chain Select */}
        <select
          aria-label="按公链筛选"
          data-testid="launchpad-filter-chain"
          value={chain}
          onChange={(e) => onChainChange(e.target.value)}
          className="h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] font-medium text-[var(--ink-2)] focus:outline-none focus:border-[var(--brand-border)] max-w-[144px] truncate"
        >
          <option value="all">全部公链</option>
          {chainFacets.map((f) => (
            <option key={f.slug} value={f.slug}>
              {f.label} ({f.count})
            </option>
          ))}
        </select>

        {/* Time Window */}
        <div
          role="group"
          aria-label="时间范围"
          data-testid="launchpad-filter-days"
          className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5"
        >
          {DAYS_OPTS.map((opt) => {
            const active = days === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`launchpad-filter-days-${opt.value}`}
                onClick={() => onDaysChange(opt.value)}
                className={`h-6 px-2 rounded-md text-[11.5px] whitespace-nowrap ar-ease ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>

        {/* Read State */}
        <div
          role="group"
          aria-label="已阅状态"
          data-testid="launchpad-filter-read"
          className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5"
        >
          {READ_OPTS.map((opt) => {
            const active = readState === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                aria-pressed={active}
                data-testid={`launchpad-filter-read-${opt.value}`}
                onClick={() => onReadStateChange(opt.value)}
                className={`h-6 px-2 rounded-md text-[11.5px] whitespace-nowrap ar-ease ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Search + Total + Reset */}
      <div className="flex items-center gap-2 min-w-0">
        <div className="relative">
          <Search size={12.5} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
          <input
            type="text"
            value={q}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder="搜索台名 / @账号 / 别名"
            data-testid="launchpad-filter-search"
            className="h-7 w-[170px] sm:w-[200px] pl-7 pr-6 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand-border)]"
          />
          {q && (
            <button
              type="button"
              aria-label="清空搜索"
              onClick={() => onQueryChange('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <span data-testid="launchpad-filter-total" className="text-[11.5px] text-[var(--muted)] mono-num whitespace-nowrap">
          共 <strong className="text-[var(--ink)]">{total}</strong> 个
        </span>

        {hasFilters && (
          <button
            type="button"
            data-testid="launchpad-filter-reset"
            onClick={onReset}
            className="h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[11.5px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 whitespace-nowrap"
          >
            <RotateCcw size={11} />
            <span>重置</span>
          </button>
        )}
      </div>
    </div>
  );
}
