import { useEffect, useRef, useState } from 'react';
import { Check, SlidersHorizontal, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { InboxCounts, InboxMode } from '../types/api';
import type {
  HeavyweightSort,
  HeavyweightTimeWindow,
  HeavyweightsChainFacet,
  HeavyweightsFundingTierCounts,
  HeavyweightsQuery,
} from '../lib/api-heavyweights';
import { ChainOpportunityDropdown } from './ChainOpportunityDropdown';
import { HeavyweightsFilterPopoverBody } from './HeavyweightsFilterPopoverBody';
import { InboxModeSegmented } from './InboxModeSegmented';

interface HeavyweightsFilterBarProps {
  query: HeavyweightsQuery;
  inboxMode: InboxMode;
  inboxCounts?: InboxCounts;
  chains: HeavyweightsChainFacet[];
  fundingTierCounts?: HeavyweightsFundingTierCounts;
  playCounts?: Record<string, number>;
  todayNewCount?: number;
  todayActiveCount?: number;
  onChange: (patch: Partial<HeavyweightsQuery>) => void;
  onChangeInboxMode: (next: InboxMode) => void;
  onReset: () => void;
}

export function countHeavyweightsSubFilters(query: HeavyweightsQuery): number {
  return (
    (query.funding_tier && query.funding_tier !== 'all' ? 1 : 0) +
    (query.play_category && query.play_category !== 'all' ? 1 : 0) +
    (query.pulse_only ? 1 : 0) +
    (query.tracked_only ? 1 : 0)
  );
}

const SORT_OPTIONS: ReadonlyArray<{ id: HeavyweightSort; zh: string; en: string; tipZh: string; tipEn: string }> = [
  { id: 'recommended', zh: '推荐', en: 'Recommended', tipZh: '硬实力分 × 融资背书 × 聪明钱综合推荐', tipEn: 'Evergreen score × funding × smart backing' },
  { id: 'heating', zh: '升温', en: 'Heating', tipZh: '新阶段脉冲与近期关注度加速升温', tipEn: 'Stage pulses & surging smart momentum' },
  { id: 'latest', zh: '最新', en: 'Latest', tipZh: '按系统首次捕获时间倒序排列', tipEn: 'Newest captured funded projects first' },
];

const TIME_OPTIONS: ReadonlyArray<{ id: HeavyweightTimeWindow; zh: string; en: string }> = [
  { id: 'all', zh: '全部时间', en: 'All' },
  { id: '24h', zh: '今天', en: 'Today' },
  { id: '3d', zh: '近3天', en: '3d' },
  { id: '7d', zh: '近7天', en: '7d' },
];

export function HeavyweightsFilterBar({
  query,
  inboxMode,
  inboxCounts,
  chains,
  fundingTierCounts,
  playCounts,
  todayNewCount = 0,
  todayActiveCount = 0,
  onChange,
  onChangeInboxMode,
  onReset,
}: HeavyweightsFilterBarProps) {
  const { pick } = useI18n();
  const [popoverOpen, setPopoverOpen] = useState(false);
  const popRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!popoverOpen) return;
    const onDown = (e: MouseEvent) => {
      if (popRef.current && !popRef.current.contains(e.target as Node)) setPopoverOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [popoverOpen]);

  const activeSort: HeavyweightSort =
    query.sort === 'heating' || query.sort === 'latest' || query.sort === 'recommended'
      ? query.sort
      : 'recommended';
  const activeTime: HeavyweightTimeWindow = query.time_window || 'all';
  const preLaunchOnlyActive = Boolean(query.pre_launch_only);
  const popoverFilterCount = countHeavyweightsSubFilters(query);
  const hasAnyFilter =
    Boolean(query.chain && query.chain !== 'all') ||
    activeTime !== 'all' ||
    preLaunchOnlyActive ||
    popoverFilterCount > 0;

  return (
    <div data-testid="heavyweights-filter-bar" className="shrink-0 bg-[var(--surface)]">
      {/* Row 1: Unified 3-Way Sort + Inbox Zero + Pre-Launch Toggle | Chain Dropdown + Filter Popover */}
      <div className="border-b border-[var(--border-soft)] px-3.5 sm:px-5 py-2 flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 sm:gap-2 flex-wrap min-w-0">
          <div className="rounded-lg bg-[var(--surface-sub)] border border-[var(--border-soft)] p-0.5 max-w-full overflow-x-auto no-scrollbar inline-flex items-center gap-0.5">
            {SORT_OPTIONS.map((opt) => {
              const active = activeSort === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  title={pick(opt.tipZh, opt.tipEn)}
                  data-testid={`heavyweights-sort-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => onChange({ sort: opt.id })}
                  className={`h-7 px-2.5 rounded-md text-[12px] ar-ease active:scale-[0.98] whitespace-nowrap ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)] border border-[var(--border)]/70'
                      : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                  }`}
                >
                  {pick(opt.zh, opt.en)}
                </button>
              );
            })}
          </div>

          <InboxModeSegmented
            value={inboxMode}
            counts={inboxCounts}
            onChange={onChangeInboxMode}
            testIdPrefix="heavyweights-inbox-mode"
          />

          <button
            type="button"
            data-testid="heavyweights-pre-launch-only-pill"
            aria-pressed={preLaunchOnlyActive}
            onClick={() => onChange({ pre_launch_only: !preLaunchOnlyActive })}
            title={
              preLaunchOnlyActive
                ? pick('当前仅看未开盘项目，点击取消以查看全部', 'Showing pre-launch only; click to view all')
                : pick('点击仅看未开盘项目', 'Click to filter pre-launch projects only')
            }
            className={`h-8 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
              preLaunchOnlyActive
                ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)] font-semibold'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <span
              className={`h-3.5 w-3.5 rounded-[4px] border inline-flex items-center justify-center shrink-0 ar-ease ${
                preLaunchOnlyActive
                  ? 'border-[var(--green)] bg-[var(--green)] text-white'
                  : 'border-[var(--border)] bg-[var(--surface-sub)]'
              }`}
            >
              {preLaunchOnlyActive && <Check size={9.5} strokeWidth={2.75} />}
            </span>
            <span>{pick('仅看未开盘', 'Pre-Launch')}</span>
          </button>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <ChainOpportunityDropdown
            activeChain={query.chain}
            chains={chains}
            onSelectChain={(slug) => onChange({ chain: slug })}
            testId="heavyweights-chain-select"
          />

          <div className="relative shrink-0" ref={popRef}>
            <button
              type="button"
              data-testid="heavyweights-filter-more-btn"
              onClick={() => setPopoverOpen((v) => !v)}
              className={`h-8 px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
                popoverFilterCount > 0 || popoverOpen
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
                  : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
              }`}
            >
              <SlidersHorizontal size={12.5} strokeWidth={1.65} />
              <span>{pick('管理筛选', 'Filters')}</span>
              {popoverFilterCount > 0 && (
                <span
                  data-testid="heavyweights-filter-badge"
                  className="rounded-full bg-[var(--brand)] text-white px-1.5 py-0 text-[10.5px] font-semibold mono-num"
                >
                  {popoverFilterCount}
                </span>
              )}
            </button>

            {popoverOpen && (
              <div
                data-testid="heavyweights-filter-popover"
                className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:right-0 mt-1.5 sm:w-[348px] max-h-[76vh] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-4 shadow-[var(--shadow-lg)] z-40 space-y-3.5"
              >
                <HeavyweightsFilterPopoverBody
                  query={query}
                  fundingTierCounts={fundingTierCounts}
                  playCounts={playCounts}
                  hasAnyFilter={hasAnyFilter}
                  onChange={onChange}
                  onReset={onReset}
                  onClose={() => setPopoverOpen(false)}
                />
              </div>
            )}
          </div>

          {hasAnyFilter && (
            <button
              type="button"
              data-testid="heavyweights-clear-filters-btn"
              onClick={onReset}
              title={pick('清空全部筛选', 'Reset filters')}
              aria-label={pick('清空全部筛选', 'Reset filters')}
              className="h-8 w-8 shrink-0 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease active:scale-[0.98]"
            >
              <X size={13} strokeWidth={1.65} />
            </button>
          )}
        </div>
      </div>

      {/* Row 2: Unified Time Window Pills + Lightweight Today Freshness Counters */}
      <div
        data-testid="heavyweights-time-brief-bar"
        className="border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45"
      >
        <div className="flex items-center justify-between gap-2 px-3.5 sm:px-5 py-1.5 overflow-x-auto no-scrollbar">
          <div data-testid="heavyweights-timeframe-bar" className="inline-flex items-center gap-1 shrink-0">
            {TIME_OPTIONS.map((opt) => {
              const active = activeTime === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`heavyweights-timeframe-${opt.id}`}
                  aria-pressed={active}
                  onClick={() => onChange({ time_window: opt.id })}
                  className={`h-6 px-2 rounded-md text-[11.5px] whitespace-nowrap ar-ease active:scale-[0.98] ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold border border-[var(--border)] shadow-[var(--shadow-sm)]'
                      : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
                  }`}
                >
                  {pick(opt.zh, opt.en)}
                </button>
              );
            })}
          </div>

          <div className="inline-flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="heavyweights-today-new-pill"
              aria-pressed={activeTime === '24h'}
              onClick={() => onChange({ time_window: activeTime === '24h' ? 'all' : '24h' })}
              className={`h-6 inline-flex items-center gap-1 rounded-md border px-2 text-[11px] font-medium whitespace-nowrap ar-ease active:scale-[0.98] ${
                activeTime === '24h'
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                  : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${todayNewCount > 0 ? 'bg-[var(--green)]' : 'bg-[var(--muted-2)]'}`} />
              <span>{pick('今日新增', 'New Today')}</span>
              <span className="mono-num font-semibold">{todayNewCount}</span>
            </button>

            <span
              data-testid="heavyweights-today-active-pill"
              className="h-6 inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2 text-[11px] font-medium text-[var(--ink-2)] whitespace-nowrap"
            >
              <span>{pick('今日有动态', 'Active Today')}</span>
              <span className="mono-num font-semibold">{todayActiveCount}</span>
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
