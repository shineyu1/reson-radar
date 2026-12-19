/**
 * Keyless Multi-Source On-Chain Three-Flow Sync (`<= 270` lines).
 * Sources: DefiLlama DEX Volume, Protocol Fees, Historical TVL, growthepie DAA/txcount, Blockscout v2 Stats.
 * 6h in-memory TTL + disk cache (`data/cache/onchain-flows.json`) + 8s per-source timeout.
 */

import fs from 'node:fs';
import path from 'node:path';
import type { ChainOnchainPulseSnapshot } from './chain-deep-presenter.js';
import { getDefiLlamaProtocolsByChain } from './defillama-protocols-sync.js';
import { isWebOnlyRole } from '../role-config.js';

export interface ProtocolFlowMetric { volume_24h: number; fees_24h: number; }
export interface ChainOnchainFlow {
  dex_volume_24h: number | null; dex_volume_7d: number | null; dex_change_1d: number | null;
  fees_24h: number | null; fees_change_1d: number | null;
  wallets_count: number | null; wallets_kind: 'daa' | 'total_wallets' | null;
  tx_24h: number | null; tvl_change_7d: number | null;
  wallets_sparkline: number[]; tvl_sparkline: number[];
  protocol_flows: Record<string, ProtocolFlowMetric>;
}
interface OnchainFlowCachePayload { updated_at_ms: number; by_chain: Record<string, ChainOnchainFlow>; }
interface ChainBuildAcc {
  dex24: number; dex7d: number; dexPrev24: number; fees24: number; feesPrev24: number;
  protos: Map<string, ProtocolFlowMetric>;
  wallets: number | null; walletsKind: 'daa' | 'total_wallets' | null; tx24: number | null;
  tvlChange7d: number | null; walletsSpark: number[]; tvlSpark: number[];
}

const TTL_MS = 6 * 3_600_000, FETCH_TIMEOUT_MS = 8_000, MAX_PROTO_FLOWS_PER_CHAIN = 120;
const CHAIN_MAP: Readonly<Record<string, string>> = Object.freeze({
  ethereum: 'ethereum', eth: 'ethereum', base: 'base', solana: 'solana', sol: 'solana',
  bsc: 'bsc', binance: 'bsc', 'bnb chain': 'bsc', arbitrum: 'arbitrum', 'arbitrum one': 'arbitrum',
  'hyperliquid l1': 'hyperevm', hyperevm: 'hyperevm', hyperliquid: 'hyperevm',
  robinhood: 'robinhood', 'robinhood chain': 'robinhood', 'robinhood-chain': 'robinhood',
  sui: 'sui', monad: 'monad', starknet: 'starknet', ton: 'ton', berachain: 'berachain',
  optimism: 'optimism', 'op mainnet': 'optimism', ink: 'ink', 'x layer': 'xlayer', xlayer: 'xlayer',
  sonic: 'sonic', polygon: 'polygon', 'polygon pos': 'polygon', polygon_pos: 'polygon',
  polygon_zkevm: 'polygon_zkevm', 'polygon zkevm': 'polygon_zkevm', avalanche: 'avalanche',
  bitcoin: 'bitcoin', linea: 'linea', abstract: 'abstract', aptos: 'aptos', sei: 'sei',
  scroll: 'scroll', near: 'near', cardano: 'cardano', tron: 'tron', injective: 'injective',
  canton: 'canton', elysium: 'elysium', giwa: 'giwa', zero: 'zero', mantle: 'mantle',
  zksync: 'zksync', 'zksync era': 'zksync', zksync_era: 'zksync', era: 'zksync',
  megaeth: 'megaeth', unichain: 'unichain', plume: 'plume', 'plume mainnet': 'plume',
});
const GROWTHEPIE_CHAINS: ReadonlyArray<readonly [string, string]> = [
  ['base', 'base'], ['arbitrum', 'arbitrum'], ['optimism', 'optimism'], ['ethereum', 'ethereum'],
  ['starknet', 'starknet'], ['linea', 'linea'], ['ink', 'ink'], ['zksync_era', 'zksync'], ['scroll', 'scroll'],
  ['mantle', 'mantle'], ['polygon_zkevm', 'polygon_zkevm'], ['polygon_pos', 'polygon'], ['robinhood', 'robinhood'],
  ['megaeth', 'megaeth'], ['unichain', 'unichain'], ['plume', 'plume'],
];
const BLOCKSCOUT_STATS: ReadonlyArray<readonly [string, readonly string[]]> = [
  ['robinhood', ['https://robinhoodchain.blockscout.com/api/v2/stats', 'https://explorer.testnet.chain.robinhood.com/api/v2/stats']],
  ['giwa', ['https://sepolia-explorer.giwa.io/api/v2/stats']], ['elysium', ['https://elyscan.live/api/v2/stats']],
  ['ink', ['https://explorer.inkonchain.com/api/v2/stats']],
];
const HISTORICAL_TVL_CHAINS: ReadonlyArray<readonly [string, string]> = [
  ['ethereum', 'Ethereum'], ['solana', 'Solana'], ['base', 'Base'], ['arbitrum', 'Arbitrum'], ['bsc', 'BSC'],
  ['hyperevm', 'Hyperliquid L1'], ['robinhood', 'Robinhood Chain'], ['sui', 'Sui'], ['monad', 'Monad'],
  ['optimism', 'OP Mainnet'], ['avalanche', 'Avalanche'], ['polygon', 'Polygon'], ['ton', 'TON'], ['ink', 'Ink'],
  ['starknet', 'Starknet'], ['berachain', 'Berachain'], ['sonic', 'Sonic'], ['elysium', 'Elysium'],
];

let memoryCache: OnchainFlowCachePayload | null = null, diskLoaded = false, warmupScheduled = false;
let refreshInFlight: Promise<boolean> | null = null;
let loadedMtimeMs = 0, lastDiskAttemptMs = 0;

const isTestEnv = (env?: Record<string, string | undefined>) => String(env?.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase() === 'test';
const normChain = (raw: unknown) => CHAIN_MAP[String(raw || '').trim().toLowerCase()] || '';
const emptyFlow = (): ChainOnchainFlow => ({
  dex_volume_24h: null, dex_volume_7d: null, dex_change_1d: null, fees_24h: null, fees_change_1d: null,
  wallets_count: null, wallets_kind: null, tx_24h: null, tvl_change_7d: null, wallets_sparkline: [], tvl_sparkline: [], protocol_flows: {},
});
function resolveCacheFilePath(): string {
  const cwd = process.cwd(), direct = path.join(cwd, 'data', 'cache', 'onchain-flows.json');
  if (fs.existsSync(path.join(cwd, 'data'))) return direct;
  const p2 = path.resolve(cwd, '..', '..', 'data', 'cache', 'onchain-flows.json');
  return fs.existsSync(path.resolve(cwd, '..', '..', 'data')) ? p2 : direct;
}

function loadDiskCacheOnce(force = false): void {
  if (isTestEnv() || (!force && diskLoaded)) return;
  diskLoaded = true;
  try {
    const fp = resolveCacheFilePath();
    if (!fs.existsSync(fp)) return;
    const mtimeMs = fs.statSync(fp).mtimeMs;
    if (force && mtimeMs <= loadedMtimeMs) return;
    const raw = JSON.parse(fs.readFileSync(fp, 'utf8')) as Partial<OnchainFlowCachePayload>;
    if (raw?.by_chain && typeof raw.by_chain === 'object') {
      memoryCache = { updated_at_ms: Number(raw.updated_at_ms || 0), by_chain: raw.by_chain };
      loadedMtimeMs = mtimeMs;
    }
  } catch { /* ignore malformed cache */ }
}

async function fetchJsonSafe(url: string): Promise<unknown | null> {
  try {
    const resp = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    return resp.ok ? await resp.json() : null;
  } catch { return null; }
}

function getAcc(map: Map<string, ChainBuildAcc>, slug: string): ChainBuildAcc {
  let a = map.get(slug);
  if (!a) {
    a = { dex24: 0, dex7d: 0, dexPrev24: 0, fees24: 0, feesPrev24: 0, protos: new Map(), wallets: null, walletsKind: null, tx24: null, tvlChange7d: null, walletsSpark: [], tvlSpark: [] };
    map.set(slug, a);
  }
  return a;
}

function extractBreakdownBySlug(p: Record<string, unknown>): Map<string, number> {
  const perSlug = new Map<string, number>();
  const b24 = p.breakdown24h;
  if (b24 && typeof b24 === 'object') {
    for (const [ck, inner] of Object.entries(b24 as Record<string, unknown>)) {
      const slug = normChain(ck);
      if (!slug) continue;
      let val = 0;
      if (inner && typeof inner === 'object') {
        for (const v of Object.values(inner as Record<string, unknown>)) if (Number.isFinite(Number(v)) && Number(v) > 0) val += Number(v);
      } else if (Number.isFinite(Number(inner)) && Number(inner) > 0) val = Number(inner);
      if (val > 0) perSlug.set(slug, (perSlug.get(slug) || 0) + val);
    }
  }
  if (perSlug.size === 0 && Array.isArray(p.chains) && p.chains.length === 1) {
    const slug = normChain(p.chains[0]), tot = Number(p.total24h || 0);
    if (slug && Number.isFinite(tot) && tot > 0) perSlug.set(slug, tot);
  }
  return perSlug;
}

function accumulateLlamaOverview(map: Map<string, ChainBuildAcc>, raw: unknown, mode: 'dex' | 'fees'): void {
  const protocols = Array.isArray((raw as { protocols?: unknown })?.protocols) ? (raw as { protocols: Record<string, unknown>[] }).protocols : [];
  for (const p of protocols) {
    const perSlug = extractBreakdownBySlug(p);
    if (perSlug.size === 0) continue;
    let sumB = 0;
    for (const v of perSlug.values()) sumB += v;
    const tot7d = Number(p.total7d || 0), totPrev = Number(p.total48hto24h || 0), chg1d = Number(p.change_1d);
    const parent = String(p.parentProtocol || '').trim().toLowerCase().replace(/^parent#/, '');
    const keys = Array.from(new Set([p.name, p.displayName, parent, parent.replace(/-/g, ' ')].map((v) => String(v || '').trim().toLowerCase()).filter(Boolean)));
    for (const [slug, val] of perSlug.entries()) {
      const share = sumB > 0 ? val / sumB : 0;
      const prevEst = totPrev > 0 ? totPrev * share : (Number.isFinite(chg1d) && chg1d > -99 ? val / (1 + chg1d / 100) : val);
      const acc = getAcc(map, slug);
      if (mode === 'dex') { acc.dex24 += val; acc.dex7d += tot7d > 0 ? tot7d * share : 0; acc.dexPrev24 += prevEst; }
      else { acc.fees24 += val; acc.feesPrev24 += prevEst; }
      if (val >= 50) {
        for (const k of keys) {
          const cur = acc.protos.get(k) || { volume_24h: 0, fees_24h: 0 };
          if (mode === 'dex') cur.volume_24h += val; else cur.fees_24h += val;
          acc.protos.set(k, cur);
        }
      }
    }
  }
}

function parseGtpSeries(raw: unknown): number[] {
  const data = (raw as { details?: { timeseries?: { daily?: { data?: unknown[] } } } })?.details?.timeseries?.daily?.data;
  return Array.isArray(data)
    ? data.map((pt) => (Array.isArray(pt) ? Number(pt[1]) : NaN)).filter((v) => Number.isFinite(v) && v >= 0).slice(-7).map((v) => Math.round(v))
    : [];
}

export async function refreshOnchainFlowCacheOnce(opts: { force?: boolean } = {}): Promise<boolean> {
  if (isTestEnv() && !opts.force) return false;
  if (isWebOnlyRole() && !opts.force) return false;
  const accMap = new Map<string, ChainBuildAcc>();
  const [dexRaw, feesRaw] = await Promise.all([
    fetchJsonSafe('https://api.llama.fi/overview/dexs?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true'),
    fetchJsonSafe('https://api.llama.fi/overview/fees?excludeTotalDataChart=true&excludeTotalDataChartBreakdown=true'),
  ]);
  if (dexRaw) accumulateLlamaOverview(accMap, dexRaw, 'dex');
  if (feesRaw) accumulateLlamaOverview(accMap, feesRaw, 'fees');

  await Promise.allSettled([
    ...GROWTHEPIE_CHAINS.map(async ([gtpKey, slug]) => {
      const [daaRaw, txRaw] = await Promise.all([
        fetchJsonSafe(`https://api.growthepie.com/v1/metrics/chains/${gtpKey}/daa.json`),
        fetchJsonSafe(`https://api.growthepie.com/v1/metrics/chains/${gtpKey}/txcount.json`),
      ]);
      const daaPts = parseGtpSeries(daaRaw), txPts = parseGtpSeries(txRaw);
      if (daaPts.length === 0 && txPts.length === 0) return;
      const acc = getAcc(accMap, slug);
      if (daaPts.length > 0) { acc.wallets = daaPts[daaPts.length - 1]!; acc.walletsKind = 'daa'; acc.walletsSpark = daaPts; }
      if (txPts.length > 0) acc.tx24 = txPts[txPts.length - 1]!;
    }),
    ...BLOCKSCOUT_STATS.map(async ([slug, urls]) => {
      for (const u of urls) {
        const raw = (await fetchJsonSafe(u)) as Record<string, unknown> | null;
        if (!raw) continue;
        const totalAddr = Number(String(raw.total_addresses ?? '').replace(/,/g, ''));
        const txToday = Number(String(raw.transactions_today ?? '').replace(/,/g, ''));
        if ((Number.isFinite(totalAddr) && totalAddr > 0) || (Number.isFinite(txToday) && txToday > 0)) {
          const acc = getAcc(accMap, slug);
          if (acc.wallets === null && Number.isFinite(totalAddr) && totalAddr > 0) { acc.wallets = Math.round(totalAddr); acc.walletsKind = 'total_wallets'; }
          if (acc.tx24 === null && Number.isFinite(txToday) && txToday > 0) acc.tx24 = Math.round(txToday);
          break;
        }
      }
    }),
    ...HISTORICAL_TVL_CHAINS.map(async ([slug, llamaName]) => {
      const raw = await fetchJsonSafe(`https://api.llama.fi/v2/historicalChainTvl/${encodeURIComponent(llamaName)}`);
      if (!Array.isArray(raw) || raw.length < 2) return;
      const pts = (raw as Array<{ tvl?: unknown }>).map((r) => Number(r?.tvl)).filter((n) => Number.isFinite(n) && n > 0);
      if (pts.length < 2) return;
      const acc = getAcc(accMap, slug), tail = pts.slice(-8), prev = tail[0]!, cur = tail[tail.length - 1]!;
      acc.tvlSpark = tail.slice(-7).map((v) => Math.round(v));
      if (prev > 0) acc.tvlChange7d = Number((((cur - prev) / prev) * 100).toFixed(2));
    }),
  ]);

  if (accMap.size === 0) return false;
  const by_chain: Record<string, ChainOnchainFlow> = {};
  for (const [slug, a] of accMap.entries()) {
    const protocol_flows: Record<string, ProtocolFlowMetric> = {};
    for (const [k, v] of Array.from(a.protos.entries()).sort((x, y) => (y[1].volume_24h + y[1].fees_24h * 20) - (x[1].volume_24h + x[1].fees_24h * 20)).slice(0, MAX_PROTO_FLOWS_PER_CHAIN)) {
      protocol_flows[k] = { volume_24h: Math.round(v.volume_24h), fees_24h: Math.round(v.fees_24h) };
    }
    by_chain[slug] = {
      dex_volume_24h: a.dex24 > 0 ? Math.round(a.dex24) : null, dex_volume_7d: a.dex7d > 0 ? Math.round(a.dex7d) : null,
      dex_change_1d: a.dex24 > 0 && a.dexPrev24 > 0 ? Number((((a.dex24 - a.dexPrev24) / a.dexPrev24) * 100).toFixed(2)) : null,
      fees_24h: a.fees24 > 0 ? Math.round(a.fees24) : null,
      fees_change_1d: a.fees24 > 0 && a.feesPrev24 > 0 ? Number((((a.fees24 - a.feesPrev24) / a.feesPrev24) * 100).toFixed(2)) : null,
      wallets_count: a.wallets, wallets_kind: a.walletsKind, tx_24h: a.tx24, tvl_change_7d: a.tvlChange7d,
      wallets_sparkline: a.walletsSpark, tvl_sparkline: a.tvlSpark, protocol_flows,
    };
  }
  memoryCache = { updated_at_ms: Date.now(), by_chain };
  try { const fp = resolveCacheFilePath(); fs.mkdirSync(path.dirname(fp), { recursive: true }); fs.writeFileSync(fp, JSON.stringify(memoryCache), 'utf8'); } catch { /* non-fatal */ }
  return true;
}

export function scheduleOnchainFlowWarmup(env?: Record<string, string | undefined>): void {
  loadDiskCacheOnce();
  if (warmupScheduled || isTestEnv(env) || isWebOnlyRole()) return;
  warmupScheduled = true;
  if (!memoryCache || Date.now() - memoryCache.updated_at_ms >= TTL_MS) {
    const timer = setTimeout(() => { if (!refreshInFlight) refreshInFlight = refreshOnchainFlowCacheOnce().finally(() => { refreshInFlight = null; }); }, 900);
    timer.unref?.();
  }
}

export function getChainOnchainFlow(slug: string, nowMs = Date.now()): ChainOnchainFlow {
  loadDiskCacheOnce();
  if (!isTestEnv() && !refreshInFlight && (!memoryCache || nowMs - memoryCache.updated_at_ms >= TTL_MS)) {
    if (isWebOnlyRole()) {
      if (nowMs - lastDiskAttemptMs >= 60_000) {
        lastDiskAttemptMs = nowMs;
        loadDiskCacheOnce(true);
      }
    } else {
      refreshInFlight = refreshOnchainFlowCacheOnce().finally(() => { refreshInFlight = null; });
    }
  }
  const clean = normChain(slug) || String(slug || '').trim().toLowerCase();
  const base = (clean && memoryCache?.by_chain[clean]) ? memoryCache.by_chain[clean]! : emptyFlow();
  let tvlChg = base.tvl_change_7d;
  if (tvlChg === null && clean) {
    let wSum = 0, totalW = 0;
    for (const p of getDefiLlamaProtocolsByChain(clean, nowMs)) if (typeof p.tvl_change_7d === 'number' && Number.isFinite(p.tvl_change_7d) && p.tvl_usd > 0) { wSum += p.tvl_change_7d * p.tvl_usd; totalW += p.tvl_usd; }
    if (totalW > 0) tvlChg = Number((wSum / totalW).toFixed(2));
  }
  return { ...base, tvl_change_7d: tvlChg, wallets_sparkline: base.wallets_sparkline || [], tvl_sparkline: base.tvl_sparkline || [], protocol_flows: base.protocol_flows || {} };
}

export function mergeChainOnchainFlow(slug: string, snap?: ChainOnchainPulseSnapshot, nowMs = Date.now()): ChainOnchainFlow {
  const f = getChainOnchainFlow(slug, nowMs);
  return {
    ...f, wallets_count: f.wallets_count ?? snap?.total_wallets ?? null,
    wallets_kind: f.wallets_count !== null ? f.wallets_kind : (snap?.total_wallets != null ? 'total_wallets' : null),
    tx_24h: f.tx_24h ?? snap?.tx_24h ?? null, tvl_change_7d: f.tvl_change_7d ?? snap?.tvl_change_7d_pct ?? null,
  };
}

export function lookupProtocolFlow(flows: Record<string, ProtocolFlowMetric>, displayName?: string | null, handle?: string | null): ProtocolFlowMetric | null {
  for (const c of [String(displayName || '').trim().toLowerCase(), String(handle || '').trim().toLowerCase()]) {
    if (c && flows[c]) return flows[c]!;
    const trimmed = c.replace(/\s+(?:protocol|finance|dex|swap|exchange|network|labs|v\d+)$/i, '').trim();
    if (trimmed && flows[trimmed]) return flows[trimmed]!;
  }
  return null;
}
