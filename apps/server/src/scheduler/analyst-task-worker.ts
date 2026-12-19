/**
 * Adaptive Analyst Task Queue Worker (`analyst-task-worker.ts`, <= 280 lines).
 * - Fast wakeup interval (`15_000ms`), millisecond fast-return when queue is empty.
 * - Strict per-DB `in_flight` mutex lock preventing overlapping re-entry.
 * - Pushes `retry_after` filter down to SQL `WHERE` so high-priority backed-off tasks never starve downstream lanes.
 * - Dynamic watermark scaling based on `queued` depth + automatic 429/timeout backoff.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { AgentTaskRecord, BrainAdapter } from '@reson/brain-contract';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import type { BossFeishuNotifier } from '../delivery/boss-feishu-notifier.js';
import { maybeTriggerDeepDetectiveAfterAnalyst } from './analyst-post-hook.js';
import { evaluateBackgroundAnalystGate } from './analyst-task-gate.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';
import {
  handleAnalystTaskFailureOrPending,
  healFallbackSignalsAfterFastDeepCheck,
  safeParseObject,
  type QueuedAnalystTaskRow,
} from './analyst-task-worker-helpers.js';

export const ANALYST_WORKER_POLL_INTERVAL_MS = 15_000;

export const ANALYST_WORKER_DEFAULTS = Object.freeze({
  maxPerTick: 4,
  concurrency: 2,
  rescueMinSlots: 1,
});

export type AdaptiveDrainTier = 'idle' | 'steady' | 'busy' | 'backlog';

export interface AdaptiveDrainPlan {
  tier: AdaptiveDrainTier;
  maxPerTick: number;
  concurrency: number;
  backoffActive: boolean;
}

export interface AnalystWorkerDeps {
  intelDb: DatabaseSync;
  brain: BrainAdapter;
  bossNotifier: BossFeishuNotifier;
  nowFn?: () => number;
  maxPerTick?: number;
  concurrency?: number;
  rescueMinSlots?: number;
}

export interface AnalystWorkerSummary {
  engine: string;
  dequeued: number;
  completed: number;
  failed: number;
  requeued?: number;
  rescue_dequeued?: number;
  recovered_stale: number;
  concurrency: number;
  batch_limit?: number;
  queued_depth?: number;
  drain_tier?: AdaptiveDrainTier;
  backoff_active?: boolean;
  skipped_reentry?: boolean;
  task_ids: string[];
}

function makeIdleSummary(
  engine: string,
  opts: { recovered_stale?: number; backoff_active?: boolean; skipped_reentry?: boolean } = {},
): AnalystWorkerSummary {
  return {
    engine, dequeued: 0, completed: 0, failed: 0, requeued: 0, rescue_dequeued: 0,
    recovered_stale: opts.recovered_stale ?? 0, concurrency: 0, batch_limit: 0, queued_depth: 0,
    drain_tier: 'idle', backoff_active: opts.backoff_active ?? false,
    skipped_reentry: opts.skipped_reentry ?? false, task_ids: [],
  };
}

interface DrainBackoffState {
  remainingBackoffTicks: number;
  backoffUntilMs: number;
}

const BACKOFF_TICKS_ON_429 = 3;
const BACKOFF_WINDOW_MS = 90_000;
const inFlightDbs = new WeakSet<DatabaseSync>();
const backoffStateByDb = new WeakMap<DatabaseSync, DrainBackoffState>();

export function resetAnalystWorkerStateForTest(intelDb: DatabaseSync): void {
  inFlightDbs.delete(intelDb);
  backoffStateByDb.delete(intelDb);
}

export function computeAdaptiveAnalystDrainPlan(
  queuedCount: number,
  backoffActive = false,
): AdaptiveDrainPlan {
  const q = Math.max(0, Math.floor(Number(queuedCount) || 0));
  if (q === 0) return { tier: 'idle', maxPerTick: 0, concurrency: 0, backoffActive };
  if (q >= 100) return { tier: 'backlog', maxPerTick: 10, concurrency: backoffActive ? 2 : 4, backoffActive };
  if (q >= 20) return { tier: 'busy', maxPerTick: 6, concurrency: backoffActive ? 2 : 3, backoffActive };
  return { tier: 'steady', maxPerTick: 4, concurrency: 2, backoffActive };
}

const SQL_RETRY_DUE_CLAUSE = `
  AND (
    COALESCE(payload_json, '') = ''
    OR NOT json_valid(payload_json)
    OR COALESCE(json_extract(payload_json, '$.retry_after'), '') = ''
    OR json_extract(payload_json, '$.retry_after') <= ?
  )
`;

export async function runAnalystTaskWorkerOnce(deps: AnalystWorkerDeps): Promise<AnalystWorkerSummary> {
  if (inFlightDbs.has(deps.intelDb)) {
    return makeIdleSummary(deps.brain.engineName, { skipped_reentry: true });
  }

  inFlightDbs.add(deps.intelDb);
  try {
    const nowFn = deps.nowFn ?? (() => Date.now());
    const nowMs = nowFn();

    // Auto-recycle zombie 'running' analyst tasks left behind by prior restarts (>10m old)
    const staleCutoffIso = new Date(nowMs - 10 * 60_000).toISOString();
    let recoveredStale = 0;
    try {
      const rec = deps.intelDb.prepare(
        `UPDATE agent_tasks SET status = 'queued', started_at = ''
         WHERE status = 'running' AND assigned_role = 'analyst' AND (started_at = '' OR started_at < ?)`,
      ).run(staleCutoffIso);
      recoveredStale = Number(rec.changes || 0);
    } catch { recoveredStale = 0; }

    const queuedRow = deps.intelDb
      .prepare(`SELECT COUNT(*) AS c FROM agent_tasks WHERE status = 'queued' AND assigned_role = 'analyst'`)
      .get() as { c?: number } | undefined;
    const queuedDepth = Number(queuedRow?.c || 0);

    const backoffState = backoffStateByDb.get(deps.intelDb);
    const backoffActive = Boolean(
      backoffState && backoffState.remainingBackoffTicks > 0 && nowMs < backoffState.backoffUntilMs,
    );
    if (backoffState && !backoffActive) backoffStateByDb.delete(deps.intelDb);

    const plan = computeAdaptiveAnalystDrainPlan(queuedDepth, backoffActive);
    if (queuedDepth === 0) {
      return makeIdleSummary(deps.brain.engineName, { recovered_stale: recoveredStale, backoff_active: backoffActive });
    }

    const limit = Math.max(1, Math.min(10, deps.maxPerTick ?? plan.maxPerTick));
    const desiredConcurrency = deps.concurrency ?? (backoffActive ? 2 : plan.concurrency);
    const concurrency = Math.max(1, Math.min(6, Math.min(desiredConcurrency, limit)));
    const nowIso = new Date(nowMs).toISOString();

    const isRetryDue = (row: QueuedAnalystTaskRow): boolean => {
      const retryAfter = String(safeParseObject(row.payload_json).retry_after || '').trim();
      return !retryAfter || retryAfter <= nowIso;
    };

    const rows: QueuedAnalystTaskRow[] = [];
    const selectedIds = new Set<string>();

    const envRescueSlotsRaw = Number(process.env.ANALYST_WORKER_RESCUE_SLOTS);
    const configuredRescueSlots =
      deps.rescueMinSlots ??
      (Number.isFinite(envRescueSlotsRaw) && envRescueSlotsRaw >= 0
        ? Math.floor(envRescueSlotsRaw)
        : ANALYST_WORKER_DEFAULTS.rescueMinSlots);
    const rescueSlots = limit > 1 ? Math.max(0, Math.min(limit - 1, configuredRescueSlots)) : 0;

    const selectLane = (extraWhere: string, cap: number, maxPick: number): void => {
      if (rows.length >= maxPick) return;
      let candidates: QueuedAnalystTaskRow[];
      try {
        candidates = deps.intelDb.prepare(
          `SELECT id, task_type, assigned_role, target_handle, chain_slug, priority, max_steps, timeout_ms, payload_json, created_at
           FROM agent_tasks
           WHERE status = 'queued' AND assigned_role = 'analyst' ${extraWhere} ${SQL_RETRY_DUE_CLAUSE}
           ORDER BY priority DESC, created_at ASC LIMIT ?`,
        ).all(nowIso, cap) as unknown as QueuedAnalystTaskRow[];
      } catch {
        candidates = deps.intelDb.prepare(
          `SELECT id, task_type, assigned_role, target_handle, chain_slug, priority, max_steps, timeout_ms, payload_json, created_at
           FROM agent_tasks WHERE status = 'queued' AND assigned_role = 'analyst' ${extraWhere}
           ORDER BY priority DESC, created_at ASC LIMIT ?`,
        ).all(cap) as unknown as QueuedAnalystTaskRow[];
      }
      for (const r of candidates) {
        if (rows.length >= maxPick) break;
        if (selectedIds.has(r.id) || !isRetryDue(r)) continue;
        selectedIds.add(r.id);
        rows.push(r);
      }
    };

    if (rescueSlots > 0) selectLane(`AND task_type = 'pending_stale_rescue'`, Math.max(rescueSlots * 4, 12), rescueSlots);
    const highSlots = limit > 1 ? Math.max(1, limit - 1) : 1;
    selectLane(`AND priority >= 75`, Math.max(highSlots * 4, 20), highSlots);
    selectLane('', Math.max(limit * 5, 25), limit);
    if (rows.length > 0) await yieldToEventLoop();

    const summary: AnalystWorkerSummary = {
      engine: deps.brain.engineName, dequeued: 0, completed: 0, failed: 0, requeued: 0,
      rescue_dequeued: 0, recovered_stale: recoveredStale, concurrency, batch_limit: limit,
      queued_depth: queuedDepth, drain_tier: plan.tier, backoff_active: backoffActive,
      skipped_reentry: false, task_ids: [],
    };

    const claimedRows: Array<{ row: QueuedAnalystTaskRow; startedAt: string }> = [];
    for (const row of rows) {
      const startedAt = new Date(nowFn()).toISOString();
      const claimed = deps.intelDb
        .prepare(`UPDATE agent_tasks SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'`)
        .run(startedAt, row.id);
      if (Number(claimed.changes || 0) === 0) continue;
      summary.dequeued += 1;
      if (row.task_type === 'pending_stale_rescue') summary.rescue_dequeued = (summary.rescue_dequeued ?? 0) + 1;
      summary.task_ids.push(row.id);
      claimedRows.push({ row, startedAt });
    }

    let hitRateLimitOrTimeout = false;

    const processOne = async (row: QueuedAnalystTaskRow, startedAt: string): Promise<void> => {
      await yieldToEventLoop();
      const parsedPayload = safeParseObject(row.payload_json);
      const gate = evaluateBackgroundAnalystGate(deps.intelDb, {
        targetHandle: row.target_handle || '',
        taskType: row.task_type || 'analyst_research',
        payload: parsedPayload,
        nowMs: nowFn(),
      });
      if (!gate.allow) {
        deps.intelDb
          .prepare(`UPDATE agent_tasks SET status = 'cancelled', error_text = ?, finished_at = ? WHERE id = ?`)
          .run(`gated:${gate.reason}`, new Date(nowFn()).toISOString(), row.id);
        return;
      }
      const maxAllowedSteps = row.task_type === 'research_now' ? 20 : 4;
      const taskRecord: AgentTaskRecord = {
        id: row.id,
        taskType: row.task_type || 'analyst_research',
        assignedRole: 'analyst',
        ...(row.target_handle ? { targetHandle: row.target_handle } : {}),
        ...(row.chain_slug ? { chainSlug: row.chain_slug } : {}),
        priority: Math.max(1, Math.min(100, Number(row.priority) || 50)),
        maxSteps: Math.max(1, Math.min(maxAllowedSteps, Number(row.max_steps) || AGENT_STEP_BUDGETS.analyst_deep.maxSteps)),
        timeoutMs: Math.max(1000, Math.min(300_000, Number(row.timeout_ms) || AGENT_STEP_BUDGETS.analyst_deep.timeoutMs)),
        payload: parsedPayload,
        createdAt: row.created_at || startedAt,
      };

      const recordFailure = async (rawErr: unknown, isUnresolvedPending = false) => {
        const res = await handleAnalystTaskFailureOrPending({
          intelDb: deps.intelDb, bossNotifier: deps.bossNotifier, row, parsedPayload, rawErr, nowFn, isUnresolvedPending,
        });
        if (res.hitRateLimitOrTimeout) hitRateLimitOrTimeout = true;
        if (res.outcome === 'requeued') summary.requeued = (summary.requeued ?? 0) + 1;
        else summary.failed += 1;
      };

      try {
        const decision = await deps.brain.runAnalystTask(taskRecord);
        if (String(decision.grade || '').trim().toUpperCase() === 'PENDING') {
          await recordFailure(new Error(`analyst_unresolved_pending:@${row.target_handle || 'unknown'}`), true);
          return;
        }
        const finishedAt = new Date(nowFn()).toISOString();
        deps.intelDb
          .prepare(`UPDATE agent_tasks SET status = 'completed', steps_used = ?, result_json = ?, error_text = '', finished_at = ? WHERE id = ?`)
          .run(decision.stepsUsed, JSON.stringify(decision), finishedAt, row.id);
        if (row.target_handle) {
          try {
            deps.intelDb
              .prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE status = 'open' AND category = 'analyst_task_failed' AND LOWER(project_handle) = LOWER(?)`)
              .run(finishedAt, row.target_handle);
          } catch { /* ignore minimal schema */ }
          healFallbackSignalsAfterFastDeepCheck(deps.intelDb, row, parsedPayload, decision, finishedAt);
        }
        summary.completed += 1;
        maybeTriggerDeepDetectiveAfterAnalyst(deps.intelDb, row.target_handle, nowFn);
      } catch (err) {
        await recordFailure(err);
      }
    };

    let cursor = 0;
    const workerCount = Math.min(concurrency, claimedRows.length);
    await Promise.allSettled(
      Array.from({ length: workerCount }, async () => {
        while (cursor < claimedRows.length) {
          const idx = cursor++;
          const item = claimedRows[idx];
          if (item) await processOne(item.row, item.startedAt);
        }
      }),
    );

    if (hitRateLimitOrTimeout) {
      backoffStateByDb.set(deps.intelDb, { remainingBackoffTicks: BACKOFF_TICKS_ON_429, backoffUntilMs: nowFn() + BACKOFF_WINDOW_MS });
    } else if (backoffActive && backoffState) {
      const nextRemaining = backoffState.remainingBackoffTicks - 1;
      if (nextRemaining <= 0) backoffStateByDb.delete(deps.intelDb);
      else backoffStateByDb.set(deps.intelDb, { remainingBackoffTicks: nextRemaining, backoffUntilMs: backoffState.backoffUntilMs });
    }

    return summary;
  } finally {
    inFlightDbs.delete(deps.intelDb);
  }
}
