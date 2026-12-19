/**
 * Track A: Idempotent SQLite Schema & 6-Category Public Source Catalog.
 * Strictly NO DELETE / DROP statements. All archiving uses soft status updates.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { RadarSourceCategory } from './types.js';

export interface RadarSourceSeed {
  id: string;
  name: string;
  category: RadarSourceCategory;
  chain: string;
  endpoint_url: string;
}

export const RADAR_SOURCE_CATALOG: ReadonlyArray<RadarSourceSeed> = [
  // 1. BSC Launchpads
  {
    id: 'four_meme_bsc',
    name: 'Four.meme / OpenFour',
    category: 'launchpad_bsc',
    chain: 'bsc',
    endpoint_url: 'https://api.dexscreener.com/token-profiles/latest/v1',
  },
  {
    id: 'flap_bsc',
    name: 'Flap.sh Launchpad',
    category: 'launchpad_bsc',
    chain: 'bsc',
    endpoint_url: 'https://api.dexscreener.com/latest/dex/search?q=flap',
  },
  {
    id: 'robinhood_pons_long',
    name: 'Robinhood Pons / LONG',
    category: 'launchpad_bsc',
    chain: 'bsc',
    endpoint_url: 'https://api.dexscreener.com/latest/dex/search?q=LONG',
  },

  // 2. Solana Launchpads
  {
    id: 'pump_fun_sol',
    name: 'Pump.fun Live',
    category: 'launchpad_sol',
    chain: 'solana',
    endpoint_url: 'https://api.dexscreener.com/token-boosts/latest/v1',
  },
  {
    id: 'letsbonk_sol',
    name: 'Bonk / LetsBonk',
    category: 'launchpad_sol',
    chain: 'solana',
    endpoint_url: 'https://api.dexscreener.com/latest/dex/search?q=bonk',
  },

  // 3. EVM / Base / RWA Launchpads
  {
    id: 'clanker_base',
    name: 'Clanker / B20 Base',
    category: 'launchpad_evm',
    chain: 'base',
    endpoint_url: 'https://api.dexscreener.com/token-profiles/latest/v1',
  },
  {
    id: 'rwa_42_space',
    name: '42.space RWA Launch',
    category: 'launchpad_evm',
    chain: 'ethereum',
    endpoint_url: 'https://42.space/',
  },

  // 4. DEX New Pools
  {
    id: 'dexscreener_profiles',
    name: 'DexScreener Profiles & Boosts',
    category: 'dex_new_pool',
    chain: 'multi',
    endpoint_url: 'https://api.dexscreener.com/token-profiles/latest/v1',
  },
  {
    id: 'uniswap_new_pools',
    name: 'Uniswap New Pools',
    category: 'dex_new_pool',
    chain: 'ethereum',
    endpoint_url: 'https://api.dexscreener.com/token-boosts/latest/v1',
  },
  {
    id: 'pancakeswap_new_pools',
    name: 'PancakeSwap New Pools',
    category: 'dex_new_pool',
    chain: 'bsc',
    endpoint_url: 'https://api.dexscreener.com/token-boosts/latest/v1',
  },

  // 5. Geek Early Clues (CT Logs & Protocol Docs Diff)
  {
    id: 'crtsh_ct_logs',
    name: 'SSL CT Logs (crt.sh)',
    category: 'geek_early_clue',
    chain: 'multi',
    endpoint_url: 'https://crt.sh/?q=%25.binance.com&output=json',
  },
  {
    id: 'protocol_docs_diff',
    name: 'Protocol GitBook / Docs Diff',
    category: 'geek_early_clue',
    chain: 'multi',
    endpoint_url: 'https://docs.uniswap.org/sitemap.xml',
  },

  // 6. CEX Announcements & Alpha
  {
    id: 'binance_announcements',
    name: 'Binance Public Announcements',
    category: 'cex_announcement',
    chain: 'multi',
    endpoint_url:
      'https://www.binance.com/bapi/composite/v1/public/cms/article/list/query?type=1&catalogId=48&pageNo=1&pageSize=15',
  },
  {
    id: 'binance_alpha_feed',
    name: 'Binance Alpha Spotlight',
    category: 'cex_announcement',
    chain: 'bsc',
    endpoint_url:
      'https://www.binance.com/bapi/composite/v1/public/cms/article/list/query?type=1&catalogId=48&pageNo=1&pageSize=15',
  },
];

export function ensureRadarTables(intelDb: DatabaseSync, nowMs = Date.now()): void {
  const nowIso = new Date(nowMs).toISOString();

  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS radar_sources (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      category TEXT NOT NULL
        CHECK(category IN (
          'launchpad_bsc', 'launchpad_sol', 'launchpad_evm',
          'dex_new_pool', 'geek_early_clue', 'cex_announcement'
        )),
      chain TEXT NOT NULL DEFAULT 'multi',
      endpoint_url TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      health TEXT NOT NULL DEFAULT 'idle'
        CHECK(health IN ('running', 'syncing', 'degraded', 'idle')),
      last_sync_at TEXT NOT NULL DEFAULT '',
      last_error TEXT NOT NULL DEFAULT '',
      items_last_sync INTEGER NOT NULL DEFAULT 0,
      total_events INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS radar_events (
      id TEXT PRIMARY KEY,
      source_id TEXT NOT NULL,
      category TEXT NOT NULL
        CHECK(category IN (
          'launchpad_bsc', 'launchpad_sol', 'launchpad_evm',
          'dex_new_pool', 'geek_early_clue', 'cex_announcement'
        )),
      chain TEXT NOT NULL DEFAULT 'multi',
      symbol TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      token_ca TEXT NOT NULL DEFAULT '',
      project_handle TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      severity TEXT NOT NULL DEFAULT 'normal'
        CHECK(severity IN ('critical', 'high', 'normal')),
      dedupe_key TEXT NOT NULL,
      smart_resonance_count INTEGER NOT NULL DEFAULT 0,
      rename_risk INTEGER NOT NULL DEFAULT 0,
      rename_evidence TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'archived')),
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_radar_events_dedupe_created
      ON radar_events(dedupe_key, created_at);
    CREATE INDEX IF NOT EXISTS idx_radar_events_status_occurred
      ON radar_events(status, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_radar_events_category_chain
      ON radar_events(category, chain, status);
    CREATE INDEX IF NOT EXISTS idx_radar_events_ca
      ON radar_events(LOWER(token_ca));
  `);

  const insertStmt = intelDb.prepare(`
    INSERT OR IGNORE INTO radar_sources (
      id, name, category, chain, endpoint_url, enabled, health,
      last_sync_at, last_error, items_last_sync, total_events, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 1, 'idle', '', '', 0, 0, ?, ?)
  `);

  for (const src of RADAR_SOURCE_CATALOG) {
    insertStmt.run(src.id, src.name, src.category, src.chain, src.endpoint_url, nowIso, nowIso);
  }
}
