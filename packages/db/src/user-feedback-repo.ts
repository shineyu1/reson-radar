/**
 * Wave 13 `app.db` User Feedback & Missed Project Reports Repository (`user-feedback-repo.ts`, <190 lines).
 * Enforces strict `user_id` tenant ownership on user-scoped feedback and missed-project submissions.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const USER_FEEDBACK_KINDS = [
  'useful',
  'not_useful',
  'already_knew',
  'ended_sold_out',
  'ended_expired',
  'ended_rug',
] as const;

export type UserProjectFeedbackKind = (typeof USER_FEEDBACK_KINDS)[number];

export const MISSED_REPORT_STATUSES = ['queued', 'accepted', 'duplicate', 'rejected'] as const;
export type MissedReportStatus = (typeof MISSED_REPORT_STATUSES)[number];

export interface UserProjectFeedbackRecord {
  id: number;
  user_id: string;
  project_handle: string;
  feedback_kind: UserProjectFeedbackKind;
  note: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertUserProjectFeedbackInput {
  userId: string;
  projectHandle: string;
  feedbackKind: UserProjectFeedbackKind;
  note?: string;
  nowIso?: string;
}

export interface UserMissedReportRecord {
  id: string;
  user_id: string;
  handle: string;
  x_url: string;
  category: string;
  note: string;
  status: MissedReportStatus;
  created_at: string;
}

export interface CreateMissedReportInput {
  id?: string;
  userId: string;
  handle: string;
  xUrl?: string;
  category?: string;
  note?: string;
  status?: MissedReportStatus;
  createdAt?: string;
}

const VALID_KINDS = new Set<string>(USER_FEEDBACK_KINDS);
const VALID_STATUSES = new Set<string>(MISSED_REPORT_STATUSES);

function assertUserId(userId: string): string {
  const clean = String(userId ?? '').trim();
  if (!clean) {
    const err = new Error('Tenant isolation error: userId is required for user feedback queries');
    (err as Error & { code: string }).code = 'TENANT_USER_ID_REQUIRED';
    throw err;
  }
  return clean;
}

function cleanHandle(raw: string, field = 'projectHandle'): string {
  const clean = String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!clean) throw new Error(`${field} is required`);
  return clean;
}

function mapFeedbackRow(row: Record<string, unknown>): UserProjectFeedbackRecord {
  return {
    id: Number(row.id),
    user_id: String(row.user_id),
    project_handle: String(row.project_handle),
    feedback_kind: String(row.feedback_kind) as UserProjectFeedbackKind,
    note: String(row.note || ''),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function mapMissedRow(row: Record<string, unknown>): UserMissedReportRecord {
  return {
    id: String(row.id),
    user_id: String(row.user_id),
    handle: String(row.handle),
    x_url: String(row.x_url || ''),
    category: String(row.category || ''),
    note: String(row.note || ''),
    status: String(row.status || 'queued') as MissedReportStatus,
    created_at: String(row.created_at || ''),
  };
}

export class UserFeedbackRepository {
  constructor(private readonly db: DatabaseSync) {}

  upsertFeedback(input: UpsertUserProjectFeedbackInput): UserProjectFeedbackRecord {
    const userId = assertUserId(input.userId);
    const handle = cleanHandle(input.projectHandle, 'projectHandle');
    if (!VALID_KINDS.has(input.feedbackKind)) {
      throw new Error(`Invalid feedbackKind "${String(input.feedbackKind)}"`);
    }
    const nowIso = input.nowIso || new Date().toISOString();
    const note = String(input.note ?? '').trim().slice(0, 500);

    this.db
      .prepare(
        `INSERT INTO user_project_feedback (
          user_id, project_handle, feedback_kind, note, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, project_handle) DO UPDATE SET
          feedback_kind = excluded.feedback_kind,
          note = excluded.note,
          updated_at = excluded.updated_at`,
      )
      .run(userId, handle, input.feedbackKind, note, nowIso, nowIso);

    return this.getFeedback(userId, handle)!;
  }

  getFeedback(userId: string, projectHandle: string): UserProjectFeedbackRecord | null {
    const uid = assertUserId(userId);
    const handle = cleanHandle(projectHandle, 'projectHandle');
    const row = this.db
      .prepare('SELECT * FROM user_project_feedback WHERE user_id = ? AND project_handle = ? LIMIT 1')
      .get(uid, handle) as Record<string, unknown> | undefined;
    return row ? mapFeedbackRow(row) : null;
  }

  countDistinctFeedbackByKind(projectHandle: string, sinceIso = ''): Record<UserProjectFeedbackKind, number> {
    const handle = cleanHandle(projectHandle, 'projectHandle');
    const counts: Record<UserProjectFeedbackKind, number> = {
      useful: 0,
      not_useful: 0,
      already_knew: 0,
      ended_sold_out: 0,
      ended_expired: 0,
      ended_rug: 0,
    };
    const rows = sinceIso
      ? (this.db
          .prepare(
            `SELECT feedback_kind, COUNT(DISTINCT user_id) AS cnt
             FROM user_project_feedback
             WHERE project_handle = ? AND updated_at >= ?
             GROUP BY feedback_kind`,
          )
          .all(handle, sinceIso) as Array<{ feedback_kind: string; cnt: number }>)
      : (this.db
          .prepare(
            `SELECT feedback_kind, COUNT(DISTINCT user_id) AS cnt
             FROM user_project_feedback
             WHERE project_handle = ?
             GROUP BY feedback_kind`,
          )
          .all(handle) as Array<{ feedback_kind: string; cnt: number }>);
    for (const r of rows) {
      if (VALID_KINDS.has(r.feedback_kind)) {
        counts[r.feedback_kind as UserProjectFeedbackKind] = Number(r.cnt || 0);
      }
    }
    return counts;
  }

  createMissedReport(input: CreateMissedReportInput): UserMissedReportRecord {
    const userId = assertUserId(input.userId);
    const handle = cleanHandle(input.handle, 'handle');
    const status: MissedReportStatus = input.status && VALID_STATUSES.has(input.status) ? input.status : 'queued';
    const createdAt = input.createdAt || new Date().toISOString();
    const id = input.id?.trim() || `miss_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;

    this.db
      .prepare(
        `INSERT INTO user_missed_reports (
          id, user_id, handle, x_url, category, note, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        userId,
        handle,
        String(input.xUrl ?? '').trim().slice(0, 300),
        String(input.category ?? '').trim().slice(0, 60),
        String(input.note ?? '').trim().slice(0, 500),
        status,
        createdAt,
      );
    const row = this.db
      .prepare('SELECT * FROM user_missed_reports WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown>;
    return mapMissedRow(row);
  }

  listMissedReports(opts: { userId?: string; status?: MissedReportStatus; limit?: number } = {}): UserMissedReportRecord[] {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 50));
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.userId) {
      clauses.push('user_id = ?');
      params.push(assertUserId(opts.userId));
    }
    if (opts.status && VALID_STATUSES.has(opts.status)) {
      clauses.push('status = ?');
      params.push(opts.status);
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(limit);
    const rows = this.db
      .prepare(`SELECT * FROM user_missed_reports ${whereSql} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapMissedRow);
  }
}
