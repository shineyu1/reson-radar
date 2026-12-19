/**
 * Wave 13 Transition Recorder (`transition-recorder.ts`, <150 lines).
 * Pure state-diff helpers + safe write helper for `intel.db.project_state_transitions`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  ProjectTransitionRepository,
  type ProjectTransitionType,
  type RecordProjectTransitionInput,
} from '@reson/db';

export type { ProjectTransitionType, RecordProjectTransitionInput };

export interface PrevProjectSnapshot { pool_tier?: string | null; grade?: string | null; }

export interface NextProjectSnapshot {
  handle: string;
  pool_tier: string;
  grade: string;
  pool_reason_zh?: string;
  pool_reason_en?: string;
  source_url?: string;
  actor?: string;
  created_at?: string;
}

export interface PrevMilestoneSnapshot {
  stage_key?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  status?: string | null;
  stage_name_zh?: string | null;
}

export interface NextMilestoneSnapshot {
  project_handle: string;
  stage_key: string;
  stage_name_zh: string;
  stage_name_en: string;
  starts_at?: string | null;
  ends_at?: string | null;
  change_note_zh?: string;
  change_note_en?: string;
  source_url?: string;
  actor?: string;
  created_at?: string;
}

const POOL_RANK: Readonly<Record<string, number>> = {
  dropped: 0, archived: 1, parked: 1, observation: 2, tracked: 3, featured: 4,
};

export function recordProjectTransitionSafe(intelDb: DatabaseSync, input: RecordProjectTransitionInput): boolean {
  try {
    new ProjectTransitionRepository(intelDb).record(input);
    return true;
  } catch {
    return false;
  }
}

export function detectProjectTransitions(
  prev: PrevProjectSnapshot | null | undefined,
  next: NextProjectSnapshot
): RecordProjectTransitionInput[] {
  if (!prev) return [];
  const transitions: RecordProjectTransitionInput[] = [];
  const prevTier = String(prev.pool_tier || '').trim().toLowerCase();
  const nextTier = String(next.pool_tier || '').trim().toLowerCase();
  const prevGrade = String(prev.grade || '').trim().toUpperCase();
  const nextGrade = String(next.grade || '').trim().toUpperCase();
  const base = {
    projectHandle: next.handle,
    sourceUrl: next.source_url || '',
    actor: next.actor || 'write_gate',
    createdAt: next.created_at,
  };

  if (prevTier && nextTier && prevTier !== nextTier) {
    const prevRank = POOL_RANK[prevTier] ?? 2;
    const nextRank = POOL_RANK[nextTier] ?? 2;
    if (nextRank > prevRank) {
      transitions.push({
        ...base, transitionType: 'pool_promotion', fromValue: prevTier, toValue: nextTier,
        reasonZh: next.pool_reason_zh || `项目池升级：${prevTier} → ${nextTier}`,
        reasonEn: next.pool_reason_en || `Pool promoted: ${prevTier} -> ${nextTier}`,
      });
    } else if (nextRank < prevRank) {
      transitions.push({
        ...base, transitionType: 'pool_demotion', fromValue: prevTier, toValue: nextTier,
        reasonZh: next.pool_reason_zh || `项目池调整：${prevTier} → ${nextTier}`,
        reasonEn: next.pool_reason_en || `Pool demoted: ${prevTier} -> ${nextTier}`,
      });
    }
  }

  if (prevGrade && nextGrade && prevGrade !== nextGrade) {
    transitions.push({
      ...base, transitionType: 'verdict_change', fromValue: prevGrade, toValue: nextGrade,
      reasonZh: `评级变更：${prevGrade} → ${nextGrade}`,
      reasonEn: `Grade changed: ${prevGrade} -> ${nextGrade}`,
    });
  }
  return transitions;
}

function fmtWindow(startsAt?: string | null, endsAt?: string | null): string {
  const s = String(startsAt || '').trim();
  const e = String(endsAt || '').trim();
  return s && e ? `${s} ~ ${e}` : s || e || 'TBA';
}

const MIN_RESCHEDULE_DELTA_MS = 3_600_000;

export function isMeaningfulTimeChange(prevVal: string, nextVal: string): boolean {
  const p = String(prevVal || '').trim();
  const n = String(nextVal || '').trim();
  if (p === n) return false;
  if (p && n) {
    const pMs = Date.parse(p);
    const nMs = Date.parse(n);
    if (Number.isFinite(pMs) && Number.isFinite(nMs) && Math.abs(nMs - pMs) < MIN_RESCHEDULE_DELTA_MS) {
      return false;
    }
  }
  return true;
}

export function detectMilestoneTransitions(
  prev: PrevMilestoneSnapshot | null | undefined,
  next: NextMilestoneSnapshot
): RecordProjectTransitionInput[] {
  const base = {
    projectHandle: next.project_handle, sourceUrl: next.source_url || '',
    actor: next.actor || 'write_gate', createdAt: next.created_at,
  };
  if (!prev) {
    return [{
      ...base, transitionType: 'stage_unlock', fromValue: '', toValue: next.stage_key,
      reasonZh: `新增活动节点：${next.stage_name_zh}`,
      reasonEn: `New stage unlocked: ${next.stage_name_en || next.stage_key}`,
    }];
  }
  const prevStart = String(prev.starts_at || '').trim(), nextStart = String(next.starts_at || '').trim();
  const prevEnd = String(prev.ends_at || '').trim(), nextEnd = String(next.ends_at || '').trim();
  if (!isMeaningfulTimeChange(prevStart, nextStart) && !isMeaningfulTimeChange(prevEnd, nextEnd)) {
    return [];
  }
  const oldWin = fmtWindow(prevStart, prevEnd), newWin = fmtWindow(nextStart, nextEnd);
  if (oldWin === newWin) return [];
  return [{
    ...base, transitionType: 'milestone_reschedule', fromValue: oldWin, toValue: newWin,
    reasonZh: next.change_note_zh || `时间节点变更（${next.stage_name_zh}）：${oldWin} → ${newWin}`,
    reasonEn: next.change_note_en || `Milestone rescheduled (${next.stage_name_en || next.stage_key}): ${oldWin} -> ${newWin}`,
  }];
}
