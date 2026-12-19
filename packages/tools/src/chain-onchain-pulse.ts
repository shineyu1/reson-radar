/**
 * Keyless Live On-Chain Pulse & Ignition Thermometer (`chain-onchain-pulse.ts`, <270L).
 * Constitution v1.1 Focus Warzones (`zero`, `giwa`, `elysium`) + generic fallback:
 *  - Zero paid APIs; skips live HTTP under NODE_ENV=test unless opts.fetchFn is injected.
 *  - 6s abort timeout per probe, graceful degradation on 404/timeout.
 */

import { fetchChainTvlMap, formatUsdCompact } from './chain-tvl-fetcher.js';

export const FOCUS_WARZONE_SLUGS = ['zero', 'giwa', 'elysium'] as const;
export type FocusWarzoneSlug = (typeof FOCUS_WARZONE_SLUGS)[number];

export interface ChainOnchainPulseSnapshot {
  stage_kind: 'launch_eve' | 'mainnet_live'; stage_label_zh: string;
  tvl_usd: number | null; tvl_label: string; tvl_change_7d_pct: number | null;
  tx_24h: number | null; tx_24h_label: string; tx_change_7d_pct: number | null;
  total_wallets: number | null; wallets_label: string; latest_block: number | null;
  ignition_score: number; ignition_tier: 'igniting' | 'warming' | 'steady';
  ignition_label_zh: string; ignition_reason_zh: string; popular_trend_zh: string; updated_at: string;
}

export interface ChainIgnitionInput {
  chainSlug: string; stageKind: 'launch_eve' | 'mainnet_live';
  tvlUsd?: number | null; tvlChange7dPct?: number | null; tx24h?: number | null; txChange7dPct?: number | null;
  totalWallets?: number | null; latestBlock?: number | null; livePacketFlow?: boolean;
  curatedCount?: number; surging24hCount?: number; smartEndorsementsCount?: number; upcomingMilestonesCount?: number;
}

export interface ChainIgnitionResult {
  ignition_score: number; ignition_tier: 'igniting' | 'warming' | 'steady';
  ignition_label_zh: string; ignition_reason_zh: string;
}

export interface FetchFocusChainPulseOptions {
  fetchFn?: typeof globalThis.fetch; nowFn?: () => number; timeoutMs?: number;
  curatedCount?: number; surging24hCount?: number; smartEndorsementsCount?: number; upcomingMilestonesCount?: number;
  popularTrendZh?: string; tvlMap?: Record<string, { tvlUsd: number; tvlLabel?: string }>;
}

const DEFAULT_TIMEOUT_MS = 6_000;
const GIWA_STATS_URL = 'https://sepolia-explorer.giwa.io/api/v2/stats';
const GIWA_TX_CHART_URL = 'https://sepolia-explorer.giwa.io/api/v2/stats/charts/transactions';
const GIWA_RPC_URL = 'https://sepolia-rpc.giwa.io';
const ELYSIUM_STATS_URL = 'https://elyscan.live/api/v2/stats';
const ELYSIUM_TX_CHART_URL = 'https://elyscan.live/api/v2/stats/charts/transactions';
const ELYSIUM_RPC_URL = 'https://rpc.elysium.kinetiq.xyz';
const KINETIQ_PROTOCOL_URL = 'https://api.llama.fi/protocol/kinetiq';
const LZ_MESSAGES_URL = 'https://scan.layerzero-api.com/v1/messages/latest?limit=20';

function toPosNum(v: unknown): number | null {
  const n = Number(typeof v === 'string' ? v.replace(/,/g, '').trim() : v);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function formatCountZh(value: number | null | undefined, unit = ''): string {
  if (value === null || value === undefined) return '—';
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return '—';
  if (n === 0) return `0${unit}`;
  if (n >= 1e8) {
    const s = n / 1e8;
    return `${s >= 100 ? Math.round(s) : Number(s.toFixed(2))}亿${unit}`;
  }
  if (n >= 1e4) {
    const s = n / 1e4;
    return `${s >= 100 ? Math.round(s) : Number(s.toFixed(1))}万${unit}`;
  }
  return `${Math.round(n).toLocaleString('en-US')}${unit}`;
}

const fmtSignedPct = (pct: number): string => {
  const r = Number(pct.toFixed(1));
  return `${r >= 0 ? '+' : ''}${r}%`;
};

export function computeChainIgnitionScore(input: ChainIgnitionInput): ChainIgnitionResult {
  const { stageKind } = input;
  const tx24h = toPosNum(input.tx24h), wallets = toPosNum(input.totalWallets), tvl = toPosNum(input.tvlUsd);
  const txPct = typeof input.txChange7dPct === 'number' && Number.isFinite(input.txChange7dPct) ? input.txChange7dPct : null;
  const tvlPct = typeof input.tvlChange7dPct === 'number' && Number.isFinite(input.tvlChange7dPct) ? input.tvlChange7dPct : null;
  const curated = Math.max(0, Number(input.curatedCount || 0));
  const surging = Math.max(0, Number(input.surging24hCount || 0));
  const smart = Math.max(0, Number(input.smartEndorsementsCount || 0));
  const milestones = Math.max(0, Number(input.upcomingMilestonesCount || 0));

  let score = tx24h || wallets || tvl || input.latestBlock || input.livePacketFlow || curated > 0 ? 18 : 10;
  if (tx24h !== null) score += tx24h >= 1_000_000 ? 22 : tx24h >= 100_000 ? 15 : tx24h >= 10_000 ? 9 : 4;
  if (txPct !== null) score += txPct >= 30 ? 20 : txPct >= 15 ? 14 : txPct >= 5 ? 8 : txPct <= -25 ? -8 : 0;
  if (wallets !== null) score += wallets >= 1_000_000 ? 14 : wallets >= 100_000 ? 9 : wallets >= 10_000 ? 4 : 1;
  if (tvl !== null) score += tvl >= 100_000_000 ? 18 : tvl >= 10_000_000 ? 11 : tvl >= 1_000_000 ? 5 : 2;
  if (tvlPct !== null) score += tvlPct >= 15 ? 16 : tvlPct >= 5 ? 10 : tvlPct <= -15 ? -8 : 0;
  score += surging >= 3 ? 16 : surging >= 1 ? 9 : 0;
  score += milestones >= 3 ? 14 : milestones >= 1 ? 8 : 0;
  score += smart >= 10 ? 14 : smart >= 3 ? 8 : smart >= 1 ? 4 : 0;
  score += curated >= 8 ? 10 : curated >= 3 ? 6 : curated >= 1 ? 3 : 0;
  if (input.livePacketFlow) score += 10;

  const finalScore = Math.max(0, Math.min(100, Math.round(score)));
  const ignition_tier: ChainIgnitionResult['ignition_tier'] =
    finalScore >= 70 ? 'igniting' : finalScore >= 45 ? 'warming' : 'steady';
  const ignition_label_zh =
    ignition_tier === 'igniting' ? '🔥 正在起风'
      : ignition_tier === 'warming' ? (stageKind === 'launch_eve' ? '⚡ 主网上线前升温' : '⚡ 链上升温中')
        : '稳步发展';

  const parts: string[] = [];
  if (tvl !== null) parts.push(`生态资金规模达 ${formatUsdCompact(tvl)}${tvlPct !== null ? `（7日 ${fmtSignedPct(tvlPct)}）` : ''}`);
  if (tx24h !== null) parts.push(`日交易 ${formatCountZh(tx24h, '笔')}${txPct !== null ? `（较7日均值 ${fmtSignedPct(txPct)}）` : ''}`);
  if (wallets !== null) parts.push(`累计地址 ${formatCountZh(wallets)}`);
  if (input.livePacketFlow && tx24h === null) parts.push('LayerZero 跨链消息持续活跃');
  if (curated > 0 || milestones > 0) parts.push(`已收录 ${curated} 个重点项目${milestones > 0 ? `、${milestones} 个近期活动` : ''}`);

  const fallbackReason = stageKind === 'launch_eve'
    ? '即将上线主网，持续关注测试网活跃度与早期活动'
    : '主网已上线，持续关注资金规模、活跃钱包与头部项目动态';
  return { ignition_score: finalScore, ignition_tier, ignition_label_zh, ignition_reason_zh: parts.length > 0 ? parts.slice(0, 3).join('，') : fallbackReason };
}

async function fetchJsonSafe(fetchImpl: typeof globalThis.fetch, url: string, timeoutMs: number, init?: RequestInit): Promise<unknown | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const resp = await fetchImpl(url, { ...init, headers: { accept: 'application/json', ...(init?.headers || {}) }, signal: controller.signal });
    return resp && resp.ok ? await resp.json() : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRpcBlockNumber(fetchImpl: typeof globalThis.fetch, rpcUrl: string, timeoutMs: number): Promise<number | null> {
  const data = await fetchJsonSafe(fetchImpl, rpcUrl, timeoutMs, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
  }) as { result?: unknown } | null;
  if (!data || typeof data.result !== 'string') return null;
  const n = Number.parseInt(data.result, 16);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function parseBlockscoutTxChart(raw: unknown): { latestTx: number | null; change7dPct: number | null } {
  const arr = Array.isArray((raw as { chart_data?: unknown })?.chart_data) ? (raw as { chart_data: Array<Record<string, unknown>> }).chart_data : [];
  const points = arr
    .map((r) => ({ date: String(r?.date || ''), count: Number(r?.transactions_count ?? r?.tx_count ?? r?.transaction_count ?? r?.value ?? NaN) }))
    .filter((p) => p.date && Number.isFinite(p.count) && p.count > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (points.length === 0) return { latestTx: null, change7dPct: null };
  const latest = points[points.length - 1]!.count;
  const prior = points.slice(Math.max(0, points.length - 8), points.length - 1);
  if (prior.length === 0) return { latestTx: latest, change7dPct: null };
  const avg = prior.reduce((acc, p) => acc + p.count, 0) / prior.length;
  return { latestTx: latest, change7dPct: avg > 0 ? Number((((latest - avg) / avg) * 100).toFixed(1)) : null };
}

function parseProtocolTvl(raw: unknown): { tvlUsd: number | null; change7dPct: number | null } {
  const obj = (raw && typeof raw === 'object' ? raw : null) as Record<string, unknown> | null;
  if (!obj) return { tvlUsd: null, change7dPct: null };
  const tvlArr = Array.isArray(obj.tvl)
    ? (obj.tvl as Array<Record<string, unknown>>)
        .map((r) => ({ date: Number(r?.date || 0), usd: Number(r?.totalLiquidityUSD ?? r?.tvl ?? NaN) }))
        .filter((r) => Number.isFinite(r.usd) && r.usd > 0).sort((a, b) => a.date - b.date)
    : [];
  if (tvlArr.length > 0) {
    const latest = tvlArr[tvlArr.length - 1]!;
    const targetSec = latest.date - 7 * 86400;
    let prev = tvlArr[Math.max(0, tvlArr.length - 8)]!;
    for (const item of tvlArr) {
      if (Math.abs(item.date - targetSec) < Math.abs(prev.date - targetSec)) prev = item;
    }
    const change7dPct = prev && prev !== latest && prev.usd > 0 ? Number((((latest.usd - prev.usd) / prev.usd) * 100).toFixed(1)) : null;
    return { tvlUsd: latest.usd, change7dPct };
  }
  const chains = (obj.currentChainTvls && typeof obj.currentChainTvls === 'object' ? obj.currentChainTvls : null) as Record<string, unknown> | null;
  if (!chains) return { tvlUsd: null, change7dPct: null };
  let sum = 0;
  for (const [k, v] of Object.entries(chains)) {
    if (/borrowed|staking|pool2|vesting/i.test(k)) continue;
    const n = Number(v);
    if (Number.isFinite(n) && n > 0) sum += n;
  }
  return { tvlUsd: sum > 0 ? sum : null, change7dPct: null };
}

export async function fetchFocusChainOnchainPulse(rawSlug: string, opts: FetchFocusChainPulseOptions = {}): Promise<ChainOnchainPulseSnapshot> {
  const slug = String(rawSlug || '').trim().toLowerCase();
  const nowIso = new Date((opts.nowFn || Date.now)()).toISOString();
  const timeoutMs = Math.max(1_000, Number(opts.timeoutMs || DEFAULT_TIMEOUT_MS));
  const fetchImpl = opts.fetchFn || globalThis.fetch;
  const canFetch = !(!opts.fetchFn && process.env.NODE_ENV === 'test') && typeof fetchImpl === 'function';

  let stageKind: 'launch_eve' | 'mainnet_live' = slug === 'giwa' || slug === 'zero' ? 'launch_eve' : 'mainnet_live';
  let tvlUsd: number | null = opts.tvlMap?.[slug]?.tvlUsd ?? null;
  let tvlChange7dPct: number | null = null, tx24h: number | null = null, txChange7dPct: number | null = null;
  let totalWallets: number | null = null, latestBlock: number | null = null, livePacketFlow = false;

  if (slug === 'giwa' && canFetch) {
    const [stats, chart, rpcBlock] = await Promise.all([
      fetchJsonSafe(fetchImpl, GIWA_STATS_URL, timeoutMs) as Promise<Record<string, unknown> | null>,
      fetchJsonSafe(fetchImpl, GIWA_TX_CHART_URL, timeoutMs),
      fetchRpcBlockNumber(fetchImpl, GIWA_RPC_URL, timeoutMs),
    ]);
    const parsedChart = parseBlockscoutTxChart(chart);
    tx24h = toPosNum(stats?.transactions_today) ?? parsedChart.latestTx;
    txChange7dPct = parsedChart.change7dPct;
    totalWallets = toPosNum(stats?.total_addresses);
    latestBlock = rpcBlock ?? toPosNum(stats?.total_blocks);
  } else if (slug === 'elysium' && canFetch) {
    const [stats, chart, rpcBlock, tvlMap, kinetiqRaw] = await Promise.all([
      fetchJsonSafe(fetchImpl, ELYSIUM_STATS_URL, timeoutMs) as Promise<Record<string, unknown> | null>,
      fetchJsonSafe(fetchImpl, ELYSIUM_TX_CHART_URL, timeoutMs),
      fetchRpcBlockNumber(fetchImpl, ELYSIUM_RPC_URL, timeoutMs),
      opts.tvlMap ? Promise.resolve(opts.tvlMap) : fetchChainTvlMap({ fetchFn: opts.fetchFn, forceRefresh: Boolean(opts.fetchFn) }),
      fetchJsonSafe(fetchImpl, KINETIQ_PROTOCOL_URL, timeoutMs),
    ]);
    const parsedChart = parseBlockscoutTxChart(chart), kinetiq = parseProtocolTvl(kinetiqRaw);
    tvlUsd = Math.max(toPosNum(tvlMap?.elysium?.tvlUsd) ?? 0, kinetiq.tvlUsd ?? 0) || null;
    tvlChange7dPct = kinetiq.change7dPct;
    tx24h = toPosNum(stats?.transactions_today) ?? parsedChart.latestTx;
    txChange7dPct = parsedChart.change7dPct;
    totalWallets = toPosNum(stats?.total_addresses);
    latestBlock = rpcBlock ?? toPosNum(stats?.total_blocks);
  } else if (slug === 'zero' && canFetch) {
    const lzRaw = await fetchJsonSafe(fetchImpl, LZ_MESSAGES_URL, timeoutMs) as { data?: unknown } | unknown[] | null;
    livePacketFlow = (Array.isArray(lzRaw) ? lzRaw : Array.isArray(lzRaw?.data) ? lzRaw.data : []).length > 0;
  } else if (slug !== 'giwa' && slug !== 'zero' && slug !== 'elysium') {
    if (tvlUsd === null && canFetch) tvlUsd = toPosNum((await fetchChainTvlMap({ fetchFn: opts.fetchFn, forceRefresh: Boolean(opts.fetchFn) }))[slug]?.tvlUsd);
    stageKind = tvlUsd !== null && tvlUsd > 0 ? 'mainnet_live' : 'launch_eve';
  }

  const ignition = computeChainIgnitionScore({
    chainSlug: slug, stageKind, tvlUsd, tvlChange7dPct, tx24h, txChange7dPct, totalWallets, latestBlock, livePacketFlow,
    curatedCount: opts.curatedCount, surging24hCount: opts.surging24hCount,
    smartEndorsementsCount: opts.smartEndorsementsCount, upcomingMilestonesCount: opts.upcomingMilestonesCount,
  });

  const stage_label_zh = stageKind === 'launch_eve' ? '即将上线主网' : '主网已上线';
  const tvl_label = tvlUsd !== null && tvlUsd > 0 ? formatUsdCompact(tvlUsd)
    : slug === 'giwa' ? '测试网阶段（主网未开）' : slug === 'zero' ? '即将上线主网' : '主网早期阶段';
  const tx_24h_label = tx24h !== null ? formatCountZh(tx24h, '笔')
    : slug === 'zero' && livePacketFlow ? '跨链活跃' : '主网待上线';
  const wallets_label = totalWallets !== null ? formatCountZh(totalWallets) : slug === 'zero' ? '测试网阶段' : '—';
  const defaultTrend = slug === 'giwa'
    ? 'Upbit 旗下 GIWA 处于测试网阶段，原生发射台与 DeFi/消费应用正在预热'
    : slug === 'zero'
      ? 'LayerZero 生态 Zero 链即将上线主网，NFT、发射台与早期项目正在抢先布局'
      : slug === 'elysium'
        ? 'Elysium 主网依托 Kinetiq 质押资金，DeFi 与 AI 生态项目加速落地'
        : '持续关注本链原生早期项目与聪明钱资金流向';

  return {
    stage_kind: stageKind, stage_label_zh, tvl_usd: tvlUsd, tvl_label, tvl_change_7d_pct: tvlChange7dPct,
    tx_24h: tx24h, tx_24h_label, tx_change_7d_pct: txChange7dPct, total_wallets: totalWallets, wallets_label,
    latest_block: latestBlock, ...ignition, popular_trend_zh: opts.popularTrendZh?.trim() || defaultTrend, updated_at: nowIso,
  };
}
