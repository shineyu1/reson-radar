/**
 * Linear / TanStack-Query-style Never-Blank In-Memory SWR Cache (`api-swr-cache.ts`, <110 lines).
 * Core invariant: ONCE data is in browser memory, NEVER delete it just because N minutes passed!
 * - Always return cached data in <0.1ms (ZERO blank spinners even after hours idle).
 * - If age > freshMs: silently revalidate in the background with in-flight deduplication and
 *   notify subscribers when fresh data arrives.
 * - Only cleared on auth/plan change (`clearSwrCache`) or explicit mutation (`invalidateSwrPrefix`).
 */

interface CacheEntry<T> {
  value: T;
  fetchedAt: number;
}

export interface SwrCacheOptions {
  /** Duration (ms) during which cached value is served without background revalidation. */
  freshMs?: number;
  /** Retained for API compatibility; stale entries are served immediately while silently revalidating. */
  staleMs?: number;
  /** Bypass cached value and fetch fresh data immediately. */
  forceRefresh?: boolean;
}

const DEFAULT_FRESH_MS = 60_000;
const PERSIST_PREFIX = 'reson_swr_v1:';
const PERSIST_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const PERSIST_MAX_CHARS = 420_000;
const PERSIST_MAX_KEYS = 6;
const cacheStore = new Map<string, CacheEntry<unknown>>();
const inFlightStore = new Map<string, Promise<unknown>>();
const listeners = new Map<string, Set<(value: unknown) => void>>();

function isPersistableSwrKey(key: string): boolean {
  if (!key.startsWith('discover:') && !key.startsWith('heavyweights:')) return false;
  return !key.includes('q=') && !key.includes('skipped=1');
}

function readPersistedEntry<T>(key: string): CacheEntry<T> | undefined {
  if (typeof window === 'undefined' || !isPersistableSwrKey(key)) return undefined;
  try {
    const raw = window.localStorage.getItem(`${PERSIST_PREFIX}${key}`);
    if (!raw) return undefined;
    const parsed = JSON.parse(raw) as CacheEntry<T>;
    if (!parsed || typeof parsed.fetchedAt !== 'number' || !parsed.value) return undefined;
    if (Date.now() - parsed.fetchedAt > PERSIST_MAX_AGE_MS) {
      window.localStorage.removeItem(`${PERSIST_PREFIX}${key}`);
      return undefined;
    }
    cacheStore.set(key, parsed as CacheEntry<unknown>);
    return parsed;
  } catch {
    return undefined;
  }
}

function writePersistedEntry(key: string, entry: CacheEntry<unknown>): void {
  if (typeof window === 'undefined' || !isPersistableSwrKey(key)) return;
  try {
    const serialized = JSON.stringify(entry);
    if (serialized.length > PERSIST_MAX_CHARS) return;
    const ls = window.localStorage;
    const existingKeys: Array<{ k: string; at: number }> = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (!k || !k.startsWith(PERSIST_PREFIX) || k === `${PERSIST_PREFIX}${key}`) continue;
      try {
        const parsed = JSON.parse(ls.getItem(k) || '{}') as { fetchedAt?: number };
        existingKeys.push({ k, at: Number(parsed.fetchedAt || 0) });
      } catch {
        existingKeys.push({ k, at: 0 });
      }
    }
    existingKeys.sort((a, b) => a.at - b.at);
    while (existingKeys.length >= PERSIST_MAX_KEYS) {
      const oldest = existingKeys.shift();
      if (oldest) ls.removeItem(oldest.k);
    }
    ls.setItem(`${PERSIST_PREFIX}${key}`, serialized);
  } catch {
    /* quota / privacy mode */
  }
}

function removePersistedByPrefix(prefix?: string): void {
  if (typeof window === 'undefined') return;
  try {
    const ls = window.localStorage;
    const fullPrefix = prefix && prefix !== '*' ? `${PERSIST_PREFIX}${prefix}` : PERSIST_PREFIX;
    const toRemove: string[] = [];
    for (let i = 0; i < ls.length; i++) {
      const k = ls.key(i);
      if (k && k.startsWith(fullPrefix)) toRemove.push(k);
    }
    for (const k of toRemove) ls.removeItem(k);
  } catch {
    /* ignore */
  }
}

export function peekSwrCache<T>(key: string, _staleMs?: number): T | undefined {
  const entry = cacheStore.get(key) ?? readPersistedEntry<T>(key);
  return entry ? (entry.value as T) : undefined;
}

export function subscribeSwrKey<T>(key: string, cb: (value: T) => void): () => void {
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  const wrapped = cb as (value: unknown) => void;
  set.add(wrapped);
  return () => {
    set?.delete(wrapped);
    if (set && set.size === 0) listeners.delete(key);
  };
}

function notifyListeners(key: string, value: unknown): void {
  const set = listeners.get(key);
  if (!set || set.size === 0) return;
  for (const fn of set) {
    try { fn(value); } catch { /* isolated */ }
  }
}

function runAndStore<T>(key: string, fetcher: () => Promise<T>): Promise<T> {
  const existing = inFlightStore.get(key);
  if (existing) return existing as Promise<T>;

  const pending = fetcher()
    .then((value) => {
      const entry = { value, fetchedAt: Date.now() };
      cacheStore.set(key, entry);
      writePersistedEntry(key, entry);
      notifyListeners(key, value);
      return value;
    })
    .finally(() => {
      inFlightStore.delete(key);
    });

  inFlightStore.set(key, pending);
  return pending;
}

export function withSwrCache<T>(
  key: string,
  fetcher: () => Promise<T>,
  opts: SwrCacheOptions = {}
): Promise<T> {
  const freshMs = opts.freshMs ?? DEFAULT_FRESH_MS;

  if (!opts.forceRefresh) {
    const entry = cacheStore.get(key) ?? readPersistedEntry<T>(key);
    if (entry) {
      const age = Date.now() - entry.fetchedAt;
      if (age > freshMs && !inFlightStore.has(key)) {
        void runAndStore(key, fetcher).catch(() => {
          /* keep existing cached value on silent revalidation error */
        });
      }
      return Promise.resolve(entry.value as T);
    }
    const existing = inFlightStore.get(key);
    if (existing) return existing as Promise<T>;
  }

  return runAndStore(key, fetcher);
}

export function invalidateSwrPrefix(prefix: string): void {
  if (!prefix || prefix === '*') {
    cacheStore.clear();
    removePersistedByPrefix();
    return;
  }
  for (const key of Array.from(cacheStore.keys())) {
    if (key.startsWith(prefix)) cacheStore.delete(key);
  }
  removePersistedByPrefix(prefix);
}

export function setSwrCache<T>(key: string, value: T): void {
  const entry = { value, fetchedAt: Date.now() };
  cacheStore.set(key, entry);
  writePersistedEntry(key, entry);
  notifyListeners(key, value);
}

export function clearSwrCache(): void {
  cacheStore.clear();
  removePersistedByPrefix();
}
