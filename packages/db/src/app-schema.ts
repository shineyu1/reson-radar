/**
 * `app.db` Commercial Business Database Schema.
 * Strictly isolated from AI brain write paths (agents NEVER write to app.db).
 * Every user-scoped table enforces tenant ownership via explicit `user_id`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { applyWave13AppMigrations } from './wave13-migrations.js';
import { applyWave19AppMigrations } from './wave19-migrations.js';
import { applyWave20AppMigrations } from './wave20-migrations.js';
import { applyWave21AppMigrations } from './wave21-migrations.js';
import { applyWave22AppMigrations } from './wave22-migrations.js';

export const APP_DB_TABLES = [
  'users',
  'sessions',
  'email_otps',
  'telegram_bind_tokens',
  'subscriptions',
  'billing_orders',
  'billing_audit_logs',
  'user_project_states',
  'user_delivery_channels',
  'delivery_outbox',
  'project_push_cooldowns',
  'user_milestone_reminders',
  'official_wins',
  'win_candidate_leads',
  'boss_change_logs',
] as const;

export function initAppSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE,
      telegram_user_id TEXT UNIQUE,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'member' CHECK(role IN ('guest', 'member', 'owner')),
      plan_code TEXT NOT NULL DEFAULT 'free' CHECK(plan_code IN ('free', 'pro_personal', 'pro_curator')),
      plan_expires_at TEXT NOT NULL DEFAULT '',
      preferred_lang TEXT NOT NULL DEFAULT 'zh' CHECK(preferred_lang IN ('zh', 'en')),
      created_at TEXT NOT NULL,
      last_login_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      session_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_agent TEXT NOT NULL DEFAULT '',
      ip_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      revoked_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS email_otps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'verified', 'expired', 'locked')),
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS telegram_bind_tokens (
      token TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      purpose TEXT NOT NULL DEFAULT 'bind_push' CHECK(purpose IN ('login', 'bind_push')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'consumed', 'expired')),
      telegram_user_id TEXT NOT NULL DEFAULT '',
      telegram_chat_id TEXT NOT NULL DEFAULT '',
      telegram_username TEXT NOT NULL DEFAULT '',
      telegram_first_name TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      plan_code TEXT NOT NULL CHECK(plan_code IN ('free', 'pro_personal', 'pro_curator')),
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'expired', 'cancelled')),
      starts_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      order_id TEXT NOT NULL DEFAULT '',
      receipt_day27_sent_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS billing_orders (
      order_id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      target_plan_code TEXT NOT NULL DEFAULT 'pro_personal' CHECK(target_plan_code IN ('pro_personal', 'pro_curator')),
      duration_days INTEGER NOT NULL DEFAULT 30,
      payment_provider TEXT NOT NULL DEFAULT 'bepusdt',
      fiat TEXT NOT NULL DEFAULT 'USD' CHECK(fiat = 'USD'),
      trade_type TEXT NOT NULL DEFAULT 'usdt.bep20',
      chain TEXT NOT NULL DEFAULT 'bsc',
      asset TEXT NOT NULL DEFAULT 'USDT',
      list_price_usd REAL NOT NULL DEFAULT 29.0,
      pay_amount TEXT NOT NULL,
      receive_address TEXT NOT NULL,
      provider_trade_id TEXT NOT NULL DEFAULT '',
      tx_hash TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending_order'
        CHECK(status IN ('pending_order', 'paid', 'expired', 'cancelled', 'manual_verified')),
      verified_source TEXT NOT NULL DEFAULT '',
      verified_by TEXT NOT NULL DEFAULT '',
      admin_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      verified_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS billing_audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL DEFAULT 'system',
      payload_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_project_states (
      user_id TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      work_state TEXT NOT NULL DEFAULT 'inbox'
        CHECK(work_state IN ('inbox', 'tracking', 'participated', 'claimable', 'claimed', 'stopped', 'skipped')),
      progress_capsule TEXT NOT NULL DEFAULT 'watching'
        CHECK(progress_capsule IN ('watching', 'participated', 'claimable', 'claimed', 'stopped')),
      user_note TEXT NOT NULL DEFAULT '',
      protected_lock INTEGER NOT NULL DEFAULT 0,
      is_read INTEGER NOT NULL DEFAULT 0,
      stop_ddl_reminders INTEGER NOT NULL DEFAULT 0,
      last_seen_alert_at TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, project_handle)
    );

    CREATE TABLE IF NOT EXISTS user_delivery_channels (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      channel_type TEXT NOT NULL CHECK(channel_type IN ('web_browser', 'telegram_official', 'feishu_webhook')),
      tier TEXT NOT NULL DEFAULT 'free' CHECK(tier IN ('free', 'pro_personal', 'pro_curator')),
      delay_seconds INTEGER NOT NULL DEFAULT 0,
      enabled INTEGER NOT NULL DEFAULT 1,
      config_json TEXT NOT NULL DEFAULT '{}',
      topic_filter_json TEXT NOT NULL DEFAULT '[]',
      quiet_hours_start TEXT NOT NULL DEFAULT '',
      quiet_hours_end TEXT NOT NULL DEFAULT '',
      timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
      bypass_quiet_for_critical INTEGER NOT NULL DEFAULT 1,
      lang TEXT NOT NULL DEFAULT 'zh' CHECK(lang IN ('zh', 'en')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS delivery_outbox (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      dedup_key TEXT NOT NULL,
      event_type TEXT NOT NULL,
      project_handle TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 50,
      payload_json TEXT NOT NULL DEFAULT '{}',
      deliver_after TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending'
        CHECK(status IN ('pending', 'sent', 'failed', 'skipped_dry_run', 'suppressed')),
      attempts INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      sent_at TEXT NOT NULL DEFAULT '',
      UNIQUE(channel_id, dedup_key)
    );

    CREATE TABLE IF NOT EXISTS project_push_cooldowns (
      project_handle TEXT PRIMARY KEY,
      last_pushed_at TEXT NOT NULL,
      last_pushed_ms INTEGER NOT NULL,
      burst_lock_until_ms INTEGER NOT NULL DEFAULT 0,
      last_event_type TEXT NOT NULL DEFAULT '',
      last_topic TEXT NOT NULL DEFAULT '',
      last_title TEXT NOT NULL DEFAULT '',
      suppressed_count INTEGER NOT NULL DEFAULT 0,
      last_suppressed_at TEXT NOT NULL DEFAULT '',
      merged_events_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_milestone_reminders (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id TEXT NOT NULL,
      milestone_id INTEGER NOT NULL,
      project_handle TEXT NOT NULL,
      bucket TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'sent',
      channel_id TEXT NOT NULL DEFAULT '',
      sent_at TEXT NOT NULL,
      UNIQUE(user_id, milestone_id, bucket)
    );

    CREATE TABLE IF NOT EXISTS official_wins (
      win_id TEXT PRIMARY KEY,
      project_handle TEXT NOT NULL,
      first_discoverer_handle TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL,
      first_seen_followers INTEGER DEFAULT NULL,
      cost_type TEXT NOT NULL DEFAULT 'capital_paid',
      cost_usd REAL DEFAULT NULL,
      peak_value_usd REAL DEFAULT NULL,
      net_profit_usd REAL DEFAULT NULL,
      multiplier REAL DEFAULT NULL,
      multiplier_label TEXT NOT NULL DEFAULT '',
      cost_summary_zh TEXT NOT NULL DEFAULT '',
      cost_summary_en TEXT NOT NULL DEFAULT '',
      cost_breakdown_json TEXT NOT NULL DEFAULT '{}',
      proof_tweet_id TEXT NOT NULL DEFAULT '',
      proof_tweet_url TEXT NOT NULL DEFAULT '',
      proof_media_json TEXT NOT NULL DEFAULT '[]',
      case_summary_zh TEXT NOT NULL DEFAULT '',
      case_summary_en TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'published' CHECK(status IN ('draft', 'published', 'hidden')),
      published_by TEXT NOT NULL DEFAULT 'owner',
      published_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS win_candidate_leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      lead_tweet_id TEXT NOT NULL,
      author_handle TEXT NOT NULL,
      author_tier TEXT NOT NULL DEFAULT '',
      tweet_text TEXT NOT NULL,
      tweet_url TEXT NOT NULL DEFAULT '',
      media_urls_json TEXT NOT NULL DEFAULT '[]',
      detected_multiplier REAL DEFAULT NULL,
      detected_profit_usd REAL DEFAULT NULL,
      cost_type_inferred TEXT NOT NULL DEFAULT 'unknown',
      lead_confidence INTEGER NOT NULL DEFAULT 0,
      review_status TEXT NOT NULL DEFAULT 'pending' CHECK(review_status IN ('pending', 'approved', 'rejected')),
      review_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS boss_change_logs (
      id TEXT PRIMARY KEY,
      change_type TEXT NOT NULL
        CHECK(change_type IN ('skill_patch', 'skill_rollback', 'whitelist_update', 'chain_roster_update', 'smart_account_demotion', 'agent_issue_alert')),
      target_ref TEXT NOT NULL,
      actor TEXT NOT NULL,
      summary_zh TEXT NOT NULL,
      summary_en TEXT NOT NULL,
      diff_text TEXT NOT NULL DEFAULT '',
      before_snapshot TEXT NOT NULL DEFAULT '',
      after_snapshot TEXT NOT NULL DEFAULT '',
      version_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'applied' CHECK(status IN ('applied', 'rolled_back', 'acknowledged')),
      feishu_notified_at TEXT NOT NULL DEFAULT '',
      rolled_back_at TEXT NOT NULL DEFAULT '',
      rolled_back_by TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id, expires_at);
    CREATE INDEX IF NOT EXISTS idx_email_otps_email ON email_otps(email, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_user ON subscriptions(user_id, status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_billing_orders_user_status ON billing_orders(user_id, status, created_at);
    CREATE INDEX IF NOT EXISTS idx_billing_orders_provider ON billing_orders(provider_trade_id);
    CREATE INDEX IF NOT EXISTS idx_billing_audit_order ON billing_audit_logs(order_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_user_states_user ON user_project_states(user_id, work_state);
    CREATE INDEX IF NOT EXISTS idx_user_channels_user ON user_delivery_channels(user_id, enabled);
    CREATE INDEX IF NOT EXISTS idx_outbox_pending ON delivery_outbox(status, deliver_after);
    CREATE INDEX IF NOT EXISTS idx_boss_logs_created ON boss_change_logs(created_at DESC);
  `);

  applyWave13AppMigrations(db);
  applyWave19AppMigrations(db);
  applyWave20AppMigrations(db);
  applyWave21AppMigrations(db);
  applyWave22AppMigrations(db);
  migrateUserDeliveryChannelsAllowWebBrowser(db);
  migrateUsersXOAuth(db);
}

export function migrateUsersXOAuth(db: DatabaseSync): void {
  const existingCols = new Set(
    (db.prepare('PRAGMA table_info(users)').all() as Array<{ name?: string }>).map((r) => String(r.name || '').toLowerCase())
  );
  if (!existingCols.has('x_user_id')) {
    db.exec(`ALTER TABLE users ADD COLUMN x_user_id TEXT;`);
  }
  if (!existingCols.has('x_username')) {
    db.exec(`ALTER TABLE users ADD COLUMN x_username TEXT NOT NULL DEFAULT '';`);
  }
  if (!existingCols.has('x_avatar_url')) {
    db.exec(`ALTER TABLE users ADD COLUMN x_avatar_url TEXT NOT NULL DEFAULT '';`);
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_x_user_id
      ON users(x_user_id)
      WHERE x_user_id IS NOT NULL AND x_user_id != '';
    CREATE TABLE IF NOT EXISTS x_oauth_states (
      state TEXT PRIMARY KEY,
      code_verifier TEXT NOT NULL,
      redirect_uri TEXT NOT NULL,
      return_to TEXT NOT NULL DEFAULT '/',
      referral_code TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      consumed_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS campaign_settings (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      gate_enabled INTEGER NOT NULL DEFAULT 1,
      campaign_enabled INTEGER NOT NULL DEFAULT 1,
      target_x_handle TEXT NOT NULL DEFAULT '',
      target_tweet_url TEXT NOT NULL DEFAULT '',
      retention_days_required INTEGER NOT NULL DEFAULT 7,
      updated_at TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS user_campaign_grants (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      x_username TEXT NOT NULL DEFAULT '',
      grant_source TEXT NOT NULL DEFAULT 'campaign',
      status TEXT NOT NULL DEFAULT 'active',
      proof_tweet_url TEXT NOT NULL DEFAULT '',
      proof_tweet_id TEXT NOT NULL DEFAULT '',
      verified_at TEXT NOT NULL,
      last_checked_at TEXT NOT NULL DEFAULT '',
      retention_days INTEGER NOT NULL DEFAULT 0,
      retention_locked_at TEXT NOT NULL DEFAULT '',
      revoke_reason TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);
}

const USER_DELIVERY_CHANNELS_ALL_COLS = [
  'id', 'user_id', 'name', 'channel_type', 'tier', 'delay_seconds', 'enabled',
  'config_json', 'topic_filter_json', 'quiet_hours_start', 'quiet_hours_end',
  'timezone', 'bypass_quiet_for_critical', 'lang',
  'alert_prefs_json', 'daily_digest_time', 'last_digest_sent_date', 'created_at', 'updated_at',
] as const;

export function migrateUserDeliveryChannelsAllowWebBrowser(db: DatabaseSync): boolean {
  const meta = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'user_delivery_channels' LIMIT 1").get() as { sql?: string } | undefined;
  const ddl = String(meta?.sql || '');
  if (!ddl || ddl.includes("'web_browser'")) return false;
  const existingCols = new Set((db.prepare('PRAGMA table_info(user_delivery_channels)').all() as Array<{ name?: string }>).map((r) => String(r.name || '').toLowerCase()));
  const colList = USER_DELIVERY_CHANNELS_ALL_COLS.filter((c) => existingCols.has(c)).join(', ');

  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(`
        DROP TABLE IF EXISTS user_delivery_channels_w21_new;
        CREATE TABLE user_delivery_channels_w21_new (
          id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, name TEXT NOT NULL,
          channel_type TEXT NOT NULL CHECK(channel_type IN ('web_browser', 'telegram_official', 'feishu_webhook')),
          tier TEXT NOT NULL DEFAULT 'free' CHECK(tier IN ('free', 'pro_personal', 'pro_curator')),
          delay_seconds INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,
          config_json TEXT NOT NULL DEFAULT '{}', topic_filter_json TEXT NOT NULL DEFAULT '[]',
          quiet_hours_start TEXT NOT NULL DEFAULT '', quiet_hours_end TEXT NOT NULL DEFAULT '',
          timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai', bypass_quiet_for_critical INTEGER NOT NULL DEFAULT 1,
          lang TEXT NOT NULL DEFAULT 'zh' CHECK(lang IN ('zh', 'en')),
          alert_prefs_json TEXT NOT NULL DEFAULT '{}', daily_digest_time TEXT NOT NULL DEFAULT '',
          last_digest_sent_date TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        INSERT INTO user_delivery_channels_w21_new (${colList}) SELECT ${colList} FROM user_delivery_channels;
        DROP TABLE user_delivery_channels;
        ALTER TABLE user_delivery_channels_w21_new RENAME TO user_delivery_channels;
        CREATE INDEX IF NOT EXISTS idx_user_channels_user ON user_delivery_channels(user_id, enabled);
      `);
      db.exec('COMMIT;');
    } catch (err) {
      try { db.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
  }
  return true;
}
