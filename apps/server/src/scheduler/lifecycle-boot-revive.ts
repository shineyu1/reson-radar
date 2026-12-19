/**
 * Reson V2.1 — One-Time Idempotent Boot Reconciler (`v21_lifecycle_revive_r1`, `<= 100L`).
 * Scans falsely archived/wild silence-flagged projects (excluding TGE/pure-tool/scam/confirmed_gone)
 * and restores those with active follower surge (e.g. Curveball 5->62) or <14d smart-money/mentions/tweets.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  assessBatchProjectVitality,
  isRevivalBlockedProject,
  isSilenceOrRecoverableArchive,
} from '../domain/project-vitality.js';
import {
  loadArchivedRevivalCandidates,
  reviveArchivedProjectToObservation,
} from './lifecycle-revive.js';

export const V21_LIFECYCLE_REVIVE_REVISION = 'v21_lifecycle_revive_r1';

export interface V21LifecycleReviveBootSummary {
  revision: string;
  skipped: boolean;
  scanned: number;
  revived_count: number;
  revived_handles: string[];
}

export function runV21LifecycleReviveBootOnce(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): V21LifecycleReviveBootSummary {
  const nowIso = new Date(nowMs).toISOString();
  try {
    intelDb.exec(`
      CREATE TABLE IF NOT EXISTS system_kv (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL
      )
    `);
    const done = intelDb
      .prepare(`SELECT value FROM system_kv WHERE key = ? LIMIT 1`)
      .get(V21_LIFECYCLE_REVIVE_REVISION) as { value?: string } | undefined;
    if (done?.value) {
      return {
        revision: V21_LIFECYCLE_REVIVE_REVISION,
        skipped: true,
        scanned: 0,
        revived_count: 0,
        revived_handles: [],
      };
    }
  } catch {
    return {
      revision: V21_LIFECYCLE_REVIVE_REVISION,
      skipped: true,
      scanned: 0,
      revived_count: 0,
      revived_handles: [],
    };
  }

  const rows = loadArchivedRevivalCandidates(intelDb);
  const vitalityMap = assessBatchProjectVitality(intelDb, rows, nowMs);
  const revivedHandles: string[] = [];

  for (const row of rows) {
    if (isRevivalBlockedProject(row).blocked) continue;
    if (!isSilenceOrRecoverableArchive(row)) continue;
    const vit = vitalityMap.get(row.handle.toLowerCase());
    if (!vit) continue;
    if (!vit.follower_growth_active && !vit.community_active && !vit.tweet_active) continue;

    const reasons: string[] = [];
    if (vit.follower_growth_active) reasons.push('粉丝显著增长');
    if (vit.community_active) reasons.push('近14天聪明钱背书/提及');
    if (vit.tweet_active) reasons.push('近14天官推活跃');

    const res = reviveArchivedProjectToObservation(intelDb, row.handle, {
      channel: 'boot_reconcile_r1',
      reasonZh: `V2.1 存量体检捞回（${reasons.join(' + ')}），清除误杀标记回到观察池`,
      reasonEn: `V2.1 boot reconcile (${V21_LIFECYCLE_REVIVE_REVISION}) restored false-positive archived project to observation`,
      actor: V21_LIFECYCLE_REVIVE_REVISION,
      nowMs,
    });
    if (res.revived) revivedHandles.push(row.handle);
  }

  try {
    intelDb.prepare(`INSERT OR REPLACE INTO system_kv (key, value, updated_at) VALUES (?, ?, ?)`).run(
      V21_LIFECYCLE_REVIVE_REVISION,
      JSON.stringify({
        scanned: rows.length,
        revived_count: revivedHandles.length,
        revived_handles: revivedHandles.slice(0, 50),
        ran_at: nowIso,
      }),
      nowIso,
    );
  } catch { /* ignore */ }

  return {
    revision: V21_LIFECYCLE_REVIVE_REVISION,
    skipped: false,
    scanned: rows.length,
    revived_count: revivedHandles.length,
    revived_handles: revivedHandles,
  };
}
