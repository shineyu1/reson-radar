import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Lock, Search, Sparkles, X } from 'lucide-react';
import { formatShortChain } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { CalendarActionCategory } from '../../types/api';
import { SegmentedControl } from '../ui';

interface CalendarToolbarProps {
  scope: 'all' | 'mine';
  onChangeScope: (s: 'all' | 'mine') => void;
  isPro: boolean;
  onlySA: boolean;
  onChangeOnlySA: (v: boolean) => void;
  actionFilter: 'all' | CalendarActionCategory;
  onChangeActionFilter: (v: 'all' | CalendarActionCategory) => void;
  chain: string;
  chains: Array<{ slug: string; name: string }>;
  onChangeChain: (c: string) => void;
  searchQuery: string;
  onChangeSearchQuery: (q: string) => void;
  totalCount: number;
  urgentCount: number;
}

export function CalendarToolbar({
  scope,
  onChangeScope,
  isPro,
  onlySA,
  onChangeOnlySA,
  actionFilter,
  onChangeActionFilter,
  chain,
  chains,
  onChangeChain,
  searchQuery,
  onChangeSearchQuery,
  totalCount,
  urgentCount,
}: CalendarToolbarProps) {
  const { pick } = useI18n();
  const [chainOpen, setChainOpen] = useState(false);
  const chainRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!chainOpen) return;
    const onDown = (e: MouseEvent) => {
      if (chainRef.current && !chainRef.current.contains(e.target as Node)) setChainOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [chainOpen]);

  const activeChainObj = chains.find((c) => c.slug === chain) || null;

  return (
    <div className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)] px-3.5 sm:px-4 py-2.5 space-y-2">
      {/* Row 1: Search + Compact Summary + Chain Selector */}
      <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
        <div className="relative flex-1 min-w-[140px]">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => onChangeSearchQuery(e.target.value)}
            data-testid="calendar-search-input"
            placeholder={pick('搜索项目、@handle 或活动节点…', 'Search project, @handle or event…')}
            className="w-full h-8 pl-8 pr-7 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 text-xs text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand-border)] focus:bg-[var(--surface)] ar-ease"
          />
          {searchQuery && (
            <button
              type="button"
              aria-label={pick('清除搜索', 'Clear search')}
              onClick={() => onChangeSearchQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 h-5 w-5 rounded-md text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center justify-center"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div
          data-testid="calendar-toolbar-summary"
          className="hidden sm:inline-flex items-center gap-1.5 text-[11.5px] mono-num text-[var(--muted)] shrink-0"
        >
          <span>{pick(`共 ${totalCount} 项`, `${totalCount} events`)}</span>
          {urgentCount > 0 && (
            <span className="rounded-md bg-[var(--rose-soft)] border border-[var(--rose-border)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--rose)]">
              {pick(`${urgentCount} 急件`, `${urgentCount} urgent`)}
            </span>
          )}
        </div>

        <div className="relative shrink-0" ref={chainRef}>
          <button
            type="button"
            aria-expanded={chainOpen}
            onClick={() => setChainOpen((v) => !v)}
            className={`h-8 max-w-[128px] px-2.5 rounded-lg border text-xs inline-flex items-center gap-1.5 ar-ease ${
              activeChainObj || chainOpen
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] font-medium'
            }`}
          >
            <span className="truncate">
              {activeChainObj ? formatShortChain(activeChainObj.slug || activeChainObj.name) : pick('全部公链', 'All Chains')}
            </span>
            <ChevronDown size={12} className={`shrink-0 opacity-75 ar-ease ${chainOpen ? 'rotate-180' : ''}`} />
          </button>

          {chainOpen && (
            <div className="absolute right-0 mt-1.5 w-44 max-h-64 overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-1.5 shadow-[var(--shadow-lg)] z-40 space-y-0.5">
              <button
                type="button"
                onClick={() => { onChangeChain('all'); setChainOpen(false); }}
                className={`w-full h-8 px-2.5 rounded-lg text-xs flex items-center justify-between ar-ease ${
                  !activeChainObj ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-medium' : 'text-[var(--ink-2)] hover:bg-[var(--hover)]'
                }`}
              >
                <span>{pick('全部公链', 'All Chains')}</span>
                {!activeChainObj && <Check size={12} />}
              </button>
              {chains.map((c) => {
                const isSel = chain === c.slug;
                return (
                  <button
                    key={c.slug}
                    type="button"
                    onClick={() => { onChangeChain(c.slug); setChainOpen(false); }}
                    className={`w-full h-8 px-2.5 rounded-lg text-xs flex items-center justify-between ar-ease ${
                      isSel ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-medium' : 'text-[var(--ink-2)] hover:bg-[var(--hover)]'
                    }`}
                  >
                    <span className="truncate">{formatShortChain(c.slug || c.name)}</span>
                    {isSel && <Check size={12} />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Row 2: Scope + Action Category Pills + S/A Filter */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap max-w-full min-w-0">
          <SegmentedControl
            size="sm"
            value={scope}
            onChange={onChangeScope}
            options={[
              { id: 'all', label: pick('全部日程', 'All'), testId: 'calendar-scope-all' },
              {
                id: 'mine',
                testId: 'calendar-scope-mine',
                label: (
                  <span className="inline-flex items-center gap-1">
                    <span>{pick('我的追踪', 'Tracked')}</span>
                    {!isPro && <Lock size={10} className="text-[var(--muted-2)]" />}
                  </span>
                ),
              },
            ]}
          />

          <div className="flex items-center gap-0.5 max-w-full overflow-x-auto no-scrollbar">
            {([
              ['all', pick('全部', 'All')],
              ['mint_wl', pick('Mint / 白名单', 'Mint · WL')],
              ['airdrop_claim', pick('空投申领', 'Claim')],
              ['testnet_points', pick('测试网 / 积分', 'Testnet')],
              ['mainnet_tge', pick('主网上线', 'Mainnet')],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => onChangeActionFilter(key)}
                className={`h-7 px-2 rounded-lg text-[11.5px] whitespace-nowrap ar-ease ${
                  actionFilter === key
                    ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          aria-pressed={onlySA}
          onClick={() => onChangeOnlySA(!onlySA)}
          className={`h-7 px-2.5 rounded-lg border text-[11.5px] inline-flex items-center gap-1 shrink-0 ar-ease ${
            onlySA
              ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
              : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] font-medium'
          }`}
        >
          <Sparkles size={11.5} />
          <span>{pick('仅看 S/A 级', 'S/A Only')}</span>
        </button>
      </div>
    </div>
  );
}
