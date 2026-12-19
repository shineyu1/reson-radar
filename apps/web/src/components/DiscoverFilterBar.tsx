import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownUp, Check, ChevronDown, Search, SlidersHorizontal, Sparkles, Unlock, X } from 'lucide-react';
import {
  buildV3ActiveFilterChips,
  countV3MoreFilters,
  V3_SORT_OPTIONS,
  type V3ActiveFilterChip,
  type V3DiscoverFilterState,
} from '../lib/v3-discover-state';
import { useI18n } from '../lib/i18n';
import type {
  InboxCounts, InboxMode, V3DiscoverCountsContract, V3DiscoverSort,
  V3FirstObservedDays, V3LaunchTimingStatus, V3RatingFilter, V3RiskFilter, V3SignalSourceFilter,
} from '../types/api';
import { ChainOpportunityDropdown } from './ChainOpportunityDropdown';
import { DiscoverFilterPopoverBody } from './DiscoverFilterPopoverBody';
import { InboxModeSegmented } from './InboxModeSegmented';

export interface DiscoverFilterBarProps {
  state: V3DiscoverFilterState;
  inboxCounts?: InboxCounts;
  scopeCounts?: V3DiscoverCountsContract['scope_counts'];
  stageCounts?: V3DiscoverCountsContract['stage_counts'];
  accessCounts?: V3DiscoverCountsContract['access_counts'];
  chains: Array<{ slug: string; name: string; count: number }>;
  onChangeSearch: (q: string) => void;
  onToggleSelectedOnly: () => void;
  onTogglePublicAccess: () => void;
  onToggleIncludeUnknown: () => void;
  onToggleChain: (slug: string) => void;
  onClearChains: () => void;
  onJumpChainProjects: (slug: string) => void;
  onJumpChainLaunchpads: (slug: string) => void;
  onToggleStage: (stage: V3LaunchTimingStatus) => void;
  onChangeInboxMode: (next: InboxMode) => void;
  onChangeSort: (sort: V3DiscoverSort) => void;
  onToggleMechanism: () => void;
  onToggleEarlyMeme: () => void;
  onToggleHasFunding: () => void;
  onToggleSignalSource: (src: V3SignalSourceFilter) => void;
  onToggleRating: (r: V3RatingFilter) => void;
  onToggleRisk: (risk: V3RiskFilter) => void;
  onSelectObservedDays: (days: V3FirstObservedDays | null) => void;
  onRemoveChip: (chip: V3ActiveFilterChip) => void;
  onClearFilters: () => void;
}

export function DiscoverFilterBar({
  state, inboxCounts, scopeCounts, accessCounts, chains,
  onChangeSearch, onToggleSelectedOnly, onTogglePublicAccess, onToggleIncludeUnknown,
  onToggleChain, onClearChains, onJumpChainProjects, onJumpChainLaunchpads,
  onChangeInboxMode, onChangeSort,
  onToggleMechanism, onToggleEarlyMeme, onToggleHasFunding,
  onToggleSignalSource, onToggleRating, onToggleRisk, onSelectObservedDays,
  onRemoveChip, onClearFilters,
}: DiscoverFilterBarProps) {
  const { pick } = useI18n();
  const [sortOpen, setSortOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const sortRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!sortOpen && !moreOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (sortOpen && sortRef.current && !sortRef.current.contains(target)) setSortOpen(false);
      if (moreOpen && moreRef.current && !moreRef.current.contains(target)) setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [sortOpen, moreOpen]);

  const chainNameMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of chains) map.set(c.slug.toLowerCase(), c.name);
    return map;
  }, [chains]);

  const activeChips = useMemo(
    () => buildV3ActiveFilterChips(state, pick, chainNameMap),
    [state, pick, chainNameMap],
  );
  const moreCount = countV3MoreFilters(state);
  const currentSortOpt = V3_SORT_OPTIONS.find((o) => o.id === state.sort) ?? V3_SORT_OPTIONS[0]!;

  return (
    <div
      data-testid="discover-filter-bar"
      className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)]"
    >
      {/* Row 2: Search + Multi-Chain Radar + Stage + Inbox Mode + Sort + More Filters */}
      <div
        data-testid="discover-filter-row"
        className="px-2.5 sm:px-3 py-2 flex items-center gap-1 flex-wrap"
      >
        {/* Search box */}
        <div className="relative flex-1 min-w-[116px] w-32 xl:w-36 max-w-[164px] 2xl:max-w-[200px]">
          <Search
            size={13}
            strokeWidth={1.75}
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]"
          />
          <input
            type="text"
            value={state.q}
            onChange={(e) => onChangeSearch(e.target.value)}
            data-testid="discover-search-input"
            placeholder={pick('搜索项目名 / @账号', 'Search name / @handle')}
            aria-label={pick('搜索项目名或账号', 'Search project name or handle')}
            className="w-full h-8 pl-8 pr-6 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)]/65 focus:bg-[var(--surface)] focus:border-[var(--brand-border)] focus:outline-none text-xs text-[var(--ink)] placeholder:text-[var(--muted-2)] ar-ease"
          />
          {state.q && (
            <button
              type="button"
              onClick={() => onChangeSearch('')}
              aria-label={pick('清除搜索词', 'Clear search')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 h-5 w-5 rounded text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center"
            >
              <X size={11.5} />
            </button>
          )}
        </div>

        {/* Orthogonal Curated Toggle (replaces conflicting Row 1 scope pill) */}
        <button
          type="button"
          data-testid="filter-selected-toggle"
          aria-pressed={state.scope === 'selected'}
          onClick={onToggleSelectedOnly}
          className={`h-8 px-2 rounded-lg border text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
            state.scope === 'selected'
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
              : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
          }`}
        >
          <Sparkles size={11.5} strokeWidth={1.85} className="shrink-0" />
          <span>{pick('只看精选', 'Curated')}</span>
          {typeof scopeCounts?.selected === 'number' && (
            <span className="mono-num text-[10.5px] opacity-80">{scopeCounts.selected}</span>
          )}
        </button>

        {/* Orthogonal Public-Access Quick Toggle */}
        <button
          type="button"
          data-testid="filter-public-access-toggle"
          aria-pressed={state.publicAccessOnly}
          onClick={onTogglePublicAccess}
          className={`h-8 px-2 rounded-lg border text-xs inline-flex items-center gap-1 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
            state.publicAccessOnly
              ? 'border-[var(--green)]/50 bg-[var(--green-soft)] text-[var(--green)] font-semibold'
              : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
          }`}
        >
          <Unlock size={11.5} strokeWidth={1.85} className="shrink-0" />
          <span>{pick('公开可参与', 'Public Open')}</span>
        </button>

        {/* Multi-select Chain Dropdown with Chain Radar */}
        <ChainOpportunityDropdown
          selectedChains={state.chains}
          chains={chains}
          onSelectChain={onToggleChain}
          onToggleChain={onToggleChain}
          onClearChains={onClearChains}
          onJumpChainProjects={onJumpChainProjects}
          onJumpChainLaunchpads={onJumpChainLaunchpads}
        />

        {/* Reading status: Pending / All / Seen / Muted */}
        <InboxModeSegmented value={state.inboxMode} counts={inboxCounts} onChange={onChangeInboxMode} />

        {/* Sort Selector */}
        <div className="relative shrink-0" ref={sortRef}>
          <button
            type="button"
            data-testid="filter-sort-btn"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((v) => !v)}
            className="h-8 px-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98]"
          >
            <ArrowDownUp size={12} strokeWidth={1.7} className="text-[var(--muted)] shrink-0" />
            <span>{pick(currentSortOpt.labelZh, currentSortOpt.labelEn)}</span>
            <ChevronDown size={12} strokeWidth={1.7} className={`shrink-0 opacity-75 ar-ease ${sortOpen ? 'rotate-180' : ''}`} />
          </button>

          {sortOpen && (
            <div
              data-testid="filter-sort-popover"
              className="absolute right-0 mt-1.5 w-48 rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-1.5 shadow-[var(--shadow-lg)] z-40 space-y-0.5"
            >
              {V3_SORT_OPTIONS.map((opt) => {
                const active = state.sort === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    data-testid={`filter-sort-${opt.id}`}
                    onClick={() => {
                      onChangeSort(opt.id);
                      setSortOpen(false);
                    }}
                    className={`w-full h-8 px-2.5 rounded-lg text-xs flex items-center justify-between gap-2 ar-ease ${
                      active
                        ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                        : 'text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
                    }`}
                  >
                    <span className="truncate">{pick(opt.labelZh, opt.labelEn)}</span>
                    {active && <Check size={12} strokeWidth={2.2} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* More Filters Popover */}
        <div className="relative shrink-0" ref={moreRef}>
          <button
            type="button"
            data-testid="filter-more-btn"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className={`h-8 px-1.5 rounded-lg border text-xs inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98] ${
              moreCount > 0 || moreOpen
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <SlidersHorizontal size={12.5} strokeWidth={1.65} />
            <span>{pick('更多筛选', 'More')}</span>
            {moreCount > 0 && (
              <span
                data-testid="filter-more-count"
                className="rounded-full bg-[var(--brand)] text-white px-1.5 py-0 text-[10.5px] font-semibold mono-num"
              >
                {moreCount}
              </span>
            )}
          </button>

          {moreOpen && (
            <div
              data-testid="filter-more-popover"
              className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:right-0 mt-1.5 sm:w-[360px] max-h-[76vh] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-4 shadow-[var(--shadow-lg)] z-40"
            >
              <DiscoverFilterPopoverBody
                state={state}
                hasAnyFilter={activeChips.length > 0}
                onToggleMechanism={onToggleMechanism}
                onToggleEarlyMeme={onToggleEarlyMeme}
                onToggleHasFunding={onToggleHasFunding}
                onToggleSignalSource={onToggleSignalSource}
                onToggleRating={onToggleRating}
                onToggleRisk={onToggleRisk}
                onSelectObservedDays={onSelectObservedDays}
                onClearFilters={onClearFilters}
                onClose={() => setMoreOpen(false)}
              />
            </div>
          )}
        </div>
      </div>

      {/* Unknown-access transparency notice when Public-Access filter is active */}
      {state.publicAccessOnly && (accessCounts?.unknown ?? 0) > 0 && (
        <div
          data-testid="public-access-unknown-notice"
          className="px-3.5 sm:px-5 pb-1.5 flex items-center justify-between gap-2 flex-wrap text-[11px] text-[var(--muted)]"
        >
          <span>
            {state.includeUnknownAccess
              ? pick(`已包含 ${accessCounts?.unknown ?? 0} 个尚未公布参与规则的早期项目`, `Including ${accessCounts?.unknown ?? 0} early projects with unannounced rules`)
              : pick(`当前仅看已确认公开可参与（另有 ${accessCounts?.unknown ?? 0} 个早期项目未公布规则）`, `Showing confirmed public-open only (${accessCounts?.unknown ?? 0} early projects have unannounced rules)`)}
          </span>
          <button
            type="button"
            data-testid="filter-include-unknown-toggle"
            onClick={onToggleIncludeUnknown}
            className="text-[11px] font-semibold text-[var(--brand)] hover:underline whitespace-nowrap"
          >
            {state.includeUnknownAccess ? pick('仅看已确认公开', 'Confirmed public only') : pick('同时包含未公布', 'Include unannounced')}
          </button>
        </div>
      )}

      {/* Always-visible Active Filter Chips Bar */}
      {activeChips.length > 0 && (
        <div
          data-testid="active-filter-chips-bar"
          className="px-3.5 sm:px-5 pb-2 pt-0.5 flex items-center gap-1.5 flex-wrap"
        >
          {activeChips.map((chip) => (
            <span key={chip.id} data-testid={`active-chip-${chip.id}`} className="inline-flex items-center gap-1 h-6 pl-2 pr-1 rounded-full border border-[var(--brand-border)]/70 bg-[var(--brand-soft)]/70 text-[11px] font-medium text-[var(--brand)]">
              <span className="truncate max-w-[150px]">{chip.label}</span>
              <button type="button" data-testid={`remove-chip-${chip.id}`} onClick={() => onRemoveChip(chip)} aria-label={`${pick('移除', 'Remove')} ${chip.label}`} className="h-4 w-4 rounded-full hover:bg-[var(--brand)]/15 inline-flex items-center justify-center ar-ease">
                <X size={10} strokeWidth={2.2} />
              </button>
            </span>
          ))}
          <button type="button" data-testid="clear-all-filters-btn" onClick={onClearFilters} className="h-6 px-2 rounded-full text-[11px] font-medium text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center gap-1 ar-ease">
            <span>{pick('清空筛选', 'Clear filters')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
