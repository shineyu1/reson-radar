import type { MilestoneItem } from '../types/api';

export const CALENDAR_DESKTOP_3COL_MIN_WIDTH = 1280;

export type CalendarLayoutMode = 'desktop_3col' | 'compact_drawer';
export type CalendarStatusFilter = 'all' | 'urgent_48h' | 'ongoing' | 'upcoming' | 'ended';

export interface CalendarBucketsShape {
  urgent_48h: MilestoneItem[];
  this_week: MilestoneItem[];
  later: MilestoneItem[];
  ongoing: MilestoneItem[];
  tba: MilestoneItem[];
  recently_ended: MilestoneItem[];
}

export interface CalendarSelection {
  handle: string;
  eventId: string | number | null;
}

export interface CalendarRowClickOutcome {
  selection: CalendarSelection | null;
  openDrawer: boolean;
  requiresUpgrade: boolean;
}

export function resolveCalendarLayoutMode(viewportWidth: number): CalendarLayoutMode {
  return viewportWidth >= CALENDAR_DESKTOP_3COL_MIN_WIDTH ? 'desktop_3col' : 'compact_drawer';
}

export function shouldOpenCalendarDrawerOnSelect(viewportWidth: number): boolean {
  return resolveCalendarLayoutMode(viewportWidth) === 'compact_drawer';
}

export function normalizeCalendarHandle(handle?: string | null): string {
  return String(handle || '').replace(/^@+/, '').trim().toLowerCase();
}

export function matchesCalendarSearch(item: MilestoneItem, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  const fields = [
    item.project_name,
    item.handle,
    item.stage_name_zh,
    item.stage_name_en,
    item.chain,
    item.action_label_zh,
    item.action_label_en,
  ];
  return fields.some((field) => typeof field === 'string' && field.toLowerCase().includes(q));
}

export function filterCalendarBucketsBySearch(
  buckets: CalendarBucketsShape,
  rawQuery: string,
): CalendarBucketsShape {
  const q = rawQuery.trim();
  if (!q) return buckets;
  const match = (list: MilestoneItem[]) => list.filter((item) => matchesCalendarSearch(item, q));
  return {
    urgent_48h: match(buckets.urgent_48h),
    this_week: match(buckets.this_week),
    later: match(buckets.later),
    ongoing: match(buckets.ongoing),
    tba: match(buckets.tba),
    recently_ended: match(buckets.recently_ended),
  };
}

export function filterCalendarBucketsByStatus(
  buckets: CalendarBucketsShape,
  status: CalendarStatusFilter,
): CalendarBucketsShape {
  if (status === 'all') return buckets;
  return {
    urgent_48h: status === 'urgent_48h' ? buckets.urgent_48h : [],
    this_week: status === 'upcoming' ? buckets.this_week : [],
    later: status === 'upcoming' ? buckets.later : [],
    ongoing: status === 'ongoing' ? buckets.ongoing : [],
    tba: status === 'upcoming' ? buckets.tba : [],
    recently_ended: status === 'ended' ? buckets.recently_ended : [],
  };
}

export function countCalendarStatusBuckets(
  buckets: CalendarBucketsShape | null,
): Record<CalendarStatusFilter, number> {
  if (!buckets) {
    return { all: 0, urgent_48h: 0, ongoing: 0, upcoming: 0, ended: 0 };
  }
  const urgent_48h = buckets.urgent_48h.length;
  const ongoing = buckets.ongoing.length;
  const upcoming = buckets.this_week.length + buckets.later.length + buckets.tba.length;
  const ended = buckets.recently_ended.length;
  return {
    all: urgent_48h + ongoing + upcoming + ended,
    urgent_48h,
    ongoing,
    upcoming,
    ended,
  };
}

export function flattenSelectableCalendarItems(
  buckets: CalendarBucketsShape | null,
): MilestoneItem[] {
  if (!buckets) return [];
  const ordered = [
    ...buckets.urgent_48h,
    ...buckets.this_week,
    ...buckets.later,
    ...buckets.ongoing,
    ...buckets.tba,
    ...buckets.recently_ended,
  ];
  return ordered.filter((item) => !item.locked && normalizeCalendarHandle(item.handle).length > 0);
}

export function reconcileCalendarSelection(
  current: CalendarSelection | null,
  buckets: CalendarBucketsShape | null,
  mode: CalendarLayoutMode,
): CalendarSelection | null {
  const selectable = flattenSelectableCalendarItems(buckets);
  if (selectable.length === 0) return null;

  if (current) {
    const curHandle = normalizeCalendarHandle(current.handle);
    if (current.eventId != null) {
      const exact = selectable.find(
        (item) =>
          String(item.id) === String(current.eventId) &&
          normalizeCalendarHandle(item.handle) === curHandle,
      );
      if (exact) {
        return { handle: normalizeCalendarHandle(exact.handle), eventId: exact.id };
      }
    }
    const byHandle = selectable.find((item) => normalizeCalendarHandle(item.handle) === curHandle);
    if (byHandle) {
      return { handle: normalizeCalendarHandle(byHandle.handle), eventId: byHandle.id };
    }
  }

  if (mode === 'desktop_3col') {
    const first = selectable[0];
    return { handle: normalizeCalendarHandle(first.handle), eventId: first.id };
  }

  return null;
}

export function applyCalendarRowSelection(
  item: MilestoneItem,
  viewportWidth: number,
): CalendarRowClickOutcome {
  if (item.locked) {
    return { selection: null, openDrawer: false, requiresUpgrade: true };
  }
  const cleanHandle = normalizeCalendarHandle(item.handle);
  if (!cleanHandle) {
    return { selection: null, openDrawer: false, requiresUpgrade: false };
  }
  return {
    selection: { handle: cleanHandle, eventId: item.id },
    openDrawer: shouldOpenCalendarDrawerOnSelect(viewportWidth),
    requiresUpgrade: false,
  };
}

export function isCalendarRowSelected(
  item: MilestoneItem,
  selection: CalendarSelection | null,
): boolean {
  if (!selection || item.locked) return false;
  const cleanHandle = normalizeCalendarHandle(item.handle);
  if (!cleanHandle) return false;
  if (selection.eventId != null) {
    return String(item.id) === String(selection.eventId) && cleanHandle === normalizeCalendarHandle(selection.handle);
  }
  return cleanHandle === normalizeCalendarHandle(selection.handle);
}
