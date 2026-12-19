/**
 * Chunked & Indexed Edge Aggregation + Transaction Helpers for `compounding_moat` (`<= 120L`).
 * Eliminates the 681K `endorsement_edges` x 40K `projects` full-table JOIN and giant sync writes.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isMajorInfraOrChainHandle } from '@reson/core';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

const TRUE_BAD_SCAM_RE =
  /诈骗|换皮|买号|钓鱼|貔貅|假冒|仿盘|反撸|纯抽奖|水号引流|土狗盘|资金盘|\b(?:scam|phishing|honeypot|rug\s*pull|rugged|impersonat)/i;
const BENIGN_DROP_ENTITY_RE =
  /成熟公链官方号|蓝筹基础设施|已成熟\/发币老协议|成熟品牌常规营销|个人(?:账号|观点|开发者|高管|交易观点|\s*KOL)|创始人个人|纯\s*Web2|非加密项目|媒体与播客|访谈型|传统资产管理|播客主持人|官方(?:生态|开发者|加密业务|公告|账号)|中心化交易所|上市券商|场外\s*OTC|做市流动性|宣布关停|品牌更名|非可参与的链上项目|非独立项目|诈骗.{0,8}(?:情报|预警|监测|拦截|防护)/i;

export const COMPOUNDING_ACCOUNT_BATCH_SIZE = 20;
export const COMPOUNDING_TX_BATCH_SIZE = 80;
export const COMPOUNDING_LEAD_TARGET_BATCH_SIZE = 60;

export function runInTx<T>(db: DatabaseSync, fn: () => T): T {
  let began = false;
  try { db.exec('BEGIN IMMEDIATE'); began = true; } catch { /* already in tx */ }
  try {
    const res = fn();
    if (began) db.exec('COMMIT');
    return res;
  } catch (err) {
    if (began) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } }
    throw err;
  }
}

export async function runChunkedTxAsync<T>(
  db: DatabaseSync,
  items: ReadonlyArray<T>,
  fn: (item: T) => void,
  batchSize = COMPOUNDING_TX_BATCH_SIZE,
  onChunkYield?: () => void,
): Promise<void> {
  const batches = chunkArray(items, batchSize);
  for (let i = 0; i < batches.length; i += 1) {
    const slice = batches[i]!;
    runInTx(db, () => {
      for (const item of slice) fn(item);
    });
    if (i + 1 < batches.length) {
      await yieldToEventLoop();
      onChunkYield?.();
    }
  }
}

export interface AccountEdgeAggMaps {
  liveHitsMap: Map<string, number>;
  liveTrueBadRejMap: Map<string, number>;
  benignDropsMap: Map<string, number>;
  avgLeadHoursMap: Map<string, number>;
}

function accumulateLeadHoursForTargetRows(
  rows: ReadonlyArray<{ th?: string; eh?: string; first_seen_at?: string }>,
  sumMap: Map<string, number>,
  cntMap: Map<string, number>,
): void {
  const byTarget = new Map<string, Array<{ eh: string; ms: number }>>();
  for (const r of rows) {
    if (!r.th || !r.eh) continue;
    const ms = Date.parse(r.first_seen_at || '');
    if (!Number.isFinite(ms) || ms <= 0) continue;
    const list = byTarget.get(r.th) ?? [];
    list.push({ eh: r.eh, ms });
    byTarget.set(r.th, list);
  }
  for (const list of byTarget.values()) {
    if (list.length < 2) continue;
    list.sort((a, b) => a.ms - b.ms);
    const refIdx = Math.min(list.length - 1, Math.max(1, Math.min(2, Math.floor(list.length / 2))));
    const refMs = list[refIdx]!.ms;
    for (const item of list) {
      const leadH = item.ms < refMs ? Math.min(168, (refMs - item.ms) / 3_600_000) : 0;
      sumMap.set(item.eh, (sumMap.get(item.eh) ?? 0) + leadH);
      cntMap.set(item.eh, (cntMap.get(item.eh) ?? 0) + 1);
    }
  }
}

function finalizeAvgLeadHoursMap(sumMap: Map<string, number>, cntMap: Map<string, number>): Map<string, number> {
  const out = new Map<string, number>();
  for (const [eh, sum] of sumMap) {
    const cnt = cntMap.get(eh) ?? 1;
    out.set(eh, Number((sum / cnt).toFixed(2)));
  }
  return out;
}

function listFeaturedSATargetHandles(intelDb: DatabaseSync): string[] {
  try {
    return (intelDb.prepare(`
      SELECT DISTINCT LOWER(handle) AS h
      FROM projects
      WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
    `).all() as Array<{ h?: string }>).map((r) => String(r.h || '')).filter(Boolean);
  } catch {
    return [];
  }
}

function queryLeadHourRowsForTargets(
  intelDb: DatabaseSync,
  targets: ReadonlyArray<string>,
): Array<{ th?: string; eh?: string; first_seen_at?: string }> {
  if (targets.length === 0) return [];
  const ph = targets.map(() => '?').join(',');
  return intelDb.prepare(`
    SELECT LOWER(target_handle) AS th, LOWER(entity_handle) AS eh, first_seen_at
    FROM endorsement_edges
    WHERE LOWER(target_handle) IN (${ph})
      AND first_seen_at IS NOT NULL AND first_seen_at != ''
  `).all(...targets) as Array<{ th?: string; eh?: string; first_seen_at?: string }>;
}

function computeAvgLeadHoursMap(intelDb: DatabaseSync): Map<string, number> {
  const sumMap = new Map<string, number>();
  const cntMap = new Map<string, number>();
  try {
    const targets = listFeaturedSATargetHandles(intelDb);
    for (const slice of chunkArray(targets, COMPOUNDING_LEAD_TARGET_BATCH_SIZE)) {
      accumulateLeadHoursForTargetRows(queryLeadHourRowsForTargets(intelDb, slice), sumMap, cntMap);
    }
  } catch { /* minimal test schema */ }
  return finalizeAvgLeadHoursMap(sumMap, cntMap);
}

export async function computeAvgLeadHoursMapAsync(
  intelDb: DatabaseSync,
  opts: { targetBatchSize?: number; onChunkYield?: () => void } = {},
): Promise<Map<string, number>> {
  const sumMap = new Map<string, number>();
  const cntMap = new Map<string, number>();
  try {
    const targets = listFeaturedSATargetHandles(intelDb);
    const batchSize = Math.max(10, Math.floor(opts.targetBatchSize ?? COMPOUNDING_LEAD_TARGET_BATCH_SIZE));
    const batches = chunkArray(targets, batchSize);
    for (let i = 0; i < batches.length; i += 1) {
      accumulateLeadHoursForTargetRows(queryLeadHourRowsForTargets(intelDb, batches[i]!), sumMap, cntMap);
      if (i + 1 < batches.length) {
        await yieldToEventLoop();
        opts.onChunkYield?.();
      }
    }
  } catch { /* minimal test schema */ }
  return finalizeAvgLeadHoursMap(sumMap, cntMap);
}

function processEdgeStatsBatch(intelDb: DatabaseSync, batch: string[], maps: AccountEdgeAggMaps): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');
  let edgeRows: Array<{
    h: string; target: string; pool_tier: string; grade: string;
    bought: number; one_liner_zh: string; pool_reason_zh: string;
  }> = [];
  try {
    try {
      edgeRows = intelDb.prepare(`
        SELECT LOWER(e.entity_handle) AS h, LOWER(p.handle) AS target, p.pool_tier, p.grade,
               COALESCE(p.bought_account_score, 0) AS bought,
               COALESCE(p.one_liner_zh, '') AS one_liner_zh,
               COALESCE(p.pool_reason_zh, '') AS pool_reason_zh
        FROM endorsement_edges e
        INNER JOIN projects p ON LOWER(p.handle) = LOWER(e.target_handle)
        WHERE LOWER(e.entity_handle) IN (${ph})
      `).all(...batch) as typeof edgeRows;
    } catch {
      edgeRows = intelDb.prepare(`
        SELECT LOWER(e.entity_handle) AS h, LOWER(p.handle) AS target, p.pool_tier, p.grade,
               0 AS bought, '' AS one_liner_zh, '' AS pool_reason_zh
        FROM endorsement_edges e
        INNER JOIN projects p ON LOWER(p.handle) = LOWER(e.target_handle)
        WHERE LOWER(e.entity_handle) IN (${ph})
      `).all(...batch) as typeof edgeRows;
    }
    for (const r of edgeRows) {
      if (!r.h) continue;
      const g = String(r.grade || '').toUpperCase();
      const tier = String(r.pool_tier || '').toLowerCase();
      if ((tier === 'featured' || tier === 'tracked') && (g === 'S' || g === 'A')) {
        maps.liveHitsMap.set(r.h, (maps.liveHitsMap.get(r.h) ?? 0) + 1);
      } else if (g === 'REJECT' || tier === 'dropped') {
        const summaryText = `${r.pool_reason_zh} ${r.one_liner_zh}`;
        const isBenign = isMajorInfraOrChainHandle(r.target) || BENIGN_DROP_ENTITY_RE.test(summaryText);
        const isTrueBad = !isBenign && (Number(r.bought || 0) >= 60 || TRUE_BAD_SCAM_RE.test(summaryText));
        if (isTrueBad) maps.liveTrueBadRejMap.set(r.h, (maps.liveTrueBadRejMap.get(r.h) ?? 0) + 1);
        else maps.benignDropsMap.set(r.h, (maps.benignDropsMap.get(r.h) ?? 0) + 1);
      }
    }
  } catch { /* minimal test schema */ }
}

export function loadAccountEdgeAggSync(intelDb: DatabaseSync, accountHandles: ReadonlyArray<string>): AccountEdgeAggMaps {
  const maps: AccountEdgeAggMaps = {
    liveHitsMap: new Map(), liveTrueBadRejMap: new Map(), benignDropsMap: new Map(),
    avgLeadHoursMap: computeAvgLeadHoursMap(intelDb),
  };
  const unique = Array.from(new Set(accountHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  for (const batch of chunkArray(unique, COMPOUNDING_ACCOUNT_BATCH_SIZE)) {
    processEdgeStatsBatch(intelDb, batch, maps);
  }
  return maps;
}

export async function loadAccountEdgeAggAsync(
  intelDb: DatabaseSync,
  accountHandles: ReadonlyArray<string>,
  opts: { batchSize?: number; targetBatchSize?: number; onChunkYield?: () => void } = {},
): Promise<AccountEdgeAggMaps> {
  const avgLeadHoursMap = await computeAvgLeadHoursMapAsync(intelDb, {
    targetBatchSize: opts.targetBatchSize,
    onChunkYield: opts.onChunkYield,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();
  const maps: AccountEdgeAggMaps = {
    liveHitsMap: new Map(), liveTrueBadRejMap: new Map(), benignDropsMap: new Map(),
    avgLeadHoursMap,
  };
  const unique = Array.from(new Set(accountHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  const batchSize = Math.max(5, Math.min(60, Math.floor(opts.batchSize ?? COMPOUNDING_ACCOUNT_BATCH_SIZE)));
  const batches = chunkArray(unique, batchSize);
  for (let i = 0; i < batches.length; i += 1) {
    processEdgeStatsBatch(intelDb, batches[i]!, maps);
    if (i + 1 < batches.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }
  return maps;
}

export interface OwnerFeedbackMaps {
  ownerNoiseMap: Map<string, number>;
  ownerTrackedBoostMap: Map<string, number>;
}

function readOwnerProjectHandleSets(appDb?: DatabaseSync | null): { tracked: string[]; muted: string[] } {
  if (!appDb) return { tracked: [], muted: [] };
  try {
    const stRows = appDb.prepare(
      `SELECT LOWER(project_handle) AS ph, work_state, COALESCE(muted_at, '') AS ma FROM user_project_states`,
    ).all() as Array<{ ph?: string; work_state?: string; ma?: string }>;
    const trackedSet = new Set<string>();
    const mutedSet = new Set<string>();
    for (const s of stRows) {
      if (!s.ph) continue;
      if (s.work_state === 'tracking') trackedSet.add(s.ph);
      else if (s.work_state === 'skipped' || s.ma) mutedSet.add(s.ph);
    }
    return { tracked: Array.from(trackedSet), muted: Array.from(mutedSet) };
  } catch {
    return { tracked: [], muted: [] };
  }
}

function creditOwnerStateSlice(
  intelDb: DatabaseSync,
  slice: ReadonlyArray<string>,
  map: Map<string, number>,
  delta: number,
): void {
  if (slice.length === 0) return;
  const ph = slice.map(() => '?').join(',');
  const edges = intelDb.prepare(
    `SELECT LOWER(entity_handle) AS eh, LOWER(target_handle) AS th FROM endorsement_edges
     WHERE LOWER(target_handle) IN (${ph}) ORDER BY first_seen_at ASC`,
  ).all(...slice) as Array<{ eh?: string; th?: string }>;
  const perProj = new Map<string, number>();
  for (const e of edges) {
    if (!e.eh || !e.th) continue;
    const c = perProj.get(e.th) ?? 0;
    if (c >= 5) continue;
    perProj.set(e.th, c + 1);
    map.set(e.eh, (map.get(e.eh) ?? 0) + delta);
  }
}

function applyOwnerFeedbackNoise(intelDb: DatabaseSync, ownerNoiseMap: Map<string, number>): void {
  try {
    const fbRows = intelDb.prepare(`
      SELECT target_type, target_id, attribution_json FROM owner_feedback
      WHERE feedback_kind = 'noise' AND status != 'rolled_back'
    `).all() as Array<{ target_type?: string; target_id?: string; attribution_json?: string }>;
    for (const fb of fbRows) {
      const seen = new Set<string>();
      if (fb.target_type === 'source' && fb.target_id) seen.add(fb.target_id.replace(/^@+/, '').toLowerCase());
      try {
        const attr = JSON.parse(fb.attribution_json || '{}') as { sources?: unknown[]; handles?: unknown[]; smart_accounts?: unknown[] };
        for (const s of [...(attr.sources ?? []), ...(attr.handles ?? []), ...(attr.smart_accounts ?? [])]) {
          const h = String(s || '').trim().replace(/^@+/, '').toLowerCase();
          if (h) seen.add(h);
        }
      } catch { /* ignore malformed json */ }
      for (const h of seen) ownerNoiseMap.set(h, (ownerNoiseMap.get(h) ?? 0) + 1);
    }
  } catch { /* minimal test schema */ }
}

export function loadOwnerFeedbackMapsSync(intelDb: DatabaseSync, appDb?: DatabaseSync | null): OwnerFeedbackMaps {
  const ownerNoiseMap = new Map<string, number>();
  const ownerTrackedBoostMap = new Map<string, number>();
  try {
    const { tracked, muted } = readOwnerProjectHandleSets(appDb);
    for (const slice of chunkArray(tracked, 80)) creditOwnerStateSlice(intelDb, slice, ownerTrackedBoostMap, 1.5);
    for (const slice of chunkArray(muted, 80)) creditOwnerStateSlice(intelDb, slice, ownerNoiseMap, 0.5);
  } catch { /* minimal appDb schema */ }
  applyOwnerFeedbackNoise(intelDb, ownerNoiseMap);
  return { ownerNoiseMap, ownerTrackedBoostMap };
}

export async function loadOwnerFeedbackMapsAsync(
  intelDb: DatabaseSync,
  appDb?: DatabaseSync | null,
  opts: { onChunkYield?: () => void } = {},
): Promise<OwnerFeedbackMaps> {
  const ownerNoiseMap = new Map<string, number>();
  const ownerTrackedBoostMap = new Map<string, number>();
  try {
    const { tracked, muted } = readOwnerProjectHandleSets(appDb);
    const trackedBatches = chunkArray(tracked, 80);
    for (let i = 0; i < trackedBatches.length; i += 1) {
      creditOwnerStateSlice(intelDb, trackedBatches[i]!, ownerTrackedBoostMap, 1.5);
      if (i + 1 < trackedBatches.length) { await yieldToEventLoop(); opts.onChunkYield?.(); }
    }
    const mutedBatches = chunkArray(muted, 80);
    for (let i = 0; i < mutedBatches.length; i += 1) {
      creditOwnerStateSlice(intelDb, mutedBatches[i]!, ownerNoiseMap, 0.5);
      if (i + 1 < mutedBatches.length) { await yieldToEventLoop(); opts.onChunkYield?.(); }
    }
  } catch { /* minimal appDb schema */ }
  await yieldToEventLoop();
  opts.onChunkYield?.();
  applyOwnerFeedbackNoise(intelDb, ownerNoiseMap);
  return { ownerNoiseMap, ownerTrackedBoostMap };
}
