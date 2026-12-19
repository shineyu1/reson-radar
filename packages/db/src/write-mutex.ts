/**
 * Per-Entity Serialized Write Mutex + Optimistic Lock (`version`) Repository for `project_memory`.
 * Defends Red-Team D2: deep analysis finishing slowly can NEVER clobber a breaking fast-lane update.
 */

import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from './connection.js';
import { upsertFtsDocument } from './fts.js';

export class OptimisticLockError extends Error {
  readonly code = 'OPTIMISTIC_LOCK_CONFLICT';
  readonly entityKey: string;
  readonly expectedVersion: number;
  readonly actualVersion: number;

  constructor(entityKey: string, expectedVersion: number, actualVersion: number) {
    super(
      `Optimistic lock conflict on "${entityKey}": expected version=${expectedVersion}, actual version=${actualVersion}`,
    );
    this.name = 'OptimisticLockError';
    this.entityKey = entityKey;
    this.expectedVersion = expectedVersion;
    this.actualVersion = actualVersion;
  }
}

export class PerEntityWriteMutex {
  private readonly queues = new Map<string, Promise<unknown>>();

  async withLock<T>(entityKey: string, task: () => Promise<T> | T): Promise<T> {
    const key = entityKey.trim().toLowerCase();
    const prev = this.queues.get(key) ?? Promise.resolve();
    let releaseCurrent!: () => void;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const tail = prev.then(() => current);
    this.queues.set(key, tail);

    await prev;
    try {
      return await task();
    } finally {
      releaseCurrent();
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    }
  }

  get activeKeyCount(): number {
    return this.queues.size;
  }
}

export interface ProjectMemoryRecord {
  projectHandle: string;
  version: number;
  summaryZh: string;
  summaryEn: string;
  livingDoc: Record<string, unknown>;
  diffHistory: Array<Record<string, unknown>>;
  provenance: Record<string, unknown>;
  evidenceRefs: Array<Record<string, unknown>>;
  updatedByAgent: string;
  updatedAt: string;
}

export interface MemoryPatchInput {
  summaryZh?: string;
  summaryEn?: string;
  livingDocPatch?: Record<string, unknown>;
  provenancePatch?: Record<string, unknown>;
  evidenceRefs?: Array<Record<string, unknown>>;
  updatedByAgent: string;
  changeNote?: string;
  chainSlug?: string;
  nowIso?: string;
}

function safeJsonParse<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

export class IntelMemoryRepository {
  private readonly db: DatabaseSync;
  readonly mutex: PerEntityWriteMutex;

  constructor(intelDb: DatabaseSync, mutex = new PerEntityWriteMutex()) {
    this.db = intelDb;
    this.mutex = mutex;
  }

  getProjectMemory(projectHandle: string): ProjectMemoryRecord | null {
    const handle = projectHandle.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT * FROM project_memory WHERE project_handle = ?')
      .get(handle) as Record<string, unknown> | undefined;
    if (!row) return null;
    return {
      projectHandle: String(row.project_handle),
      version: Number(row.version),
      summaryZh: String(row.summary_zh || ''),
      summaryEn: String(row.summary_en || ''),
      livingDoc: safeJsonParse<Record<string, unknown>>(row.living_doc_json, {}),
      diffHistory: safeJsonParse<Array<Record<string, unknown>>>(row.diff_history_json, []),
      provenance: safeJsonParse<Record<string, unknown>>(row.provenance_json, {}),
      evidenceRefs: safeJsonParse<Array<Record<string, unknown>>>(row.evidence_refs_json, []),
      updatedByAgent: String(row.updated_by_agent || 'system'),
      updatedAt: String(row.updated_at || ''),
    };
  }

  /**
   * Internal unlocked transaction write (must ONLY be called inside `this.mutex.withLock`).
   */
  private writeLocked(
    handle: string,
    expectedVersion: number,
    patch: MemoryPatchInput,
  ): ProjectMemoryRecord {
    return withTransaction(this.db, () => {
      const current = this.getProjectMemory(handle);
      const actualVersion = current?.version ?? 0;

      if (actualVersion !== expectedVersion) {
        throw new OptimisticLockError(handle, expectedVersion, actualVersion);
      }

      const nowIso = patch.nowIso || new Date().toISOString();
      const nextVersion = actualVersion + 1;
      const mergedLivingDoc = {
        ...(current?.livingDoc ?? {}),
        ...(patch.livingDocPatch ?? {}),
      };
      const mergedProvenance = {
        ...(current?.provenance ?? {}),
        ...(patch.provenancePatch ?? {}),
        lastAgent: patch.updatedByAgent,
        lastUpdatedAt: nowIso,
      };
      const existingRefs = current?.evidenceRefs ?? [];
      const mergedEvidence = patch.evidenceRefs
        ? [...existingRefs, ...patch.evidenceRefs].slice(-50)
        : existingRefs;
      const diffEntry = {
        version: nextVersion,
        agent: patch.updatedByAgent,
        at: nowIso,
        note: patch.changeNote || 'memory_update',
        changedKeys: Object.keys(patch.livingDocPatch ?? {}),
      };
      const nextHistory = [...(current?.diffHistory ?? []), diffEntry].slice(-40);
      const nextSummaryZh = patch.summaryZh ?? current?.summaryZh ?? '';
      const nextSummaryEn = patch.summaryEn ?? current?.summaryEn ?? '';

      if (!current) {
        this.db
          .prepare(
            `INSERT INTO project_memory (
              project_handle, version, summary_zh, summary_en,
              living_doc_json, diff_history_json, provenance_json, evidence_refs_json,
              updated_by_agent, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            handle,
            nextVersion,
            nextSummaryZh,
            nextSummaryEn,
            JSON.stringify(mergedLivingDoc),
            JSON.stringify(nextHistory),
            JSON.stringify(mergedProvenance),
            JSON.stringify(mergedEvidence),
            patch.updatedByAgent,
            nowIso,
          );
      } else {
        const result = this.db
          .prepare(
            `UPDATE project_memory
             SET version = ?,
                 summary_zh = ?,
                 summary_en = ?,
                 living_doc_json = ?,
                 diff_history_json = ?,
                 provenance_json = ?,
                 evidence_refs_json = ?,
                 updated_by_agent = ?,
                 updated_at = ?
             WHERE project_handle = ? AND version = ?`,
          )
          .run(
            nextVersion,
            nextSummaryZh,
            nextSummaryEn,
            JSON.stringify(mergedLivingDoc),
            JSON.stringify(nextHistory),
            JSON.stringify(mergedProvenance),
            JSON.stringify(mergedEvidence),
            patch.updatedByAgent,
            nowIso,
            handle,
            expectedVersion,
          );

        if (result.changes !== 1) {
          throw new OptimisticLockError(handle, expectedVersion, actualVersion);
        }
      }

      upsertFtsDocument(this.db, {
        docId: `memory:${handle}`,
        docType: 'memory',
        projectHandle: handle,
        chainSlug: patch.chainSlug || '',
        title: `${handle} memory v${nextVersion}`,
        body: `${nextSummaryZh}\n${nextSummaryEn}\n${JSON.stringify(mergedLivingDoc)}`,
      });

      return {
        projectHandle: handle,
        version: nextVersion,
        summaryZh: nextSummaryZh,
        summaryEn: nextSummaryEn,
        livingDoc: mergedLivingDoc,
        diffHistory: nextHistory,
        provenance: mergedProvenance,
        evidenceRefs: mergedEvidence,
        updatedByAgent: patch.updatedByAgent,
        updatedAt: nowIso,
      };
    });
  }

  /**
   * Strict optimistic lock write: rejects with OptimisticLockError if `expectedVersion` does not match DB.
   * For initial creation pass `expectedVersion = 0`.
   */
  async writeWithOptimisticLock(
    projectHandle: string,
    expectedVersion: number,
    patch: MemoryPatchInput,
  ): Promise<ProjectMemoryRecord> {
    const handle = projectHandle.trim().toLowerCase();
    return this.mutex.withLock(handle, () => this.writeLocked(handle, expectedVersion, patch));
  }

  /**
   * Conflict-free incremental merge: serializes snapshot read + buildPatch + optimistic DB write
   * atomically inside PerEntityWriteMutex so concurrent fast-lane and analyst writes NEVER drop updates.
   */
  async mergeProjectMemory(
    projectHandle: string,
    buildPatch: (current: ProjectMemoryRecord | null) => MemoryPatchInput,
    maxRetries = 5,
  ): Promise<ProjectMemoryRecord> {
    const handle = projectHandle.trim().toLowerCase();
    return this.mutex.withLock(handle, () => {
      for (let attempt = 1; attempt <= maxRetries; attempt += 1) {
        const snapshot = this.getProjectMemory(handle);
        const expectedVersion = snapshot?.version ?? 0;
        const patch = buildPatch(snapshot);
        try {
          return this.writeLocked(handle, expectedVersion, patch);
        } catch (err) {
          if (err instanceof OptimisticLockError && attempt < maxRetries) {
            continue;
          }
          throw err;
        }
      }
      throw new OptimisticLockError(handle, -1, -1);
    });
  }
}
