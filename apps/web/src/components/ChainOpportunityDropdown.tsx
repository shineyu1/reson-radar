import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, CalendarClock, Check, ChevronDown, Flame } from 'lucide-react';
import {
  fetchChainOpportunities,
  isTrueHeatingChain,
  peekChainOpportunities,
  type ChainOpportunityItem,
} from '../lib/chain-opportunities-api';
import { formatShortChain, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { buildChainDropdownOptions } from '../lib/inbox-v22-helpers';
import { ChainIcon } from './ChainIcon';

export interface ChainOpportunityDropdownProps {
  activeChain?: string;
  selectedChains?: string[];
  chains: Array<{ slug: string; name: string; count: number }>;
  onSelectChain: (slug: string) => void;
  onToggleChain?: (slug: string) => void;
  onClearChains?: () => void;
  onJumpChainProjects?: (slug: string) => void;
  onJumpChainLaunchpads?: (slug: string) => void;
  testId?: string;
}

export function ChainOpportunityDropdown({
  activeChain = 'all',
  selectedChains,
  chains,
  onSelectChain,
  onToggleChain,
  onClearChains,
  onJumpChainProjects,
  onJumpChainLaunchpads,
  testId = 'filter-chain-select',
}: ChainOpportunityDropdownProps) {
  const { t, pick } = useI18n();
  const [open, setOpen] = useState(false);
  const initialRes = peekChainOpportunities({ tier: 'all', limit: 15 });
  const [opportunities, setOpportunities] = useState<ChainOpportunityItem[]>(
    () => initialRes?.chains ?? [],
  );
  const [hasHeatingChains, setHasHeatingChains] = useState<boolean>(
    () => Boolean(initialRes?.has_heating_chains),
  );
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    fetchChainOpportunities({ tier: 'all', limit: 15 })
      .then((res) => {
        if (cancelled) return;
        if (Array.isArray(res.chains)) setOpportunities(res.chains);
        const trueHeating = res.chains.some(isTrueHeatingChain);
        setHasHeatingChains(typeof res.has_heating_chains === 'boolean' ? res.has_heating_chains && trueHeating : trueHeating);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);

  const oppBySlug = useMemo(() => {
    const map = new Map<string, ChainOpportunityItem>();
    for (const o of opportunities) map.set(o.slug.toLowerCase(), o);
    return map;
  }, [opportunities]);

  const options = useMemo(
    () => buildChainDropdownOptions(chains, opportunities),
    [chains, opportunities],
  );

  const activeSet = useMemo(() => {
    if (Array.isArray(selectedChains)) {
      return new Set(selectedChains.map((s) => s.trim().toLowerCase()).filter(Boolean));
    }
    const norm = String(activeChain || 'all').trim().toLowerCase();
    return norm && norm !== 'all' ? new Set([norm]) : new Set<string>();
  }, [selectedChains, activeChain]);

  const heatingOptions = options.filter((o) => o.isHeating);
  const mainnetTeaserOptions = options.filter((o) => !o.isHeating && o.hasMainnetTeaser);
  const regularOptions = options.filter((o) => !o.isHeating && !o.hasMainnetTeaser);
  const showHeatingHint = hasHeatingChains && heatingOptions.length > 0;

  const buttonLabel = useMemo(() => {
    if (activeSet.size === 0) return t('ws.allChains');
    const firstSlug = Array.from(activeSet)[0]!;
    const found = options.find((o) => o.slug === firstSlug);
    const firstName = found ? found.name : formatShortChain(firstSlug);
    return activeSet.size > 1 ? `${firstName} +${activeSet.size - 1}` : firstName;
  }, [activeSet, options, t]);

  const handleToggle = (slug: string) => {
    if (onToggleChain) {
      onToggleChain(slug);
    } else {
      onSelectChain(slug);
      setOpen(false);
    }
  };

  const handleClear = () => {
    if (onClearChains) onClearChains();
    else onSelectChain('all');
    setOpen(false);
  };

  const renderHeatingCard = (c: (typeof options)[number]) => {
    const isSel = activeSet.has(c.slug);
    const opp = oppBySlug.get(c.slug);
    const isHot = c.signalLamp === 'hot';
    const launchpadCount = opp?.new_launchpads_count ?? opp?.new_launchpads_72h ?? 0;
    const summaryText = opp?.summary_zh || c.ignitionReasonZh || '';
    const mainnetText = opp?.expected_mainnet_text_zh || null;
    const mainnetUrl = safeExternalUrl(opp?.mainnet_announcement_url || undefined);

    return (
      <div
        key={c.slug}
        data-testid={`chain-radar-card-${c.slug}`}
        data-signal-lamp={c.signalLamp}
        className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
          isSel
            ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/60'
            : 'border-[var(--border-soft)] bg-[var(--surface)] hover:border-[var(--border)]'
        }`}
      >
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid={`chain-option-${c.slug}`}
            onClick={() => {
              if (onJumpChainProjects) {
                onJumpChainProjects(c.slug);
                setOpen(false);
              } else {
                handleToggle(c.slug);
              }
            }}
            className="flex items-center gap-1.5 min-w-0 text-left group"
          >
            <ChainIcon slug={c.slug} name={c.name} size={15} />
            <span className="text-xs font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate">
              {c.name}
            </span>
            <span
              data-testid={`chain-option-heat-${c.slug}`}
              className={`shrink-0 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] leading-none font-semibold ${
                isHot
                  ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
                  : 'bg-[var(--amber-soft)] text-[var(--amber-ink)]'
              }`}
            >
              <span className={`h-1.5 w-1.5 rounded-full ${isHot ? 'bg-[var(--rose)]' : 'bg-[var(--amber)]'}`} />
              <span>{isHot ? pick('升温', 'Hot') : pick('关注', 'Warm')}</span>
            </span>
          </button>

          <button
            type="button"
            data-testid={`chain-checkbox-${c.slug}`}
            onClick={() => handleToggle(c.slug)}
            aria-pressed={isSel}
            title={pick('多选叠加该公链', 'Toggle chain filter')}
            className={`h-5 w-5 rounded border inline-flex items-center justify-center shrink-0 ar-ease ${
              isSel
                ? 'border-[var(--brand)] bg-[var(--brand)] text-white'
                : 'border-[var(--border)] bg-[var(--surface-sub)] text-transparent hover:border-[var(--brand-border)]'
            }`}
          >
            <Check size={11} strokeWidth={2.6} />
          </button>
        </div>

        {summaryText && (
          <div data-testid={`chain-radar-summary-${c.slug}`} className="text-[11px] leading-snug text-[var(--ink-2)]">
            {summaryText}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
          {launchpadCount > 0 ? (
            <button
              type="button"
              data-testid={`chain-radar-launchpads-${c.slug}`}
              onClick={() => {
                if (onJumpChainLaunchpads) onJumpChainLaunchpads(c.slug);
                else handleToggle(c.slug);
                setOpen(false);
              }}
              className="text-[11px] font-semibold text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
            >
              <span>{pick(`其中 ${launchpadCount} 个发射台 →`, `${launchpadCount} launchpads →`)}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                if (onJumpChainProjects) onJumpChainProjects(c.slug);
                else handleToggle(c.slug);
                setOpen(false);
              }}
              className="text-[11px] font-medium text-[var(--muted)] hover:text-[var(--brand)]"
            >
              {pick('查看该链全部项目 →', 'View chain projects →')}
            </button>
          )}

          {mainnetText && (
            <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--muted)]">
              <span>{mainnetText}</span>
              {mainnetUrl && (
                <a
                  href={mainnetUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  className="text-[var(--brand)] hover:underline inline-flex items-center"
                  title={pick('查看主网官宣', 'Mainnet announcement')}
                >
                  {pick('官宣', 'Post')}
                  <ArrowUpRight size={10} />
                </a>
              )}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderMainnetTeaserCard = (c: (typeof options)[number]) => {
    const isSel = activeSet.has(c.slug);
    const opp = oppBySlug.get(c.slug);
    const mainnetText = opp?.expected_mainnet_text_zh || pick('主网预告', 'Mainnet soon');
    const mainnetUrl = safeExternalUrl(opp?.mainnet_announcement_url || undefined);
    return (
      <div
        key={c.slug}
        data-testid={`chain-mainnet-teaser-card-${c.slug}`}
        className={`rounded-lg border px-2 py-1.5 flex items-center justify-between gap-2 transition-colors ${
          isSel ? 'border-[var(--brand-border)] bg-[var(--brand-soft)]/60' : 'border-[var(--border-soft)] bg-[var(--surface)] hover:border-[var(--border)]'
        }`}
      >
        <button
          type="button"
          data-testid={`chain-option-${c.slug}`}
          onClick={() => handleToggle(c.slug)}
          className="flex items-center gap-1.5 min-w-0 text-left flex-1 group"
        >
          <ChainIcon slug={c.slug} name={c.name} size={14} />
          <span className="text-xs font-medium text-[var(--ink)] group-hover:text-[var(--brand)] truncate">{c.name}</span>
          <span className="text-[10.5px] text-[var(--amber-ink)] truncate">{mainnetText}</span>
        </button>
        <div className="flex items-center gap-1.5 shrink-0">
          {mainnetUrl && (
            <a
              href={mainnetUrl} target="_blank" rel="noopener noreferrer"
              onClick={(e) => e.stopPropagation()}
              className="text-[10.5px] text-[var(--brand)] hover:underline inline-flex items-center"
            >
              {pick('官宣', 'Post')}
              <ArrowUpRight size={10} />
            </a>
          )}
          <button
            type="button" data-testid={`chain-checkbox-${c.slug}`} onClick={() => handleToggle(c.slug)}
            aria-pressed={isSel} title={pick('多选叠加该公链', 'Toggle chain filter')}
            className={`h-4 w-4 rounded border inline-flex items-center justify-center ar-ease ${
              isSel ? 'border-[var(--brand)] bg-[var(--brand)] text-white' : 'border-[var(--border)] bg-[var(--surface-sub)] text-transparent hover:border-[var(--brand-border)]'
            }`}
          >
            <Check size={10} strokeWidth={2.6} />
          </button>
        </div>
      </div>
    );
  };

  const renderRegularOption = (c: (typeof options)[number]) => {
    const isSel = activeSet.has(c.slug);
    return (
      <button
        key={c.slug} type="button" data-testid={`chain-option-${c.slug}`} data-signal-lamp={c.signalLamp}
        onClick={() => handleToggle(c.slug)}
        className={`w-full h-8 px-2.5 rounded-lg text-xs flex items-center justify-between gap-2 ar-ease ${
          isSel ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-medium' : 'text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'
        }`}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <span className={`h-3.5 w-3.5 rounded-[4px] border inline-flex items-center justify-center shrink-0 ${isSel ? 'border-[var(--brand)] bg-[var(--brand)] text-white' : 'border-[var(--border)] bg-[var(--surface-sub)]'}`}>
            {isSel && <Check size={9.5} strokeWidth={2.75} />}
          </span>
          <ChainIcon slug={c.slug} name={c.name} size={14} />
          <span className="truncate">{c.name}</span>
        </span>
        <span className="shrink-0 mono-num text-[11px] text-[var(--muted)]">{c.count > 0 ? c.count : ''}</span>
      </button>
    );
  };

  return (
    <div className="relative shrink-0" ref={wrapRef}>
      <button
        type="button"
        data-testid={testId}
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={`h-8 max-w-[172px] px-2 rounded-lg border text-xs inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98] ${
          activeSet.size > 0 || open
            ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-medium'
            : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium'
        }`}
      >
        {activeSet.size === 1 ? (
          <ChainIcon slug={Array.from(activeSet)[0]!} name={buttonLabel} size={14} />
        ) : showHeatingHint ? (
          <Flame size={12.5} className="text-[var(--rose)] shrink-0" />
        ) : null}
        <span className="truncate">{buttonLabel}</span>
        {activeSet.size === 0 && showHeatingHint && (
          <span
            data-testid="chain-heating-hint"
            className="rounded-full bg-[var(--rose-soft)] text-[var(--rose)] px-1 py-0.5 text-[10px] leading-none font-semibold shrink-0"
          >
            {pick('有链升温', 'Heating')}
          </span>
        )}
        <ChevronDown size={12.5} strokeWidth={1.7} className={`shrink-0 opacity-75 ar-ease ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div
          data-testid="filter-chain-popover"
          className="fixed sm:absolute inset-x-3 sm:inset-x-auto sm:left-0 mt-1.5 sm:w-[300px] max-h-[72vh] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-2 shadow-[var(--shadow-lg)] z-40 space-y-1.5"
        >
          <div className="flex items-center justify-between px-1.5 py-0.5">
            <span className="text-[11px] font-medium text-[var(--muted)]">
              {pick('支持多选公链叠加', 'Multi-select chains')}
            </span>
            {activeSet.size > 0 && (
              <button
                type="button"
                data-testid="chain-option-all"
                onClick={handleClear}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline"
              >
                {pick('不限公链', 'Clear')}
              </button>
            )}
          </div>

          {heatingOptions.length > 0 && (
            <div data-testid="chain-dropdown-heating-section" className="space-y-1.5">
              <div className="px-1.5 text-[10.5px] font-semibold tracking-wider text-[var(--rose)] flex items-center gap-1">
                <Flame size={11} />
                <span>{pick('公链雷达 · 近期升温', 'Chain Radar · Heating')}</span>
              </div>
              {heatingOptions.map(renderHeatingCard)}
              {(mainnetTeaserOptions.length > 0 || regularOptions.length > 0) && (
                <div className="my-1 border-t border-[var(--border-soft)]" />
              )}
            </div>
          )}

          {mainnetTeaserOptions.length > 0 && (
            <div data-testid="chain-dropdown-mainnet-teaser-section" className="space-y-1">
              <div className="px-1.5 text-[10.5px] font-semibold tracking-wider text-[var(--amber-ink)] flex items-center gap-1">
                <CalendarClock size={11} />
                <span>{pick('主网预告', 'Mainnet Teasers')}</span>
              </div>
              {mainnetTeaserOptions.map(renderMainnetTeaserCard)}
              {regularOptions.length > 0 && <div className="my-1 border-t border-[var(--border-soft)]" />}
            </div>
          )}

          <div className="space-y-0.5">{regularOptions.map(renderRegularOption)}</div>
        </div>
      )}
    </div>
  );
}
