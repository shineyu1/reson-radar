import {
  GAMEFI_SECTOR,
  hasActiveDiscoverQuickView,
  isMemeLaunchpadActive,
  MEME_LAUNCHPAD_SECTOR,
  toggleMemeLaunchpadShortcut,
  type MemeLaunchpadRestoreSnapshot,
} from './discover-sector-helpers';
import type { DiscoverQuery, LangCode, ProjectSummary } from '../types/api';

export const DISCOVER_UNREAD_ONLY_STORAGE_KEY = 'reson_discover_unread_only_v1';

export type InboxVisualState = 'unread_new' | 'fresh_catalyst' | 'seen';
export type CaptureTimeGroupKey = 'today' | 'recent_3d' | 'earlier';

export interface CaptureTimeGroup<T = ProjectSummary> {
  key: CaptureTimeGroupKey;
  labelZh: string;
  labelEn: string;
  label: string;
  count: number;
  items: T[];
}

export interface MemeLaunchpadPreLaunchSnapshot {
  base: MemeLaunchpadRestoreSnapshot | null;
  preLaunchOnly: boolean | undefined;
}

export interface MemeLaunchpadPreLaunchToggleResult {
  activated: boolean;
  patch: Partial<DiscoverQuery>;
  nextQuery: DiscoverQuery;
  nextSnapshot: MemeLaunchpadPreLaunchSnapshot | null;
}

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'setItem' | 'removeItem'>;

function resolveBrowserStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readUnreadOnlyPreference(storage?: StorageReader | null): boolean {
  const store = storage === undefined ? resolveBrowserStorage() : storage;
  if (!store) return false;
  try {
    const raw = store.getItem(DISCOVER_UNREAD_ONLY_STORAGE_KEY);
    return raw === '1' || raw === 'true';
  } catch {
    return false;
  }
}

export function writeUnreadOnlyPreference(enabled: boolean, storage?: StorageWriter | null): void {
  const store = storage === undefined ? resolveBrowserStorage() : storage;
  if (!store) return;
  try {
    if (enabled) store.setItem(DISCOVER_UNREAD_ONLY_STORAGE_KEY, '1');
    else store.removeItem(DISCOVER_UNREAD_ONLY_STORAGE_KEY);
  } catch {
    /* ignore quota / privacy mode */
  }
}

const EXCLUDED_ACTION_STATUSES = new Set(['joined', 'claimable', 'claimed']);

export function isProjectInboxExcluded(item: Pick<ProjectSummary, 'user_state'>): boolean {
  const st = item.user_state;
  if (!st) return false;
  return Boolean(st.is_tracked || st.is_skipped || (st.action_status && EXCLUDED_ACTION_STATUSES.has(st.action_status)));
}

export function resolveProjectInboxVisualState(
  item: Pick<ProjectSummary, 'locked' | 'is_seen' | 'seen_at' | 'has_fresh_catalyst' | 'user_state'>,
  localViewed = false,
): InboxVisualState {
  if (item.locked) return 'unread_new';
  if (item.has_fresh_catalyst === true) return 'fresh_catalyst';
  if (item.is_seen === true) return 'seen';
  if (item.is_seen === false) return 'unread_new';
  if (localViewed || Boolean(item.seen_at || item.user_state?.last_viewed_at)) return 'seen';
  return 'unread_new';
}

export function isProjectInboxUnread(
  item: Pick<ProjectSummary, 'locked' | 'is_seen' | 'seen_at' | 'has_fresh_catalyst' | 'user_state'>,
): boolean {
  if (item.locked) return false;
  return resolveProjectInboxVisualState(item) !== 'seen' && !isProjectInboxExcluded(item);
}

function normalizeHandleKey(handle?: string | null): string {
  return String(handle || '').replace(/^@+/, '').trim().toLowerCase();
}

function markSingleSummarySeen(item: ProjectSummary, nowIso: string): ProjectSummary {
  return {
    ...item,
    seen_at: nowIso,
    is_seen: true,
    has_fresh_catalyst: false,
    has_unread_update: false,
    user_state: item.user_state ? { ...item.user_state, last_viewed_at: nowIso } : item.user_state,
  };
}

/**
 * Optimistically marks one project as seen in-place without removing it from `items`
 * (preserving selection & row visibility in `unread_only` mode so reading is never interrupted).
 */
export function applyOptimisticMarkSeen(
  items: ProjectSummary[],
  unreadCount: number,
  handle: string,
  nowIso = new Date().toISOString(),
): { items: ProjectSummary[]; unreadCount: number; changed: boolean; decremented: boolean } {
  const key = normalizeHandleKey(handle);
  if (!key) return { items, unreadCount: Math.max(0, unreadCount), changed: false, decremented: false };

  let changed = false;
  let decremented = false;
  const nextItems = items.map((item) => {
    if (normalizeHandleKey(item.handle) !== key || item.locked) return item;
    if (resolveProjectInboxVisualState(item) === 'seen') return item;
    changed = true;
    if (isProjectInboxUnread(item)) decremented = true;
    return markSingleSummarySeen(item, nowIso);
  });

  return {
    items: changed ? nextItems : items,
    unreadCount: Math.max(0, unreadCount - (decremented ? 1 : 0)),
    changed,
    decremented,
  };
}

export function collectMarkSeenHandles(items: ReadonlyArray<ProjectSummary>, limit = 200): string[] {
  const out: string[] = [];
  const seenKeys = new Set<string>();
  for (const item of items) {
    if (item.locked || !item.handle) continue;
    if (resolveProjectInboxVisualState(item) === 'seen') continue;
    const clean = item.handle.replace(/^@+/, '').trim();
    const key = clean.toLowerCase();
    if (!clean || seenKeys.has(key)) continue;
    seenKeys.add(key);
    out.push(clean);
    if (out.length >= limit) break;
  }
  return out;
}

export function applyOptimisticMarkSeenBatch(
  items: ProjectSummary[],
  unreadCount: number,
  handles: ReadonlyArray<string>,
  nowIso = new Date().toISOString(),
): { items: ProjectSummary[]; unreadCount: number; updatedCount: number; decrementedCount: number } {
  const targetSet = new Set(handles.map(normalizeHandleKey).filter(Boolean));
  if (targetSet.size === 0) {
    return { items, unreadCount: Math.max(0, unreadCount), updatedCount: 0, decrementedCount: 0 };
  }

  let updatedCount = 0;
  let decrementedCount = 0;
  const nextItems = items.map((item) => {
    const key = normalizeHandleKey(item.handle);
    if (!key || item.locked || !targetSet.has(key)) return item;
    if (resolveProjectInboxVisualState(item) === 'seen') return item;
    updatedCount += 1;
    if (isProjectInboxUnread(item)) decrementedCount += 1;
    return markSingleSummarySeen(item, nowIso);
  });

  return {
    items: updatedCount > 0 ? nextItems : items,
    unreadCount: Math.max(0, unreadCount - decrementedCount),
    updatedCount,
    decrementedCount,
  };
}

export function isLatestDiscoverySort(query: Pick<DiscoverQuery, 'sort' | 'subtab' | 'v3Sort'>): boolean {
  if (query.v3Sort) return query.v3Sort === 'first_observed' || query.v3Sort === 'surfaced';
  return query.sort === 'latest' || query.sort === 'newest' || (!query.sort && query.subtab === 'latest');
}

const DAY_MS = 86_400_000;
const EN_SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;

function localStartOfDayMs(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
}

export function classifyCaptureTimeBucket(iso?: string | null, nowMs = Date.now()): CaptureTimeGroupKey {
  if (!iso) return 'earlier';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'earlier';
  const todayStart = localStartOfDayMs(nowMs);
  if (ms >= todayStart) return 'today';
  if (nowMs - ms <= 3 * DAY_MS || ms >= todayStart - 2 * DAY_MS) return 'recent_3d';
  return 'earlier';
}

export function groupDiscoverItemsByCaptureTime<T extends Pick<ProjectSummary, 'first_discovered_at' | 'first_observed_at'>>(
  items: ReadonlyArray<T>,
  nowMs = Date.now(),
  lang: LangCode = 'zh',
): CaptureTimeGroup<T>[] {
  const buckets: Record<CaptureTimeGroupKey, T[]> = { today: [], recent_3d: [], earlier: [] };
  for (const item of items) {
    buckets[classifyCaptureTimeBucket(item.first_observed_at || item.first_discovered_at, nowMs)].push(item);
  }
  const defs: Array<{ key: CaptureTimeGroupKey; labelZh: string; labelEn: string }> = [
    { key: 'today', labelZh: '今天新捕获', labelEn: 'Captured Today' },
    { key: 'recent_3d', labelZh: '近 3 天', labelEn: 'Last 3 Days' },
    { key: 'earlier', labelZh: '更早', labelEn: 'Earlier' },
  ];
  return defs
    .filter((d) => buckets[d.key].length > 0)
    .map((d) => ({
      ...d,
      label: lang === 'en' ? d.labelEn : d.labelZh,
      count: buckets[d.key].length,
      items: buckets[d.key],
    }));
}

export function formatRelativeCaptureTime(
  iso?: string | null,
  lang: LangCode = 'zh',
  nowMs = Date.now(),
): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const diffMs = Math.max(0, nowMs - ms);
  const diffMin = Math.floor(diffMs / 60_000);
  const diffHr = Math.floor(diffMs / 3_600_000);
  const dayDiff = Math.round((localStartOfDayMs(nowMs) - localStartOfDayMs(ms)) / DAY_MS);

  if (diffMin < 1) return lang === 'en' ? 'Just captured' : '刚刚捕获';
  if (diffMin < 60) return lang === 'en' ? `${diffMin}m ago` : `${diffMin}分钟前捕获`;
  if (diffHr < 12) return lang === 'en' ? `${diffHr}h ago` : `${diffHr}小时前捕获`;
  if (dayDiff <= 0) return lang === 'en' ? 'Today' : '今天';
  if (dayDiff === 1) return lang === 'en' ? 'Yesterday' : '昨天';
  if (dayDiff <= 7) return lang === 'en' ? `${dayDiff}d ago` : `${dayDiff}天前捕获`;

  const d = new Date(ms);
  const now = new Date(nowMs);
  const sameYear = d.getFullYear() === now.getFullYear();
  if (lang === 'en') {
    const mon = EN_SHORT_MONTHS[d.getMonth()] ?? '';
    return sameYear ? `${mon} ${d.getDate()}` : `${mon} ${d.getDate()}, ${d.getFullYear()}`;
  }
  return sameYear
    ? `${d.getMonth() + 1}月${d.getDate()}日`
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

/**
 * Composes on top of `toggleMemeLaunchpadShortcut` without duplicating sector/sort/pool logic:
 * - Entering Meme Launchpad defaults `preLaunchOnly = true` (`pre_launch_only=1`).
 * - Exiting Meme Launchpad restores the user's prior `preLaunchOnly` state (typically `undefined`).
 */
export function toggleMemeLaunchpadWithPreLaunch(
  current: DiscoverQuery,
  previousSnapshot: MemeLaunchpadPreLaunchSnapshot | null,
): MemeLaunchpadPreLaunchToggleResult {
  const baseRes = toggleMemeLaunchpadShortcut(current, previousSnapshot?.base ?? null);
  if (baseRes.activated) {
    const patch: Partial<DiscoverQuery> = { ...baseRes.patch, preLaunchOnly: true };
    return {
      activated: true,
      patch,
      nextQuery: { ...current, ...patch },
      nextSnapshot: { base: baseRes.nextSnapshot, preLaunchOnly: current.preLaunchOnly },
    };
  }
  const restoredPreLaunch = previousSnapshot ? previousSnapshot.preLaunchOnly : undefined;
  const patch: Partial<DiscoverQuery> = { ...baseRes.patch, preLaunchOnly: restoredPreLaunch };
  return {
    activated: false,
    patch,
    nextQuery: { ...current, ...patch },
    nextSnapshot: null,
  };
}

export function setMemePreLaunchOnly(current: DiscoverQuery, enabled: boolean): DiscoverQuery {
  return { ...current, preLaunchOnly: enabled };
}

export function resolveDiscoverQueryChange(
  prev: DiscoverQuery,
  patch: Partial<DiscoverQuery>,
): DiscoverQuery {
  const next: DiscoverQuery = { ...prev, ...patch };
  if (patch.subtab === 'featured') next.sort = undefined;
  if (patch.sector !== undefined && patch.quickView === undefined) {
    next.quickView = patch.sector === GAMEFI_SECTOR ? 'gamefi' : undefined;
  } else if (patch.quickView === 'gamefi' && patch.sector === undefined) {
    next.sector = GAMEFI_SECTOR;
  }
  const leavingMemeLaunchpad =
    isMemeLaunchpadActive(prev) &&
    patch.sector !== undefined &&
    patch.sector !== MEME_LAUNCHPAD_SECTOR;
  const leavingLastQuickView = hasActiveDiscoverQuickView(prev) && !hasActiveDiscoverQuickView(next);
  if ((leavingMemeLaunchpad || leavingLastQuickView) && patch.preLaunchOnly === undefined) {
    next.preLaunchOnly = undefined;
  }
  return next;
}
