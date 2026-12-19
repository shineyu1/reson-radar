import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, ChevronDown, ChevronUp, ExternalLink, Lock, Plus, RefreshCw, Search, X } from 'lucide-react';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { EmergingCandidateDto, SpotlightSummaryDto } from '../../lib/ecosystem-spotlights-api';
import { fetchWarRoomPulse, peekWarRoomPulseCache } from '../../lib/warroom-pulse-api';
import type { AllChainsOverviewResponse, ChainOverviewPreviewApp, ChainPulseFeedKind, ChainPulseSidebarItem } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { CAT_LABEL, FEED_KIND_META, PRE_MAINNET_CHAIN_SET, cleanWarroomFeedCopy, readinessPillClass } from './ecosystem-meta';
import { SmartAvatarStack } from './WarRoomMicroViz';
import { WarRoomOverviewMobileCards } from './WarRoomOverviewMobileCards';
import { WarRoomOverviewSpotlightsStrip } from './WarRoomOverviewSpotlightsStrip';

interface WarRoomOverviewPanelProps {
  overview: AllChainsOverviewResponse;
  spotlights?: SpotlightSummaryDto[];
  emergingCandidates?: EmergingCandidateDto[];
  isOwner?: boolean;
  loading?: boolean;
  trackedHandles?: Set<string>;
  onSelectChain: (slug: string) => void;
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
  onOpenIncubate?: () => void;
  onRefresh: () => void;
}

type GroupFilter = 'all' | 'premainnet' | 'live';
type SortKey = 'chain' | 'readiness' | 'smart' | 'apps';

function stageText(c: ChainPulseSidebarItem, pick: (zh: string, en: string) => string): string {
  const st = c.stage ?? (c.stage_kind === 'launch_eve' ? 'testnet' : 'mainnet');
  return st === 'testnet' ? pick('测试网', 'Testnet') : st === 'early_mainnet' ? pick('主网早期', 'Early Mainnet') : pick('新生态主网', 'Live Mainnet');
}

function PreviewAppStack({ apps }: { apps?: ChainOverviewPreviewApp[] }) {
  if (!apps?.length) return null;
  return (
    <div className="inline-flex items-center -space-x-1.5 shrink-0" title={apps.map((a) => a.display_name).join(' · ')}>
      {apps.slice(0, 3).map((a, idx) => (
        <span key={`${a.handle || a.display_name}-${idx}`} className="ring-2 ring-[var(--surface)] rounded-full">
          <Avatar src={a.avatar_url} handle={a.handle} name={a.display_name} size={18} rounded="full" />
        </span>
      ))}
    </div>
  );
}

function FlowCol({ title, subtitle, children }: { title: string; subtitle: string; children: ReactNode }) {
  return (
    <div className="p-3.5 space-y-2">
      <div className="px-1.5 flex items-baseline justify-between gap-2">
        <span className="ar-heading text-xs font-semibold text-[var(--ink)]">{title}</span>
        <span className="text-2xs text-[var(--muted)]">{subtitle}</span>
      </div>
      <div className="space-y-0.5">{children}</div>
    </div>
  );
}

function FlowRow({ chain, sub, testId, onSelect, right }: { chain: ChainPulseSidebarItem; sub?: string; testId?: string; onSelect: (slug: string) => void; right: ReactNode }) {
  return (
    <div data-testid={testId} role="button" tabIndex={0} onClick={() => onSelect(chain.slug)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(chain.slug); } }} className="group px-2 py-2 rounded-lg hover:bg-[var(--hover)] flex items-center justify-between gap-2 cursor-pointer transition-colors duration-150">
      <div className="flex items-center gap-2 min-w-0">
        <ChainIcon slug={chain.slug} name={chain.name} size={20} />
        <div className="min-w-0 leading-tight">
          <div className="text-[13px] font-medium text-[var(--ink)] group-hover:text-[var(--brand)] truncate transition-colors duration-150">{chain.name}</div>
          {sub && <div className="text-2xs text-[var(--muted)] truncate">{sub}</div>}
        </div>
      </div>
      <div className="flex items-center gap-2 shrink-0">{right}</div>
    </div>
  );
}

function SortTh({ label, col, activeCol, dir, align = 'right', className = '', onSort }: {
  label: string; col: SortKey; activeCol: SortKey; dir: 'desc' | 'asc'; align?: 'left' | 'right'; className?: string; onSort: (k: SortKey) => void;
}) {
  const active = activeCol === col;
  return (
    <th onClick={() => onSort(col)} className={`py-2.5 px-2.5 font-medium cursor-pointer select-none whitespace-nowrap transition-colors duration-150 ${align === 'right' ? 'text-right' : 'text-left'} ${active ? 'text-[var(--ink)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'} ${className}`}>
      <span className={`inline-flex items-center gap-1 ${align === 'right' ? 'justify-end' : ''}`}>
        <span>{label}</span>
        {active && (dir === 'desc' ? <ArrowDown size={11} className="text-[var(--brand)]" /> : <ArrowUp size={11} className="text-[var(--brand)]" />)}
      </span>
    </th>
  );
}

export function WarRoomOverviewPanel({ overview, spotlights = [], emergingCandidates = [], isOwner = false, loading = false, trackedHandles, onSelectChain, onOpenProject, onOpenUpgrade, onOpenIncubate, onRefresh }: WarRoomOverviewPanelProps) {
  const { lang, pick, bilingual } = useI18n();
  const [groupFilter, setGroupFilter] = useState<GroupFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortKey>('smart');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [feedOpen, setFeedOpen] = useState(false);
  const [feedFilter, setFeedFilter] = useState<'all' | ChainPulseFeedKind>('all');
  const [trackedOnly, setTrackedOnly] = useState(false);

  const totalApps = useMemo(() => overview.chains.reduce((s, c) => s + Math.max(c.ecosystem_total_count ?? 0, c.curated_count), 0), [overview.chains]);
  const appsOf = (c: ChainPulseSidebarItem) => Math.max(c.ecosystem_total_count ?? 0, c.curated_count);

  const preMainnetTop3 = useMemo(() => {
    const pre = overview.chains.filter((c) => PRE_MAINNET_CHAIN_SET.has(c.slug) && c.mainnet_readiness?.level !== 'live');
    const pool = pre.length > 0 ? pre : overview.chains.filter((c) => Boolean(c.mainnet_readiness));
    return [...(pool.length > 0 ? pool : overview.chains)]
      .sort((a, b) => (b.mainnet_readiness?.completed_steps ?? 0) - (a.mainnet_readiness?.completed_steps ?? 0) || (b.smart_inflow_7d || 0) - (a.smart_inflow_7d || 0))
      .slice(0, 3);
  }, [overview.chains]);

  const topAppsChains = useMemo(
    () => [...overview.chains].sort((a, b) => appsOf(b) - appsOf(a) || (b.smart_inflow_7d || 0) - (a.smart_inflow_7d || 0)).slice(0, 3),
    [overview.chains],
  );

  const matrixChains = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const filtered = overview.chains.filter((c) => {
      const isPre = PRE_MAINNET_CHAIN_SET.has(c.slug);
      const groupOk = groupFilter === 'all' || (groupFilter === 'premainnet' ? isPre : !isPre);
      return groupOk && (!q || c.name.toLowerCase().includes(q) || c.slug.toLowerCase().includes(q) || (c.tagline_zh || '').toLowerCase().includes(q) || (c.tagline_en || '').toLowerCase().includes(q));
    });
    const mult = sortDir === 'desc' ? 1 : -1;
    const smartOf = (c: ChainPulseSidebarItem) => (c.smart_inflow_7d ? c.smart_inflow_7d * 1000 : 0) + c.smart_endorsements_count;
    const readyOf = (c: ChainPulseSidebarItem) => c.mainnet_readiness ? c.mainnet_readiness.completed_steps : (PRE_MAINNET_CHAIN_SET.has(c.slug) ? 0 : 6);
    return [...filtered].sort((a, b) => {
      if (groupFilter === 'premainnet' && sortBy === 'smart') {
        const diff = (b.mainnet_readiness?.completed_steps ?? 0) - (a.mainnet_readiness?.completed_steps ?? 0);
        if (diff !== 0) return mult * diff;
      }
      if (sortBy === 'chain') return mult * b.name.localeCompare(a.name);
      if (sortBy === 'readiness') return mult * (readyOf(b) - readyOf(a) || smartOf(b) - smartOf(a));
      if (sortBy === 'apps') return mult * (appsOf(b) - appsOf(a) || b.sa_count - a.sa_count);
      return mult * (smartOf(b) - smartOf(a) || appsOf(b) - appsOf(a));
    });
  }, [groupFilter, overview.chains, searchQuery, sortBy, sortDir]);

  const filteredFeed = useMemo(() => {
    let list = feedFilter === 'all' ? overview.global_hot_feed : overview.global_hot_feed.filter((i) => i.kind === feedFilter);
    if (trackedOnly && trackedHandles?.size) list = list.filter((i) => Boolean(i.project_handle && trackedHandles.has(i.project_handle.toLowerCase())));
    return list.slice(0, 10);
  }, [feedFilter, overview.global_hot_feed, trackedOnly, trackedHandles]);

  const handleSort = (col: SortKey) => {
    if (sortBy === col) setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    else { setSortBy(col); setSortDir('desc'); }
  };

  if (loading && overview.chains.length === 0) {
    return (
      <div data-testid="warroom-overview-panel" className="space-y-5" aria-busy="true">
        <div className="h-8 w-64 rounded-lg bg-[var(--surface-sub)] animate-pulse" />
        <div className="h-44 rounded-xl border border-[var(--border)] bg-[var(--surface)] animate-pulse" />
        <div className="h-72 rounded-xl border border-[var(--border)] bg-[var(--surface)] animate-pulse" />
      </div>
    );
  }
  const latestFeed = overview.global_hot_feed[0];

  return (
    <div data-testid="warroom-overview-panel" className="space-y-5">
      {/* Top Clean Masthead Bar */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-baseline gap-2.5 flex-wrap min-w-0">
          <h1 className="ar-heading text-lg font-semibold text-[var(--ink)] m-0">{pick('热门生态总览', 'Hot Ecosystems Overview')}</h1>
          <span className="text-xs text-[var(--muted)] mono-num">{pick(`${spotlights.length} 个专题生态 · ${overview.chains.length} 条重点新链 · ${totalApps.toLocaleString()} 个早鸟应用`, `${spotlights.length} spotlights · ${overview.chains.length} chains · ${totalApps.toLocaleString()} apps`)}</span>
        </div>
        <div className="flex items-center gap-1.5">
          {isOwner && onOpenIncubate && (
            <button type="button" data-testid="overview-incubate-btn" onClick={onOpenIncubate} className="h-8 px-2.5 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] text-xs font-semibold text-[var(--brand)] hover:opacity-90 inline-flex items-center gap-1 ar-ease">
              <Plus size={13} />
              <span>{pick('发现 / 孵化新生态', 'Incubate Ecosystem')}</span>
              {emergingCandidates.length > 0 && <span className="rounded-full bg-[var(--brand)] text-white px-1.5 text-[10px] mono-num">{emergingCandidates.length}</span>}
            </button>
          )}
          <button type="button" onClick={() => onRefresh()} aria-label={pick('刷新', 'Refresh')} title={pick('刷新数据', 'Refresh')} className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center transition-colors duration-150">
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      <WarRoomOverviewSpotlightsStrip
        spotlights={spotlights}
        emergingCandidates={emergingCandidates}
        isOwner={isOwner}
        onSelectChain={onSelectChain}
        onOpenIncubate={onOpenIncubate}
      />

      {/* Two-Column New-Chain Focal Stage (Zero Overlap with Resonance) */}
      <section data-testid="focus-warzone-grid" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] grid grid-cols-1 lg:grid-cols-2 divide-y lg:divide-y-0 lg:divide-x divide-[var(--border-soft)] shadow-[var(--shadow-sm)]">
        <FlowCol title={pick('待上主网抢跑', 'Pre-Mainnet Watch')} subtitle={pick('5 步主网信号盯盘', '5-step launch probe')}>
              {preMainnetTop3.map((c) => {
                const mr = c.mainnet_readiness;
                const sub = mr
                  ? bilingual(mr.short_hint_zh, mr.short_hint_en)
                  : bilingual(c.tagline_zh || '', c.tagline_en || '') || stageText(c, pick);
                return (
                  <FlowRow key={c.slug} chain={c} sub={sub} testId={`focus-warzone-card-${c.slug}`} onSelect={onSelectChain} right={mr ? (
                    <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-semibold mono-num whitespace-nowrap ${readinessPillClass(mr.level)}`}>
                      {mr.has_recent_activity && <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)]" />}
                      <span>{bilingual(mr.badge_zh, mr.badge_en)}</span>
                      <span className="opacity-75">{mr.completed_steps}/{mr.total_steps}</span>
                    </span>
                  ) : (
                    <span className="text-xs text-[var(--muted)]">{stageText(c, pick)}</span>
                  )} />
                );
              })}
            </FlowCol>

            <FlowCol title={pick('新链最热生态', 'Hottest New Ecosystems')} subtitle={pick('早鸟应用数 Top 3', 'Early apps Top 3')}>
              {topAppsChains.map((c) => {
                const appsTotal = appsOf(c);
                const topSector = c.top_sector && CAT_LABEL[c.top_sector] ? (lang === 'en' ? CAT_LABEL[c.top_sector].en : CAT_LABEL[c.top_sector].zh) : stageText(c, pick);
                return (
                  <FlowRow key={c.slug} chain={c} sub={topSector} onSelect={onSelectChain} right={<>
                    <PreviewAppStack apps={c.top_apps_preview} />
                    <span className="text-xs mono-num font-semibold text-[var(--ink)] min-w-[26px] text-right">{appsTotal}</span>
                  </>} />
                );
              })}
            </FlowCol>
          </section>

          {/* Clean New-Chain Comparison Matrix */}
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow-sm)]">
            <div className="px-3.5 sm:px-4 py-3 border-b border-[var(--border-soft)] flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5 flex-wrap">
                <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5 flex-wrap">
                  {([['all', pick('全部新链', 'All New')], ['premainnet', pick('待上主网', 'Pre-Mainnet')], ['live', pick('已开新生态', 'Live New')]] as const).map(([key, lbl]) => (
                    <button key={key} type="button" data-testid={`warroom-group-${key}`} onClick={() => setGroupFilter(key)} className={`h-6 px-2.5 rounded-lg text-xs transition-colors duration-150 ${groupFilter === key ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'}`}>{lbl}</button>
                  ))}
                </div>
                <span className="text-2xs mono-num text-[var(--muted)]">{matrixChains.length}</span>
              </div>
              <div className="relative w-full sm:w-56">
                <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
                <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder={pick('筛选新链…', 'Filter chains…')} className="w-full h-8 sm:h-7 pl-8 pr-7 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)]/70 focus:bg-[var(--surface)] focus:border-[var(--brand-border)] text-xs text-[var(--ink)] placeholder:text-[var(--muted)] outline-none transition-colors duration-150" />
                {searchQuery && <button type="button" aria-label={pick('清空', 'Clear')} onClick={() => setSearchQuery('')} className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]"><X size={12} /></button>}
              </div>
            </div>

            <WarRoomOverviewMobileCards chains={matrixChains} onSelectChain={onSelectChain} onOpenProject={onOpenProject} onOpenUpgrade={onOpenUpgrade} />

            <div className="hidden sm:block overflow-x-auto lg:overflow-visible">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45 text-2xs">
                    <SortTh label={pick('新链', 'Chain')} col="chain" activeCol={sortBy} dir={sortDir} align="left" className="pl-4" onSort={handleSort} />
                    <SortTh label={pick('主网进度 / 阶段', 'Launch Progress')} col="readiness" activeCol={sortBy} dir={sortDir} align="left" onSort={handleSort} />
                    <SortTh label={pick('本周推特聪明钱', 'Twitter Smart Money')} col="smart" activeCol={sortBy} dir={sortDir} onSort={handleSort} />
                    <SortTh label={pick('生态早鸟应用', 'Early Apps')} col="apps" activeCol={sortBy} dir={sortDir} onSort={handleSort} />
                    <th className="py-2.5 pl-2.5 pr-4 font-medium text-right text-[var(--muted)] whitespace-nowrap">{pick('热点赛道', 'Top Sector')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-soft)]">
                  {matrixChains.length === 0 ? (
                    <tr><td colSpan={5} className="py-10 text-center text-xs text-[var(--muted)]">{pick('未找到匹配的新链。', 'No matching chains found.')}</td></tr>
                  ) : matrixChains.map((c) => {
                    const appsTotal = appsOf(c);
                    const subLine = bilingual(c.tagline_zh || '', c.tagline_en || '') || stageText(c, pick);
                    const topSector = c.top_sector && CAT_LABEL[c.top_sector] ? (lang === 'en' ? CAT_LABEL[c.top_sector].en : CAT_LABEL[c.top_sector].zh) : '—';
                    return (
                      <tr
                        key={c.slug}
                        onMouseEnter={() => { if (!peekWarRoomPulseCache(c.slug, lang)) void fetchWarRoomPulse(c.slug, lang).catch(() => {}); }}
                        onClick={() => onSelectChain(c.slug)}
                        className="group hover:bg-[var(--hover)] cursor-pointer transition-colors duration-150"
                      >
                        <td className="py-3 pl-3.5 pr-2.5 border-l-2 border-l-transparent group-hover:border-l-[var(--brand)] transition-colors duration-150">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <ChainIcon slug={c.slug} name={c.name} size={22} />
                            <div className="min-w-0 leading-tight">
                              <div className="ar-heading text-[13px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate transition-colors duration-150">{c.name}</div>
                              <div className="text-2xs text-[var(--muted)] truncate max-w-[260px]">
                                {c.mainnet_readiness ? bilingual(c.mainnet_readiness.short_hint_zh, c.mainnet_readiness.short_hint_en) : subLine}
                              </div>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-2.5 whitespace-nowrap">
                          {c.mainnet_readiness ? (
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[11px] font-semibold mono-num ${readinessPillClass(c.mainnet_readiness.level)}`}>
                              <span>{bilingual(c.mainnet_readiness.badge_zh, c.mainnet_readiness.badge_en)}</span>
                              <span className="opacity-75">{c.mainnet_readiness.completed_steps}/5</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center px-2 py-0.5 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] text-[11px] font-medium text-[var(--ink-2)]">
                              {stageText(c, pick)}
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-2.5 text-right whitespace-nowrap">
                          {c.top_scouts?.length ? (
                            <div className="inline-flex items-center justify-end gap-2">
                              <SmartAvatarStack scouts={c.top_scouts} max={4} size={22} totalHint={0} onOpenProject={onOpenProject} onOpenUpgrade={onOpenUpgrade} />
                              {(c.smart_inflow_7d || c.smart_endorsements_count) > 0 && (
                                <span className="mono-num text-xs font-semibold text-[var(--green)]">+{c.smart_inflow_7d || c.smart_endorsements_count}</span>
                              )}
                            </div>
                          ) : (c.smart_inflow_7d || c.smart_endorsements_count) > 0 ? (
                            <span className="mono-num font-semibold text-[var(--green)]">+{c.smart_inflow_7d || c.smart_endorsements_count}</span>
                          ) : <span className="text-[var(--muted-2)]">—</span>}
                        </td>
                        <td className="py-3 px-2.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center justify-end gap-2">
                            <PreviewAppStack apps={c.top_apps_preview} />
                            <span className="mono-num text-[var(--ink)] font-medium">
                              {appsTotal} <span className="text-[var(--muted)] font-normal">{pick('应用', 'apps')}</span>
                              {c.sa_count > 0 && <span className="text-[var(--brand)] font-normal"> · {c.sa_count} Pre-TGE</span>}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 pl-2.5 pr-4 text-right whitespace-nowrap text-[11.5px] text-[var(--muted)]">
                          {topSector}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>

          {/* Quiet Collapsible New-Chain Events Drawer */}
          <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
            <div className="px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap">
              <button type="button" onClick={() => setFeedOpen((v) => !v)} className="flex items-center gap-2 min-w-0 text-left flex-1">
                <span className="ar-heading text-xs font-semibold text-[var(--ink)] shrink-0">{pick(`新链重要动态 (${overview.global_hot_feed.length})`, `New-Chain Events (${overview.global_hot_feed.length})`)}</span>
                {!feedOpen && latestFeed && <span className="text-2xs text-[var(--muted)] truncate hidden sm:inline">· {latestFeed.display_name}: {cleanWarroomFeedCopy(latestFeed.title_zh, latestFeed)}</span>}
                {feedOpen ? <ChevronUp size={14} className="text-[var(--muted)] shrink-0 ml-auto" /> : <ChevronDown size={14} className="text-[var(--muted)] shrink-0 ml-auto" />}
              </button>
              {feedOpen && (
                <div className="flex items-center gap-1.5 flex-wrap">
                  <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5">
                    {(['all', 'official_signal', 'smart_money', 'funding_or_dev'] as const).map((k) => (
                      <button key={k} type="button" onClick={() => setFeedFilter(k)} className={`h-6 px-2 rounded text-2xs transition-colors duration-150 ${feedFilter === k ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)]' : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'}`}>{k === 'all' ? pick('全部', 'All') : lang === 'en' ? FEED_KIND_META[k].en : FEED_KIND_META[k].zh}</button>
                    ))}
                  </div>
                  {Boolean(trackedHandles?.size) && (
                    <button type="button" data-testid="warroom-overview-tracked-toggle" onClick={() => setTrackedOnly((v) => !v)} className={`h-6 px-2 rounded border text-2xs transition-colors duration-150 ${trackedOnly ? 'bg-[var(--selected)] border-[var(--brand)] font-semibold text-[var(--ink)]' : 'bg-[var(--surface-sub)] border-[var(--border)] text-[var(--muted)] hover:text-[var(--ink)]'}`}>{pick('仅看我追踪', 'Tracked Only')}</button>
                  )}
                </div>
              )}
            </div>
            {feedOpen && (
              <div className="border-t border-[var(--border-soft)] divide-y divide-[var(--border-soft)]">
                {filteredFeed.length === 0 ? (
                  <div className="p-6 text-center text-xs text-[var(--muted)]">{pick('当前筛选条件下暂无最新动态。', 'No live updates under this filter.')}</div>
                ) : filteredFeed.map((item) => {
                  const extUrl = !item.locked ? safeExternalUrl(item.source_url) : null;
                  const cleanTitle = cleanWarroomFeedCopy(item.title_zh, item);
                  return (
                    <div key={item.id} onClick={() => { if (item.locked) onOpenUpgrade(); else if (item.project_handle) onOpenProject(item.project_handle); }} className={`px-4 py-2.5 hover:bg-[var(--hover)] transition-colors duration-150 flex items-center justify-between gap-2 text-xs ${item.locked || item.project_handle ? 'cursor-pointer' : ''}`}>
                      <div className="flex items-center gap-1.5 min-w-0 truncate">
                        {item.locked ? <span className="font-semibold text-[var(--amber-ink)] inline-flex items-center gap-1 shrink-0"><Lock size={11} /><span>{item.display_name}</span></span> : <span className="font-semibold text-[var(--ink)] shrink-0">{item.display_name}</span>}
                        {item.chain_slug && <button type="button" onClick={(e) => { e.stopPropagation(); onSelectChain(item.chain_slug); }} className="text-[var(--muted)] hover:text-[var(--brand)] hover:underline shrink-0">· {item.chain_name || item.chain_slug}</button>}
                        {cleanTitle && <span className="text-[var(--ink-2)] truncate">— {cleanTitle}</span>}
                      </div>
                      <div className="flex items-center gap-2 text-2xs text-[var(--muted)] mono-num shrink-0">
                        <span>{formatRelativeTime(item.occurred_at, lang)}</span>
                        {extUrl && <a href={extUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="hover:text-[var(--brand)] inline-flex items-center gap-0.5"><ExternalLink size={10} /></a>}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
    </div>
  );
}
