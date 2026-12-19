/**
 * Reson V2.1 — Chain 3-Column Board Aggregator SSOT (`<= 340L`).
 * Integrates `chain_rosters`, `listChainOpportunities`, `chain_onchain_snapshots`, and early
 * unlaunched L1/L2/AppChain rows from `projects` (read-only, never mutates `pool_tier`)
 * into strictly MECE 3 columns: `mature_active` | `upcoming_mainnet` | `newly_discovered`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  classifyProjectSector,
  isPersonalCommentaryOrNonProjectAccount,
  resolveProjectLaunchStage,
} from '@reson/core';
import {
  OPPORTUNITY_CHAIN_SEEDS,
  listChainOpportunities,
  normalizeOpportunityChainSlug,
} from '../agent-loop/chain-opportunity-scoring.js';
import { isPseudoChainSlug, readAllChainOnchainSnapshots } from './chain-deep-presenter.js';
import type { ProjectRow } from './project-types.js';
import { withDbReadCache } from './read-cache.js';

export type ChainBoardColumn = 'mature_active' | 'upcoming_mainnet' | 'newly_discovered';
export type ChainBoardType = 'L1' | 'L2' | 'AppChain' | 'Ecosystem';

export interface ChainBoardCardDto {
  slug: string;
  display_name: string;
  display_name_zh: string;
  chain_type: ChainBoardType;
  chain_bucket: ChainBoardColumn;
  signal_lamp: 'hot' | 'warm' | 'off';
  ignition_score: number;
  ignition_reason_zh: string;
  active_launchpads_count: number;
  new_launchpads_72h: number;
  new_projects_72h: number;
  tvl_usd: number | null;
  tvl_change_7d_pct: number | null;
  handle: string;
  avatar_url: string;
  one_liner_zh: string;
  website: string;
  first_seen_at: string;
  filter_query: string;
}

export interface ChainBoardResponse {
  columns: {
    mature_active: ChainBoardCardDto[];
    upcoming_mainnet: ChainBoardCardDto[];
    newly_discovered: ChainBoardCardDto[];
  };
  counts: {
    mature_active: number;
    upcoming_mainnet: number;
    newly_discovered: number;
    total: number;
  };
  updated_at: string;
}

export interface ChainBoardQuery {
  q?: string;
  limitPerCol?: number;
  nowMs?: number;
}

const MATURE_MAINNET_SLUGS = new Set([
  'ethereum', 'solana', 'bsc', 'base', 'arbitrum', 'optimism', 'polygon', 'avalanche',
  'sui', 'aptos', 'sei', 'ton', 'near', 'starknet', 'xlayer', 'hyperevm', 'hyperliquid',
  'berachain', 'monad', 'abstract', 'elysium', 'rise', 'giwa', 'robinhood', 'arc',
  'ink', 'scroll', 'linea', 'zksync', 'blast', 'mantle', 'fantom', 'sonic', 'tron',
  'bitcoin', 'canton', 'zero', 'celo', 'gnosis', 'cronos', 'cosmos', 'polkadot',
  'cardano', 'hedera', 'flow', 'ronin', 'unichain', 'soneium', 'taiko', 'worldchain',
  'stacks', 'merlin', 'core', 'kaia', 'story', 'movement', 'katana',
]);

const L2_SLUGS = new Set([
  'base', 'arbitrum', 'optimism', 'starknet', 'xlayer', 'rise', 'giwa', 'robinhood',
  'ink', 'scroll', 'linea', 'zksync', 'blast', 'mantle', 'abstract', 'megaeth',
  'unichain', 'soneium', 'taiko', 'worldchain', 'merlin', 'katana', 'aztec',
]);

const APPCHAIN_SLUGS = new Set(['elysium', 'hyperevm', 'hyperliquid', 'ronin', 'zero', 'canton', 'arc']);

const UPCOMING_MAINNET_RE =
  /(?:测试网|主网预告|主网定档|即将上线主网|准主网|主网上线倒计时|主网冲刺|先导测试网|激励测试网|公测阶段)|\b(?:testnet|devnet|incentivized\s*testnet|pre[\s-]*mainnet|mainnet\s*(?:soon|launch|coming|countdown|q[1-4]|announced|date)|launching\s+mainnet)\b/i;

const EARLY_CHAIN_POSITIVE_RE =
  /\b(?:layer\s*[123]\s*(?:chain|network|blockchain|protocol|rollup)?|l[123]\s*(?:chain|network|blockchain|rollup|protocol)|zk-?rollup|optimistic\s*rollup|app[\s-]*chain|modular\s*(?:chain|blockchain|l[12])|execution\s*layer|sovereign\s*rollup|svm\s*(?:chain|l2)|evm\s*(?:chain|l[12])|move\s*(?:chain|l1))\b|公链|二层(?:网络|公链|链)|三层链|应用链|专用链|执行层|模块化(?:公链|区块链|链)/i;

const NON_CHAIN_APP_RE =
  /\b(?:meme\s*launchpad|token\s*launchpad|perp(?:etual)?\s*dex|prediction\s*market|sportsbook|casino|nft\s*(?:collection|marketplace)|trading\s*(?:bot|terminal)|wallet\s*app|rpc\s*provider|indexer|block\s*explorer|bridge\s*aggregator|lending\s*protocol|yield\s*vault)\b|发射台|永续合约|预测市场|博彩|交易终端|交易机器人|钱包应用|跨链桥聚合|借贷协议|收益金库|链游/i;

const HARD_GARBAGE_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam|空号个人账号/i;
const GRADE_RANK: Record<string, number> = { S: 0, A: 1, B: 2, PENDING: 3, C: 4 };
const gradeRank = (g: string): number => GRADE_RANK[String(g || '').toUpperCase()] ?? 5;

export function inferChainType(slug: string, text = ''): ChainBoardType {
  if (L2_SLUGS.has(slug)) return 'L2';
  if (APPCHAIN_SLUGS.has(slug)) return 'AppChain';
  if (/\b(?:app[\s-]*chain|dedicated\s*chain)\b|应用链|专用链/i.test(text)) return 'AppChain';
  if (/\b(?:layer\s*2|l2|rollup|zk-?rollup|optimistic\s*rollup)\b|二层/i.test(text)) return 'L2';
  if (/\b(?:layer\s*1|l1|blockchain)\b|公链/i.test(text)) return 'L1';
  return 'Ecosystem';
}

export function isEarlyChainProjectRow(row: Partial<ProjectRow>): boolean {
  const hay = [row.sector_narrative, row.sub_narrative, row.one_liner_zh, row.one_liner_en, row.display_name]
    .filter(Boolean)
    .join(' ');
  if (!hay.trim()) return false;
  if (NON_CHAIN_APP_RE.test(hay)) return false;
  if (!EARLY_CHAIN_POSITIVE_RE.test(hay)) return false;
  if (String(row.sybil_status || '').trim().toLowerCase() === 'suspected_farm') return false;
  if (HARD_GARBAGE_RE.test(`${row.pool_reason_zh || ''} ${row.risk_note_zh || ''}`)) return false;
  if (isPersonalCommentaryOrNonProjectAccount(row)) return false;

  const sector = classifyProjectSector(row);
  if (['meme_launchpad', 'gamefi', 'perp_dex', 'tcg_rwa', 'stable_yield', 'prediction'].includes(sector)) {
    return false;
  }
  return true;
}

export interface ChainBoardColumnInput {
  slug: string;
  stageKind?: string | null;
  tvlUsd?: number | null;
  launchStage?: 'pre_launch' | 'live_operating' | 'post_tge' | null;
  hasUpcomingMilestone?: boolean;
  text?: string | null;
}

export function resolveChainBoardColumn(input: ChainBoardColumnInput): ChainBoardColumn {
  const slug = normalizeOpportunityChainSlug(input.slug);
  if (MATURE_MAINNET_SLUGS.has(slug)) return 'mature_active';
  if (input.tvlUsd !== null && input.tvlUsd !== undefined && input.tvlUsd > 0) return 'mature_active';
  if (input.launchStage === 'live_operating' || input.launchStage === 'post_tge') return 'mature_active';
  if (input.stageKind === 'mainnet_live') return 'mature_active';

  if (
    input.stageKind === 'launch_eve' ||
    input.hasUpcomingMilestone ||
    UPCOMING_MAINNET_RE.test(String(input.text || ''))
  ) {
    return 'upcoming_mainnet';
  }
  return 'newly_discovered';
}

function parseOfficialAnchors(raw: unknown): { handle: string; website: string } {
  try {
    const obj = JSON.parse(String(raw || '{}')) as { officialXHandle?: string; officialSiteUrl?: string };
    return {
      handle: String(obj.officialXHandle || '').trim().replace(/^@+/, ''),
      website: String(obj.officialSiteUrl || '').trim(),
    };
  } catch {
    return { handle: '', website: '' };
  }
}

export function buildChainBoard(
  intelDb: DatabaseSync,
  query: ChainBoardQuery = {},
): ChainBoardResponse {
  const nowMs = query.nowMs ?? Date.now();
  const qLower = String(query.q || '').trim().toLowerCase();
  const limitPerCol = Math.max(1, Math.min(100, Math.floor(query.limitPerCol ?? 40)));
  const key = `chain_board:${qLower}:${limitPerCol}`;
  return withDbReadCache(intelDb, key, 120_000, nowMs, () =>
    buildChainBoardUncached(intelDb, qLower, limitPerCol, nowMs),
  );
}

function buildChainBoardUncached(
  intelDb: DatabaseSync,
  qLower: string,
  limitPerCol: number,
  nowMs: number,
): ChainBoardResponse {
  const nowIso = new Date(nowMs).toISOString();

  const opportunities = listChainOpportunities(intelDb, { nowMs });
  const snapshots = readAllChainOnchainSnapshots(intelDb);

  const seedBySlug = new Map(OPPORTUNITY_CHAIN_SEEDS.map((s) => [s.slug, s]));
  const rosterMetaBySlug = new Map<string, { displayName: string; displayNameZh: string; handle: string; website: string; createdAt: string }>();
  try {
    const rows = intelDb
      .prepare(`SELECT slug, display_name, display_name_zh, status, official_anchors_json, created_at FROM chain_rosters WHERE status = 'active'`)
      .all() as Array<Record<string, unknown>>;
    for (const r of rows) {
      const slug = normalizeOpportunityChainSlug(String(r.slug || ''));
      if (!slug || isPseudoChainSlug(slug)) continue;
      const anchors = parseOfficialAnchors(r.official_anchors_json);
      rosterMetaBySlug.set(slug, {
        displayName: String(r.display_name || slug),
        displayNameZh: String(r.display_name_zh || r.display_name || slug),
        handle: anchors.handle,
        website: anchors.website,
        createdAt: String(r.created_at || ''),
      });
    }
  } catch { /* minimal schema */ }

  const activeMilestonesByHandle = new Set<string>();
  try {
    const msRows = intelDb
      .prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM project_milestones WHERE status != 'ended'`)
      .all() as Array<{ h?: string }>;
    for (const m of msRows) if (m.h) activeMilestonesByHandle.add(m.h);
  } catch { /* optional table */ }

  const bySlug = new Map<string, { card: ChainBoardCardDto; grade: string; createdAt: string }>();
  const handleToSlug = new Map<string, string>();

  // 1. Seed from `listChainOpportunities` (covers OPPORTUNITY_CHAIN_SEEDS + active chain_rosters)
  for (const op of opportunities) {
    const slug = normalizeOpportunityChainSlug(op.slug);
    if (!slug || isPseudoChainSlug(slug)) continue;
    const roster = rosterMetaBySlug.get(slug);
    const seed = seedBySlug.get(slug);
    const snap = snapshots.get(slug)?.pulse;
    const handle = roster?.handle || seed?.officialHandles[0] || '';
    const website = roster?.website || '';
    const oneLinerZh = (snap?.popular_trend_zh || op.ignition_reason_zh || '').trim();
    const bucket = resolveChainBoardColumn({
      slug,
      stageKind: snap?.stage_kind,
      tvlUsd: op.tvl_usd,
      text: `${snap?.stage_label_zh || ''} ${oneLinerZh} ${op.catalysts_7d.join(' ')}`,
    });

    const card: ChainBoardCardDto = {
      slug,
      display_name: op.display_name,
      display_name_zh: op.display_name_zh,
      chain_type: inferChainType(slug, `${op.display_name} ${oneLinerZh}`),
      chain_bucket: bucket,
      signal_lamp: op.signal_lamp,
      ignition_score: op.ignition_score,
      ignition_reason_zh: op.ignition_reason_zh,
      active_launchpads_count: op.active_launchpads_count,
      new_launchpads_72h: op.new_launchpads_72h,
      new_projects_72h: op.new_projects_72h,
      tvl_usd: op.tvl_usd,
      tvl_change_7d_pct: op.tvl_change_7d_pct,
      handle,
      avatar_url: '',
      one_liner_zh: oneLinerZh,
      website,
      first_seen_at: roster?.createdAt || op.updated_at || '',
      filter_query: `?chain=${encodeURIComponent(slug)}`,
    };
    bySlug.set(slug, { card, grade: 'A', createdAt: roster?.createdAt || '' });
    if (handle) handleToSlug.set(handle.toLowerCase(), slug);
    for (const h of seed?.officialHandles ?? []) handleToSlug.set(h.toLowerCase(), slug);
  }

  // 2. Integrate early unlaunched L1/L2/AppChain rows from `projects` (read-only, deduped by slug/handle)
  let projRows: ProjectRow[] = [];
  try {
    projRows = intelDb
      .prepare(
        `SELECT * FROM projects
         WHERE LOWER(COALESCE(pool_tier, '')) IN ('featured', 'tracked', 'observation')
           AND UPPER(COALESCE(grade, '')) != 'REJECT'
         ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) DESC
         LIMIT 2000`,
      )
      .all() as unknown as ProjectRow[];
  } catch {
    projRows = [];
  }

  for (const row of projRows) {
    const handle = String(row.handle || '').trim();
    const hLow = handle.toLowerCase();
    if (!hLow) continue;

    // If handle matches an existing chain's official handle, enrich avatar/one_liner/website without duplicating
    const matchedSlug = handleToSlug.get(hLow) ?? (bySlug.has(normalizeOpportunityChainSlug(hLow)) ? normalizeOpportunityChainSlug(hLow) : '');
    if (matchedSlug && bySlug.has(matchedSlug)) {
      const existing = bySlug.get(matchedSlug)!.card;
      if (!existing.avatar_url && row.avatar_url) existing.avatar_url = row.avatar_url;
      if (!existing.website && row.website_url) existing.website = row.website_url;
      if (!existing.handle) existing.handle = handle;
      continue;
    }

    if (!isEarlyChainProjectRow(row)) continue;

    const projSlug = normalizeOpportunityChainSlug(handle);
    if (!projSlug || isPseudoChainSlug(projSlug) || bySlug.has(projSlug)) continue;

    const launchStage = resolveProjectLaunchStage(row);
    const hasMs = activeMilestonesByHandle.has(hLow);
    const bucket = resolveChainBoardColumn({
      slug: projSlug,
      launchStage,
      hasUpcomingMilestone: hasMs,
      text: `${row.stage || ''} ${row.one_liner_zh || ''} ${row.one_liner_en || ''} ${row.campaign_phase_zh || ''}`,
    });

    const sigScore = Math.max(0, Math.min(100, Math.round(Number(row.signal_score || 0))));
    const card: ChainBoardCardDto = {
      slug: projSlug,
      display_name: String(row.display_name || handle).trim(),
      display_name_zh: String(row.display_name || handle).trim(),
      chain_type: inferChainType(projSlug, `${row.sector_narrative || ''} ${row.one_liner_zh || ''} ${row.one_liner_en || ''}`),
      chain_bucket: bucket,
      signal_lamp: sigScore >= 78 ? 'hot' : sigScore >= 60 ? 'warm' : 'off',
      ignition_score: sigScore,
      ignition_reason_zh: String(row.one_liner_zh || row.one_liner_en || '早期新公链项目，持续跟踪主网进展').trim().slice(0, 140),
      active_launchpads_count: 0,
      new_launchpads_72h: 0,
      new_projects_72h: 0,
      tvl_usd: null,
      tvl_change_7d_pct: null,
      handle,
      avatar_url: String(row.avatar_url || ''),
      one_liner_zh: String(row.one_liner_zh || row.one_liner_en || '').trim(),
      website: String(row.website_url || '').trim(),
      first_seen_at: String(row.first_seen_at || row.created_at || ''),
      filter_query: `?chain=${encodeURIComponent(projSlug)}`,
    };
    bySlug.set(projSlug, { card, grade: String(row.grade || 'B').toUpperCase(), createdAt: String(row.created_at || '') });
    handleToSlug.set(hLow, projSlug);
  }

  // 3. Apply q search filter and strictly MECE 3-column split
  const matched = Array.from(bySlug.values()).filter(({ card }) => {
    if (!qLower) return true;
    const hay = `${card.slug} ${card.display_name} ${card.display_name_zh} ${card.handle} ${card.one_liner_zh} ${card.chain_type}`.toLowerCase();
    return hay.includes(qLower);
  });

  const mature: typeof matched = [];
  const upcoming: typeof matched = [];
  const newly: typeof matched = [];
  for (const item of matched) {
    if (item.card.chain_bucket === 'mature_active') mature.push(item);
    else if (item.card.chain_bucket === 'upcoming_mainnet') upcoming.push(item);
    else newly.push(item);
  }

  mature.sort((a, b) =>
    b.card.ignition_score - a.card.ignition_score ||
    b.card.active_launchpads_count - a.card.active_launchpads_count ||
    b.card.new_launchpads_72h - a.card.new_launchpads_72h ||
    (b.card.tvl_usd ?? 0) - (a.card.tvl_usd ?? 0) ||
    a.card.slug.localeCompare(b.card.slug),
  );
  upcoming.sort((a, b) =>
    b.card.ignition_score - a.card.ignition_score ||
    gradeRank(a.grade) - gradeRank(b.grade) ||
    b.card.first_seen_at.localeCompare(a.card.first_seen_at),
  );
  newly.sort((a, b) =>
    b.card.first_seen_at.localeCompare(a.card.first_seen_at) ||
    b.createdAt.localeCompare(a.createdAt) ||
    a.card.slug.localeCompare(b.card.slug),
  );

  return {
    columns: {
      mature_active: mature.slice(0, limitPerCol).map((x) => x.card),
      upcoming_mainnet: upcoming.slice(0, limitPerCol).map((x) => x.card),
      newly_discovered: newly.slice(0, limitPerCol).map((x) => x.card),
    },
    counts: {
      mature_active: mature.length,
      upcoming_mainnet: upcoming.length,
      newly_discovered: newly.length,
      total: mature.length + upcoming.length + newly.length,
    },
    updated_at: nowIso,
  };
}
