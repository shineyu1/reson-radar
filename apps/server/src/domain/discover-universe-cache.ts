/**
 * Shared Per-DB Cached Discover Base Universe (`<= 180` lines).
 *
 * Eliminates repeated full-table enrichment (`classifyProjectSector`, `resolveProjectLaunchStage`,
 * `evaluatePreTgePurityGate`, `computeWave13RowFlags`, `evaluateUrgent48hProject`) across
 * `tab=selected`, `tab=all`, `category=*`, `stage=*`, `inbox_mode=*`, and `chains=*` queries.
 * Cache key starts with `discover:` so all existing `invalidateDbReadCache(intelDb, 'discover:')`
 * calls automatically clear it; bypassed in `NODE_ENV=test` / `:memory:` DBs.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isMajorInfraOrChainHandle, isNonProtocolEntityKind, isSoftDiscontinuedOrNoRetailOpportunity, passesForegroundAiGate, resolveProjectLaunchStage } from '@reson/core';
import { loadMatureEntityRegistryHandles } from '@reson/tools';
import type { UserProjectStateRecord } from '@reson/db';
import { evaluateUrgent48hProject, type CalendarMilestoneLike } from './calendar-utils.js';
import { resolveProjectChainTags } from './chain-ecosystem-ssot.js';
import { isExclusiveFundedProject } from './heavyweights-presenter.js';
import {
  buildDiscoverOrderBySql,
  resolveProjectCanonicalChain,
  selectNextMilestoneForProject,
  type CanonicalChainInfo,
} from './project-detail-helpers.js';
import {
  computeWave13RowFlags,
  loadWave13ListContext,
  loadWave13ListContextAsync,
  matchesDiscoverTabAndCost,
  type Wave13ListContext,
  type Wave13RowFlags,
} from './project-discover-wave13.js';
import {
  evaluateProjectInboxState,
  loadBatchProjectCatalystContext,
  loadBatchProjectCatalystContextAsync,
  resolveProjectLatestCatalystMs,
  type ProjectCatalystContext,
  type ProjectInboxState,
} from './project-inbox-policy.js';
import {
  loadBatchProjectMaterialUpdateContext,
  loadBatchProjectMaterialUpdateContextAsync,
  resolveProjectMaterialUpdate,
  type BatchMaterialUpdateContext,
  type ProjectMaterialUpdateSnapshot,
} from './project-material-update.js';
import { yieldToEventLoop } from './event-loop-yield.js';
import { hasFreshBoundedMilestone } from './project-playing-now.js';
import type { ProjectRow } from './project-types.js';
import { getCrossProcessChangeTimestamp, onDbReadCacheInvalidated } from './read-cache.js';
import { safeJsonParse } from './tracking-export.js';
import { enrichV3EntryMeta, isV3AllForegroundRow } from './v3-discover-assembly.js';
import {
  loadActiveCampaignMaps,
  loadExtraCampaignProjectRows,
  loadMilestonesForHandlesAsync,
  loadMilestonesForHandlesSync,
  loadV3ListEnrichmentContext,
  loadV3ListEnrichmentContextAsync,
  type V3ListEnrichmentContext,
} from './v3-list-context.js';
import type { V3FilterableEntry } from './v3-project-filters.js';
import { computeWave21ProjectExtras, type Wave21ProjectExtrasDto } from './wave21-discover-extras.js';

export interface DiscoverEnrichedEntry extends V3FilterableEntry {
  userState: UserProjectStateRecord | null;
  urgentEval: ReturnType<typeof evaluateUrgent48hProject>;
  isEarly1k: boolean;
  costTier: string;
  costObj: Record<string, unknown>;
  chainInfo: CanonicalChainInfo | null;
  flags: Wave13RowFlags;
  w21: Wave21ProjectExtrasDto;
  latestCatalystMs: number;
  materialUpdate: ProjectMaterialUpdateSnapshot;
  inbox: ProjectInboxState;
  isPreLaunch: boolean;
  launchStage: 'pre_launch' | 'live_operating' | 'post_tge';
  hasFeaturedCampaign: boolean;
  isSoftDiscontinued: boolean;
  isSelectedForeground: boolean;
  isAllForeground: boolean;
}

export interface DiscoverBaseUniverse {
  entries: DiscoverEnrichedEntry[];
  msByHandle: Map<string, CalendarMilestoneLike[]>;
  v3Ctx: V3ListEnrichmentContext;
  w13Ctx: Wave13ListContext;
  catalystCtx: ProjectCatalystContext;
  materialCtx: BatchMaterialUpdateContext;
}

export function enrichSingleDiscoverRow(
  p: ProjectRow,
  userState: UserProjectStateRecord | null,
  ctx: {
    msByHandle: Map<string, CalendarMilestoneLike[]>;
    v3Ctx: V3ListEnrichmentContext;
    w13Ctx: Wave13ListContext;
    catalystCtx: ProjectCatalystContext;
    materialCtx: BatchMaterialUpdateContext;
    matureRegistryHandles?: ReadonlySet<string>;
  },
  nowMs: number,
): DiscoverEnrichedEntry {
  const h = p.handle.toLowerCase();
  const milestones = ctx.msByHandle.get(h) ?? [];
  const urgentEval = evaluateUrgent48hProject(
    { handle: p.handle, pool_tier: p.pool_tier, grade: p.grade, stage: p.stage, window_text: p.window_text_zh, one_liner: p.one_liner_zh },
    nowMs,
    milestones,
  );
  const followers = Number(p.first_seen_followers ?? p.current_followers ?? 999999);
  const isEarly1k = Number.isFinite(followers) && followers < 1000;
  const costObj = safeJsonParse<Record<string, unknown>>(p.cost_breakdown_json, {});
  const costTier = String(costObj.tier || 'unknown');
  const chainInfo = resolveProjectCanonicalChain(p);
  const chainTags = resolveProjectChainTags(p, chainInfo);
  const hasActiveMilestone = hasFreshBoundedMilestone(milestones, nowMs);
  const latestCatalystMs = resolveProjectLatestCatalystMs(p, ctx.catalystCtx, nowMs);
  const materialUpdate = resolveProjectMaterialUpdate(p, ctx.materialCtx, nowMs);
  const inbox = evaluateProjectInboxState(userState, latestCatalystMs, materialUpdate, nowMs);
  const launchStage = resolveProjectLaunchStage({ ...p, milestones: milestones as Array<Record<string, unknown>> });
  const isPreLaunch = launchStage === 'pre_launch';
  const flags = computeWave13RowFlags(p, userState, ctx.w13Ctx, nowMs, {
    isUrgent48h: urgentEval.isUrgent48h,
    hasActiveMilestone,
    inbox,
  });
  const w21 = computeWave21ProjectExtras(p, nowMs);
  const nextMs = selectNextMilestoneForProject(milestones as Array<CalendarMilestoneLike & Record<string, unknown>>, nowMs);

  const hasFeaturedCampaign = Boolean(ctx.v3Ctx.activeFeaturedCampaignsByHandle.get(h));
  const isNonProto = isNonProtocolEntityKind(p.entity_kind);
  const passedAiGate = passesForegroundAiGate(p);
  const isSoftDiscontinued = isSoftDiscontinuedOrNoRetailOpportunity(p);
  const isMatureBlocked = Number(p.is_old_protocol_whitelist || 0) !== 1 && isMajorInfraOrChainHandle(p.handle, ctx.matureRegistryHandles);
  const tier = String(p.pool_tier || '').toLowerCase();
  const isSelectedForeground =
    !isNonProto &&
    passedAiGate &&
    !isSoftDiscontinued &&
    !isMatureBlocked &&
    (hasFeaturedCampaign ||
      ((tier === 'featured' || tier === 'tracked') &&
        matchesDiscoverTabAndCost(p, flags, 'selected', nowMs, undefined, costTier, costObj) &&
        !isExclusiveFundedProject(p)));
  const isAllForeground =
    !isNonProto &&
    passedAiGate &&
    !isMatureBlocked &&
    isV3AllForegroundRow(p, ctx.matureRegistryHandles) &&
    (hasFeaturedCampaign || matchesDiscoverTabAndCost(p, flags, 'all', nowMs, undefined, costTier, costObj));

  return enrichV3EntryMeta(
    {
      row: p,
      userState,
      urgentEval,
      isEarly1k,
      costTier,
      costObj,
      chainInfo,
      chainTags,
      flags,
      w21,
      latestCatalystMs,
      materialUpdate,
      inbox,
      isPreLaunch,
      launchStage,
      hasFeaturedCampaign,
      isSoftDiscontinued,
      isSelectedForeground,
      isAllForeground,
    },
    ctx.v3Ctx,
    nextMs,
    nowMs,
  );
}

export const DISCOVER_UNIVERSE_TTL_MS = 150_000;
export const DISCOVER_UNIVERSE_MIN_CROSS_PROC_REFRESH_MS = 30_000;
export const DISCOVER_UNIVERSE_CHUNK_SIZE = 32;

interface UniverseSwrSlot {
  atMs: number;
  value: DiscoverBaseUniverse | null;
  inFlight: Promise<DiscoverBaseUniverse> | null;
  refreshCount: number;
}

const universeSlots = new WeakMap<DatabaseSync, UniverseSwrSlot>();
const dbCacheableMemo = new WeakMap<DatabaseSync, boolean>();

function isUniverseCacheable(db: DatabaseSync, forceCache?: boolean): boolean {
  if (forceCache) return true;
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test') return false;
  const cached = dbCacheableMemo.get(db);
  if (cached !== undefined) return cached;
  let ok = true;
  try {
    const rows = db.prepare(`PRAGMA database_list`).all() as Array<{ name?: string; file?: string }>;
    const main = rows.find((r) => r.name === 'main');
    if (!main?.file || main.file === ':memory:') ok = false;
  } catch {
    ok = false;
  }
  dbCacheableMemo.set(db, ok);
  return ok;
}

export function invalidateDiscoverUniverseCache(intelDb: DatabaseSync): void {
  universeSlots.delete(intelDb);
}

onDbReadCacheInvalidated((db, prefix) => {
  if (!prefix || prefix.startsWith('discover:')) {
    universeSlots.delete(db);
  }
});

export function getDiscoverUniverseCacheStats(intelDb: DatabaseSync) {
  const slot = universeSlots.get(intelDb);
  return {
    hasValue: Boolean(slot?.value),
    atMs: slot?.atMs ?? 0,
    inFlight: Boolean(slot?.inFlight),
    refreshCount: slot?.refreshCount ?? 0,
  };
}

function queryUniverseBaseRowsAndHandles(intelDb: DatabaseSync, nowMs: number) {
  const camps = loadActiveCampaignMaps(intelDb, nowMs);
  let baseRows: ProjectRow[] = [];
  try {
    const orderSql = buildDiscoverOrderBySql('all');
    baseRows = intelDb
      .prepare(`SELECT * FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(grade) IN ('S', 'A', 'B') ${orderSql}`)
      .all() as unknown as ProjectRow[];
  } catch { /* minimal schema */ }

  const seenHandles = new Set(baseRows.map((r) => r.handle.toLowerCase()));
  const extraCampaignRows = loadExtraCampaignProjectRows(intelDb, seenHandles, camps);
  const allRows = extraCampaignRows.length > 0 ? [...baseRows, ...extraCampaignRows] : baseRows;
  const activeHandles = Array.from(new Set(allRows.map((r) => r.handle.toLowerCase()).filter(Boolean)));
  return { camps, allRows, activeHandles };
}

/**
 * Single-flight async builder with `setImmediate` event-loop chunking:
 * 1) Fetches active foreground project handles first via index (`~1,150` rows),
 * 2) Loads all 4 enrichment contexts + milestones in `<= 120`-handle indexed batches with yields,
 * 3) Enriches rows in `<= 32`-row slices with yields.
 */
export function warmDiscoverBaseUniverseAsync(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  opts: { chunkSize?: number; onChunkYield?: () => void } = {},
): Promise<DiscoverBaseUniverse> {
  let slot = universeSlots.get(intelDb);
  if (!slot) {
    slot = { atMs: 0, value: null, inFlight: null, refreshCount: 0 };
    universeSlots.set(intelDb, slot);
  }
  if (slot.inFlight) return slot.inFlight;

  const chunkSize = Math.max(1, Math.min(50, Math.floor(opts.chunkSize ?? DISCOVER_UNIVERSE_CHUNK_SIZE)));
  const buildPromise = (async () => {
    await yieldToEventLoop();
    const { camps, allRows, activeHandles } = queryUniverseBaseRowsAndHandles(intelDb, nowMs);
    await yieldToEventLoop();
    const v3Ctx = await loadV3ListEnrichmentContextAsync(intelDb, nowMs, activeHandles, {
      ...camps,
      onBatchYield: opts.onChunkYield,
    });
    await yieldToEventLoop();
    const w13Ctx = await loadWave13ListContextAsync(intelDb, nowMs, activeHandles, { onBatchYield: opts.onChunkYield });
    await yieldToEventLoop();
    const catalystCtx = await loadBatchProjectCatalystContextAsync(intelDb, nowMs, activeHandles, { onBatchYield: opts.onChunkYield });
    await yieldToEventLoop();
    const materialCtx = await loadBatchProjectMaterialUpdateContextAsync(intelDb, nowMs, activeHandles, { onBatchYield: opts.onChunkYield });
    await yieldToEventLoop();
    const msByHandle = await loadMilestonesForHandlesAsync<CalendarMilestoneLike & { project_handle: string }>(
      intelDb,
      activeHandles,
      opts.onChunkYield,
    );

    const matureRegistryHandles = loadMatureEntityRegistryHandles(intelDb);
    const ctx = { msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx, matureRegistryHandles };
    const entries: DiscoverEnrichedEntry[] = [];
    for (let i = 0; i < allRows.length; i += chunkSize) {
      const end = Math.min(i + chunkSize, allRows.length);
      for (let j = i; j < end; j += 1) {
        entries.push(enrichSingleDiscoverRow(allRows[j]!, null, ctx, nowMs));
      }
      if (end < allRows.length) {
        opts.onChunkYield?.();
        await yieldToEventLoop();
      }
    }

    const built: DiscoverBaseUniverse = { entries, msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx };
    const current = universeSlots.get(intelDb);
    if (current) {
      current.value = built;
      current.atMs = Date.now();
      current.refreshCount += 1;
    }
    return built;
  })().finally(() => {
    const current = universeSlots.get(intelDb);
    if (current && current.inFlight === buildPromise) {
      current.inFlight = null;
    }
  });

  slot.inFlight = buildPromise;
  return buildPromise;
}

export function loadDiscoverBaseUniverse(
  intelDb: DatabaseSync,
  nowMs: number,
  opts: { forceCache?: boolean; ttlMs?: number } = {},
): DiscoverBaseUniverse {
  if (!isUniverseCacheable(intelDb, opts.forceCache)) {
    return loadDiscoverBaseUniverseUncached(intelDb, nowMs);
  }
  const ttlMs = opts.ttlMs ?? DISCOVER_UNIVERSE_TTL_MS;
  let slot = universeSlots.get(intelDb);
  if (slot?.value) {
    const age = nowMs - slot.atMs;
    const crossProcChangedAt = getCrossProcessChangeTimestamp(intelDb, nowMs);
    const crossProcDirty = crossProcChangedAt > 0 && slot.atMs < crossProcChangedAt;
    const crossProcDue = crossProcDirty && age >= DISCOVER_UNIVERSE_MIN_CROSS_PROC_REFRESH_MS;
    if ((age >= ttlMs || crossProcDue) && !slot.inFlight) {
      void warmDiscoverBaseUniverseAsync(intelDb, nowMs).catch(() => {});
    }
    return slot.value;
  }

  // First cold-start synchronous fallback (avoided in prod by boot warmup)
  const built = loadDiscoverBaseUniverseUncached(intelDb, nowMs);
  if (!slot) {
    slot = { atMs: nowMs, value: built, inFlight: null, refreshCount: 1 };
    universeSlots.set(intelDb, slot);
  } else {
    slot.value = built;
    slot.atMs = nowMs;
    slot.refreshCount += 1;
  }
  return built;
}

function loadDiscoverBaseUniverseUncached(intelDb: DatabaseSync, nowMs: number): DiscoverBaseUniverse {
  const { allRows, activeHandles } = queryUniverseBaseRowsAndHandles(intelDb, nowMs);
  const v3Ctx = loadV3ListEnrichmentContext(intelDb, nowMs, activeHandles);
  const w13Ctx = loadWave13ListContext(intelDb, nowMs, activeHandles);
  const catalystCtx = loadBatchProjectCatalystContext(intelDb, nowMs, activeHandles);
  const materialCtx = loadBatchProjectMaterialUpdateContext(intelDb, nowMs, activeHandles);
  const msByHandle = loadMilestonesForHandlesSync<CalendarMilestoneLike & { project_handle: string }>(intelDb, activeHandles);
  const matureRegistryHandles = loadMatureEntityRegistryHandles(intelDb);
  const ctx = { msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx, matureRegistryHandles };
  const entries = allRows.map((p) => enrichSingleDiscoverRow(p, null, ctx, nowMs));
  return { entries, msByHandle, v3Ctx, w13Ctx, catalystCtx, materialCtx };
}

export function overlayUserStateOnUniverseEntries(
  entries: DiscoverEnrichedEntry[],
  userStateMap: Map<string, UserProjectStateRecord>,
  nowMs: number,
): DiscoverEnrichedEntry[] {
  if (userStateMap.size === 0) return entries;
  return entries.map((e) => {
    const st = userStateMap.get(e.row.handle.toLowerCase()) ?? null;
    if (!st) return e;
    const inbox = evaluateProjectInboxState(st, e.latestCatalystMs, e.materialUpdate, nowMs);
    const lastViewedMs = st.lastViewedAt ? Date.parse(st.lastViewedAt) : NaN;
    const isUpdated =
      e.flags.latestUpdateMs > 0 &&
      (Number.isFinite(lastViewedMs) ? e.flags.latestUpdateMs > lastViewedMs : nowMs - e.flags.latestUpdateMs <= 86_400_000);
    const hasUnreadUpdate = isUpdated || inbox.has_fresh_catalyst;
    const isUnread = inbox.is_inbox_unread;
    return {
      ...e,
      userState: st,
      inbox,
      flags: { ...e.flags, isUpdated, hasUnreadUpdate, isUnread, inbox },
    };
  });
}
