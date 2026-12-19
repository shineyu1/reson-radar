import { useI18n } from '../../lib/i18n';
import type { ChainPulseSidebarItem } from '../../types/warroom-pulse';
import { ChainIcon } from '../ChainIcon';
import { CAT_LABEL, fmtCompactUsd, readinessPillClass } from './ecosystem-meta';
import { DeltaText, SmartAvatarStack, formatCompactCount } from './WarRoomMicroViz';

interface WarRoomOverviewMobileCardsProps {
  chains: ChainPulseSidebarItem[];
  onSelectChain: (slug: string) => void;
  onOpenProject: (handle: string) => void;
  onOpenUpgrade: () => void;
}

function stageLabel(c: ChainPulseSidebarItem, pick: (zh: string, en: string) => string): string {
  const st = c.stage ?? (c.stage_kind === 'launch_eve' ? 'testnet' : 'mainnet');
  return st === 'testnet' ? pick('测试网', 'Testnet') : st === 'early_mainnet' ? pick('早期主网', 'Early') : pick('主网', 'Mainnet');
}

export function WarRoomOverviewMobileCards({
  chains,
  onSelectChain,
  onOpenProject,
  onOpenUpgrade,
}: WarRoomOverviewMobileCardsProps) {
  const { lang, pick, bilingual } = useI18n();

  if (chains.length === 0) {
    return (
      <div className="sm:hidden py-10 text-center text-xs text-[var(--muted)]">
        {pick('未找到匹配的公链。', 'No matching chains found.')}
      </div>
    );
  }

  return (
    <div data-testid="warroom-overview-mobile-cards" className="sm:hidden divide-y divide-[var(--border-soft)]">
      {chains.map((c) => {
        const appsTotal = Math.max(c.ecosystem_total_count ?? 0, c.curated_count);
        const subLine = bilingual(c.tagline_zh || '', c.tagline_en || '') || stageLabel(c, pick);
        const tvlText = c.tvl_usd ? fmtCompactUsd(c.tvl_usd) : (c.tvl_label && c.tvl_label !== '—' ? c.tvl_label : '—');
        const tx24 = c.tx_24h ?? c.onchain_pulse?.tx_24h;
        const volText = c.dex_volume_24h && c.dex_volume_24h > 0
          ? fmtCompactUsd(c.dex_volume_24h)
          : tx24 && tx24 > 0
            ? `${formatCompactCount(tx24, lang)} ${pick('笔', 'tx')}`
            : '—';
        const topSector = c.top_sector && CAT_LABEL[c.top_sector]
          ? (lang === 'en' ? CAT_LABEL[c.top_sector].en : CAT_LABEL[c.top_sector].zh)
          : '';
        const inflow = c.smart_inflow_7d || c.smart_endorsements_count;

        return (
          <div
            key={c.slug}
            role="button"
            tabIndex={0}
            onClick={() => onSelectChain(c.slug)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelectChain(c.slug); } }}
            className="px-3.5 py-3 hover:bg-[var(--hover)] active:bg-[var(--hover)] cursor-pointer transition-colors duration-150 space-y-2.5"
          >
            <div className="flex items-start justify-between gap-2.5">
              <div className="flex items-center gap-2.5 min-w-0">
                <ChainIcon slug={c.slug} name={c.name} size={24} />
                <div className="min-w-0 leading-tight">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="ar-heading text-[13.5px] font-semibold text-[var(--ink)] truncate">{c.name}</span>
                    {c.mainnet_readiness ? (
                      <span className={`rounded-full border px-1.5 py-0.2 text-[10px] font-semibold mono-num shrink-0 ${readinessPillClass(c.mainnet_readiness.level)}`}>
                        {bilingual(c.mainnet_readiness.badge_zh, c.mainnet_readiness.badge_en)} {c.mainnet_readiness.completed_steps}/5
                      </span>
                    ) : (
                      <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--muted)] shrink-0">
                        {stageLabel(c, pick)}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] truncate mt-0.5">
                    {c.mainnet_readiness ? bilingual(c.mainnet_readiness.short_hint_zh, c.mainnet_readiness.short_hint_en) : subLine}
                  </div>
                </div>
              </div>

              <div className="shrink-0 flex items-center gap-1.5">
                {c.top_scouts?.length ? (
                  <SmartAvatarStack
                    scouts={c.top_scouts}
                    max={3}
                    size={20}
                    totalHint={c.smart_inflow_7d || undefined}
                    onOpenProject={onOpenProject}
                    onOpenUpgrade={onOpenUpgrade}
                  />
                ) : inflow > 0 ? (
                  <span className="rounded-md bg-[var(--green-soft)] px-1.5 py-0.5 text-[11px] mono-num font-semibold text-[var(--green)]">
                    +{inflow}
                  </span>
                ) : null}
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 rounded-lg bg-[var(--surface-sub)]/65 px-2.5 py-1.5 text-[11px]">
              <div className="min-w-0">
                <div className="text-[10px] text-[var(--muted)]">TVL</div>
                <div className="mono-num font-semibold text-[var(--ink)] truncate flex items-baseline gap-1">
                  <span>{tvlText}</span>
                  <DeltaText value={c.tvl_change_7d ?? c.onchain_pulse?.tvl_change_7d_pct} className="text-[10px]" />
                </div>
              </div>
              <div className="min-w-0">
                <div className="text-[10px] text-[var(--muted)]">{pick('24h 活跃', '24h Vol')}</div>
                <div className="mono-num font-medium text-[var(--ink-2)] truncate">{volText}</div>
              </div>
              <div className="min-w-0 text-right">
                <div className="text-[10px] text-[var(--muted)] truncate">{topSector || pick('生态应用', 'Apps')}</div>
                <div className="mono-num font-medium text-[var(--ink)] truncate">
                  {appsTotal}
                  {c.sa_count > 0 && <span className="text-[var(--brand)]"> · {c.sa_count}早</span>}
                </div>
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
