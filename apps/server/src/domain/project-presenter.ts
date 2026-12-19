/** Project List & Detail Presenter — orthogonal filtering, 48h Free paywall stripping & multi-tenant user state. */
import type { DatabaseSync } from 'node:sqlite';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import { buildDiscoverOrderBySql } from './project-detail-helpers.js';
import { invalidateDbReadCache, withDbReadCache } from './read-cache.js';
import { canOverlaySharedDiscover, overlayUserStateOnDiscoverResult } from './discover-user-overlay.js';
import { enrichSingleDiscoverRow, loadDiscoverBaseUniverse, overlayUserStateOnUniverseEntries, type DiscoverEnrichedEntry } from './discover-universe-cache.js';
import { normalizeDiscoverPoolMode } from './project-discover-wave13.js';
import { queryTrackedProjectsByHandles } from './tracking-telemetry-service.js';
import { buildDiscoverListResponse } from './discover-list-pipeline.js';
import { listSpecialPoolProjects } from './special-pool-presenter.js';
import { syncWave21ProjectTelemetry } from './wave21-discover-extras.js';
import { buildDiscoverCacheKey } from './v3-project-filters.js';
import type { ProjectFilterQuery } from './project-types.js';

export * from './project-types.js';
export { getProjectDetailProjected } from './project-detail-presenter.js';
export { exportUserTracking, sanitizeCsvCell, sanitizeEndorsementsSummary } from './tracking-export.js';
export { invalidateDbReadCache };

export function listProjectsWithFilters(appDb: DatabaseSync, intelDb: DatabaseSync, query: ProjectFilterQuery): ReturnType<typeof listProjectsWithFiltersUncached> {
  const nowMs = query.nowMs ?? Date.now();
  if (canOverlaySharedDiscover(appDb, query)) {
    return overlayUserStateOnDiscoverResult(appDb, listProjectsWithFilters(appDb, intelDb, { ...query, userId: null }), query.userId, nowMs);
  }
  const cacheKey = buildDiscoverCacheKey(query);
  return withDbReadCache(intelDb, cacheKey, 300_000, nowMs, () => listProjectsWithFiltersUncached(appDb, intelDb, query));
}

function listProjectsWithFiltersUncached(appDb: DatabaseSync, intelDb: DatabaseSync, query: ProjectFilterQuery) {
  const nowMs = query.nowMs ?? Date.now();
  if (String(process.env.NODE_ENV || '').toLowerCase() === 'test') syncWave21ProjectTelemetry(intelDb, nowMs);
  else setImmediate(() => { try { syncWave21ProjectTelemetry(intelDb, Date.now()); } catch { /* isolated */ } });
  const isEn = query.lang === 'en';
  const tab = String(query.tab || 'selected').toLowerCase();
  const poolMode = normalizeDiscoverPoolMode(query.pool);
  if (poolMode === 'parked' || poolMode === 'removed_7d') {
    return listSpecialPoolProjects(appDb, intelDb, query);
  }

  const universe = loadDiscoverBaseUniverse(intelDb, nowMs);
  const { msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx } = universe;

  const userStateMap = new Map<string, UserProjectStateRecord>();
  if (query.userId) {
    for (const s of new UserProjectStateRepository(appDb).listByUser(query.userId)) userStateMap.set(s.projectHandle.toLowerCase(), s);
  }

  const allUniverseEntries = overlayUserStateOnUniverseEntries(universe.entries, userStateMap, nowMs);
  let enriched: DiscoverEnrichedEntry[];
  if (tab === 'tracking') {
    const orderSql = buildDiscoverOrderBySql(tab);
    const allowedStates = query.skipped ? ['skipped'] : ['tracking', 'participated', 'claimable', 'claimed'];
    const trackedHandles = query.userId
      ? Array.from(userStateMap.values()).filter((s) => allowedStates.includes(s.workState)).map((s) => s.projectHandle)
      : [];
    const specialRows = queryTrackedProjectsByHandles(intelDb, trackedHandles, orderSql);
    const ctx = { msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx };
    enriched = specialRows.map((p) => enrichSingleDiscoverRow(p, userStateMap.get(p.handle.toLowerCase()) ?? null, ctx, nowMs));
  } else {
    enriched = allUniverseEntries;
  }

  return buildDiscoverListResponse({
    intelDb, enriched, allUniverseEntries, userStateMap, msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx,
    query, tab, poolMode, isEn, nowMs,
  });
}
