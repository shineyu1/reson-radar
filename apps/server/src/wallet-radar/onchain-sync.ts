/**
 * Track B: On-Chain Trade Sync Orchestrator (`onchain-sync.ts`).
 * - Iterates active `smart_account_wallets` (EVM via Blockscout v2, Solana via public JSON-RPC).
 * - Resolves known Reson `project_handle` by `token_ca` / `token_symbol` if present in `intelDb`.
 * - Idempotently ingests trades via `tx_hash + wallet_address + token_ca` and gracefully degrades on errors.
 */

import type { DatabaseSync } from 'node:sqlite';
import { fetchEvmWalletTrades } from './onchain-evm.js';
import { fetchSolanaWalletTrades } from './onchain-solana.js';
import type {
  IngestTradeSignalInput,
  SmartAccountWallet,
  WalletOnchainSyncOptions,
  WalletOnchainSyncResult,
} from './types.js';

const DEFAULT_LIMIT_WALLETS = 25;
const DEFAULT_LOOKBACK_HOURS = 48;
const DEFAULT_TIMEOUT_MS = 5500;
const DEFAULT_SOL_THROTTLE_MS = 120;

export interface OnchainSyncDeps {
  intelDb: DatabaseSync;
  fetchFn: typeof globalThis.fetch;
  nowFn: () => number;
  env?: Record<string, string | undefined>;
  listActiveWallets: () => SmartAccountWallet[];
  ingestTradeSignals: (items: IngestTradeSignalInput[]) => { inserted: number; deduped: number };
}

function hasTable(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

function resolveProjectHandleForTrade(
  intelDb: DatabaseSync,
  tokenCa: string,
  tokenSymbol: string
): string {
  const ca = String(tokenCa || '').trim().toLowerCase();
  const sym = String(tokenSymbol || '').trim().toLowerCase();

  if (hasTable(intelDb, 'projects')) {
    if (ca && ca.length >= 16) {
      try {
        const row = intelDb
          .prepare(`SELECT handle FROM projects WHERE LOWER(contract_address) = ? LIMIT 1`)
          .get(ca) as { handle?: string } | undefined;
        if (row?.handle) return row.handle.toLowerCase();
      } catch { /* ignore if minimal test table lacks contract_address */ }
    }
    if (sym && sym.length >= 2) {
      try {
        const row = intelDb
          .prepare(`SELECT handle FROM projects WHERE LOWER(display_name) = ? OR LOWER(handle) = ? LIMIT 1`)
          .get(sym, sym) as { handle?: string } | undefined;
        if (row?.handle) return row.handle.toLowerCase();
      } catch { /* ignore */ }
    }
  }

  if (hasTable(intelDb, 'project_aliases') && ca && ca.length >= 16) {
    try {
      const row = intelDb
        .prepare(`SELECT project_handle FROM project_aliases WHERE alias_type = 'contract' AND LOWER(alias_value) = ? LIMIT 1`)
        .get(ca) as { project_handle?: string } | undefined;
      if (row?.project_handle) return row.project_handle.toLowerCase();
    } catch { /* ignore */ }
  }

  return '';
}

export async function runWalletOnchainSync(
  deps: OnchainSyncDeps,
  opts: WalletOnchainSyncOptions = {}
): Promise<WalletOnchainSyncResult> {
  const startMs = deps.nowFn();
  const limitWallets = Math.max(1, Math.min(100, Number(opts.limitWallets ?? DEFAULT_LIMIT_WALLETS)));
  const lookbackHours = Math.max(1, Math.min(168, Number(opts.lookbackHours ?? DEFAULT_LOOKBACK_HOURS)));
  const timeoutMs = Math.max(500, Math.min(6000, Number(opts.timeoutMs ?? DEFAULT_TIMEOUT_MS)));
  const throttleMs = Math.max(0, Number(opts.throttleMs ?? DEFAULT_SOL_THROTTLE_MS));

  const wallets = deps.listActiveWallets().slice(0, limitWallets);
  const priceCache = new Map<string, { symbol?: string; priceUsd?: number }>();

  let fetchedTrades = 0;
  let inserted = 0;
  let skipped = 0;
  let failedWallets = 0;

  for (const w of wallets) {
    const isSol = String(w.chain || '').toLowerCase() === 'solana';
    const res = isSol
      ? await fetchSolanaWalletTrades(w, {
          fetchFn: deps.fetchFn,
          nowMs: deps.nowFn(),
          lookbackHours,
          timeoutMs,
          throttleMs,
          env: deps.env,
          priceCache,
        })
      : await fetchEvmWalletTrades(w, {
          fetchFn: deps.fetchFn,
          nowMs: deps.nowFn(),
          lookbackHours,
          timeoutMs,
          env: deps.env,
          priceCache,
        });

    if (!res.ok) {
      failedWallets += 1;
      continue;
    }

    if (!res.trades.length) continue;
    fetchedTrades += res.trades.length;

    const enrichedTrades = res.trades.map((tr) => ({
      ...tr,
      project_handle: tr.project_handle || resolveProjectHandleForTrade(deps.intelDb, tr.token_ca || '', tr.token_symbol || ''),
    }));

    const ing = deps.ingestTradeSignals(enrichedTrades);
    inserted += ing.inserted;
    skipped += ing.deduped;
  }

  const endMs = deps.nowFn();
  return {
    synced_at: new Date(endMs).toISOString(),
    scanned_wallets: wallets.length,
    fetched_trades: fetchedTrades,
    inserted,
    skipped,
    failed_wallets: failedWallets,
    duration_ms: Math.max(0, endMs - startMs),
  };
}
