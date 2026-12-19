import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowUpDown, Check, ExternalLink, LayoutGrid, Lock, Plus, Search, Sparkles, Table2, X } from 'lucide-react';
import { formatFollowers, formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { EcosystemAppItem, EcosystemCategoryId, EcosystemRole } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';
import { CAT_LABEL, ECOSYSTEM_CATEGORIES, ROLE_META, fmtCompactUsd } from './ecosystem-meta';
import { WarRoomEcosystemTable, type EcosystemSortKey } from './WarRoomEcosystemTable';
import { MiniSparkline } from './WarRoomMicroViz';

interface WarRoomEcosystemGridProps {
  items: EcosystemAppItem[];
  isPro: boolean;
  trackedHandles: Set<string>;
  selectedCategory?: 'all' | EcosystemCategoryId;
  onSelectCategory?: (cat: 'all' | EcosystemCategoryId) => void;
  onOpenProject: (handle: string) => void;
  onToggleTrack: (handle: string) => void;
  onOpenUpgrade: () => void;
}

export function WarRoomEcosystemGrid({
  items, isPro, trackedHandles, selectedCategory, onSelectCategory,
  onOpenProject, onToggleTrack, onOpenUpgrade,
}: WarRoomEcosystemGridProps) {
  const { lang, pick, bilingual } = useI18n();
  const [internalCategory, setInternalCategory] = useState<'all' | EcosystemCategoryId>('all');
  const [role, setRole] = useState<'all' | EcosystemRole>('all');
  const [nativeOnly, setNativeOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [sortBy, setSortBy] = useState<EcosystemSortKey>('weight');
  const [viewMode, setViewMode] = useState<'grid' | 'table'>(() => (items.length > 4 ? 'table' : 'grid'));
  const [visibleLimit, setVisibleLimit] = useState(40);

  useEffect(() => {
    setViewMode(items.length > 4 ? 'table' : 'grid');
  }, [items.length > 4]);

  const category = selectedCategory ?? internalCategory;
  const handleSelectCategory = (next: 'all' | EcosystemCategoryId) => {
    setInternalCategory(next);
    onSelectCategory?.(next);
    setVisibleLimit(36);
  };

  useEffect(() => {
    if (selectedCategory !== undefined) {
      setInternalCategory(selectedCategory);
      setVisibleLimit(36);
    }
  }, [selectedCategory]);

  const { catCounts, roleCounts } = useMemo(() => {
    const cc: Record<string, number> = { all: items.length };
    const rc: Record<string, number> = { all: items.length };
    for (const it of items) {
      cc[it.category] = (cc[it.category] || 0) + 1;
      rc[it.role] = (rc[it.role] || 0) + 1;
    }
    return { catCounts: cc, roleCounts: rc };
  }, [items]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = items.filter((it) => {
      if (category !== 'all' && it.category !== category) return false;
      if (role !== 'all' && it.role !== role) return false;
      if (nativeOnly && !it.is_native) return false;
      if (q) {
        const hay = `${it.display_name} ${it.handle || ''} ${it.one_liner_zh} ${it.one_liner_en} ${it.token_symbol}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (sortBy === 'weight') return list;
    return [...list].sort((a, b) => {
      if (sortBy === 'followers') return (b.followers_count || 0) - (a.followers_count || 0);
      if (sortBy === 'surge') return (b.followers_24h_pct || 0) - (a.followers_24h_pct || 0);
      if (sortBy === 'tvl') return (b.tvl_usd || 0) - (a.tvl_usd || 0);
      if (sortBy === 'volume') return (b.volume_24h || 0) - (a.volume_24h || 0);
      if (sortBy === 'smart') return (b.smart_count || 0) - (a.smart_count || 0);
      return (b.latest_signal_at || '').localeCompare(a.latest_signal_at || '');
    });
  }, [category, items, nativeOnly, query, role, sortBy]);

  const visibleItems = filtered.slice(0, visibleLimit);

  const openCard = (item: EcosystemAppItem) => {
    if (item.locked) { onOpenUpgrade(); return; }
    if (item.handle && item.source !== 'defillama') { onOpenProject(item.handle); return; }
    const ext = safeExternalUrl(item.website_url) || (item.handle ? `https://x.com/${encodeURIComponent(item.handle)}` : null);
    if (ext) window.open(ext, '_blank', 'noopener,noreferrer');
  };

  return (
    <section data-testid="warroom-leaderboard" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      {/* Row 1: Category Pills synced with Cockpit Heatbar */}
      <div className="px-4 pt-3.5 pb-2.5 border-b border-[var(--border-soft)] flex items-center gap-1.5 flex-wrap">
        <button
          type="button" onClick={() => handleSelectCategory('all')}
          className={`h-7 px-2.5 rounded-full border text-xs inline-flex items-center gap-1.5 ar-ease ${
            category === 'all' ? 'border-[var(--brand-border)] bg-[var(--selected)] text-[var(--ink)] font-semibold' : 'border-[var(--border)] bg-[var(--bg)] text-[var(--muted)] hover:text-[var(--ink)]'
          }`}
        >
          <span>{pick('全部赛道', 'All')}</span>
          <span className="mono-num text-2xs opacity-80">{catCounts.all || 0}</span>
        </button>
        {ECOSYSTEM_CATEGORIES.filter((c) => (catCounts[c.id] || 0) > 0).map((c) => (
          <button
            key={c.id} type="button" onClick={() => handleSelectCategory(category === c.id ? 'all' : c.id)}
            className={`h-7 px-2.5 rounded-full border text-xs inline-flex items-center gap-1.5 ar-ease ${
              category === c.id ? 'border-[var(--brand-border)] bg-[var(--selected)] text-[var(--ink)] font-semibold' : 'border-[var(--border)] bg-[var(--bg)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--ink)]'
            }`}
          >
            <span>{lang === 'en' ? c.en : c.zh}</span>
            <span className="mono-num text-2xs text-[var(--muted)]">{catCounts[c.id]}</span>
          </button>
        ))}
      </div>

      {/* Row 2: Role Filter + Native-only + Search + Sort + Grid/Table Switcher */}
      <div className="px-3.5 sm:px-4 py-2.5 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/35 flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2 flex-wrap max-w-full">
          <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5 max-w-full overflow-x-auto no-scrollbar">
            {(['all', 'core_infra', 'pre_tge_gem', 'live_token', 'observation_newcomer'] as const).map((r) => {
              const cnt = roleCounts[r] || 0;
              if (r !== 'all' && cnt === 0) return null;
              return (
                <button
                  key={r} type="button" onClick={() => { setRole(r); setVisibleLimit(36); }}
                  className={`h-6 px-2.5 rounded text-xs inline-flex items-center gap-1 ar-ease ${
                    role === r ? 'bg-[var(--surface-elev)] font-semibold text-[var(--ink)] shadow-2xs' : 'font-medium text-[var(--muted)] hover:text-[var(--ink)]'
                  }`}
                >
                  <span>{r === 'all' ? pick('全部', 'All') : lang === 'en' ? ROLE_META[r].en : ROLE_META[r].zh}</span>
                  <span className="mono-num text-2xs opacity-75">{cnt}</span>
                </button>
              );
            })}
          </div>
          <button
            type="button" aria-pressed={nativeOnly} onClick={() => setNativeOnly((v) => !v)}
            className={`h-7 px-2.5 rounded-full border text-xs inline-flex items-center gap-1.5 ar-ease ${
              nativeOnly ? 'border-[var(--brand)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold' : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--brand-border)]'
            }`}
          >
            <Sparkles size={11} />
            <span>{pick('本链原生 Only', 'Native Only')}</span>
          </button>
        </div>

        <div className="flex items-center gap-2 flex-wrap flex-1 sm:flex-initial justify-end">
          <div className="relative min-w-[170px] flex-1 sm:w-48 sm:flex-initial">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--muted)] pointer-events-none" />
            <input
              type="text" value={query} onChange={(e) => setQuery(e.target.value)}
              placeholder={pick('搜索项目名、简介或 X…', 'Search apps or @handle…')}
              className="w-full h-7 pl-7 pr-6 rounded-md border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none focus:border-[var(--brand)]"
            />
            {query && (
              <button type="button" onClick={() => setQuery('')} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[var(--muted)] hover:text-[var(--ink)]">
                <X size={12} />
              </button>
            )}
          </div>
          <div className="inline-flex items-center gap-1">
            <ArrowUpDown size={11} className="text-[var(--muted)]" />
            <select
              aria-label={pick('排序方式', 'Sort by')} value={sortBy} onChange={(e) => setSortBy(e.target.value as EcosystemSortKey)}
              className="h-7 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-xs text-[var(--ink)] focus:outline-none focus:border-[var(--brand)]"
            >
              <option value="weight">{pick('综合推荐', 'Recommended')}</option>
              <option value="smart">{pick('推特聪明钱最多', 'Most Smart Money')}</option>
              <option value="surge">{pick('24h 涨粉最快', '24h Growth')}</option>
              <option value="followers">{pick('粉丝规模', 'Followers')}</option>
              <option value="latest">{pick('最新动态', 'Latest Active')}</option>
              <option value="tvl">{pick('TVL 规模', 'Highest TVL')}</option>
            </select>
          </div>
          <div className="ar-sunken inline-flex items-center p-0.5 gap-0.5">
            <button type="button" data-testid="warroom-apps-view-table" title={pick('紧凑列表（推荐）', 'Compact List')} onClick={() => setViewMode('table')} className={`h-6 w-7 rounded inline-flex items-center justify-center ar-ease ${viewMode === 'table' ? 'bg-[var(--surface-elev)] text-[var(--ink)] shadow-2xs' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>
              <Table2 size={13} />
            </button>
            <button type="button" data-testid="warroom-apps-view-grid" title={pick('卡片网格', 'Card Grid')} onClick={() => setViewMode('grid')} className={`h-6 w-7 rounded inline-flex items-center justify-center ar-ease ${viewMode === 'grid' ? 'bg-[var(--surface-elev)] text-[var(--ink)] shadow-2xs' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}>
              <LayoutGrid size={13} />
            </button>
          </div>
        </div>
      </div>

      {/* Main Content */}
      {filtered.length === 0 ? (
        <div className="p-8 sm:p-10 text-center space-y-2.5">
          <div className="text-xs text-[var(--muted)]">
            {pick('当前筛选条件下暂无匹配的生态应用，试试放宽赛道或关键词条件。', 'No ecosystem apps match your filters.')}
          </div>
          {(category !== 'all' || role !== 'all' || nativeOnly || query.trim() !== '') && (
            <button
              type="button"
              onClick={() => { handleSelectCategory('all'); setRole('all'); setNativeOnly(false); setQuery(''); }}
              className="h-7 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease"
            >
              {pick('重置筛选条件', 'Reset filters')}
            </button>
          )}
        </div>
      ) : viewMode === 'grid' ? (
        <div className="p-4 grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {visibleItems.map((item) => {
            const rm = ROLE_META[item.role];
            const cm = CAT_LABEL[item.category];
            const isTracked = Boolean(item.handle && trackedHandles.has(item.handle.toLowerCase()));
            const webUrl = !item.locked ? safeExternalUrl(item.website_url) : null;
            const xUrl = !item.locked && item.handle ? `https://x.com/${encodeURIComponent(item.handle)}` : null;
            const roleText = item.role === 'pre_tge_gem' && item.grade ? `${item.grade} ${pick('早鸟', 'Gem')}` : lang === 'en' ? rm.en : rm.zh;
            const hasVol = Boolean(item.volume_24h && item.volume_24h > 0);
            const hasSpark = Boolean(item.sparkline_7d && item.sparkline_7d.length >= 2);
            const hasSevereRisk = Boolean(item.risk_note_zh && /(?:高危|钓鱼|被盗|黑客|跑路|蜜罐|骗局|\bscam\b|\bphishing\b|\bexploit\b|rug\s*pull)/i.test(item.risk_note_zh));
            const warnTip = !item.locked
              ? hasSevereRisk
                ? item.risk_note_zh
                : item.has_rename_flag
                  ? pick('近期检测到改名/品牌变更记录，请核实官方渠道', 'Recent rename detected — verify official channels')
                  : ''
              : '';
            return (
              <div
                key={item.id} onClick={() => openCard(item)}
                className="group rounded-xl border border-[var(--border-soft)] bg-[var(--bg)]/55 hover:bg-[var(--surface-sub)]/70 hover:border-[var(--brand-border)] p-3.5 flex flex-col justify-between gap-2.5 cursor-pointer ar-ease"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <Avatar src={item.avatar_url} handle={item.locked ? null : item.handle} name={item.display_name} size={34} locked={item.locked} />
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="ar-heading text-sm font-semibold text-[var(--ink)] truncate">{item.display_name}</span>
                          {item.token_symbol && !item.locked && <span className="text-2xs mono-num font-medium text-[var(--muted)] shrink-0">${item.token_symbol}</span>}
                        </div>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span className={`rounded border px-1.5 py-0 text-[10px] font-medium ${rm.cls}`}>{roleText}</span>
                          {item.is_native && <span className="text-[10px] text-[var(--ink-2)]">{pick('原生', 'Native')}</span>}
                          <span className="text-[10px] text-[var(--muted)] truncate">{lang === 'en' ? cm.en : cm.zh}</span>
                        </div>
                      </div>
                    </div>
                    {warnTip && (
                      <span title={warnTip} className="shrink-0 text-[var(--amber-ink)] p-0.5 rounded hover:bg-[var(--amber-soft)]">
                        <AlertTriangle size={13} />
                      </span>
                    )}
                  </div>

                  <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed line-clamp-2 min-h-[2.4rem]">
                    {bilingual(item.one_liner_zh, item.one_liner_en) || pick('生态应用信息持续补充中。', 'Ecosystem profile updating.')}
                  </p>

                  {/* Hairline-separated Metrics + Inline Sparkline (zero nested card cage) */}
                  <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2">
                    <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-2xs mono-num min-w-0">
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--muted)] mr-1">{item.tvl_usd ? 'TVL' : pick('共振', 'Res')}</span>
                        <span className="font-semibold text-[var(--ink)]">{item.tvl_usd ? fmtCompactUsd(item.tvl_usd) : item.signal_score > 0 ? item.signal_score : '—'}</span>
                      </span>
                      {hasVol && (
                        <span className="whitespace-nowrap">
                          <span className="text-[var(--muted)] mr-1">{pick('24h成交', '24h')}</span>
                          <span className="font-semibold text-[var(--ink)]">{fmtCompactUsd(item.volume_24h)}</span>
                        </span>
                      )}
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--muted)] mr-1">{pick('粉', 'Fol')}</span>
                        <span className="font-semibold text-[var(--ink)]">{item.followers_count > 0 ? formatFollowers(item.followers_count) : '—'}</span>
                        {item.followers_24h_pct >= 5 && <span className="ml-1 text-[var(--green)]">+{Math.round(item.followers_24h_pct)}%</span>}
                      </span>
                      <span className="whitespace-nowrap">
                        <span className="text-[var(--muted)] mr-1">{pick('聪明钱', 'SM')}</span>
                        <span className={`font-semibold ${item.smart_count > 0 ? 'text-[var(--brand)]' : 'text-[var(--muted)]'}`}>{item.smart_count}</span>
                      </span>
                    </div>
                    {hasSpark && <MiniSparkline data={item.sparkline_7d} width={52} height={18} />}
                  </div>

                  {!item.locked && item.fresh_change_zh && (
                    <div className="text-2xs text-[var(--ink-2)] flex items-center gap-1.5 min-w-0">
                      <span className="ar-dot bg-[var(--green)] shrink-0" />
                      <span className="truncate">{item.fresh_change_zh}</span>
                    </div>
                  )}

                  {item.latest_signal_zh && !item.locked && (
                    <div className="text-2xs text-[var(--ink-2)] flex items-center gap-1.5 min-w-0">
                      <span className="ar-dot bg-[var(--brand)] shrink-0" />
                      <span className="truncate flex-1">{item.latest_signal_zh}</span>
                      {item.latest_signal_at && <span className="text-[10px] mono-num text-[var(--muted)] shrink-0">{formatRelativeTime(item.latest_signal_at, lang)}</span>}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 text-2xs">
                  <div className="flex items-center gap-1 min-w-0">
                    {webUrl && (
                      <a href={webUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="h-6 px-2 rounded-md text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center gap-1 ar-ease">
                        <span>{pick('官网', 'Site')}</span><ExternalLink size={9} className="opacity-60" />
                      </a>
                    )}
                    {xUrl && (
                      <a href={xUrl} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="h-6 px-2 rounded-md text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center gap-1 ar-ease">
                        <span>X</span><ExternalLink size={9} className="opacity-60" />
                      </a>
                    )}
                  </div>
                  {item.locked ? (
                    <span className="h-6 px-2 rounded border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)] inline-flex items-center gap-1 font-medium"><Lock size={10} /><span>Pro</span></span>
                  ) : item.handle && item.source !== 'defillama' ? (
                    <button
                      type="button" onClick={(e) => { e.stopPropagation(); onToggleTrack(item.handle!); }}
                      className={`h-6 px-2 rounded border inline-flex items-center gap-1 font-medium ar-ease ${isTracked ? 'bg-[var(--accent-btn-bg)] border-transparent text-[var(--accent-btn-fg)]' : 'bg-[var(--surface)] border-[var(--border)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--ink)]'}`}
                    >
                      {!isPro && !isTracked ? <Lock size={10} /> : isTracked ? <Check size={10} /> : <Plus size={10} />}
                      <span>{isTracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
                    </button>
                  ) : (
                    <span className="text-[10px] text-[var(--muted)] mono-num">DefiLlama</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <WarRoomEcosystemTable items={visibleItems} isPro={isPro} trackedHandles={trackedHandles} onSort={setSortBy} onOpenCard={openCard} onToggleTrack={onToggleTrack} />
      )}

      {filtered.length > visibleLimit && (
        <div className="px-4 py-3 border-t border-[var(--border-soft)] text-center">
          <button type="button" onClick={() => setVisibleLimit((n) => n + 36)} className="h-7 px-4 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease">
            {pick(`加载更多（已显示 ${visibleLimit} / ${filtered.length}）`, `Load more (${visibleLimit} / ${filtered.length})`)}
          </button>
        </div>
      )}
    </section>
  );
}
