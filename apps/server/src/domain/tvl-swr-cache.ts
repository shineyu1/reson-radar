/**
 * Non-Blocking TVL SWR Cache (10m TTL, disk-backed) & Per-DB WarRoom Overview Hot-Cache.
 * Guarantees `/api/v1/warrooms/overview` and `/api/v1/warrooms/:slug` NEVER block on external
 * `api.llama.fi` network calls, NEVER boot with empty TVL, and isolate cache entries per DB via `WeakMap`.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fetchChainTvlMap } from '@reson/tools';
import type { AllChainsOverviewResponse, ChainTvlMap } from './chain-pulse-service.js';
import { getCrossProcessChangeTimestamp } from './read-cache.js';
import { isWebOnlyRole } from '../role-config.js';

const TVL_TTL_MS = 10 * 60 * 1000;
const OVERVIEW_TTL_MS = 10 * 60 * 1000;
const OVERVIEW_STALE_MS = 24 * 60 * 60 * 1000;
const CROSS_PROC_REFRESH_MIN_MS = 30_000;
const TVL_CACHE_FILE = path.resolve(process.cwd(), 'data', 'cache', 'defillama-tvl.json');

let cachedTvlMap: ChainTvlMap = {};
let cachedTvlAtMs = 0;
let tvlRefreshInFlight: Promise<void> | null = null;
let tvlWarmupScheduled = false;
let diskLoaded = false;
let lastDiskAttemptMs = 0;

interface OverviewCacheEntry {
  value: AllChainsOverviewResponse;
  updatedAtMs: number;
  tvlAtMs: number;
  refreshing?: boolean;
  refreshScheduledAtMs?: number;
}

const overviewCacheByDb = new WeakMap<DatabaseSync, Map<string, OverviewCacheEntry>>();

function isTestEnv(): boolean {
  return String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test';
}

function hydrateTvlFromDiskOnce(force = false): void {
  if (isTestEnv() || (!force && diskLoaded)) return;
  diskLoaded = true;
  try {
    if (!fs.existsSync(TVL_CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(TVL_CACHE_FILE, 'utf8')) as { updatedAtMs?: number; map?: ChainTvlMap };
    if (raw?.map && typeof raw.map === 'object' && Object.keys(raw.map).length > 0) {
      cachedTvlMap = raw.map;
      cachedTvlAtMs = Number(raw.updatedAtMs) || Date.now();
    }
  } catch { /* ignore corrupt cache */ }
}

function persistTvlToDisk(map: ChainTvlMap, updatedAtMs: number): void {
  if (isTestEnv()) return;
  try {
    fs.mkdirSync(path.dirname(TVL_CACHE_FILE), { recursive: true });
    fs.writeFileSync(TVL_CACHE_FILE, JSON.stringify({ updatedAtMs, map }), 'utf8');
  } catch { /* non-fatal */ }
}

export function refreshTvlInBackground(): void {
  if (tvlRefreshInFlight || isTestEnv() || isWebOnlyRole()) return;
  tvlRefreshInFlight = fetchChainTvlMap()
    .then((raw) => {
      const next: ChainTvlMap = {};
      for (const [slug, entry] of Object.entries(raw || {})) {
        if (entry && typeof entry.tvlUsd === 'number') {
          next[slug] = { tvlUsd: entry.tvlUsd, tvlLabel: String(entry.tvlLabel || '') };
        }
      }
      if (Object.keys(next).length > 0) {
        const now = Date.now();
        cachedTvlMap = next;
        cachedTvlAtMs = now;
        persistTvlToDisk(next, now);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      tvlRefreshInFlight = null;
    });
}

export function scheduleTvlWarmupOnce(): void {
  hydrateTvlFromDiskOnce();
  if (tvlWarmupScheduled || isTestEnv() || isWebOnlyRole()) return;
  tvlWarmupScheduled = true;
  const timer = setTimeout(() => refreshTvlInBackground(), 500);
  timer.unref?.();
}

export function getCachedTvlMapNonBlocking(nowMs = Date.now()): ChainTvlMap {
  hydrateTvlFromDiskOnce();
  if (!isTestEnv() && (cachedTvlAtMs === 0 || nowMs - cachedTvlAtMs >= TVL_TTL_MS)) {
    if (isWebOnlyRole()) {
      if (nowMs - lastDiskAttemptMs >= 60_000) {
        lastDiskAttemptMs = nowMs;
        hydrateTvlFromDiskOnce(true);
      }
    } else {
      refreshTvlInBackground();
    }
  }
  return cachedTvlMap;
}

export function getOrComputeWarroomOverview(
  intelDb: DatabaseSync,
  cacheKey: string,
  nowMs: number,
  compute: () => AllChainsOverviewResponse,
  opts: { bypass?: boolean } = {},
): AllChainsOverviewResponse {
  let dbMap = overviewCacheByDb.get(intelDb);
  if (!dbMap) { dbMap = new Map<string, OverviewCacheEntry>(); overviewCacheByDb.set(intelDb, dbMap); }
  if (!opts.bypass) {
    const changedAtMs = getCrossProcessChangeTimestamp(intelDb, nowMs);
    const hit = dbMap.get(cacheKey);
    const ageMs = hit ? nowMs - hit.updatedAtMs : Number.POSITIVE_INFINITY;
    const crossProcDirty = Boolean(hit && changedAtMs > 0 && hit.updatedAtMs < changedAtMs);
    const tvlChanged = Boolean(hit && hit.tvlAtMs !== cachedTvlAtMs);
    if (hit && !crossProcDirty && !tvlChanged && ageMs >= 0 && ageMs < OVERVIEW_TTL_MS) return hit.value;
    if (hit && !isTestEnv() && ageMs >= 0 && ageMs < OVERVIEW_STALE_MS) {
      const minSinceScheduled = nowMs - (hit.refreshScheduledAtMs ?? 0);
      if (!hit.refreshing && minSinceScheduled >= CROSS_PROC_REFRESH_MIN_MS) {
        hit.refreshing = true;
        hit.refreshScheduledAtMs = nowMs;
        setTimeout(() => {
          try {
            dbMap!.set(cacheKey, { value: compute(), updatedAtMs: Date.now(), tvlAtMs: cachedTvlAtMs, refreshing: false, refreshScheduledAtMs: nowMs });
          } catch {
            hit.refreshing = false;
          }
        }, 1200).unref();
      }
      return hit.value;
    }
  }
  const value = compute();
  dbMap.set(cacheKey, { value, updatedAtMs: nowMs, tvlAtMs: cachedTvlAtMs, refreshing: false });
  return value;
}
