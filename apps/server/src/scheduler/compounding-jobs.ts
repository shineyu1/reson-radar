/**
 * Offline 4-Table Compounding Moat Computation Jobs.
 * Populates:
 * 1. `compounding_source_scores` (Wilson 95% lower bound; `pinned_immune = 1` strictly for 13 PINNED_SEEDS,
 *    while S-tier & vc_fund/chain_official/launchpad_exchange are also exempt from auto-demotion)
 * 2. `compounding_shill_clusters` (rolling 7d `live_delta` 30m burst buckets >=3 accounts with mainstream overlap <0.25)
 * 3. `compounding_founder_graph` (from BOTH `entity_links` AND `project_team_members`)
 * 4. `compounding_win_lineage` (from app.db published official_wins -> intel.db)
 */

import type { DatabaseSync } from 'node:sqlite';
import { PINNED_SEED_HANDLES } from '@reson/core';
import { runSmartMoneyLifecycleOnce, runSmartMoneyLifecycleOnceAsync } from '../agent-loop/smart-money-lifecycle.js';
import {
  recomputeAllSmartAccountProfilesAndScores,
  recomputeAllSmartAccountProfilesAndScoresAsync,
} from '../agent-loop/pod1-scout-profile-sync.js';
import { assignActiveRadarTiers, assignActiveRadarTiersAsync } from '../agent-loop/radar-tier-allocator.js';
import {
  COMPOUNDING_TX_BATCH_SIZE,
  loadAccountEdgeAggAsync,
  loadAccountEdgeAggSync,
  loadOwnerFeedbackMapsAsync,
  loadOwnerFeedbackMapsSync,
  runChunkedTxAsync,
  runInTx,
  type AccountEdgeAggMaps,
  type OwnerFeedbackMaps,
} from './compounding-jobs-helpers.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

export const PROTECTED_SMART_ENTITY_TYPES = new Set([
  'vc_fund',
  'chain_official',
  'launchpad_exchange',
]);

/**
 * Wilson Score Interval 95% lower bound (z = 1.96).
 */
export function computeWilsonLower95(hits: number, total: number): number {
  if (total <= 0 || hits <= 0) return 0;
  const p = Math.min(1, hits / total);
  const z = 1.96;
  const z2 = z * z;
  const denom = 1 + z2 / total;
  const center = p + z2 / (2 * total);
  const margin = z * Math.sqrt((p * (1 - p) + z2 / (4 * total)) / total);
  return Math.max(0, Number(((center - margin) / denom).toFixed(4)));
}

export function syncFounderGraphFromTeamMembers(intelDb: DatabaseSync, nowIso: string): number {
  let synced = 0;
  try {
    const teamRows = intelDb.prepare(`
      SELECT project_handle, person_handle, display_name, role, confidence,
             bidirectional_verified, source, evidence_url, first_seen_at
      FROM project_team_members LIMIT 2000
    `).all() as Array<Record<string, unknown>>;

    const upsertFounder = intelDb.prepare(`
      INSERT OR REPLACE INTO compounding_founder_graph (
        founder_key, project_handle, relation_type, evidence_json, first_seen_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    for (const slice of chunkArray(teamRows, COMPOUNDING_TX_BATCH_SIZE)) {
      runInTx(intelDb, () => {
        for (const m of slice) {
          upsertFounder.run(
            String(m.person_handle || ''), String(m.project_handle || ''), `team_${String(m.role || 'founder')}`,
            JSON.stringify({
              display_name: String(m.display_name || m.person_handle || ''), role: String(m.role || ''),
              confidence: Number(m.confidence || 0), bidirectional_verified: Number(m.bidirectional_verified) === 1,
              source: String(m.source || 'project_bio'), evidence_url: String(m.evidence_url || ''),
            }),
            String(m.first_seen_at || nowIso), nowIso
          );
          synced += 1;
        }
      });
    }
  } catch {
    // Table may be absent in minimal legacy fixtures
  }
  return synced;
}

type SmartAccountScoreRow = {
  handle: string; pinned_immune: number; entity_type: string; tier: string;
  hit_count: number; delta_hit_count: number; noise_count: number; total_followed: number; status: string;
};

type ScoreTuple = [string, number, number, number, number, number, number, string, string];

const UPSERT_SOURCE_SCORE_SQL = `
  INSERT INTO compounding_source_scores (
    handle, pinned_immune, sample_count, early_hits, wilson_lower_95,
    noise_ratio, avg_lead_hours, status, computed_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(handle) DO UPDATE SET
    pinned_immune = excluded.pinned_immune,
    sample_count = excluded.sample_count,
    early_hits = excluded.early_hits,
    wilson_lower_95 = excluded.wilson_lower_95,
    noise_ratio = excluded.noise_ratio,
    avg_lead_hours = excluded.avg_lead_hours,
    status = excluded.status,
    computed_at = excluded.computed_at
`;

const UPSERT_FOUNDER_GRAPH_SQL = `
  INSERT OR REPLACE INTO compounding_founder_graph (
    founder_key, project_handle, relation_type, evidence_json, first_seen_at, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?)
`;

const UPSERT_SHILL_CLUSTER_SQL = `
  INSERT INTO compounding_shill_clusters (
    cluster_id, member_handles_json, burst_window_minutes, mainstream_overlap_ratio,
    sample_projects_json, confidence, detected_at, updated_at
  ) VALUES (?, ?, 30, ?, ?, ?, ?, ?)
  ON CONFLICT(cluster_id) DO UPDATE SET
    member_handles_json = excluded.member_handles_json,
    mainstream_overlap_ratio = excluded.mainstream_overlap_ratio,
    confidence = excluded.confidence,
    updated_at = excluded.updated_at
`;

function loadScoredAccounts(intelDb: DatabaseSync): SmartAccountScoreRow[] {
  return intelDb.prepare(`
    SELECT handle, pinned_immune, entity_type, tier, hit_count, delta_hit_count, noise_count, total_followed, status
    FROM smart_accounts WHERE status IN ('active', 'probation', 'paused')
  `).all() as SmartAccountScoreRow[];
}

function loadPrevHitsMap(intelDb: DatabaseSync): Map<string, number> {
  const prevHitsMap = new Map<string, number>();
  try {
    for (const r of intelDb.prepare(`SELECT LOWER(handle) AS h, early_hits FROM compounding_source_scores`).all() as Array<{ h: string; early_hits: number }>) {
      if (r.h && Number(r.early_hits || 0) > 0) prevHitsMap.set(r.h, Number(r.early_hits));
    }
  } catch { /* ignore */ }
  return prevHitsMap;
}

function evaluateOneAccountScoreRow(
  a: SmartAccountScoreRow,
  edgeAgg: AccountEdgeAggMaps,
  ownerFb: OwnerFeedbackMaps,
  prevHitsMap: Map<string, number>,
  nowIso: string,
  mainstreamHandles: Set<string>,
  demotionCandidates: Array<{ handle: string; wilsonScore: number; noiseRatio: number }>,
  scoreBatch: ScoreTuple[],
): void {
  const hLower = a.handle.toLowerCase();
  const isPinned = Number(a.pinned_immune) === 1 || PINNED_SEED_HANDLES.has(hLower);
  const isMainstream =
    String(a.tier || '').trim().toUpperCase() === 'S' ||
    PROTECTED_SMART_ENTITY_TYPES.has(String(a.entity_type || '').trim().toLowerCase());
  if (isMainstream) mainstreamHandles.add(hLower);
  const isProtected = isPinned || isMainstream;

  const storedHits = Number(a.hit_count || 0) + Number(a.delta_hit_count || 0);
  const liveHits = edgeAgg.liveHitsMap.get(hLower) ?? 0;
  const prevHits = prevHitsMap.get(hLower) ?? 0;
  const trackedBoost = Math.round(ownerFb.ownerTrackedBoostMap.get(hLower) ?? 0);
  const hits = Math.max(storedHits, liveHits + trackedBoost, prevHits);
  const trueBadNoise = Math.round((edgeAgg.liveTrueBadRejMap.get(hLower) ?? 0) + (ownerFb.ownerNoiseMap.get(hLower) ?? 0));
  const benignDrops = edgeAgg.benignDropsMap.get(hLower) ?? 0;
  const chronicDropNoise = benignDrops >= 8 ? Math.round(benignDrops * 0.25) : 0;
  const adjustedStoredNoise = Math.max(0, Number(a.noise_count || 0) - benignDrops);
  const rawNoise = Math.max(trueBadNoise + chronicDropNoise, adjustedStoredNoise);
  const sample = Math.max(hits + rawNoise, Number(a.total_followed || 0));
  const noise = Math.min(rawNoise, Math.max(0, sample - hits));
  const wilson = computeWilsonLower95(hits, sample);
  const noiseRatio = sample > 0 ? Number((noise / sample).toFixed(4)) : 0;
  const avgLeadHours = edgeAgg.avgLeadHoursMap.get(hLower) ?? 0;

  scoreBatch.push([a.handle, isPinned ? 1 : 0, sample, hits, wilson, noiseRatio, avgLeadHours, a.status, nowIso]);

  // Exempt paused accounts, pinned_immune seeds, S-tier accounts, and VC/chain_official/launchpad_exchange from auto-demotion!
  if (a.status !== 'paused' && !isProtected && sample >= 5 && noiseRatio >= 0.55 && wilson < 0.12) {
    demotionCandidates.push({ handle: a.handle, wilsonScore: wilson, noiseRatio });
  }
}

function buildBestShillClusters(
  intelDb: DatabaseSync,
  nowMs: number,
  nowIso: string,
  mainstreamHandles: Set<string>,
): Map<string, { members: string[]; overlap: number; detectedAt: string }> {
  const sevenDaysAgoIso = new Date(nowMs - 7 * 24 * 60 * 60 * 1000).toISOString();
  const deltaEdges = intelDb.prepare(`
    SELECT target_handle, entity_handle, first_seen_at
    FROM endorsement_edges
    WHERE discovery_mode = 'live_delta' AND first_seen_at >= ?
    ORDER BY target_handle ASC, first_seen_at ASC
    LIMIT 5000
  `).all(sevenDaysAgoIso) as Array<{ target_handle: string; entity_handle: string; first_seen_at: string }>;

  const bucketMap = new Map<string, { target: string; members: Set<string>; detectedAt: string }>();
  for (const e of deltaEdges) {
    const ts = Date.parse(e.first_seen_at || '');
    const bucketIdx = Number.isFinite(ts) ? Math.floor(ts / (30 * 60 * 1000)) : 0;
    const key = `${e.target_handle}::${bucketIdx}`;
    let entry = bucketMap.get(key);
    if (!entry) {
      entry = { target: e.target_handle, members: new Set(), detectedAt: e.first_seen_at || nowIso };
      bucketMap.set(key, entry);
    }
    if (e.entity_handle) entry.members.add(e.entity_handle);
  }

  const bestClusterByTarget = new Map<string, { members: string[]; overlap: number; detectedAt: string }>();
  for (const entry of bucketMap.values()) {
    if (entry.members.size < 3) continue;
    const members = Array.from(entry.members).sort();
    let mainstreamHits = 0;
    for (const m of members) {
      if (mainstreamHandles.has(m.toLowerCase())) mainstreamHits += 1;
    }
    const overlap = Number((mainstreamHits / members.length).toFixed(4));
    if (overlap >= 0.25) continue;
    const prev = bestClusterByTarget.get(entry.target);
    if (!prev || members.length > prev.members.length) {
      bestClusterByTarget.set(entry.target, { members, overlap, detectedAt: entry.detectedAt });
    }
  }
  return bestClusterByTarget;
}

function syncWinLineage(intelDb: DatabaseSync, appDb: DatabaseSync | null | undefined, nowIso: string): number {
  let syncedWins = 0;
  if (!appDb) return syncedWins;
  const wins = appDb.prepare(`
    SELECT win_id, project_handle, first_discoverer_handle, multiplier, published_at
    FROM official_wins WHERE status = 'published'
  `).all() as Array<{ win_id: string; project_handle: string; first_discoverer_handle: string; multiplier: number | null; published_at: string }>;

  const existsStmt = intelDb.prepare(`SELECT id FROM compounding_win_lineage WHERE project_handle = ? AND recorded_at = ?`);
  const projStmt = intelDb.prepare(`SELECT chain_slug, sector_narrative FROM projects WHERE handle = ?`);
  const insWinStmt = intelDb.prepare(`
    INSERT INTO compounding_win_lineage (
      project_handle, chain_slug, sector_narrative, first_discoverer_handle,
      multiplier, outcome_label, lineage_json, recorded_at
    ) VALUES (?, ?, ?, ?, ?, 'confirmed_win', ?, ?)
  `);
  for (const w of wins) {
    const exists = existsStmt.get(w.project_handle, w.published_at);
    if (exists) continue;
    const proj = projStmt.get(w.project_handle) as { chain_slug?: string; sector_narrative?: string } | undefined;
    insWinStmt.run(
      w.project_handle,
      proj?.chain_slug || '',
      proj?.sector_narrative || '',
      w.first_discoverer_handle || '',
      w.multiplier ?? null,
      JSON.stringify({ win_id: w.win_id }),
      w.published_at || nowIso,
    );
    syncedWins += 1;
  }
  return syncedWins;
}

export async function syncFounderGraphFromTeamMembersAsync(
  intelDb: DatabaseSync,
  nowIso: string,
  opts: { txBatchSize?: number; onChunkYield?: () => void } = {},
): Promise<number> {
  let synced = 0;
  try {
    const teamRows = intelDb.prepare(`
      SELECT project_handle, person_handle, display_name, role, confidence,
             bidirectional_verified, source, evidence_url, first_seen_at
      FROM project_team_members LIMIT 2000
    `).all() as Array<Record<string, unknown>>;

    const upsertFounder = intelDb.prepare(UPSERT_FOUNDER_GRAPH_SQL);
    await runChunkedTxAsync(
      intelDb,
      teamRows,
      (m) => {
        upsertFounder.run(
          String(m.person_handle || ''), String(m.project_handle || ''), `team_${String(m.role || 'founder')}`,
          JSON.stringify({
            display_name: String(m.display_name || m.person_handle || ''), role: String(m.role || ''),
            confidence: Number(m.confidence || 0), bidirectional_verified: Number(m.bidirectional_verified) === 1,
            source: String(m.source || 'project_bio'), evidence_url: String(m.evidence_url || ''),
          }),
          String(m.first_seen_at || nowIso), nowIso,
        );
        synced += 1;
      },
      opts.txBatchSize ?? COMPOUNDING_TX_BATCH_SIZE,
      opts.onChunkYield,
    );
  } catch {
    // Table may be absent in minimal legacy fixtures
  }
  return synced;
}

export function runCompoundingJobsOnce(
  intelDb: DatabaseSync,
  appDb?: DatabaseSync | null,
  nowMs = Date.now(),
  opts: { skipProfileAndTiers?: boolean; preloadedEdgeAgg?: AccountEdgeAggMaps } = {},
) {
  const nowIso = new Date(nowMs).toISOString();

  // 1. Compounding Source Scores (Wilson 95%) — full-table coverage (no 2,000-row blind spot)
  const accounts = loadScoredAccounts(intelDb);
  const upsertScore = intelDb.prepare(UPSERT_SOURCE_SCORE_SQL);
  const edgeAgg = opts.preloadedEdgeAgg ?? loadAccountEdgeAggSync(intelDb, accounts.map((a) => a.handle));
  const ownerFb = loadOwnerFeedbackMapsSync(intelDb, appDb);
  const prevHitsMap = loadPrevHitsMap(intelDb);

  const mainstreamHandles = new Set<string>();
  const demotionCandidates: Array<{ handle: string; wilsonScore: number; noiseRatio: number }> = [];
  const scoreBatch: ScoreTuple[] = [];
  for (const a of accounts) {
    evaluateOneAccountScoreRow(a, edgeAgg, ownerFb, prevHitsMap, nowIso, mainstreamHandles, demotionCandidates, scoreBatch);
  }
  for (const slice of chunkArray(scoreBatch, COMPOUNDING_TX_BATCH_SIZE)) {
    runInTx(intelDb, () => {
      for (const row of slice) upsertScore.run(...row);
    });
  }

  // 2. Founder Graph Sync from BOTH entity_links AND project_team_members
  const founderLinks = intelDb.prepare(`
    SELECT source_handle, target_handle, link_type, evidence_json, created_at
    FROM entity_links
    WHERE link_type IN ('same_founder', 'same_github', 'same_deployer_funding')
    LIMIT 500
  `).all() as Array<{ source_handle: string; target_handle: string; link_type: string; evidence_json: string; created_at: string }>;

  const upsertFounder = intelDb.prepare(UPSERT_FOUNDER_GRAPH_SQL);
  for (const slice of chunkArray(founderLinks, COMPOUNDING_TX_BATCH_SIZE)) {
    runInTx(intelDb, () => {
      for (const link of slice) {
        upsertFounder.run(link.source_handle, link.target_handle, link.link_type, link.evidence_json, link.created_at || nowIso, nowIso);
      }
    });
  }
  const teamFounderRowsSynced = syncFounderGraphFromTeamMembers(intelDb, nowIso);

  // 3. Shill Cluster Refresh (rolling 7-day live_delta edges in 30m burst buckets, >=3 accounts, mainstream overlap < 0.25)
  const bestClusterByTarget = buildBestShillClusters(intelDb, nowMs, nowIso, mainstreamHandles);
  const upsertCluster = intelDb.prepare(UPSERT_SHILL_CLUSTER_SQL);
  for (const slice of chunkArray(Array.from(bestClusterByTarget.entries()), COMPOUNDING_TX_BATCH_SIZE)) {
    runInTx(intelDb, () => {
      for (const [target, cl] of slice) {
        const conf = Number(Math.min(1, (cl.members.length / 10) * (1 - cl.overlap)).toFixed(3));
        upsertCluster.run(
          `shill_${target}`, JSON.stringify(cl.members), cl.overlap, JSON.stringify([target]), conf, cl.detectedAt, nowIso,
        );
      }
    });
  }

  // 4. Win Lineage Sync from app.db official_wins -> intel.db compounding_win_lineage
  const syncedWins = syncWinLineage(intelDb, appDb, nowIso);

  // Avoid duplicate sync recompute when step 5 runs immediately below (or when async caller runs it next)
  const smart_money_lifecycle = runSmartMoneyLifecycleOnce(intelDb, nowMs, { skipPinningRecompute: true });
  let profile_recompute = null;
  let radar_tiers = null;
  if (!opts.skipProfileAndTiers) {
    try {
      profile_recompute = recomputeAllSmartAccountProfilesAndScores(intelDb, nowIso);
      radar_tiers = assignActiveRadarTiers(intelDb, nowMs);
    } catch { /* minimal test schema */ }
  }

  return {
    scored_accounts: accounts.length,
    demotion_candidates: demotionCandidates,
    founder_links_synced: founderLinks.length + teamFounderRowsSynced,
    team_founder_rows_synced: teamFounderRowsSynced,
    shill_clusters_detected: bestClusterByTarget.size,
    wins_synced: syncedWins,
    smart_money_lifecycle,
    profile_recompute,
    radar_tiers,
  };
}

export async function runCompoundingJobsOnceAsync(
  intelDb: DatabaseSync,
  appDb?: DatabaseSync | null,
  nowMs = Date.now(),
  opts: { accountBatchSize?: number; txBatchSize?: number; onChunkYield?: () => void } = {},
) {
  const nowIso = new Date(nowMs).toISOString();
  const txBatchSize = Math.max(20, Math.floor(opts.txBatchSize ?? COMPOUNDING_TX_BATCH_SIZE));
  await yieldToEventLoop();
  opts.onChunkYield?.();

  // 1. Compounding Source Scores (chunked reads + chunked evaluation + chunked tx writes)
  const accounts = loadScoredAccounts(intelDb);
  const edgeAgg = await loadAccountEdgeAggAsync(
    intelDb,
    accounts.map((a) => a.handle),
    { batchSize: opts.accountBatchSize, onChunkYield: opts.onChunkYield },
  );
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const ownerFb = await loadOwnerFeedbackMapsAsync(intelDb, appDb, { onChunkYield: opts.onChunkYield });
  const prevHitsMap = loadPrevHitsMap(intelDb);

  const mainstreamHandles = new Set<string>();
  const demotionCandidates: Array<{ handle: string; wilsonScore: number; noiseRatio: number }> = [];
  const scoreBatch: ScoreTuple[] = [];
  for (let i = 0; i < accounts.length; i += 1) {
    evaluateOneAccountScoreRow(accounts[i]!, edgeAgg, ownerFb, prevHitsMap, nowIso, mainstreamHandles, demotionCandidates, scoreBatch);
    if ((i + 1) % 120 === 0 && i + 1 < accounts.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  const upsertScore = intelDb.prepare(UPSERT_SOURCE_SCORE_SQL);
  await runChunkedTxAsync(intelDb, scoreBatch, (row) => { upsertScore.run(...row); }, txBatchSize, opts.onChunkYield);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  // 2. Founder Graph Sync from BOTH entity_links AND project_team_members
  const founderLinks = intelDb.prepare(`
    SELECT source_handle, target_handle, link_type, evidence_json, created_at
    FROM entity_links
    WHERE link_type IN ('same_founder', 'same_github', 'same_deployer_funding')
    LIMIT 500
  `).all() as Array<{ source_handle: string; target_handle: string; link_type: string; evidence_json: string; created_at: string }>;

  const upsertFounder = intelDb.prepare(UPSERT_FOUNDER_GRAPH_SQL);
  await runChunkedTxAsync(
    intelDb,
    founderLinks,
    (link) => {
      upsertFounder.run(link.source_handle, link.target_handle, link.link_type, link.evidence_json, link.created_at || nowIso, nowIso);
    },
    txBatchSize,
    opts.onChunkYield,
  );
  const teamFounderRowsSynced = await syncFounderGraphFromTeamMembersAsync(intelDb, nowIso, {
    txBatchSize,
    onChunkYield: opts.onChunkYield,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();

  // 3. Shill Cluster Refresh
  const bestClusterByTarget = buildBestShillClusters(intelDb, nowMs, nowIso, mainstreamHandles);
  await yieldToEventLoop();
  opts.onChunkYield?.();
  const upsertCluster = intelDb.prepare(UPSERT_SHILL_CLUSTER_SQL);
  await runChunkedTxAsync(
    intelDb,
    Array.from(bestClusterByTarget.entries()),
    ([target, cl]) => {
      const conf = Number(Math.min(1, (cl.members.length / 10) * (1 - cl.overlap)).toFixed(3));
      upsertCluster.run(
        `shill_${target}`, JSON.stringify(cl.members), cl.overlap, JSON.stringify([target]), conf, cl.detectedAt, nowIso,
      );
    },
    txBatchSize,
    opts.onChunkYield,
  );
  await yieldToEventLoop();
  opts.onChunkYield?.();

  // 4. Win Lineage Sync
  const syncedWins = syncWinLineage(intelDb, appDb, nowIso);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  // 5. Smart-Money Lifecycle (skipPinningRecompute=true so recompute runs ONCE async right below!)
  const smart_money_lifecycle = await runSmartMoneyLifecycleOnceAsync(intelDb, nowMs, {
    skipPinningRecompute: true,
    onChunkYield: opts.onChunkYield,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();

  let profile_recompute = null;
  let radar_tiers = null;
  try {
    profile_recompute = await recomputeAllSmartAccountProfilesAndScoresAsync(intelDb, nowIso, 80, {
      batchSize: opts.accountBatchSize,
      onChunkYield: opts.onChunkYield,
    });
    await yieldToEventLoop();
    opts.onChunkYield?.();
    radar_tiers = await assignActiveRadarTiersAsync(intelDb, nowMs, 120, {
      onChunkYield: opts.onChunkYield,
    });
  } catch { /* minimal test schema */ }

  return {
    scored_accounts: accounts.length,
    demotion_candidates: demotionCandidates,
    founder_links_synced: founderLinks.length + teamFounderRowsSynced,
    team_founder_rows_synced: teamFounderRowsSynced,
    shill_clusters_detected: bestClusterByTarget.size,
    wins_synced: syncedWins,
    smart_money_lifecycle,
    profile_recompute,
    radar_tiers,
  };
}
