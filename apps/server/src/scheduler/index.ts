/**
 * Single-Process Built-in Scheduler.
 * Eliminates external cron / zombie PTY processes:
 * - Per-job re-entry lock (never overlaps same job)
 * - Isolated per-job try/catch error boundaries (1 failing job never crashes scheduler or server)
 * - Live health metrics for GET /api/v1/admin/scheduler-health
 * - Built-in hourly PRAGMA wal_checkpoint(PASSIVE) across both app.db & intel.db
 * - Dynamic chain patrol scheduling from intel.db `chain_rosters` (ZERO hardcoded 3-chain cap!)
 * - 3-tier pool polling, 15s outbox loop, billing reconciler, and offline 4-table compounding jobs
 */

import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '@reson/core';
import { markInFlightJobEnd, markInFlightJobStart } from '../middleware/runtime-perf-monitor.js';

export interface ScheduledJobConfig {
  name: string;
  intervalMs: number;
  enabled?: boolean;
  runImmediately?: boolean;
  initialDelayMs?: number;
  /** Phase-shift the recurring `setInterval` start by `staggerMs` to prevent hourly thundering herds. */
  staggerMs?: number;
  handler: () => Promise<unknown> | unknown;
}

export interface JobHealthSnapshot {
  name: string;
  enabled: boolean;
  interval_ms: number;
  running: boolean;
  in_flight: boolean;
  run_count: number;
  success_count: number;
  error_count: number;
  skipped_reentry_count: number;
  last_started_at: string | null;
  last_finished_at: string | null;
  last_duration_ms: number | null;
  last_error: string | null;
  last_result_summary: unknown;
}

export interface BuiltinScheduler {
  register(job: ScheduledJobConfig): void;
  start(): void;
  stop(): void;
  runJobNow(name: string): Promise<{ ok: boolean; skipped?: boolean; reason?: string; result?: unknown; error?: string }>;
  getHealth(): {
    started: boolean;
    uptime_seconds: number;
    total_jobs: number;
    active_in_flight: number;
    jobs: JobHealthSnapshot[];
  };
}

interface InternalJobState {
  config: Required<Pick<ScheduledJobConfig, 'name' | 'intervalMs' | 'enabled' | 'runImmediately' | 'initialDelayMs' | 'staggerMs' | 'handler'>>;
  timer: ReturnType<typeof setInterval> | null;
  warmupTimer: ReturnType<typeof setTimeout> | null;
  staggerTimer: ReturnType<typeof setTimeout> | null;
  inFlight: boolean;
  runCount: number;
  successCount: number;
  errorCount: number;
  skippedReentryCount: number;
  lastStartedAt: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number | null;
  lastError: string | null;
  lastResultSummary: unknown;
}

export function runSafeWalCheckpoint(db: DatabaseSync | null | undefined, label = 'sqlite'): {
  ok: boolean;
  label: string;
  busy?: number;
  log?: number;
  checkpointed?: number;
  error?: string;
} {
  if (!db) return { ok: false, label, error: 'db_not_attached' };
  try {
    const row = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get() as Record<string, unknown> | undefined;
    return {
      ok: true,
      label,
      busy: Number(row?.busy ?? 0),
      log: Number(row?.log ?? 0),
      checkpointed: Number(row?.checkpointed ?? 0),
    };
  } catch (err) {
    return { ok: false, label, error: (err as Error)?.message || String(err) };
  }
}

export function createBuiltinScheduler(options: { logger?: (level: string, msg: string) => void } = {}): BuiltinScheduler {
  const jobs = new Map<string, InternalJobState>();
  let started = false;
  const createdAtMs = Date.now();

  const log = (level: string, msg: string) => {
    if (options.logger) {
      options.logger(level, msg);
    } else if (level === 'error') {
      console.error(`[scheduler] ${msg}`);
    }
  };

  async function executeJob(state: InternalJobState) {
    if (state.inFlight) {
      state.skippedReentryCount += 1;
      return { ok: true, skipped: true, reason: 'reentry_locked' };
    }

    state.inFlight = true;
    markInFlightJobStart(state.config.name);
    state.runCount += 1;
    const t0 = Date.now();
    state.lastStartedAt = new Date(t0).toISOString();

    try {
      const result = await state.config.handler();
      state.successCount += 1;
      state.lastError = null;
      state.lastResultSummary = result ?? { ok: true };
      state.lastFinishedAt = new Date().toISOString();
      state.lastDurationMs = Date.now() - t0;
      return { ok: true, skipped: false, result };
    } catch (err) {
      const msg = redactSecrets((err as Error)?.message || String(err));
      state.errorCount += 1;
      state.lastError = msg.slice(0, 400);
      state.lastFinishedAt = new Date().toISOString();
      state.lastDurationMs = Date.now() - t0;
      log('error', `job "${state.config.name}" failed: ${state.lastError}`);
      return { ok: false, skipped: false, error: state.lastError };
    } finally {
      markInFlightJobEnd(state.config.name);
      state.inFlight = false;
    }
  }

  function register(job: ScheduledJobConfig): void {
    const safeInterval = Math.max(50, Math.floor(Number(job.intervalMs) || 60_000));
    const state: InternalJobState = {
      config: {
        name: job.name,
        intervalMs: safeInterval,
        enabled: job.enabled !== false,
        runImmediately: Boolean(job.runImmediately),
        initialDelayMs: Math.max(0, Math.floor(Number(job.initialDelayMs) || 0)),
        staggerMs: Math.max(0, Math.floor(Number(job.staggerMs) || 0)),
        handler: job.handler,
      },
      timer: null,
      warmupTimer: null,
      staggerTimer: null,
      inFlight: false,
      runCount: 0,
      successCount: 0,
      errorCount: 0,
      skippedReentryCount: 0,
      lastStartedAt: null,
      lastFinishedAt: null,
      lastDurationMs: null,
      lastError: null,
      lastResultSummary: null,
    };
    jobs.set(job.name, state);
    if (started && state.config.enabled) {
      armJob(state);
    }
  }

  function armJob(state: InternalJobState): void {
    if (state.timer || state.staggerTimer || !state.config.enabled) return;
    if (state.config.runImmediately) {
      void executeJob(state);
    } else if (state.config.initialDelayMs > 0) {
      state.warmupTimer = setTimeout(() => {
        state.warmupTimer = null;
        if (started && state.config.enabled) void executeJob(state);
      }, state.config.initialDelayMs);
      state.warmupTimer.unref?.();
    }
    const startRecurringInterval = () => {
      if (!started || !state.config.enabled || state.timer) return;
      state.timer = setInterval(() => {
        void executeJob(state);
      }, state.config.intervalMs);
      state.timer.unref?.();
    };
    if (state.config.staggerMs > 0) {
      state.staggerTimer = setTimeout(() => {
        state.staggerTimer = null;
        startRecurringInterval();
      }, state.config.staggerMs);
      state.staggerTimer.unref?.();
    } else {
      startRecurringInterval();
    }
  }

  function start(): void {
    if (started) return;
    started = true;
    for (const state of jobs.values()) {
      if (state.config.enabled) armJob(state);
    }
  }

  function stop(): void {
    started = false;
    for (const state of jobs.values()) {
      if (state.warmupTimer) {
        clearTimeout(state.warmupTimer);
        state.warmupTimer = null;
      }
      if (state.staggerTimer) {
        clearTimeout(state.staggerTimer);
        state.staggerTimer = null;
      }
      if (state.timer) {
        clearInterval(state.timer);
        state.timer = null;
      }
    }
  }

  async function runJobNow(name: string) {
    const state = jobs.get(name);
    if (!state) return { ok: false, error: `Unknown scheduler job: ${name}` };
    return executeJob(state);
  }

  function getHealth() {
    const list: JobHealthSnapshot[] = [];
    let activeInFlight = 0;
    for (const state of jobs.values()) {
      if (state.inFlight) activeInFlight += 1;
      list.push({
        name: state.config.name,
        enabled: state.config.enabled,
        interval_ms: state.config.intervalMs,
        running: Boolean(state.timer || state.staggerTimer),
        in_flight: state.inFlight,
        run_count: state.runCount,
        success_count: state.successCount,
        error_count: state.errorCount,
        skipped_reentry_count: state.skippedReentryCount,
        last_started_at: state.lastStartedAt,
        last_finished_at: state.lastFinishedAt,
        last_duration_ms: state.lastDurationMs,
        last_error: state.lastError,
        last_result_summary: state.lastResultSummary,
      });
    }
    return {
      started,
      uptime_seconds: Math.floor((Date.now() - createdAtMs) / 1000),
      total_jobs: list.length,
      active_in_flight: activeInFlight,
      jobs: list,
    };
  }

  return { register, start, stop, runJobNow, getHealth };
}
