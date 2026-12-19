/**
 * Chunked & Indexed Loader for Wave 13 List Context (`<= 210L`).
 * Splits `endorsement_edges` & `signal_pool` queries by active foreground handle batches (`<= 120`),
 * hitting `idx_endorsement_edges_lower_target_first_seen` & `idx_signal_pool_lower_proj_occurred`
 * with `yieldToEventLoop()` between batches in async mode.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE, yieldToEventLoop } from './event-loop-yield.js';
import { loadPlayingNowMetricsMap, type PlayingNowMetrics } from './project-playing-now.js';
import { withDbReadCache } from './read-cache.js';
import { loadActiveForegroundHandles } from './v3-list-context.js';

const HOUR_MS = 3600_000;
const DAY_MS = 86_400_000;

export interface Wave13ListContext {
  promotedAtMap: Map<string, number>;
  latestTransitionAtMap: Map<string, number>;
  latestSignalAtMap: Map<string, number>;
  earliestEvidenceMsMap: Map<string, number>;
  confirmedActionable48hSet: Set<string>;
  recent7dSmartMap: Map<string, number>;
  recent7dInsiderMap: Map<string, number>;
  totalSmartMap: Map<string, number>;
  totalInsiderMap: Map<string, number>;
  playingNowMap: Map<string, PlayingNowMetrics>;
  observationCount: number;
  parkedCount: number;
  removed7dCount: number;
}

function loadScoutMeta(intelDb: DatabaseSync): Map<string, { watery: boolean; insider: boolean }> {
  const scoutMeta = new Map<string, { watery: boolean; insider: boolean }>();
  try {
    let sRows: Array<{
      h?: string; hygiene_tier?: string; pinned_immune?: number; tier?: string;
      scout_power_score?: number; entity_type?: string; web3_purity?: number; status?: string; radar_tier?: string;
    }> = [];
    try {
      sRows = intelDb
        .prepare(
          `SELECT LOWER(handle) AS h, hygiene_tier, pinned_immune, tier, scout_power_score, entity_type,
                  COALESCE(web3_purity, 1) AS web3_purity, COALESCE(status, 'active') AS status, COALESCE(radar_tier, '') AS radar_tier
           FROM smart_accounts`,
        )
        .all() as typeof sRows;
    } catch {
      sRows = intelDb
        .prepare(`SELECT LOWER(handle) AS h, hygiene_tier, pinned_immune, tier, scout_power_score, entity_type FROM smart_accounts`)
        .all() as typeof sRows;
    }
    for (const s of sRows) {
      if (!s.h) continue;
      const st = String(s.status || 'active').toLowerCase();
      const watery =
        isDisabledSmartAccountHandle(s.h) ||
        String(s.hygiene_tier || '').toLowerCase() === 'watery' ||
        Number(s.web3_purity ?? 1) === 0 ||
        ['paused', 'rejected', 'demoted', 'inactive'].includes(st);
      const et = String(s.entity_type || '').toLowerCase();
      const activeFounder = et === 'founder_builder' && String(s.radar_tier || '').toLowerCase() !== 'vault_only';
      const insider =
        !watery &&
        (Number(s.pinned_immune || 0) === 1 || String(s.tier || '').toUpperCase() === 'S' ||
          Number(s.scout_power_score || 0) >= 75 ||
          et === 'vc_fund' || et === 'chain_official' || et === 'launchpad_exchange' || activeFounder);
      scoutMeta.set(s.h, { watery, insider });
    }
  } catch { /* ignore */ }
  return scoutMeta;
}

const addSet = (m: Map<string, Set<string>>, k: string, v: string) => {
  let s = m.get(k);
  if (!s) { s = new Set(); m.set(k, s); }
  s.add(v);
};

interface Wave13Accum {
  latestSignalAtMap: Map<string, number>;
  earliestEvidenceMsMap: Map<string, number>;
  confirmedActionable48hSet: Set<string>;
  totalSets: Map<string, Set<string>>;
  totalInsiderSets: Map<string, Set<string>>;
  recentSets: Map<string, Set<string>>;
  insiderSets: Map<string, Set<string>>;
}

function trackEarliest(map: Map<string, number>, nowMs: number, h: string, iso?: string): void {
  if (!iso) return;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs) return;
  const prev = map.get(h);
  if (prev === undefined || ms < prev) map.set(h, ms);
}

function processWave13Batch(
  intelDb: DatabaseSync,
  batch: string[],
  nowMs: number,
  nowCapIso: string,
  cutoff48hIso: string,
  cutoff72hIso: string,
  scoutMeta: Map<string, { watery: boolean; insider: boolean }>,
  acc: Wave13Accum,
): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');

  try {
    const sigRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h,
                MIN(NULLIF(event_occurred_at, '')) AS earliest_at,
                MAX(CASE WHEN event_occurred_at <= ? THEN event_occurred_at ELSE '' END) AS latest_at,
                MAX(CASE WHEN certainty = 'confirmed_actionable' AND event_occurred_at >= ? AND event_occurred_at <= ? THEN 1 ELSE 0 END) AS has_conf_48h
         FROM signal_pool
         WHERE LOWER(project_handle) IN (${ph})
           AND certainty != 'noise' AND pool_status != 'dismissed'
         GROUP BY LOWER(project_handle)`,
      )
      .all(nowCapIso, cutoff48hIso, nowCapIso, ...batch) as Array<{ h?: string; earliest_at?: string; latest_at?: string; has_conf_48h?: number }>;
    for (const r of sigRows) {
      if (!r.h) continue;
      trackEarliest(acc.earliestEvidenceMsMap, nowMs, r.h, r.earliest_at);
      if (r.latest_at) {
        const ms = Date.parse(r.latest_at);
        if (Number.isFinite(ms)) acc.latestSignalAtMap.set(r.h, ms);
      }
      if (Number(r.has_conf_48h || 0) > 0) acc.confirmedActionable48hSet.add(r.h);
    }
  } catch { /* ignore */ }

  try {
    const eRows = intelDb
      .prepare(
        `SELECT LOWER(target_handle) AS th, LOWER(entity_handle) AS eh, COALESCE(first_seen_at, '') AS first_at
         FROM endorsement_edges
         WHERE LOWER(target_handle) IN (${ph})`,
      )
      .all(...batch) as Array<{ th?: string; eh?: string; first_at?: string }>;
    for (const e of eRows) {
      if (!e.th || !e.eh || e.th === e.eh || isDisabledSmartAccountHandle(e.eh)) continue;
      const meta = scoutMeta.get(e.eh);
      if (meta?.watery) continue;
      addSet(acc.totalSets, e.th, e.eh);
      if (meta?.insider) addSet(acc.totalInsiderSets, e.th, e.eh);
      if (e.first_at) {
        trackEarliest(acc.earliestEvidenceMsMap, nowMs, e.th, e.first_at);
        if (e.first_at >= cutoff72hIso) {
          addSet(acc.recentSets, e.th, e.eh);
          if (meta?.insider) addSet(acc.insiderSets, e.th, e.eh);
        }
      }
    }
  } catch { /* ignore */ }
}

function loadTransitionsAndCounts(intelDb: DatabaseSync, cutoff7dIso: string, cutoff72hIso: string) {
  const promotedAtMap = new Map<string, number>();
  const latestTransitionAtMap = new Map<string, number>();
  try {
    const trRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, transition_type, MAX(created_at) AS latest_at
         FROM project_state_transitions WHERE created_at >= ? GROUP BY LOWER(project_handle), transition_type`,
      )
      .all(cutoff7dIso) as Array<{ h?: string; transition_type?: string; latest_at?: string }>;
    for (const r of trRows) {
      if (!r.h || !r.latest_at) continue;
      const ms = Date.parse(r.latest_at);
      if (!Number.isFinite(ms)) continue;
      if (ms > (latestTransitionAtMap.get(r.h) ?? 0)) latestTransitionAtMap.set(r.h, ms);
      if (r.transition_type === 'pool_promotion' && r.latest_at >= cutoff72hIso) promotedAtMap.set(r.h, ms);
    }
  } catch { /* ignore */ }

  let observationCount = 0;
  let parkedCount = 0;
  let removed7dCount = 0;
  try {
    observationCount = Number((intelDb.prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE pool_tier = 'observation' AND UPPER(grade) IN ('S', 'A', 'B')`).get() as { cnt?: number } | undefined)?.cnt || 0);
    parkedCount = Number((intelDb.prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE pool_tier = 'parked'`).get() as { cnt?: number } | undefined)?.cnt || 0);
    removed7dCount = Number((intelDb.prepare(`SELECT COUNT(*) AS cnt FROM projects WHERE pool_tier IN ('archived', 'dropped', 'parked', 'wild') AND updated_at >= ?`).get(cutoff7dIso) as { cnt?: number } | undefined)?.cnt || 0);
  } catch { /* ignore */ }

  return { promotedAtMap, latestTransitionAtMap, observationCount, parkedCount, removed7dCount };
}

function finalizeWave13Context(
  base: ReturnType<typeof loadTransitionsAndCounts>,
  acc: Wave13Accum,
  playingNowMap: Map<string, PlayingNowMetrics>,
): Wave13ListContext {
  const totalSmartMap = new Map<string, number>();
  const totalInsiderMap = new Map<string, number>();
  const recent7dSmartMap = new Map<string, number>();
  const recent7dInsiderMap = new Map<string, number>();
  for (const [h, s] of acc.totalSets) totalSmartMap.set(h, s.size);
  for (const [h, s] of acc.totalInsiderSets) totalInsiderMap.set(h, s.size);
  for (const [h, s] of acc.recentSets) recent7dSmartMap.set(h, s.size);
  for (const [h, s] of acc.insiderSets) recent7dInsiderMap.set(h, s.size);
  return {
    promotedAtMap: base.promotedAtMap,
    latestTransitionAtMap: base.latestTransitionAtMap,
    latestSignalAtMap: acc.latestSignalAtMap,
    earliestEvidenceMsMap: acc.earliestEvidenceMsMap,
    confirmedActionable48hSet: acc.confirmedActionable48hSet,
    recent7dSmartMap,
    recent7dInsiderMap,
    totalSmartMap,
    totalInsiderMap,
    playingNowMap,
    observationCount: base.observationCount,
    parkedCount: base.parkedCount,
    removed7dCount: base.removed7dCount,
  };
}

export function loadWave13ListContext(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): Wave13ListContext {
  if (targetHandles) return loadWave13ListContextUncached(intelDb, nowMs, targetHandles);
  return withDbReadCache(intelDb, 'w13_list_ctx', 45_000, nowMs, () => loadWave13ListContextUncached(intelDb, nowMs));
}

function loadWave13ListContextUncached(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): Wave13ListContext {
  const nowCapIso = new Date(nowMs + 300_000).toISOString();
  const cutoff48hIso = new Date(nowMs - 48 * HOUR_MS).toISOString();
  const cutoff72hIso = new Date(nowMs - 72 * HOUR_MS).toISOString();
  const cutoff7dIso = new Date(nowMs - 7 * DAY_MS).toISOString();
  const base = loadTransitionsAndCounts(intelDb, cutoff7dIso, cutoff72hIso);
  const scoutMeta = loadScoutMeta(intelDb);
  const handles = targetHandles
    ? Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)))
    : loadActiveForegroundHandles(intelDb);
  const acc: Wave13Accum = {
    latestSignalAtMap: new Map(), earliestEvidenceMsMap: new Map(), confirmedActionable48hSet: new Set(),
    totalSets: new Map(), totalInsiderSets: new Map(), recentSets: new Map(), insiderSets: new Map(),
  };
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    processWave13Batch(intelDb, batch, nowMs, nowCapIso, cutoff48hIso, cutoff72hIso, scoutMeta, acc);
  }
  const playingNowMap = loadPlayingNowMetricsMap(intelDb, nowMs);
  return finalizeWave13Context(base, acc, playingNowMap);
}

export async function loadWave13ListContextAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles: ReadonlyArray<string>,
  opts: { batchSize?: number; onBatchYield?: () => void } = {},
): Promise<Wave13ListContext> {
  const nowCapIso = new Date(nowMs + 300_000).toISOString();
  const cutoff48hIso = new Date(nowMs - 48 * HOUR_MS).toISOString();
  const cutoff72hIso = new Date(nowMs - 72 * HOUR_MS).toISOString();
  const cutoff7dIso = new Date(nowMs - 7 * DAY_MS).toISOString();
  const base = loadTransitionsAndCounts(intelDb, cutoff7dIso, cutoff72hIso);
  await yieldToEventLoop();
  const scoutMeta = loadScoutMeta(intelDb);
  const handles = Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  const acc: Wave13Accum = {
    latestSignalAtMap: new Map(), earliestEvidenceMsMap: new Map(), confirmedActionable48hSet: new Set(),
    totalSets: new Map(), totalInsiderSets: new Map(), recentSets: new Map(), insiderSets: new Map(),
  };
  const batches = chunkArray(handles, opts.batchSize ?? DEFAULT_HANDLE_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    processWave13Batch(intelDb, batches[i]!, nowMs, nowCapIso, cutoff48hIso, cutoff72hIso, scoutMeta, acc);
    if (i + 1 < batches.length) {
      opts.onBatchYield?.();
      await yieldToEventLoop();
    }
  }
  const playingNowMap = loadPlayingNowMetricsMap(intelDb, nowMs);
  return finalizeWave13Context(base, acc, playingNowMap);
}
