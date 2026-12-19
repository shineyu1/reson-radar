/**
 * Pure, Node-testable state helpers for Reson V2.2 Inbox Zero & Chain Dropdown Heating Hoist.
 */

export { buildChainDropdownOptions, type ChainDropdownOption } from './chain-opportunities-api';
import type {
  DiscoverHubMode,
  InboxAction,
  InboxCounts,
  InboxMode,
  ProjectSummary,
  UserInboxStatus,
} from '../types/api';

export const INBOX_MODE_STORAGE_KEY = 'reson_inbox_mode_v22';
export const DISCOVER_HUB_MODE_STORAGE_KEY = 'reson_discover_hub_mode_v22';

export const DISCOVER_HUB_TABS: ReadonlyArray<{
  id: DiscoverHubMode;
  labelZh: string;
  labelEn: string;
  emoji: string;
}> = [
  { id: 'early', labelZh: '精选早鸟', labelEn: 'Early Gems', emoji: '🧭' },
  { id: 'funding', labelZh: '融资项目', labelEn: 'Funded', emoji: '🏅' },
  { id: 'meme_launchpad', labelZh: 'Meme 发射台', labelEn: 'Meme Launchpads', emoji: '🚀' },
  { id: 'gamefi', labelZh: 'GameFi', labelEn: 'GameFi', emoji: '🎮' },
  { id: 'btc_ecosystem', labelZh: 'BTC 生态', labelEn: 'BTC Ecosystem', emoji: '🅱️' },
] as const;

type StorageReader = Pick<Storage, 'getItem'>;
type StorageWriter = Pick<Storage, 'setItem' | 'removeItem'>;

function resolveStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null;
  } catch {
    return null;
  }
}

export function readInboxModePreference(storage?: StorageReader | null): InboxMode {
  const store = storage === undefined ? resolveStorage() : storage;
  if (!store) return 'pending';
  try {
    const raw = store.getItem(INBOX_MODE_STORAGE_KEY);
    if (raw === 'pending' || raw === 'all' || raw === 'seen' || raw === 'muted') return raw;
    return 'pending';
  } catch {
    return 'pending';
  }
}

export function writeInboxModePreference(mode: InboxMode, storage?: StorageWriter | null): void {
  const store = storage === undefined ? resolveStorage() : storage;
  if (!store) return;
  try {
    store.setItem(INBOX_MODE_STORAGE_KEY, mode);
  } catch {
    /* ignore storage errors */
  }
}

export function readDiscoverHubModePreference(
  fallback: DiscoverHubMode = 'early',
  storage?: StorageReader | null,
): DiscoverHubMode {
  const store = storage === undefined ? resolveStorage() : storage;
  if (!store) return fallback;
  try {
    const raw = store.getItem(DISCOVER_HUB_MODE_STORAGE_KEY);
    if (
      raw === 'early' ||
      raw === 'funding' ||
      raw === 'meme_launchpad' ||
      raw === 'gamefi' ||
      raw === 'btc_ecosystem'
    ) {
      return raw;
    }
    return fallback;
  } catch {
    return fallback;
  }
}

export function writeDiscoverHubModePreference(
  mode: DiscoverHubMode,
  storage?: StorageWriter | null,
): void {
  const store = storage === undefined ? resolveStorage() : storage;
  if (!store) return;
  try {
    store.setItem(DISCOVER_HUB_MODE_STORAGE_KEY, mode);
  } catch {
    /* ignore */
  }
}

export function resolveEffectiveInboxStatus(
  item: Pick<
    ProjectSummary,
    'locked' | 'user_inbox_status' | 'has_material_update' | 'is_seen' | 'seen_at' | 'muted_at' | 'user_state'
  >,
): UserInboxStatus {
  if (item.locked) return 'unread';
  if (item.user_inbox_status) return item.user_inbox_status;
  if (item.muted_at) return 'muted';
  if (item.has_material_update === true) return 'resurfaced';
  if (item.is_seen === true || Boolean(item.seen_at || item.user_state?.last_viewed_at)) return 'seen';
  return 'unread';
}

export function isItemResurfaced(
  item: Pick<ProjectSummary, 'locked' | 'user_inbox_status' | 'has_material_update'>,
): boolean {
  if (item.locked) return false;
  if (
    item.user_inbox_status === 'unread' ||
    item.user_inbox_status === 'seen' ||
    item.user_inbox_status === 'muted'
  ) {
    return false;
  }
  return item.has_material_update === true;
}

export function deriveFallbackInboxCounts(items: ReadonlyArray<ProjectSummary>, total?: number): InboxCounts {
  let unread = 0;
  let resurfaced = 0;
  let seen = 0;
  let muted = 0;
  for (const it of items) {
    if (it.locked) continue;
    const st = resolveEffectiveInboxStatus(it);
    if (st === 'resurfaced') resurfaced += 1;
    else if (st === 'seen') seen += 1;
    else if (st === 'muted') muted += 1;
    else unread += 1;
  }
  const pending = unread + resurfaced;
  const all = Math.max(total ?? 0, pending + seen);
  return { pending, unread, resurfaced, seen, muted, all };
}

function normHandle(h?: string | null): string {
  return String(h || '').replace(/^@+/, '').trim().toLowerCase();
}

function statusMatchesInboxMode(status: UserInboxStatus, mode: InboxMode): boolean {
  if (mode === 'pending') return status === 'unread' || status === 'resurfaced';
  if (mode === 'seen') return status === 'seen';
  if (mode === 'muted') return status === 'muted';
  return status !== 'muted';
}

function transitionStatus(action: InboxAction): UserInboxStatus {
  if (action === 'seen') return 'seen';
  if (action === 'mute') return 'muted';
  return 'unread';
}

function adjustCountsForTransition(
  counts: InboxCounts | undefined,
  prev: UserInboxStatus,
  next: UserInboxStatus,
): InboxCounts | undefined {
  if (!counts || prev === next) return counts;
  const c: InboxCounts = { ...counts };
  if (prev === 'unread') c.unread = Math.max(0, c.unread - 1);
  else if (prev === 'resurfaced') c.resurfaced = Math.max(0, c.resurfaced - 1);
  else if (prev === 'seen') c.seen = Math.max(0, c.seen - 1);
  else if (prev === 'muted') c.muted = Math.max(0, c.muted - 1);

  if (next === 'unread') c.unread += 1;
  else if (next === 'resurfaced') c.resurfaced += 1;
  else if (next === 'seen') c.seen += 1;
  else if (next === 'muted') c.muted += 1;

  c.pending = Math.max(0, c.unread + c.resurfaced);
  c.all = Math.max(0, c.pending + c.seen);
  return c;
}

export function applyItemInboxTransition(
  item: ProjectSummary,
  action: InboxAction,
  nowIso = new Date().toISOString(),
): ProjectSummary {
  const nextStatus = transitionStatus(action);
  if (nextStatus === 'seen') {
    return {
      ...item,
      user_inbox_status: 'seen',
      has_material_update: false,
      has_fresh_catalyst: false,
      has_unread_update: false,
      is_seen: true,
      seen_at: nowIso,
      muted_at: null,
    };
  }
  if (nextStatus === 'muted') {
    return {
      ...item,
      user_inbox_status: 'muted',
      has_material_update: false,
      has_fresh_catalyst: false,
      has_unread_update: false,
      muted_at: nowIso,
    };
  }
  return {
    ...item,
    user_inbox_status: 'unread',
    has_material_update: false,
    has_fresh_catalyst: false,
    is_seen: false,
    seen_at: null,
    muted_at: null,
  };
}

export interface OptimisticInboxSingleResult {
  items: ProjectSummary[];
  counts: InboxCounts | undefined;
  changed: boolean;
  removed: boolean;
  nextSelectedKey: string | null | undefined;
  previousItem: ProjectSummary | null;
  previousIndex: number;
}

export function applyInboxActionOptimistic(
  items: ProjectSummary[],
  counts: InboxCounts | undefined,
  handle: string,
  action: InboxAction,
  inboxMode: InboxMode,
  selectedKey: string | null,
  nowIso = new Date().toISOString(),
): OptimisticInboxSingleResult {
  const key = normHandle(handle);
  if (!key) {
    return { items, counts, changed: false, removed: false, nextSelectedKey: undefined, previousItem: null, previousIndex: -1 };
  }
  const idx = items.findIndex((it) => normHandle(it.handle) === key && !it.locked);
  if (idx < 0) {
    return { items, counts, changed: false, removed: false, nextSelectedKey: undefined, previousItem: null, previousIndex: -1 };
  }
  const prevItem = items[idx];
  const prevStatus = resolveEffectiveInboxStatus(prevItem);
  const nextStatus = transitionStatus(action);
  const updatedItem = applyItemInboxTransition(prevItem, action, nowIso);
  const nextCounts = adjustCountsForTransition(counts, prevStatus, nextStatus);
  const keepInList = statusMatchesInboxMode(nextStatus, inboxMode);

  let nextItems: ProjectSummary[];
  let nextSelectedKey: string | null | undefined = undefined;
  if (keepInList) {
    nextItems = items.map((it, i) => (i === idx ? updatedItem : it));
  } else {
    nextItems = [...items.slice(0, idx), ...items.slice(idx + 1)];
    if (selectedKey && normHandle(selectedKey) === key) {
      const neighbor = nextItems[idx] ?? nextItems[idx - 1] ?? null;
      nextSelectedKey = neighbor ? neighbor.handle || neighbor.id : null;
    }
  }

  return {
    items: nextItems,
    counts: nextCounts,
    changed: true,
    removed: !keepInList,
    nextSelectedKey,
    previousItem: prevItem,
    previousIndex: idx,
  };
}

export interface OptimisticInboxBatchResult {
  items: ProjectSummary[];
  counts: InboxCounts | undefined;
  updatedCount: number;
  nextSelectedKey: string | null | undefined;
}

export function applyInboxBatchOptimistic(
  items: ProjectSummary[],
  counts: InboxCounts | undefined,
  handles: ReadonlyArray<string>,
  action: InboxAction,
  inboxMode: InboxMode,
  selectedKey: string | null,
  nowIso = new Date().toISOString(),
): OptimisticInboxBatchResult {
  const targetSet = new Set(handles.map(normHandle).filter(Boolean));
  if (targetSet.size === 0) {
    return { items, counts, updatedCount: 0, nextSelectedKey: undefined };
  }
  const nextStatus = transitionStatus(action);
  const keepInList = statusMatchesInboxMode(nextStatus, inboxMode);
  let nextCounts = counts;
  let updatedCount = 0;
  const nextItems: ProjectSummary[] = [];

  for (const item of items) {
    const key = normHandle(item.handle);
    if (!key || item.locked || !targetSet.has(key)) {
      nextItems.push(item);
      continue;
    }
    const prevStatus = resolveEffectiveInboxStatus(item);
    updatedCount += 1;
    nextCounts = adjustCountsForTransition(nextCounts, prevStatus, nextStatus);
    if (keepInList) {
      nextItems.push(applyItemInboxTransition(item, action, nowIso));
    }
  }

  let nextSelectedKey: string | null | undefined = undefined;
  if (!keepInList && selectedKey && targetSet.has(normHandle(selectedKey))) {
    nextSelectedKey = nextItems[0] ? nextItems[0].handle || nextItems[0].id : null;
  }

  return {
    items: updatedCount > 0 ? nextItems : items,
    counts: nextCounts,
    updatedCount,
    nextSelectedKey,
  };
}
