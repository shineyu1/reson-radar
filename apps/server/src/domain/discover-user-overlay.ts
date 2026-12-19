/**
 * Sub-Millisecond Per-User State Overlay for Shared Discover & Heavyweights Read Caches (`< 115L`).
 * Lets logged-in users hit the shared warmed anonymous SWR cache (<1ms) and overlays
 * their personal `user_project_states` (tracking/participated/claimable/claimed/unread)
 * without recomputing 200+ project rows or full DB aggregations per userId.
 */

import type { DatabaseSync } from 'node:sqlite';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import {
  computeInboxCounts,
  evaluateProjectInboxState,
  getDiscoverInboxCandidates,
  normalizeInboxMode,
  type InboxCountsDto,
  type UserInboxStatus,
} from './project-inbox-policy.js';
import type { ProjectMaterialUpdateSnapshot } from './project-material-update.js';
import { projectUserStateDto } from './tracking-export.js';

export type HeavyweightOverlayBucket = 'joined_needs_action' | 'unacted' | 'joined_waiting';

function resolveOverlayBucket(
  st: UserProjectStateRecord | null,
  hasUnread: boolean,
  justRewaked: boolean,
): HeavyweightOverlayBucket {
  if (!st) return 'unacted';
  const ws = String(st.workState || '').toLowerCase();
  const cap = String(st.progressCapsule || '').toLowerCase();
  const isJoined =
    ws === 'tracking' || ws === 'participated' || ws === 'claimable' || ws === 'claimed' ||
    cap === 'participated' || cap === 'claimable' || cap === 'claimed';
  if (!isJoined) return 'unacted';
  return hasUnread || justRewaked ? 'joined_needs_action' : 'joined_waiting';
}

function loadUserStateMap(appDb: DatabaseSync, userId: string): {
  stateMap: Map<string, UserProjectStateRecord>;
  hasSkipped: boolean;
  hasMuted: boolean;
} {
  const stateMap = new Map<string, UserProjectStateRecord>();
  let hasSkipped = false;
  let hasMuted = false;
  try {
    for (const s of new UserProjectStateRepository(appDb).listByUser(userId)) {
      stateMap.set(s.projectHandle.toLowerCase(), s);
      if (s.workState === 'skipped') hasSkipped = true;
      if (s.mutedAt) hasMuted = true;
    }
  } catch { /* minimal test schema */ }
  return { stateMap, hasSkipped, hasMuted };
}

export function hasUserSkippedProjects(appDb: DatabaseSync, userId: string): boolean {
  const { hasSkipped, hasMuted } = loadUserStateMap(appDb, userId);
  return hasSkipped || hasMuted;
}

export function matchesDiscoverTimeframe(
  firstSeenIso: string | null | undefined,
  timeframe: string | null | undefined,
  nowMs: number,
): boolean {
  const tf = String(timeframe || '').trim().toLowerCase();
  if (!tf || tf === 'all') return true;
  const ms = firstSeenIso ? Date.parse(firstSeenIso) : NaN;
  if (!Number.isFinite(ms)) return false;
  const ageMs = nowMs - ms;
  if (tf === '24h' || tf === 'today' || tf === '1d') return ageMs <= 24 * 3600_000;
  if (tf === '3d') return ageMs <= 3 * 24 * 3600_000;
  if (tf === '7d' || tf === '1w') return ageMs <= 7 * 24 * 3600_000;
  return true;
}

export function canOverlaySharedDiscover(
  appDb: DatabaseSync,
  query: { userId?: string | null; tab?: string; skipped?: boolean; digest?: string; unread_only?: boolean; inbox_mode?: string },
): query is { userId: string; tab?: string; skipped?: boolean; digest?: string; unread_only?: boolean; inbox_mode?: string } {
  const uid = String(query.userId || '').trim();
  if (!uid || query.skipped || query.unread_only || normalizeInboxMode(query.inbox_mode)) return false;
  if (String(query.tab || 'selected').toLowerCase() === 'tracking') return false;
  if (String(query.digest || '').trim().toLowerCase() === 'unread') return false;
  return !hasUserSkippedProjects(appDb, uid);
}

export function overlayUserStateOnDiscoverResult<
  T extends {
    items: Array<Record<string, unknown>>;
    unread_count?: number;
    inbox_counts?: InboxCountsDto;
    facets?: { digest_counts?: Record<string, number>; inbox_counts?: InboxCountsDto };
  },
>(
  appDb: DatabaseSync,
  base: T,
  userId: string,
  nowMs = Date.now(),
): T {
  const { stateMap } = loadUserStateMap(appDb, userId);
  if (stateMap.size === 0) return base;

  const candidates = getDiscoverInboxCandidates(base);
  const catalystMap = new Map<string, number>();
  const materialMap = new Map<string, ProjectMaterialUpdateSnapshot>();
  if (candidates) {
    for (const c of candidates) {
      catalystMap.set(c.handle, c.latestCatalystMs);
      if (c.materialUpdate) materialMap.set(c.handle, c.materialUpdate);
    }
  }

  const items = base.items.map((item) => {
    const h = String(item.handle || item.project_handle || '').toLowerCase();
    if (!h) return item;
    const st = stateMap.get(h) ?? null;
    if (!st) return item;
    const inbox = evaluateProjectInboxState(st, catalystMap.get(h) ?? 0, materialMap.get(h) ?? null, nowMs);
    const viewedMs = (st.lastSeenAt || st.lastViewedAt) ? Date.parse(st.lastSeenAt || st.lastViewedAt) : NaN;
    const actMs = typeof item.latest_activity_at === 'string' ? Date.parse(item.latest_activity_at) : NaN;
    const hasUnread =
      (Number.isFinite(viewedMs) && Number.isFinite(actMs) && actMs > viewedMs) || inbox.has_fresh_catalyst;
    return {
      ...item,
      seen_at: inbox.seen_at,
      is_seen: inbox.is_seen,
      has_fresh_catalyst: inbox.has_fresh_catalyst,
      user_inbox_status: inbox.user_inbox_status,
      has_material_update: inbox.has_material_update,
      last_material_update_at: inbox.last_material_update_at,
      material_update_reason_zh: inbox.material_update_reason_zh,
      muted_at: inbox.muted_at,
      has_unread_update: hasUnread || Boolean(item.has_unread_update),
      user_state: projectUserStateDto(st),
    };
  });

  const statuses: UserInboxStatus[] = [];
  let unreadCount = 0;
  if (candidates) {
    for (const c of candidates) {
      const ev = evaluateProjectInboxState(stateMap.get(c.handle) ?? null, c.latestCatalystMs, c.materialUpdate ?? null, nowMs);
      statuses.push(ev.user_inbox_status);
      if (ev.is_inbox_unread) unreadCount += 1;
    }
  } else {
    for (const it of items) {
      const h = String(it.handle || it.project_handle || '').toLowerCase();
      const ev = evaluateProjectInboxState(h ? stateMap.get(h) ?? null : null, 0, null, nowMs);
      statuses.push(ev.user_inbox_status);
      if (ev.is_inbox_unread) unreadCount += 1;
    }
  }
  const inboxCounts = computeInboxCounts(statuses);

  const nextFacets = base.facets
    ? {
        ...base.facets,
        ...(base.facets.digest_counts ? { digest_counts: { ...base.facets.digest_counts, unread: unreadCount } } : {}),
        inbox_counts: inboxCounts,
      }
    : base.facets;

  return { ...base, items, unread_count: unreadCount, inbox_counts: inboxCounts, ...(nextFacets ? { facets: nextFacets } : {}) };
}

export function overlayUserStateOnHeavyweightsResult<
  T extends {
    items: Array<Record<string, unknown>>;
    total: number;
    has_more: boolean;
    counts: {
      total: number;
      unacted: number;
      joined_needs_action: number;
      joined_waiting: number;
      joined_total: number;
      pulse_total: number;
    };
  },
>(
  appDb: DatabaseSync,
  base: T,
  userId: string,
  opts: { trackedOnly?: boolean; nowMs?: number } = {},
): T {
  const nowMs = opts.nowMs ?? Date.now();
  const { stateMap } = loadUserStateMap(appDb, userId);
  if (stateMap.size === 0 && !opts.trackedOnly) return base;

  const candidates = getDiscoverInboxCandidates(base);
  const catalystMap = new Map<string, number>();
  const materialMap = new Map<string, ProjectMaterialUpdateSnapshot>();
  if (candidates) {
    for (const c of candidates) {
      catalystMap.set(c.handle, c.latestCatalystMs);
      if (c.materialUpdate) materialMap.set(c.handle, c.materialUpdate);
    }
  }

  let unacted = 0;
  let joinedNeedsAction = 0;
  let joinedWaiting = 0;
  let joinedTotal = 0;
  let pulseTotal = 0;
  const statuses: UserInboxStatus[] = [];

  const overlaid = base.items.map((item) => {
    const h = String(item.handle || item.project_handle || '').toLowerCase();
    const st = h ? stateMap.get(h) ?? null : null;
    const inbox = evaluateProjectInboxState(st, catalystMap.get(h) ?? 0, materialMap.get(h) ?? null, nowMs);
    statuses.push(inbox.user_inbox_status);
    const viewedMs = (st?.lastSeenAt || st?.lastViewedAt) ? Date.parse(st!.lastSeenAt || st!.lastViewedAt) : NaN;
    const actMs = typeof item.latest_activity_at === 'string' ? Date.parse(item.latest_activity_at) : NaN;
    const hasUnread = Boolean(
      (Number.isFinite(viewedMs) && Number.isFinite(actMs) && actMs > viewedMs) || inbox.has_fresh_catalyst || item.has_unread_update,
    );
    const justRewaked = Boolean(item.just_rewaked);
    const bucket = resolveOverlayBucket(st, hasUnread, justRewaked);
    if (bucket === 'unacted') unacted += 1;
    else {
      joinedTotal += 1;
      if (bucket === 'joined_needs_action') joinedNeedsAction += 1;
      else joinedWaiting += 1;
    }
    if (item.stage_pulse_active || justRewaked) pulseTotal += 1;
    if (!st) return item;
    return {
      ...item,
      seen_at: inbox.seen_at,
      is_seen: inbox.is_seen,
      has_fresh_catalyst: inbox.has_fresh_catalyst,
      user_inbox_status: inbox.user_inbox_status,
      has_material_update: inbox.has_material_update,
      last_material_update_at: inbox.last_material_update_at,
      material_update_reason_zh: inbox.material_update_reason_zh,
      muted_at: inbox.muted_at,
      has_unread_update: hasUnread,
      user_bucket: bucket,
      user_state: projectUserStateDto(st),
    };
  });

  const finalItems = opts.trackedOnly
    ? overlaid.filter((it) => String(it.user_bucket || 'unacted') !== 'unacted')
    : overlaid;
  const inboxCounts = computeInboxCounts(
    candidates
      ? candidates.map((c) => evaluateProjectInboxState(stateMap.get(c.handle) ?? null, c.latestCatalystMs, c.materialUpdate ?? null, nowMs).user_inbox_status)
      : statuses,
  );

  return {
    ...base,
    items: finalItems,
    total: opts.trackedOnly ? finalItems.length : base.total,
    has_more: opts.trackedOnly ? false : base.has_more,
    inbox_counts: inboxCounts,
    counts: {
      total: base.counts.total,
      unacted,
      joined_needs_action: joinedNeedsAction,
      joined_waiting: joinedWaiting,
      joined_total: joinedTotal,
      pulse_total: Math.max(base.counts.pulse_total, pulseTotal),
    },
  };
}
