import { ArrowUpRight, Flame, Radio } from 'lucide-react';
import { formatRelativeTime } from '../lib/format';
import type { LiveResonanceFeedItem } from '../lib/resonance-api';
import {
  buildLaunchpadResonanceCardModel,
  resolveLaunchpadResonanceClickAction,
} from '../lib/resonance-launchpad-helpers';
import { Avatar } from './Avatar';
import { ChainIcon } from './ChainIcon';

export interface ResonanceLaunchpadCardProps {
  item: LiveResonanceFeedItem;
  onOpenLaunchpad?: (launchpadId: string) => void;
}

export function ResonanceLaunchpadCard({
  item,
  onOpenLaunchpad,
}: ResonanceLaunchpadCardProps) {
  const model = buildLaunchpadResonanceCardModel(item);

  const handleCardActivate = () => {
    const action = resolveLaunchpadResonanceClickAction(item);
    if (action.kind === 'navigate_launchpad' && onOpenLaunchpad) {
      onOpenLaunchpad(action.launchpadId);
      return;
    }
    if (action.kind === 'open_external') {
      window.open(action.url, '_blank', 'noopener,noreferrer');
      return;
    }
    if (model.externalUrl) {
      window.open(model.externalUrl, '_blank', 'noopener,noreferrer');
    }
  };

  return (
    <article
      role="button"
      tabIndex={0}
      data-testid={`resonance-launchpad-card-${model.launchpadId || 'item'}`}
      onClick={handleCardActivate}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          handleCardActivate();
        }
      }}
      className="group relative rounded-xl border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)]/80 hover:bg-[var(--hover)]/45 p-3.5 space-y-2.5 cursor-pointer ar-ease min-w-0"
    >
      {/* Row 1: Timestamp + Stage Badge + Source Channel */}
      <div className="flex items-center justify-between gap-2 flex-wrap min-w-0">
        <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-medium mono-num text-[var(--muted)]">
            <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${model.stageDotClass}`} />
            <span>{formatRelativeTime(model.occurredAt, 'zh')}</span>
          </span>

          <span
            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10.5px] font-semibold leading-none shrink-0 ${model.stageBadgeClass}`}
          >
            {model.stageBadgeLabel}
          </span>

          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[10.5px] font-medium text-[var(--ink-2)] shrink-0">
            <Radio size={10} className="text-[var(--brand)] shrink-0" />
            <span>{model.sourceChannelLabel}</span>
          </span>
        </div>

        {model.externalUrl && (
          <a
            href={model.externalUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            data-testid={`resonance-launchpad-link-${model.launchpadId || 'item'}`}
            className="inline-flex items-center gap-0.5 h-6 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] font-medium text-[var(--ink-2)] shrink-0 ar-ease"
          >
            <span>原帖/官网</span>
            <ArrowUpRight size={11} />
          </a>
        )}
      </div>

      {/* Row 2: Launchpad Identity + Chain Tag */}
      <div className="flex items-center justify-between gap-2 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar
            src={model.avatarUrl}
            handle={model.xHandle}
            name={model.launchpadName}
            size={32}
            rounded="full"
          />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
              <span className="text-[14px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                {model.launchpadName}
              </span>
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)] shrink-0">
                <ChainIcon slug={model.chainSlug} name={model.chainName} size={12} />
                <span>{model.chainName}</span>
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Row 3: Mode Name & Pure Chinese Summary */}
      <div className="rounded-lg bg-[var(--surface-sub)]/65 border border-[var(--border-soft)] px-3 py-2.5 space-y-1 min-w-0">
        <div className="flex items-center gap-1.5 min-w-0">
          <Flame size={13} className="text-[var(--brand)] shrink-0" />
          <span className="text-[13px] font-bold tracking-[-0.01em] text-[var(--ink)] truncate">
            {model.modeName}
          </span>
        </div>
        <p className="m-0 text-[12px] text-[var(--ink-2)] leading-relaxed line-clamp-2 break-words">
          {model.summaryZh}
        </p>
      </div>

      {/* Row 4: Safe Navigation Hint */}
      <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
        <span className="truncate">发射台机制异动信号</span>
        <span className="text-[var(--brand)] font-medium shrink-0">
          {model.launchpadId ? '查看发射台详情 →' : '查看来源 →'}
        </span>
      </div>
    </article>
  );
}
