/**
 * Track B: Pure Public EVM On-Chain Trade Collector (Blockscout REST v2 — Zero API Key).
 * - Supports `ethereum`, `base`, `arbitrum`, `optimism`, `polygon`, `bsc`, and generic `evm` (auto-probes).
 * - Filters out stablecoins/wrapped quote tokens; classifies incoming non-quote tokens as `buy`, outgoing as `sell`.
 * - Strictly <= 6000ms per request with graceful degradation on timeout / 429 / 5xx.
 */

import { fetchDexScreenerTokenBasics, isStableOrWrappedToken } from './resolver.js';
import type { IngestTradeSignalInput, SmartAccountWallet } from './types.js';

const MAX_TIMEOUT_MS = 6000;

const DEFAULT_BLOCKSCOUT_ENDPOINTS: Readonly<Record<string, string>> = {
  ethereum: 'https://eth.blockscout.com/api/v2',
  base: 'https://base.blockscout.com/api/v2',
  arbitrum: 'https://arbitrum.blockscout.com/api/v2',
  optimism: 'https://optimism.blockscout.com/api/v2',
  polygon: 'https://polygon.blockscout.com/api/v2',
};

interface BlockscoutTransferItem {
  tx_hash?: string;
  transaction_hash?: string;
  timestamp?: string;
  from?: { hash?: string };
  to?: { hash?: string };
  token?: {
    address?: string;
    address_hash?: string;
    symbol?: string;
    decimals?: string | number;
    exchange_rate?: string | number | null;
  };
  total?: {
    value?: string | number;
    decimals?: string | number;
  };
}

export interface EvmFetchResult {
  ok: boolean;
  trades: IngestTradeSignalInput[];
  error?: string;
}

function resolveBlockscoutEndpoints(
  chain: string,
  env?: Record<string, string | undefined>
): Array<{ chain: string; baseUrl: string }> {
  let overrides: Record<string, string> = {};
  if (env?.RPC_URLS_JSON) {
    try {
      const parsed = JSON.parse(env.RPC_URLS_JSON) as Record<string, unknown>;
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v.trim()) overrides[k.toLowerCase()] = v.trim().replace(/\/+$/, '');
      }
    } catch { /* ignore malformed env json */ }
  }

  const getUrl = (c: string): string | null => {
    const ov = overrides[`blockscout_${c}`] || overrides[`explorer_${c}`];
    if (ov) return ov;
    return DEFAULT_BLOCKSCOUT_ENDPOINTS[c] ?? null;
  };

  const norm = String(chain || 'evm').trim().toLowerCase();
  if (norm === 'evm') {
    const probes = ['ethereum', 'base', 'arbitrum'];
    return probes
      .map((c) => ({ chain: c, baseUrl: getUrl(c) || '' }))
      .filter((x) => Boolean(x.baseUrl));
  }

  const url = getUrl(norm);
  return url ? [{ chain: norm, baseUrl: url }] : [];
}

async function fetchJsonWithTimeout<T>(
  fetchFn: typeof globalThis.fetch,
  url: string,
  timeoutMs: number
): Promise<{ ok: boolean; data?: T; error?: string }> {
  const effective = Math.max(500, Math.min(MAX_TIMEOUT_MS, timeoutMs));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), effective);
  try {
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Reson-WalletRadar/1.0 (Public-Compliance-Feed)',
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err || 'EVM fetch error') };
  } finally {
    clearTimeout(timer);
  }
}

function parseTokenAmount(rawValue: string | number | undefined, rawDecimals: string | number | undefined): number {
  const dec = Math.max(0, Math.min(30, Number(rawDecimals ?? 18)));
  const val = Number(rawValue ?? 0);
  if (!Number.isFinite(val) || val <= 0) return 0;
  return val / 10 ** dec;
}

export async function fetchEvmWalletTrades(
  wallet: SmartAccountWallet,
  opts: {
    fetchFn: typeof globalThis.fetch;
    nowMs: number;
    lookbackHours: number;
    timeoutMs: number;
    env?: Record<string, string | undefined>;
    priceCache: Map<string, { symbol?: string; priceUsd?: number }>;
  }
): Promise<EvmFetchResult> {
  const endpoints = resolveBlockscoutEndpoints(wallet.chain, opts.env);
  if (!endpoints.length) {
    return { ok: false, trades: [], error: `No public Blockscout endpoint for chain ${wallet.chain}` };
  }

  const cutoffMs = opts.nowMs - opts.lookbackHours * 3600_000;
  const walletLower = wallet.wallet_address.toLowerCase();
  const trades: IngestTradeSignalInput[] = [];
  let anySuccess = false;
  let lastError = '';

  for (const ep of endpoints) {
    const url = `${ep.baseUrl}/addresses/${encodeURIComponent(wallet.wallet_address)}/token-transfers`;
    const res = await fetchJsonWithTimeout<{ items?: BlockscoutTransferItem[] }>(
      opts.fetchFn,
      url,
      opts.timeoutMs
    );
    if (!res.ok) {
      lastError = `${ep.chain}: ${res.error || 'failed'}`;
      continue;
    }
    anySuccess = true;
    const items = Array.isArray(res.data?.items) ? res.data.items : [];

    for (const item of items.slice(0, 25)) {
      const tsMs = item.timestamp ? Date.parse(item.timestamp) : opts.nowMs;
      if (Number.isFinite(tsMs) && tsMs < cutoffMs) continue;

      const tokenCa = String(item.token?.address || item.token?.address_hash || '').trim();
      const rawSymbol = String(item.token?.symbol || '').trim().toUpperCase();
      if (!tokenCa || isStableOrWrappedToken(rawSymbol, tokenCa)) continue;

      const fromHash = String(item.from?.hash || '').toLowerCase();
      const toHash = String(item.to?.hash || '').toLowerCase();
      let action: 'buy' | 'sell' | null = null;
      if (toHash === walletLower && fromHash !== walletLower) action = 'buy';
      else if (fromHash === walletLower && toHash !== walletLower) action = 'sell';
      if (!action) continue;

      const qty = parseTokenAmount(item.total?.value, item.total?.decimals ?? item.token?.decimals);
      if (qty <= 0) continue;

      let priceUsd = Number(item.token?.exchange_rate ?? 0);
      let symbol = rawSymbol;
      if ((!Number.isFinite(priceUsd) || priceUsd <= 0) && opts.priceCache.size < 20) {
        const cacheKey = `${ep.chain}:${tokenCa.toLowerCase()}`;
        let cached = opts.priceCache.get(cacheKey);
        if (!cached) {
          const info = await fetchDexScreenerTokenBasics(tokenCa, opts.fetchFn, opts.timeoutMs);
          cached = { symbol: info.symbol, priceUsd: info.priceUsd };
          opts.priceCache.set(cacheKey, cached);
        }
        if (cached.priceUsd && cached.priceUsd > 0) priceUsd = cached.priceUsd;
        if (!symbol && cached.symbol) symbol = cached.symbol;
      }

      const amountUsd = Number.isFinite(priceUsd) && priceUsd > 0 ? Math.round(qty * priceUsd) : 0;
      const txHash = String(item.tx_hash || item.transaction_hash || '').trim();

      trades.push({
        account_handle: wallet.account_handle,
        wallet_address: wallet.wallet_address,
        chain: ep.chain,
        token_ca: tokenCa,
        token_symbol: symbol || tokenCa.slice(0, 8),
        action,
        amount_usd: amountUsd,
        tx_hash: txHash,
        social_context: '',
        social_url: '',
        occurred_at: Number.isFinite(tsMs) ? new Date(tsMs).toISOString() : new Date(opts.nowMs).toISOString(),
      });
    }
  }

  return anySuccess ? { ok: true, trades } : { ok: false, trades: [], error: lastError || 'EVM sync failed' };
}
