import { useEffect, useMemo, useState } from 'react';
import { X } from 'lucide-react';
import { safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { ChainSmartMoneyMigration, EcosystemCategoryId, HotProjectItem, SectorHeatItem } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';
import { CAT_LABEL, fmtCompactUsd } from './ecosystem-meta';
import { DeltaText, MiniSparkline } from './WarRoomMicroViz';

interface WarRoomChainCockpitProps {
  chainSlug: string;
  sectorHeat?: SectorHeatItem[];
  hotProjects?: HotProjectItem[];
  smartMigration?: ChainSmartMoneyMigration;
  selectedCategory: 'all' | EcosystemCategoryId;
  onSelectCategory: (cat: 'all' | EcosystemCategoryId) => void;
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
}

type HeatMode = 'capital' | 'early';

const SECTOR_COLOR: Record<EcosystemCategoryId, string> = {
  dex_trading: '#7C65E8', lending_stable: '#10B981', launchpad_meme: '#F59E0B', rwa_stocks: '#0EA5E9',
  ai_compute: '#14B8A6', infra_bridge: '#6366F1', gaming_nft: '#A78BFA', tools_community: '#64748B',
};

export function WarRoomChainCockpit({
  chainSlug, sectorHeat, hotProjects,
  selectedCategory, onSelectCategory, onOpenProject, onOpenUpgrade,
}: WarRoomChainCockpitProps) {
  const { lang, pick, bilingual } = useI18n();
  const sectors = sectorHeat ?? [];
  const top5 = (hotProjects ?? []).slice(0, 5);

  const hasCapitalSignal = useMemo(
    () => sectors.some((s) => s.capital_share_pct > 0 || s.volume_24h > 0 || s.tvl_usd > 0),
    [sectors]
  );

  const [heatMode, setHeatMode] = useState<HeatMode>('early');
  const [hoveredCat, setHoveredCat] = useState<EcosystemCategoryId | null>(null);

  useEffect(() => {
    setHeatMode('early');
    setHoveredCat(null);
  }, [chainSlug]);

  const rankedSectors = useMemo(() => {
    const getShare = (s: SectorHeatItem) => (heatMode === 'capital' ? s.capital_share_pct : s.early_share_pct);
    return sectors
      .map((s) => ({ ...s, share: getShare(s) }))
      .filter((s) => s.share > 0)
      .sort((a, b) => b.share - a.share);
  }, [heatMode, sectors]);

  if (sectors.length === 0 && top5.length === 0) return null;

  const catName = (id: EcosystemCategoryId) => (lang === 'en' ? CAT_LABEL[id].en : CAT_LABEL[id].zh);
  const toggleCategory = (cat: EcosystemCategoryId) => onSelectCategory(selectedCategory === cat ? 'all' : cat);

  const focusSector =
    rankedSectors.find((s) => s.category === hoveredCat) ??
    rankedSectors.find((s) => s.category === selectedCategory) ??
    rankedSectors[0] ??
    null;

  const readoutMetrics: string[] = [];
  if (focusSector) {
    readoutMetrics.push(pick(`占 ${focusSector.share.toFixed(1)}%`, `${focusSector.share.toFixed(1)}% share`));
    if (heatMode === 'capital') {
      if (focusSector.volume_24h > 0) readoutMetrics.push(`${pick('24h 成交 ', '24h Vol ')}${fmtCompactUsd(focusSector.volume_24h)}`);
      if (focusSector.fees_24h > 0) readoutMetrics.push(`${pick('协议费 ', 'Fees ')}${fmtCompactUsd(focusSector.fees_24h)}`);
      if (focusSector.volume_24h <= 0 && focusSector.tvl_usd > 0) readoutMetrics.push(`TVL ${fmtCompactUsd(focusSector.tvl_usd)}`);
    } else {
      readoutMetrics.push(pick(`${focusSector.pre_tge_count} 早鸟`, `${focusSector.pre_tge_count} Pre-TGE`));
      readoutMetrics.push(pick(`${focusSector.smart_total} 位聪明账号`, `${focusSector.smart_total} smart`));
    }
    if (focusSector.top_protocols.length > 0) {
      readoutMetrics.push(`${pick('代表：', 'Top: ')}${focusSector.top_protocols.slice(0, 3).join(' / ')}`);
    }
  }

  const openHotTile = (h: HotProjectItem) => {
    if (h.locked) { onOpenUpgrade(); return; }
    if (h.handle) { onOpenProject(h.handle); return; }
    const url = safeExternalUrl(h.website_url);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  };

  return (
    <section data-testid="warroom-chain-cockpit" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden flex flex-col justify-between">
      <div className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <h2 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0">
              {pick('本链赛道分布与热门应用', 'Sector Distribution & Hot Apps')}
            </h2>
            {selectedCategory !== 'all' && (
              <button
                type="button" onClick={() => onSelectCategory('all')}
                className="h-5 px-2 rounded-full bg-[var(--selected)] border border-[var(--selected-border)] text-[11px] font-medium text-[var(--brand)] inline-flex items-center gap-1 hover:opacity-85 ar-ease"
              >
                <span>{pick('正在筛选：', 'Filter: ')}{catName(selectedCategory)}</span>
                <X size={10} />
              </button>
            )}
          </div>
          {hasCapitalSignal && (
            <div className="ar-sunken inline-flex items-center p-0.5 text-2xs">
              <button
                type="button" onClick={() => setHeatMode('early')}
                className={`h-6 px-2.5 rounded-md font-medium ar-ease ${heatMode === 'early' ? 'bg-[var(--surface-elev)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}
              >
                {pick('早鸟与关注热度', 'Early Heat')}
              </button>
              <button
                type="button" onClick={() => setHeatMode('capital')}
                className={`h-6 px-2.5 rounded-md font-medium ar-ease ${heatMode === 'capital' ? 'bg-[var(--surface-elev)] text-[var(--ink)] shadow-[var(--shadow-sm)]' : 'text-[var(--muted)] hover:text-[var(--ink)]'}`}
              >
                {pick('资金流向', 'Capital Flow')}
              </button>
            </div>
          )}
        </div>

        {rankedSectors.length > 0 && (
          <div className="space-y-2" onMouseLeave={() => setHoveredCat(null)}>
            <div className="h-2.5 rounded-full overflow-hidden flex gap-[2px] bg-[var(--surface-sub)] p-[1px]">
              {rankedSectors.map((s) => {
                const isSelected = selectedCategory === s.category;
                const dimmed = selectedCategory !== 'all' && !isSelected;
                return (
                  <button
                    key={s.category} type="button"
                    style={{ width: `${Math.max(4, s.share)}%`, backgroundColor: SECTOR_COLOR[s.category] }}
                    onMouseEnter={() => setHoveredCat(s.category)}
                    onClick={() => toggleCategory(s.category)}
                    title={`${catName(s.category)} · ${s.share.toFixed(1)}%`}
                    className={`h-full first:rounded-l-full last:rounded-r-full ar-ease ${dimmed ? 'opacity-25 hover:opacity-65' : 'opacity-90 hover:opacity-100'}`}
                  />
                );
              })}
            </div>

            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-xs">
              {rankedSectors.map((s) => {
                const isSelected = selectedCategory === s.category;
                return (
                  <button
                    key={s.category} type="button"
                    onMouseEnter={() => setHoveredCat(s.category)}
                    onClick={() => toggleCategory(s.category)}
                    className={`inline-flex items-center gap-1.5 py-0.5 rounded ar-ease ${isSelected ? 'text-[var(--brand)] font-semibold' : 'text-[var(--ink-2)] hover:text-[var(--ink)]'}`}
                  >
                    <span className="h-2 w-2 rounded-full shrink-0" style={{ backgroundColor: SECTOR_COLOR[s.category] }} />
                    <span>{catName(s.category)}</span>
                    <span className="mono-num text-[11px] text-[var(--muted)]">{s.app_count}</span>
                  </button>
                );
              })}
            </div>

            {focusSector && (
              <div className="text-[11.5px] text-[var(--muted)] truncate">
                <span className="font-semibold text-[var(--ink-2)] mr-1.5">{catName(focusSector.category)}</span>
                <span>{readoutMetrics.join(' · ')}</span>
              </div>
            )}
          </div>
        )}
      </div>

      {top5.length > 0 && (
        <div className="border-t border-[var(--border-soft)] bg-[var(--surface-sub)]/35 px-4 py-3 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="ar-heading text-xs font-semibold text-[var(--ink)]">{pick('本链此刻最火 Top 5', 'Hottest Top 5 Right Now')}</span>
            <span className="text-[11px] text-[var(--muted-2)] hidden sm:inline">{pick('点击应用查看详情或直达官网', 'Click to inspect')}</span>
          </div>
          <div className="flex items-stretch gap-2 overflow-x-auto no-scrollbar pb-0.5">
            {top5.map((h) => {
              const reason = bilingual(h.hot_reason_zh, h.hot_reason_en) || h.metric_primary;
              return (
                <button
                  key={h.id} type="button" title={`${h.display_name} · ${reason}`} onClick={() => openHotTile(h)}
                  className="min-w-[162px] flex-1 rounded-lg bg-[var(--surface)] hover:bg-[var(--hover)] ring-1 ring-[var(--border-soft)] hover:ring-[var(--brand-border)] px-2.5 py-2 text-left flex flex-col justify-between gap-1.5 ar-ease hover:-translate-y-[1px]"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <Avatar src={h.avatar_url} handle={h.locked ? null : h.handle} name={h.display_name} size={24} locked={h.locked} />
                      <span className="text-xs font-semibold text-[var(--ink)] truncate">{h.display_name}</span>
                    </div>
                    <MiniSparkline data={h.sparkline_7d} width={44} height={16} />
                  </div>
                  <div className="flex items-center justify-between gap-1.5 min-w-0 text-[11px]">
                    <span className="text-[var(--ink-2)] mono-num font-medium truncate">{h.metric_primary || reason}</span>
                    <DeltaText value={h.metric_delta_pct} className="text-[11px] shrink-0" />
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
