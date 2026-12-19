/**
 * Loopback Internal Control Client used by `RESON_ROLE=web` to query or trigger `RESON_ROLE=worker`.
 * Strictly enforces a 1500ms timeout and graceful degradation when Worker is offline/restarting.
 */

import type { EnvMap } from './middleware/client-ip.js';
import { resolveWorkerInternalConfig } from './role-config.js';
import type { BuiltinScheduler } from './scheduler/index.js';

export type SchedulerHealthSnapshot = ReturnType<BuiltinScheduler['getHealth']>;

export interface WorkerHealthProxyResult {
  ok: boolean;
  degraded: boolean;
  worker_status: 'online' | 'offline';
  worker_error?: string;
  data?: SchedulerHealthSnapshot & Record<string, unknown>;
}

export interface WorkerTriggerProxyResult {
  ok: boolean;
  degraded: boolean;
  notFound?: boolean;
  worker_status: 'online' | 'offline';
  error?: string;
  data?: Record<string, unknown>;
}

export function buildDegradedSchedulerSnapshot(): SchedulerHealthSnapshot {
  return {
    started: false,
    uptime_seconds: 0,
    total_jobs: 0,
    active_in_flight: 0,
    jobs: [],
  };
}

export async function fetchWorkerSchedulerHealth(
  env: EnvMap,
  fetchFn: typeof globalThis.fetch,
  opts: { checkBrain?: boolean } = {},
): Promise<WorkerHealthProxyResult> {
  const cfg = resolveWorkerInternalConfig(env);
  const qs = opts.checkBrain ? '?check_brain=1' : '';
  const url = `${cfg.baseUrl}/internal/scheduler-health${qs}`;
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: cfg.token ? { 'x-worker-token': cfg.token } : {},
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    if (!res.ok) {
      return {
        ok: false,
        degraded: true,
        worker_status: 'offline',
        worker_error: `Worker internal HTTP ${res.status}`,
      };
    }
    const payload = (await res.json()) as { ok?: boolean; data?: SchedulerHealthSnapshot & Record<string, unknown>; error?: string };
    if (!payload?.ok || !payload.data) {
      return {
        ok: false,
        degraded: true,
        worker_status: 'offline',
        worker_error: payload?.error || 'Invalid worker scheduler-health response',
      };
    }
    return {
      ok: true,
      degraded: false,
      worker_status: 'online',
      data: payload.data,
    };
  } catch (err) {
    return {
      ok: false,
      degraded: true,
      worker_status: 'offline',
      worker_error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function triggerWorkerJob(
  env: EnvMap,
  fetchFn: typeof globalThis.fetch,
  job: string,
): Promise<WorkerTriggerProxyResult> {
  const cfg = resolveWorkerInternalConfig(env);
  const url = `${cfg.baseUrl}/internal/trigger`;
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(cfg.token ? { 'x-worker-token': cfg.token } : {}),
      },
      body: JSON.stringify({ job }),
      signal: AbortSignal.timeout(cfg.timeoutMs),
    });
    const payload = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      code?: string;
      error?: string;
      data?: Record<string, unknown>;
    };
    if (res.status === 404 || payload.code === 'JOB_NOT_FOUND') {
      return {
        ok: false,
        degraded: false,
        notFound: true,
        worker_status: 'online',
        error: payload.error || `Unknown scheduler job: ${job}`,
      };
    }
    if (!res.ok || !payload.ok) {
      return {
        ok: false,
        degraded: true,
        worker_status: 'offline',
        error: payload.error || `Worker trigger HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      degraded: false,
      worker_status: 'online',
      data: payload.data ?? { ok: true },
    };
  } catch (err) {
    return {
      ok: false,
      degraded: true,
      worker_status: 'offline',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function buildWebProxiedSchedulerHealth(opts: {
  env: EnvMap;
  fetchFn: typeof globalThis.fetch;
  checkBrain: boolean;
  soulIntegrity: unknown;
  brainEngine: string;
  bellAgents: Array<Record<string, unknown>>;
}): Promise<Record<string, unknown>> {
  const proxied = await fetchWorkerSchedulerHealth(opts.env, opts.fetchFn, { checkBrain: opts.checkBrain });
  const base = proxied.ok && proxied.data ? proxied.data : buildDegradedSchedulerSnapshot();
  return {
    ...base,
    reson_role: 'web',
    worker_status: proxied.worker_status,
    degraded: proxied.degraded,
    ...(proxied.worker_error ? { worker_error: proxied.worker_error } : {}),
    soul_integrity: (proxied.data?.soul_integrity as unknown) ?? opts.soulIntegrity,
    brain_engine: String(proxied.data?.brain_engine || opts.brainEngine),
    bell_agents: opts.bellAgents,
  };
}
