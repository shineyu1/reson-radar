/**
 * Project Enrichment Signals (`follower_snapshots`, `profile_changes`, `project_aliases`)
 * and 8-Sector Capital/Early Heat + Hot Projects Top-5 Synthesizer (`<= 260` lines).
 * Enrichment is loaded strictly for requested handles via indexed per-handle lookups
 * (last 7 snapshots per handle) — NEVER scans 540K+ `follower_snapshots` rows into JS.
 */

import type { DatabaseSync } from 'node:sqlite';
import { formatUsdCompact } from '@reson/tools';
import { ECOSYSTEM_CATEGORIES, type EcosystemCategoryId, type EcosystemRole } from './ecosystem-taxonomy.js';
import type { ChainOnchainFlow } from './onchain-flow-sync.js';

export interface ProjectEnrichmentSignal {
  sparkline_7d: number[];
  fresh_change_zh: string;
  fresh_change_kind: 'website' | 'bio' | null;
  has_rename_flag: boolean;
}

export interface SectorHeatItem {
  category: EcosystemCategoryId;
  app_count: number;
  tvl_usd: number;
  volume_24h: number;
  fees_24h: number;
  capital_share_pct: number;
  pre_tge_count: number;
  smart_total: number;
  early_share_pct: number;
  top_protocols: string[];
}

export interface HotProjectItem {
  id: string;
  handle: string | null;
  display_name: string;
  avatar_url: string;
  category: EcosystemCategoryId;
  role: Exclude<EcosystemRole, 'exclude'>;
  website_url: string;
  hot_kind: 'onchain' | 'smart_money';
  hot_reason_zh: string;
  hot_reason_en: string;
  metric_primary: string;
  metric_delta_pct: number | null;
  sparkline_7d: number[];
  locked: boolean;
}

export interface SectorAppLike {
  id: string; handle: string | null; display_name: string; avatar_url: string; website_url: string;
  category: EcosystemCategoryId; role: Exclude<EcosystemRole, 'exclude'>; signal_score: number;
  followers_count: number; followers_24h_pct: number; smart_count: number;
  tvl_usd: number | null; tvl_change_7d: number | null; volume_24h?: number | null; fees_24h?: number | null;
  sparkline_7d?: number[]; fresh_change_kind?: 'website' | 'bio' | null; locked: boolean;
}

const cleanH = (raw: unknown) => String(raw || '').trim().replace(/^@+/, '').toLowerCase();

const ENRICH_HANDLE_BATCH = 120;

export function createEmptyEnrichmentSignal(): ProjectEnrichmentSignal {
  return { sparkline_7d: [], fresh_change_zh: '', fresh_change_kind: null, has_rename_flag: false };
}

/**
 * Loads enrichment signals only for the requested handles.
 * - follower_snapshots: per-handle indexed point lookup (`idx_follower_snapshots_lower_handle_captured`),
 *   `ORDER BY captured_at DESC, id DESC LIMIT 7` (same last-7 semantics as the old full 540K-row scan).
 * - profile_changes: 7d rows restricted to the requested handles via indexed `LOWER(project_handle)`.
 * - project_aliases: only `old_handle` handles present in the requested set.
 */
export function loadProjectEnrichmentSignalsForHandles(
  intelDb: DatabaseSync,
  rawHandles: ReadonlyArray<string>,
  nowMs = Date.now(),
): Map<string, ProjectEnrichmentSignal> {
  const handles = Array.from(new Set(rawHandles.map(cleanH).filter(Boolean)));
  const map = new Map<string, ProjectEnrichmentSignal>();
  if (handles.length === 0) return map;
  const ensure = (h: string): ProjectEnrichmentSignal => {
    let cur = map.get(h);
    if (!cur) { cur = createEmptyEnrichmentSignal(); map.set(h, cur); }
    return cur;
  };

  try {
    const snapStmt = intelDb.prepare(`
      SELECT followers FROM follower_snapshots
      WHERE LOWER(project_handle) = ?
      ORDER BY captured_at DESC, id DESC LIMIT 7
    `);
    for (const h of handles) {
      const rows = snapStmt.all(h) as Array<{ followers?: number }>;
      if (rows.length === 0) continue;
      const vals: number[] = [];
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        const val = Number(rows[i]?.followers);
        if (Number.isFinite(val) && val >= 0) vals.push(Math.round(val));
      }
      if (vals.length > 0) ensure(h).sparkline_7d = vals.slice(-7);
    }
  } catch { /* minimal schema */ }

  const cutoff7d = new Date(nowMs - 7 * 86_400_000).toISOString();
  for (let i = 0; i < handles.length; i += ENRICH_HANDLE_BATCH) {
    const batch = handles.slice(i, i + ENRICH_HANDLE_BATCH);
    const ph = batch.map(() => '?').join(',');
    try {
      const chgRows = intelDb.prepare(`
        SELECT LOWER(project_handle) AS h, field_name, old_val, new_val
        FROM profile_changes
        WHERE LOWER(project_handle) IN (${ph}) AND field_name IN ('website', 'bio') AND detected_at >= ?
        ORDER BY detected_at DESC, id DESC
      `).all(...batch, cutoff7d) as Array<{ h?: string; field_name?: string; old_val?: string; new_val?: string }>;
      for (const r of chgRows) {
        const h = cleanH(r.h);
        const nv = String(r.new_val || '').trim();
        if (!h || !nv) continue;
        const cur = ensure(h);
        const kind = r.field_name === 'website' ? 'website' : 'bio';
        if (cur.fresh_change_kind === 'website') continue;
        if (kind === 'website' || cur.fresh_change_kind === null) {
          cur.fresh_change_kind = kind;
          cur.fresh_change_zh = kind === 'website'
            ? (String(r.old_val || '').trim() ? '官网近期更新' : '新上线官网')
            : '简介近期更新';
        }
      }
    } catch { /* minimal schema */ }
    try {
      const aliasRows = intelDb.prepare(`
        SELECT DISTINCT LOWER(project_handle) AS h FROM project_aliases
        WHERE alias_type = 'old_handle' AND LOWER(project_handle) IN (${ph})
      `).all(...batch) as Array<{ h?: string }>;
      for (const r of aliasRows) {
        const h = cleanH(r.h);
        if (h) ensure(h).has_rename_flag = true;
      }
    } catch { /* minimal schema */ }
  }
  return map;
}

/**
 * Legacy global entrypoint kept for compatibility. Scoped to active foreground projects
 * (`featured / tracked / observation` S/A/B) so it stays tiny instead of loading 34K handles.
 */
export function loadProjectEnrichmentSignals(intelDb: DatabaseSync, nowMs = Date.now()): Map<string, ProjectEnrichmentSignal> {
  try {
    const rows = intelDb.prepare(`
      SELECT LOWER(handle) AS h FROM projects
      WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) IN ('S', 'A', 'B')
    `).all() as Array<{ h?: string }>;
    return loadProjectEnrichmentSignalsForHandles(intelDb, rows.map((r) => String(r.h || '')), nowMs);
  } catch {
    return new Map();
  }
}

export function buildSectorHeatAndHotTop5(
  apps: ReadonlyArray<SectorAppLike>,
  onchainFlow: ChainOnchainFlow,
): { sector_heat: SectorHeatItem[]; hot_projects_top5: HotProjectItem[] } {
  const buckets = new Map<EcosystemCategoryId, { apps: SectorAppLike[]; tvl: number; vol: number; fees: number; preTge: number; smart: number }>();
  for (const c of ECOSYSTEM_CATEGORIES) buckets.set(c.id, { apps: [], tvl: 0, vol: 0, fees: 0, preTge: 0, smart: 0 });
  for (const a of apps) {
    const b = buckets.get(a.category) ?? buckets.get('tools_community')!;
    b.apps.push(a);
    b.tvl += Math.max(0, Number(a.tvl_usd || 0));
    b.vol += Math.max(0, Number(a.volume_24h || 0));
    b.fees += Math.max(0, Number(a.fees_24h || 0));
    if (a.role === 'pre_tge_gem') b.preTge += 1;
    b.smart += Math.max(0, Number(a.smart_count || 0));
  }

  let totCap = 0, totEarly = 0;
  for (const b of buckets.values()) { totCap += b.tvl + b.vol; totEarly += b.smart + b.preTge * 3; }
  const sector_heat: SectorHeatItem[] = ECOSYSTEM_CATEGORIES.map((c) => {
    const b = buckets.get(c.id)!, cap = b.tvl + b.vol, early = b.smart + b.preTge * 3;
    const top_protocols = b.apps.filter((x) => !x.locked)
      .sort((x, y) => (Number(y.tvl_usd || 0) + Number(y.volume_24h || 0) * 5 + y.smart_count * 1e5 + y.followers_count) - (Number(x.tvl_usd || 0) + Number(x.volume_24h || 0) * 5 + x.smart_count * 1e5 + x.followers_count))
      .slice(0, 3).map((x) => x.display_name);
    return {
      category: c.id, app_count: b.apps.length, tvl_usd: Math.round(b.tvl), volume_24h: Math.round(b.vol),
      fees_24h: Math.round(b.fees), capital_share_pct: totCap > 0 ? Number(((cap / totCap) * 100).toFixed(1)) : 0,
      pre_tge_count: b.preTge, smart_total: b.smart, early_share_pct: totEarly > 0 ? Number(((early / totEarly) * 100).toFixed(1)) : 0,
      top_protocols,
    };
  }).sort((a, b) => (b.capital_share_pct + b.early_share_pct) - (a.capital_share_pct + a.early_share_pct) || b.app_count - a.app_count);

  const ROOT_CHAIN_HANDLES = new Set([
    'base', 'buildonbase', 'robinhoodcrypto', 'robinhoodapp', 'solana', 'ethereum',
    'arbitrum', 'monad', 'monad_eco', 'hyperevm', 'hyperliquidx', 'hyperfoundation',
    'bnbchain', 'suinetwork', 'starknet', 'ton_blockchain', 'berachain', 'optimism',
  ]);
  const nonRoot = apps.filter((a) => !ROOT_CHAIN_HANDLES.has(cleanH(a.handle)));
  const poolApps = nonRoot.length >= 5 ? nonRoot : apps;
  const onchainCands = poolApps.filter((a) => !a.locked && (Number(a.volume_24h || 0) > 0 || Number(a.tvl_usd || 0) > 0))
    .sort((a, b) => (Number(b.volume_24h || 0) * 8 + Number(b.tvl_usd || 0) * (1 + Math.max(-0.5, Number(b.tvl_change_7d || 0) / 100))) - (Number(a.volume_24h || 0) * 8 + Number(a.tvl_usd || 0) * (1 + Math.max(-0.5, Number(a.tvl_change_7d || 0) / 100))));
  const smartCands = poolApps.filter((a) => a.smart_count > 0 || a.followers_24h_pct >= 5 || a.role === 'pre_tge_gem')
    .sort((a, b) => (b.smart_count * 12 + b.followers_24h_pct * 1.5 + b.signal_score * 0.5 + (b.fresh_change_kind === 'website' ? 12 : 0)) - (a.smart_count * 12 + a.followers_24h_pct * 1.5 + a.signal_score * 0.5 + (a.fresh_change_kind === 'website' ? 12 : 0)));

  const picked: HotProjectItem[] = [];
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const pushPick = (a: SectorAppLike, kind: 'onchain' | 'smart_money') => {
    const nameKey = a.display_name.trim().toLowerCase();
    if (seenIds.has(a.id) || (nameKey && seenNames.has(nameKey)) || picked.length >= 5) return;
    seenIds.add(a.id);
    if (nameKey) seenNames.add(nameKey);
    const hasVol = Number(a.volume_24h || 0) > 0, hasTvl = Number(a.tvl_usd || 0) > 0;
    picked.push({
      id: a.id, handle: a.locked ? null : a.handle, display_name: a.display_name, avatar_url: a.locked ? '' : a.avatar_url,
      category: a.category, role: a.role, website_url: a.locked ? '' : a.website_url, hot_kind: kind,
      hot_reason_zh: kind === 'onchain'
        ? (hasVol ? `24h 链上成交 ${formatUsdCompact(a.volume_24h!)}${hasTvl ? ` · TVL ${formatUsdCompact(a.tvl_usd!)}` : ''}` : `链上 TVL ${formatUsdCompact(a.tvl_usd || 0)}${a.tvl_change_7d != null ? `（7日 ${a.tvl_change_7d >= 0 ? '+' : ''}${a.tvl_change_7d}%）` : ''}`)
        : (a.smart_count > 0 ? `${a.smart_count} 位聪明钱持续关注${a.followers_24h_pct > 5 ? ` · 24h 粉 +${Math.round(a.followers_24h_pct)}%` : ''}` : `24h 关注增长 +${Math.round(a.followers_24h_pct)}%，早期热度攀升`),
      hot_reason_en: kind === 'onchain'
        ? (hasVol ? `24h Vol ${formatUsdCompact(a.volume_24h!)}${hasTvl ? ` · TVL ${formatUsdCompact(a.tvl_usd!)}` : ''}` : `TVL ${formatUsdCompact(a.tvl_usd || 0)}`)
        : (a.smart_count > 0 ? `${a.smart_count} smart accounts tracking` : `+${Math.round(a.followers_24h_pct)}% 24h follower momentum`),
      metric_primary: kind === 'onchain'
        ? (hasVol ? `${formatUsdCompact(a.volume_24h!)} 24h` : `${formatUsdCompact(a.tvl_usd || 0)} TVL`)
        : (a.smart_count > 0 ? `${a.smart_count} 聪明钱` : `+${Math.round(a.followers_24h_pct)}% 24h`),
      metric_delta_pct: kind === 'onchain' ? (a.tvl_change_7d ?? onchainFlow.dex_change_1d ?? null) : (a.followers_24h_pct ? Number(a.followers_24h_pct.toFixed(1)) : null),
      sparkline_7d: a.locked ? [] : (a.sparkline_7d ?? []), locked: a.locked,
    });
  };
  let oi = 0, si = 0;
  while (picked.length < 5 && (oi < onchainCands.length || si < smartCands.length)) {
    if (oi < onchainCands.length && (picked.filter((x) => x.hot_kind === 'onchain').length < 3 || si >= smartCands.length)) pushPick(onchainCands[oi++]!, 'onchain');
    if (picked.length < 5 && si < smartCands.length) pushPick(smartCands[si++]!, 'smart_money');
  }
  return { sector_heat, hot_projects_top5: picked };
}
