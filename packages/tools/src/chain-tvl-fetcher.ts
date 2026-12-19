/**
 * Free Keyless DeFiLlama Chain TVL Fetcher (`https://api.llama.fi/v2/chains`).
 * - 30-minute in-memory TTL cache (overridable via opts.ttlMs / opts.forceRefresh)
 * - 6000ms abort timeout; fails gracefully returning cached data or `{}`
 * - Skips live network calls under NODE_ENV=test unless a custom fetchFn is provided
 */

export interface ChainTvlEntry {
  slug: string;
  llamaName: string;
  tvlUsd: number;
  tvlLabel: string;
  rank: number;
}

export interface FetchChainTvlOptions {
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  forceRefresh?: boolean;
  ttlMs?: number;
}

interface LlamaChainRow {
  name?: unknown;
  tvl?: unknown;
  gecko_id?: unknown;
}

const DEFILLAMA_CHAINS_URL = 'https://api.llama.fi/v2/chains';
const DEFAULT_TTL_MS = 30 * 60_000;
const FETCH_TIMEOUT_MS = 6_000;

const LLAMA_NAME_TO_SLUG: Readonly<Record<string, string>> = Object.freeze({
  ethereum: 'ethereum', solana: 'solana', bsc: 'bsc', 'bnb chain': 'bsc', binance: 'bsc',
  base: 'base', arbitrum: 'arbitrum', 'arbitrum one': 'arbitrum', optimism: 'optimism',
  'op mainnet': 'optimism', bitcoin: 'bitcoin', sui: 'sui', aptos: 'aptos',
  'hyperliquid l1': 'hyperevm', hyperevm: 'hyperevm', hyperliquid: 'hyperevm',
  monad: 'monad', 'x layer': 'xlayer', xlayer: 'xlayer', berachain: 'berachain',
  polygon: 'polygon', avalanche: 'avalanche', ton: 'ton', linea: 'linea', scroll: 'scroll',
  'zksync era': 'zksync', starknet: 'starknet', sei: 'sei', sonic: 'sonic',
  abstract: 'abstract', ink: 'ink', unichain: 'unichain', megaeth: 'megaeth',
  movement: 'movement', story: 'story', plume: 'plume', 'plume mainnet': 'plume', plasma: 'plasma',
});

let cachedMap: Record<string, ChainTvlEntry> | null = null;
let cachedAtMs = 0;

export function clearChainTvlCache(): void {
  cachedMap = null;
  cachedAtMs = 0;
}

export function formatUsdCompact(usd: number): string {
  const n = Number(usd);
  if (!Number.isFinite(n) || n <= 0) return '$0';
  const units: ReadonlyArray<[number, string]> = [[1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (let i = 0; i < units.length; i++) {
    const [divisor, suffix] = units[i]!;
    if (n >= divisor) {
      const scaled = n / divisor;
      if (scaled >= 999.5 && i > 0) {
        const [nextDiv, nextSuffix] = units[i - 1]!;
        return `$${Number((n / nextDiv).toFixed(1))}${nextSuffix}`;
      }
      return `$${scaled >= 100 ? Math.round(scaled) : Number(scaled.toFixed(1))}${suffix}`;
    }
  }
  return `$${Math.round(n)}`;
}

export function normalizeLlamaChainSlug(llamaName: string): string {
  const trimmed = String(llamaName || '').trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  const mapped = LLAMA_NAME_TO_SLUG[lower];
  if (mapped) return mapped;
  return lower.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
}

function buildRankedTvlMap(rows: unknown): Record<string, ChainTvlEntry> {
  if (!Array.isArray(rows)) return {};
  const bySlug = new Map<string, { slug: string; llamaName: string; tvlUsd: number }>();

  for (const raw of rows as LlamaChainRow[]) {
    const llamaName = String(raw?.name || '').trim();
    const tvlUsd = Number(raw?.tvl);
    if (!llamaName || !Number.isFinite(tvlUsd) || tvlUsd < 0) continue;
    const slug = normalizeLlamaChainSlug(llamaName);
    if (!slug) continue;
    const prev = bySlug.get(slug);
    if (!prev || tvlUsd > prev.tvlUsd) {
      bySlug.set(slug, { slug, llamaName, tvlUsd });
    }
  }

  const sorted = Array.from(bySlug.values()).sort((a, b) => b.tvlUsd - a.tvlUsd);
  const out: Record<string, ChainTvlEntry> = {};
  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]!;
    out[item.slug] = {
      slug: item.slug,
      llamaName: item.llamaName,
      tvlUsd: item.tvlUsd,
      tvlLabel: formatUsdCompact(item.tvlUsd),
      rank: i + 1,
    };
  }
  return out;
}

export async function fetchChainTvlMap(
  opts: FetchChainTvlOptions = {}
): Promise<Record<string, ChainTvlEntry>> {
  const nowFn = opts.nowFn || Date.now;
  const ttlMs = Number.isFinite(Number(opts.ttlMs)) ? Math.max(0, Number(opts.ttlMs)) : DEFAULT_TTL_MS;
  const now = nowFn();

  if (!opts.forceRefresh && cachedMap && now - cachedAtMs < ttlMs) return { ...cachedMap };
  if (!opts.fetchFn && process.env.NODE_ENV === 'test') return cachedMap ? { ...cachedMap } : {};

  const fetchImpl = opts.fetchFn || globalThis.fetch;
  if (typeof fetchImpl !== 'function') return cachedMap ? { ...cachedMap } : {};

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  timer.unref?.();

  try {
    const resp = await fetchImpl(DEFILLAMA_CHAINS_URL, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
    });
    if (!resp || !resp.ok) return cachedMap ? { ...cachedMap } : {};
    const map = buildRankedTvlMap(await resp.json());
    if (Object.keys(map).length > 0) {
      cachedMap = map;
      cachedAtMs = nowFn();
      return { ...map };
    }
    return cachedMap ? { ...cachedMap } : {};
  } catch {
    return cachedMap ? { ...cachedMap } : {};
  } finally {
    clearTimeout(timer);
  }
}
