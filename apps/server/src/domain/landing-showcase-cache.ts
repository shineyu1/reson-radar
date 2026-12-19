/**
 * Single-Flight Stale-While-Revalidate (SWR) Cache for `GET /api/v1/landing/showcase` (`<= 120L`).
 * - Steady-state reads return immediately (`< 1ms`) from memory; expired reads return stale
 *   and refresh asynchronously in the background with event-loop yields (`setImmediate`).
 * - Cold builds also yield between Discover universe warmup, project listing, and Oracle summary.
 */

import type { DatabaseSync } from 'node:sqlite';
import { yieldToEventLoop } from './event-loop-yield.js';
import { getOracleSummary } from './oracle-service.js';
import { listProjectsWithFilters } from './project-presenter.js';
import { getCrossProcessChangeTimestamp } from './read-cache.js';

export const LANDING_SHOWCASE_TTL_MS = 240_000;
export const LANDING_SHOWCASE_MIN_CROSS_PROC_REFRESH_MS = 30_000;

export interface LandingShowcasePayload {
  projects: unknown[];
  calendar: null;
  oracle: Record<string, unknown>;
}

interface ShowcaseSwrSlot {
  atMs: number;
  value: LandingShowcasePayload | null;
  inFlight: Promise<LandingShowcasePayload> | null;
  refreshCount: number;
}

const showcaseSlotsByDb = new WeakMap<DatabaseSync, Map<string, ShowcaseSwrSlot>>();
const dbCacheableMemo = new WeakMap<DatabaseSync, boolean>();

function isShowcaseCacheable(db: DatabaseSync, forceCache?: boolean): boolean {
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

function getSlot(intelDb: DatabaseSync, lang: 'zh' | 'en'): ShowcaseSwrSlot {
  let byLang = showcaseSlotsByDb.get(intelDb);
  if (!byLang) {
    byLang = new Map();
    showcaseSlotsByDb.set(intelDb, byLang);
  }
  let slot = byLang.get(lang);
  if (!slot) {
    slot = { atMs: 0, value: null, inFlight: null, refreshCount: 0 };
    byLang.set(lang, slot);
  }
  return slot;
}

export function invalidateLandingShowcaseCache(intelDb: DatabaseSync): void {
  showcaseSlotsByDb.delete(intelDb);
}

export function getLandingShowcaseCacheStats(intelDb: DatabaseSync, lang: 'zh' | 'en' = 'zh') {
  const slot = showcaseSlotsByDb.get(intelDb)?.get(lang);
  return {
    hasValue: Boolean(slot?.value),
    atMs: slot?.atMs ?? 0,
    inFlight: Boolean(slot?.inFlight),
    refreshCount: slot?.refreshCount ?? 0,
  };
}

async function buildLandingShowcaseAsync(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  lang: 'zh' | 'en',
  nowMs: number,
  onYield?: () => void,
): Promise<LandingShowcasePayload> {
  await yieldToEventLoop();
  onYield?.();
  const projRes = listProjectsWithFilters(appDb, intelDb, {
    tab: 'selected',
    pool: 'selected',
    lang,
    isPro: false,
    userId: null,
    limit: 6,
    offset: 0,
    nowMs,
  });
  await yieldToEventLoop();
  onYield?.();
  const orcRes = getOracleSummary(appDb, intelDb, { lang, nowMs });
  return {
    projects: (projRes.items || []).slice(0, 6),
    calendar: null,
    oracle: orcRes,
  };
}

export function warmLandingShowcaseAsync(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { lang?: 'zh' | 'en'; nowMs?: number; onYield?: () => void } = {},
): Promise<LandingShowcasePayload> {
  const lang = opts.lang ?? 'zh';
  const nowMs = opts.nowMs ?? Date.now();
  const slot = getSlot(intelDb, lang);
  if (slot.inFlight) return slot.inFlight;

  const p = buildLandingShowcaseAsync(appDb, intelDb, lang, nowMs, opts.onYield)
    .then((built) => {
      slot.value = built;
      slot.atMs = nowMs;
      slot.refreshCount += 1;
      return built;
    })
    .finally(() => {
      if (slot.inFlight === p) slot.inFlight = null;
    });
  slot.inFlight = p;
  return p;
}

export async function getLandingShowcaseSwr(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { lang: 'zh' | 'en'; nowMs?: number; forceCache?: boolean; ttlMs?: number; onYield?: () => void },
): Promise<LandingShowcasePayload> {
  const nowMs = opts.nowMs ?? Date.now();
  if (!isShowcaseCacheable(intelDb, opts.forceCache)) {
    return buildLandingShowcaseAsync(appDb, intelDb, opts.lang, nowMs, opts.onYield);
  }
  const ttlMs = opts.ttlMs ?? LANDING_SHOWCASE_TTL_MS;
  const changedAtMs = getCrossProcessChangeTimestamp(intelDb, nowMs);
  const slot = getSlot(intelDb, opts.lang);
  if (slot.value) {
    const crossProcDirty = changedAtMs > 0 && slot.atMs < changedAtMs;
    const crossProcDue = crossProcDirty && nowMs - slot.atMs >= LANDING_SHOWCASE_MIN_CROSS_PROC_REFRESH_MS;
    if ((crossProcDue || nowMs - slot.atMs >= ttlMs) && !slot.inFlight) {
      void warmLandingShowcaseAsync(appDb, intelDb, { lang: opts.lang, nowMs, onYield: opts.onYield }).catch(() => {});
    }
    return slot.value;
  }
  return warmLandingShowcaseAsync(appDb, intelDb, { lang: opts.lang, nowMs, onYield: opts.onYield });
}
