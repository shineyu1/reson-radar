/**
 * Reson V3 Process Role Configuration (`RESON_ROLE=web | worker | all`).
 * Enforces strict loopback-only (`127.0.0.1`) binding for the Worker internal control plane.
 */

import type { EnvMap } from './middleware/client-ip.js';

export type ResonRole = 'all' | 'web' | 'worker';

export interface WorkerInternalConfig {
  host: '127.0.0.1';
  port: number;
  baseUrl: string;
  token: string;
  timeoutMs: number;
}

export const DEFAULT_WORKER_INTERNAL_PORT = 3002;
export const DEFAULT_WORKER_INTERNAL_TIMEOUT_MS = 1500;

export function resolveResonRole(env: EnvMap = process.env): ResonRole {
  const raw = String(env.RESON_ROLE || 'all').trim().toLowerCase();
  if (raw === 'web' || raw === 'worker' || raw === 'all') return raw;
  return 'all';
}

export function isWebOnlyRole(env: EnvMap = process.env): boolean {
  return resolveResonRole(env) === 'web';
}

/** Heavy web-process proactive warm loop is opt-in (default OFF on `RESON_ROLE=web`). */
export function isWebBackgroundWarmupEnabled(env: EnvMap = process.env): boolean {
  return String(env.RESON_WEB_WARMUP_ENABLED || '').trim() === '1';
}

export function resolveWorkerInternalConfig(env: EnvMap = process.env): WorkerInternalConfig {  const rawPort = Number(env.WORKER_INTERNAL_PORT || DEFAULT_WORKER_INTERNAL_PORT);
  const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535
    ? rawPort
    : DEFAULT_WORKER_INTERNAL_PORT;
  const rawUrl = String(env.RESON_WORKER_INTERNAL_URL || `http://127.0.0.1:${port}`).trim().replace(/\/+$/, '');
  const baseUrl = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(rawUrl)
    ? rawUrl
    : `http://127.0.0.1:${port}`;
  const token = String(
    env.WORKER_INTERNAL_TOKEN || env.INTERNAL_INGEST_TOKEN || env.ADMIN_API_TOKEN || '',
  ).trim();
  return {
    host: '127.0.0.1',
    port,
    baseUrl,
    token,
    timeoutMs: DEFAULT_WORKER_INTERNAL_TIMEOUT_MS,
  };
}
