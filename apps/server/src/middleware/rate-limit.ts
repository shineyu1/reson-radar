/**
 * Bounded-Map sliding-window IP rate limiter (zero external dependencies, OOM-safe).
 */

import type { IncomingMessage } from 'node:http';
import { getClientIp, type EnvMap } from './client-ip.js';

export interface RateLimitRule {
  id: string;
  method: string;
  pathname: string;
  defaultMaxRequests: number;
  defaultWindowMs: number;
  maxEnvKey: string;
  windowEnvKey: string;
}

export const DEFAULT_API_RATE_LIMIT_RULES: readonly RateLimitRule[] = Object.freeze([
  Object.freeze({
    id: 'email_send_code',
    method: 'POST',
    pathname: '/api/v1/auth/email/send-code',
    defaultMaxRequests: 5,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_EMAIL_CODE_MAX',
    windowEnvKey: 'RATE_LIMIT_EMAIL_CODE_WINDOW_MS',
  }),
  Object.freeze({
    id: 'email_verify',
    method: 'POST',
    pathname: '/api/v1/auth/email/verify',
    defaultMaxRequests: 12,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_EMAIL_VERIFY_MAX',
    windowEnvKey: 'RATE_LIMIT_EMAIL_VERIFY_WINDOW_MS',
  }),
  Object.freeze({
    id: 'telegram_init',
    method: 'POST',
    pathname: '/api/v1/auth/telegram/init',
    defaultMaxRequests: 10,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_TG_INIT_MAX',
    windowEnvKey: 'RATE_LIMIT_TG_INIT_WINDOW_MS',
  }),
  Object.freeze({
    id: 'billing_orders',
    method: 'POST',
    pathname: '/api/v1/billing/orders',
    defaultMaxRequests: 10,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_BILLING_ORDER_MAX',
    windowEnvKey: 'RATE_LIMIT_BILLING_ORDER_WINDOW_MS',
  }),
  Object.freeze({
    id: 'research_now',
    method: 'POST',
    pathname: '/api/v1/projects/research-now',
    defaultMaxRequests: 5,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_RESEARCH_NOW_MAX',
    windowEnvKey: 'RATE_LIMIT_RESEARCH_NOW_WINDOW_MS',
  }),
  Object.freeze({
    id: 'delivery_test',
    method: 'POST',
    pathname: '/api/v1/delivery/test',
    defaultMaxRequests: 6,
    defaultWindowMs: 60_000,
    maxEnvKey: 'RATE_LIMIT_DELIVERY_TEST_MAX',
    windowEnvKey: 'RATE_LIMIT_DELIVERY_TEST_WINDOW_MS',
  }),
]);

function parsePositiveInt(raw: unknown, fallback: number): number {
  if (raw === undefined || raw === null || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function normalizePathname(rawPath: string): string {
  const withoutQuery = String(rawPath || '').split('?')[0]?.trim() || '';
  if (!withoutQuery) return '/';
  return withoutQuery.length > 1 ? withoutQuery.replace(/\/+$/, '') : withoutQuery;
}

export interface SlidingWindowCheckResult {
  allowed: boolean;
  status: 200 | 429;
  code?: 'RATE_LIMITED';
  retryAfterSeconds: number;
  limit: number;
  remaining: number;
}

export interface SlidingWindowRateLimiter {
  check(key: string): SlidingWindowCheckResult;
  cleanup(): number;
  stop(): void;
  size(): number;
}

export function createSlidingWindowRateLimiter(options: {
  windowMs?: number;
  maxRequests?: number;
  cleanupIntervalMs?: number;
  maxKeys?: number;
  nowFn?: () => number;
} = {}): SlidingWindowRateLimiter {
  const safeWindowMs = parsePositiveInt(options.windowMs, 60_000);
  const safeMaxRequests = parsePositiveInt(options.maxRequests, 10);
  const safeMaxKeys = parsePositiveInt(options.maxKeys, 10_000);
  const parsedCleanupMs = Number(options.cleanupIntervalMs ?? 60_000);
  const safeCleanupIntervalMs = Number.isFinite(parsedCleanupMs) && parsedCleanupMs > 0
    ? Math.floor(parsedCleanupMs)
    : 0;
  const nowFn = options.nowFn ?? (() => Date.now());

  const buckets = new Map<string, number[]>();

  function cleanup(): number {
    const cutoff = Number(nowFn()) - safeWindowMs;
    let removed = 0;
    for (const [key, timestamps] of buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        buckets.delete(key);
        removed += 1;
      } else if (active.length !== timestamps.length) {
        buckets.set(key, active);
      }
    }
    return removed;
  }

  let cleanupTimer: ReturnType<typeof setInterval> | null = null;
  if (safeCleanupIntervalMs > 0) {
    cleanupTimer = setInterval(() => {
      cleanup();
    }, safeCleanupIntervalMs);
    cleanupTimer.unref?.();
  }

  function evictIfNeeded(incomingKey: string): void {
    if (buckets.has(incomingKey) || buckets.size < safeMaxKeys) return;
    cleanup();
    while (buckets.size >= safeMaxKeys) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  }

  function check(key: string): SlidingWindowCheckResult {
    const bucketKey = String(key ?? '').trim() || 'unknown';
    const now = Number(nowFn());
    const cutoff = now - safeWindowMs;

    const existing = buckets.get(bucketKey);
    const active = existing ? existing.filter((ts) => ts > cutoff) : [];

    if (active.length >= safeMaxRequests) {
      buckets.delete(bucketKey);
      buckets.set(bucketKey, active);
      const oldestActiveTs = active[0] ?? now;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldestActiveTs + safeWindowMs - now) / 1000));
      return {
        allowed: false,
        status: 429,
        code: 'RATE_LIMITED',
        retryAfterSeconds,
        limit: safeMaxRequests,
        remaining: 0,
      };
    }

    evictIfNeeded(bucketKey);
    active.push(now);
    buckets.delete(bucketKey);
    buckets.set(bucketKey, active);

    return {
      allowed: true,
      status: 200,
      retryAfterSeconds: 0,
      limit: safeMaxRequests,
      remaining: Math.max(0, safeMaxRequests - active.length),
    };
  }

  function stop(): void {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
    buckets.clear();
  }

  return { check, cleanup, stop, size: () => buckets.size };
}

export interface ApiRateLimitCheckResult {
  allowed: boolean;
  matched: boolean;
  rule?: string;
  clientIp?: string;
  status?: 200 | 429;
  code?: 'RATE_LIMITED';
  retryAfterSeconds?: number;
  limit?: number;
  remaining?: number;
  headers?: Record<string, string>;
  error?: string;
}

export interface ApiRateLimiter {
  checkRequest(req: Pick<IncomingMessage, 'headers' | 'socket' | 'method'>, pathname: string, method?: string): ApiRateLimitCheckResult;
  cleanup(): number;
  stop(): void;
  getRuleConfigs(): Array<{ id: string; method: string; pathname: string; maxRequests: number; windowMs: number; activeKeys: number }>;
}

export function createApiRateLimiter(options: {
  getClientIpFn?: (req: Pick<IncomingMessage, 'headers' | 'socket'>, env?: EnvMap) => string;
  env?: EnvMap;
  cleanupIntervalMs?: number;
  maxKeys?: number;
  nowFn?: () => number;
  overrides?: Record<string, { maxRequests?: number; windowMs?: number; maxKeys?: number }>;
} = {}): ApiRateLimiter {
  const env = options.env ?? process.env;
  const maxKeys = options.maxKeys ?? 10_000;
  const cleanupIntervalMs = options.cleanupIntervalMs ?? 60_000;
  const nowFn = options.nowFn ?? (() => Date.now());
  const getClientIpFn = options.getClientIpFn ?? getClientIp;
  const overrides = options.overrides ?? {};

  const routeMap = new Map<string, { id: string; method: string; pathname: string; maxRequests: number; windowMs: number; limiter: SlidingWindowRateLimiter }>();
  const limiters: Array<{ id: string; method: string; pathname: string; maxRequests: number; windowMs: number; limiter: SlidingWindowRateLimiter }> = [];

  for (const rule of DEFAULT_API_RATE_LIMIT_RULES) {
    const routeKey = `${rule.method} ${rule.pathname}`;
    const ruleOverride = overrides[rule.id] ?? overrides[routeKey] ?? overrides[rule.pathname];
    const maxRequests = parsePositiveInt(ruleOverride?.maxRequests ?? env[rule.maxEnvKey], rule.defaultMaxRequests);
    const windowMs = parsePositiveInt(ruleOverride?.windowMs ?? env[rule.windowEnvKey], rule.defaultWindowMs);

    const limiter = createSlidingWindowRateLimiter({
      windowMs,
      maxRequests,
      cleanupIntervalMs,
      maxKeys: ruleOverride?.maxKeys ?? maxKeys,
      nowFn,
    });
    const entry = { id: rule.id, method: rule.method, pathname: rule.pathname, maxRequests, windowMs, limiter };
    routeMap.set(routeKey, entry);
    limiters.push(entry);
  }

  function checkRequest(
    req: Pick<IncomingMessage, 'headers' | 'socket' | 'method'>,
    pathname: string,
    method?: string
  ): ApiRateLimitCheckResult {
    const normalizedMethod = String(method || req.method || 'GET').trim().toUpperCase();
    const normalizedPath = normalizePathname(pathname);
    const entry = routeMap.get(`${normalizedMethod} ${normalizedPath}`);
    if (!entry) return { allowed: true, matched: false };

    const clientIp = String(getClientIpFn(req, env) || 'unknown').trim() || 'unknown';
    const result = entry.limiter.check(clientIp);
    if (!result.allowed) {
      return {
        allowed: false,
        matched: true,
        rule: entry.id,
        clientIp,
        status: 429,
        code: 'RATE_LIMITED',
        retryAfterSeconds: result.retryAfterSeconds,
        limit: result.limit,
        remaining: 0,
        headers: { 'Retry-After': String(result.retryAfterSeconds) },
        error: 'Too many requests, please retry later.',
      };
    }

    return {
      allowed: true,
      matched: true,
      rule: entry.id,
      clientIp,
      status: 200,
      retryAfterSeconds: 0,
      limit: result.limit,
      remaining: result.remaining,
      headers: {},
    };
  }

  return {
    checkRequest,
    cleanup: () => limiters.reduce((acc, e) => acc + e.limiter.cleanup(), 0),
    stop: () => { for (const e of limiters) e.limiter.stop(); },
    getRuleConfigs: () => limiters.map(({ id, method, pathname, maxRequests, windowMs, limiter }) => ({
      id, method, pathname, maxRequests, windowMs, activeKeys: limiter.size(),
    })),
  };
}
