import { useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { isCalendarRowSelected, type CalendarSelection } from '../../lib/calendar-layout-helpers';
import { useI18n } from '../../lib/i18n';
import type { MilestoneItem } from '../../types/api';
import { CalendarEventRow } from './CalendarEventRow';
import { CalendarWeekTimeline } from './CalendarWeekTimeline';

export interface FilteredCalendarBuckets {
  urgent_48h: MilestoneItem[];
  this_week: MilestoneItem[];
  later: MilestoneItem[];
  ongoing: MilestoneItem[];
  tba: MilestoneItem[];
  recently_ended: MilestoneItem[];
}

interface CalendarBucketsPanelProps {
  filtered: FilteredCalendarBuckets;
  isPro: boolean;
  trackedHandles: Set<string>;
  selectedEvent: CalendarSelection | null;
  forceExpandEnded?: boolean;
  forceExpandTba?: boolean;
  onSelectEvent: (item: MilestoneItem) => void;
  onToggleTrack: (handle: string) => void;
  onOpenUpgrade: () => void;
}

const ONGOING_PREVIEW_LIMIT = 10;

export function CalendarBucketsPanel({
  filtered,
  isPro,
  trackedHandles,
  selectedEvent,
  forceExpandEnded = false,
  forceExpandTba = false,
  onSelectEvent,
  onToggleTrack,
  onOpenUpgrade,
}: CalendarBucketsPanelProps) {
  const { pick } = useI18n();
  const [ongoingExpanded, setOngoingExpanded] = useState(false);
  const [unboundedOngoingExpanded, setUnboundedOngoingExpanded] = useState(false);
  const [tbaExpanded, setTbaExpanded] = useState(false);
  const [endedExpanded, setEndedExpanded] = useState(false);

  const boundedOngoing = filtered.ongoing.filter((m) => Boolean(m.ends_at));
  const unboundedOngoing = filtered.ongoing.filter((m) => !m.ends_at);
  const showTba = forceExpandTba || tbaExpanded;
  const showEnded = forceExpandEnded || endedExpanded;

  const renderBucket = (
    key: string,
    title: string,
    dotCls: string,
    items: MilestoneItem[],
    opts: { urgent?: boolean; limit?: number; expanded?: boolean; onToggle?: () => void } = {}
  ) => {
    if (items.length === 0) return null;
    const shown = opts.limit && !opts.expanded ? items.slice(0, opts.limit) : items;
    const remaining = items.length - shown.length;
    return (
      <section
        id={`cal-section-${key}`}
        key={key}
        data-testid={`calendar-bucket-${key}`}
        className={`rounded-xl border bg-[var(--surface)] overflow-hidden ${
          opts.urgent ? 'border-[var(--rose-border)]' : 'border-[var(--border)]'
        }`}
      >
        <div className={`px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2 ${opts.urgent ? 'bg-[var(--rose-soft)]/45' : ''}`}>
          <div className="flex items-center gap-2">
            <span className={`ar-dot ${dotCls}`} />
            <h3 className={`ar-heading text-[13.5px] font-semibold m-0 ${opts.urgent ? 'text-[var(--rose)]' : 'text-[var(--ink)]'}`}>
              {title}
            </h3>
          </div>
          <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-xs font-medium mono-num text-[var(--muted)]">
            {items.length}
          </span>
        </div>
        <div className="divide-y divide-[var(--border-soft)]">
          {shown.map((m) => (
            <CalendarEventRow
              key={m.id}
              item={m}
              isPro={isPro}
              isTracked={Boolean(m.handle && trackedHandles.has(m.handle.toLowerCase()))}
              isSelected={isCalendarRowSelected(m, selectedEvent)}
              urgent={opts.urgent}
              onSelectEvent={onSelectEvent}
              onToggleTrack={onToggleTrack}
              onOpenUpgrade={onOpenUpgrade}
            />
          ))}
          {opts.limit && items.length > opts.limit && opts.onToggle && (
            <button
              type="button"
              onClick={opts.onToggle}
              className="w-full px-4 py-2.5 bg-[var(--surface-sub)]/45 hover:bg-[var(--hover)] text-xs font-medium text-[var(--brand)] flex items-center justify-center gap-1 ar-ease"
            >
              {opts.expanded ? (
                <>
                  <span>{pick('收起部分活动', 'Show less')}</span>
                  <ChevronUp size={13} />
                </>
              ) : (
                <>
                  <span>{pick(`展开其余 ${remaining} 项`, `Show ${remaining} more`)}</span>
                  <ChevronDown size={13} />
                </>
              )}
            </button>
          )}
        </div>
      </section>
    );
  };

  return (
    <div className="space-y-3.5">
      {renderBucket('urgent_48h', pick('48 小时内急件窗口', 'Closing Within 48 Hours'), 'bg-[var(--rose)]', filtered.urgent_48h, { urgent: true })}

      {filtered.this_week.length > 0 && (
        <CalendarWeekTimeline
          items={filtered.this_week}
          title={pick('未来 7 天日程', 'Next 7 Days')}
          isPro={isPro}
          trackedHandles={trackedHandles}
          selectedEvent={selectedEvent}
          onSelectEvent={onSelectEvent}
          onToggleTrack={onToggleTrack}
          onOpenUpgrade={onOpenUpgrade}
        />
      )}

      {renderBucket('later', pick('后续待开日程', 'Upcoming Later'), 'bg-[var(--brand)]', filtered.later)}

      {renderBucket('ongoing', pick('限时进行中（有明确截止日）', 'Ongoing With Deadline'), 'bg-[var(--green)]', boundedOngoing, {
        limit: ONGOING_PREVIEW_LIMIT,
        expanded: ongoingExpanded,
        onToggle: () => setOngoingExpanded((v) => !v),
      })}

      {unboundedOngoing.length > 0 && (
        <section id="cal-section-ongoing-unbounded" data-testid="calendar-bucket-ongoing-unbounded" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <button type="button" onClick={() => setUnboundedOngoingExpanded((v) => !v)} className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--hover)] ar-ease">
            <span className="text-[13px] font-medium text-[var(--muted)]">
              {unboundedOngoingExpanded
                ? pick(`收起 ${unboundedOngoing.length} 个无截止日期长期项目`, `Hide ${unboundedOngoing.length} undated ongoing`)
                : pick(`展开其余 ${unboundedOngoing.length} 个无截止日期长期进行中项目`, `Show ${unboundedOngoing.length} undated ongoing`)}
            </span>
            <span className="text-xs text-[var(--muted)]">{unboundedOngoingExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</span>
          </button>
          {unboundedOngoingExpanded && (
            <div className="border-t border-[var(--border-soft)] divide-y divide-[var(--border-soft)]">
              {unboundedOngoing.slice(0, 40).map((m) => (
                <CalendarEventRow
                  key={m.id} item={m} isPro={isPro}
                  isTracked={Boolean(m.handle && trackedHandles.has(m.handle.toLowerCase()))}
                  isSelected={isCalendarRowSelected(m, selectedEvent)}
                  onSelectEvent={onSelectEvent} onToggleTrack={onToggleTrack} onOpenUpgrade={onOpenUpgrade}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {filtered.tba.length > 0 && (
        <section id="cal-section-tba" data-testid="calendar-bucket-tba" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <button type="button" onClick={() => setTbaExpanded((v) => !v)} className="w-full px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[var(--hover)] ar-ease">
            <span className="text-[13px] font-medium text-[var(--ink-2)]">
              {showTba
                ? pick(`收起 ${filtered.tba.length} 个时间待定项目`, `Hide ${filtered.tba.length} TBA projects`)
                : pick(`查看 ${filtered.tba.length} 个时间待定项目 (TBA)`, `View ${filtered.tba.length} TBA projects`)}
            </span>
            <span className="text-xs text-[var(--muted)]">{showTba ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</span>
          </button>
          {showTba && (
            <div className="border-t border-[var(--border-soft)] divide-y divide-[var(--border-soft)]">
              {filtered.tba.map((m) => (
                <CalendarEventRow
                  key={m.id}
                  item={m}
                  isPro={isPro}
                  isTracked={Boolean(m.handle && trackedHandles.has(m.handle.toLowerCase()))}
                  isSelected={isCalendarRowSelected(m, selectedEvent)}
                  onSelectEvent={onSelectEvent}
                  onToggleTrack={onToggleTrack}
                  onOpenUpgrade={onOpenUpgrade}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {filtered.recently_ended.length > 0 && (
        <section id="cal-section-ended" data-testid="calendar-bucket-ended" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <button type="button" onClick={() => setEndedExpanded((v) => !v)} className="w-full px-4 py-2.5 flex items-center justify-between text-[13px] font-medium text-[var(--muted)] hover:bg-[var(--hover)] ar-ease">
            <span>{pick(`近期已结束 (${filtered.recently_ended.length})`, `Recently Ended (${filtered.recently_ended.length})`)}</span>
            {showEnded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
          </button>
          {showEnded && (
            <div className="border-t border-[var(--border-soft)] divide-y divide-[var(--border-soft)]">
              {filtered.recently_ended.map((m) => (
                <CalendarEventRow
                  key={m.id}
                  item={m}
                  isPro={isPro}
                  isTracked={Boolean(m.handle && trackedHandles.has(m.handle.toLowerCase()))}
                  isSelected={isCalendarRowSelected(m, selectedEvent)}
                  muted
                  onSelectEvent={onSelectEvent}
                  onToggleTrack={onToggleTrack}
                  onOpenUpgrade={onOpenUpgrade}
                />
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
