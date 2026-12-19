/**
 * Wave 19 Idempotent Schema Migrations (`wave19-migrations.ts`, <170 lines).
 * Safe to run repeatedly on BOTH fresh `:memory:` databases and existing live
 * `./data/app.db` / `intel.db` files (`PRAGMA table_info` guard before every `ALTER TABLE`).
 */

import type { DatabaseSync } from 'node:sqlite';

export const WAVE19_APP_TABLES = [
  'redeem_codes',
  'redeem_code_redemptions',
  'affiliate_commissions',
] as const;

function ensureColumns(db: DatabaseSync, table: string, columns: ReadonlyArray<readonly [string, string]>): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (rows.length === 0) return;
  const existing = new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  for (const [colName, colDef] of columns) {
    if (!existing.has(colName.toLowerCase())) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function applyWave19AppMigrations(appDb: DatabaseSync): void {
  ensureColumns(appDb, 'users', [
    ['referral_code', "TEXT NOT NULL DEFAULT ''"],
    ['referred_by_user_id', "TEXT NOT NULL DEFAULT ''"],
    ['referred_at', "TEXT NOT NULL DEFAULT ''"],
  ]);

  ensureColumns(appDb, 'billing_orders', [
    ['referrer_user_id', "TEXT NOT NULL DEFAULT ''"],
    ['affiliate_commission_usd', 'REAL NOT NULL DEFAULT 0'],
  ]);

  appDb.exec(`
    CREATE TABLE IF NOT EXISTS redeem_codes (
      code TEXT PRIMARY KEY,
      plan_code TEXT NOT NULL CHECK(plan_code IN ('pro_personal', 'pro_curator')),
      duration_days INTEGER NOT NULL DEFAULT 7,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'owner',
      expires_at TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'revoked', 'exhausted')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS redeem_code_redemptions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      code TEXT NOT NULL,
      user_id TEXT NOT NULL,
      plan_code TEXT NOT NULL,
      duration_days INTEGER NOT NULL,
      redeemed_at TEXT NOT NULL,
      UNIQUE(code, user_id)
    );

    CREATE TABLE IF NOT EXISTS affiliate_commissions (
      id TEXT PRIMARY KEY,
      referrer_user_id TEXT NOT NULL,
      referred_user_id TEXT NOT NULL,
      order_id TEXT NOT NULL UNIQUE,
      order_amount_usd REAL NOT NULL,
      commission_rate REAL NOT NULL DEFAULT 0.30,
      commission_usd REAL NOT NULL,
      status TEXT NOT NULL DEFAULT 'accrued' CHECK(status IN ('accrued', 'paid_out', 'void')),
      payout_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_users_referral_code ON users(referral_code);
    CREATE INDEX IF NOT EXISTS idx_users_referred_by ON users(referred_by_user_id);
    CREATE INDEX IF NOT EXISTS idx_redeem_codes_status ON redeem_codes(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_redeem_redemptions_user ON redeem_code_redemptions(user_id, redeemed_at DESC);
    CREATE INDEX IF NOT EXISTS idx_affiliate_comm_referrer ON affiliate_commissions(referrer_user_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_affiliate_comm_status ON affiliate_commissions(status, created_at DESC);
  `);
}

export function applyWave19IntelMigrations(intelDb: DatabaseSync): void {
  ensureColumns(intelDb, 'scout_mentions', [
    ['action_type', "TEXT NOT NULL DEFAULT 'body_mention'"],
    ['local_context', "TEXT NOT NULL DEFAULT ''"],
    ['relevance_score', 'INTEGER NOT NULL DEFAULT 60'],
  ]);

  ensureColumns(intelDb, 'projects', [
    ['is_official_icm', 'INTEGER NOT NULL DEFAULT 0'],
    ['inbound_elites_json', "TEXT NOT NULL DEFAULT '[]'"],
    ['x_rest_id', "TEXT NOT NULL DEFAULT ''"],
    ['cashtag', "TEXT NOT NULL DEFAULT ''"],
  ]);
}
