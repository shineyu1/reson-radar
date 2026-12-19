/**
 * Wave 13 `project_state_transitions` Repository (`project-transition-repo.ts`, <140 lines).
 * Auditable timeline of project pool promotions/demotions, re-wake triggers, verdict changes,
 * milestone reschedules, stage unlocks, and zombie sinking events in `intel.db`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { formatMaterialUpdateReasonZh, isInternalSystemTransition } from '@reson/core';

export const PROJECT_TRANSITION_TYPES = [
  'pool_promotion',
  'pool_demotion',
  'rewake_triggered',
  'verdict_change',
  'milestone_reschedule',
  'stage_unlock',
  'zombie_sunk',
] as const;

export type ProjectTransitionType = (typeof PROJECT_TRANSITION_TYPES)[number];

export interface ProjectStateTransitionRecord {
  id: number;
  project_handle: string;
  transition_type: ProjectTransitionType;
  from_value: string;
  to_value: string;
  reason_zh: string;
  reason_en: string;
  source_url: string;
  actor: string;
  created_at: string;
}

export interface RecordProjectTransitionInput {
  projectHandle: string;
  transitionType: ProjectTransitionType;
  fromValue?: string;
  toValue?: string;
  reasonZh?: string;
  reasonEn?: string;
  sourceUrl?: string;
  actor?: string;
  createdAt?: string;
}

const VALID_TYPES = new Set<string>(PROJECT_TRANSITION_TYPES);

function cleanHandle(raw: string): string {
  const clean = String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!clean) throw new Error('projectHandle is required for project_state_transitions');
  return clean;
}

function mapTransitionRow(row: Record<string, unknown>): ProjectStateTransitionRecord {
  return {
    id: Number(row.id),
    project_handle: String(row.project_handle),
    transition_type: String(row.transition_type) as ProjectTransitionType,
    from_value: String(row.from_value || ''),
    to_value: String(row.to_value || ''),
    reason_zh: String(row.reason_zh || ''),
    reason_en: String(row.reason_en || ''),
    source_url: String(row.source_url || ''),
    actor: String(row.actor || 'system'),
    created_at: String(row.created_at || ''),
  };
}

export class ProjectTransitionRepository {
  constructor(private readonly db: DatabaseSync) {}

  record(input: RecordProjectTransitionInput): ProjectStateTransitionRecord {
    const handle = cleanHandle(input.projectHandle);
    if (!VALID_TYPES.has(input.transitionType)) {
      throw new Error(`Invalid transitionType "${String(input.transitionType)}"`);
    }
    const createdAt = input.createdAt || new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO project_state_transitions (
          project_handle, transition_type, from_value, to_value,
          reason_zh, reason_en, source_url, actor, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        handle,
        input.transitionType,
        String(input.fromValue ?? '').trim(),
        String(input.toValue ?? '').trim(),
        String(input.reasonZh ?? '').trim(),
        String(input.reasonEn ?? '').trim(),
        String(input.sourceUrl ?? '').trim(),
        String(input.actor ?? 'system').trim() || 'system',
        createdAt,
      );
    const id = Number(res.lastInsertRowid);
    const actorClean = String(input.actor ?? 'system').trim() || 'system';
    const rawReasonZh = String(input.reasonZh ?? '').trim();
    if (
      !isInternalSystemTransition(actorClean, rawReasonZh) &&
      (input.transitionType === 'pool_promotion' ||
        input.transitionType === 'rewake_triggered' ||
        input.transitionType === 'verdict_change' ||
        input.transitionType === 'milestone_reschedule' ||
        input.transitionType === 'stage_unlock')
    ) {
      const defaultReason =
        input.transitionType === 'milestone_reschedule'
          ? '新增/更新参与窗口'
          : input.transitionType === 'pool_promotion'
            ? '晋级高优精选池'
            : input.transitionType === 'verdict_change'
              ? '评级跃迁/研判更新'
              : '阶段跃升/重新唤醒';
      const reasonZh = formatMaterialUpdateReasonZh(rawReasonZh || defaultReason, 40, defaultReason);
      try {
        this.db.prepare(
          `UPDATE projects
           SET last_material_update_at = ?, material_update_reason_zh = ?
           WHERE LOWER(handle) = ? AND COALESCE(last_material_update_at, '') < ?`,
        ).run(createdAt, reasonZh, handle, createdAt);
      } catch { /* minimal test schema without wave22 columns */ }
    }
    const row = this.db
      .prepare('SELECT * FROM project_state_transitions WHERE id = ? LIMIT 1')
      .get(id) as Record<string, unknown>;
    return mapTransitionRow(row);
  }

  listByProject(handle: string, limit = 50): ProjectStateTransitionRecord[] {
    const clean = cleanHandle(handle);
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM project_state_transitions
         WHERE project_handle = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(clean, safeLimit) as Record<string, unknown>[];
    return rows.map(mapTransitionRow);
  }

  listSince(handle: string, sinceIso: string, limit = 50): ProjectStateTransitionRecord[] {
    const clean = cleanHandle(handle);
    const safeLimit = Math.min(200, Math.max(1, limit));
    const rows = this.db
      .prepare(
        `SELECT * FROM project_state_transitions
         WHERE project_handle = ? AND created_at >= ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(clean, String(sinceIso || ''), safeLimit) as Record<string, unknown>[];
    return rows.map(mapTransitionRow);
  }

  listRecentByTypes(
    types: ReadonlyArray<ProjectTransitionType>,
    sinceIso = '',
    limit = 50,
  ): ProjectStateTransitionRecord[] {
    const valid = types.filter((t) => VALID_TYPES.has(t));
    if (valid.length === 0) return [];
    const safeLimit = Math.min(200, Math.max(1, limit));
    const placeholders = valid.map(() => '?').join(', ');
    const rows = sinceIso
      ? (this.db
          .prepare(
            `SELECT * FROM project_state_transitions
             WHERE transition_type IN (${placeholders}) AND created_at >= ?
             ORDER BY created_at DESC, id DESC
             LIMIT ?`,
          )
          .all(...valid, sinceIso, safeLimit) as Record<string, unknown>[])
      : (this.db
          .prepare(
            `SELECT * FROM project_state_transitions
             WHERE transition_type IN (${placeholders})
             ORDER BY created_at DESC, id DESC
             LIMIT ?`,
          )
          .all(...valid, safeLimit) as Record<string, unknown>[]);
    return rows.map(mapTransitionRow);
  }
}
