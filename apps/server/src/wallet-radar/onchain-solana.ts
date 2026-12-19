/**
 * Track B: Pure Public Solana On-Chain Trade Collector (Public JSON-RPC).
 * - Calls `getSignaturesForAddress` (capped at 10) + `getParsedTransaction` (`maxSupportedTransactionVersion: 0`).
 * - Compares `preTokenBalances` vs `postTokenBalances` for `owner === wallet_address`, filtering WSOL/USDC/USDT.
 * - Enriches symbol & USD estimate via DexScreener public API, <= 6000ms timeout, graceful 429/timeout fallback.
 */

import { fetchDexScreenerTokenBasics, isStableOrWrappedToken } from './resolver.js';
import type { IngestTradeSignalInput, SmartAccountWallet } from './types.js';

const DEFAULT_SOLANA_RPC = 'https://api.mainnet-beta.solana.com';
const MAX_TIMEOUT_MS = 6000;
const MAX_SIGNATURES = 10;

interface SolSignatureInfo {
  signature?: string;
  blockTime?: number | null;
  err?: unknown;
}

interface SolTokenBalance {
  mint?: string;
  owner?: string;
  uiTokenAmount?: {
    uiAmount?: number | null;
    uiAmountString?: string;
  };
}

interface SolParsedTxResult {
  blockTime?: number | null;
  meta?: {
    err?: unknown;
    preTokenBalances?: SolTokenBalance[];
    postTokenBalances?: SolTokenBalance[];
  } | null;
}

export interface SolanaFetchResult {
  ok: boolean;
  trades: IngestTradeSignalInput[];
  error?: string;
}

function resolveSolanaRpcUrl(env?: Record<string, string | undefined>): string {
  if (env?.RPC_URLS_JSON) {
    try {
      const parsed = JSON.parse(env.RPC_URLS_JSON) as Record<string, unknown>;
      const custom = parsed.solana ?? parsed.sol;
      if (typeof custom === 'string' && custom.trim()) return custom.trim();
    } catch { /* ignore malformed env */ }
  }
  return DEFAULT_SOLANA_RPC;
}

async function callSolanaRpc<T>(
  fetchFn: typeof globalThis.fetch,
  rpcUrl: string,
  method: string,
  params: unknown[],
  timeoutMs: number
): Promise<{ ok: boolean; result?: T; error?: string }> {
  const effective = Math.max(500, Math.min(MAX_TIMEOUT_MS, timeoutMs));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), effective);
  try {
    const res = await fetchFn(rpcUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'Reson-WalletRadar/1.0 (Public-Compliance-Feed)',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const payload = (await res.json()) as { result?: T; error?: { message?: string } };
    if (payload.error) return { ok: false, error: String(payload.error.message || 'RPC error') };
    return { ok: true, result: payload.result };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err || 'Solana RPC error') };
  } finally {
    clearTimeout(timer);
  }
}

function sleep(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((r) => setTimeout(r, ms));
}

function readUiAmount(bal: SolTokenBalance): number {
  const num = bal.uiTokenAmount?.uiAmount;
  if (typeof num === 'number' && Number.isFinite(num)) return num;
  const parsed = Number(bal.uiTokenAmount?.uiAmountString || 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export async function fetchSolanaWalletTrades(
  wallet: SmartAccountWallet,
  opts: {
    fetchFn: typeof globalThis.fetch;
    nowMs: number;
    lookbackHours: number;
    timeoutMs: number;
    throttleMs: number;
    env?: Record<string, string | undefined>;
    priceCache: Map<string, { symbol?: string; priceUsd?: number }>;
  }
): Promise<SolanaFetchResult> {
  const rpcUrl = resolveSolanaRpcUrl(opts.env);
  const cutoffSec = Math.floor((opts.nowMs - opts.lookbackHours * 3600_000) / 1000);

  const sigRes = await callSolanaRpc<SolSignatureInfo[]>(
    opts.fetchFn,
    rpcUrl,
    'getSignaturesForAddress',
    [wallet.wallet_address, { limit: MAX_SIGNATURES }],
    opts.timeoutMs
  );
  if (!sigRes.ok) {
    return { ok: false, trades: [], error: sigRes.error || 'getSignaturesForAddress failed' };
  }

  const sigs = (Array.isArray(sigRes.result) ? sigRes.result : []).filter(
    (s) => s.signature && !s.err && (s.blockTime == null || s.blockTime >= cutoffSec)
  );

  const trades: IngestTradeSignalInput[] = [];

  for (const sig of sigs) {
    if (opts.throttleMs > 0) await sleep(opts.throttleMs);
    const txRes = await callSolanaRpc<SolParsedTxResult | null>(
      opts.fetchFn,
      rpcUrl,
      'getParsedTransaction',
      [sig.signature, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }],
      opts.timeoutMs
    );
    if (!txRes.ok || !txRes.result || txRes.result.meta?.err) continue;

    const preMap = new Map<string, number>();
    const postMap = new Map<string, number>();
    const mints = new Set<string>();

    for (const b of txRes.result.meta?.preTokenBalances ?? []) {
      if (b.owner !== wallet.wallet_address || !b.mint) continue;
      preMap.set(b.mint, (preMap.get(b.mint) ?? 0) + readUiAmount(b));
      mints.add(b.mint);
    }
    for (const b of txRes.result.meta?.postTokenBalances ?? []) {
      if (b.owner !== wallet.wallet_address || !b.mint) continue;
      postMap.set(b.mint, (postMap.get(b.mint) ?? 0) + readUiAmount(b));
      mints.add(b.mint);
    }

    const blockTimeMs =
      typeof txRes.result.blockTime === 'number'
        ? txRes.result.blockTime * 1000
        : typeof sig.blockTime === 'number'
          ? sig.blockTime * 1000
          : opts.nowMs;

    for (const mint of mints) {
      if (isStableOrWrappedToken('', mint)) continue;
      const delta = (postMap.get(mint) ?? 0) - (preMap.get(mint) ?? 0);
      if (Math.abs(delta) < 1e-9) continue;

      const cacheKey = `solana:${mint}`;
      let cached = opts.priceCache.get(cacheKey);
      if (!cached && opts.priceCache.size < 25) {
        const info = await fetchDexScreenerTokenBasics(mint, opts.fetchFn, opts.timeoutMs);
        cached = { symbol: info.symbol, priceUsd: info.priceUsd };
        opts.priceCache.set(cacheKey, cached);
      }

      const symbol = cached?.symbol || mint.slice(0, 6);
      if (isStableOrWrappedToken(symbol, mint)) continue;

      const priceUsd = cached?.priceUsd ?? 0;
      const amountUsd = priceUsd > 0 ? Math.round(Math.abs(delta) * priceUsd) : 0;

      trades.push({
        account_handle: wallet.account_handle,
        wallet_address: wallet.wallet_address,
        chain: 'solana',
        token_ca: mint,
        token_symbol: symbol,
        action: delta > 0 ? 'buy' : 'sell',
        amount_usd: amountUsd,
        tx_hash: String(sig.signature || ''),
        social_context: '',
        social_url: '',
        occurred_at: new Date(blockTimeMs).toISOString(),
      });
    }
  }

  return { ok: true, trades };
}
