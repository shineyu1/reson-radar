/**
 * Multi-tenant `app.db` repositories with MANDATORY `WHERE user_id = ?` scoping.
 * Eliminates Pitfall #7: NEVER falls back to global project columns for user state.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { ProgressCapsule, UserWorkState } from '@reson/core';
import { withTransaction } from './connection.js';

export const USER_OUTCOME_VERDICTS = ['', 'profit', 'rekt', 'noise'] as const;
export type UserOutcomeVerdict = (typeof USER_OUTCOME_VERDICTS)[number];
const VALID_OUTCOME_VERDICTS = new Set<string>(USER_OUTCOME_VERDICTS);

export type UserInboxAction = 'seen' | 'mute' | 'unread';

export interface UserProjectStateRecord {
  userId: string;
  projectHandle: string;
  workState: UserWorkState;
  progressCapsule: ProgressCapsule;
  userNote: string;
  protectedLock: boolean;
  isRead: boolean;
  stopDdlReminders: boolean;
  lastSeenAlertAt: string;
  lastViewedAt: string;
  lastSeenAt: string;
  mutedAt: string;
  outcomeVerdict: UserOutcomeVerdict;
  outcomeNote: string;
  outcomeUpdatedAt: string;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertUserProjectStateInput {
  workState?: UserWorkState;
  progressCapsule?: ProgressCapsule;
  userNote?: string;
  protectedLock?: boolean;
  isRead?: boolean;
  stopDdlReminders?: boolean;
  lastSeenAlertAt?: string;
  lastViewedAt?: string;
  lastSeenAt?: string;
  mutedAt?: string;
  nowIso?: string;
}

function assertUserId(userId: string): string {
  const clean = String(userId ?? '').trim();
  if (!clean) {
    const err = new Error('Tenant isolation error: userId is required for user_project_states queries');
    (err as Error & { code: string }).code = 'TENANT_USER_ID_REQUIRED';
    throw err;
  }
  return clean;
}

function mapStateRow(row: Record<string, unknown>): UserProjectStateRecord {
  const rawVerdict = String(row.outcome_verdict || '');
  return {
    userId: String(row.user_id),
    projectHandle: String(row.project_handle),
    workState: String(row.work_state) as UserWorkState,
    progressCapsule: String(row.progress_capsule) as ProgressCapsule,
    userNote: String(row.user_note || ''),
    protectedLock: Number(row.protected_lock) === 1,
    isRead: Number(row.is_read) === 1,
    stopDdlReminders: Number(row.stop_ddl_reminders) === 1,
    lastSeenAlertAt: String(row.last_seen_alert_at || ''),
    lastViewedAt: String(row.last_viewed_at || ''),
    lastSeenAt: String(row.last_seen_at || ''),
    mutedAt: String(row.muted_at || ''),
    outcomeVerdict: VALID_OUTCOME_VERDICTS.has(rawVerdict) ? (rawVerdict as UserOutcomeVerdict) : '',
    outcomeNote: String(row.outcome_note || ''),
    outcomeUpdatedAt: String(row.outcome_updated_at || ''),
    version: Number(row.version || 1),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export class UserProjectStateRepository {
  private readonly db: DatabaseSync;

  constructor(appDb: DatabaseSync) {
    this.db = appDb;
  }

  listByUser(userId: string, opts: { workState?: UserWorkState } = {}): UserProjectStateRecord[] {
    const uid = assertUserId(userId);
    if (opts.workState) {
      const rows = this.db
        .prepare(
          `SELECT * FROM user_project_states
           WHERE user_id = ? AND work_state = ?
           ORDER BY updated_at DESC`,
        )
        .all(uid, opts.workState) as Record<string, unknown>[];
      return rows.map(mapStateRow);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM user_project_states
         WHERE user_id = ?
         ORDER BY updated_at DESC`,
      )
      .all(uid) as Record<string, unknown>[];
    return rows.map(mapStateRow);
  }

  getByUserAndHandle(userId: string, projectHandle: string): UserProjectStateRecord | null {
    const uid = assertUserId(userId);
    const handle = projectHandle.trim().toLowerCase();
    const row = this.db
      .prepare(
        `SELECT * FROM user_project_states
         WHERE user_id = ? AND project_handle = ?`,
      )
      .get(uid, handle) as Record<string, unknown> | undefined;
    return row ? mapStateRow(row) : null;
  }

  upsertState(
    userId: string,
    projectHandle: string,
    patch: UpsertUserProjectStateInput,
  ): UserProjectStateRecord {
    const uid = assertUserId(userId);
    const handle = projectHandle.trim().toLowerCase();
    const nowIso = patch.nowIso || new Date().toISOString();
    const existing = this.getByUserAndHandle(uid, handle);

    const nextCapsule: ProgressCapsule = patch.progressCapsule ?? existing?.progressCapsule ?? 'watching';
    // Business rule: marking `claimed` automatically stops DDL reminders.
    const nextStopDdl =
      patch.stopDdlReminders !== undefined
        ? patch.stopDdlReminders
        : nextCapsule === 'claimed'
          ? true
          : (existing?.stopDdlReminders ?? false);

    const nextWorkState: UserWorkState = patch.workState ?? existing?.workState ?? 'tracking';
    const nextNote = patch.userNote ?? existing?.userNote ?? '';
    const nextLock = patch.protectedLock ?? existing?.protectedLock ?? false;
    const nextIsRead = patch.isRead ?? existing?.isRead ?? false;
    const nextAlertAt = patch.lastSeenAlertAt ?? existing?.lastSeenAlertAt ?? '';
    const nextViewedAt = patch.lastViewedAt ?? existing?.lastViewedAt ?? '';
    const nextSeenAt = patch.lastSeenAt !== undefined
      ? patch.lastSeenAt
      : patch.lastViewedAt !== undefined
        ? patch.lastViewedAt
        : (existing?.lastSeenAt ?? '');
    const nextMutedAt = patch.mutedAt ?? existing?.mutedAt ?? '';
    const nextVersion = (existing?.version ?? 0) + 1;

    if (!existing) {
      this.db
        .prepare(
          `INSERT INTO user_project_states (
            user_id, project_handle, work_state, progress_capsule, user_note,
            protected_lock, is_read, stop_ddl_reminders, last_seen_alert_at, last_viewed_at,
            last_seen_at, muted_at, version, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          uid, handle, nextWorkState, nextCapsule, nextNote,
          nextLock ? 1 : 0, nextIsRead ? 1 : 0, nextStopDdl ? 1 : 0,
          nextAlertAt, nextViewedAt, nextSeenAt, nextMutedAt, 1, nowIso, nowIso,
        );
    } else {
      this.db
        .prepare(
          `UPDATE user_project_states
           SET work_state = ?, progress_capsule = ?, user_note = ?, protected_lock = ?,
               is_read = ?, stop_ddl_reminders = ?, last_seen_alert_at = ?, last_viewed_at = ?,
               last_seen_at = ?, muted_at = ?, version = ?, updated_at = ?
           WHERE user_id = ? AND project_handle = ?`,
        )
        .run(
          nextWorkState, nextCapsule, nextNote, nextLock ? 1 : 0,
          nextIsRead ? 1 : 0, nextStopDdl ? 1 : 0, nextAlertAt, nextViewedAt,
          nextSeenAt, nextMutedAt, nextVersion, nowIso, uid, handle,
        );
    }

    return this.getByUserAndHandle(uid, handle)!;
  }

  /** V2.2 Inbox Zero SSOT: unified single-item `seen | mute | unread` state writer without altering `work_state`. */
  setInboxAction(
    userId: string,
    projectHandle: string,
    action: UserInboxAction,
    nowIso = new Date().toISOString(),
  ): UserProjectStateRecord {
    const uid = assertUserId(userId);
    const handle = projectHandle.trim().replace(/^@+/, '').toLowerCase();
    this.runInboxActionStmt(uid, handle, action, nowIso);
    return this.getByUserAndHandle(uid, handle)!;
  }

  /** V2.2 Inbox Zero SSOT: atomic batch `seen | mute | unread` writer without altering `work_state`. */
  setInboxActionBatch(
    userId: string,
    handles: ReadonlyArray<string>,
    action: UserInboxAction,
    nowIso = new Date().toISOString(),
  ): number {
    const uid = assertUserId(userId);
    const unique = Array.from(
      new Set(handles.map((h) => String(h ?? '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean)),
    );
    if (unique.length === 0) return 0;
    return withTransaction(this.db, () => {
      for (const h of unique) this.runInboxActionStmt(uid, h, action, nowIso);
      return unique.length;
    });
  }

  private runInboxActionStmt(uid: string, handle: string, action: UserInboxAction, nowIso: string): void {
    if (action === 'seen') {
      this.db.prepare(
        `INSERT INTO user_project_states (
          user_id, project_handle, work_state, progress_capsule, is_read, last_viewed_at, last_seen_at, muted_at,
          version, created_at, updated_at
        ) VALUES (?, ?, 'inbox', 'watching', 1, ?, ?, '', 1, ?, ?)
        ON CONFLICT(user_id, project_handle) DO UPDATE SET
          is_read = 1, last_viewed_at = excluded.last_viewed_at, last_seen_at = excluded.last_seen_at,
          muted_at = '', version = user_project_states.version + 1, updated_at = excluded.updated_at`,
      ).run(uid, handle, nowIso, nowIso, nowIso, nowIso);
    } else if (action === 'mute') {
      this.db.prepare(
        `INSERT INTO user_project_states (
          user_id, project_handle, work_state, progress_capsule, is_read, last_viewed_at, last_seen_at, muted_at,
          version, created_at, updated_at
        ) VALUES (?, ?, 'inbox', 'watching', 1, '', '', ?, 1, ?, ?)
        ON CONFLICT(user_id, project_handle) DO UPDATE SET
          muted_at = excluded.muted_at, version = user_project_states.version + 1, updated_at = excluded.updated_at`,
      ).run(uid, handle, nowIso, nowIso, nowIso);
    } else {
      this.db.prepare(
        `INSERT INTO user_project_states (
          user_id, project_handle, work_state, progress_capsule, is_read, last_viewed_at, last_seen_at, muted_at,
          version, created_at, updated_at
        ) VALUES (?, ?, 'inbox', 'watching', 0, '', '', '', 1, ?, ?)
        ON CONFLICT(user_id, project_handle) DO UPDATE SET
          is_read = 0, last_viewed_at = '', last_seen_at = '', muted_at = '',
          version = user_project_states.version + 1, updated_at = excluded.updated_at`,
      ).run(uid, handle, nowIso, nowIso);
    }
  }

  /** Marks a project as viewed (`is_read = 1`, `last_viewed_at = last_seen_at = nowIso`, clears `muted_at`). */
  markViewed(userId: string, projectHandle: string, nowIso = new Date().toISOString()): UserProjectStateRecord {
    return this.setInboxAction(userId, projectHandle, 'seen', nowIso);
  }

  /** Marks a batch of handles as seen atomically via unified Inbox Zero SSOT. */
  markReadBatch(userId: string, handles: ReadonlyArray<string>, nowIso = new Date().toISOString()): number {
    return this.setInboxActionBatch(userId, handles, 'seen', nowIso);
  }

  setOutcomeVerdict(
    userId: string,
    projectHandle: string,
    input: { verdict: UserOutcomeVerdict; note?: string; nowIso?: string },
  ): UserProjectStateRecord {
    const uid = assertUserId(userId);
    const handle = projectHandle.trim().replace(/^@+/, '').toLowerCase();
    if (!VALID_OUTCOME_VERDICTS.has(String(input.verdict))) throw new Error(`Invalid outcome verdict: ${String(input.verdict)}`);
    const nowIso = input.nowIso || new Date().toISOString();
    const note = String(input.note ?? '').trim().slice(0, 500);
    if (!this.getByUserAndHandle(uid, handle)) {
      this.db.prepare(
        `INSERT INTO user_project_states (user_id, project_handle, work_state, progress_capsule, outcome_verdict, outcome_note, outcome_updated_at, version, created_at, updated_at)
         VALUES (?, ?, 'inbox', 'watching', ?, ?, ?, 1, ?, ?)`,
      ).run(uid, handle, input.verdict, note, nowIso, nowIso, nowIso);
    } else {
      this.db.prepare(
        `UPDATE user_project_states SET outcome_verdict = ?, outcome_note = ?, outcome_updated_at = ?, version = version + 1, updated_at = ?
         WHERE user_id = ? AND project_handle = ?`,
      ).run(input.verdict, note, nowIso, nowIso, uid, handle);
    }
    return this.getByUserAndHandle(uid, handle)!;
  }

  deleteState(userId: string, projectHandle: string): boolean {
    const uid = assertUserId(userId);
    const handle = projectHandle.trim().toLowerCase();
    const res = this.db
      .prepare('DELETE FROM user_project_states WHERE user_id = ? AND project_handle = ?')
      .run(uid, handle);
    return Number(res.changes) > 0;
  }

  countTrackedByUser(userId: string): number {
    const uid = assertUserId(userId);
    const row = this.db
      .prepare(
        `SELECT COUNT(*) AS cnt FROM user_project_states
         WHERE user_id = ? AND work_state IN ('tracking', 'participated', 'claimable', 'claimed')`,
      )
      .get(uid) as { cnt: number };
    return Number(row.cnt || 0);
  }
}

export interface BossChangeLogInput {
  id: string;
  changeType:
    | 'skill_patch'
    | 'skill_rollback'
    | 'whitelist_update'
    | 'chain_roster_update'
    | 'smart_account_demotion'
    | 'agent_issue_alert';
  targetRef: string;
  actor: string;
  summaryZh: string;
  summaryEn: string;
  diffText?: string;
  beforeSnapshot?: string;
  afterSnapshot?: string;
  versionId?: string;
  feishuNotifiedAt?: string;
  createdAt?: string;
}

export class BossChangeLogRepository {
  private readonly db: DatabaseSync;

  constructor(appDb: DatabaseSync) {
    this.db = appDb;
  }

  record(input: BossChangeLogInput): void {
    const now = input.createdAt || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO boss_change_logs (
          id, change_type, target_ref, actor, summary_zh, summary_en,
          diff_text, before_snapshot, after_snapshot, version_id,
          status, feishu_notified_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?)`,
      )
      .run(
        input.id,
        input.changeType,
        input.targetRef,
        input.actor,
        input.summaryZh,
        input.summaryEn,
        input.diffText || '',
        input.beforeSnapshot || '',
        input.afterSnapshot || '',
        input.versionId || '',
        input.feishuNotifiedAt || '',
        now,
      );
  }

  markRolledBack(id: string, actor: string, nowIso = new Date().toISOString()): boolean {
    const res = this.db
      .prepare(
        `UPDATE boss_change_logs
         SET status = 'rolled_back', rolled_back_at = ?, rolled_back_by = ?
         WHERE id = ?`,
      )
      .run(nowIso, actor, id);
    return Number(res.changes) > 0;
  }

  listRecent(limit = 50): Record<string, unknown>[] {
    return this.db
      .prepare('SELECT * FROM boss_change_logs ORDER BY created_at DESC LIMIT ?')
      .all(Math.min(200, Math.max(1, limit))) as Record<string, unknown>[];
  }
}
