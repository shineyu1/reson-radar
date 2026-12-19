/**
 * Unified Mature Entity Registry & AI-to-Registry Auto-Writeback SSOT (`<= 120` lines).
 * Stores confirmed mature L1/L2 chains, major CEXs, blue-chip Post-TGE protocols, and
 * non-early giants inside `intel.db.mature_entity_registry` so:
 * 1. Rule-layer catchers (`loadCatcherNoiseGateContext`) suppress repeat noise at 0 AI cost.
 * 2. AI verdicts via `IntelWriteGate` that classify a handle as `drop_mature_noise` NEVER
 *    leak into `observation` as B-grade and automatically feed back into this registry.
 * 3. `pod3_maturity_hygiene` sweeps automatically feed back dropped historical giants.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateProjectMaturityPolicy,
  normalizePolicyHandle,
  type ProjectMaturityPolicyInput,
  type ProjectMaturityPolicyResult,
} from '@reson/core';

export type MatureEntityCategory = 'mature_chain' | 'exchange' | 'bluechip_nft' | 'mature_giant';
export type MatureEntitySource = 'seed' | 'ai_verdict' | 'hygiene' | 'manual';

export function ensureMatureEntityRegistryTable(intelDb: DatabaseSync): void {
  try {
    intelDb.exec(`
      CREATE TABLE IF NOT EXISTS mature_entity_registry (
        handle TEXT PRIMARY KEY,
        entity_category TEXT NOT NULL DEFAULT 'mature_giant',
        reason_zh TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT 'ai_verdict',
        followers INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_mature_entity_registry_cat
        ON mature_entity_registry(entity_category, updated_at DESC);
    `);
  } catch {
    /* ignore readonly or minimal fixture DBs */
  }
}

export function loadMatureEntityRegistryHandles(intelDb: DatabaseSync): Set<string> {
  const out = new Set<string>();
  try {
    const rows = intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM mature_entity_registry`)
      .all() as Array<{ h?: string }>;
    for (const r of rows) {
      const clean = normalizePolicyHandle(r.h);
      if (clean) out.add(clean);
    }
  } catch {
    /* table may not exist in minimal legacy fixtures */
  }
  return out;
}

export function inferMatureEntityCategory(input: {
  handle?: string | null;
  text?: string | null;
}): MatureEntityCategory {
  const h = normalizePolicyHandle(input.handle);
  const blob = `${h} ${String(input.text || '')}`;
  if (/交易所|cex|binance|okx|coinbase|bybit|htx|huobi|kraken|upbit|kucoin|gate_io/i.test(blob)) {
    return 'exchange';
  }
  if (/公链|扩容|layer\s*[12]|l[12]\s*网络|polygon|arbitrum|optimism|solana|ethereum|avax|bnbchain|sui|aptos/i.test(blob)) {
    return 'mature_chain';
  }
  if (/boredapeyc|pudgypenguins|cryptopunks|azuki|蓝筹\s*nft/i.test(blob)) {
    return 'bluechip_nft';
  }
  return 'mature_giant';
}

export function recordMatureEntityInRegistry(
  intelDb: DatabaseSync,
  input: {
    handle: string;
    entityCategory?: MatureEntityCategory;
    reasonZh?: string;
    source: MatureEntitySource;
    followers?: number | null;
    nowIso?: string;
  },
): boolean {
  const clean = normalizePolicyHandle(input.handle);
  if (!clean) return false;
  const nowIso = input.nowIso || new Date().toISOString();
  const cat = input.entityCategory ?? inferMatureEntityCategory({ handle: clean, text: input.reasonZh });
  const followers = Math.max(0, Math.floor(Number(input.followers || 0) || 0));
  const reason = String(input.reasonZh || '').trim().slice(0, 220);
  try {
    ensureMatureEntityRegistryTable(intelDb);
    intelDb
      .prepare(
        `INSERT INTO mature_entity_registry (handle, entity_category, reason_zh, source, followers, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(handle) DO UPDATE SET
           entity_category = excluded.entity_category,
           reason_zh = CASE WHEN excluded.reason_zh != '' THEN excluded.reason_zh ELSE mature_entity_registry.reason_zh END,
           followers = MAX(mature_entity_registry.followers, excluded.followers),
           updated_at = excluded.updated_at`,
      )
      .run(clean, cat, reason, input.source, followers, nowIso, nowIso);
    return true;
  } catch {
    return false;
  }
}

export function evaluateAndRegisterMatureWriteGate(
  intelDb: DatabaseSync,
  input: Omit<ProjectMaturityPolicyInput, 'extraInfraHandles'>,
  nowIso: string,
): ProjectMaturityPolicyResult {
  const extraInfraHandles = loadMatureEntityRegistryHandles(intelDb);
  const verdict = evaluateProjectMaturityPolicy({ ...input, extraInfraHandles });
  if (verdict.action === 'drop_mature_noise') {
    recordMatureEntityInRegistry(intelDb, {
      handle: input.handle,
      entityCategory: inferMatureEntityCategory({
        handle: input.handle,
        text: `${input.oneLiner || ''} ${verdict.reasonZh}`,
      }),
      reasonZh: verdict.reasonZh,
      source: 'ai_verdict',
      followers: verdict.effectiveFollowers,
      nowIso,
    });
  }
  return verdict;
}
