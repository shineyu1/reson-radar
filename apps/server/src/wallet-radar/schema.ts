/**
 * Track B: Idempotent SQLite Schema for `smart_account_wallets` & `wallet_trade_signals`.
 * Strictly NO DELETE / DROP statements. All removals use soft archive (`status = 'archived'`).
 */

import type { DatabaseSync } from 'node:sqlite';

export function ensureWalletRadarTables(intelDb: DatabaseSync): void {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS smart_account_wallets (
      id TEXT PRIMARY KEY,
      account_handle TEXT NOT NULL,
      chain TEXT NOT NULL DEFAULT 'evm',
      wallet_address TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'bio_public'
        CHECK(source_type IN ('bio_public', 'ens_sns', 'onchain_verified', 'manual_owner')),
      confidence INTEGER NOT NULL DEFAULT 70,
      evidence_url TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'archived')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(account_handle, chain, wallet_address)
    );

    CREATE TABLE IF NOT EXISTS wallet_trade_signals (
      id TEXT PRIMARY KEY,
      account_handle TEXT NOT NULL,
      wallet_address TEXT NOT NULL,
      chain TEXT NOT NULL DEFAULT 'evm',
      token_ca TEXT NOT NULL DEFAULT '',
      token_symbol TEXT NOT NULL DEFAULT '',
      project_handle TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL
        CHECK(action IN ('buy', 'sell', 'add_lp', 'remove_lp')),
      amount_usd REAL NOT NULL DEFAULT 0,
      tx_hash TEXT NOT NULL DEFAULT '',
      social_context TEXT NOT NULL DEFAULT '',
      social_url TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'archived')),
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_smart_wallets_handle_status
      ON smart_account_wallets(LOWER(account_handle), status);
    CREATE INDEX IF NOT EXISTS idx_smart_wallets_addr
      ON smart_account_wallets(LOWER(wallet_address));
    CREATE INDEX IF NOT EXISTS idx_wallet_trades_project_occurred
      ON wallet_trade_signals(LOWER(project_handle), occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wallet_trades_ca
      ON wallet_trade_signals(LOWER(token_ca));
    CREATE INDEX IF NOT EXISTS idx_wallet_trades_tx_dedupe
      ON wallet_trade_signals(LOWER(tx_hash), LOWER(wallet_address), LOWER(token_ca));
  `);
}
