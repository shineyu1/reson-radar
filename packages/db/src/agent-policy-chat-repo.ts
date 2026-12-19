/**
 * Wave 7 Policy & Owner Chat Repositories (`agent_policies`, `owner_chat_messages`).
 * Re-exported from `agent-loop-repo.ts` and `packages/db/src/index.ts`.
 */

import type { DatabaseSync } from 'node:sqlite';

export type OwnerChatRole = 'owner' | 'chief';

export interface AgentPolicyRecord {
  key: string;
  value_json: string;
  value: unknown;
  updated_by: string;
  updated_at: string;
}

export interface OwnerChatMessageRecord {
  id: number;
  thread_id: string;
  role: OwnerChatRole;
  content: string;
  actions_json: string;
  actions: Array<Record<string, unknown>>;
  created_at: string;
}

export interface AppendOwnerChatInput {
  threadId?: string;
  role: OwnerChatRole;
  content: string;
  actions?: Array<Record<string, unknown>>;
  nowIso?: string;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

function mapChatRow(row: Record<string, unknown>): OwnerChatMessageRecord {
  const actionsJson = String(row.actions_json || '[]');
  return {
    id: Number(row.id),
    thread_id: String(row.thread_id || 'default'),
    role: String(row.role) as OwnerChatRole,
    content: String(row.content || ''),
    actions_json: actionsJson,
    actions: parseJson<Array<Record<string, unknown>>>(actionsJson, []),
    created_at: String(row.created_at || ''),
  };
}

export class AgentPolicyRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  getPolicy<T>(key: string, fallback: T): T {
    const row = this.db.prepare('SELECT value_json FROM agent_policies WHERE key = ?').get(key) as
      | { value_json?: string }
      | undefined;
    if (!row || row.value_json === undefined) return fallback;
    try {
      return JSON.parse(String(row.value_json)) as T;
    } catch {
      return fallback;
    }
  }

  getPolicyRecord(key: string): AgentPolicyRecord | null {
    const row = this.db.prepare('SELECT * FROM agent_policies WHERE key = ?').get(key) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    const raw = String(row.value_json || 'null');
    return {
      key: String(row.key),
      value_json: raw,
      value: parseJson<unknown>(raw, null),
      updated_by: String(row.updated_by || 'owner'),
      updated_at: String(row.updated_at || ''),
    };
  }

  setPolicy<T>(key: string, value: T, updatedBy = 'owner', nowIso = new Date().toISOString()): AgentPolicyRecord {
    const cleanKey = String(key ?? '').trim();
    if (!cleanKey) throw new Error('Policy key cannot be empty');
    const serialized = JSON.stringify(value);
    this.db
      .prepare(
        `INSERT INTO agent_policies (key, value_json, updated_by, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_by = excluded.updated_by,
           updated_at = excluded.updated_at`,
      )
      .run(cleanKey, serialized, updatedBy, nowIso);
    return this.getPolicyRecord(cleanKey)!;
  }

  listPolicies(): AgentPolicyRecord[] {
    const rows = this.db.prepare('SELECT * FROM agent_policies ORDER BY key ASC').all() as Record<string, unknown>[];
    return rows.map((row) => {
      const raw = String(row.value_json || 'null');
      return {
        key: String(row.key),
        value_json: raw,
        value: parseJson<unknown>(raw, null),
        updated_by: String(row.updated_by || 'owner'),
        updated_at: String(row.updated_at || ''),
      };
    });
  }

  deletePolicy(key: string): boolean {
    const res = this.db.prepare('DELETE FROM agent_policies WHERE key = ?').run(key);
    return Number(res.changes) > 0;
  }
}

export class OwnerChatRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  appendMessage(input: AppendOwnerChatInput): OwnerChatMessageRecord {
    const threadId = String(input.threadId || 'default').trim() || 'default';
    const nowIso = input.nowIso || new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO owner_chat_messages (thread_id, role, content, actions_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(threadId, input.role, String(input.content || ''), JSON.stringify(input.actions ?? []), nowIso);
    const id = Number(res.lastInsertRowid);
    const row = this.db.prepare('SELECT * FROM owner_chat_messages WHERE id = ?').get(id) as Record<string, unknown>;
    return mapChatRow(row);
  }

  listRecentMessages(threadId = 'default', limit = 30): OwnerChatMessageRecord[] {
    const cleanThread = String(threadId || 'default').trim() || 'default';
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM owner_chat_messages
         WHERE thread_id = ?
         ORDER BY id DESC
         LIMIT ?`,
      )
      .all(cleanThread, safeLimit) as Record<string, unknown>[];
    return rows.reverse().map(mapChatRow);
  }
}
