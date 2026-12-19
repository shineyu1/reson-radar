/**
 * Snapshot gatherers and tiered horizontal ranking normalizers for Patrol Agent.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { PatrolCycleContext, PatrolCycleOutput } from '@reson/brain-contract';
import { extractHandleString } from '@reson/core';
import { ChainRosterRepository, searchIntelFts } from '@reson/db';
import { sanitizeBilingual, sanitizeBrainText } from '../payload-trimmer.js';

export function gatherChainSnapshot(
  intelDb: DatabaseSync | null | undefined,
  chainSlug: string,
  context: PatrolCycleContext,
) {
  const roster = intelDb ? new ChainRosterRepository(intelDb).getRoster(chainSlug) : null;
  const dbProjects = intelDb
    ? (intelDb
        .prepare(
          `SELECT handle, display_name, pool_tier, grade, sector_narrative, signal_score,
                  current_followers, website_url, canonical_root_domain, one_liner_zh, one_liner_en
           FROM projects WHERE LOWER(chain_slug) = ?
           ORDER BY signal_score DESC, current_followers DESC LIMIT 12`,
        )
        .all(chainSlug) as Array<Record<string, unknown>>)
    : [];

  const dbLinks = intelDb
    ? (intelDb
        .prepare(
          `SELECT source_handle, target_handle, link_type, confidence FROM entity_links
           WHERE LOWER(source_handle) IN (SELECT LOWER(handle) FROM projects WHERE LOWER(chain_slug) = ?)
              OR LOWER(target_handle) IN (SELECT LOWER(handle) FROM projects WHERE LOWER(chain_slug) = ?)
           ORDER BY updated_at DESC LIMIT 10`,
        )
        .all(chainSlug, chainSlug) as Array<Record<string, unknown>>)
    : [];

  const ftsHits = intelDb ? searchIntelFts(intelDb, chainSlug, { chainSlug, limit: 6 }) : [];
  const shillClusters = intelDb
    ? (intelDb
        .prepare(
          `SELECT cluster_id, member_handles_json, sample_projects_json, confidence
           FROM compounding_shill_clusters ORDER BY updated_at DESC LIMIT 4`,
        )
        .all() as Array<Record<string, unknown>>)
    : [];

  const knownHandlesSet = new Set<string>();
  const candidateHandles: string[] = [];
  for (const p of dbProjects) {
    const h = String(p.handle || '').toLowerCase();
    if (h && !knownHandlesSet.has(h)) {
      knownHandlesSet.add(h);
      candidateHandles.push(h);
    }
  }
  for (const hRaw of context.knownProjectHandles || []) {
    const h = extractHandleString(hRaw) || hRaw.trim().toLowerCase();
    if (h && !knownHandlesSet.has(h)) {
      knownHandlesSet.add(h);
      candidateHandles.push(h);
    }
  }

  const blindspotCandidates: string[] = [];
  for (const hRaw of roster?.l2ProtocolHandles || []) {
    const h = extractHandleString(hRaw) || hRaw.trim().toLowerCase();
    if (h && !knownHandlesSet.has(h) && !blindspotCandidates.includes(h)) {
      blindspotCandidates.push(h);
    }
  }
  for (const p of dbProjects) {
    if (String(p.grade || '') === 'PENDING' && blindspotCandidates.length < 4) {
      const h = String(p.handle || '').toLowerCase();
      if (h && !blindspotCandidates.includes(h)) blindspotCandidates.push(h);
    }
  }

  return {
    roster,
    dbProjects,
    dbLinks,
    ftsHits,
    shillClusters,
    candidateHandles: candidateHandles.slice(0, 10),
    blindspotCandidates: blindspotCandidates.slice(0, 5),
    officialAnchors: context.officialAnchors ?? roster?.officialAnchors ?? {},
  };
}

/**
 * Guarantees differentiated horizontal ranking scores (NEVER all S-tier / flat scores).
 */
export function enforceTieredRankings(
  rawRankings: PatrolCycleOutput['rankings'],
  fallbackHandles: string[],
  chainSlug: string,
  l1L2Anchors: Set<string>,
  nowIso: string,
): PatrolCycleOutput['rankings'] {
  const list =
    rawRankings.length > 0
      ? rawRankings.slice(0, 10)
      : fallbackHandles.slice(0, 8).map((handle, idx) => ({
          projectHandle: handle,
          sector: 'ecosystem_core',
          rank: idx + 1,
          score: Math.max(42, 88 - idx * 10),
          isOfficialAnchorMatch: l1L2Anchors.has(handle.toLowerCase()),
          rationale: {
            zh: `在 ${chainSlug} 生态同赛道中综合信号与官方锚点契合度位列第 ${idx + 1}。`,
            en: `Ranked #${idx + 1} in ${chainSlug} horizontal sector comparison by traction and anchor alignment.`,
          },
        }));

  const sorted = [...list].sort((a, b) => b.score - a.score);
  const distinctScores = new Set(sorted.map((r) => Math.round(r.score)));
  const allTopInflated = sorted.length >= 2 && sorted.every((r) => r.score >= 88);

  return sorted.map((entry, idx) => {
    let score = Math.max(0, Math.min(100, Math.round(entry.score)));
    if (sorted.length >= 2 && (distinctScores.size < 2 || allTopInflated)) {
      const step = Math.max(7, Math.floor(42 / Math.max(1, sorted.length - 1)));
      score = Math.max(35, Math.min(92, 90 - idx * step));
    }
    return {
      projectHandle: entry.projectHandle,
      sector: sanitizeBrainText(entry.sector, 'en', nowIso, 'ecosystem_core').slice(0, 48),
      rank: idx + 1,
      score,
      isOfficialAnchorMatch: Boolean(entry.isOfficialAnchorMatch),
      rationale: sanitizeBilingual(entry.rationale, nowIso, {
        zh: `在 ${chainSlug} 生态横向排序中位列第 ${idx + 1}（评分 ${score}）。`,
        en: `Ranked #${idx + 1} in ${chainSlug} horizontal leaderboard (score ${score}).`,
      }),
    };
  });
}
