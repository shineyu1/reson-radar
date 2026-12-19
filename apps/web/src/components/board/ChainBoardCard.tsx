import { ArrowRight, ExternalLink, Globe, Rocket, TrendingUp } from 'lucide-react';
import { Avatar } from '../Avatar';
import {
  formatTvlChangePct,
  formatTvlUsd,
  getChainSignalLampMeta,
  getChainTypeLabel,
} from '../../lib/board-helpers';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { buildLaunchpadXUrl } from '../../lib/launchpad-helpers';
import type { ChainBoardCardItem } from '../../types/board';

export interface ChainBoardCardProps {
  item: ChainBoardCardItem;
  onSelectProject: (handle: string) => void;
  onOpenChainLaunchpads: (item: ChainBoardCardItem) => void;
}

export function ChainBoardCard({
  item,
  onSelectProject,
  onOpenChainLaunchpads,
}: ChainBoardCardProps) {
  const displayName = item.display_name_zh || item.display_name;
  const typeLabel = getChainTypeLabel(item.chain_type);
  const lampMeta = getChainSignalLampMeta(item.signal_lamp);
  const tvlText = formatTvlUsd(item.tvl_usd);
  const tvlPctText = formatTvlChangePct(item.tvl_change_7d_pct);
  const websiteHref = safeExternalUrl(item.website);
  const xHref = buildLaunchpadXUrl(item.handle);
  const relTime = formatRelativeTime(item.first_seen_at, 'zh');
  const hasDossier = Boolean(item.handle);
  const summaryText = item.ignition_reason_zh || item.one_liner_zh;

  const pctPositive = typeof item.tvl_change_7d_pct === 'number' && item.tvl_change_7d_pct > 0;
  const pctNegative = typeof item.tvl_change_7d_pct === 'number' && item.tvl_change_7d_pct < 0;

  return (
    <article
      role={hasDossier ? 'button' : undefined}
      tabIndex={hasDossier ? 0 : undefined}
      data-testid={`chain-board-card-${item.slug}`}
      onClick={() => {
        if (hasDossier) onSelectProject(item.handle);
      }}
      onKeyDown={(e) => {
        if (hasDossier && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          onSelectProject(item.handle);
        }
      }}
      className={`group relative rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 ar-ease space-y-2.5 ${
        hasDossier
          ? 'cursor-pointer hover:border-[var(--brand-border)] hover:-translate-y-[1px] hover:shadow-[var(--shadow-sm)]'
          : 'hover:border-[var(--border)]'
      }`}
    >
      {/* Top row: Avatar + Chain Name + L1/L2 tag | Signal Lamp + Ignition Score */}
      <div className="flex items-start justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <Avatar
            src={item.avatar_url || null}
            handle={item.handle || null}
            name={displayName}
            size={34}
            rounded="md"
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="text-[13.5px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                {displayName}
              </h3>
              <span className="rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10px] font-semibold leading-none text-[var(--muted)] shrink-0">
                {typeLabel}
              </span>
            </div>
            <div className="flex items-center gap-1.5 text-[11px] text-[var(--muted)] truncate mt-0.5">
              {item.handle ? (
                <span className="mono-num truncate">@{item.handle}</span>
              ) : (
                <span className="truncate">{item.display_name}</span>
              )}
              {relTime !== '—' && (
                <>
                  <span className="text-[var(--border)]">·</span>
                  <span className="mono-num shrink-0">{relTime}</span>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Breathing signal lamp + ignition score */}
        {lampMeta.isActive ? (
          <span
            data-testid={`chain-card-lamp-${item.slug}`}
            className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-none mono-num shrink-0 ${lampMeta.badgeClass}`}
          >
            <span className="relative flex h-2 w-2 shrink-0">
              {lampMeta.isHot && (
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[var(--rose)] opacity-70" />
              )}
              <span className={`relative inline-flex rounded-full h-2 w-2 ${lampMeta.dotClass}`} />
            </span>
            <span>{item.ignition_score > 0 ? `热度 ${Math.round(item.ignition_score)}` : lampMeta.label}</span>
          </span>
        ) : item.ignition_score > 0 ? (
          <span className="rounded-full border border-[var(--border-soft)] bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-medium leading-none mono-num text-[var(--muted)] shrink-0">
            热度 {Math.round(item.ignition_score)}
          </span>
        ) : null}
      </div>

      {/* Middle: Ignition reason or 1-liner positioning */}
      {summaryText && (
        <p
          className={`text-[12.5px] leading-[1.5] line-clamp-2 ${
            item.ignition_reason_zh && lampMeta.isActive
              ? 'text-[var(--ink)]'
              : 'text-[var(--ink-2)]'
          }`}
        >
          {summaryText}
        </p>
      )}

      {/* Metrics row: Active Launchpads + 72h delta + TVL & 7d pct */}
      <div className="flex flex-wrap items-center gap-1.5 text-[11px] mono-num">
        <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] px-2 py-0.5 text-[var(--ink-2)] font-medium">
          <Rocket size={11} className="text-[var(--brand)] shrink-0" />
          <span>已捕 {item.active_launchpads_count} 台</span>
        </span>
        {item.new_launchpads_72h > 0 && (
          <span className="rounded-md border border-[var(--amber-border)] bg-[var(--amber-soft)] px-1.5 py-0.5 text-[var(--amber-ink)] font-semibold">
            72h +{item.new_launchpads_72h} 新台
          </span>
        )}
        {tvlText !== '—' && (
          <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] px-2 py-0.5 text-[var(--muted)]">
            <TrendingUp size={11} className="shrink-0" />
            <span>TVL {tvlText}</span>
            {tvlPctText && (
              <span
                className={
                  pctPositive
                    ? 'text-[var(--green)] font-semibold'
                    : pctNegative
                      ? 'text-[var(--rose)] font-semibold'
                      : 'text-[var(--muted)]'
                }
              >
                {tvlPctText}
              </span>
            )}
          </span>
        )}
      </div>

      {/* Bottom row: Links + CTA button "看生态发射台 →" */}
      <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-1 shrink-0">
          {websiteHref && (
            <a
              href={websiteHref}
              target="_blank"
              rel="noopener noreferrer"
              title="访问公链官网"
              aria-label={`访问 ${displayName} 官网`}
              onClick={(e) => e.stopPropagation()}
              className="h-6.5 w-6.5 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--border)] inline-flex items-center justify-center ar-ease"
            >
              <Globe size={12} />
            </a>
          )}
          {xHref && (
            <a
              href={xHref}
              target="_blank"
              rel="noopener noreferrer"
              title="打开官推"
              aria-label={`打开 ${displayName} 官推`}
              onClick={(e) => e.stopPropagation()}
              className="h-6.5 w-6.5 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--border)] inline-flex items-center justify-center ar-ease"
            >
              <ExternalLink size={12} />
            </a>
          )}
        </div>

        <button
          type="button"
          data-testid={`chain-card-launchpads-cta-${item.slug}`}
          onClick={(e) => {
            e.stopPropagation();
            onOpenChainLaunchpads(item);
          }}
          className="h-7 px-2.5 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] hover:bg-[var(--brand)] hover:text-white text-[11.5px] font-semibold text-[var(--brand)] inline-flex items-center gap-1 active:scale-[0.98] ar-ease shrink-0"
        >
          <span>看生态发射台</span>
          <ArrowRight size={12} />
        </button>
      </div>
    </article>
  );
}
