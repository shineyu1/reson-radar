import { useState } from 'react';
import { ArrowLeftRight, Check, Compass, Copy, Droplets, ExternalLink, Fuel, Globe, Layers, ShieldCheck } from 'lucide-react';
import { copyTextSafe, formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { OfficialAnchorItem } from '../../types/domain';
import type {
  ChainOnchainFlowMetrics,
  ChainOnchainPulseSnapshot,
  ChainPassport,
  ChainPulseBriefing,
  SingleChainPulseResponse,
} from '../../types/warroom-pulse';
import { ChainIcon } from '../ChainIcon';
import { fmtCompactUsd } from './ecosystem-meta';
import { DeltaText, formatCompactCount } from './WarRoomMicroViz';

interface WarRoomChainPassportProps {
  slug: string;
  chainName: string;
  passport?: ChainPassport;
  metrics: SingleChainPulseResponse['metrics'];
  ecosystemTotalCount: number;
  coreInfraCount: number;
  preTgeCount: number;
  tvlLabel: string;
  onchainPulse?: ChainOnchainPulseSnapshot;
  onchainFlow?: ChainOnchainFlowMetrics;
  smartInflow7d?: number;
  briefing: ChainPulseBriefing | null;
  officialAnchors: OfficialAnchorItem[];
  updatedIso?: string | null;
}

const RAIL_LINK_CLS =
  'h-6 px-2 rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)]/65 text-2xs font-medium text-[var(--ink-2)] hover:text-[var(--brand)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)] inline-flex items-center gap-1 ar-ease';
const RAIL_META_CLS = 'h-6 px-2 rounded-md text-2xs text-[var(--muted)] inline-flex items-center gap-1 mono-num';

export function WarRoomChainPassport({
  slug, chainName, passport, metrics, ecosystemTotalCount, coreInfraCount, preTgeCount,
  tvlLabel, onchainPulse, onchainFlow, smartInflow7d, briefing, officialAnchors, updatedIso,
}: WarRoomChainPassportProps) {
  const { lang, pick, bilingual } = useI18n();
  const [copiedRpc, setCopiedRpc] = useState(false);

  const stage = passport?.stage ?? (onchainPulse?.stage_kind === 'launch_eve' ? 'testnet' : 'mainnet');
  const stageMeta =
    stage === 'testnet'
      ? { text: pick('测试网阶段', 'Testnet'), dotCls: 'bg-[var(--amber)]', textCls: 'text-[var(--amber-ink)]' }
      : stage === 'early_mainnet'
        ? { text: pick('主网早期', 'Early Mainnet'), dotCls: 'bg-[var(--brand)]', textCls: 'text-[var(--brand)]' }
        : { text: pick('主网已开放', 'Live Mainnet'), dotCls: 'bg-[var(--green)]', textCls: 'text-[var(--green)]' };

  const tagline = bilingual(passport?.tagline_zh || '', passport?.tagline_en || '');
  const rpcUrl = passport?.rpc_url || '';
  const officialLinks = [
    { href: safeExternalUrl(passport?.website_url), label: pick('官网', 'Website'), Icon: Globe },
    { href: passport?.official_x ? `https://x.com/${encodeURIComponent(passport.official_x)}` : null, label: pick('官推 X', 'Official X'), Icon: null },
    { href: safeExternalUrl(passport?.bridge_url), label: pick('官方跨链桥', 'Bridge'), Icon: ArrowLeftRight },
    { href: safeExternalUrl(passport?.faucet_url), label: pick('测试领水', 'Faucet'), Icon: Droplets },
    { href: safeExternalUrl(passport?.explorer_url), label: pick('区块浏览器', 'Explorer'), Icon: Compass },
  ].filter((l): l is { href: string; label: string; Icon: typeof Globe | null } => Boolean(l.href));

  const knownHrefs = new Set(officialLinks.map((l) => l.href));
  const extraAnchors = officialAnchors.filter((a) => {
    const val = typeof a.value === 'string' ? a.value.trim() : '';
    const href = a.href !== undefined ? a.href : safeExternalUrl(val);
    if (href && knownHrefs.has(href)) return false;
    const lbl = String(a.label_zh || a.label || '').trim().toUpperCase();
    if (/^(ETH|SOL|BNB|BTC|HYPE|MON|SUI|TON|AVAX|POL|BERA|OKB|STRK)$/.test(lbl)) return false;
    return Boolean(href || (val && !val.includes('[object Object]')));
  });

  const handleCopyRpc = () => {
    if (!rpcUrl) return;
    void copyTextSafe(rpcUrl);
    setCopiedRpc(true);
    window.setTimeout(() => setCopiedRpc(false), 1800);
  };

  const rawTvl = tvlLabel && tvlLabel !== '—' ? tvlLabel : onchainPulse?.tvl_label && onchainPulse.tvl_label !== '—' ? onchainPulse.tvl_label : '';
  const hasRealTvl = Boolean(rawTvl && rawTvl.startsWith('$'));
  const tvlDeltaVal = onchainFlow?.tvl_change_7d ?? onchainPulse?.tvl_change_7d_pct ?? null;

  const dexVol = onchainFlow?.dex_volume_24h ?? null;
  const hasDexVol = dexVol !== null && Number.isFinite(dexVol) && dexVol > 0;
  const tx24h = onchainFlow?.tx_24h ?? onchainPulse?.tx_24h ?? null;
  const hasTx24h = tx24h !== null && Number.isFinite(tx24h) && tx24h > 0;
  const hasRealOnchain = hasRealTvl || hasDexVol || hasTx24h;

  const inflow7d = typeof smartInflow7d === 'number' && smartInflow7d > 0 ? smartInflow7d : 0;
  const trendLine = onchainPulse?.popular_trend_zh || briefing?.stageLineZh || '';

  return (
    <section data-testid="warroom-sitrep-card" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
      {/* Row 1: Chain Identity + Anti-Phishing Verified Official Links */}
      <div className="px-3.5 sm:px-5 pt-3.5 sm:pt-4 pb-3 sm:pb-3.5 space-y-2.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
            <ChainIcon slug={slug} name={chainName} size={34} className="mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="ar-heading text-lg sm:text-xl font-semibold text-[var(--ink)] m-0 leading-tight tracking-tight">{chainName}</h1>
                <span className={`inline-flex items-center gap-1.5 rounded-full border border-[var(--border-soft)] bg-[var(--surface-sub)] px-2 py-0.5 text-2xs font-medium ${stageMeta.textCls}`}>
                  <span className={`ar-dot ${stageMeta.dotCls}`} />
                  <span>{stageMeta.text}</span>
                </span>
              </div>
              {tagline && <p className="m-0 text-xs text-[var(--muted)] leading-relaxed line-clamp-2 sm:line-clamp-1">{tagline}</p>}
            </div>
          </div>
          {updatedIso && (
            <span className="text-2xs text-[var(--muted-2)] mono-num shrink-0 pt-1">
              {pick('核验于 ', 'Checked ')}{formatRelativeTime(updatedIso, lang)}
            </span>
          )}
        </div>

        <div data-testid="warroom-anchors-card" className="flex items-center gap-1.5 flex-wrap">
          {(officialLinks.length > 0 || rpcUrl) && (
            <span className="h-6 px-2 rounded-md bg-[var(--green-soft)] text-[var(--green)] text-2xs font-medium inline-flex items-center gap-1 shrink-0">
              <ShieldCheck size={11.5} />
              <span>{pick('官方防钓鱼入口', 'Verified Official')}</span>
            </span>
          )}
          {officialLinks.map(({ href, label, Icon }) => (
            <a key={label} href={href} target="_blank" rel="noopener noreferrer" className={RAIL_LINK_CLS}>
              {Icon && <Icon size={10} />}
              <span>{label}</span>
              <ExternalLink size={9} className="opacity-55" />
            </a>
          ))}
          {rpcUrl && (
            <button
              type="button" onClick={handleCopyRpc} title={rpcUrl}
              className={`h-6 px-2.5 rounded-md text-2xs font-medium inline-flex items-center gap-1.5 ar-ease ${copiedRpc ? 'bg-[var(--green-soft)] text-[var(--green)]' : 'border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)]'}`}
            >
              {copiedRpc ? <Check size={11} /> : <Copy size={11} />}
              <span>{copiedRpc ? pick('已复制 RPC', 'RPC Copied') : pick('复制 RPC', 'Copy RPC')}</span>
            </button>
          )}
          {passport?.chain_id != null && <span className={RAIL_META_CLS}><Layers size={10} /><span>Chain ID {passport.chain_id}</span></span>}
          {passport?.native_gas && <span className={RAIL_META_CLS}><Fuel size={10} /><span>Gas {passport.native_gas}</span></span>}
          {extraAnchors.slice(0, 3).map((a, idx) => {
            const val = typeof a.value === 'string' ? a.value : '';
            const href = a.href !== undefined ? a.href : safeExternalUrl(val);
            const label = bilingual(a.label_zh || a.label, a.label_en || a.label);
            return href ? (
              <a key={idx} href={href} target="_blank" rel="noopener noreferrer" className={RAIL_LINK_CLS}>
                <span>{label}</span><ExternalLink size={9} className="opacity-55" />
              </a>
            ) : (
              <span key={idx} className={RAIL_META_CLS}><span>{label}:</span><span className="text-[var(--ink-2)]">{val}</span></span>
            );
          })}
          {!rpcUrl && officialLinks.length === 0 && extraAnchors.length === 0 && (
            <span className={RAIL_META_CLS}>{pick('官方主网入口待公布 · 已开启推特聪明钱与生态扫描', 'Official links pending · Twitter smart-money scan active')}</span>
          )}
        </div>
      </div>

      {/* Row 2: Honest 4-Column Telemetry Strip (Zero Fake Testnet Placeholders) */}
      <div className="border-t border-[var(--border-soft)] bg-[var(--surface-sub)]/30 grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[var(--border-soft)]">
        <div className="px-3.5 sm:px-4 py-3 min-w-0">
          <div className="text-2xs text-[var(--muted)]">{pick('近 7 天推特聪明钱', '7d Smart Money')}</div>
          <div className="mt-0.5 text-md font-semibold mono-num truncate">
            {inflow7d > 0 ? (
              <span className="text-[var(--green)]">{pick(`+${inflow7d} 位新关注`, `+${inflow7d} scouts`)}</span>
            ) : (
              <span className="text-[var(--ink)]">{metrics.smart_endorsements_count || '0'}</span>
            )}
          </div>
          <div className="text-[10.5px] text-[var(--muted-2)] mono-num mt-0.5 truncate">
            {pick(`累计 ${metrics.smart_endorsements_count} 次高权背书`, `${metrics.smart_endorsements_count} total backings`)}
          </div>
        </div>

        <div className="px-3.5 sm:px-4 py-3 min-w-0">
          <div className="text-2xs text-[var(--muted)]">{pick('已收录生态项目', 'Ecosystem Apps')}</div>
          <div className="mt-0.5 text-md font-semibold mono-num text-[var(--ink)]">{ecosystemTotalCount}</div>
          <div className="text-[10.5px] text-[var(--muted-2)] mono-num mt-0.5 truncate">
            {pick(`Pre-TGE 早鸟 ${preTgeCount} · 基建 ${coreInfraCount}`, `${preTgeCount} pre-TGE · ${coreInfraCount} infra`)}
          </div>
        </div>

        {hasRealOnchain ? (
          <>
            <div className="px-3.5 sm:px-4 py-3 min-w-0">
              <div className="text-2xs text-[var(--muted)]">{hasRealTvl ? pick('链上 TVL', 'Chain TVL') : pick('24h 活跃度', '24h Activity')}</div>
              <div className="mt-0.5 flex items-baseline gap-1.5 min-w-0">
                <span className="text-md font-semibold mono-num text-[var(--ink)] truncate">
                  {hasRealTvl ? rawTvl : hasDexVol ? fmtCompactUsd(dexVol) : hasTx24h ? `${formatCompactCount(tx24h, lang)} 笔` : '—'}
                </span>
                <DeltaText value={hasRealTvl ? tvlDeltaVal : onchainFlow?.dex_change_1d} className="text-2xs shrink-0" />
              </div>
              <div className="text-[10.5px] text-[var(--muted-2)] mt-0.5 truncate">
                {hasDexVol && hasRealTvl ? `${pick('24h 成交 ', '24h Vol ')}${fmtCompactUsd(dexVol)}` : pick('公开链上实测数据', 'Verified on-chain')}
              </div>
            </div>
            <div className="px-3.5 sm:px-4 py-3 min-w-0">
              <div className="text-2xs text-[var(--muted)]">{pick('近期情报信号', 'Recent Signals')}</div>
              <div className="mt-0.5 text-md font-semibold mono-num text-[var(--ink)]">{metrics.live_signals_count}</div>
              <div className="text-[10.5px] text-[var(--muted-2)] mono-num mt-0.5 truncate">
                {metrics.upcoming_milestones_count > 0
                  ? pick(`含 ${metrics.upcoming_milestones_count} 个待开日程`, `${metrics.upcoming_milestones_count} upcoming events`)
                  : pick('官推与生态实时监测', 'Official X monitored')}
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="px-3.5 sm:px-4 py-3 min-w-0">
              <div className="text-2xs text-[var(--muted)]">{pick('交互参与窗口', 'Participation')}</div>
              <div className="mt-0.5 text-md font-semibold text-[var(--ink)] truncate">
                {stage === 'testnet' ? pick('早期测试与埋伏', 'Early Testnet') : pick('生态红利早期', 'Early Ecosystem')}
              </div>
              <div className="text-[10.5px] text-[var(--muted-2)] mt-0.5 truncate">
                {metrics.upcoming_milestones_count > 0
                  ? pick(`${metrics.upcoming_milestones_count} 个近期活动节点`, `${metrics.upcoming_milestones_count} active milestones`)
                  : pick('优先关注下方 Pre-TGE 早鸟', 'Focus on Pre-TGE apps below')}
              </div>
            </div>
            <div className="px-3.5 sm:px-4 py-3 min-w-0">
              <div className="text-2xs text-[var(--muted)]">{pick('近期生态动态', 'Recent Signals')}</div>
              <div className="mt-0.5 text-md font-semibold mono-num text-[var(--ink)]">{metrics.live_signals_count}</div>
              <div className="text-[10.5px] text-[var(--muted-2)] mt-0.5 truncate">
                {pick('官推与聪明钱持续追踪中', 'Continuous X monitoring')}
              </div>
            </div>
          </>
        )}
      </div>

      {trendLine && (
        <div className="px-3.5 sm:px-5 py-2.5 border-t border-[var(--border-soft)] text-xs text-[var(--ink-2)] leading-relaxed flex items-start sm:items-baseline gap-2">
          <span className="ar-dot bg-[var(--brand)] shrink-0 mt-1.5 sm:mt-0 sm:translate-y-[-1px]" />
          <div className="min-w-0 line-clamp-2 sm:truncate">
            <span className="font-semibold text-[var(--ink)] mr-1.5">{pick('抢跑看点', 'Key Focus')}</span>
            <span className="text-[var(--muted-2)] mr-1.5">·</span>
            <span>{trendLine}</span>
          </div>
        </div>
      )}
    </section>
  );
}
