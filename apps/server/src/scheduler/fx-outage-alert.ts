/**
 * Deduplicated `fxtwitter` outage alert & hysteresis auto-heal helper for `agent_issues` (`error_center`).
 * - Triggers a single open `critical` `sensor_error` issue (`project_handle = '__x_fetcher_fxtwitter__'`)
 *   when a batch has `(attempted >= 5 && succeeded === 0 && fxNotFoundCount === attempted)`
 *   OR `consecutiveFxFailures >= 15`.
 * - Hysteresis auto-heal: a batch counts as healthy ONLY when `attempted >= 5 && succeeded / attempted >= 0.8`.
 *   Clears consecutive failure counter and marks the open issue `resolved` ONLY after 2 consecutive healthy rounds.
 * - Timestamp safety: always uses actual execution time (`nowFn` / `nowMs` / `Date.now()`), ignoring stale
 *   caller-supplied job-start `nowIso`, and clamps `resolved_at >= created_at` to prevent time inversion.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { closeSourceCollectionGap, listSourceCollectionGaps, openSourceCollectionGap } from '../domain/v3-audit-ledger.js';

export const FX_OUTAGE_GAP_SOURCE_NAME = 'fxtwitter_mirror';

export const FX_OUTAGE_CATEGORY = 'sensor_error';
export const FX_OUTAGE_PROJECT_HANDLE = '__x_fetcher_fxtwitter__';
export const FX_OUTAGE_MIN_ALL_404_BATCH = 5;
export const FX_OUTAGE_CONSECUTIVE_FAIL_THRESHOLD = 15;
export const FX_OUTAGE_HEALTHY_MIN_ATTEMPTED = 5;
export const FX_OUTAGE_HEALTHY_MIN_SUCCESS_RATE = 0.8;
export const FX_OUTAGE_HEAL_CONSECUTIVE_HEALTHY = 2;

const FX_NOT_FOUND_RE = /\b404\b|not_found|not found|user_not_found/i;
const consecutiveFailByDb = new WeakMap<DatabaseSync, number>();
const consecutiveHealthyByDb = new WeakMap<DatabaseSync, number>();

export interface FxOutageCheckOptions {
  sourceJob: string;
  attempted: number;
  succeeded: number;
  fxNotFoundCount: number;
  consecutiveFxFailures?: number;
  sampleError?: string;
  /** Optional clock injector (preferred for deterministic tests). */
  nowFn?: () => number;
  /** Optional epoch ms timestamp (ignored if `nowFn` is provided; defaults to `Date.now()`). */
  nowMs?: number;
  /**
   * @deprecated Legacy caller-supplied job-start ISO timestamp kept for call-site compatibility.
   * Ignored for DB writes so concurrent jobs passing stale start times cannot invert `resolved_at < created_at`.
   */
  nowIso?: string;
}

export interface FxOutageCheckResult {
  action: 'opened' | 'updated' | 'healed' | 'noop';
  consecutiveFxFailures: number;
  consecutiveFxHealthy: number;
  issueId?: string;
}

export function isFxNotFoundError(code?: string | null, message?: string | null): boolean {
  return FX_NOT_FOUND_RE.test(`${code || ''} ${message || ''}`);
}

export function getConsecutiveFxFailures(intelDb: DatabaseSync): number {
  return consecutiveFailByDb.get(intelDb) ?? 0;
}

export function getConsecutiveFxHealthy(intelDb: DatabaseSync): number {
  return consecutiveHealthyByDb.get(intelDb) ?? 0;
}

export function resetFxOutageState(intelDb: DatabaseSync): void {
  consecutiveFailByDb.delete(intelDb);
  consecutiveHealthyByDb.delete(intelDb);
}

function resolveExecTimestampMs(opts: Pick<FxOutageCheckOptions, 'nowFn' | 'nowMs'>): number {
  if (typeof opts.nowFn === 'function') {
    const ms = opts.nowFn();
    if (typeof ms === 'number' && Number.isFinite(ms)) return ms;
  }
  if (typeof opts.nowMs === 'number' && Number.isFinite(opts.nowMs)) {
    return opts.nowMs;
  }
  return Date.now();
}

export function recordFxOutageOrHeal(
  intelDb: DatabaseSync,
  opts: FxOutageCheckOptions,
): FxOutageCheckResult {
  const attempted = Math.max(0, Math.floor(opts.attempted));
  const succeeded = Math.max(0, Math.floor(opts.succeeded));
  const fxNotFoundCount = Math.max(0, Math.floor(opts.fxNotFoundCount));
  const execMs = resolveExecTimestampMs(opts);
  const execNowIso = new Date(execMs).toISOString();

  const isHealthyRound =
    attempted >= FX_OUTAGE_HEALTHY_MIN_ATTEMPTED &&
    succeeded / attempted >= FX_OUTAGE_HEALTHY_MIN_SUCCESS_RATE;

  if (isHealthyRound) {
    const healthyCount = (consecutiveHealthyByDb.get(intelDb) ?? 0) + 1;
    consecutiveHealthyByDb.set(intelDb, healthyCount);

    if (healthyCount < FX_OUTAGE_HEAL_CONSECUTIVE_HEALTHY) {
      return {
        action: 'noop',
        consecutiveFxFailures: consecutiveFailByDb.get(intelDb) ?? 0,
        consecutiveFxHealthy: healthyCount,
      };
    }

    consecutiveFailByDb.set(intelDb, 0);
    try {
      const res = intelDb
        .prepare(
          `UPDATE agent_issues
           SET status = 'resolved',
               resolved_at = CASE
                 WHEN created_at IS NOT NULL AND created_at > ? THEN created_at
                 ELSE ?
               END
           WHERE category = ? AND project_handle = ? AND status = 'open'`,
        )
        .run(execNowIso, execNowIso, FX_OUTAGE_CATEGORY, FX_OUTAGE_PROJECT_HANDLE);
      try { closeSourceCollectionGap(intelDb, FX_OUTAGE_GAP_SOURCE_NAME, execNowIso, execMs); } catch { /* minimal schema */ }
      return {
        action: Number(res.changes || 0) > 0 ? 'healed' : 'noop',
        consecutiveFxFailures: 0,
        consecutiveFxHealthy: healthyCount,
      };
    } catch {
      return {
        action: 'noop',
        consecutiveFxFailures: 0,
        consecutiveFxHealthy: healthyCount,
      };
    }
  }

  // Unhealthy round: reset healthy streak, keep failure streak intact, never auto-heal.
  consecutiveHealthyByDb.set(intelDb, 0);

  const prevConsecutive = consecutiveFailByDb.get(intelDb) ?? 0;
  const failedThisTick = Math.max(0, attempted - succeeded);
  const explicitConsecutive = Math.max(0, Math.floor(opts.consecutiveFxFailures ?? 0));
  const nextConsecutive = Math.max(prevConsecutive + failedThisTick, explicitConsecutive);
  consecutiveFailByDb.set(intelDb, nextConsecutive);

  const all404Outage =
    attempted >= FX_OUTAGE_MIN_ALL_404_BATCH &&
    succeeded === 0 &&
    fxNotFoundCount === attempted;
  const consecutiveOutage =
    (failedThisTick > 0 || explicitConsecutive >= FX_OUTAGE_CONSECUTIVE_FAIL_THRESHOLD) &&
    nextConsecutive >= FX_OUTAGE_CONSECUTIVE_FAIL_THRESHOLD;
  if (!all404Outage && !consecutiveOutage) {
    return {
      action: 'noop',
      consecutiveFxFailures: nextConsecutive,
      consecutiveFxHealthy: 0,
    };
  }

  const reason = all404Outage
    ? `fxtwitter 单轮全量 404 (${fxNotFoundCount}/${attempted})`
    : `fxtwitter 连续失败 ${nextConsecutive} 次`;
  const title = `X 镜像源 fxtwitter 疑似大面积故障：${reason}（${opts.sourceJob}）`;

  try {
    try {
      const openGaps = listSourceCollectionGaps(intelDb, { activeOnly: true, sourceName: FX_OUTAGE_GAP_SOURCE_NAME, limit: 1 });
      if (openGaps.length === 0) {
        openSourceCollectionGap(intelDb, {
          sourceName: FX_OUTAGE_GAP_SOURCE_NAME,
          startedAt: execNowIso,
          reason: `${opts.sourceJob}:${reason}`,
          nowMs: execMs,
        });
      }
    } catch { /* minimal schema */ }
    const existing = intelDb
      .prepare(
        `SELECT id, detail_json FROM agent_issues
         WHERE category = ? AND project_handle = ? AND status = 'open'
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(FX_OUTAGE_CATEGORY, FX_OUTAGE_PROJECT_HANDLE) as
      | { id?: string; detail_json?: string }
      | undefined;

    let prevTriggers = 0;
    if (existing?.detail_json) {
      try {
        const parsed = JSON.parse(existing.detail_json) as { trigger_count?: unknown };
        prevTriggers = Number(parsed.trigger_count || 0);
      } catch { /* ignore malformed json */ }
    }

    const detail = JSON.stringify({
      source_job: opts.sourceJob,
      attempted,
      succeeded,
      fx_not_found_count: fxNotFoundCount,
      consecutive_fx_failures: nextConsecutive,
      all_404_outage: all404Outage,
      trigger_count: prevTriggers + 1,
      last_seen_at: execNowIso,
      sample_error: String(opts.sampleError || '').slice(0, 200),
    });

    if (existing?.id) {
      intelDb
        .prepare(
          `UPDATE agent_issues
           SET severity = 'critical', source_role = ?, title = ?, detail_json = ?
           WHERE id = ?`,
        )
        .run(opts.sourceJob, title, detail, existing.id);
      return {
        action: 'updated',
        consecutiveFxFailures: nextConsecutive,
        consecutiveFxHealthy: 0,
        issueId: existing.id,
      };
    }

    const issueId = `iss_fx_${Math.max(0, Math.floor(execMs)).toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    intelDb
      .prepare(
        `INSERT INTO agent_issues (
          id, severity, source_role, category, project_handle, chain_slug,
          title, detail_json, status, created_at
        ) VALUES (?, 'critical', ?, ?, ?, '', ?, ?, 'open', ?)`,
      )
      .run(issueId, opts.sourceJob, FX_OUTAGE_CATEGORY, FX_OUTAGE_PROJECT_HANDLE, title, detail, execNowIso);
    return {
      action: 'opened',
      consecutiveFxFailures: nextConsecutive,
      consecutiveFxHealthy: 0,
      issueId,
    };
  } catch {
    return {
      action: 'noop',
      consecutiveFxFailures: nextConsecutive,
      consecutiveFxHealthy: 0,
    };
  }
}
