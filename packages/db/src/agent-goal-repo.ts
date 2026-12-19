/**
 * Wave 7 Autonomous Goal Queue Repository (`agent_goals`).
 * Supports idempotent scheduling via `dedup_key`, atomic transactional claiming
 * (`claimDueGoals`), bounded retry rescheduling, completion, failure, and stats.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './connection.js';

export type AgentGoalType =
  | 'teaser_followup'
  | 'retranslate_retry'
  | 'grade_b_wake'
  | 'proactive_hunt'
  | 'outcome_review'
  | 'owner_request';

export type AgentGoalStatus = 'scheduled' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface AgentGoalRecord {
  id: string;
  dedup_key: string;
  goal_type: AgentGoalType;
  target_handle: string;
  target_ref_id: string;
  status: AgentGoalStatus;
  priority: number;
  attempts: number;
  max_attempts: number;
  scheduled_for: string;
  payload_json: string;
  payload: Record<string, unknown>;
  result_json: string;
  result: Record<string, unknown>;
  last_error: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface ScheduleGoalInput {
  id?: string;
  dedupKey: string;
  goalType: AgentGoalType;
  targetHandle?: string;
  targetRefId?: string;
  priority?: number;
  maxAttempts?: number;
  scheduledFor?: string;
  payload?: Record<string, unknown>;
  createdBy?: string;
  rescheduleIfTerminal?: boolean;
  nowIso?: string;
}

export interface AgentGoalStats {
  total: number;
  scheduled: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  byType: Record<string, number>;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

function cleanHandle(raw?: string): string {
  return String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
}

function mapGoalRow(row: Record<string, unknown>): AgentGoalRecord {
  const payloadJson = String(row.payload_json || '{}');
  const resultJson = String(row.result_json || '{}');
  return {
    id: String(row.id),
    dedup_key: String(row.dedup_key),
    goal_type: String(row.goal_type) as AgentGoalType,
    target_handle: String(row.target_handle || ''),
    target_ref_id: String(row.target_ref_id || ''),
    status: String(row.status) as AgentGoalStatus,
    priority: Number(row.priority ?? 50),
    attempts: Number(row.attempts ?? 0),
    max_attempts: Number(row.max_attempts ?? 3),
    scheduled_for: String(row.scheduled_for || ''),
    payload_json: payloadJson,
    payload: parseJson<Record<string, unknown>>(payloadJson, {}),
    result_json: resultJson,
    result: parseJson<Record<string, unknown>>(resultJson, {}),
    last_error: String(row.last_error || ''),
    created_by: String(row.created_by || 'system'),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export class AgentGoalRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  getById(id: string): AgentGoalRecord | null {
    const row = this.db.prepare('SELECT * FROM agent_goals WHERE id = ?').get(id) as Record<string, unknown> | undefined;
    return row ? mapGoalRow(row) : null;
  }

  getByDedupKey(dedupKey: string): AgentGoalRecord | null {
    const row = this.db.prepare('SELECT * FROM agent_goals WHERE dedup_key = ?').get(dedupKey) as Record<string, unknown> | undefined;
    return row ? mapGoalRow(row) : null;
  }

  scheduleGoal(input: ScheduleGoalInput): { goal: AgentGoalRecord; created: boolean } {
    const dedupKey = String(input.dedupKey ?? '').trim();
    if (!dedupKey) throw new Error('Agent goal dedupKey is required');
    const nowIso = input.nowIso || new Date().toISOString();
    const scheduledFor = input.scheduledFor || nowIso;
    const priority = Math.max(1, Math.min(100, Math.round(Number(input.priority ?? 50))));
    const maxAttempts = Math.max(1, Math.min(20, Math.round(Number(input.maxAttempts ?? 3))));

    return withTransaction(this.db, () => {
      const existing = this.getByDedupKey(dedupKey);
      if (existing) {
        const isTerminal = existing.status === 'completed' || existing.status === 'failed' || existing.status === 'cancelled';
        if (input.rescheduleIfTerminal && isTerminal) {
          this.db
            .prepare(
              `UPDATE agent_goals
               SET status = 'scheduled', priority = ?, attempts = 0, max_attempts = ?,
                   scheduled_for = ?, payload_json = ?, last_error = '', updated_at = ?
               WHERE id = ?`,
            )
            .run(priority, maxAttempts, scheduledFor, JSON.stringify(input.payload ?? existing.payload), nowIso, existing.id);
          return { goal: this.getById(existing.id)!, created: false };
        }
        return { goal: existing, created: false };
      }

      const id = input.id?.trim() || `goal_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      this.db
        .prepare(
          `INSERT INTO agent_goals (
            id, dedup_key, goal_type, target_handle, target_ref_id,
            status, priority, attempts, max_attempts, scheduled_for,
            payload_json, result_json, last_error, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'scheduled', ?, 0, ?, ?, ?, '{}', '', ?, ?, ?)`,
        )
        .run(
          id,
          dedupKey,
          input.goalType,
          cleanHandle(input.targetHandle),
          String(input.targetRefId || '').trim(),
          priority,
          maxAttempts,
          scheduledFor,
          JSON.stringify(input.payload ?? {}),
          String(input.createdBy || 'system').trim(),
          nowIso,
          nowIso,
        );
      return { goal: this.getById(id)!, created: true };
    });
  }

  /**
   * Atomically claims up to `limit` due scheduled goals (`scheduled_for <= nowIso`),
   * transitioning them to `running` and incrementing `attempts`.
   */
  claimDueGoals(nowIso: string = new Date().toISOString(), limit = 10): AgentGoalRecord[] {
    const safeLimit = Math.min(100, Math.max(1, limit));
    return withTransaction(this.db, () => {
      const dueRows = this.db
        .prepare(
          `SELECT id FROM agent_goals
           WHERE status = 'scheduled'
             AND scheduled_for <= ?
             AND attempts < max_attempts
           ORDER BY priority DESC, scheduled_for ASC, created_at ASC
           LIMIT ?`,
        )
        .all(nowIso, safeLimit) as Array<{ id: string }>;

      if (dueRows.length === 0) return [];

      const markRunning = this.db.prepare(
        `UPDATE agent_goals
         SET status = 'running', attempts = attempts + 1, updated_at = ?
         WHERE id = ? AND status = 'scheduled'`,
      );

      const claimed: AgentGoalRecord[] = [];
      for (const { id } of dueRows) {
        const res = markRunning.run(nowIso, id);
        if (Number(res.changes) === 1) {
          const rec = this.getById(id);
          if (rec) claimed.push(rec);
        }
      }
      return claimed;
    });
  }

  /**
   * Reschedules a goal for retry at `nextScheduledFor`. If `attempts >= max_attempts`
   * (and `!opts.force`), transitions the goal cleanly to `failed` to prevent infinite loops.
   */
  rescheduleGoal(
    id: string,
    nextScheduledFor: string,
    err = '',
    opts: { force?: boolean; nowIso?: string } = {},
  ): AgentGoalRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const nowIso = opts.nowIso || new Date().toISOString();
    const exhausted = !opts.force && existing.attempts >= existing.max_attempts;
    const nextStatus: AgentGoalStatus = exhausted ? 'failed' : 'scheduled';
    this.db
      .prepare(
        `UPDATE agent_goals
         SET status = ?, scheduled_for = ?, last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(nextStatus, nextScheduledFor, String(err || ''), nowIso, id);
    return this.getById(id);
  }

  completeGoal(
    id: string,
    result: Record<string, unknown> = {},
    nowIso = new Date().toISOString(),
  ): AgentGoalRecord | null {
    const res = this.db
      .prepare(
        `UPDATE agent_goals
         SET status = 'completed', result_json = ?, last_error = '', updated_at = ?
         WHERE id = ?`,
      )
      .run(JSON.stringify(result), nowIso, id);
    return Number(res.changes) > 0 ? this.getById(id) : null;
  }

  failGoal(id: string, err: string, nowIso = new Date().toISOString()): AgentGoalRecord | null {
    const res = this.db
      .prepare(
        `UPDATE agent_goals
         SET status = 'failed', last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(String(err || 'unknown_error'), nowIso, id);
    return Number(res.changes) > 0 ? this.getById(id) : null;
  }

  cancelGoal(id: string, reason = '', nowIso = new Date().toISOString()): AgentGoalRecord | null {
    const res = this.db
      .prepare(
        `UPDATE agent_goals
         SET status = 'cancelled', last_error = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(String(reason || ''), nowIso, id);
    return Number(res.changes) > 0 ? this.getById(id) : null;
  }

  listRecentGoals(
    limit = 50,
    opts: { status?: AgentGoalStatus; goalType?: AgentGoalType; targetHandle?: string } = {},
  ): AgentGoalRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.status) {
      clauses.push('status = ?');
      params.push(opts.status);
    }
    if (opts.goalType) {
      clauses.push('goal_type = ?');
      params.push(opts.goalType);
    }
    if (opts.targetHandle) {
      clauses.push('target_handle = ?');
      params.push(cleanHandle(opts.targetHandle));
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(Math.min(200, Math.max(1, limit)));
    const rows = this.db
      .prepare(`SELECT * FROM agent_goals ${whereSql} ORDER BY updated_at DESC, created_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapGoalRow);
  }

  getStats(): AgentGoalStats {
    const statusRows = this.db
      .prepare('SELECT status, COUNT(*) AS cnt FROM agent_goals GROUP BY status')
      .all() as Array<{ status: string; cnt: number }>;
    const typeRows = this.db
      .prepare('SELECT goal_type, COUNT(*) AS cnt FROM agent_goals GROUP BY goal_type')
      .all() as Array<{ goal_type: string; cnt: number }>;

    const counts: Record<string, number> = {};
    let total = 0;
    for (const r of statusRows) {
      const c = Number(r.cnt || 0);
      counts[r.status] = c;
      total += c;
    }
    const byType: Record<string, number> = {};
    for (const r of typeRows) {
      byType[r.goal_type] = Number(r.cnt || 0);
    }

    return {
      total,
      scheduled: counts.scheduled || 0,
      running: counts.running || 0,
      completed: counts.completed || 0,
      failed: counts.failed || 0,
      cancelled: counts.cancelled || 0,
      byType,
    };
  }
}
