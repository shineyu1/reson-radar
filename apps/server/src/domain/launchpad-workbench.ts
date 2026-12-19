/**
 * Unified Launchpad 30-Second Overview & Workbench Aggregator (`<= 100L`).
 * Reuses the cached user-agnostic base candidate snapshot from `launchpad-candidates.ts`
 * (zero 5,500+ row re-scans on tab/filter switches or concurrent users!) and overlays ONLY
 * per-user `user_project_states` (`is_tracked`, `is_unread`) with strict multi-tenant isolation.
 */

import type { DatabaseSync } from 'node:sqlite';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import { loadUnifiedLaunchpadBaseSnapshot } from './launchpad-candidates.js';
import {
  normWorkbenchChain,
  partitionAndPaginateWorkbench,
  type LaunchpadWorkbenchItem,
  type LaunchpadWorkbenchQuery,
  type LaunchpadWorkbenchTab,
  type RecentMaterialDelta,
} from './launchpad-workbench-helpers.js';

export type { LaunchpadWorkbenchItem, LaunchpadWorkbenchQuery, LaunchpadWorkbenchTab, RecentMaterialDelta };

export function buildLaunchpadWorkbench(
  appDb: DatabaseSync | null,
  intelDb: DatabaseSync,
  query: LaunchpadWorkbenchQuery = {},
) {
  const nowMs = query.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const tabRaw = String(query.tab || 'overview').trim().toLowerCase();
  const activeTab: LaunchpadWorkbenchTab =
    tabRaw === 'upcoming' || tabRaw === 'new' || tabRaw === 'open' || tabRaw === 'mature' || tabRaw === 'tracked'
      ? tabRaw
      : 'overview';
  const chainFilter = normWorkbenchChain(query.chain || 'all');
  const daysRaw = String(query.days || 'all').trim().toLowerCase();
  const daysNum =
    daysRaw === '1' || daysRaw === '24h'
      ? 1
      : daysRaw === '7' || daysRaw === '7d'
        ? 7
        : daysRaw === '14' || daysRaw === '14d'
          ? 14
          : 0;
  const readState = String(query.readState || 'all').trim().toLowerCase();
  const qLower = String(query.q || '').trim().toLowerCase();
  const page = Math.max(1, Math.floor(Number(query.page) || 1));
  const pageSize = Math.max(1, Math.min(100, Math.floor(Number(query.pageSize) || 24)));

  // Cached user-agnostic base snapshot (shared across tabs & users; zero blind LIMIT truncation)
  const snapshot = loadUnifiedLaunchpadBaseSnapshot(intelDb, nowMs);

  // Per-user overlay ONLY (never cached across users -> instant PATCH /state visibility & zero cross-user leak)
  const userStateMap = new Map<string, UserProjectStateRecord>();
  if (appDb && query.userId) {
    try {
      for (const s of new UserProjectStateRepository(appDb).listByUser(query.userId)) {
        userStateMap.set(s.projectHandle.toLowerCase(), s);
      }
    } catch { /* optional appDb */ }
  }

  const findUserState = (aliases: string[], canonicalId: string): UserProjectStateRecord | null => {
    for (const key of [...aliases, canonicalId.toLowerCase()]) {
      const hit = userStateMap.get(key.toLowerCase());
      if (hit) return hit;
    }
    return null;
  };

  const allItems: LaunchpadWorkbenchItem[] = snapshot.entries.map(({ base_item }) => {
    if (userStateMap.size === 0) return base_item;
    const uState = findUserState(base_item.aliases, base_item.canonical_id);
    if (!uState) return base_item;
    const isTracked =
      ['tracking', 'participated', 'claimable', 'claimed'].includes(uState.workState) && !uState.mutedAt;
    const isUnread = !uState.isRead && !uState.lastSeenAt;
    if (!isTracked && isUnread) return base_item;
    return {
      ...base_item,
      is_tracked: isTracked,
      is_unread: isUnread,
      monitoring: isTracked ? { ...base_item.monitoring, tier: 'boosted_tracked' } : base_item.monitoring,
    };
  });

  return partitionAndPaginateWorkbench({
    allItems,
    activeTab,
    chainFilter,
    daysNum,
    readState,
    qLower,
    page,
    pageSize,
    events7dCount: snapshot.events_7d_count,
    nowMs,
    nowIso,
  });
}
