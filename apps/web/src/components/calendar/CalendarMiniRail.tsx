import { useMemo, useState } from 'react';
import { Bookmark, ChevronLeft, ChevronRight, Download, Lock, X } from 'lucide-react';
import { getLocalDayKey } from '../../lib/calendar-ics';
import { countCalendarStatusBuckets, type CalendarStatusFilter } from '../../lib/calendar-layout-helpers';
import { useI18n } from '../../lib/i18n';
import type { MilestoneItem } from '../../types/api';
import type { FilteredCalendarBuckets } from './CalendarBucketsPanel';

interface CalendarMiniRailProps {
  filtered: FilteredCalendarBuckets | null;
  displayed?: FilteredCalendarBuckets | null;
  selectedDayKey: string | null;
  onSelectDayKey: (dayKey: string | null) => void;
  statusFilter: CalendarStatusFilter;
  onChangeStatusFilter: (next: CalendarStatusFilter) => void;
  scope: 'all' | 'mine';
  onChangeScope: (next: 'all' | 'mine') => void;
  isPro: boolean;
  onExportIcs: () => void;
  tzLabel: string;
}

const WEEKDAYS_ZH = ['一', '二', '三', '四', '五', '六', '日'];
const WEEKDAYS_EN = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

function toDayKey(y: number, mZero: number, d: number): string {
  return `${y}-${String(mZero + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

export function CalendarMiniRail({
  filtered,
  displayed,
  selectedDayKey,
  onSelectDayKey,
  statusFilter,
  onChangeStatusFilter,
  scope,
  onChangeScope,
  isPro,
  onExportIcs,
  tzLabel,
}: CalendarMiniRailProps) {
  const { lang, pick } = useI18n();
  const today = useMemo(() => new Date(), []);
  const todayKey = toDayKey(today.getFullYear(), today.getMonth(), today.getDate());
  const [viewYear, setViewYear] = useState(today.getFullYear());
  const [viewMonth, setViewMonth] = useState(today.getMonth());

  const dayDots = useMemo(() => {
    const map = new Map<string, { count: number; tone: 'rose' | 'amber' | 'green' }>();
    if (!filtered) return map;
    const addList = (list: MilestoneItem[], tone: 'rose' | 'amber' | 'green') => {
      for (const m of list) {
        const keys = new Set(
          [m.starts_at, m.effective_at, m.ends_at].map((iso) => getLocalDayKey(iso)).filter(Boolean),
        );
        for (const key of keys) {
          const cur = map.get(key);
          if (!cur) {
            map.set(key, { count: 1, tone });
          } else {
            const nextTone =
              cur.tone === 'rose' || tone === 'rose'
                ? 'rose'
                : cur.tone === 'amber' || tone === 'amber'
                  ? 'amber'
                  : 'green';
            map.set(key, { count: cur.count + 1, tone: nextTone });
          }
        }
      }
    };
    addList(filtered.urgent_48h, 'rose');
    addList(filtered.this_week, 'amber');
    addList(filtered.later, 'amber');
    addList(filtered.ongoing, 'green');
    return map;
  }, [filtered]);

  const monthCells = useMemo(() => {
    const first = new Date(viewYear, viewMonth, 1);
    const startOffset = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<{ day: number | null; key: string }> = [];
    for (let i = 0; i < startOffset; i++) cells.push({ day: null, key: `pad-${i}` });
    for (let d = 1; d <= daysInMonth; d++) cells.push({ day: d, key: toDayKey(viewYear, viewMonth, d) });
    return cells;
  }, [viewYear, viewMonth]);

  const shiftMonth = (delta: number) => {
    const next = new Date(viewYear, viewMonth + delta, 1);
    setViewYear(next.getFullYear());
    setViewMonth(next.getMonth());
  };

  const trackedOnlyActive = scope === 'mine';
  const statusCounts = useMemo(() => countCalendarStatusBuckets(displayed || filtered), [displayed, filtered]);

  const statusRows: Array<{
    key: Exclude<CalendarStatusFilter, 'all'>;
    label: string;
    count: number;
    dot: string;
    valCls: string;
  }> = [
    {
      key: 'urgent_48h',
      label: pick('48h 临近截止', 'Closing <48h'),
      count: statusCounts.urgent_48h,
      dot: 'bg-[var(--rose)]',
      valCls: statusCounts.urgent_48h > 0 ? 'text-[var(--rose)]' : 'text-[var(--muted)]',
    },
    {
      key: 'ongoing',
      label: pick('进行中可参与', 'Live / Ongoing'),
      count: statusCounts.ongoing,
      dot: 'bg-[var(--green)]',
      valCls: statusCounts.ongoing > 0 ? 'text-[var(--green)]' : 'text-[var(--muted)]',
    },
    {
      key: 'upcoming',
      label: pick('即将开放', 'Upcoming'),
      count: statusCounts.upcoming,
      dot: 'bg-[var(--amber)]',
      valCls: statusCounts.upcoming > 0 ? 'text-[var(--ink)]' : 'text-[var(--muted)]',
    },
    {
      key: 'ended',
      label: pick('已结束', 'Ended'),
      count: statusCounts.ended,
      dot: 'bg-[var(--muted-2)]',
      valCls: 'text-[var(--muted)]',
    },
  ];

  return (
    <aside
      data-testid="calendar-mini-rail"
      className="hidden lg:flex flex-col w-[260px] 2xl:w-[272px] shrink-0 h-full min-h-0 border-r border-[var(--border-soft)] bg-[var(--surface)] p-3.5 space-y-3.5 overflow-y-auto select-none"
    >
      {/* 1. Compact Mini Month Calendar */}
      <div className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/55 p-3 space-y-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <span className="text-[13px] font-semibold text-[var(--ink)] mono-num">
            {lang === 'en' ? `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}` : `${viewYear}年${viewMonth + 1}月`}
          </span>
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setViewYear(today.getFullYear());
                setViewMonth(today.getMonth());
                onSelectDayKey(null);
              }}
              className="h-6 px-1.5 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[11px] font-medium text-[var(--ink-2)] ar-ease"
            >
              {pick('今天', 'Today')}
            </button>
            <button
              type="button"
              aria-label={pick('上个月', 'Previous month')}
              onClick={() => shiftMonth(-1)}
              className="h-6 w-6 rounded-md hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              <ChevronLeft size={13.5} />
            </button>
            <button
              type="button"
              aria-label={pick('下个月', 'Next month')}
              onClick={() => shiftMonth(1)}
              className="h-6 w-6 rounded-md hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              <ChevronRight size={13.5} />
            </button>
          </div>
        </div>

        <div className="grid grid-cols-7 gap-0.5 text-center text-[10.5px] font-medium text-[var(--muted)]">
          {(lang === 'en' ? WEEKDAYS_EN : WEEKDAYS_ZH).map((w, i) => (
            <div key={i} className="py-0.5">{w}</div>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-0.5">
          {monthCells.map((cell) => {
            if (!cell.day) return <div key={cell.key} className="h-7" />;
            const dot = dayDots.get(cell.key);
            const isToday = cell.key === todayKey;
            const isSelected = cell.key === selectedDayKey;
            const dotCls =
              dot?.tone === 'rose'
                ? 'bg-[var(--rose)]'
                : dot?.tone === 'amber'
                  ? 'bg-[var(--amber)]'
                  : 'bg-[var(--green)]';
            return (
              <button
                key={cell.key}
                type="button"
                title={dot ? pick(`${cell.key} · ${dot.count} 项节点`, `${cell.key} · ${dot.count} events`) : cell.key}
                onClick={() => onSelectDayKey(isSelected ? null : cell.key)}
                className={`h-7 rounded-lg flex flex-col items-center justify-center relative text-[11.5px] mono-num ar-ease ${
                  isSelected
                    ? 'bg-[var(--brand)] text-white font-semibold shadow-sm'
                    : isToday
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold ring-1 ring-[var(--brand-border)]'
                      : dot
                        ? 'text-[var(--ink)] font-medium hover:bg-[var(--hover)]'
                        : 'text-[var(--muted)] hover:bg-[var(--hover)]'
                }`}
              >
                <span className="leading-none">{cell.day}</span>
                {dot && (
                  <span
                    className={`mt-0.5 h-1 w-1 rounded-full ${isSelected ? 'bg-white' : dotCls}`}
                  />
                )}
              </button>
            );
          })}
        </div>

        {selectedDayKey && (
          <button
            type="button"
            onClick={() => onSelectDayKey(null)}
            className="w-full h-6 rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] text-[11px] font-medium inline-flex items-center justify-center gap-1 hover:opacity-90 ar-ease"
          >
            <span>{pick(`已选 ${selectedDayKey} · 全部`, `${selectedDayKey} · Reset`)}</span>
            <X size={11} />
          </button>
        )}
      </div>

      {/* 2. Status / Urgency Quick Filters with Count Badges */}
      {(displayed || filtered) && (
        <div data-testid="calendar-status-filter-list" className="space-y-1">
          <div className="px-1 flex items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">
              {pick('状态快筛', 'Status Filter')}
            </span>
            {statusFilter !== 'all' && (
              <button
                type="button"
                onClick={() => onChangeStatusFilter('all')}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline ar-ease"
              >
                {pick('显示全部', 'All')}
              </button>
            )}
          </div>
          {statusRows.map((row) => {
            const active = statusFilter === row.key;
            return (
              <button
                key={row.key}
                type="button"
                data-testid={`calendar-status-filter-${row.key}`}
                aria-pressed={active}
                onClick={() => onChangeStatusFilter(active ? 'all' : row.key)}
                className={`w-full h-8 px-2.5 rounded-lg border flex items-center justify-between text-[12.5px] ar-ease ${
                  active
                    ? 'border-[var(--selected-border)] bg-[var(--selected)] text-[var(--brand)] font-semibold'
                    : 'border-transparent hover:border-[var(--border-soft)] hover:bg-[var(--hover)] text-[var(--ink-2)] font-medium'
                }`}
              >
                <span className="inline-flex items-center gap-2 min-w-0">
                  <span className={`ar-dot shrink-0 ${row.dot}`} />
                  <span className="truncate">{row.label}</span>
                </span>
                <span
                  className={`rounded-md px-1.5 py-0.5 text-[11px] mono-num font-semibold ${
                    active ? 'bg-[var(--brand-soft)] text-[var(--brand)]' : `bg-[var(--surface-sub)] ${row.valCls}`
                  }`}
                >
                  {row.count}
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* 3. Compact Bottom Utilities: Tracked-Only + Manual Tracking Policy + Export .ics */}
      <div className="mt-auto pt-3 border-t border-[var(--border-soft)] space-y-2">
        <div className="space-y-1.5">
          <button
            type="button"
            data-testid="calendar-rail-tracked-only"
            aria-pressed={trackedOnlyActive}
            onClick={() => onChangeScope(trackedOnlyActive ? 'all' : 'mine')}
            className={`w-full h-9 px-2.5 rounded-lg border flex items-center justify-between gap-2 text-[12px] font-medium ar-ease ${
              trackedOnlyActive
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                : 'border-[var(--border)] bg-[var(--bg)]/50 hover:bg-[var(--hover)] text-[var(--ink-2)]'
            }`}
          >
            <span className="inline-flex items-center gap-1.5 min-w-0">
              <Bookmark size={12.5} className={trackedOnlyActive ? 'text-[var(--brand)] shrink-0' : 'text-[var(--muted)] shrink-0'} />
              <span className="truncate">{pick('只看已追踪', 'Tracked Only')}</span>
            </span>
            {!isPro ? (
              <Lock size={11.5} className="text-[var(--muted)] shrink-0" />
            ) : (
              <span className={`h-4 w-7 rounded-full p-0.5 inline-flex items-center shrink-0 ar-ease ${trackedOnlyActive ? 'bg-[var(--brand)] justify-end' : 'bg-[var(--border)] justify-start'}`}>
                <span className="h-3 w-3 rounded-full bg-white shadow-sm" />
              </span>
            )}
          </button>
          <p
            data-testid="calendar-manual-track-policy-note"
            className="m-0 px-1 text-[11px] leading-snug text-[var(--muted)]"
          >
            {pick('仅手动追踪项目触发飞书/TG 主动提醒', 'Only manually tracked projects trigger Feishu/TG alerts')}
          </p>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="calendar-export-ics"
            onClick={onExportIcs}
            className="flex-1 h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center justify-center gap-1.5 whitespace-nowrap ar-ease"
          >
            <Download size={12} className="shrink-0" />
            <span>{pick('导出 .ics', 'Export .ics')}</span>
          </button>
          <span
            data-testid="calendar-timezone-banner"
            title={tzLabel}
            className="h-8 px-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] inline-flex items-center text-[11px] font-medium text-[var(--muted)] mono-num shrink-0 whitespace-nowrap"
          >
            {tzLabel.match(/UTC[+-]\d+(?::\d+)?/)?.[0] || tzLabel}
          </span>
        </div>
      </div>
    </aside>
  );
}
