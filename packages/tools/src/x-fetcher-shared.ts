/**
 * Reson V3 Wave P1 — Process-Level Shared XFetcher Config & Resilience Pools (`<= 145` lines).
 * - Unifies env resolution across all 5+ X collection jobs (`FX_API_BASE || FX_BASE_URL || FXTWITTER_BASE_URL || RADAR_FX_BASE`,
 *   `PROXY_POOL_URLS || FX_PROXY_POOL_URLS || X_PROXY_URLS`, `TWITTERAPI_IO_KEY`).
 * - Shares `ProxyPoolManager`, `NitterHealthPool`, `FxCircuitState`, and `SyndicationCooldownState` across
 *   `XFetcher` instances in production so每轮 tick never resets circuit breakers or Nitter negative caches.
 */

import { ProxyPoolManager } from './proxy-pool.js';
import { NitterHealthPool } from './x-read-backup.js';

export interface ResolvedXFetcherEnvConfig {
  fxBase: string;
  proxyPoolUrls: string;
  twitterApiIoKey: string;
}

export interface SharedFxCircuitState {
  consecutiveFxFailures: number;
  failoverUntilMs: number;
}

export function resolveXFetcherEnvConfig(
  env?: Record<string, string | undefined>,
): ResolvedXFetcherEnvConfig {
  const src = env ?? (typeof process !== 'undefined' ? process.env : {});
  const rawFx =
    src.FX_API_BASE ||
    src.FX_BASE_URL ||
    src.FXTWITTER_BASE_URL ||
    src.RADAR_FX_BASE ||
    'https://api.fxtwitter.com';
  const rawProxies =
    src.PROXY_POOL_URLS ||
    src.FX_PROXY_POOL_URLS ||
    src.X_PROXY_URLS ||
    '';
  const rawKey = src.TWITTERAPI_IO_KEY || '';
  return {
    fxBase: String(rawFx).trim().replace(/\/+$/, '') || 'https://api.fxtwitter.com',
    proxyPoolUrls: String(rawProxies).trim(),
    twitterApiIoKey: String(rawKey).trim(),
  };
}

const sharedProxyPools = new Map<string, ProxyPoolManager>();
const sharedFxCircuits = new Map<string, SharedFxCircuitState>();
let sharedNitterPool: NitterHealthPool | null = null;
let sharedSyndicationCooldownUntilMs = 0;

export function getSharedProxyPool(proxyPoolUrls?: string | string[]): ProxyPoolManager {
  const key = Array.isArray(proxyPoolUrls)
    ? proxyPoolUrls.map((s) => String(s || '').trim()).filter(Boolean).join(',')
    : String(proxyPoolUrls || '').trim();
  let pool = sharedProxyPools.get(key);
  if (!pool) {
    pool = new ProxyPoolManager(proxyPoolUrls);
    sharedProxyPools.set(key, pool);
  }
  return pool;
}

export function getSharedFxCircuitState(fxBase: string): SharedFxCircuitState {
  const key = String(fxBase || 'https://api.fxtwitter.com').trim().replace(/\/+$/, '');
  let state = sharedFxCircuits.get(key);
  if (!state) {
    state = { consecutiveFxFailures: 0, failoverUntilMs: 0 };
    sharedFxCircuits.set(key, state);
  }
  return state;
}

export function getSharedNitterPool(opts?: { timeoutMs?: number }): NitterHealthPool {
  if (!sharedNitterPool) {
    sharedNitterPool = new NitterHealthPool({ timeoutMs: opts?.timeoutMs ?? 6_000 });
  }
  return sharedNitterPool;
}

export function isSyndicationCoolingDown(nowMs = Date.now()): boolean {
  return sharedSyndicationCooldownUntilMs > nowMs;
}

export function markSyndicationCooldown(nowMs = Date.now(), cooldownMs = 10 * 60_000): void {
  sharedSyndicationCooldownUntilMs = Math.max(sharedSyndicationCooldownUntilMs, nowMs + Math.max(1_000, cooldownMs));
}

export function getSyndicationCooldownUntilMs(): number {
  return sharedSyndicationCooldownUntilMs;
}

export function resetSharedXFetcherPoolsForTest(): void {
  sharedProxyPools.clear();
  sharedFxCircuits.clear();
  sharedNitterPool = null;
  sharedSyndicationCooldownUntilMs = 0;
}
