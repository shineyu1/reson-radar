import { ChainIcon } from '../ChainIcon';
import type { LaunchpadChainFacet } from '../../types/launchpad';

export interface LaunchpadChainFilterBarProps {
  chainFacets: LaunchpadChainFacet[];
  selectedChain: string;
  totalCount: number;
  onSelectChain: (chain: string) => void;
}

export function LaunchpadChainFilterBar({
  chainFacets,
  selectedChain,
  totalCount,
  onSelectChain,
}: LaunchpadChainFilterBarProps) {
  return (
    <div
      role="tablist"
      aria-label="按公链筛选发射台"
      data-testid="launchpad-chain-tabs"
      className="flex items-center gap-1.5 overflow-x-auto pb-1 -mx-1 px-1"
    >
      <button
        type="button"
        role="tab"
        aria-selected={selectedChain === 'all'}
        data-testid="launchpad-chain-tab-all"
        onClick={() => onSelectChain('all')}
        className={`h-8 px-2.5 rounded-xl border text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease ${
          selectedChain === 'all'
            ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
            : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
        }`}
      >
        <span>全部</span>
        <span className="rounded-md bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10.5px] leading-none mono-num text-[var(--muted)]">
          {totalCount}
        </span>
      </button>

      {chainFacets.map((facet) => {
        const active = selectedChain === facet.slug;
        return (
          <button
            key={facet.slug}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`launchpad-chain-tab-${facet.slug}`}
            onClick={() => onSelectChain(facet.slug)}
            className={`h-8 px-2.5 rounded-xl border text-[12px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease ${
              active
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
            }`}
          >
            <ChainIcon slug={facet.slug} name={facet.label} size={14} />
            <span>{facet.label}</span>
            <span className="rounded-md bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10.5px] leading-none mono-num text-[var(--muted)]">
              {facet.count}
            </span>
            {facet.events_7d_count > 0 && (
              <span
                title={`近 7 日 ${facet.events_7d_count} 条新模式异动`}
                className="h-1.5 w-1.5 rounded-full bg-[var(--green)]"
              />
            )}
          </button>
        );
      })}
    </div>
  );
}
