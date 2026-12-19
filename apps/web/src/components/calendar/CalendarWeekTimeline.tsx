import { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { formatDayGroupLabel, getLocalDayKey } from '../../lib/calendar-ics';
import { isCalendarRowSelected, type CalendarSelection } from '../../lib/calendar-layout-helpers';
import { formatShortChain } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { MilestoneItem } from '../../types/api';
import { CalendarEventRow } from './CalendarEventRow';

interface CalendarWeekTimelineProps {
  items: MilestoneItem[];
  title: string;
  isPro: boolean;
  trackedHandles: Set<string>;
  selectedEvent: CalendarSelection | null;
  onSelectEvent: (item: MilestoneItem) => void;
  onToggleTrack: (handle: string) => void;
  onOpenUpgrade: () => void;
}

const GRADE_RANK: Record<string, number> = { S: 0, A: 1, B: 2, C: 3 };

interface DayGroup {
  dayKey: string;
  sampleIso: string;
  monthDay: string;
  items: MilestoneItem[];
}

interface DayCluster {
  clusterKey: string;
  chainLabel: string;
  visible: MilestoneItem[];
  collapsed: MilestoneItem[];
}

function buildDayClusters(dayKey: string, items: MilestoneItem[]): DayCluster[] {
  const byChain = new Map<string, MilestoneItem[]>();
  const order: string[] = [];

  for (const m of items) {
    const chainLabel = m.chain ? formatShortChain(m.chain) : '';
    const key = chainLabel ? `chain:${chainLabel.toLowerCase()}` : `single:${m.id}`;
    if (!byChain.has(key)) {
      byChain.set(key, []);
      order.push(key);
    }
    byChain.get(key)!.push(m);
  }

  const out: DayCluster[] = [];
  for (const key of order) {
    const list = byChain.get(key)!;
    const chainLabel = list[0]?.chain ? formatShortChain(list[0].chain) : '';
    if (chainLabel && list.length >= 4) {
      const sorted = [...list].sort(
        (a, b) => (GRADE_RANK[(a.grade || '').toUpperCase()] ?? 9) - (GRADE_RANK[(b.grade || '').toUpperCase()] ?? 9)
      );
      out.push({ clusterKey: `${dayKey}::${key}`, chainLabel, visible: sorted.slice(0, 2), collapsed: sorted.slice(2) });
    } else {
      out.push({ clusterKey: `${dayKey}::${key}`, chainLabel, visible: list, collapsed: [] });
    }
  }
  return out;
}

export function CalendarWeekTimeline({
  items,
  title,
  isPro,
  trackedHandles,
  selectedEvent,
  onSelectEvent,
  onToggleTrack,
  onOpenUpgrade,
}: CalendarWeekTimelineProps) {
  const { lang, pick } = useI18n();
  const [expandedClusters, setExpandedClusters] = useState<Record<string, boolean>>({});
  const todayKey = getLocalDayKey(new Date().toISOString());

  const dayGroups = useMemo<DayGroup[]>(() => {
    const map = new Map<string, DayGroup>();
    const sorted = [...items].sort((a, b) => {
      const am = Date.parse(a.effective_at || a.starts_at || a.ends_at || '') || Number.MAX_SAFE_INTEGER;
      const bm = Date.parse(b.effective_at || b.starts_at || b.ends_at || '') || Number.MAX_SAFE_INTEGER;
      return am - bm;
    });
    for (const m of sorted) {
      const iso = m.effective_at || m.starts_at || m.ends_at || '';
      const key = getLocalDayKey(iso) || 'undated';
      if (!map.has(key)) {
        const d = iso ? new Date(iso) : null;
        const md = d && !Number.isNaN(d.getTime()) ? `${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}` : '—';
        map.set(key, { dayKey: key, sampleIso: iso, monthDay: md, items: [] });
      }
      map.get(key)!.items.push(m);
    }
    return Array.from(map.values());
  }, [items]);

  if (items.length === 0) return null;

  return (
    <section
      id="cal-section-this_week"
      data-testid="calendar-bucket-this_week"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
    >
      <div className="px-4 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="ar-dot bg-[var(--amber)]" />
          <h3 className="ar-heading text-[13.5px] font-semibold text-[var(--ink)] m-0">{title}</h3>
        </div>
        <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-xs font-medium mono-num text-[var(--muted)]">
          {items.length}
        </span>
      </div>

      <div>
        {dayGroups.map((group) => {
          const clusters = buildDayClusters(group.dayKey, group.items);
          const isToday = group.dayKey === todayKey;
          return (
            <div key={group.dayKey}>
              <div className="sticky top-0 z-10 px-4 py-1.5 bg-[var(--surface-sub)]/95 backdrop-blur-sm border-y border-[var(--border-soft)] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold mono-num ${isToday ? 'bg-[var(--brand)] text-white' : 'bg-[var(--surface)] border border-[var(--border)] text-[var(--ink)]'}`}>
                    {group.monthDay}
                  </span>
                  <span className="text-[12px] font-semibold text-[var(--ink)]">
                    {formatDayGroupLabel(group.sampleIso, lang)}
                  </span>
                </div>
                <span className="mono-num text-[11px] text-[var(--muted)]">
                  {pick(`${group.items.length} 项活动`, `${group.items.length} events`)}
                </span>
              </div>
              <div className="divide-y divide-[var(--border-soft)]">
                {clusters.map((cluster) => {
                  const isOpen = Boolean(expandedClusters[cluster.clusterKey]);
                  const shown = isOpen ? [...cluster.visible, ...cluster.collapsed] : cluster.visible;
                  return (
                    <div key={cluster.clusterKey} className="divide-y divide-[var(--border-soft)]">
                      {shown.map((m) => (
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
                      {cluster.collapsed.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setExpandedClusters((prev) => ({ ...prev, [cluster.clusterKey]: !prev[cluster.clusterKey] }))}
                          className="w-full px-4 py-2 bg-[var(--surface-sub)]/50 hover:bg-[var(--hover)] text-xs font-medium text-[var(--brand)] flex items-center justify-center gap-1 ar-ease"
                        >
                          {isOpen ? (
                            <>
                              <span>{pick(`收起同日 ${cluster.chainLabel} 其余 ${cluster.collapsed.length} 项`, `Collapse ${cluster.collapsed.length} more`)}</span>
                              <ChevronUp size={13} />
                            </>
                          ) : (
                            <>
                              <span>{pick(`展开同日 ${cluster.chainLabel} 其余 ${cluster.collapsed.length} 项`, `Show ${cluster.collapsed.length} more`)}</span>
                              <ChevronDown size={13} />
                            </>
                          )}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
