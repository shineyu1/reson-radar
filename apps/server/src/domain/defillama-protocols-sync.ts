/**
 * Keyless DefiLlama Protocols Sync & Local Cache (`https://api.llama.fi/protocols`).
 * 6h in-memory TTL + local JSON cache (`data/cache/defillama-protocols.json`) + 8s timeout fallback.
 */

import fs from 'node:fs';
import path from 'node:path';
import { isWebOnlyRole } from '../role-config.js';

export interface DefiLlamaProtocolItem {
  name: string;
  handle: string;
  website_url: string;
  logo_url: string;
  category: string;
  tvl_usd: number;
  tvl_change_7d: number | null;
  symbol: string;
  chains_count: number;
}

export interface DefiLlamaHandleTvl {
  tvl_usd: number;
  tvl_change_7d: number | null;
  symbol: string;
  logo_url: string;
  chains_count: number;
}

interface CompactCachePayload {
  updated_at_ms: number;
  by_chain: Record<string, DefiLlamaProtocolItem[]>;
  by_handle: Record<string, DefiLlamaHandleTvl>;
}

const TTL_MS = 6 * 3_600_000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_PROTOCOLS_PER_CHAIN = 60;
const IGNORED_CATEGORIES = new Set([
  'cex', 'chain', 'risk curators', 'onchain capital allocator',
  'ponzi', 'meme', 'reserve currency', 'algo-stables',
]);

const DEFILLAMA_CHAIN_MAP: Readonly<Record<string, string>> = Object.freeze({
  base: 'base', solana: 'solana', bsc: 'bsc', binance: 'bsc', arbitrum: 'arbitrum',
  ethereum: 'ethereum', 'hyperliquid l1': 'hyperevm', hyperevm: 'hyperevm', hyperliquid: 'hyperevm',
  sui: 'sui', monad: 'monad', starknet: 'starknet', ton: 'ton', berachain: 'berachain',
  optimism: 'optimism', 'op mainnet': 'optimism', ink: 'ink', 'x layer': 'xlayer', xlayer: 'xlayer',
  sonic: 'sonic', polygon: 'polygon', avalanche: 'avalanche', bitcoin: 'bitcoin', linea: 'linea',
  abstract: 'abstract', aptos: 'aptos', sei: 'sei', scroll: 'scroll', near: 'near',
  cardano: 'cardano', tron: 'tron', injective: 'injective',
  robinhood: 'robinhood', 'robinhood chain': 'robinhood',
  canton: 'canton', 'canton network': 'canton', megaeth: 'megaeth', arc: 'arc',
});

let memoryCache: CompactCachePayload | null = null;
let diskLoaded = false;
let loadedMtimeMs = 0;
let lastDiskAttemptMs = 0;
let refreshInFlight: Promise<void> | null = null;
let warmupScheduled = false;

const isTestEnv = () => String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test';

function resolveCacheFilePath(): string {
  const cwd = process.cwd();
  const direct = path.join(cwd, 'data', 'cache', 'defillama-protocols.json');
  if (fs.existsSync(path.join(cwd, 'data'))) return direct;
  const parentTwo = path.resolve(cwd, '..', '..', 'data', 'cache', 'defillama-protocols.json');
  return fs.existsSync(path.resolve(cwd, '..', '..', 'data')) ? parentTwo : direct;
}

function loadDiskCacheOnce(force = false): void {
  if (isTestEnv() || (!force && diskLoaded)) return;
  diskLoaded = true;
  try {
    const filePath = resolveCacheFilePath();
    if (!fs.existsSync(filePath)) return;
    const mtimeMs = fs.statSync(filePath).mtimeMs;
    if (force && mtimeMs <= loadedMtimeMs) return;
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as Partial<CompactCachePayload>;
    if (raw && typeof raw === 'object' && raw.by_chain && raw.by_handle) {
      memoryCache = { updated_at_ms: Number(raw.updated_at_ms || 0), by_chain: raw.by_chain, by_handle: raw.by_handle };
      loadedMtimeMs = mtimeMs;
    }
  } catch { /* ignore malformed cache */ }
}

function saveDiskCache(payload: CompactCachePayload): void {
  try {
    const filePath = resolveCacheFilePath();
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, JSON.stringify(payload), 'utf8');
  } catch { /* non-fatal */ }
}

function cleanTwitterHandle(raw: unknown): string {
  const s = String(raw || '').trim();
  const m = s.match(/(?:https?:\/\/(?:www\.)?(?:twitter\.com|x\.com)\/)?@?([a-zA-Z0-9_]{1,30})/i);
  return m?.[1] ? m[1].toLowerCase() : '';
}

function compactRawProtocols(rows: unknown[]): CompactCachePayload {
  const byChainTemp = new Map<string, Map<string, DefiLlamaProtocolItem>>();
  const byHandle: Record<string, DefiLlamaHandleTvl> = {};

  for (const item of rows) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    const name = String(r.name || '').trim();
    const category = String(r.category || '').trim();
    const totalTvl = Number(r.tvl ?? 0);
    if (!name || IGNORED_CATEGORIES.has(category.toLowerCase()) || !Number.isFinite(totalTvl) || totalTvl < 10_000) continue;

    const handle = cleanTwitterHandle(r.twitter);
    const websiteUrl = typeof r.url === 'string' && /^https?:\/\//i.test(r.url.trim()) ? r.url.trim() : '';
    const logoUrl = typeof r.logo === 'string' && /^https?:\/\//i.test(r.logo.trim()) ? r.logo.trim() : '';
    const symbolRaw = String(r.symbol || '').trim();
    const symbol = symbolRaw && symbolRaw !== '-' ? symbolRaw : '';
    const change7d = Number.isFinite(Number(r.change_7d)) ? Number(Number(r.change_7d).toFixed(2)) : null;
    const rawChains = Array.isArray(r.chains) ? (r.chains as unknown[]).map((c) => String(c || '')) : [];
    const chainTvls = (r.chainTvls && typeof r.chainTvls === 'object' ? r.chainTvls : {}) as Record<string, unknown>;
    const chainsCount = Math.max(1, rawChains.length || Object.keys(chainTvls).length);

    if (handle && (!byHandle[handle] || totalTvl > byHandle[handle]!.tvl_usd)) {
      byHandle[handle] = { tvl_usd: Math.round(totalTvl), tvl_change_7d: change7d, symbol, logo_url: logoUrl, chains_count: chainsCount };
    }

    const mappedChainTvl = new Map<string, number>();
    const rawChainTvlKeys = Object.keys(chainTvls).filter(
      (k) => !k.includes('-') && k !== 'staking' && k !== 'pool2' && k !== 'borrowed',
    );
    const minChainTvl = chainsCount >= 3 ? 100_000 : 25_000;
    for (const k of rawChainTvlKeys) {
      const slug = DEFILLAMA_CHAIN_MAP[k.trim().toLowerCase()];
      const tvlNum = Number(chainTvls[k] ?? 0);
      if (slug && Number.isFinite(tvlNum) && tvlNum >= minChainTvl) {
        mappedChainTvl.set(slug, Math.max(mappedChainTvl.get(slug) || 0, tvlNum));
      }
    }
    if (rawChainTvlKeys.length === 0 && rawChains.length === 1) {
      const slug = DEFILLAMA_CHAIN_MAP[rawChains[0]!.trim().toLowerCase()];
      if (slug && totalTvl >= 25_000) mappedChainTvl.set(slug, totalTvl);
    }

    for (const [slug, chainTvl] of mappedChainTvl.entries()) {
      let bucket = byChainTemp.get(slug);
      if (!bucket) { bucket = new Map<string, DefiLlamaProtocolItem>(); byChainTemp.set(slug, bucket); }
      const dedupKey = handle || name.toLowerCase();
      const prev = bucket.get(dedupKey);
      if (!prev || chainTvl > prev.tvl_usd) {
        bucket.set(dedupKey, {
          name, handle, website_url: websiteUrl, logo_url: logoUrl, category,
          tvl_usd: Math.round(chainTvl), tvl_change_7d: change7d, symbol, chains_count: chainsCount,
        });
      }
    }
  }

  const by_chain: Record<string, DefiLlamaProtocolItem[]> = {};
  for (const [slug, map] of byChainTemp.entries()) {
    by_chain[slug] = Array.from(map.values()).sort((a, b) => b.tvl_usd - a.tvl_usd).slice(0, MAX_PROTOCOLS_PER_CHAIN);
  }
  return { updated_at_ms: Date.now(), by_chain, by_handle: byHandle };
}

export async function refreshDefiLlamaProtocolsNow(): Promise<boolean> {
  if (isTestEnv() || isWebOnlyRole()) return false;
  try {
    const resp = await fetch('https://api.llama.fi/protocols', {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    if (!resp.ok) return false;
    const raw = (await resp.json()) as unknown;
    if (!Array.isArray(raw) || raw.length === 0) return false;
    const compacted = compactRawProtocols(raw);
    memoryCache = compacted;
    saveDiskCache(compacted);
    return true;
  } catch { return false; }
}

export function triggerDefiLlamaProtocolsRefresh(): void {
  if (isTestEnv() || isWebOnlyRole() || refreshInFlight) return;
  refreshInFlight = refreshDefiLlamaProtocolsNow().then(() => undefined).catch(() => undefined).finally(() => { refreshInFlight = null; });
}

export function scheduleDefiLlamaProtocolsWarmupOnce(): void {
  if (warmupScheduled || isTestEnv()) return;
  warmupScheduled = true;
  loadDiskCacheOnce();
  if (isWebOnlyRole()) return;
  if (!memoryCache || Date.now() - memoryCache.updated_at_ms >= TTL_MS) {
    const timer = setTimeout(() => triggerDefiLlamaProtocolsRefresh(), 600);
    timer.unref?.();
  }
}

function ensureCacheAccess(nowMs = Date.now()): CompactCachePayload | null {
  loadDiskCacheOnce();
  if (!isTestEnv() && (!memoryCache || nowMs - memoryCache.updated_at_ms >= TTL_MS)) {
    if (isWebOnlyRole()) {
      if (nowMs - lastDiskAttemptMs >= 60_000) {
        lastDiskAttemptMs = nowMs;
        loadDiskCacheOnce(true);
      }
    } else triggerDefiLlamaProtocolsRefresh();
  }
  return memoryCache;
}

export function getDefiLlamaProtocolsByChain(slug: string, nowMs = Date.now()): DefiLlamaProtocolItem[] {
  const clean = String(slug || '').trim().toLowerCase();
  return clean ? (ensureCacheAccess(nowMs)?.by_chain[clean] ?? []) : [];
}

export function getProtocolTvlByHandle(handle: string, nowMs = Date.now()): DefiLlamaHandleTvl | null {
  const clean = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  return clean ? (ensureCacheAccess(nowMs)?.by_handle[clean] ?? null) : null;
}
