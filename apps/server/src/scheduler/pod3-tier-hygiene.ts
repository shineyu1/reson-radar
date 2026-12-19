/**
 * Pod 3 — Dateless Slogan Milestone Retirement, Curated Grade-B Demotion &
 * 21-Day Silent Featured Archival (`pod3-tier-hygiene.ts`, `<300` lines).
 * Delegates featured archival 100% to the SSOT (`project-vitality.ts` + `archiveProjectToWildOcean`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { ProjectTransitionRepository } from '@reson/db';
import { isDatelessSloganMilestone } from '@reson/tools';
import { parseRawTimestampMs, type CalendarMilestoneLike } from '../domain/calendar-utils.js';
import {
  FEATURED_SILENCE_WINDOW_MS,
  assessBatchProjectVitality,
  evaluateProjectArchiveDecision,
  type ProjectVitalityInput,
} from '../domain/project-vitality.js';
import { archiveProjectToWildOcean } from './project-lifecycle-hygiene.js';

export const STALE_FEATURED_TWEET_MS = FEATURED_SILENCE_WINDOW_MS;

function parseFlexibleTimestampMs(raw: string | null | undefined, nowMs: number): number | null {
  const ms = parseRawTimestampMs(raw, nowMs);
  if (ms !== null) return ms;
  const s = String(raw || '').trim();
  if (!s) return null;
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function retireDatelessSloganMilestones(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  let rows: Array<{
    id: number; stage_key?: string; stage_name_zh?: string; stage_name_en?: string;
    starts_at?: string | null; ends_at?: string | null;
    time_label_zh?: string; time_label_en?: string; status?: string; milestone_kind?: string;
  }> = [];
  try {
    rows = intelDb
      .prepare(
        `SELECT id, stage_key, stage_name_zh, stage_name_en, starts_at, ends_at,
                time_label_zh, time_label_en, status, milestone_kind
         FROM project_milestones WHERE LOWER(COALESCE(status, '')) != 'ended'`,
      )
      .all() as typeof rows;
  } catch {
    try {
      rows = intelDb
        .prepare(
          `SELECT id, stage_key, stage_name_zh, stage_name_en, starts_at, ends_at,
                  time_label_zh, time_label_en, status
           FROM project_milestones WHERE LOWER(COALESCE(status, '')) != 'ended'`,
        )
        .all() as typeof rows;
    } catch {
      return { scanned: 0, retired_count: 0 };
    }
  }
  const retireStmt = intelDb.prepare(
    `UPDATE project_milestones
     SET status = 'ended',
         change_note_zh = CASE WHEN COALESCE(change_note_zh, '') = '' THEN '无明确时间口号节点自动清理' ELSE change_note_zh END,
         updated_at = ?
     WHERE id = ?`,
  );
  let retiredCount = 0;
  for (const row of rows) {
    const st = String(row.status || '').trim().toLowerCase();
    const dateless = !String(row.starts_at || '').trim() && !String(row.ends_at || '').trim();
    const isStaleTbaOrDateless = st === 'tba' || (dateless && st !== 'live' && st !== 'ongoing' && st !== 'ended');
    if (!isStaleTbaOrDateless && !isDatelessSloganMilestone(row)) continue;
    try {
      retireStmt.run(nowIso, row.id);
    } catch {
      intelDb.prepare(`UPDATE project_milestones SET status = 'ended', updated_at = ? WHERE id = ?`).run(nowIso, row.id);
    }
    retiredCount += 1;
  }
  return { scanned: rows.length, retired_count: retiredCount };
}

function yieldTick(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

function prepareBackfillCuratedLastTweetAt(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const rows = intelDb
    .prepare(
      `SELECT handle FROM projects
       WHERE pool_tier IN ('featured', 'tracked') AND COALESCE(TRIM(last_tweet_at), '') = ''`,
    )
    .all() as Array<{ handle: string }>;

  const updStmt = intelDb.prepare(`UPDATE projects SET last_tweet_at = ?, updated_at = ? WHERE handle = ?`);
  let artifactStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    artifactStmt = intelDb.prepare(`SELECT MAX(captured_at) AS ts FROM tracked_tweet_artifacts WHERE LOWER(project_handle) = LOWER(?)`);
  } catch { /* optional table */ }
  let mentionStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    mentionStmt = intelDb.prepare(`SELECT MAX(posted_at) AS ts FROM scout_mentions WHERE LOWER(target_handle) = LOWER(?) OR LOWER(scout_handle) = LOWER(?)`);
  } catch { /* optional table */ }
  let rawEventStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    rawEventStmt = intelDb.prepare(`SELECT received_at, payload_json FROM raw_events WHERE LOWER(project_handle) = LOWER(?) ORDER BY received_at DESC LIMIT 8`);
  } catch { /* optional table */ }

  const backfilledHandles: string[] = [];

  const processOne = (handle: string) => {
    const candidates: number[] = [];
    const pushIso = (raw?: string | null) => {
      const ms = parseFlexibleTimestampMs(raw, nowMs);
      if (ms !== null && ms <= nowMs + 300_000) candidates.push(ms);
    };
    if (artifactStmt) {
      try {
        const r = artifactStmt.get(handle) as { ts?: string } | undefined;
        pushIso(r?.ts);
      } catch { /* optional table */ }
    }
    if (mentionStmt) {
      try {
        const r = mentionStmt.get(handle, handle) as { ts?: string } | undefined;
        pushIso(r?.ts);
      } catch { /* optional table */ }
    }
    if (rawEventStmt) {
      try {
        const evs = rawEventStmt.all(handle) as Array<{ received_at?: string; payload_json?: string }>;
        for (const ev of evs) {
          let nativeTs = '';
          try {
            const obj = JSON.parse(String(ev.payload_json || '{}')) as Record<string, unknown>;
            nativeTs = String(obj.created_at ?? obj.posted_at ?? obj.tweeted_at ?? '');
          } catch { /* ignore */ }
          pushIso(nativeTs || ev.received_at);
        }
      } catch { /* optional table */ }
    }

    if (candidates.length === 0) return;
    const latestIso = new Date(Math.max(...candidates)).toISOString();
    updStmt.run(latestIso, nowIso, handle);
    backfilledHandles.push(handle);
  };

  return {
    rows,
    processOne,
    buildSummary: () => ({
      scanned: rows.length,
      backfilled_count: backfilledHandles.length,
      backfilled_handles: backfilledHandles,
    }),
  };
}

export function backfillMissingCuratedLastTweetAt(intelDb: DatabaseSync, nowMs: number) {
  const ctx = prepareBackfillCuratedLastTweetAt(intelDb, nowMs);
  if (ctx.rows.length === 0) return { scanned: 0, backfilled_count: 0, backfilled_handles: [] as string[] };
  for (const { handle } of ctx.rows) ctx.processOne(handle);
  return ctx.buildSummary();
}

export async function backfillMissingCuratedLastTweetAtAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  batchSize = 25,
) {
  const chunk = Math.max(1, Math.floor(batchSize));
  const ctx = prepareBackfillCuratedLastTweetAt(intelDb, nowMs);
  if (ctx.rows.length === 0) return { scanned: 0, backfilled_count: 0, backfilled_handles: [] as string[] };
  for (let i = 0; i < ctx.rows.length; i += 1) {
    ctx.processOne(ctx.rows[i]!.handle);
    if ((i + 1) % chunk === 0) await yieldTick();
  }
  return ctx.buildSummary();
}

export function demoteCuratedGradeBToObservation(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const rows = intelDb
    .prepare(
      `SELECT handle, COALESCE(pool_tier, 'featured') AS pool_tier
       FROM projects
       WHERE pool_tier IN ('featured', 'tracked') AND UPPER(COALESCE(grade, '')) = 'B'`,
    )
    .all() as Array<{ handle: string; pool_tier: string }>;
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const updateStmt = intelDb.prepare(
    `UPDATE projects SET pool_tier = 'observation', pool_reason_zh = ?, pool_reason_en = ?, updated_at = ? WHERE handle = ?`,
  );
  const demotedHandles: string[] = [];
  for (const row of rows) {
    const reasonZh = '研判评级为 B 级（观察级），自动移回观察池继续跟踪';
    const reasonEn = 'Grade B project auto-moved from curated pool to observation pool';
    try {
      updateStmt.run(reasonZh, reasonEn, nowIso, row.handle);
    } catch {
      intelDb.prepare(`UPDATE projects SET pool_tier = 'observation', updated_at = ? WHERE handle = ?`).run(nowIso, row.handle);
    }
    try {
      transitionRepo.record({
        projectHandle: row.handle, transitionType: 'pool_demotion',
        fromValue: row.pool_tier, toValue: 'observation',
        reasonZh, reasonEn, actor: 'pod3_hygiene', createdAt: nowIso,
      });
    } catch { /* ignore minimal legacy schema */ }
    demotedHandles.push(row.handle);
  }
  return { demoted_count: demotedHandles.length, demoted_handles: demotedHandles };
}

export function sinkStaleFeaturedProjects(
  intelDb: DatabaseSync,
  nowMs: number,
  exemptHandles?: ReadonlySet<string>,
) {
  let rows: Array<ProjectVitalityInput & { health_status?: string }> = [];
  try {
    rows = intelDb
      .prepare(
        `SELECT handle, COALESCE(health_status, 'healthy') AS health_status,
                COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(first_seen_at, '') AS first_seen_at,
                COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at,
                first_seen_followers, current_followers,
                COALESCE(last_manual_refresh_at, '') AS last_manual_refresh_at
         FROM projects
         WHERE pool_tier = 'featured' AND COALESCE(TRIM(last_tweet_at), '') != ''`,
      )
      .all() as unknown as typeof rows;
  } catch {
    rows = intelDb
      .prepare(
        `SELECT handle, COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(first_seen_at, '') AS first_seen_at,
                COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at
         FROM projects
         WHERE pool_tier = 'featured' AND COALESCE(TRIM(last_tweet_at), '') != ''`,
      )
      .all() as unknown as typeof rows;
  }
  if (rows.length === 0) return { sunk_count: 0, sunk_handles: [] as string[] };

  const msByHandle = new Map<string, CalendarMilestoneLike[]>();
  try {
    const msRows = intelDb
      .prepare(`SELECT LOWER(project_handle) AS h, status, starts_at, ends_at FROM project_milestones`)
      .all() as unknown as Array<CalendarMilestoneLike & { h: string }>;
    for (const m of msRows) {
      if (!m.h) continue;
      const list = msByHandle.get(m.h) ?? [];
      list.push(m);
      msByHandle.set(m.h, list);
    }
  } catch { /* ignore */ }

  const vitalityMap = assessBatchProjectVitality(intelDb, rows, nowMs);
  const sunkHandles: string[] = [];
  for (const row of rows) {
    const key = row.handle.toLowerCase();
    if (exemptHandles?.has(key)) continue;
    const vitality = vitalityMap.get(key);
    if (!vitality) continue;
    const decision = evaluateProjectArchiveDecision({
      poolTier: 'featured',
      healthStatus: row.health_status,
      milestones: msByHandle.get(key) ?? [],
      vitality,
      firstSeenAt: row.first_seen_at,
      createdAt: row.created_at,
      nowMs,
    });
    if (!decision.shouldArchive) continue;
    archiveProjectToWildOcean(intelDb, {
      handle: row.handle,
      fromTier: 'featured',
      reasonZh: decision.reasonZh,
      reasonEn: decision.reasonEn,
      actor: 'pod3_hygiene',
      nowMs,
    });
    sunkHandles.push(row.handle);
  }
  return { sunk_count: sunkHandles.length, sunk_handles: sunkHandles };
}

export function autoResolveStaleAgentIssues(intelDb: DatabaseSync, nowMs: number, maxAgeHours = 48) {
  const nowIso = new Date(nowMs).toISOString();
  const cutoffIso = new Date(nowMs - maxAgeHours * 3_600_000).toISOString();
  try {
    const res = intelDb
      .prepare(
        `UPDATE agent_issues
         SET status = 'resolved', resolved_at = ?
         WHERE status = 'open'
           AND LOWER(COALESCE(severity, 'warn')) IN ('warn', 'info')
           AND LOWER(COALESCE(category, '')) IN ('translation_fallback', 'sensor_error', 'feedback_issue')
           AND created_at < ?`,
      )
      .run(nowIso, cutoffIso);
    return { resolved_count: Number(res.changes || 0) };
  } catch {
    return { resolved_count: 0 };
  }
}

export function autoExpireStaleScoutDiscoveryQueue(
  intelDb: DatabaseSync,
  nowMs: number,
  maxAgeHours = 48,
): { expired_count: number } {
  const nowIso = new Date(nowMs).toISOString();
  try {
    const res = intelDb
      .prepare(
        `UPDATE agent_tasks
         SET status = 'cancelled',
             error_text = 'auto_expired_stale_queue_48h',
             finished_at = ?
         WHERE status = 'queued'
           AND task_type = 'scout_tweet_discovery'
           AND COALESCE(priority, 0) < 75
           AND COALESCE(TRIM(created_at), '') != ''
           AND julianday(created_at) IS NOT NULL
           AND (julianday(?) - julianday(created_at)) * 24.0 > ?`,
      )
      .run(nowIso, nowIso, maxAgeHours);
    return { expired_count: Number(res.changes || 0) };
  } catch {
    return { expired_count: 0 };
  }
}
