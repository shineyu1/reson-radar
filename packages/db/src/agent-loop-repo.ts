/**
 * Wave 7 Autonomous Agent Loop Repositories:
 * - `OwnerFeedbackRepository` (`owner_feedback`)
 * - `DynamicRuleRepository` (`dynamic_signal_rules`)
 * - Re-exports `AgentPolicyRepository` & `OwnerChatRepository`
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export {
  AgentPolicyRepository,
  OwnerChatRepository,
  type AgentPolicyRecord,
  type AppendOwnerChatInput,
  type OwnerChatMessageRecord,
  type OwnerChatRole,
} from './agent-policy-chat-repo.js';

export type OwnerFeedbackTargetType = 'signal' | 'project' | 'source' | 'chat' | 'proposal';
export type OwnerFeedbackKind = 'good' | 'noise' | 'teaser' | 'instruction' | 'approve' | 'reject' | 'rollback';
export type OwnerFeedbackStatus = 'applied' | 'rolled_back' | 'pending_approval' | 'rejected';
export type DynamicRuleKind = 'noise_pattern' | 'teaser_pattern' | 'actionable_pattern' | 'handle_mute';

export interface OwnerFeedbackRecord {
  id: string;
  target_type: OwnerFeedbackTargetType;
  target_id: string;
  project_handle: string;
  feedback_kind: OwnerFeedbackKind;
  note_text: string;
  attribution_json: string;
  attribution: Record<string, unknown>;
  applied_action_json: string;
  applied_action: Record<string, unknown>;
  rollback_ref: string;
  status: OwnerFeedbackStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateOwnerFeedbackInput {
  id?: string;
  targetType: OwnerFeedbackTargetType;
  targetId?: string;
  projectHandle?: string;
  feedbackKind: OwnerFeedbackKind;
  noteText?: string;
  attribution?: Record<string, unknown>;
  appliedAction?: Record<string, unknown>;
  rollbackRef?: string;
  status?: OwnerFeedbackStatus;
  nowIso?: string;
}

export interface DynamicSignalRuleRecord {
  id: string;
  rule_kind: DynamicRuleKind;
  pattern: string;
  description: string;
  enabled: boolean;
  source_feedback_id: string;
  created_by: string;
  created_at: string;
  updated_at: string;
}

export interface CreateDynamicRuleInput {
  id?: string;
  ruleKind: DynamicRuleKind;
  pattern: string;
  description?: string;
  enabled?: boolean;
  sourceFeedbackId?: string;
  createdBy?: string;
  nowIso?: string;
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

function genId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function mapFeedbackRow(row: Record<string, unknown>): OwnerFeedbackRecord {
  const attributionJson = String(row.attribution_json || '{}');
  const appliedActionJson = String(row.applied_action_json || '{}');
  return {
    id: String(row.id),
    target_type: String(row.target_type) as OwnerFeedbackTargetType,
    target_id: String(row.target_id || ''),
    project_handle: String(row.project_handle || ''),
    feedback_kind: String(row.feedback_kind) as OwnerFeedbackKind,
    note_text: String(row.note_text || ''),
    attribution_json: attributionJson,
    attribution: parseJson<Record<string, unknown>>(attributionJson, {}),
    applied_action_json: appliedActionJson,
    applied_action: parseJson<Record<string, unknown>>(appliedActionJson, {}),
    rollback_ref: String(row.rollback_ref || ''),
    status: String(row.status) as OwnerFeedbackStatus,
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

function mapRuleRow(row: Record<string, unknown>): DynamicSignalRuleRecord {
  return {
    id: String(row.id),
    rule_kind: String(row.rule_kind) as DynamicRuleKind,
    pattern: String(row.pattern || ''),
    description: String(row.description || ''),
    enabled: Number(row.enabled) === 1,
    source_feedback_id: String(row.source_feedback_id || ''),
    created_by: String(row.created_by || 'owner'),
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export class OwnerFeedbackRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  create(input: CreateOwnerFeedbackInput): OwnerFeedbackRecord {
    const id = input.id?.trim() || genId('fb');
    const nowIso = input.nowIso || new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO owner_feedback (
          id, target_type, target_id, project_handle, feedback_kind,
          note_text, attribution_json, applied_action_json, rollback_ref,
          status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.targetType,
        String(input.targetId || '').trim(),
        cleanHandle(input.projectHandle),
        input.feedbackKind,
        String(input.noteText || '').trim(),
        JSON.stringify(input.attribution ?? {}),
        JSON.stringify(input.appliedAction ?? {}),
        String(input.rollbackRef || '').trim(),
        input.status ?? 'applied',
        nowIso,
        nowIso,
      );
    return this.getById(id)!;
  }

  getById(id: string): OwnerFeedbackRecord | null {
    const row = this.db.prepare('SELECT * FROM owner_feedback WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapFeedbackRow(row) : null;
  }

  listRecent(
    limit = 50,
    opts: { status?: OwnerFeedbackStatus; targetType?: OwnerFeedbackTargetType; projectHandle?: string } = {},
  ): OwnerFeedbackRecord[] {
    const clauses: string[] = [];
    const params: Array<string | number> = [];
    if (opts.status) {
      clauses.push('status = ?');
      params.push(opts.status);
    }
    if (opts.targetType) {
      clauses.push('target_type = ?');
      params.push(opts.targetType);
    }
    if (opts.projectHandle) {
      clauses.push('project_handle = ?');
      params.push(cleanHandle(opts.projectHandle));
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    params.push(Math.min(200, Math.max(1, limit)));
    const rows = this.db
      .prepare(`SELECT * FROM owner_feedback ${whereSql} ORDER BY created_at DESC LIMIT ?`)
      .all(...params) as Record<string, unknown>[];
    return rows.map(mapFeedbackRow);
  }

  updateStatus(
    id: string,
    status: OwnerFeedbackStatus,
    opts: { appliedAction?: Record<string, unknown>; rollbackRef?: string; nowIso?: string } = {},
  ): OwnerFeedbackRecord | null {
    const existing = this.getById(id);
    if (!existing) return null;
    const nowIso = opts.nowIso || new Date().toISOString();
    const appliedActionJson =
      opts.appliedAction !== undefined ? JSON.stringify(opts.appliedAction) : existing.applied_action_json;
    const rollbackRef = opts.rollbackRef !== undefined ? opts.rollbackRef : existing.rollback_ref;
    this.db
      .prepare(
        `UPDATE owner_feedback
         SET status = ?, applied_action_json = ?, rollback_ref = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(status, appliedActionJson, rollbackRef, nowIso, id);
    return this.getById(id);
  }

  markRolledBack(id: string, rollbackRef = '', nowIso?: string): OwnerFeedbackRecord | null {
    return this.updateStatus(id, 'rolled_back', { rollbackRef, nowIso });
  }
}

export class DynamicRuleRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  createRule(input: CreateDynamicRuleInput): DynamicSignalRuleRecord {
    const pattern = String(input.pattern ?? '').trim();
    if (!pattern) throw new Error('Dynamic signal rule pattern cannot be empty');
    const id = input.id?.trim() || genId('rule');
    const nowIso = input.nowIso || new Date().toISOString();
    const normalizedPattern = input.ruleKind === 'handle_mute' ? cleanHandle(pattern) : pattern;
    this.db
      .prepare(
        `INSERT INTO dynamic_signal_rules (
          id, rule_kind, pattern, description, enabled,
          source_feedback_id, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.ruleKind,
        normalizedPattern,
        String(input.description || '').trim(),
        input.enabled === false ? 0 : 1,
        String(input.sourceFeedbackId || '').trim(),
        String(input.createdBy || 'owner').trim(),
        nowIso,
        nowIso,
      );
    return this.getById(id)!;
  }

  getById(id: string): DynamicSignalRuleRecord | null {
    const row = this.db.prepare('SELECT * FROM dynamic_signal_rules WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? mapRuleRow(row) : null;
  }

  listActiveRules(ruleKind?: DynamicRuleKind): DynamicSignalRuleRecord[] {
    const rows = ruleKind
      ? (this.db
          .prepare(
            `SELECT * FROM dynamic_signal_rules
             WHERE enabled = 1 AND rule_kind = ?
             ORDER BY created_at DESC`,
          )
          .all(ruleKind) as Record<string, unknown>[])
      : (this.db
          .prepare('SELECT * FROM dynamic_signal_rules WHERE enabled = 1 ORDER BY created_at DESC')
          .all() as Record<string, unknown>[]);
    return rows.map(mapRuleRow);
  }

  listAllRules(limit = 100): DynamicSignalRuleRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM dynamic_signal_rules ORDER BY created_at DESC LIMIT ?')
      .all(Math.min(500, Math.max(1, limit))) as Record<string, unknown>[];
    return rows.map(mapRuleRow);
  }

  setRuleEnabled(id: string, enabled: boolean, nowIso = new Date().toISOString()): DynamicSignalRuleRecord | null {
    const res = this.db
      .prepare('UPDATE dynamic_signal_rules SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, nowIso, id);
    return Number(res.changes) > 0 ? this.getById(id) : null;
  }

  disableRule(id: string, nowIso?: string): DynamicSignalRuleRecord | null {
    return this.setRuleEnabled(id, false, nowIso);
  }

  disableBySourceFeedbackId(feedbackId: string, nowIso = new Date().toISOString()): number {
    const res = this.db
      .prepare('UPDATE dynamic_signal_rules SET enabled = 0, updated_at = ? WHERE source_feedback_id = ?')
      .run(nowIso, feedbackId);
    return Number(res.changes || 0);
  }

  deleteRule(id: string): boolean {
    const res = this.db.prepare('DELETE FROM dynamic_signal_rules WHERE id = ?').run(id);
    return Number(res.changes) > 0;
  }
}
