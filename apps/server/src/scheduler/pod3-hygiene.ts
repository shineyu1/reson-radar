/**
 * Pod 3 — Dossier & Tiering Hygiene Sweeps (`pod3-hygiene.ts`, <260 lines).
 * Invoked inside `runPool3TierPollOnce` (via `project-lifecycle-hygiene.ts`).
 * Re-exports `hygieneCuratedWebsiteAndChain` and `runPod3SelfQaAudit` from `./pod3-qa.js`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import {
  enforceProjectMilestoneCap,
  findSemanticDuplicateStageKey,
  retireLegacyEventMilestones,
  type MilestoneCandidateLike,
} from '@reson/tools';
import { hygieneCuratedWebsiteAndChain, hygieneCuratedWebsiteAndChainAsync, runPod3SelfQaAudit } from './pod3-qa.js';
import { enforceProjectMaturityHygiene, enforceProjectMaturityHygieneAsync } from './pod3-maturity-hygiene.js';
import {
  autoExpireStaleScoutDiscoveryQueue,
  autoResolveStaleAgentIssues,
  backfillMissingCuratedLastTweetAt,
  backfillMissingCuratedLastTweetAtAsync,
  demoteCuratedGradeBToObservation,
  retireDatelessSloganMilestones,
  sinkStaleFeaturedProjects,
} from './pod3-tier-hygiene.js';

export {
  autoExpireStaleScoutDiscoveryQueue,
  autoResolveStaleAgentIssues,
  backfillMissingCuratedLastTweetAt,
  backfillMissingCuratedLastTweetAtAsync,
  demoteCuratedGradeBToObservation,
  enforceProjectMaturityHygiene,
  enforceProjectMaturityHygieneAsync,
  hygieneCuratedWebsiteAndChain,
  hygieneCuratedWebsiteAndChainAsync,
  retireDatelessSloganMilestones,
  runPod3SelfQaAudit,
  sinkStaleFeaturedProjects,
};

const ORPHAN_DROP_AGE_MS = 72 * 3_600_000;
export const DEFAULT_ORPHAN_SCAN_LIMIT = 500;

export function yieldEventLoop(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

interface OpenMilestoneRow extends MilestoneCandidateLike {
  id: number;
  project_handle: string;
  entry_url: string;
  source_url: string;
  evidence_ref_json: string;
}

function rankMilestoneForDedup(r: OpenMilestoneRow): [number, number, number, number, number, string, number] {
  const isLegacy = String(r.stage_key || '').toLowerCase() === 'legacy_event' ? 0 : 1;
  const hasDate = (String(r.starts_at || '').trim() || String(r.ends_at || '').trim()) ? 1 : 0;
  const hasEv = (String(r.entry_url || '').trim() || String(r.source_url || '').trim() || (String(r.evidence_ref_json || '{}').trim() !== '{}')) ? 1 : 0;
  const isDated = String(r.milestone_kind || 'dated').toLowerCase() === 'dated' ? 1 : 0;
  const isLive = ['ongoing', 'live'].includes(String(r.status || '').toLowerCase()) ? 1 : 0;
  return [isLegacy, hasDate, hasEv, isDated, isLive, String(r.updated_at || ''), Number(r.id || 0)];
}

function prepareDedupMilestones(intelDb: DatabaseSync, nowMs: number, maxOpen = 4) {
  const nowIso = new Date(nowMs).toISOString();
  const handles = intelDb
    .prepare(
      `SELECT project_handle FROM project_milestones
       WHERE LOWER(COALESCE(status, '')) != 'ended'
       GROUP BY project_handle HAVING COUNT(*) > 1`,
    )
    .all() as Array<{ project_handle: string }>;

  let duplicatesRetired = 0;
  let legacyRetired = 0;
  let cappedRetired = 0;

  const retireDupStmt = intelDb.prepare(
    `UPDATE project_milestones
     SET status = 'ended',
         change_note_zh = CASE WHEN COALESCE(change_note_zh, '') = '' THEN '语义重复里程碑自动合并归档' ELSE change_note_zh END,
         updated_at = ?
     WHERE id = ?`,
  );
  const backfillWinnerStmt = intelDb.prepare(
    `UPDATE project_milestones
     SET starts_at = CASE WHEN COALESCE(starts_at, '') = '' THEN ? ELSE starts_at END,
         ends_at = CASE WHEN COALESCE(ends_at, '') = '' THEN ? ELSE ends_at END,
         entry_url = CASE WHEN COALESCE(entry_url, '') = '' THEN ? ELSE entry_url END,
         source_url = CASE WHEN COALESCE(source_url, '') = '' THEN ? ELSE source_url END,
         updated_at = ?
     WHERE id = ?`,
  );
  const rowsStmt = intelDb.prepare(
    `SELECT id, project_handle, stage_key, stage_name_zh, stage_name_en, starts_at, ends_at,
            status, milestone_kind, stage_order, entry_url, source_url, evidence_ref_json, updated_at
     FROM project_milestones
     WHERE project_handle = ? AND LOWER(COALESCE(status, '')) != 'ended'`,
  );

  const processHandle = (handle: string) => {
    const rows = rowsStmt.all(handle) as unknown as OpenMilestoneRow[];
    const sorted = [...rows].sort((a, b) => {
      const ra = rankMilestoneForDedup(a);
      const rb = rankMilestoneForDedup(b);
      for (let i = 0; i < 5; i += 1) if (rb[i] !== ra[i]) return (rb[i] as number) - (ra[i] as number);
      if (rb[5] !== ra[5]) return rb[5].localeCompare(ra[5]);
      return rb[6] - ra[6];
    });

    const kept: OpenMilestoneRow[] = [];
    for (const row of sorted) {
      const dupKey = findSemanticDuplicateStageKey(kept, row);
      if (dupKey) {
        const winner = kept.find((k) => k.stage_key === dupKey);
        if (winner) {
          backfillWinnerStmt.run(
            row.starts_at || null, row.ends_at || null,
            row.entry_url || '', row.source_url || '', nowIso, winner.id,
          );
        }
        retireDupStmt.run(nowIso, row.id);
        duplicatesRetired += 1;
      } else {
        kept.push(row);
      }
    }

    const hasConcreteDated = kept.some(
      (k) => String(k.stage_key || '').toLowerCase() !== 'legacy_event'
        && Boolean(String(k.starts_at || '').trim() || String(k.ends_at || '').trim()),
    );
    if (hasConcreteDated) {
      legacyRetired += retireLegacyEventMilestones(intelDb, handle, nowIso);
    }
    const capRes = enforceProjectMilestoneCap(intelDb, handle, maxOpen, nowIso);
    cappedRetired += capRes.retired.length;
  };

  return {
    handles,
    processHandle,
    buildSummary: () => ({
      projects_scanned: handles.length,
      duplicates_retired: duplicatesRetired,
      legacy_retired: legacyRetired,
      capped_retired: cappedRetired,
    }),
  };
}

export function dedupAndCapAllProjectMilestones(intelDb: DatabaseSync, nowMs: number, maxOpen = 4) {
  const ctx = prepareDedupMilestones(intelDb, nowMs, maxOpen);
  for (const { project_handle: handle } of ctx.handles) ctx.processHandle(handle);
  return ctx.buildSummary();
}

export async function dedupAndCapAllProjectMilestonesAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  maxOpen = 4,
  batchSize = 50,
) {
  const chunk = Math.max(1, Math.floor(batchSize));
  const ctx = prepareDedupMilestones(intelDb, nowMs, maxOpen);
  for (let i = 0; i < ctx.handles.length; i += 1) {
    ctx.processHandle(ctx.handles[i]!.project_handle);
    if ((i + 1) % chunk === 0) await yieldEventLoop();
  }
  return ctx.buildSummary();
}

export function promoteStuckObservationGradeA(intelDb: DatabaseSync, nowMs: number) {
  const nowIso = new Date(nowMs).toISOString();
  const rows = intelDb
    .prepare(
      `SELECT handle, grade, COALESCE(health_status, 'healthy') AS health_status,
              COALESCE(bought_account_score, 0) AS bought_account_score,
              COALESCE(funding_verification_status, 'unannounced') AS funding_verification_status
       FROM projects
       WHERE pool_tier = 'observation' AND grade IN ('S', 'A')`,
    )
    .all() as Array<{
      handle: string; grade: string; health_status: string;
      bought_account_score: number; funding_verification_status: string;
    }>;

  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const promoteStmt = intelDb.prepare(
    `UPDATE projects
     SET pool_tier = 'featured', featured_at = ?, pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const promotedHandles: string[] = [];
  let blockedBoughtCount = 0;

  for (const row of rows) {
    if (String(row.health_status).toLowerCase() === 'confirmed_gone') continue;
    const isSuspiciousBought = Number(row.bought_account_score || 0) >= 70
      && String(row.funding_verification_status || '').toLowerCase() !== 'verified';
    if (isSuspiciousBought) {
      blockedBoughtCount += 1;
      continue;
    }
    const reasonZh = `研判已达 ${row.grade} 级，自动晋升精选池`;
    const reasonEn = `Auto-promoted to featured pool after reaching Grade ${row.grade}`;
    promoteStmt.run(nowIso, reasonZh, reasonEn, nowIso, row.handle);
    try {
      transitionRepo.record({
        projectHandle: row.handle, transitionType: 'pool_promotion',
        fromValue: 'observation', toValue: 'featured',
        reasonZh, reasonEn, actor: 'pod3_hygiene', createdAt: nowIso,
      });
    } catch { /* ignore minimal legacy schema */ }
    promotedHandles.push(row.handle);
  }

  return { promoted_count: promotedHandles.length, promoted_handles: promotedHandles, blocked_bought_count: blockedBoughtCount };
}

interface OrphanPendingRow {
  handle: string;
  chain_slug: string;
  signal_score: number;
  first_seen_at: string;
  endorsement_count: number;
}

function prepareOrphanObservationCleanup(
  intelDb: DatabaseSync,
  nowMs: number,
  maxEnqueuePerTick = 5,
  maxScanPerTick = DEFAULT_ORPHAN_SCAN_LIMIT,
) {
  const nowIso = new Date(nowMs).toISOString();
  const since7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const scanLimit = Math.max(1, Math.floor(maxScanPerTick));
  const orphans = intelDb
    .prepare(
      `SELECT p.handle, COALESCE(p.chain_slug, '') AS chain_slug,
              COALESCE(p.signal_score, 0) AS signal_score,
              COALESCE(p.first_seen_at, p.created_at) AS first_seen_at,
              (SELECT COUNT(DISTINCT LOWER(e.entity_handle))
               FROM endorsement_edges e
               WHERE LOWER(e.target_handle) = LOWER(p.handle)) AS endorsement_count
       FROM projects p
       WHERE p.pool_tier = 'observation' AND p.grade = 'PENDING'
         AND NOT EXISTS (
           SELECT 1 FROM agent_tasks t
           WHERE LOWER(t.target_handle) = LOWER(p.handle)
             AND (t.status IN ('queued', 'running') OR (t.assigned_role = 'analyst' AND t.created_at >= ?))
         )
       ORDER BY p.signal_score DESC, p.first_seen_at ASC
       LIMIT ?`,
    )
    .all(since7dIso, scanLimit) as unknown as OrphanPendingRow[];

  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const cooldownUntilIso = new Date(nowMs + 7 * 86_400_000).toISOString();
  let archiveFullStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    archiveFullStmt = intelDb.prepare(
      `UPDATE projects
       SET pool_tier = 'archived', released_to_wild_at = ?, cooldown_until = ?,
           pool_level = 0, pool_sub_tag = 'wild_ocean', pool_reason_zh = ?, pool_reason_en = ?, updated_at = ?
       WHERE handle = ?`,
    );
  } catch {
    archiveFullStmt = null;
  }
  const archiveFallbackStmt = intelDb.prepare(
    `UPDATE projects SET pool_tier = 'archived', pool_reason_zh = ?, pool_reason_en = ?, updated_at = ? WHERE handle = ?`,
  );

  const enqueuedHandles: string[] = [];
  const droppedHandles: string[] = [];

  const processOne = (row: OrphanPendingRow) => {
    const endorsements = Number(row.endorsement_count || 0);
    // V2.1: Deprecated legacy `pod3_orphan_resonance` patch; stale unendorsed orphans retire to archived (wild ocean)
    const seenMs = Date.parse(String(row.first_seen_at || ''));
    if (endorsements <= 1 && Number.isFinite(seenMs) && nowMs - seenMs > ORPHAN_DROP_AGE_MS) {
      const reasonZh = '单点弱信号暂未形成跨圈共振，已退回广域大海待后续重捕';
      const reasonEn = 'Single weak signal without cross-circle resonance; retired to wild ocean for future recapture';
      if (archiveFullStmt) {
        archiveFullStmt.run(nowIso, cooldownUntilIso, reasonZh, reasonEn, nowIso, row.handle);
      } else {
        archiveFallbackStmt.run(reasonZh, reasonEn, nowIso, row.handle);
      }
      try {
        transitionRepo.record({
          projectHandle: row.handle, transitionType: 'pool_demotion',
          fromValue: 'observation', toValue: 'archived',
          reasonZh, reasonEn, actor: 'pod3_hygiene', createdAt: nowIso,
        });
      } catch { /* ignore minimal legacy schema */ }
      droppedHandles.push(row.handle);
    }
  };

  return {
    orphans,
    processOne,
    buildSummary: () => ({
      scanned: orphans.length,
      enqueued_count: enqueuedHandles.length,
      enqueued_handles: enqueuedHandles,
      dropped_count: droppedHandles.length,
      dropped_handles: droppedHandles,
    }),
  };
}

export function cleanupOrphanObservationPending(
  intelDb: DatabaseSync,
  nowMs: number,
  maxEnqueuePerTick = 5,
  maxScanPerTick = DEFAULT_ORPHAN_SCAN_LIMIT,
) {
  const ctx = prepareOrphanObservationCleanup(intelDb, nowMs, maxEnqueuePerTick, maxScanPerTick);
  for (const row of ctx.orphans) ctx.processOne(row);
  return ctx.buildSummary();
}

export async function cleanupOrphanObservationPendingAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  maxEnqueuePerTick = 5,
  maxScanPerTick = DEFAULT_ORPHAN_SCAN_LIMIT,
  batchSize = 50,
) {
  const chunk = Math.max(1, Math.floor(batchSize));
  const ctx = prepareOrphanObservationCleanup(intelDb, nowMs, maxEnqueuePerTick, maxScanPerTick);
  for (let i = 0; i < ctx.orphans.length; i += 1) {
    ctx.processOne(ctx.orphans[i]!);
    if ((i + 1) % chunk === 0) await yieldEventLoop();
  }
  return ctx.buildSummary();
}

export function runPod3DossierHygieneOnce(intelDb: DatabaseSync, nowMs: number, exemptHandles?: ReadonlySet<string>) {
  const maturity = enforceProjectMaturityHygiene(intelDb, nowMs);
  const datelessRetired = retireDatelessSloganMilestones(intelDb, nowMs);
  const milestones = dedupAndCapAllProjectMilestones(intelDb, nowMs, 4);
  const gradeBDemoted = demoteCuratedGradeBToObservation(intelDb, nowMs);
  const staleFeatured = sinkStaleFeaturedProjects(intelDb, nowMs, exemptHandles);
  return {
    maturity_hygiene: maturity,
    dateless_slogans_retired: datelessRetired,
    milestones,
    grade_b_demoted: gradeBDemoted,
    stale_featured_sunk: staleFeatured,
    promotions: promoteStuckObservationGradeA(intelDb, nowMs),
    orphans: cleanupOrphanObservationPending(intelDb, nowMs, 10),
    curated_hygiene: hygieneCuratedWebsiteAndChain(intelDb, nowMs),
    last_tweet_backfill: backfillMissingCuratedLastTweetAt(intelDb, nowMs),
    stale_issues_resolved: autoResolveStaleAgentIssues(intelDb, nowMs, 48),
  };
}

export async function runPod3DossierHygieneOnceAsync(intelDb: DatabaseSync, nowMs: number, exemptHandles?: ReadonlySet<string>) {
  const maturity = await enforceProjectMaturityHygieneAsync(intelDb, nowMs);
  await yieldEventLoop();
  const datelessRetired = retireDatelessSloganMilestones(intelDb, nowMs);
  await yieldEventLoop();
  const milestones = await dedupAndCapAllProjectMilestonesAsync(intelDb, nowMs, 4);
  await yieldEventLoop();
  const gradeBDemoted = demoteCuratedGradeBToObservation(intelDb, nowMs);
  await yieldEventLoop();
  const staleFeatured = sinkStaleFeaturedProjects(intelDb, nowMs, exemptHandles);
  await yieldEventLoop();
  const promotions = promoteStuckObservationGradeA(intelDb, nowMs);
  await yieldEventLoop();
  const orphans = await cleanupOrphanObservationPendingAsync(intelDb, nowMs, 10);
  await yieldEventLoop();
  const curatedHygiene = await hygieneCuratedWebsiteAndChainAsync(intelDb, nowMs);
  await yieldEventLoop();
  const lastTweetBackfill = await backfillMissingCuratedLastTweetAtAsync(intelDb, nowMs);
  await yieldEventLoop();
  const staleIssuesResolved = autoResolveStaleAgentIssues(intelDb, nowMs, 48);
  return {
    maturity_hygiene: maturity,
    dateless_slogans_retired: datelessRetired,
    milestones,
    grade_b_demoted: gradeBDemoted,
    stale_featured_sunk: staleFeatured,
    promotions,
    orphans,
    curated_hygiene: curatedHygiene,
    last_tweet_backfill: lastTweetBackfill,
    stale_issues_resolved: staleIssuesResolved,
  };
}
