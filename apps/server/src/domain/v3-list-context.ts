/**
 * Reson V3 Wave 2A — Batched & Chunked List Enrichment Context Loader (`<= 270` lines).
 * Queries active foreground handles in batches (`<= 120` handles/batch) via indexed `LOWER(target_handle) IN (...)`
 * instead of scanning 681K `endorsement_edges` / 203K `scout_mentions` across parked/archived rows.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE, yieldToEventLoop } from './event-loop-yield.js';
import { type ProjectCampaignRow } from './project-campaigns.js';
import type { ProjectRow } from './project-types.js';
import { withDbReadCache } from './read-cache.js';

const HOUR_MS = 3_600_000;

export interface V3ListEnrichmentContext {
  activeCampaignsByHandle: Map<string, ProjectCampaignRow>;
  activeFeaturedCampaignsByHandle: Map<string, ProjectCampaignRow>;
  auditByHandle: Map<string, { firstObservedAt: string | null; surfacedAt: string | null }>;
  hunters24hByHandle: Map<string, number>;
  independentSignalCountByHandle: Map<string, number>;
  signalSourcesByHandle: Map<string, Set<string>>;
  mentionRiskByHandle: Map<string, { hasRef: boolean; hasSameSourceRtOnly: boolean }>;
}

export function loadActiveForegroundHandles(intelDb: DatabaseSync): string[] {
  try {
    const rows = intelDb
      .prepare(
        `SELECT LOWER(handle) AS h FROM projects
         WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(grade) IN ('S', 'A', 'B')`,
      )
      .all() as Array<{ h?: string }>;
    return Array.from(new Set(rows.map((r) => String(r.h || '').trim()).filter(Boolean)));
  } catch {
    return [];
  }
}

export function loadActiveCampaignMaps(intelDb: DatabaseSync, nowMs: number) {
  // Pure read (zero DB write side-effect on reson-web): Worker `campaign_state_sync` persists `ended`.
  const nowIso = new Date(nowMs).toISOString();
  const activeCampaignsByHandle = new Map<string, ProjectCampaignRow>();
  const activeFeaturedCampaignsByHandle = new Map<string, ProjectCampaignRow>();
  try {
    const rows = intelDb.prepare(`
      SELECT * FROM project_campaigns
      WHERE status NOT IN ('ended', 'full', 'cancelled')
        AND (ends_at IS NULL OR ends_at = '' OR ends_at > ?)
      ORDER BY featured_eligible DESC, CASE WHEN starts_at IS NULL OR starts_at = '' THEN 1 ELSE 0 END ASC, starts_at ASC
    `).all(nowIso) as unknown as ProjectCampaignRow[];
    for (const c of rows) {
      const h = String(c.project_handle || '').toLowerCase();
      if (!h) continue;
      if (!activeCampaignsByHandle.has(h)) activeCampaignsByHandle.set(h, c);
      if (Number(c.featured_eligible || 0) === 1 && !activeFeaturedCampaignsByHandle.has(h)) {
        activeFeaturedCampaignsByHandle.set(h, c);
      }
    }
  } catch { /* minimal schema */ }
  return { activeCampaignsByHandle, activeFeaturedCampaignsByHandle };
}

function loadRoleByAccount(intelDb: DatabaseSync): Map<string, { signalRole: string; circle: string; excluded: boolean }> {
  const roleByAccount = new Map<string, { signalRole: string; circle: string; excluded: boolean }>();
  try {
    let sRows: Array<{ h?: string; sr?: string; et?: string; pur?: number; st?: string; hyg?: string }> = [];
    try {
      sRows = intelDb
        .prepare(
          `SELECT LOWER(handle) AS h, COALESCE(signal_role, 'standard') AS sr, COALESCE(entity_type, 'kol') AS et,
                  COALESCE(web3_purity, 1) AS pur, COALESCE(status, 'active') AS st, COALESCE(hygiene_tier, 'normal') AS hyg
           FROM smart_accounts`,
        )
        .all() as typeof sRows;
    } catch {
      sRows = intelDb
        .prepare(`SELECT LOWER(handle) AS h, COALESCE(signal_role, 'standard') AS sr, COALESCE(entity_type, 'kol') AS et FROM smart_accounts`)
        .all() as typeof sRows;
    }
    for (const s of sRows) {
      if (!s.h) continue;
      const st = String(s.st || 'active').toLowerCase();
      const excluded = isDisabledSmartAccountHandle(s.h) || Number(s.pur ?? 1) === 0 || ['paused', 'rejected', 'demoted', 'inactive'].includes(st) || String(s.hyg || '').toLowerCase() === 'watery';
      roleByAccount.set(s.h, { signalRole: String(s.sr || 'standard').toLowerCase(), circle: String(s.et || 'kol').toLowerCase(), excluded });
    }
  } catch { /* minimal schema */ }
  return roleByAccount;
}

const addSet = (m: Map<string, Set<string>>, k: string, v: string) => {
  let s = m.get(k);
  if (!s) { s = new Set(); m.set(k, s); }
  s.add(v);
};

interface MutableV3Accum {
  auditByHandle: Map<string, { firstObservedAt: string | null; surfacedAt: string | null }>;
  hunters24hSets: Map<string, Set<string>>;
  indSignalSets: Map<string, Set<string>>;
  circlesByHandle: Map<string, Set<string>>;
  signalSourcesByHandle: Map<string, Set<string>>;
  seenOriginPerProj: Map<string, Set<string>>;
  statsPerProj: Map<string, { org: number; rt: number; ref: boolean }>;
}

function processV3HandleBatch(
  intelDb: DatabaseSync,
  batch: string[],
  cutoff24hIso: string,
  roleByAccount: Map<string, { signalRole: string; circle: string; excluded: boolean }>,
  acc: MutableV3Accum,
): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');

  try {
    const aRows = intelDb.prepare(`
      SELECT LOWER(project_handle) AS h,
             MIN(NULLIF(first_observed_at, '')) AS first_at,
             MAX(NULLIF(surfaced_at, '')) AS surf_at
      FROM discovery_audit_records
      WHERE LOWER(project_handle) IN (${ph})
      GROUP BY LOWER(project_handle)
    `).all(...batch) as Array<{ h?: string; first_at?: string; surf_at?: string }>;
    for (const a of aRows) {
      if (a.h) acc.auditByHandle.set(a.h, { firstObservedAt: a.first_at || null, surfacedAt: a.surf_at || null });
    }
  } catch { /* minimal schema */ }

  try {
    const eRows = intelDb.prepare(`
      SELECT LOWER(target_handle) AS th, LOWER(entity_handle) AS eh, COALESCE(first_seen_at, '') AS fa
      FROM endorsement_edges
      WHERE LOWER(target_handle) IN (${ph})
    `).all(...batch) as Array<{ th?: string; eh?: string; fa?: string }>;
    for (const e of eRows) {
      if (!e.th || !e.eh || e.th === e.eh || isDisabledSmartAccountHandle(e.eh)) continue;
      const meta = roleByAccount.get(e.eh);
      if (meta?.excluded) continue;
      addSet(acc.indSignalSets, e.th, e.eh);
      if (e.fa && e.fa >= cutoff24hIso) addSet(acc.hunters24hSets, e.th, e.eh);
      if (meta) {
        addSet(acc.circlesByHandle, e.th, meta.circle);
        if (meta.signalRole === 'trusted_hunter') addSet(acc.signalSourcesByHandle, e.th, 'trusted_hunter');
        if (meta.signalRole === 'catchup_scout') addSet(acc.signalSourcesByHandle, e.th, 'catchup_scout');
      }
    }
  } catch { /* minimal schema */ }

  try {
    const mRows = intelDb.prepare(`
      SELECT LOWER(target_handle) AS mh, LOWER(scout_handle) AS sh, COALESCE(posted_at, '') AS pa,
             COALESCE(is_repost, 0) AS is_rt, COALESCE(has_referral_or_promo, 0) AS has_ref, COALESCE(origin_tweet_id, '') AS oid
      FROM scout_mentions
      WHERE LOWER(target_handle) IN (${ph})
    `).all(...batch) as Array<{ mh?: string; sh?: string; pa?: string; is_rt?: number; has_ref?: number; oid?: string }>;
    for (const m of mRows) {
      if (!m.mh || !m.sh || isDisabledSmartAccountHandle(m.sh)) continue;
      const st = acc.statsPerProj.get(m.mh) ?? { org: 0, rt: 0, ref: false };
      if (Number(m.has_ref || 0) === 1) st.ref = true;
      let originSet = acc.seenOriginPerProj.get(m.mh);
      if (!originSet) { originSet = new Set(); acc.seenOriginPerProj.set(m.mh, originSet); }
      const oid = String(m.oid || '');
      const isSameOriginRt = Boolean(oid) && originSet.has(oid);
      if (oid) originSet.add(oid);
      if (Number(m.is_rt || 0) === 1 || isSameOriginRt) {
        st.rt += 1;
      } else {
        const meta = roleByAccount.get(m.sh);
        if (meta?.excluded) { acc.statsPerProj.set(m.mh, st); continue; }
        st.org += 1;
        addSet(acc.indSignalSets, m.mh, m.sh);
        addSet(acc.signalSourcesByHandle, m.mh, 'original_post');
        if (m.pa && m.pa >= cutoff24hIso) addSet(acc.hunters24hSets, m.mh, m.sh);
        if (meta) {
          addSet(acc.circlesByHandle, m.mh, meta.circle);
          if (meta.signalRole === 'trusted_hunter') addSet(acc.signalSourcesByHandle, m.mh, 'trusted_hunter');
          if (meta.signalRole === 'catchup_scout') addSet(acc.signalSourcesByHandle, m.mh, 'catchup_scout');
        }
      }
      acc.statsPerProj.set(m.mh, st);
    }
  } catch { /* minimal schema */ }
}

function finalizeV3Context(
  activeCampaignsByHandle: Map<string, ProjectCampaignRow>,
  activeFeaturedCampaignsByHandle: Map<string, ProjectCampaignRow>,
  acc: MutableV3Accum,
): V3ListEnrichmentContext {
  const mentionRiskByHandle = new Map<string, { hasRef: boolean; hasSameSourceRtOnly: boolean }>();
  for (const [h, st] of acc.statsPerProj) {
    mentionRiskByHandle.set(h, { hasRef: st.ref, hasSameSourceRtOnly: st.rt > 0 && st.org === 0 });
  }
  for (const [h, circles] of acc.circlesByHandle) {
    if (circles.size >= 2) addSet(acc.signalSourcesByHandle, h, 'cross_circle');
  }
  const hunters24hByHandle = new Map<string, number>();
  for (const [h, s] of acc.hunters24hSets) hunters24hByHandle.set(h, s.size);
  const independentSignalCountByHandle = new Map<string, number>();
  for (const [h, s] of acc.indSignalSets) independentSignalCountByHandle.set(h, s.size);

  return {
    activeCampaignsByHandle,
    activeFeaturedCampaignsByHandle,
    auditByHandle: acc.auditByHandle,
    hunters24hByHandle,
    independentSignalCountByHandle,
    signalSourcesByHandle: acc.signalSourcesByHandle,
    mentionRiskByHandle,
  };
}

function createEmptyAccum(): MutableV3Accum {
  return {
    auditByHandle: new Map(),
    hunters24hSets: new Map(),
    indSignalSets: new Map(),
    circlesByHandle: new Map(),
    signalSourcesByHandle: new Map(),
    seenOriginPerProj: new Map(),
    statsPerProj: new Map(),
  };
}

export function loadV3ListEnrichmentContext(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): V3ListEnrichmentContext {
  if (targetHandles) {
    return loadV3ListEnrichmentContextUncached(intelDb, nowMs, targetHandles);
  }
  return withDbReadCache(intelDb, 'discover:v3_list_ctx_v1', 45_000, nowMs, () =>
    loadV3ListEnrichmentContextUncached(intelDb, nowMs),
  );
}

function loadV3ListEnrichmentContextUncached(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): V3ListEnrichmentContext {
  const { activeCampaignsByHandle, activeFeaturedCampaignsByHandle } = loadActiveCampaignMaps(intelDb, nowMs);
  const handles = targetHandles
    ? Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)))
    : Array.from(new Set([...loadActiveForegroundHandles(intelDb), ...activeFeaturedCampaignsByHandle.keys()]));
  const roleByAccount = loadRoleByAccount(intelDb);
  const cutoff24hIso = new Date(nowMs - 24 * HOUR_MS).toISOString();
  const acc = createEmptyAccum();
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    processV3HandleBatch(intelDb, batch, cutoff24hIso, roleByAccount, acc);
  }
  return finalizeV3Context(activeCampaignsByHandle, activeFeaturedCampaignsByHandle, acc);
}

export async function loadV3ListEnrichmentContextAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles: ReadonlyArray<string>,
  opts: {
    activeCampaignsByHandle?: Map<string, ProjectCampaignRow>;
    activeFeaturedCampaignsByHandle?: Map<string, ProjectCampaignRow>;
    batchSize?: number;
    onBatchYield?: () => void;
  } = {},
): Promise<V3ListEnrichmentContext> {
  const camps = opts.activeCampaignsByHandle && opts.activeFeaturedCampaignsByHandle
    ? { activeCampaignsByHandle: opts.activeCampaignsByHandle, activeFeaturedCampaignsByHandle: opts.activeFeaturedCampaignsByHandle }
    : loadActiveCampaignMaps(intelDb, nowMs);
  const handles = Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  const roleByAccount = loadRoleByAccount(intelDb);
  const cutoff24hIso = new Date(nowMs - 24 * HOUR_MS).toISOString();
  const acc = createEmptyAccum();
  const batches = chunkArray(handles, opts.batchSize ?? DEFAULT_HANDLE_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    processV3HandleBatch(intelDb, batches[i]!, cutoff24hIso, roleByAccount, acc);
    if (i + 1 < batches.length) {
      opts.onBatchYield?.();
      await yieldToEventLoop();
    }
  }
  return finalizeV3Context(camps.activeCampaignsByHandle, camps.activeFeaturedCampaignsByHandle, acc);
}

export function loadExtraCampaignProjectRows(
  intelDb: DatabaseSync,
  existingHandles: ReadonlySet<string>,
  v3Ctx: Pick<V3ListEnrichmentContext, 'activeFeaturedCampaignsByHandle'>,
): ProjectRow[] {
  const missing = [...v3Ctx.activeFeaturedCampaignsByHandle.keys()].filter((h) => !existingHandles.has(h));
  if (missing.length === 0) return [];
  const out: ProjectRow[] = [];
  for (const batch of chunkArray(missing, DEFAULT_HANDLE_BATCH_SIZE)) {
    const placeholders = batch.map(() => '?').join(', ');
    try {
      const rows = intelDb
        .prepare(`SELECT * FROM projects WHERE LOWER(handle) IN (${placeholders}) AND UPPER(COALESCE(grade, '')) != 'REJECT'`)
        .all(...batch) as unknown as ProjectRow[];
      out.push(...rows);
    } catch { /* minimal schema */ }
  }
  return out;
}

function appendMilestonesBatch<T extends { project_handle: string }>(
  intelDb: DatabaseSync,
  batch: string[],
  msByHandle: Map<string, T[]>,
): void {
  const ph = batch.map(() => '?').join(',');
  try {
    const msRows = intelDb
      .prepare(`SELECT * FROM project_milestones WHERE LOWER(project_handle) IN (${ph}) AND status != 'ended'`)
      .all(...batch) as unknown as T[];
    for (const m of msRows) {
      const h = String(m.project_handle || '').toLowerCase();
      if (!h) continue;
      const list = msByHandle.get(h) ?? [];
      list.push(m);
      msByHandle.set(h, list);
    }
  } catch { /* minimal schema */ }
}

export function loadMilestonesForHandlesSync<T extends { project_handle: string }>(
  intelDb: DatabaseSync,
  handles: ReadonlyArray<string>,
): Map<string, T[]> {
  const msByHandle = new Map<string, T[]>();
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    appendMilestonesBatch(intelDb, batch, msByHandle);
  }
  return msByHandle;
}

export async function loadMilestonesForHandlesAsync<T extends { project_handle: string }>(
  intelDb: DatabaseSync,
  handles: ReadonlyArray<string>,
  onBatchYield?: () => void,
): Promise<Map<string, T[]>> {
  const msByHandle = new Map<string, T[]>();
  const batches = chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    appendMilestonesBatch(intelDb, batches[i]!, msByHandle);
    if (i + 1 < batches.length) {
      onBatchYield?.();
      await yieldToEventLoop();
    }
  }
  return msByHandle;
}
