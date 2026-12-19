import { useEffect, useState } from 'react';
import { ArrowUpRight, CalendarClock, ChevronDown, ChevronUp } from 'lucide-react';
import { formatHumanCountdown } from '../lib/calendar-ics';
import { safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import {
  buildInspectorOverviewNarrative,
  isFrontendMilestoneExpired,
  resolveInspectorActivityStatus,
  resolveInspectorParticipationGates,
  sanitizeOverviewText,
} from '../lib/inspector-overview-helpers';
import { resolveBackingQuality } from '../lib/reson-v21-helpers';
import type { ProjectDetail, ProjectSummary } from '../types/api';
import { BackingQualityCard } from './BackingQualityCard';
import { LiveCountdown } from './LiveCountdown';

interface InspectorOverviewCardProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
}

export function InspectorOverviewCard({ item, detail }: InspectorOverviewCardProps) {
  const { lang, pick, bilingual } = useI18n();
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    setExpanded(false);
  }, [item.handle]);

  const nowMs = Date.now();
  const statusMeta = resolveInspectorActivityStatus(item, detail, lang, pick, nowMs);
  const gateMeta = resolveInspectorParticipationGates(item, detail, lang, pick);
  const narrative = buildInspectorOverviewNarrative(item, detail, lang, bilingual, pick, nowMs);
  const backingQuality = resolveBackingQuality(item, detail);

  const nextMs = (() => {
    const ms = item.next_milestone;
    if (!ms || isFrontendMilestoneExpired(ms, nowMs)) return null;
    const endMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
    if (Number.isFinite(endMs) && endMs <= nowMs) return null;
    const startMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    const countdownTarget =
      Number.isFinite(startMs) && startMs > nowMs
        ? ms.starts_at
        : Number.isFinite(endMs) && endMs > nowMs
          ? ms.ends_at
          : null;
    return {
      title: sanitizeOverviewText(bilingual(ms.stage_name_zh, ms.stage_name_en)),
      countdownTarget,
      entryUrl: safeExternalUrl(ms.source_url),
    };
  })();

  const isLong = narrative.length > 190;
  const gateTextCls =
    gateMeta.tone === 'restrictive'
      ? 'text-[var(--amber-ink)]'
      : gateMeta.tone === 'low_friction'
        ? 'text-[var(--ink)]'
        : 'text-[var(--muted)]';

  return (
    <section
      data-testid="inspector-decision-hero"
      className="shrink-0 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-[var(--border-soft)] bg-[var(--surface)] space-y-3"
    >
      {/* Pillar 1: Clean Objective Fact Summary (Positioning + Core Mechanics, decoupled from feed & expired CTAs) */}
      <div className="relative">
        <p
          className={`text-[13.5px] leading-[1.68] text-[var(--ink-2)] m-0 ${
            !expanded && isLong ? 'line-clamp-3' : ''
          }`}
        >
          {narrative}
        </p>
        {isLong && (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            className="mt-1 inline-flex items-center gap-0.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] ar-ease"
          >
            <span>{expanded ? pick('收起介绍', 'Show less') : pick('展开完整介绍', 'Read full summary')}</span>
            {expanded ? <ChevronUp size={12} strokeWidth={1.6} /> : <ChevronDown size={12} strokeWidth={1.6} />}
          </button>
        )}
      </div>

      {/* Pillar 2: 2-Cell Objective Participation Fact Grid */}
      <div
        data-testid="inspector-context-grid"
        className="rounded-xl bg-[var(--surface-sub)] px-3.5 sm:px-4 py-3 grid grid-cols-2 gap-3"
      >
        <div className="min-w-0">
          <div className="text-[11px] text-[var(--muted)]">{pick('当前状态', 'Status')}</div>
          <div
            data-testid="inspector-activity-status"
            data-status-code={statusMeta.code}
            data-monitoring-mode={statusMeta.monitoringMode || ''}
            title={statusMeta.reason || statusMeta.label}
            className="mt-1 flex items-center min-w-0"
          >
            {statusMeta.badgeCls ? (
              <span
                className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11.5px] font-medium max-w-full ${statusMeta.badgeCls}`}
              >
                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusMeta.dotCls}`} />
                <span className="truncate">{statusMeta.label}</span>
              </span>
            ) : (
              <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium truncate max-w-full">
                <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${statusMeta.dotCls}`} />
                <span className={`truncate ${statusMeta.textCls}`}>{statusMeta.label}</span>
              </span>
            )}
          </div>
        </div>

        <div className="min-w-0">
          <div className="text-[11px] text-[var(--muted)]">{pick('门槛要求', 'Gate')}</div>
          <div
            data-testid={gateMeta.status === 'gated' ? 'veto-badges-row' : 'inspector-gate-value'}
            data-gate-status={gateMeta.status}
            className={`mt-1 text-[12.5px] font-medium truncate ${gateTextCls}`}
            title={gateMeta.displayText}
          >
            {gateMeta.displayText}
          </div>
        </div>

        {statusMeta.subHint && (
          <div
            data-testid="inspector-status-subhint"
            className="col-span-2 pt-2 border-t border-[var(--border-soft)] text-[11px] leading-[1.5] text-[var(--muted)]"
          >
            {statusMeta.subHint}
          </div>
        )}
      </div>

      {/* Pillar 2.5: Backing Quality Strip */}
      {backingQuality && <BackingQualityCard quality={backingQuality} variant="compact" />}

      {/* Pillar 3: Inline Active Next Milestone Path */}
      {nextMs && nextMs.title && (
        <div
          data-testid="inspector-next-milestone-strip"
          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/55 px-3.5 py-2 flex items-center justify-between gap-2.5 text-xs"
        >
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <CalendarClock size={13} className="text-[var(--amber-ink)] shrink-0" />
            <span className="text-[var(--muted)] shrink-0">{pick('下一步节点', 'Next')}</span>
            <span className="font-medium text-[var(--ink)] truncate">{nextMs.title}</span>
            {nextMs.countdownTarget && (
              <LiveCountdown
                target={nextMs.countdownTarget}
                render={(_, rem) => formatHumanCountdown(rem, lang)}
                className="text-[11px] font-semibold text-[var(--amber-ink)] mono-num shrink-0"
              />
            )}
          </div>
          {nextMs.entryUrl && (
            <a
              href={nextMs.entryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="shrink-0 inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--brand)] hover:underline whitespace-nowrap"
            >
              <span>{pick('入口', 'Open')}</span>
              <ArrowUpRight size={11.5} />
            </a>
          )}
        </div>
      )}
    </section>
  );
}
