/**
 * Lightweight Runtime Performance & Event Loop Lag Observability (`<= 110` lines).
 * - Slow HTTP request warning (`> 500ms` by default) with structured JSON fields `{ method, path, status, ms }`.
 * - Event Loop Lag sampler (`> 300ms` warning by default), `.unref()`-safe and cleanly `.stop()`-able.
 */

export interface SlowRequestEvent {
  event: 'slow_http_request';
  method: string;
  path: string;
  status: number;
  ms: number;
  at: string;
}

export interface EventLoopLagEvent {
  event: 'event_loop_lag';
  lag_ms: number;
  threshold_ms: number;
  in_flight_jobs: string[];
  at: string;
}

const activeInFlightJobs = new Map<string, number>();

export function markInFlightJobStart(jobName: string): void {
  const name = String(jobName || '').trim();
  if (!name) return;
  activeInFlightJobs.set(name, (activeInFlightJobs.get(name) ?? 0) + 1);
}

export function markInFlightJobEnd(jobName: string): void {
  const name = String(jobName || '').trim();
  if (!name) return;
  const next = (activeInFlightJobs.get(name) ?? 0) - 1;
  if (next <= 0) activeInFlightJobs.delete(name);
  else activeInFlightJobs.set(name, next);
}

export function getInFlightJobs(): string[] {
  return Array.from(activeInFlightJobs.keys()).sort();
}

export async function trackInFlightJob<T>(jobName: string, fn: () => Promise<T> | T): Promise<T> {
  markInFlightJobStart(jobName);
  try {
    return await fn();
  } finally {
    markInFlightJobEnd(jobName);
  }
}

export const DEFAULT_SLOW_HTTP_THRESHOLD_MS = 500;
export const DEFAULT_EVENT_LOOP_LAG_THRESHOLD_MS = 300;
export const DEFAULT_EVENT_LOOP_SAMPLE_INTERVAL_MS = 500;

export function recordHttpRequestDuration(opts: {
  method: string;
  path: string;
  status: number;
  durationMs: number;
  thresholdMs?: number;
  onSlow?: (ev: SlowRequestEvent) => void;
}): SlowRequestEvent | null {
  const threshold = opts.thresholdMs ?? DEFAULT_SLOW_HTTP_THRESHOLD_MS;
  const ms = Math.max(0, Math.round(opts.durationMs));
  if (ms <= threshold) return null;
  const ev: SlowRequestEvent = {
    event: 'slow_http_request',
    method: String(opts.method || 'GET').toUpperCase(),
    path: String(opts.path || '/'),
    status: Number(opts.status || 200),
    ms,
    at: new Date().toISOString(),
  };
  if (opts.onSlow) {
    opts.onSlow(ev);
  } else {
    console.warn(`[perf-warn] ${JSON.stringify(ev)}`);
  }
  return ev;
}

export interface EventLoopLagMonitor {
  start(): void;
  stop(): void;
  getStats(): { samples: number; warnings: number; maxLagMs: number; running: boolean };
}

export function createEventLoopLagMonitor(opts: {
  thresholdMs?: number;
  intervalMs?: number;
  onLag?: (ev: EventLoopLagEvent) => void;
} = {}): EventLoopLagMonitor {
  const thresholdMs = Math.max(20, opts.thresholdMs ?? DEFAULT_EVENT_LOOP_LAG_THRESHOLD_MS);
  const intervalMs = Math.max(50, opts.intervalMs ?? DEFAULT_EVENT_LOOP_SAMPLE_INTERVAL_MS);
  let timer: ReturnType<typeof setInterval> | null = null;
  let lastTickMs = 0;
  let samples = 0;
  let warnings = 0;
  let maxLagMs = 0;

  function start(): void {
    if (timer) return;
    lastTickMs = Date.now();
    timer = setInterval(() => {
      const now = Date.now();
      const lagMs = Math.max(0, now - lastTickMs - intervalMs);
      lastTickMs = now;
      samples += 1;
      if (lagMs > maxLagMs) maxLagMs = lagMs;
      if (lagMs > thresholdMs) {
        warnings += 1;
        const ev: EventLoopLagEvent = {
          event: 'event_loop_lag',
          lag_ms: Math.round(lagMs),
          threshold_ms: thresholdMs,
          in_flight_jobs: getInFlightJobs(),
          at: new Date(now).toISOString(),
        };
        if (opts.onLag) {
          opts.onLag(ev);
        } else {
          console.warn(`[perf-warn] ${JSON.stringify(ev)}`);
        }
      }
    }, intervalMs);
    timer.unref?.();
  }

  function stop(): void {
    if (!timer) return;
    clearInterval(timer);
    timer = null;
  }

  function getStats() {
    return { samples, warnings, maxLagMs, running: Boolean(timer) };
  }

  return { start, stop, getStats };
}
