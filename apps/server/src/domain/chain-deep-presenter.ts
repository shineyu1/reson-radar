/**
 * Wave 2 — Focus Warzone (`zero`, `giwa`, `elysium`) Presenter & Privacy-Safe Insider Summary (`<215L`).
 * Reads `chain_onchain_snapshots`, provides fallback pulse cards, synthesizes plain-Chinese
 * "本链眼下在流行什么", and strictly strips private L3 hunter handles.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  FOCUS_WARZONE_SLUGS,
  type ChainInsiderSummary,
  type ChainOnchainPulseSnapshot,
  type FocusWarzoneSlug,
} from '@reson/tools';

export { FOCUS_WARZONE_SLUGS, type ChainInsiderSummary, type ChainOnchainPulseSnapshot, type FocusWarzoneSlug };
export const FOCUS_WARZONE_SLUG_SET: ReadonlySet<string> = new Set(FOCUS_WARZONE_SLUGS);
export const PSEUDO_CHAIN_SLUGS: ReadonlySet<string> = new Set([
  'unannounced', 'unknown', 'unknown_chain', 'tba', 'tbd',
  'multichain', 'multi', 'multi-chain', 'multi_chain',
  'agnostic', 'chain-agnostic', 'chain_agnostic', 'offchain',
]);
export const UNANNOUNCED_CHAIN_SLUGS: ReadonlySet<string> = new Set(['unannounced', 'unknown', 'unknown_chain', 'tba', 'tbd']);
export const isPseudoChainSlug = (slug: string): boolean => PSEUDO_CHAIN_SLUGS.has(String(slug || '').trim().toLowerCase());
export function stripFeedMilestoneBoilerplate(raw: string): string {
  const cleaned = String(raw || '')
    .replace(/^.+?登记关键节点「[^」]+」[）)\]】\s。.,，；;]*/g, '')
    .replace(/(?:当前为早期预告，等待官方明确参与细则|已确认官方可参与入口)[）)\]】\s。.,，；;]*/g, '')
    .replace(/^[）)\]】\s。.,，；;-]+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return /[\p{L}\p{N}]/u.test(cleaned) ? cleaned : '';
}
export type PublicChainInsiderItem = ChainInsiderSummary['public_official_and_founders'][number];
export interface StoredChainSnapshotRecord { pulse: ChainOnchainPulseSnapshot; l2FounderOps: PublicChainInsiderItem[]; }

export function ensureChainOnchainSnapshotsTable(intelDb: DatabaseSync): void {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS chain_onchain_snapshots (
      chain_slug TEXT PRIMARY KEY, stage_kind TEXT NOT NULL DEFAULT 'mainnet_live', stage_label_zh TEXT NOT NULL DEFAULT '',
      tvl_usd REAL DEFAULT NULL, tvl_label TEXT NOT NULL DEFAULT '', tvl_change_7d_pct REAL DEFAULT NULL,
      tx_24h INTEGER DEFAULT NULL, tx_24h_label TEXT NOT NULL DEFAULT '', tx_change_7d_pct REAL DEFAULT NULL,
      total_wallets INTEGER DEFAULT NULL, wallets_label TEXT NOT NULL DEFAULT '', latest_block INTEGER DEFAULT NULL,
      ignition_score INTEGER NOT NULL DEFAULT 0, ignition_tier TEXT NOT NULL DEFAULT 'steady',
      ignition_label_zh TEXT NOT NULL DEFAULT '', ignition_reason_zh TEXT NOT NULL DEFAULT '',
      popular_trend_zh TEXT NOT NULL DEFAULT '', l2_founder_ops_json TEXT NOT NULL DEFAULT '[]', updated_at TEXT NOT NULL
    )
  `);
}

const safeJson = <T>(raw: unknown, fb: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fb; } };
const toNumOrNull = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
function polishChainCopyZh(raw: string): string {
  return String(raw || '')
    .replace(/准主网开闸前夜|准主网前夜/g, '即将上线主网')
    .replace(/主网实盘运行中|主网已实盘运行|主网实盘/g, '主网已上线')
    .replace(/首发蓄力中/g, '测试网阶段')
    .replace(/代表标的包括/g, '热门项目包括')
    .replace(/精选\s*(\d+)\s*个\s*S\/A\s*(?:原生|精选)?项目/g, '已收录 $1 个重点项目')
    .replace(/已追踪\s*(\d+)\s*个\s*S\/A\s*精选项目/g, '已收录 $1 个重点项目')
    .replace(/可行动节点/g, '近期活动')
    .replace(/开链前夜异动/g, '主网上线前升温')
    .replace(/测试网冲刺期/g, '测试网阶段')
    .replace(/战区/g, '生态')
    .replace(/标的/g, '项目');
}

function mapSnapshotRow(r: Record<string, unknown>): StoredChainSnapshotRecord {
  const stage_kind = String(r.stage_kind || '') === 'launch_eve' ? 'launch_eve' : 'mainnet_live';
  const tierRaw = String(r.ignition_tier || 'steady');
  const ignition_tier: ChainOnchainPulseSnapshot['ignition_tier'] = tierRaw === 'igniting' || tierRaw === 'warming' ? tierRaw : 'steady';
  const pulse: ChainOnchainPulseSnapshot = {
    stage_kind, stage_label_zh: polishChainCopyZh(String(r.stage_label_zh || '')) || (stage_kind === 'launch_eve' ? '即将上线主网' : '主网已上线'),
    tvl_usd: toNumOrNull(r.tvl_usd), tvl_label: polishChainCopyZh(String(r.tvl_label || '')), tvl_change_7d_pct: toNumOrNull(r.tvl_change_7d_pct),
    tx_24h: toNumOrNull(r.tx_24h), tx_24h_label: polishChainCopyZh(String(r.tx_24h_label || '')), tx_change_7d_pct: toNumOrNull(r.tx_change_7d_pct),
    total_wallets: toNumOrNull(r.total_wallets), wallets_label: polishChainCopyZh(String(r.wallets_label || '')), latest_block: toNumOrNull(r.latest_block),
    ignition_score: Math.max(0, Math.min(100, Math.round(Number(r.ignition_score || 0)))), ignition_tier,
    ignition_label_zh: polishChainCopyZh(String(r.ignition_label_zh || '')) || (ignition_tier === 'igniting' ? '🔥 正在起风' : ignition_tier === 'warming' ? '⚡ 主网上线前升温' : '稳步发展'),
    ignition_reason_zh: polishChainCopyZh(String(r.ignition_reason_zh || '')), popular_trend_zh: polishChainCopyZh(String(r.popular_trend_zh || '')), updated_at: String(r.updated_at || ''),
  };
  const ops = safeJson<PublicChainInsiderItem[]>(r.l2_founder_ops_json, []);
  return { pulse, l2FounderOps: Array.isArray(ops) ? ops : [] };
}

export function readAllChainOnchainSnapshots(intelDb: DatabaseSync): Map<string, StoredChainSnapshotRecord> {
  const out = new Map<string, StoredChainSnapshotRecord>();
  try {
    for (const r of intelDb.prepare(`SELECT * FROM chain_onchain_snapshots`).all() as Array<Record<string, unknown>>) {
      const slug = String(r.chain_slug || '').trim().toLowerCase();
      if (slug) out.set(slug, mapSnapshotRow(r));
    }
  } catch { /* table not initialized yet */ }
  return out;
}

const SECTOR_HINT_MAP: ReadonlyArray<[RegExp, string]> = [
  [/launchpad|发射台|打新|meme/i, '发射台打新'], [/dex|perp|amm|defi|yield|lending|stable|流动性|质押|收益/i, 'DeFi 与流动性'],
  [/nft|collect|tcg|game|链游|卡牌/i, '创世 NFT 与游戏'], [/ai|agent|算力/i, 'AI 代理生态'],
  [/rwa|stock|pay|wallet|支付|消费/i, '合规消费与支付'], [/infra|zk|privacy|bridge|跨链|基建/i, '生态基建'],
];

export function synthesizeChainPopularTrendZh(args: {
  slug: string; chainName: string; stageKind: 'launch_eve' | 'mainnet_live';
  projects: Array<{ display_name: string; handle?: string | null; sector?: string; grade?: string }>;
}): string {
  const topProjs = args.projects.filter((p) => p.grade === 'S' || p.grade === 'A').slice(0, 4);
  const counts = new Map<string, number>();
  for (const p of args.projects) {
    const hit = SECTOR_HINT_MAP.find(([re]) => re.test(String(p.sector || '')))?.[1];
    if (hit) counts.set(hit, (counts.get(hit) || 0) + 1);
  }
  const topSectors = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([s]) => s);
  const names = topProjs.map((p) => String(p.display_name || p.handle || '').trim()).filter(Boolean).slice(0, 3);
  const sectorStr = topSectors.join('、') || (args.slug === 'giwa' ? '发射台打新与韩系消费应用' : args.slug === 'zero' ? '原生发射台与早期 DeFi' : 'HYPE 原生流动性与发射台');
  const stageSuffix = args.stageKind === 'launch_eve' ? '主网即将上线，测试网与白名单活动密集。' : '主网已上线，资金与链上交互持续活跃。';
  return names.length > 0 ? `眼下热门赛道集中在${sectorStr}，热门项目包括 ${names.join('、')}；${stageSuffix}` : `重点围绕${sectorStr}布局早期头部协议；${stageSuffix}`;
}

export function buildFallbackOnchainPulse(args: {
  slug: string; chainName: string; saCount: number; surgingCount: number; upcomingMilestones: number;
  smartEndorsements: number; tvlUsd: number | null; tvlLabel: string;
  projects: Array<{ display_name: string; handle?: string | null; sector?: string; grade?: string }>; nowIso: string;
}): ChainOnchainPulseSnapshot {
  const stage_kind: 'launch_eve' | 'mainnet_live' = args.slug === 'zero' || args.slug === 'giwa' ? 'launch_eve' : 'mainnet_live';
  const rawScore = Math.min(95, 18 + args.saCount * 3 + args.surgingCount * 10 + args.upcomingMilestones * 6 + Math.min(25, Math.round(args.smartEndorsements * 0.4)));
  const ignition_tier: ChainOnchainPulseSnapshot['ignition_tier'] = rawScore >= 70 ? 'igniting' : rawScore >= 45 ? 'warming' : 'steady';
  return {
    stage_kind, stage_label_zh: stage_kind === 'launch_eve' ? '即将上线主网' : '主网已上线',
    tvl_usd: args.tvlUsd, tvl_label: args.tvlLabel || (stage_kind === 'launch_eve' ? '测试网阶段（主网未开）' : '链上资金统计中'),
    tvl_change_7d_pct: null, tx_24h: null, tx_24h_label: stage_kind === 'launch_eve' ? '测试网阶段' : '同步中', tx_change_7d_pct: null,
    total_wallets: null, wallets_label: '同步中', latest_block: null, ignition_score: rawScore, ignition_tier,
    ignition_label_zh: ignition_tier === 'igniting' ? '🔥 正在起风' : ignition_tier === 'warming' ? (stage_kind === 'launch_eve' ? '⚡ 主网上线前升温' : '⚡ 资金与项目升温') : '稳步发展',
    ignition_reason_zh: stage_kind === 'launch_eve'
      ? `已收录 ${args.saCount} 个重点项目，${args.upcomingMilestones} 个近期活动待开启，社区热度上升。`
      : `主网已收录 ${args.saCount} 个重点项目，${args.tvlLabel ? `链上资金 ${args.tvlLabel}` : '链上交互持续活跃'}。`,
    popular_trend_zh: synthesizeChainPopularTrendZh({ slug: args.slug, chainName: args.chainName, stageKind: stage_kind, projects: args.projects }),
    updated_at: args.nowIso,
  };
}

export function buildChainInsiderSummary(
  intelDb: DatabaseSync,
  slug: string,
  roster: { l1OfficialHandles: string[]; l2ProtocolHandles: string[]; l3HunterHandles: string[] } | null,
  savedFounderOps: PublicChainInsiderItem[] = [],
): ChainInsiderSummary {
  const clean = (h: string) => String(h || '').trim().replace(/^@+/, '').toLowerCase();
  const l1Set = new Set((roster?.l1OfficialHandles ?? []).map(clean).filter(Boolean));
  const l2ProtoSet = new Set((roster?.l2ProtocolHandles ?? []).map(clean).filter(Boolean));
  const privateL3Set = new Set((roster?.l3HunterHandles ?? []).map(clean).filter(Boolean));
  const founderSet = new Set<string>();
  const publicMap = new Map<string, PublicChainInsiderItem>();
  const addPublic = (item: PublicChainInsiderItem) => {
    const h = clean(item.handle);
    if (h && !publicMap.has(h)) publicMap.set(h, { ...item, handle: h, display_name: item.display_name || `@${h}` });
  };
  for (const h of l1Set) {
    if (!h.startsWith('xn--')) addPublic({ handle: h, display_name: `@${h}`, role_label_zh: '官方核心 / BD' });
  }
  const activeProjSet = new Set<string>();
  try {
    const activeRows = intelDb.prepare(`
      SELECT LOWER(handle) AS h FROM projects
      WHERE LOWER(chain_slug) = ? AND pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) != 'REJECT'
    `).all(slug) as Array<{ h?: string }>;
    for (const r of activeRows) if (r.h) activeProjSet.add(clean(r.h));
  } catch { /* minimal schema */ }
  for (const op of savedFounderOps) {
    const h = clean(op.handle);
    const projH = op.project_handle ? clean(op.project_handle) : '';
    if (!h || h.startsWith('xn--') || privateL3Set.has(h)) continue;
    if (projH && !activeProjSet.has(projH)) continue;
    founderSet.add(h);
    addPublic({ ...op, handle: h, role_label_zh: op.role_label_zh || '本土项目创始人' });
  }
  try {
    const teamRows = intelDb.prepare(`
      SELECT LOWER(m.person_handle) AS h, COALESCE(m.display_name, '') AS name, COALESCE(m.role_label_zh, m.role, '') AS role_title, LOWER(m.project_handle) AS proj
      FROM project_team_members m INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
      WHERE LOWER(p.chain_slug) = ? AND p.pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(p.grade, '')) != 'REJECT' LIMIT 30
    `).all(slug) as Array<{ h?: string; name?: string; role_title?: string; proj?: string }>;
    for (const r of teamRows) {
      const h = clean(r.h || '');
      if (!h || h.startsWith('xn--')) continue;
      founderSet.add(h);
      addPublic({ handle: h, display_name: r.name?.trim() || `@${h}`, role_label_zh: r.role_title?.trim() || '本土项目核心', ...(r.proj ? { project_handle: r.proj } : {}) });
    }
  } catch { /* minimal schema */ }
  // Privacy invariant: NEVER expose or copy `smart_accounts` handles into public lists or L1/L2 counts!
  // Only count non-public active `smart_accounts` tagged with this chain toward private `l3_hunter_count`.
  let l3SmartCount = 0;
  try {
    const saRows = intelDb.prepare(`
      SELECT LOWER(handle) AS h FROM smart_accounts
      WHERE status IN ('active', 'probation')
        AND (LOWER(COALESCE(chain_tags_json, '')) LIKE ? OR LOWER(COALESCE(ecosystem_slug, '')) = ?)
    `).all(`%"${slug}"%`, slug) as Array<{ h?: string }>;
    for (const r of saRows) {
      const h = clean(r.h || '');
      if (h && !l1Set.has(h) && !founderSet.has(h)) l3SmartCount += 1;
    }
  } catch { /* minimal schema */ }
  return {
    l1_official_count: l1Set.size, l2_protocol_count: l2ProtoSet.size,
    l2_founder_ops_count: founderSet.size, l3_hunter_count: Math.max(privateL3Set.size, l3SmartCount),
    public_official_and_founders: Array.from(publicMap.values())
      .filter((x) => l1Set.has(x.handle) || (!privateL3Set.has(x.handle) && founderSet.has(x.handle))).slice(0, 16),
  };
}

export function applyFocusOverviewEnrichment<T extends {
  slug: string; name: string; heat_tier: string; curated_count: number; sa_count: number; surging_24h_count: number;
  live_signals_count: number; upcoming_milestones_count: number; smart_endorsements_count: number;
  tvl_usd: number | null; tvl_label: string; is_focus_warzone?: boolean;
  stage_kind?: 'launch_eve' | 'mainnet_live'; stage_label_zh?: string; onchain_pulse?: ChainOnchainPulseSnapshot;
}>(
  intelDb: DatabaseSync,
  bySlug: Map<string, T>,
  projList: Array<{ chain_slug: string; display_name: string; handle: string; sector: string; grade: string }>,
  opts: { nowIso: string; canonicalName: (slug: string) => string; tvlMap?: Record<string, { tvlUsd: number; tvlLabel: string }> },
): { focus_chains: T[]; enrichedBySlug: Map<string, T> } {
  const snapshots = readAllChainOnchainSnapshots(intelDb);
  const projsBySlug = new Map<string, typeof projList>();
  for (const p of projList) { if (p.chain_slug) { const arr = projsBySlug.get(p.chain_slug) ?? []; arr.push(p); projsBySlug.set(p.chain_slug, arr); } }
  const enrich = (item: T): T => {
    const isFocus = FOCUS_WARZONE_SLUG_SET.has(item.slug);
    const pulse = snapshots.get(item.slug)?.pulse ?? (isFocus ? buildFallbackOnchainPulse({
      slug: item.slug, chainName: item.name, saCount: item.sa_count, surgingCount: item.surging_24h_count,
      upcomingMilestones: item.upcoming_milestones_count, smartEndorsements: item.smart_endorsements_count,
      tvlUsd: item.tvl_usd, tvlLabel: item.tvl_label, projects: projsBySlug.get(item.slug) ?? [], nowIso: opts.nowIso,
    }) : undefined);
    return { ...item, ...(isFocus ? { is_focus_warzone: true } : {}), ...(pulse ? { stage_kind: pulse.stage_kind, stage_label_zh: pulse.stage_label_zh, onchain_pulse: pulse } : {}) };
  };
  const enrichedBySlug = new Map<string, T>();
  for (const [k, v] of bySlug.entries()) enrichedBySlug.set(k, enrich(v));
  const focus_chains: T[] = FOCUS_WARZONE_SLUGS.map((slug) => {
    const ex = enrichedBySlug.get(slug);
    if (ex) return ex;
    const created = enrich({
      slug, name: opts.canonicalName(slug), heat_tier: 'hot', curated_count: 0, sa_count: 0, surging_24h_count: 0,
      live_signals_count: 0, upcoming_milestones_count: 0, smart_endorsements_count: 0,
      tvl_usd: opts.tvlMap?.[slug]?.tvlUsd ?? null, tvl_label: opts.tvlMap?.[slug]?.tvlLabel ?? '',
    } as T);
    enrichedBySlug.set(slug, created);
    return created;
  });
  return { focus_chains, enrichedBySlug };
}

export function buildSingleChainDeepExtras<F extends { project_handle: string | null; source_tag_zh?: string }>(
  intelDb: DatabaseSync,
  slug: string,
  stat: { name: string; sa_count: number; surging_24h_count: number; smart_endorsements_count: number; tvl_usd: number | null; tvl_label: string },
  rosterRow: Record<string, unknown> | undefined,
  projects: Array<{ display_name: string; handle: string | null; sector: string; grade: string }>,
  upcomingCount: number,
  rawFeed: F[],
  nowIso: string,
): { onchain_pulse: ChainOnchainPulseSnapshot; insider_summary: ChainInsiderSummary; live_feed: F[] } {
  const snapRec = readAllChainOnchainSnapshots(intelDb).get(slug);
  const onchain_pulse = snapRec?.pulse ?? buildFallbackOnchainPulse({
    slug, chainName: stat.name, saCount: stat.sa_count, surgingCount: stat.surging_24h_count,
    upcomingMilestones: upcomingCount, smartEndorsements: stat.smart_endorsements_count,
    tvlUsd: stat.tvl_usd, tvlLabel: stat.tvl_label, projects, nowIso,
  });
  const insider_summary = buildChainInsiderSummary(
    intelDb, slug,
    rosterRow ? { l1OfficialHandles: safeJson(rosterRow.l1_official_handles_json, []), l2ProtocolHandles: safeJson(rosterRow.l2_protocol_handles_json, []), l3HunterHandles: safeJson(rosterRow.l3_hunter_handles_json, []) } : null,
    snapRec?.l2FounderOps ?? [],
  );
  const pubSet = new Set(insider_summary.public_official_and_founders.map((x) => x.handle));
  const pubProjSet = new Set(insider_summary.public_official_and_founders.map((x) => x.project_handle || '').filter(Boolean));
  const live_feed = rawFeed.map((item) => {
    const h = String(item.project_handle || '').toLowerCase();
    return h && (pubSet.has(h) || pubProjSet.has(h)) ? { ...item, source_tag_zh: '官方/创始人动向' } : item;
  });
  return { onchain_pulse, insider_summary, live_feed };
}
