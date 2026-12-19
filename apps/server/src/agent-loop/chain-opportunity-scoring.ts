/**
 * Reson V2.1 Wave 3 — Emerging-Chain Signal Lamp Scoring & Read-Only Query SSOT (`<= 280L`).
 * Decoupled from `projects` mature-chain noise suppression: fuses 3 $0 free signals
 * (on-chain TVL/fee pulse + 72h/14d same-chain launchpad/project clustering + chain catalysts)
 * to compute `ignition_score (0..100)`, `heat_tier`, `signal_lamp`, and `filter_query`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  classifyProjectSector,
  isLaunchpadNamingHandleOrWebsite,
  isProjectPreLaunch,
  isSoftDiscontinuedOrNoRetailOpportunity,
  sanitizeDisplayName,
} from '@reson/core';
import { readAllChainOnchainSnapshots } from '../domain/chain-deep-presenter.js';
import { withDbReadCache } from '../domain/read-cache.js';
import {
  OPPORTUNITY_CHAIN_SEEDS,
  isNonRealPlaceholderChain,
  normalizeOpportunityChainSlug,
  type ChainOnchainPulseOverride,
  type ChainOpportunityItem,
  type ChainRecentLaunchpadItem,
  type OpportunityChainSeed,
} from './chain-opportunity-types.js';

export {
  OPPORTUNITY_CHAIN_SEEDS,
  isNonRealPlaceholderChain,
  normalizeOpportunityChainSlug,
  type ChainOnchainPulseOverride,
  type ChainOpportunityItem,
  type ChainRecentLaunchpadItem,
  type OpportunityChainSeed,
};

const CATALYST_RE =
  /\b(?:mainnet\s*(?:live|launch|announced|date|going\s*live)|testnet\s*(?:live|launch|open)|pump\.?\s*fun\s*(?:supports?|integrat|expands?|live\s*on)|cross-?chain\s*(?:launch|bridge|integrat|support)|tokenized\s*stocks?|onchain\s*stocks?|spot\s*listing|listed\s*on\s*(?:robinhood|binance|coinbase|okx|upbit)|ecosystem\s*fund|genesis\s*(?:launch|mainnet))\b|主网上线|主网定档|测试网上线|跨链接入|代币化美股|链上美股|上线现货|现货上线|生态爆发/i;

export function isChainLaunchpadRow(row: Record<string, unknown>): boolean {
  const sector = classifyProjectSector({
    handle: String(row.handle || ''),
    display_name: String(row.display_name || ''),
    website_url: String(row.website_url || ''),
    sector_narrative: String(row.sector_narrative || ''),
    mechanism_type: String(row.mechanism_type || ''),
    sub_narrative: String(row.sub_narrative || ''),
    one_liner_zh: String(row.one_liner_zh || ''),
    one_liner_en: String(row.one_liner_en || ''),
  });
  return sector === 'meme_launchpad' || isLaunchpadNamingHandleOrWebsite(String(row.handle || ''), String(row.website_url || ''));
}

function buildChainRegistry(intelDb: DatabaseSync): Map<string, OpportunityChainSeed> {
  const map = new Map<string, OpportunityChainSeed>();
  for (const s of OPPORTUNITY_CHAIN_SEEDS) map.set(s.slug, s);
  try {
    const rows = intelDb
      .prepare(`SELECT slug, display_name, display_name_zh, official_anchors_json FROM chain_rosters WHERE status = 'active'`)
      .all() as Array<{ slug?: string; display_name?: string; display_name_zh?: string; official_anchors_json?: string }>;
    for (const r of rows) {
      if (
        isNonRealPlaceholderChain(r.slug) ||
        isNonRealPlaceholderChain(r.display_name) ||
        isNonRealPlaceholderChain(r.display_name_zh)
      ) continue;
      const slug = normalizeOpportunityChainSlug(String(r.slug || ''));
      if (!slug || map.has(slug)) continue;
      let offHandle = '';
      try {
        const a = JSON.parse(String(r.official_anchors_json || '{}')) as { officialXHandle?: string };
        offHandle = String(a.officialXHandle || '').trim().replace(/^@+/, '').toLowerCase();
      } catch { /* ignore */ }
      map.set(slug, {
        slug,
        displayName: String(r.display_name || slug),
        displayNameZh: String(r.display_name_zh || r.display_name || slug),
        officialHandles: offHandle ? [offHandle] : [],
        aliases: [slug],
      });
    }
  } catch { /* minimal schema */ }
  return map;
}

function hasColumn(db: DatabaseSync, table: string, col: string): boolean {
  try {
    const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
    return rows.some((r) => String(r.name || '').toLowerCase() === col.toLowerCase());
  } catch { return false; }
}

function collectCatalystsByChain(
  intelDb: DatabaseSync,
  registry: Map<string, OpportunityChainSeed>,
  cutoff14dIso: string,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (slug: string, snippet: string) => {
    const clean = snippet.replace(/\s+/g, ' ').trim().slice(0, 110);
    if (!clean) return;
    const arr = out.get(slug) ?? [];
    if (!arr.some((x) => x.toLowerCase() === clean.toLowerCase()) && arr.length < 5) {
      arr.push(clean);
      out.set(slug, arr);
    }
  };
  const compiledSeeds = Array.from(registry.values()).map((seed) => ({
    slug: seed.slug,
    handles: new Set(seed.officialHandles),
    aliasRe: seed.aliases.length > 0
      ? new RegExp(`\\b(?:${seed.aliases.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})\\b`, 'i')
      : null,
  }));
  const matchSlugs = (handleRaw: string, text: string): string[] => {
    const h = String(handleRaw || '').trim().replace(/^@+/, '').toLowerCase();
    const hits: string[] = [];
    for (const seed of compiledSeeds) {
      if ((h && seed.handles.has(h)) || (seed.aliasRe && seed.aliasRe.test(text))) hits.push(seed.slug);
    }
    return hits;
  };
  try {
    const smBackfillFilter = hasColumn(intelDb, 'scout_mentions', 'is_backfill') ? 'AND COALESCE(is_backfill, 0) = 0' : '';
    const rows = intelDb.prepare(`SELECT mentioned_handle, tweet_text FROM scout_mentions WHERE posted_at >= ? ${smBackfillFilter} ORDER BY posted_at DESC LIMIT 300`).all(cutoff14dIso) as Array<{ mentioned_handle?: string; tweet_text?: string }>;
    for (const r of rows) {
      const txt = String(r.tweet_text || '');
      if (CATALYST_RE.test(txt)) for (const slug of matchSlugs(String(r.mentioned_handle || ''), txt)) add(slug, txt);
    }
  } catch { /* optional table */ }
  try {
    const spBackfillFilter = hasColumn(intelDb, 'signal_pool', 'is_backfill') ? 'AND COALESCE(is_backfill, 0) = 0' : '';
    const rows = intelDb.prepare(`SELECT project_handle, title_zh, summary_zh, raw_text FROM signal_pool WHERE source_type != 'chain_opportunity' AND pool_status != 'dismissed' ${spBackfillFilter} AND event_occurred_at >= ? ORDER BY event_occurred_at DESC LIMIT 300`).all(cutoff14dIso) as Array<{ project_handle?: string; title_zh?: string; summary_zh?: string; raw_text?: string }>;
    for (const r of rows) {
      const combined = `${r.title_zh || ''} ${r.summary_zh || ''} ${r.raw_text || ''}`;
      if (CATALYST_RE.test(combined)) for (const slug of matchSlugs(String(r.project_handle || ''), combined)) add(slug, String(r.title_zh || r.summary_zh || r.raw_text || ''));
    }
  } catch { /* optional table */ }
  try {
    const rows = intelDb.prepare(`SELECT project_handle, payload_json FROM raw_events WHERE received_at >= ? ORDER BY received_at DESC LIMIT 200`).all(cutoff14dIso) as Array<{ project_handle?: string; payload_json?: string }>;
    for (const r of rows) {
      const raw = String(r.payload_json || '');
      if (!CATALYST_RE.test(raw)) continue;
      let txt = raw;
      try { const p = JSON.parse(raw) as Record<string, unknown>; txt = String(p.title_zh || p.summary_zh || p.text || p.description || raw); } catch { /* ignore */ }
      for (const slug of matchSlugs(String(r.project_handle || ''), txt)) add(slug, txt);
    }
  } catch { /* optional table */ }
  return out;
}

function readChainMainnetMeta(intelDb: DatabaseSync): Map<string, { url: string | null; expectedAt: string | null; expectedTextZh: string | null }> {
  const out = new Map<string, { url: string | null; expectedAt: string | null; expectedTextZh: string | null }>();
  try {
    const rows = intelDb.prepare(`SELECT slug, official_anchors_json FROM chain_rosters`).all() as Array<{ slug?: string; official_anchors_json?: string }>;
    for (const r of rows) {
      const slug = normalizeOpportunityChainSlug(String(r.slug || ''));
      if (!slug) continue;
      try {
        const a = JSON.parse(String(r.official_anchors_json || '{}')) as Record<string, unknown>;
        const url = String(a.mainnetAnnouncementUrl || a.mainnet_announcement_url || '').trim() || null;
        const expectedAt = String(a.expectedMainnetAt || a.expected_mainnet_at || '').trim() || null;
        const expectedTextZh = String(a.expectedMainnetTextZh || a.expected_mainnet_text_zh || '').trim() || null;
        if (url || expectedAt || expectedTextZh) out.set(slug, { url, expectedAt, expectedTextZh });
      } catch { /* ignore */ }
    }
  } catch { /* minimal schema */ }
  return out;
}

export function listChainOpportunities(
  intelDb: DatabaseSync,
  opts: {
    nowMs?: number;
    pulseOverrides?: Record<string, ChainOnchainPulseOverride>;
    minScore?: number;
    tier?: 'all' | 'hot' | 'warm';
    limit?: number;
  } = {},
): ChainOpportunityItem[] {
  const nowMs = opts.nowMs ?? Date.now();
  const compute = () => listChainOpportunitiesUncached(intelDb, opts, nowMs);
  if (opts.pulseOverrides) return compute();
  const key = `chain_opps:${opts.tier || 'all'}:${opts.minScore || 0}:${opts.limit || 0}`;
  return withDbReadCache(intelDb, key, 120_000, nowMs, compute);
}

function listChainOpportunitiesUncached(
  intelDb: DatabaseSync,
  opts: {
    pulseOverrides?: Record<string, ChainOnchainPulseOverride>;
    minScore?: number;
    tier?: 'all' | 'hot' | 'warm';
    limit?: number;
  },
  nowMs: number,
): ChainOpportunityItem[] {
  const nowIso = new Date(nowMs).toISOString();
  const cutoff24hIso = new Date(nowMs - 24 * 3_600_000).toISOString();
  const cutoff72hIso = new Date(nowMs - 72 * 3_600_000).toISOString();
  const cutoff7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const cutoff14dIso = new Date(nowMs - 14 * 86_400_000).toISOString();

  const registry = buildChainRegistry(intelDb);
  const mainnetMetaMap = readChainMainnetMeta(intelDb);
  const snapshots = readAllChainOnchainSnapshots(intelDb);
  const catalystsByChain = collectCatalystsByChain(intelDb, registry, cutoff14dIso);

  const projectsByChain = new Map<string, Array<Record<string, unknown>>>();
  try {
    const projBackfillFilter = hasColumn(intelDb, 'projects', 'is_backfill') ? 'AND COALESCE(is_backfill, 0) = 0' : '';
    const projRows = intelDb.prepare(`
      SELECT handle, display_name, chain_slug, chain_label, pool_tier, grade, sector_narrative,
             mechanism_type, sub_narrative, one_liner_zh, one_liner_en, website_url, token_status,
             stage, first_seen_at, created_at
      FROM projects
      WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) != 'REJECT' ${projBackfillFilter}
    `).all() as Array<Record<string, unknown>>;
    for (const p of projRows) {
      const slug = normalizeOpportunityChainSlug(String(p.chain_slug || p.chain_label || ''));
      if (!slug) continue;
      const arr = projectsByChain.get(slug) ?? [];
      arr.push(p);
      projectsByChain.set(slug, arr);
    }
  } catch { /* minimal schema */ }

  const modeEvents7dByChain = new Map<string, number>();
  try {
    const evRows = intelDb.prepare(`SELECT LOWER(chain) AS c, COUNT(*) AS cnt FROM launchpad_mode_events WHERE COALESCE(NULLIF(published_at, ''), detected_at) >= ? GROUP BY LOWER(chain)`).all(cutoff7dIso) as Array<{ c?: string; cnt?: number }>;
    for (const r of evRows) {
      const slug = normalizeOpportunityChainSlug(String(r.c || ''));
      if (slug) modeEvents7dByChain.set(slug, Number(r.cnt || 0));
    }
  } catch { /* optional table */ }

  const items: ChainOpportunityItem[] = [];
  for (const seed of registry.values()) {
    if (isNonRealPlaceholderChain(seed.slug) || isNonRealPlaceholderChain(seed.displayNameZh)) continue;
    const snap = snapshots.get(seed.slug)?.pulse;
    const ov = opts.pulseOverrides?.[seed.slug];
    const tvlUsd = ov?.tvlUsd !== undefined ? ov.tvlUsd : (snap?.tvl_usd ?? null);
    const tvlChange7dPct = ov?.tvlChange7dPct !== undefined ? ov.tvlChange7dPct : (snap?.tvl_change_7d_pct ?? null);
    const feeShare7dPct = ov?.feeShare7dPct ?? null;
    const fees24hUsd = ov?.fees24hUsd ?? null;

    const rawProjs = projectsByChain.get(seed.slug) ?? [];
    const seenHandles = new Set<string>();
    const projs = rawProjs.filter((p) => {
      const h = String(p.handle || '').trim().toLowerCase();
      if (!h || seenHandles.has(h)) return false;
      if (isSoftDiscontinuedOrNoRetailOpportunity(p as Record<string, string | null | undefined>)) return false;
      seenHandles.add(h);
      return true;
    });
    const launchpads = projs.filter(isChainLaunchpadRow);
    const newProjects24h = projs.filter((p) => String(p.first_seen_at || p.created_at || '') >= cutoff24hIso);
    const newLaunchpads24h = launchpads.filter((p) => String(p.first_seen_at || p.created_at || '') >= cutoff24hIso);
    const newLaunchpads72h = launchpads.filter((p) => String(p.first_seen_at || p.created_at || '') >= cutoff72hIso);
    const newProjects72h = projs.filter((p) => String(p.first_seen_at || p.created_at || '') >= cutoff72hIso);
    const recentLaunchpads7d = launchpads
      .filter((p) => String(p.first_seen_at || p.created_at || '') >= cutoff14dIso)
      .slice(0, 8)
      .map((p) => ({
        handle: String(p.handle || ''),
        display_name: sanitizeDisplayName(String(p.display_name || ''), String(p.handle || '')),
        is_pre_launch: isProjectPreLaunch({
          handle: String(p.handle || ''), display_name: String(p.display_name || ''),
          token_status: String(p.token_status || ''), stage: String(p.stage || ''),
          one_liner_zh: String(p.one_liner_zh || ''), one_liner_en: String(p.one_liner_en || ''),
        }),
      }));

    const modeEvents7d = modeEvents7dByChain.get(seed.slug) ?? 0;
    const catalysts7d = catalystsByChain.get(seed.slug) ?? [];

    let score = 0;
    const reasons: string[] = [];
    if (tvlChange7dPct !== null && tvlChange7dPct >= 25) {
      score += tvlChange7dPct >= 60 ? 40 : 32;
      reasons.push(`7d TVL 暴涨 +${Math.round(tvlChange7dPct)}%`);
    }
    if (feeShare7dPct !== null && feeShare7dPct >= 45) {
      score += 28;
      reasons.push(`7d 链费占比 ${feeShare7dPct.toFixed(1)}%`);
    } else if (fees24hUsd !== null && fees24hUsd > 0) {
      score += 18;
      reasons.push('新链出现真实链上费用');
    }
    if (newLaunchpads72h.length >= 2) {
      score += 36;
      const names = newLaunchpads72h.slice(0, 3).map((p) => String(p.display_name || p.handle)).join('/');
      reasons.push(`72h 新增 ${newLaunchpads72h.length} 个发射台（${names}）`);
    } else if (newLaunchpads72h.length === 1) {
      score += 18;
      reasons.push(`72h 新增发射台 ${String(newLaunchpads72h[0]?.display_name || newLaunchpads72h[0]?.handle)}`);
    } else if (recentLaunchpads7d.length >= 2) {
      score += 24;
      reasons.push(`近 14d 冒出 ${recentLaunchpads7d.length} 个生态发射台`);
    }
    if (newProjects72h.length >= 2 && newLaunchpads72h.length < 2) {
      score += newProjects72h.length >= 4 ? 24 : 18;
      reasons.push(`72h 同链新项目扎堆 ${newProjects72h.length} 个`);
    }
    if (modeEvents7d > 0) {
      score += Math.min(20, modeEvents7d * 8);
      reasons.push(`近 7d 发射台异动 ${modeEvents7d} 次`);
    }
    if (catalysts7d.length > 0) {
      score += Math.min(38, catalysts7d.length * 22);
      reasons.push(`链级催化 ${catalysts7d.length} 条`);
    }

    const hasOnchainSurge =
      (tvlChange7dPct !== null && tvlChange7dPct >= 25) ||
      (feeShare7dPct !== null && feeShare7dPct >= 45);
    const hasFresh72hCluster = newLaunchpads72h.length >= 2 || newProjects72h.length >= 4;
    const rawScore = Math.max(0, Math.min(100, Math.round(score)));
    const ignitionScore =
      newProjects72h.length === 0 && newLaunchpads72h.length === 0 && !hasOnchainSurge
        ? Math.min(54, rawScore)
        : rawScore;
    const heatTier: 'hot' | 'warm' | 'cold' = ignitionScore >= 60 ? 'hot' : ignitionScore >= 32 ? 'warm' : 'cold';
    const use24h = newProjects24h.length > 0 || newProjects72h.length === 0;
    const windowLabelZh = use24h ? '近 24 小时' : '近 72 小时';
    const winProjectsCount = use24h ? newProjects24h.length : newProjects72h.length;
    const winLaunchpadsCount = use24h ? newLaunchpads24h.length : newLaunchpads72h.length;
    const summaryZh = winProjectsCount > 0
      ? `${windowLabelZh}新增 ${winProjectsCount} 个项目，其中 ${winLaunchpadsCount} 个发射台`
      : `${windowLabelZh}暂无新增项目`;
    const encSlug = encodeURIComponent(seed.slug);
    const mainnetMeta = mainnetMetaMap.get(seed.slug);
    const isHeating =
      (hasFresh72hCluster || (hasOnchainSurge && newProjects72h.length >= 1)) &&
      (heatTier === 'hot' || heatTier === 'warm');
    const hasMainnetTeaser = Boolean(mainnetMeta?.url || mainnetMeta?.expectedAt || mainnetMeta?.expectedTextZh);
    items.push({
      slug: seed.slug,
      display_name: seed.displayName,
      display_name_zh: seed.displayNameZh,
      heat_tier: heatTier,
      signal_lamp: heatTier === 'hot' ? 'hot' : heatTier === 'warm' ? 'warm' : 'off',
      is_heating: isHeating,
      has_mainnet_teaser: hasMainnetTeaser,
      ignition_score: ignitionScore,
      ignition_tier: heatTier === 'hot' ? 'igniting' : heatTier === 'warm' ? 'warming' : 'steady',
      ignition_reason_zh: reasons.length > 0 ? reasons.join(' + ') : '暂无显著升温信号，持续静默监测中',
      tvl_usd: tvlUsd,
      tvl_change_7d_pct: tvlChange7dPct,
      active_launchpads_count: launchpads.length,
      new_launchpads_72h: newLaunchpads72h.length,
      new_projects_72h: newProjects72h.length,
      recent_launchpads_7d: recentLaunchpads7d,
      catalysts_7d: catalysts7d,
      filter_query: `?ecosystem=${encSlug}`,
      mainnet_announcement_url: mainnetMeta?.url ?? null,
      expected_mainnet_at: mainnetMeta?.expectedAt ?? null,
      expected_mainnet_text_zh: mainnetMeta?.expectedTextZh ?? null,
      window_label_zh: windowLabelZh,
      new_projects_count: winProjectsCount,
      new_launchpads_count: winLaunchpadsCount,
      summary_zh: summaryZh,
      filter_projects_query: `?tab=all&chains=${encSlug}`,
      filter_launchpads_query: `?tab=all&chains=${encSlug}&category=meme_launchpad`,
      updated_at: snap?.updated_at || nowIso,
    });
  }

  let filtered = items.sort(
    (a, b) =>
      (b.is_heating ? 1 : 0) - (a.is_heating ? 1 : 0) ||
      b.ignition_score - a.ignition_score ||
      b.new_launchpads_72h - a.new_launchpads_72h ||
      a.slug.localeCompare(b.slug),
  );
  if (opts.minScore && opts.minScore > 0) filtered = filtered.filter((x) => x.ignition_score >= opts.minScore!);
  if (opts.tier === 'hot') filtered = filtered.filter((x) => x.heat_tier === 'hot');
  else if (opts.tier === 'warm') filtered = filtered.filter((x) => x.heat_tier === 'hot' || x.heat_tier === 'warm');
  return opts.limit ? filtered.slice(0, Math.max(1, Math.min(50, opts.limit))) : filtered;
}
