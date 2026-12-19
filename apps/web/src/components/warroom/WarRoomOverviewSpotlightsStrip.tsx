import { Layers, Sparkles } from 'lucide-react';
import { SPOTLIGHT_PREFIX } from '../../hooks/useEcosystemSpotlights';
import type { EmergingCandidateDto, SpotlightSummaryDto } from '../../lib/ecosystem-spotlights-api';
import { useI18n } from '../../lib/i18n';
import { ChainIcon } from '../ChainIcon';

interface WarRoomOverviewSpotlightsStripProps {
  spotlights: SpotlightSummaryDto[];
  emergingCandidates: EmergingCandidateDto[];
  isOwner: boolean;
  onSelectChain: (slug: string) => void;
  onOpenIncubate?: () => void;
}

export function WarRoomOverviewSpotlightsStrip({
  spotlights,
  emergingCandidates,
  isOwner,
  onSelectChain,
  onOpenIncubate,
}: WarRoomOverviewSpotlightsStripProps) {
  const { pick, bilingual } = useI18n();
  if (spotlights.length === 0) return null;

  return (
    <section data-testid="overview-spotlights-grid" className="grid grid-cols-1 md:grid-cols-2 gap-3">
      {spotlights.map((sp) => (
        <button
          key={sp.slug}
          type="button"
          data-testid={`overview-spotlight-card-${sp.slug}`}
          onClick={() => onSelectChain(`${SPOTLIGHT_PREFIX}${sp.slug}`)}
          className="group rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)]/40 p-3.5 text-left flex items-start justify-between gap-3 shadow-[var(--shadow-sm)] ar-ease"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {sp.kind === 'chain' ? (
              <ChainIcon slug={sp.slug} name={sp.display_name_zh} size={28} />
            ) : (
              <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                <Layers size={15} />
              </span>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="ar-heading text-sm font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] ar-ease">
                  {bilingual(sp.display_name_zh, sp.display_name_en)}
                </span>
                <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0 text-[10px] font-medium text-[var(--muted)]">
                  {sp.kind === 'chain' ? pick('公链专题', 'Chain') : pick('协议子生态', 'Sub-Eco')}
                </span>
                {sp.new_7d_count > 0 && (
                  <span className="rounded bg-[var(--green-soft)] px-1.5 py-0 text-[10px] font-semibold text-[var(--green)] mono-num">
                    +{sp.new_7d_count} {pick('近7天', '7d')}
                  </span>
                )}
              </div>
              <div className="text-2xs text-[var(--muted)] line-clamp-1">{bilingual(sp.tagline_zh, sp.tagline_en)}</div>
            </div>
          </div>
          <div className="shrink-0 text-right mono-num">
            <div className="text-sm font-semibold text-[var(--ink)]">{sp.project_count}</div>
            <div className="text-[10.5px] text-[var(--muted)]">{pick('项目', 'apps')}</div>
          </div>
        </button>
      ))}
      {isOwner && emergingCandidates.length > 0 && onOpenIncubate && (
        <button
          type="button"
          onClick={onOpenIncubate}
          className="md:col-span-2 rounded-xl border border-dashed border-[var(--brand-border)] bg-[var(--brand-soft)]/35 hover:bg-[var(--brand-soft)]/60 px-3.5 py-2 text-left flex items-center justify-between gap-2 text-xs ar-ease"
        >
          <span className="inline-flex items-center gap-1.5 text-[var(--brand)] font-medium truncate">
            <Sparkles size={13} className="shrink-0" />
            <span className="truncate">
              {pick(
                `自动探测到 ${emergingCandidates.length} 个起势生态候选：${emergingCandidates.slice(0, 3).map((c) => c.display_name_zh).join(' / ')}`,
                `${emergingCandidates.length} rising ecosystem candidates detected`,
              )}
            </span>
          </span>
          <span className="shrink-0 font-semibold text-[var(--brand)]">{pick('去查看 →', 'Review →')}</span>
        </button>
      )}
    </section>
  );
}
