import { useEffect, useMemo, useState } from 'react';
import {
  fetchChainOpportunities,
  peekChainOpportunities,
  type ChainOpportunityItem,
} from '../lib/chain-opportunities-api';
import {
  formatSignalLampBadge,
  formatSignalLampChainName,
  formatSignalLampTooltip,
  getSignalLampToneMeta,
  isSignalLampChainActive,
  resolveChainFilterSlug,
  selectVisibleSignalLampChains,
  toggleSignalLampChain,
} from '../lib/chain-signal-lamp-helpers';

export interface ChainSignalLampStripProps {
  activeChain?: string | null;
  onSelectChain: (nextChain: string) => void;
  /** Optional externally supplied list (skips internal fetch when provided). */
  chains?: readonly ChainOpportunityItem[] | null;
  className?: string;
  testId?: string;
}

const DEFAULT_QUERY = { tier: 'all' as const, minScore: 0, limit: 10 };

/**
 * Ultra-light single-row "🔥 新链信号灯" capsule strip.
 * - Renders `null` (0 height) when there are no hot/warm chains or on any fetch failure.
 * - Single horizontal scrollable row, refined day/night palette, 375px mobile friendly.
 * - Click a capsule to filter by that chain; click again to clear back to "全部公链".
 */
export function ChainSignalLampStrip({
  activeChain,
  onSelectChain,
  chains: externalChains,
  className = '',
  testId = 'chain-signal-lamp-strip',
}: ChainSignalLampStripProps) {
  const hasExternal = externalChains !== undefined;
  const [fetchedChains, setFetchedChains] = useState<ChainOpportunityItem[]>(
    () => peekChainOpportunities(DEFAULT_QUERY)?.chains ?? [],
  );

  useEffect(() => {
    if (hasExternal) return;
    let cancelled = false;
    fetchChainOpportunities(DEFAULT_QUERY).then((res) => {
      if (!cancelled) setFetchedChains(res.chains);
    });
    return () => {
      cancelled = true;
    };
  }, [hasExternal]);

  const visibleChains = useMemo(
    () => selectVisibleSignalLampChains(hasExternal ? externalChains : fetchedChains),
    [hasExternal, externalChains, fetchedChains],
  );

  if (visibleChains.length === 0) return null;

  return (
    <div
      data-testid={testId}
      role="region"
      aria-label="新链信号灯"
      className={`shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)]/95 px-3.5 sm:px-5 py-1.5 flex items-center gap-2 overflow-x-auto no-scrollbar ${className}`}
    >
      <span
        data-testid="chain-signal-lamp-label"
        className="inline-flex items-center gap-1 text-[11px] font-semibold tracking-[-0.01em] text-[var(--muted)] whitespace-nowrap shrink-0 select-none"
      >
        <span aria-hidden="true">🔥</span>
        <span>新链信号灯</span>
      </span>

      <div className="flex items-center gap-1.5 min-w-0 shrink-0">
        {visibleChains.map((item) => {
          const slug = resolveChainFilterSlug(item);
          const lamp = item.signal_lamp === 'hot' ? 'hot' : 'warm';
          const tone = getSignalLampToneMeta(lamp);
          const active = isSignalLampChainActive(activeChain, item);
          const name = formatSignalLampChainName(item);
          const badge = formatSignalLampBadge(item);
          const tooltip = formatSignalLampTooltip(item);

          return (
            <button
              key={slug}
              type="button"
              data-testid={`chain-signal-lamp-pill-${slug}`}
              data-signal-lamp={lamp}
              aria-pressed={active}
              title={tooltip}
              onClick={() => onSelectChain(toggleSignalLampChain(activeChain, item))}
              className={`h-6.5 sm:h-7 px-2.5 rounded-full border text-[11.5px] inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
                active ? `${tone.activePillClass} font-semibold` : `${tone.idlePillClass} font-medium`
              }`}
            >
              <span className="relative inline-flex h-2 w-2 shrink-0 items-center justify-center">
                {tone.isHot && (
                  <span
                    className={`animate-ping absolute inline-flex h-full w-full rounded-full opacity-55 ${tone.pingClass}`}
                  />
                )}
                <span className={`relative inline-flex h-1.5 w-1.5 rounded-full ${tone.dotClass}`} />
              </span>

              <span className="tracking-[-0.01em]">{name}</span>

              <span
                data-testid={`chain-signal-lamp-badge-${slug}`}
                className={`rounded-full px-1.5 py-0 text-[10px] leading-[16px] font-semibold mono-num ${
                  active ? tone.activeBadgeClass : tone.idleBadgeClass
                }`}
              >
                {badge}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
