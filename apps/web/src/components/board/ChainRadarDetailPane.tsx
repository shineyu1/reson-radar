import { useEffect, useState } from 'react';
import { ArrowRight, Compass, ExternalLink, Flame, Globe, Rocket, X } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { fetchDiscoverProjects } from '../../lib/api';
import {
  formatTvlChangePct,
  formatTvlUsd,
  getChainSignalLampMeta,
  getChainTypeLabel,
  resolveChainLaunchpadSlug,
} from '../../lib/board-helpers';
import { safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { ProjectSummary } from '../../types/api';
import type { ChainBoardCardItem } from '../../types/board';

export interface ChainRadarDetailPaneProps {
  chain: ChainBoardCardItem | null;
  isDrawer?: boolean;
  onCloseDrawer?: () => void;
  onOpenChainLaunchpads: (canonicalSlug: string) => void;
  onOpenChainEarlyProjects: (canonicalSlug: string) => void;
  onSelectProject?: (handle: string) => void;
}

function resolveBucketBadge(bucket: ChainBoardCardItem['chain_bucket']) {
  if (bucket === 'mature_active') {
    return { label: '🔥 成熟 / 异动', cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]' };
  }
  if (bucket === 'upcoming_mainnet') {
    return { label: '⏰ 预告上主网', cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]' };
  }
  return { label: '🆕 新发现', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]' };
}

export function ChainRadarDetailPane({
  chain,
  isDrawer = false,
  onCloseDrawer,
  onOpenChainLaunchpads,
  onOpenChainEarlyProjects,
  onSelectProject,
}: ChainRadarDetailPaneProps) {
  const { lang, pick } = useI18n();
  const [sampleLaunchpads, setSampleLaunchpads] = useState<ProjectSummary[]>([]);
  const [sampleProjects, setSampleProjects] = useState<ProjectSummary[]>([]);
  const [loadingSamples, setLoadingSamples] = useState(false);

  const canonicalSlug = chain ? resolveChainLaunchpadSlug(chain) : '';

  useEffect(() => {
    if (!canonicalSlug) {
      setSampleLaunchpads([]);
      setSampleProjects([]);
      return;
    }
    let cancelled = false;
    setLoadingSamples(true);
    Promise.all([
      fetchDiscoverProjects({ subtab: 'featured', quickView: 'meme_launchpad', chain: canonicalSlug, inboxMode: 'all', limit: 4 }, lang)
        .then((r) => r.items.filter((i) => !i.locked).slice(0, 4))
        .catch(() => []),
      fetchDiscoverProjects({ subtab: 'featured', chain: canonicalSlug, inboxMode: 'all', limit: 4 }, lang)
        .then((r) => r.items.filter((i) => !i.locked).slice(0, 4))
        .catch(() => []),
    ])
      .then(([lps, projs]) => {
        if (!cancelled) {
          setSampleLaunchpads(lps);
          setSampleProjects(projs);
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingSamples(false);
      });
    return () => {
      cancelled = true;
    };
  }, [canonicalSlug, lang]);

  if (!chain) {
    return (
      <div className="h-full flex items-center justify-center p-8 text-xs text-[var(--muted)] bg-[var(--surface)]">
        {pick('在左侧选择任意公链查看生态画像与发射台信号', 'Select a chain on the left to inspect its profile.')}
      </div>
    );
  }

  const lampMeta = getChainSignalLampMeta(chain.signal_lamp);
  const bucketBadge = resolveBucketBadge(chain.chain_bucket);
  const webUrl = safeExternalUrl(chain.website);
  const cleanHandle = (chain.handle || '').replace(/^@+/, '').trim();
  const xUrl = cleanHandle ? `https://x.com/${encodeURIComponent(cleanHandle)}` : null;
  const tvlStr = formatTvlUsd(chain.tvl_usd);
  const tvlPctStr = formatTvlChangePct(chain.tvl_change_7d_pct);

  return (
    <div
      data-testid="chain-radar-detail-pane"
      data-chain-slug={canonicalSlug}
      className="h-full flex flex-col bg-[var(--surface)] overflow-y-auto"
    >
      {/* Header */}
      <div className="shrink-0 px-5 pt-5 pb-4 border-b border-[var(--border-soft)] space-y-3.5">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)] flex items-center justify-center shrink-0">
              <ChainIcon slug={canonicalSlug} name={chain.display_name_zh || chain.display_name} size={26} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="text-[18px] font-bold tracking-[-0.02em] text-[var(--ink)] truncate">
                  {chain.display_name_zh || chain.display_name}
                </h2>
                <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold text-[var(--muted)]">
                  {getChainTypeLabel(chain.chain_type)}
                </span>
                <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${bucketBadge.cls}`}>
                  {bucketBadge.label}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-2.5 text-xs text-[var(--muted)] flex-wrap">
                {xUrl && (
                  <a href={xUrl} target="_blank" rel="noopener noreferrer" className="hover:text-[var(--brand)] hover:underline">
                    @{cleanHandle}
                  </a>
                )}
                {webUrl && (
                  <a href={webUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[var(--brand)] hover:underline">
                    <Globe size={11.5} />
                    <span>{pick('官网', 'Website')}</span>
                    <ExternalLink size={10.5} />
                  </a>
                )}
              </div>
            </div>
          </div>

          {isDrawer && onCloseDrawer && (
            <button
              type="button"
              data-testid="chain-radar-drawer-close"
              onClick={onCloseDrawer}
              className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center shrink-0"
            >
              <X size={15} />
            </button>
          )}
        </div>

        {/* Primary & Secondary CTAs */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2 pt-1">
          <button
            type="button"
            data-testid="chain-radar-cta-launchpads"
            onClick={() => onOpenChainLaunchpads(canonicalSlug)}
            className="flex-1 h-9.5 px-4 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] hover:opacity-92 text-[13px] font-semibold inline-flex items-center justify-center gap-1.5 shadow-[var(--shadow-sm)] ar-ease active:scale-[0.98]"
          >
            <Rocket size={14} strokeWidth={2} />
            <span>{pick('查看该链全部发射台', 'View Chain Launchpads')}</span>
            <ArrowRight size={14} strokeWidth={2} />
          </button>

          <button
            type="button"
            data-testid="chain-radar-cta-early"
            onClick={() => onOpenChainEarlyProjects(canonicalSlug)}
            className="h-9.5 px-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] hover:border-[var(--brand-border)] text-[12.5px] font-medium text-[var(--ink-2)] hover:text-[var(--brand)] inline-flex items-center justify-center gap-1.5 ar-ease active:scale-[0.98]"
          >
            <Compass size={13.5} strokeWidth={1.85} />
            <span>{pick('查看该链全部早鸟项目 →', 'View Early Projects →')}</span>
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="p-5 space-y-5">
        {/* Heating / Ignition Signal Card */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
              <Flame size={13.5} className={lampMeta.isActive ? 'text-[var(--rose)]' : 'text-[var(--muted)]'} />
              <span>{pick('升温与生态信号', 'Heating & Ecosystem Signal')}</span>
            </span>
            <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${lampMeta.badgeClass}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${lampMeta.dotClass}`} />
              <span>{lampMeta.label}{chain.ignition_score > 0 ? ` · ${chain.ignition_score}` : ''}</span>
            </span>
          </div>
          <p className="text-[12.5px] leading-relaxed text-[var(--ink-2)]">
            {chain.ignition_reason_zh || chain.one_liner_zh || pick('持续追踪该公链的新发射台与早期项目生态异动。', 'Monitoring launchpad & early-project traction on this chain.')}
          </p>
        </div>

        {/* Key Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3">
            <div className="text-[11px] text-[var(--muted)]">{pick('活跃发射台', 'Launchpads')}</div>
            <div className="mt-1 text-[16px] font-bold mono-num text-[var(--ink)]">{chain.active_launchpads_count}</div>
          </div>
          <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3">
            <div className="text-[11px] text-[var(--muted)]">{pick('72h 新发射台', '72h New Pads')}</div>
            <div className={`mt-1 text-[16px] font-bold mono-num ${chain.new_launchpads_72h > 0 ? 'text-[var(--green)]' : 'text-[var(--ink)]'}`}>
              {chain.new_launchpads_72h > 0 ? `+${chain.new_launchpads_72h}` : '0'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3">
            <div className="text-[11px] text-[var(--muted)]">{pick('72h 新项目', '72h Projects')}</div>
            <div className={`mt-1 text-[16px] font-bold mono-num ${chain.new_projects_72h > 0 ? 'text-[var(--brand)]' : 'text-[var(--ink)]'}`}>
              {chain.new_projects_72h > 0 ? `+${chain.new_projects_72h}` : '0'}
            </div>
          </div>
          <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3">
            <div className="text-[11px] text-[var(--muted)]">TVL</div>
            <div className="mt-1 text-[15px] font-bold mono-num text-[var(--ink)]">
              {tvlStr}
              {tvlPctStr && (
                <span className={`ml-1 text-[11px] font-semibold ${(chain.tvl_change_7d_pct ?? 0) >= 0 ? 'text-[var(--green)]' : 'text-[var(--rose)]'}`}>
                  {tvlPctStr}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* Representative Launchpads Preview */}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-[var(--ink-2)]">{pick('代表发射台预览', 'Representative Launchpads')}</h3>
            <button type="button" onClick={() => onOpenChainLaunchpads(canonicalSlug)} className="text-[11.5px] font-medium text-[var(--brand)] hover:underline">
              {pick('全部 →', 'All →')}
            </button>
          </div>
          {loadingSamples && sampleLaunchpads.length === 0 ? (
            <div className="h-14 rounded-xl bg-[var(--surface-sub)]/60 animate-pulse" />
          ) : sampleLaunchpads.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[var(--border-soft)] px-3.5 py-3 text-xs text-[var(--muted)]">
              {pick('暂未收录该链 Meme 发射台预览，点击上方按钮查看全量筛选。', 'No preview launchpads yet.')}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {sampleLaunchpads.map((lp) => (
                <button
                  key={lp.handle || lp.id}
                  type="button"
                  onClick={() => lp.handle && onSelectProject?.(lp.handle)}
                  className="text-left rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] hover:bg-[var(--hover)] hover:border-[var(--brand-border)] p-2.5 flex items-center gap-2.5 ar-ease"
                >
                  <Avatar src={lp.avatar_url} handle={lp.handle} name={lp.display_name} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[var(--ink)] truncate">{lp.display_name}</div>
                    <div className="text-[11px] text-[var(--muted)] truncate">{lp.one_liner_zh || `@${lp.handle}`}</div>
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* Representative Early Projects Preview */}
        {sampleProjects.length > 0 && (
          <section className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-[var(--ink-2)]">{pick('代表生态早鸟项目', 'Representative Early Projects')}</h3>
              <button type="button" onClick={() => onOpenChainEarlyProjects(canonicalSlug)} className="text-[11.5px] font-medium text-[var(--brand)] hover:underline">
                {pick('全部 →', 'All →')}
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {sampleProjects.map((proj) => (
                <button
                  key={proj.handle || proj.id}
                  type="button"
                  onClick={() => proj.handle && onSelectProject?.(proj.handle)}
                  className="text-left rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] hover:bg-[var(--hover)] hover:border-[var(--brand-border)] p-2.5 flex items-center gap-2.5 ar-ease"
                >
                  <Avatar src={proj.avatar_url} handle={proj.handle} name={proj.display_name} size={28} />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold text-[var(--ink)] truncate">{proj.display_name}</div>
                    <div className="text-[11px] text-[var(--muted)] truncate">{proj.one_liner_zh || `@${proj.handle}`}</div>
                  </div>
                </button>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}

export function ChainRadarListRow({
  item,
  slug,
  selected,
  onSelect,
}: {
  item: ChainBoardCardItem;
  slug: string;
  selected: boolean;
  onSelect: () => void;
}) {
  const lamp = getChainSignalLampMeta(item.signal_lamp);
  const bucketTag =
    item.chain_bucket === 'mature_active'
      ? '🔥 成熟/异动'
      : item.chain_bucket === 'upcoming_mainnet'
        ? '⏰ 预告上主网'
        : '🆕 新发现';
  const tvl = formatTvlUsd(item.tvl_usd);
  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`chain-radar-row-${slug}`}
      data-selected={selected ? 'true' : 'false'}
      onClick={onSelect}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(); } }}
      className={`cursor-pointer border-b border-[var(--border-soft)] border-l-[2.5px] px-4 py-3 transition-colors ar-ease ${
        selected ? 'border-l-[var(--selected-rail)] bg-[var(--selected)]' : 'border-l-transparent bg-[var(--surface)] hover:bg-[var(--hover)]'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-2.5 min-w-0 flex-1">
          <div className="mt-0.5 h-8 w-8 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] flex items-center justify-center shrink-0">
            <ChainIcon slug={slug} name={item.display_name_zh || item.display_name} size={18} />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-[13.5px] font-semibold text-[var(--ink)] truncate">
                {item.display_name_zh || item.display_name}
              </span>
              <span className="inline-flex items-center rounded-md bg-[var(--surface-sub)] px-1.5 py-0 text-[10.5px] font-medium text-[var(--ink-2)]">
                {bucketTag}
              </span>
              {lamp.isActive && (
                <span className={`inline-flex items-center gap-1 rounded-full border px-1.5 py-0 text-[10px] font-semibold ${lamp.badgeClass}`}>
                  <span className={`h-1.5 w-1.5 rounded-full ${lamp.dotClass}`} />
                  <span>{lamp.label}</span>
                </span>
              )}
            </div>
            <p className="mt-1 text-[12px] text-[var(--muted)] line-clamp-1">
              {item.ignition_reason_zh || item.one_liner_zh || '持续监测生态发射台与早期项目动态'}
            </p>
          </div>
        </div>
        <div className="shrink-0 text-right mono-num space-y-0.5">
          <div className="text-[11.5px] font-semibold text-[var(--ink-2)]">{item.active_launchpads_count} 发射台</div>
          <div className="text-[11px] text-[var(--muted)]">
            {item.new_projects_72h > 0 ? `+${item.new_projects_72h} 新项目` : tvl !== '—' ? tvl : '监测中'}
          </div>
        </div>
      </div>
    </div>
  );
}
