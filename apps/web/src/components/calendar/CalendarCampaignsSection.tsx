import { useState } from 'react';
import { ArrowUpRight, ChevronDown, ChevronUp, Clock, ExternalLink, Sparkles } from 'lucide-react';
import { formatShortChain, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { V3CalendarCampaignDto } from '../../types/api';

interface CalendarCampaignsSectionProps {
  campaigns: V3CalendarCampaignDto[];
  trackedHandles: Set<string>;
  isPro: boolean;
  onSelectProject: (handle: string) => void;
  onToggleTrack: (handle: string) => void;
}

const ENDED_STATUSES = new Set(['ended', 'full', 'cancelled']);

export function partitionCalendarCampaigns(campaigns: ReadonlyArray<V3CalendarCampaignDto>): {
  active: V3CalendarCampaignDto[];
  archived: V3CalendarCampaignDto[];
} {
  const active: V3CalendarCampaignDto[] = [];
  const archived: V3CalendarCampaignDto[] = [];
  for (const c of campaigns) {
    if (ENDED_STATUSES.has(String(c.status || '').toLowerCase())) {
      archived.push(c);
    } else {
      active.push(c);
    }
  }
  return { active, archived };
}

function statusPill(status: string, pick: (zh: string, en: string) => string): { label: string; cls: string } {
  const s = status.toLowerCase();
  if (s === 'pending_confirm') {
    return { label: pick('待确认', 'Pending Confirm'), cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border border-[var(--amber-border)]' };
  }
  if (s === 'live') {
    return { label: pick('已开放', 'Live'), cls: 'bg-[var(--green-soft)] text-[var(--green)]' };
  }
  if (s === 'teaser') {
    return { label: pick('预告', 'Teaser'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };
  }
  if (s === 'full') {
    return { label: pick('已满额', 'Full'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };
  }
  if (s === 'cancelled') {
    return { label: pick('已取消', 'Cancelled'), cls: 'bg-[var(--rose-soft)] text-[var(--rose)]' };
  }
  if (s === 'ended') {
    return { label: pick('已结束', 'Ended'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };
  }
  return { label: pick('即将开放', 'Upcoming'), cls: 'bg-[var(--brand-soft)] text-[var(--brand)]' };
}

export function CalendarCampaignsSection({
  campaigns,
  trackedHandles,
  isPro,
  onSelectProject,
  onToggleTrack,
}: CalendarCampaignsSectionProps) {
  const { pick } = useI18n();
  const [archivedOpen, setArchivedOpen] = useState(false);

  if (campaigns.length === 0) return null;
  const { active, archived } = partitionCalendarCampaigns(campaigns);

  const renderRow = (c: V3CalendarCampaignDto, muted = false) => {
    const handle = c.project_handle.toLowerCase();
    const isTracked = Boolean(c.is_tracked || trackedHandles.has(handle));
    const pill = statusPill(c.status, pick);
    const entryUrl = safeExternalUrl(c.entry_url || undefined);
    const postUrl = safeExternalUrl(c.original_source_url || undefined);
    const chainLabel = formatShortChain(c.chain);

    return (
      <div
        key={c.id}
        data-testid={`calendar-campaign-${c.id}`}
        onClick={() => onSelectProject(c.project_handle)}
        className={`px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 cursor-pointer hover:bg-[var(--hover)] ar-ease ${
          muted ? 'opacity-65' : ''
        }`}
      >
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[13.5px] font-semibold text-[var(--ink)] truncate max-w-[220px]">
              {c.display_name || `@${c.project_handle}`}
            </span>
            <span className={`rounded px-1.5 py-0.5 text-[10.5px] leading-none font-semibold ${pill.cls}`}>
              {pill.label}
            </span>
            {c.has_funding_badge && (
              <span
                data-testid={`calendar-campaign-funding-${c.id}`}
                className="rounded px-1.5 py-0.5 text-[10.5px] leading-none font-semibold bg-[var(--brand-soft)] text-[var(--brand)]"
              >
                {pick('有融资背景', 'Funded')}
              </span>
            )}
            {c.reschedule_note_zh && (
              <span className="rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium bg-[var(--amber-soft)] text-[var(--amber-ink)]">
                {c.reschedule_note_zh}
              </span>
            )}
          </div>

          <div className="text-[12.5px] font-medium text-[var(--ink-2)] leading-snug">{c.title_zh}</div>

          <div className="flex items-center gap-x-2.5 gap-y-1 flex-wrap text-[11.5px] text-[var(--muted)] mono-num">
            <span className="inline-flex items-center gap-1">
              <Clock size={11} className="opacity-75 shrink-0" />
              <span>{c.time_display_zh || pick('待定', 'TBD')}</span>
            </span>
            <span>· {c.quota_text_zh || pick('名额未知', 'Quota unknown')}</span>
            {chainLabel && chainLabel !== '待公布' && <span>· {chainLabel}</span>}
            {c.eligibility_zh && <span className="text-[var(--ink-2)]">· {c.eligibility_zh}</span>}
          </div>
        </div>

        <div className="shrink-0 flex items-center gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
          {entryUrl && !muted && (
            <a
              href={entryUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink)] inline-flex items-center gap-1 whitespace-nowrap ar-ease"
            >
              <span>{pick('入口', 'Open')}</span>
              <ArrowUpRight size={11.5} />
            </a>
          )}
          {postUrl && (
            <a
              href={postUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="h-7 px-2 rounded-lg text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--brand)] inline-flex items-center gap-0.5 whitespace-nowrap"
            >
              <span>{pick('原帖', 'Post')}</span>
              <ExternalLink size={10.5} />
            </a>
          )}
          {isPro && !muted && (
            <button
              type="button"
              onClick={() => onToggleTrack(c.project_handle)}
              className={`h-7 px-2.5 rounded-lg text-[11.5px] font-medium whitespace-nowrap ar-ease ${
                isTracked
                  ? 'bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] font-semibold'
                  : 'border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)]'
              }`}
            >
              {isTracked ? pick('已追踪', 'Tracked') : pick('+追踪', '+Track')}
            </button>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3" data-testid="calendar-campaigns-wrapper">
      {active.length > 0 && (
        <section
          data-testid="calendar-campaigns-active"
          className="rounded-xl border border-[var(--brand-border)]/70 bg-[var(--surface)] overflow-hidden"
        >
          <div className="px-4 py-2.5 border-b border-[var(--border-soft)] bg-[var(--brand-soft)]/35 flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--ink)]">
              <Sparkles size={13.5} className="text-[var(--brand)] shrink-0" />
              <span>{pick('限时活动轮次', 'Limited-Time Campaigns')}</span>
            </div>
            <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-xs font-medium mono-num text-[var(--brand)]">
              {active.length}
            </span>
          </div>
          <div className="divide-y divide-[var(--border-soft)]">{active.map((c) => renderRow(c, false))}</div>
        </section>
      )}

      {archived.length > 0 && (
        <section
          data-testid="calendar-campaigns-archived"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
        >
          <button
            type="button"
            data-testid="calendar-campaigns-archived-toggle"
            onClick={() => setArchivedOpen((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-[12.5px] font-medium text-[var(--muted)] hover:bg-[var(--hover)] ar-ease"
          >
            <span>
              {pick(`已结束/满额/取消活动归档 (${archived.length})`, `Ended / Full / Cancelled Archive (${archived.length})`)}
            </span>
            {archivedOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {archivedOpen && (
            <div className="border-t border-[var(--border-soft)] divide-y divide-[var(--border-soft)]">
              {archived.map((c) => renderRow(c, true))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
