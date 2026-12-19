/**
 * Chunked & Indexed Context Loader for Pod 1 Smart Account Profile/Score Recomputation (`<= 195L`).
 * Eliminates full-table 681K `endorsement_edges` & 203K `scout_mentions` GROUP BY scans by
 * batching over `smart_accounts` handles (`<= 60` handles/batch) with `yieldToEventLoop()`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

export const ACCOUNT_BATCH_SIZE = 20;

export interface RawSmartAccountRow {
  handle: string;
  display_name: string;
  status: string;
  role: string;
  tier: string;
  pinned_immune: number;
  entity_type: string;
  staff_role: string;
  slot_type: string;
  ecosystem_slug: string;
  cluster_tag: string;
  scout_style: string;
  org_or_title: string;
  background_note: string;
  ecosystems_json: string;
  following_count: number | null;
  bio: string;
  hit_count: number | null;
  delta_hit_count: number | null;
  total_followed: number | null;
  role_axis: string;
  chain_tags_json: string;
  play_tags_json: string;
  social_circle: string;
  hygiene_tier: string;
  scout_power_score: number;
  watcher_quality_score: number;
  web3_purity: number;
  owner_customized: number;
}

export interface RecomputeContext {
  rows: RawSmartAccountRow[];
  scoreMap: Map<string, { earlyHits: number; sampleCount: number; wilson: number; noiseRatio: number; avgLeadHours: number }>;
  observedChainsMap: Map<string, string[]>;
  verifiedFounders: Set<string>;
  verifiedOfficials: Set<string>;
  sub3kHitsMap: Map<string, number>;
  promoAvgMap: Map<string, number>;
  shillCntMap: Map<string, number>;
}

export function parseNonEmptyJsonArray(raw: string): string[] {
  try {
    const arr = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function loadStaticRecomputeMeta(intelDb: DatabaseSync) {
  const scoreMap = new Map<string, { earlyHits: number; sampleCount: number; wilson: number; noiseRatio: number; avgLeadHours: number }>();
  try {
    const cssRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h, early_hits, sample_count, wilson_lower_95, noise_ratio, avg_lead_hours FROM compounding_source_scores`)
      .all() as Array<{ h?: string; early_hits?: number; sample_count?: number; wilson_lower_95?: number; noise_ratio?: number; avg_lead_hours?: number }>;
    for (const r of cssRows) {
      if (!r.h) continue;
      scoreMap.set(r.h, {
        earlyHits: Number(r.early_hits || 0),
        sampleCount: Number(r.sample_count || 0),
        wilson: Number(r.wilson_lower_95 || 0),
        noiseRatio: Number(r.noise_ratio || 0),
        avgLeadHours: Number(r.avg_lead_hours || 0),
      });
    }
  } catch { /* minimal schema */ }

  const verifiedFounders = new Set<string>();
  const verifiedOfficials = new Set<string>();
  try {
    try {
      for (const m of intelDb.prepare(
        `SELECT DISTINCT LOWER(m.person_handle) AS h
         FROM project_team_members m
         LEFT JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
         WHERE m.bidirectional_verified = 1 AND m.confidence >= 80
           AND COALESCE(p.pool_tier, 'featured') IN ('featured', 'tracked')
           AND UPPER(COALESCE(p.grade, 'A')) IN ('S', 'A')`,
      ).all() as Array<{ h?: string }>) {
        if (m.h) verifiedFounders.add(m.h);
      }
    } catch {
      for (const m of intelDb.prepare(`SELECT DISTINCT LOWER(person_handle) AS h FROM project_team_members WHERE bidirectional_verified = 1 AND confidence >= 80`).all() as Array<{ h?: string }>) {
        if (m.h) verifiedFounders.add(m.h);
      }
    }
    for (const cr of intelDb.prepare(`SELECT l1_official_handles_json FROM chain_rosters WHERE status = 'active'`).all() as Array<{ l1_official_handles_json?: string }>) {
      for (const h of parseNonEmptyJsonArray(cr.l1_official_handles_json || '[]')) {
        verifiedOfficials.add(h.replace(/^@+/, '').toLowerCase());
      }
    }
  } catch { /* minimal schema */ }

  const shillCntMap = new Map<string, number>();
  try {
    for (const r of intelDb.prepare(`SELECT member_handles_json FROM compounding_shill_clusters`).all() as Array<{ member_handles_json?: string }>) {
      for (const m of parseNonEmptyJsonArray(r.member_handles_json || '[]')) {
        const k = m.replace(/^@+/, '').toLowerCase();
        if (k) shillCntMap.set(k, (shillCntMap.get(k) ?? 0) + 1);
      }
    }
  } catch { /* minimal schema */ }

  const saCols = new Set(
    (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()),
  );
  const staffRoleSql = saCols.has('staff_role') ? `COALESCE(staff_role, '')` : `''`;
  const slotTypeSql = saCols.has('slot_type') ? `COALESCE(slot_type, 'core')` : `'core'`;

  const rows = intelDb
    .prepare(
      `SELECT handle, COALESCE(display_name, '') AS display_name, status, role, tier,
              COALESCE(pinned_immune, 0) AS pinned_immune,
              COALESCE(entity_type, 'community_hunter') AS entity_type,
              ${staffRoleSql} AS staff_role, ${slotTypeSql} AS slot_type,
              COALESCE(ecosystem_slug, '') AS ecosystem_slug, COALESCE(cluster_tag, '') AS cluster_tag,
              COALESCE(scout_style, '') AS scout_style, COALESCE(org_or_title, '') AS org_or_title,
              COALESCE(background_note, '') AS background_note, COALESCE(ecosystems_json, '[]') AS ecosystems_json,
              following_count, COALESCE(bio, '') AS bio, hit_count, delta_hit_count, total_followed,
              COALESCE(role_axis, '') AS role_axis, COALESCE(chain_tags_json, '[]') AS chain_tags_json,
              COALESCE(play_tags_json, '[]') AS play_tags_json, COALESCE(social_circle, '') AS social_circle,
              COALESCE(hygiene_tier, 'normal') AS hygiene_tier, COALESCE(scout_power_score, 0) AS scout_power_score,
              COALESCE(watcher_quality_score, 0) AS watcher_quality_score, COALESCE(web3_purity, 1) AS web3_purity,
              COALESCE(owner_customized, 0) AS owner_customized
       FROM smart_accounts`,
    )
    .all() as unknown as RawSmartAccountRow[];

  return { rows, scoreMap, verifiedFounders, verifiedOfficials, shillCntMap };
}

function processAccountStatsBatch(
  intelDb: DatabaseSync,
  batch: string[],
  observedChainsMap: Map<string, string[]>,
  sub3kHitsMap: Map<string, number>,
  promoAvgMap: Map<string, number>,
): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');
  try {
    const chainRows = intelDb
      .prepare(
        `SELECT LOWER(e.entity_handle) AS h, LOWER(p.chain_slug) AS slug, COUNT(*) AS cnt
         FROM endorsement_edges e
         INNER JOIN projects p ON LOWER(p.handle) = LOWER(e.target_handle)
         WHERE LOWER(e.entity_handle) IN (${ph})
           AND COALESCE(p.chain_slug, '') NOT IN ('', 'unknown', 'unknown_chain', 'unannounced', 'multichain', 'chain_agnostic')
         GROUP BY LOWER(e.entity_handle), LOWER(p.chain_slug)
         ORDER BY cnt DESC`,
      )
      .all(...batch) as Array<{ h?: string; slug?: string }>;
    for (const r of chainRows) {
      if (!r.h || !r.slug) continue;
      const list = observedChainsMap.get(r.h) ?? [];
      if (list.length < 4 && !list.includes(r.slug)) list.push(r.slug);
      observedChainsMap.set(r.h, list);
    }
  } catch { /* minimal schema */ }

  try {
    for (const r of intelDb
      .prepare(
        `SELECT LOWER(entity_handle) AS h, COUNT(DISTINCT LOWER(target_handle)) AS c
         FROM endorsement_edges
         WHERE LOWER(entity_handle) IN (${ph}) AND target_followers_at_seen > 0 AND target_followers_at_seen < 3000
         GROUP BY LOWER(entity_handle)`,
      )
      .all(...batch) as Array<{ h?: string; c?: number }>) {
      if (r.h) sub3kHitsMap.set(r.h, Number(r.c || 0));
    }
  } catch { /* minimal schema */ }

  try {
    for (const r of intelDb
      .prepare(
        `SELECT LOWER(scout_handle) AS h, AVG(COALESCE(promo_score, 0)) AS avg_p
         FROM scout_mentions
         WHERE LOWER(scout_handle) IN (${ph})
         GROUP BY LOWER(scout_handle)`,
      )
      .all(...batch) as Array<{ h?: string; avg_p?: number }>) {
      if (r.h) promoAvgMap.set(r.h, Number(r.avg_p || 0));
    }
  } catch { /* minimal schema */ }
}

export function loadRecomputeContext(intelDb: DatabaseSync): RecomputeContext {
  const base = loadStaticRecomputeMeta(intelDb);
  const observedChainsMap = new Map<string, string[]>();
  const sub3kHitsMap = new Map<string, number>();
  const promoAvgMap = new Map<string, number>();
  const handles = Array.from(new Set(base.rows.map((r) => r.handle.toLowerCase()).filter(Boolean)));
  for (const batch of chunkArray(handles, ACCOUNT_BATCH_SIZE)) {
    processAccountStatsBatch(intelDb, batch, observedChainsMap, sub3kHitsMap, promoAvgMap);
  }
  return { ...base, observedChainsMap, sub3kHitsMap, promoAvgMap };
}

export async function loadRecomputeContextAsync(
  intelDb: DatabaseSync,
  opts: { batchSize?: number; onChunkYield?: () => void } = {},
): Promise<RecomputeContext> {
  const base = loadStaticRecomputeMeta(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();
  const observedChainsMap = new Map<string, string[]>();
  const sub3kHitsMap = new Map<string, number>();
  const promoAvgMap = new Map<string, number>();
  const handles = Array.from(new Set(base.rows.map((r) => r.handle.toLowerCase()).filter(Boolean)));
  const batchSize = Math.max(5, Math.min(60, Math.floor(opts.batchSize ?? ACCOUNT_BATCH_SIZE)));
  const batches = chunkArray(handles, batchSize);
  for (let i = 0; i < batches.length; i += 1) {
    processAccountStatsBatch(intelDb, batches[i]!, observedChainsMap, sub3kHitsMap, promoAvgMap);
    if (i + 1 < batches.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }
  return { ...base, observedChainsMap, sub3kHitsMap, promoAvgMap };
}

export async function loadWinnerEarlyHuntersIndexedAsync(
  intelDb: DatabaseSync,
  limit = 15,
  opts: { batchSize?: number; onChunkYield?: () => void } = {},
): Promise<Array<{ h: string; win_cnt: number }>> {
  const winnerHandles = new Set<string>();
  for (const p of intelDb.prepare(`SELECT LOWER(handle) AS h FROM projects WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) = 'S' LIMIT 200`).all() as Array<{ h?: string }>) {
    if (p.h) winnerHandles.add(p.h);
  }
  try {
    for (const f of intelDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM owner_feedback WHERE feedback_kind = 'good' LIMIT 200`).all() as Array<{ h?: string }>) {
      if (f.h) winnerHandles.add(f.h);
    }
  } catch { /* owner_feedback optional in minimal schema */ }
  const winList = Array.from(winnerHandles);
  if (winList.length === 0) return [];
  const counts = new Map<string, Set<string>>();
  const batches = chunkArray(winList, Math.max(20, Math.floor(opts.batchSize ?? 80)));
  for (let i = 0; i < batches.length; i += 1) {
    const batch = batches[i]!;
    const ph = batch.map(() => '?').join(',');
    const rows = intelDb
      .prepare(`SELECT LOWER(scout_handle) AS sh, LOWER(target_handle) AS th FROM scout_mentions WHERE LOWER(target_handle) IN (${ph})`)
      .all(...batch) as Array<{ sh?: string; th?: string }>;
    for (const r of rows) {
      if (!r.sh || !r.th) continue;
      let s = counts.get(r.sh);
      if (!s) { s = new Set(); counts.set(r.sh, s); }
      s.add(r.th);
    }
    if (i + 1 < batches.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }
  return Array.from(counts.entries())
    .map(([h, s]) => ({ h, win_cnt: s.size }))
    .filter((x) => x.win_cnt >= 1)
    .sort((a, b) => b.win_cnt - a.win_cnt)
    .slice(0, limit);
}

export function loadWinnerEarlyHuntersIndexed(intelDb: DatabaseSync, limit = 15): Array<{ h: string; win_cnt: number }> {
  const winnerHandles = new Set<string>();
  for (const p of intelDb.prepare(`SELECT LOWER(handle) AS h FROM projects WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) = 'S' LIMIT 200`).all() as Array<{ h?: string }>) {
    if (p.h) winnerHandles.add(p.h);
  }
  try {
    for (const f of intelDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM owner_feedback WHERE feedback_kind = 'good' LIMIT 200`).all() as Array<{ h?: string }>) {
      if (f.h) winnerHandles.add(f.h);
    }
  } catch { /* owner_feedback optional in minimal schema */ }
  const winList = Array.from(winnerHandles);
  if (winList.length === 0) return [];
  const counts = new Map<string, Set<string>>();
  for (const batch of chunkArray(winList, 120)) {
    const ph = batch.map(() => '?').join(',');
    const rows = intelDb
      .prepare(`SELECT LOWER(scout_handle) AS sh, LOWER(target_handle) AS th FROM scout_mentions WHERE LOWER(target_handle) IN (${ph})`)
      .all(...batch) as Array<{ sh?: string; th?: string }>;
    for (const r of rows) {
      if (!r.sh || !r.th) continue;
      let s = counts.get(r.sh);
      if (!s) { s = new Set(); counts.set(r.sh, s); }
      s.add(r.th);
    }
  }
  return Array.from(counts.entries())
    .map(([h, s]) => ({ h, win_cnt: s.size }))
    .filter((x) => x.win_cnt >= 1)
    .sort((a, b) => b.win_cnt - a.win_cnt)
    .slice(0, limit);
}
