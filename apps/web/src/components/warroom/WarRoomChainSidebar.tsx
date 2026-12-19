import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Globe, Layers, Plus, Search } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import type { SpotlightSummaryDto } from '../../lib/ecosystem-spotlights-api';
import { SPOTLIGHT_PREFIX } from '../../hooks/useEcosystemSpotlights';
import type { ChainPulseSidebarItem } from '../../types/warroom-pulse';
import { ChainIcon } from '../ChainIcon';
import { EMERGING_NEW_CHAIN_SLUGS, PRE_MAINNET_CHAIN_SET, PRE_MAINNET_CHAIN_SLUGS, readinessPillClass } from './ecosystem-meta';

interface WarRoomChainSidebarProps {
  chains: ChainPulseSidebarItem[];
  focusChains?: ChainPulseSidebarItem[];
  spotlights?: SpotlightSummaryDto[];
  isOwner?: boolean;
  activeSlug: string;
  loading: boolean;
  onSelectChain: (slug: string) => void;
  onHoverChain?: (slug: string) => void;
  onOpenIncubate?: () => void;
}

export function WarRoomChainSidebar({ chains, spotlights = [], isOwner = false, activeSlug, loading, onSelectChain, onHoverChain, onOpenIncubate }: WarRoomChainSidebarProps) {
  const { pick, bilingual } = useI18n();
  const [chainQuery, setChainQuery] = useState('');
  const mobileStripRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const host = mobileStripRef.current;
    if (!host) return;
    const sel = activeSlug === 'overview'
      ? '[data-testid="mobile-warroom-tab-overview"]'
      : activeSlug.startsWith(SPOTLIGHT_PREFIX)
        ? `[data-testid="mobile-warroom-spotlight-${CSS.escape(activeSlug.slice(SPOTLIGHT_PREFIX.length))}"]`
        : `[data-testid="mobile-warroom-chain-${CSS.escape(activeSlug)}"]`;
    host.querySelector<HTMLElement>(sel)?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  }, [activeSlug]);

  const totalAppsCount = useMemo(
    () => chains.reduce((acc, c) => acc + Math.max(c.ecosystem_total_count ?? 0, c.curated_count), 0)
      + spotlights.reduce((acc, s) => acc + (s.project_count || 0), 0),
    [chains, spotlights],
  );

  const { chainSpotlights, protocolSpotlights, preMainnetList, ecosystemList, mobileOrdered } = useMemo(() => {
    const q = chainQuery.trim().toLowerCase();
    const matchChain = (c: ChainPulseSidebarItem) =>
      !q || c.name.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q);
    const matchSpotlight = (s: SpotlightSummaryDto) =>
      !q || s.display_name_zh.toLowerCase().includes(q) || s.display_name_en.toLowerCase().includes(q) || s.slug.toLowerCase().includes(q);

    const bySlug = new Map(chains.map((c) => [c.slug, c]));
    const pre: ChainPulseSidebarItem[] = [];
    const eco: ChainPulseSidebarItem[] = [];
    const seen = new Set<string>();

    const isTrulyPreMainnet = (c: ChainPulseSidebarItem) =>
      PRE_MAINNET_CHAIN_SET.has(c.slug) && c.mainnet_readiness?.level !== 'live' && c.stage !== 'mainnet' && c.stage !== 'early_mainnet';

    for (const s of PRE_MAINNET_CHAIN_SLUGS) {
      const hit = bySlug.get(s);
      if (hit && isTrulyPreMainnet(hit)) { pre.push(hit); seen.add(s); }
    }
    for (const s of EMERGING_NEW_CHAIN_SLUGS) {
      const hit = bySlug.get(s);
      if (hit && !seen.has(s)) { eco.push(hit); seen.add(s); }
    }
    for (const c of chains) {
      if (seen.has(c.slug)) continue;
      if (isTrulyPreMainnet(c)) pre.push(c);
      else eco.push(c);
    }

    return {
      chainSpotlights: spotlights.filter((s) => s.kind === 'chain' && matchSpotlight(s)),
      protocolSpotlights: spotlights.filter((s) => s.kind !== 'chain' && matchSpotlight(s)),
      preMainnetList: pre.filter(matchChain),
      ecosystemList: eco.filter(matchChain),
      mobileOrdered: [...pre, ...eco],
    };
  }, [chainQuery, chains, spotlights]);

  const renderSpotlightRow = (sp: SpotlightSummaryDto) => {
    const key = `${SPOTLIGHT_PREFIX}${sp.slug}`;
    const active = activeSlug === key;
    return (
      <button
        key={key}
        type="button"
        data-testid={`warroom-spotlight-${sp.slug}`}
        onClick={() => onSelectChain(key)}
        className={`w-full h-9 px-3 border-l-2 flex items-center justify-between gap-2 text-left ar-ease ${active ? 'border-l-[var(--selected-rail)] bg-[var(--selected)] text-[var(--ink)]' : 'border-l-transparent hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)]'}`}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          {sp.kind === 'chain' ? (
            <ChainIcon slug={sp.slug} name={sp.display_name_zh} size={19} />
          ) : (
            <span className="h-[19px] w-[19px] rounded-md bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
              <Layers size={11.5} />
            </span>
          )}
          <span className={`text-[13px] truncate ${active ? 'font-semibold text-[var(--ink)]' : 'font-medium'}`}>
            {bilingual(sp.display_name_zh, sp.display_name_en)}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 shrink-0 mono-num">
          {sp.new_7d_count > 0 && <span className="text-[10px] font-semibold text-[var(--green)]">+{sp.new_7d_count}</span>}
          <span className="text-[11.5px] font-semibold text-[var(--ink-2)]">{sp.project_count}</span>
        </span>
      </button>
    );
  };

  const renderDesktopRow = (c: ChainPulseSidebarItem) => {
    const active = activeSlug === c.slug;
    const appsCount = Math.max(c.ecosystem_total_count ?? 0, c.curated_count);
    const smartInflow = c.smart_inflow_7d || 0;
    return (
      <button
        key={c.slug} type="button" data-testid={`warroom-chain-${c.slug}`}
        title={[c.name, smartInflow > 0 ? `推特聪明钱 +${smartInflow}` : '', appsCount > 0 ? `${appsCount} 应用` : ''].filter(Boolean).join(' · ')}
        onMouseEnter={() => onHoverChain?.(c.slug)}
        onFocus={() => onHoverChain?.(c.slug)}
        onClick={() => onSelectChain(c.slug)}
        className={`w-full h-9 px-3 border-l-2 flex items-center justify-between gap-2 text-left ar-ease ${active ? 'border-l-[var(--selected-rail)] bg-[var(--selected)] text-[var(--ink)]' : 'border-l-transparent hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)]'}`}
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <ChainIcon slug={c.slug} name={c.name} size={19} />
          <span className={`text-[13px] truncate ${active ? 'font-semibold text-[var(--ink)]' : 'font-medium'}`}>{c.name}</span>
        </span>
        <span className="inline-flex items-center gap-1.5 shrink-0 mono-num">
          {c.mainnet_readiness && c.mainnet_readiness.level !== 'live' ? (
            <span className={`px-1.5 py-0.2 rounded-full border text-[10px] font-semibold ${readinessPillClass(c.mainnet_readiness.level)}`}>
              {c.mainnet_readiness.completed_steps}/5
            </span>
          ) : smartInflow > 0 ? (
            <span className="text-[10.5px] font-medium text-[var(--green)]">+{smartInflow}</span>
          ) : null}
          <span className={`text-[11.5px] ${appsCount > 0 ? 'font-semibold text-[var(--ink-2)]' : 'text-[var(--muted-2)]'}`}>{appsCount > 0 ? appsCount : '—'}</span>
        </span>
      </button>
    );
  };

  return (
    <>
      <div className="lg:hidden shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3 py-2 flex items-center gap-1.5">
        <button type="button" aria-label={pick('向左滚动', 'Scroll left')} onClick={() => mobileStripRef.current?.scrollBy({ left: -220, behavior: 'smooth' })} className="h-7 w-7 shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] inline-flex items-center justify-center text-[var(--ink-2)] ar-ease">
          <ChevronLeft size={14} />
        </button>
        <div ref={mobileStripRef} className="flex-1 min-w-0 flex items-center gap-1 overflow-x-auto no-scrollbar">
          <button type="button" data-testid="mobile-warroom-tab-overview" onClick={() => onSelectChain('overview')} className={`h-7 px-2.5 rounded-md border text-xs shrink-0 inline-flex items-center gap-1.5 ar-ease ${activeSlug === 'overview' ? 'border-[var(--brand-border)] bg-[var(--selected)] font-semibold text-[var(--ink)]' : 'border-transparent font-medium text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'}`}>
            <Globe size={13} className="text-[var(--brand)] shrink-0" /><span>{pick('生态总览', 'Overview')}</span>
          </button>
          {spotlights.map((sp) => {
            const key = `${SPOTLIGHT_PREFIX}${sp.slug}`;
            return (
              <button key={key} type="button" data-testid={`mobile-warroom-spotlight-${sp.slug}`} onClick={() => onSelectChain(key)} className={`h-7 px-2.5 rounded-md border text-xs shrink-0 inline-flex items-center gap-1.5 ar-ease ${activeSlug === key ? 'border-[var(--brand-border)] bg-[var(--selected)] font-semibold text-[var(--ink)]' : 'border-transparent font-medium text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'}`}>
                {sp.kind === 'chain' ? <ChainIcon slug={sp.slug} name={sp.display_name_zh} size={15} /> : <Layers size={13} className="text-[var(--brand)] shrink-0" />}
                <span>{bilingual(sp.display_name_zh, sp.display_name_en)}</span>
                <span className="text-[10.5px] mono-num text-[var(--muted)]">{sp.project_count}</span>
              </button>
            );
          })}
          {mobileOrdered.map((c) => {
            const apps = Math.max(c.ecosystem_total_count ?? 0, c.curated_count);
            return (
              <button key={c.slug} type="button" data-testid={`mobile-warroom-chain-${c.slug}`} onClick={() => onSelectChain(c.slug)} className={`h-7 px-2.5 rounded-md border text-xs shrink-0 inline-flex items-center gap-1.5 ar-ease ${activeSlug === c.slug ? 'border-[var(--brand-border)] bg-[var(--selected)] font-semibold text-[var(--ink)]' : 'border-transparent font-medium text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'}`}>
                <ChainIcon slug={c.slug} name={c.name} size={15} /><span>{c.name}</span>
                {apps > 0 && <span className="text-[10.5px] mono-num text-[var(--muted)]">{apps}</span>}
              </button>
            );
          })}
        </div>
        <button type="button" aria-label={pick('向右滚动', 'Scroll right')} onClick={() => mobileStripRef.current?.scrollBy({ left: 220, behavior: 'smooth' })} className="h-7 w-7 shrink-0 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] inline-flex items-center justify-center text-[var(--ink-2)] ar-ease">
          <ChevronRight size={14} />
        </button>
      </div>

      <aside data-testid="warroom-chain-selector" className="hidden lg:flex flex-col min-h-0 border-r border-[var(--border-soft)] bg-[var(--surface)] select-none">
        <div className="p-2.5 border-b border-[var(--border-soft)] shrink-0">
          <div className="relative">
            <Search size={12.5} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
            <input type="text" value={chainQuery} onChange={(e) => setChainQuery(e.target.value)} placeholder={pick('搜索生态、公链或子叙事…', 'Filter ecosystems…')} className="w-full h-8 pl-8 pr-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)]/70 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand)] ar-ease" />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto py-1.5">
          <button type="button" data-testid="warroom-tab-overview" onClick={() => onSelectChain('overview')} className={`w-full h-9 px-3 border-l-2 flex items-center justify-between gap-2 ar-ease ${activeSlug === 'overview' ? 'border-l-[var(--selected-rail)] bg-[var(--selected)] font-semibold text-[var(--ink)]' : 'border-l-transparent font-medium text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)]'}`}>
            <span className="inline-flex items-center gap-2 min-w-0">
              <span className="h-5 w-5 rounded-full bg-[var(--brand-soft)] border border-[var(--brand-border)]/70 text-[var(--brand)] inline-flex items-center justify-center shrink-0"><Globe size={11.5} strokeWidth={2} /></span>
              <span className="text-[13px] truncate">{pick('热门生态总览', 'Ecosystems Hub')}</span>
            </span>
            <span className="mono-num text-[11.5px] font-semibold text-[var(--brand)] shrink-0">{totalAppsCount > 0 ? totalAppsCount : `${chains.length}`}</span>
          </button>

          {/* 1. 大生态专题（如 BTC 生态） */}
          {chainSpotlights.length > 0 && (
            <div data-testid="warroom-spotlights-group" className="mt-2 pt-2 border-t border-[var(--border-soft)]">
              <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-[var(--muted)] flex items-center justify-between">
                <span>{pick('大生态专题', 'Major Ecosystems')}</span>
                <span className="mono-num">{chainSpotlights.length}</span>
              </div>
              {chainSpotlights.map(renderSpotlightRow)}
            </div>
          )}

          {/* 2 & 3. 待上主网 + 新链生态 */}
          {loading ? (
            <div className="p-4 text-center text-xs text-[var(--muted)]">{pick('正在加载生态…', 'Loading ecosystems…')}</div>
          ) : (
            <>
              {preMainnetList.length > 0 && (
                <div data-testid="warroom-premainnet-group" className="mt-2 pt-2 border-t border-[var(--border-soft)]">
                  <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-[var(--muted)] flex items-center justify-between">
                    <span>{pick('待上主网抢跑', 'Pre-Mainnet')}</span><span className="mono-num">{preMainnetList.length}</span>
                  </div>
                  {preMainnetList.map(renderDesktopRow)}
                </div>
              )}
              {ecosystemList.length > 0 && (
                <div data-testid="warroom-focus-group" className="mt-2 pt-2 border-t border-[var(--border-soft)]">
                  <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-[var(--muted)] flex items-center justify-between">
                    <span>{pick('新链生态', 'New Chains')}</span><span className="mono-num">{ecosystemList.length}</span>
                  </div>
                  {ecosystemList.map(renderDesktopRow)}
                </div>
              )}
            </>
          )}

          {/* 4. 协议子生态 / 叙事圈（如 IMD · identity.md 生态） */}
          {(protocolSpotlights.length > 0 || (isOwner && onOpenIncubate)) && (
            <div data-testid="warroom-protocol-spotlights-group" className="mt-2 pt-2 border-t border-[var(--border-soft)]">
              <div className="px-3 pb-1 text-[11px] font-semibold tracking-wide text-[var(--muted)] flex items-center justify-between">
                <span>{pick('协议子生态', 'Protocol Micro-Ecos')}</span>
                {isOwner && onOpenIncubate ? (
                  <button
                    type="button"
                    data-testid="sidebar-incubate-btn"
                    onClick={onOpenIncubate}
                    className="inline-flex items-center gap-0.5 text-[10.5px] font-semibold text-[var(--brand)] hover:opacity-80"
                  >
                    <Plus size={11} />
                    <span>{pick('孵化', 'New')}</span>
                  </button>
                ) : (
                  <span className="mono-num">{protocolSpotlights.length}</span>
                )}
              </div>
              {protocolSpotlights.map(renderSpotlightRow)}
            </div>
          )}
        </div>
      </aside>
    </>
  );
}
