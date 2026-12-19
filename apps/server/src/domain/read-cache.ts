/**
 * Lightweight per-DB In-Memory Stale-While-Revalidate (SWR) Read Cache (`read-cache.ts`, <= 400L).
 * - Automatically bypassed in `NODE_ENV=test` AND on `:memory:` SQLite test DBs.
 * - Cross-process WAL aware: checks `PRAGMA data_version` at most once every 10s and throttles
 *   cross-process refreshes (`CROSS_PROC_REFRESH_MIN_MS`) so frequent worker writes (every few
 *   seconds) never turn long-TTL caches into a synchronous recompute storm.
 * - LRU bounded by entry count AND estimated retained bytes so dynamic query keys cannot OOM.
 * - Supports both sync (`withDbReadCache`) and async single-flight (`withDbReadCacheAsync`).
 */

import type { DatabaseSync } from 'node:sqlite';

interface CacheSlot<T> {
  atMs: number;
  value: T;
  refreshing?: boolean;
  lastRefreshAtMs: number;
  estBytes: number;
}

interface DataVersionState {
  lastCheckedMs: number;
  lastVersion: number;
  changedAtMs: number;
}

interface CacheStore {
  map: Map<string, CacheSlot<unknown>>;
  estBytes: number;
}

const DEFAULT_STALE_MS = 24 * 60 * 60 * 1000;
const REFRESH_STAGGER_MS = 400;
const DATA_VERSION_POLL_MS = 10_000;
const MAX_REFRESH_QUEUE = 24;

export const DB_READ_CACHE_MAX_ENTRIES = 160;
export const CROSS_PROC_REFRESH_MIN_MS = 30_000;
export const DB_READ_CACHE_MAX_EST_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_EST_BYTES = 8 * 1024 * 1024;

const storesByDb = new WeakMap<DatabaseSync, CacheStore>();
const inFlightAsyncByDb = new WeakMap<DatabaseSync, Map<string, Promise<unknown>>>();
const cacheableByDb = new WeakMap<DatabaseSync, boolean>();
const dataVersionByDb = new WeakMap<DatabaseSync, DataVersionState>();
const invalidationListeners: Array<(db: DatabaseSync, prefix?: string) => void> = [];

export function onDbReadCacheInvalidated(fn: (db: DatabaseSync, prefix?: string) => void): void {
  invalidationListeners.push(fn);
}

const refreshQueue: Array<() => void> = [];
let drainTimer: ReturnType<typeof setTimeout> | null = null;

function scheduleNextRefreshDrain(): void {
  if (drainTimer || refreshQueue.length === 0) return;
  drainTimer = setTimeout(() => {
    drainTimer = null;
    const job = refreshQueue.shift();
    if (job) {
      try { job(); } catch { /* isolated */ }
    }
    if (refreshQueue.length > 0) scheduleNextRefreshDrain();
  }, REFRESH_STAGGER_MS);
  drainTimer.unref?.();
}

export function isDbReadCacheEnabled(db: DatabaseSync): boolean {
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test') return false;
  const known = cacheableByDb.get(db);
  if (known !== undefined) return known;
  let cacheable = true;
  try {
    const rows = db.prepare(`PRAGMA database_list`).all() as Array<{ name?: string; file?: string }>;
    const main = rows.find((r) => r.name === 'main');
    if (!main?.file || main.file === ':memory:') cacheable = false;
  } catch {
    cacheable = false;
  }
  cacheableByDb.set(db, cacheable);
  return cacheable;
}

export function getCrossProcessChangeTimestamp(db: DatabaseSync, nowMs: number): number {
  let state = dataVersionByDb.get(db);
  if (state && nowMs - state.lastCheckedMs < DATA_VERSION_POLL_MS) {
    return state.changedAtMs;
  }
  try {
    const row = db.prepare(`PRAGMA data_version`).get() as { data_version?: number } | undefined;
    const ver = Number(row?.data_version ?? 0);
    if (!state) {
      state = { lastCheckedMs: nowMs, lastVersion: ver, changedAtMs: 0 };
      dataVersionByDb.set(db, state);
    } else {
      state.lastCheckedMs = nowMs;
      if (ver !== state.lastVersion) {
        state.lastVersion = ver;
        state.changedAtMs = nowMs;
      }
    }
    return state.changedAtMs;
  } catch {
    return state?.changedAtMs ?? 0;
  }
}

function getStore(db: DatabaseSync): CacheStore {
  let store = storesByDb.get(db);
  if (!store) {
    store = { map: new Map(), estBytes: 0 };
    storesByDb.set(db, store);
  }
  return store;
}

function getInFlightMap(db: DatabaseSync): Map<string, Promise<unknown>> {
  let m = inFlightAsyncByDb.get(db);
  if (!m) {
    m = new Map();
    inFlightAsyncByDb.set(db, m);
  }
  return m;
}

/** Cheap bounded recursive size estimate (stops at `cap`) to enforce total byte budget. */
function estimateEntryBytes(root: unknown, cap = MAX_ENTRY_EST_BYTES + 1): number {
  let total = 0;
  const seen = new WeakSet<object>();
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const v = stack.pop();
    if (v === null || v === undefined) total += 4;
    else if (typeof v === 'string') total += v.length * 2 + 16;
    else if (typeof v === 'number' || typeof v === 'bigint') total += 8;
    else if (typeof v === 'boolean') total += 4;
    else if (ArrayBuffer.isView(v)) total += Number((v as { byteLength?: number }).byteLength ?? 64);
    else if (typeof v === 'object') {
      if (seen.has(v)) continue;
      seen.add(v);
      if (v instanceof Map) {
        total += 32 + v.size * 96;
        for (const val of v.values()) stack.push(val);
      } else if (v instanceof Set) {
        total += 32 + v.size * 48;
        for (const val of v.values()) stack.push(val);
      } else if (Array.isArray(v)) {
        total += 16 + v.length * 8;
        for (let i = 0; i < v.length; i += 1) stack.push(v[i]);
      } else {
        const obj = v as Record<string, unknown>;
        for (const k of Object.keys(obj)) {
          total += k.length * 2 + 8;
          stack.push(obj[k]);
          if (total >= cap) return cap;
        }
      }
    }
    if (total >= cap) return cap;
  }
  return total;
}

function evictOverflow(store: CacheStore): void {
  while (store.map.size > DB_READ_CACHE_MAX_ENTRIES || store.estBytes > DB_READ_CACHE_MAX_EST_BYTES) {
    const oldestKey = store.map.keys().next().value;
    if (oldestKey === undefined) break;
    const old = store.map.get(oldestKey);
    store.map.delete(oldestKey);
    if (old) store.estBytes -= old.estBytes;
  }
}

function touchSlot(store: CacheStore, key: string, slot: CacheSlot<unknown>): void {
  store.map.delete(key);
  store.map.set(key, slot);
}

function createAndStoreSlot<T>(
  store: CacheStore,
  key: string,
  value: T,
  atMs: number,
  lastRefreshAtMs: number,
): CacheSlot<T> | null {
  const estBytes = estimateEntryBytes(value);
  if (estBytes > MAX_ENTRY_EST_BYTES) return null;
  const prev = store.map.get(key);
  if (prev) {
    store.map.delete(key);
    store.estBytes -= prev.estBytes;
  }
  const slot: CacheSlot<T> = { atMs, value, lastRefreshAtMs, estBytes };
  store.map.set(key, slot);
  store.estBytes += estBytes;
  evictOverflow(store);
  return slot;
}

export function getDbReadCacheStats(db: DatabaseSync): { entries: number; estBytes: number } {
  const store = storesByDb.get(db);
  return { entries: store?.map.size ?? 0, estBytes: store?.estBytes ?? 0 };
}

export function withDbReadCache<T>(
  db: DatabaseSync,
  key: string,
  freshMs: number,
  nowMs: number,
  compute: () => T,
  staleMs = Math.max(freshMs * 12, DEFAULT_STALE_MS),
): T {
  if (freshMs <= 0 || !isDbReadCacheEnabled(db)) return compute();
  const store = getStore(db);
  const changedAtMs = getCrossProcessChangeTimestamp(db, nowMs);
  const hit = store.map.get(key);
  if (hit && nowMs >= hit.atMs) {
    const age = nowMs - hit.atMs;
    const crossProcDirty = changedAtMs > 0 && hit.atMs < changedAtMs;
    const agedStale = age >= freshMs;
    const crossProcDue = crossProcDirty && nowMs - hit.lastRefreshAtMs >= CROSS_PROC_REFRESH_MIN_MS;
    if (!agedStale && !crossProcDue) {
      touchSlot(store, key, hit);
      return hit.value as T;
    }
    if (age < staleMs) {
      const canRefresh = !hit.refreshing && (agedStale || nowMs - hit.lastRefreshAtMs >= CROSS_PROC_REFRESH_MIN_MS);
      if (canRefresh) {
        hit.refreshing = true;
        hit.lastRefreshAtMs = nowMs;
        if (refreshQueue.length < MAX_REFRESH_QUEUE) {
          refreshQueue.push(() => {
            try {
              const nextVal = compute();
              const nowAfter = Date.now();
              const nextSlot = createAndStoreSlot(store, key, nextVal, nowAfter, nowAfter);
              if (!nextSlot) hit.refreshing = false;
            } catch {
              hit.refreshing = false;
            }
          });
          scheduleNextRefreshDrain();
        } else {
          hit.refreshing = false;
        }
      }
      touchSlot(store, key, hit);
      return hit.value as T;
    }
  }
  const value = compute();
  const slot = createAndStoreSlot(store, key, value, nowMs, nowMs);
  if (!slot && hit) {
    store.map.delete(key);
    store.estBytes -= hit.estBytes;
  }
  return value;
}

export async function withDbReadCacheAsync<T>(
  db: DatabaseSync,
  key: string,
  freshMs: number,
  nowMs: number,
  compute: () => Promise<T>,
  staleMs = Math.max(freshMs * 12, DEFAULT_STALE_MS),
): Promise<T> {
  if (freshMs <= 0 || !isDbReadCacheEnabled(db)) return compute();
  const store = getStore(db);
  const inFlight = getInFlightMap(db);
  const changedAtMs = getCrossProcessChangeTimestamp(db, nowMs);
  const hit = store.map.get(key);
  if (hit && nowMs >= hit.atMs) {
    const age = nowMs - hit.atMs;
    const crossProcDirty = changedAtMs > 0 && hit.atMs < changedAtMs;
    const agedStale = age >= freshMs;
    const crossProcDue = crossProcDirty && nowMs - hit.lastRefreshAtMs >= CROSS_PROC_REFRESH_MIN_MS;
    if (!agedStale && !crossProcDue) {
      touchSlot(store, key, hit);
      return hit.value as T;
    }
    if (age < staleMs) {
      const canRefresh = !hit.refreshing && !inFlight.has(key)
        && (agedStale || nowMs - hit.lastRefreshAtMs >= CROSS_PROC_REFRESH_MIN_MS);
      if (canRefresh) {
        hit.refreshing = true;
        hit.lastRefreshAtMs = nowMs;
        const p = compute()
          .then((nextVal) => {
            const nowAfter = Date.now();
            const nextSlot = createAndStoreSlot(store, key, nextVal, nowAfter, nowAfter);
            if (!nextSlot) hit.refreshing = false;
            return nextVal;
          })
          .catch(() => {
            hit.refreshing = false;
            hit.lastRefreshAtMs = Date.now();
            return hit.value as T;
          })
          .finally(() => {
            inFlight.delete(key);
          });
        inFlight.set(key, p);
      }
      touchSlot(store, key, hit);
      return hit.value as T;
    }
  }
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const promise = compute()
    .then((value) => {
      const nowAfter = Date.now();
      createAndStoreSlot(store, key, value, nowAfter, nowAfter);
      return value;
    })
    .finally(() => {
      inFlight.delete(key);
    });
  inFlight.set(key, promise);
  return promise;
}

export function invalidateDbReadCache(db: DatabaseSync, prefix?: string): void {
  for (const fn of invalidationListeners) {
    try { fn(db, prefix); } catch { /* isolated */ }
  }
  const store = storesByDb.get(db);
  if (!store) return;
  if (!prefix) {
    store.map.clear();
    store.estBytes = 0;
    return;
  }
  for (const k of Array.from(store.map.keys())) {
    if (k.startsWith(prefix)) {
      const slot = store.map.get(k);
      store.map.delete(k);
      if (slot) store.estBytes -= slot.estBytes;
    }
  }
}
