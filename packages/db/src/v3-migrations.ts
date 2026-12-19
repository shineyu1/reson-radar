/**
 * Reson V3 Wave 1 Idempotent Schema Migrations (`v3-migrations.ts`, <= 150L).
 * - `smart_accounts`: `signal_role`, `trusted_qualified_at`, `is_low_follower_early_finder`
 * - `scout_mentions`: `origin_tweet_id`, `is_repost`, `has_referral_or_promo`, `event_occurred_at`, `ingested_at`, `is_backfill`
 * - `projects`: `launch_timing_status`, `has_funding_badge`, `v3_featured_status`, `v3_evidence_summary_json`, `is_backfill`
 * - `signal_pool`: `is_backfill`, `ingested_at`
 * - New tables: `project_campaigns`, `discovery_audit_records`, `source_collection_gaps`
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  runV3AlignPostTgeTimingMigration,
  runV3NormalizeRfc2822TimestampsMigration,
} from './v3-timestamp-migration.js';
import {
  runV3BackfillSmartAccountRolesMigration,
  runV3PipelinePurityRecheckMigration,
} from './v3-p2-migrations.js';

function ensureColumns(
  db: DatabaseSync,
  table: string,
  columns: ReadonlyArray<readonly [string, string]>,
): void {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>;
  if (rows.length === 0) return;
  const existing = new Set(rows.map((r) => String(r.name || '').toLowerCase()));
  for (const [colName, colDef] of columns) {
    if (!existing.has(colName.toLowerCase())) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${colName} ${colDef};`);
    }
  }
}

export function applyV3IntelMigrations(intelDb: DatabaseSync): void {
  ensureColumns(intelDb, 'smart_accounts', [
    ['signal_role', "TEXT NOT NULL DEFAULT 'standard'"],
    ['trusted_qualified_at', 'TEXT'],
    ['is_low_follower_early_finder', 'INTEGER NOT NULL DEFAULT 0'],
  ]);

  ensureColumns(intelDb, 'scout_mentions', [
    ['origin_tweet_id', 'TEXT'],
    ['is_repost', 'INTEGER NOT NULL DEFAULT 0'],
    ['has_referral_or_promo', 'INTEGER NOT NULL DEFAULT 0'],
    ['event_occurred_at', 'TEXT'],
    ['ingested_at', 'TEXT'],
    ['is_backfill', 'INTEGER NOT NULL DEFAULT 0'],
  ]);

  ensureColumns(intelDb, 'projects', [
    ['launch_timing_status', 'TEXT'],
    ['has_funding_badge', 'INTEGER NOT NULL DEFAULT 0'],
    ['v3_featured_status', 'TEXT'],
    ['v3_evidence_summary_json', "TEXT NOT NULL DEFAULT '{}'"],
    ['is_backfill', 'INTEGER NOT NULL DEFAULT 0'],
    ['surfaced_at', 'TEXT'],
    ['featured_at', 'TEXT'],
  ]);

  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS v3_migration_marks (
      migration_key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);

  try {
    const alreadyBackfilled = intelDb
      .prepare(`SELECT 1 FROM v3_migration_marks WHERE migration_key = 'v3_projects_surfaced_at_backfill_r1' LIMIT 1`)
      .get();
    if (!alreadyBackfilled) {
      intelDb.exec(`
        UPDATE projects
        SET surfaced_at = COALESCE(NULLIF(first_seen_at, ''), created_at)
        WHERE surfaced_at IS NULL OR surfaced_at = '';
      `);
      intelDb
        .prepare(`INSERT OR IGNORE INTO v3_migration_marks (migration_key, applied_at) VALUES (?, ?)`)
        .run('v3_projects_surfaced_at_backfill_r1', new Date().toISOString());
    }
  } catch { /* minimal schema without projects */ }

  ensureColumns(intelDb, 'signal_pool', [
    ['is_backfill', 'INTEGER NOT NULL DEFAULT 0'],
    ['ingested_at', 'TEXT'],
  ]);

  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS project_campaigns (
      id TEXT PRIMARY KEY,
      project_handle TEXT NOT NULL,
      campaign_kind TEXT NOT NULL DEFAULT 'other',
      title_zh TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'upcoming',
      starts_at TEXT,
      ends_at TEXT,
      time_display_zh TEXT NOT NULL DEFAULT '',
      quota_text_zh TEXT NOT NULL DEFAULT '名额未知',
      entry_url TEXT NOT NULL DEFAULT '',
      eligibility_zh TEXT NOT NULL DEFAULT '',
      settlement_rule_zh TEXT NOT NULL DEFAULT '',
      has_funding_badge INTEGER NOT NULL DEFAULT 0,
      original_source_url TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'official_x',
      featured_eligible INTEGER NOT NULL DEFAULT 0,
      calendar_eligible INTEGER NOT NULL DEFAULT 0,
      event_occurred_at TEXT,
      ingested_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_project_campaigns_handle_status
      ON project_campaigns(project_handle, status);
    CREATE INDEX IF NOT EXISTS idx_project_campaigns_eligibility
      ON project_campaigns(featured_eligible, calendar_eligible, status);

    CREATE TABLE IF NOT EXISTS discovery_audit_records (
      project_handle TEXT NOT NULL,
      hunter_handle TEXT NOT NULL,
      first_observed_at TEXT NOT NULL,
      corroborated_at TEXT,
      surfaced_at TEXT,
      qualification_effective_at TEXT,
      outcome_status TEXT NOT NULL DEFAULT 'pending',
      went_viral INTEGER NOT NULL DEFAULT 0,
      outcome_evidence TEXT NOT NULL DEFAULT '{}',
      collection_gap_flag INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_handle, hunter_handle)
    );
    CREATE INDEX IF NOT EXISTS idx_discovery_audit_hunter_surfaced
      ON discovery_audit_records(hunter_handle, surfaced_at);
    CREATE INDEX IF NOT EXISTS idx_discovery_audit_outcome
      ON discovery_audit_records(outcome_status, collection_gap_flag);

    CREATE TABLE IF NOT EXISTS source_collection_gaps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_name TEXT NOT NULL,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      last_success_at TEXT,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_source_collection_gaps_source_open
      ON source_collection_gaps(source_name, ended_at);

    CREATE TABLE IF NOT EXISTS x_poll_health_state (
      handle TEXT PRIMARY KEY,
      consecutive_404_count INTEGER NOT NULL DEFAULT 0,
      last_404_at TEXT,
      last_404_sources_json TEXT NOT NULL DEFAULT '[]',
      consecutive_error_count INTEGER NOT NULL DEFAULT 0,
      last_attempt_at TEXT,
      backoff_until TEXT,
      last_error TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_x_poll_health_backoff
      ON x_poll_health_state(backoff_until);
  `);

  runV3NormalizeRfc2822TimestampsMigration(intelDb);
  runV3AlignPostTgeTimingMigration(intelDb);
  runV3BackfillSmartAccountRolesMigration(intelDb);
  runV3PipelinePurityRecheckMigration(intelDb);

  // Production large-table missing indexes (idempotent, safely skipped if table absent in minimal fixtures)
  const intelIndexes: readonly string[] = [
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_posted_desc ON scout_mentions(posted_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_captured_desc ON scout_mentions(captured_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_target_posted ON scout_mentions(LOWER(target_handle), posted_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_scout ON scout_mentions(LOWER(scout_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_target_posted ON scout_mentions(target_handle, posted_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_domain_posted ON scout_mentions(mentioned_domain, posted_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_last_seen_target ON endorsement_edges(last_seen_at DESC, target_handle)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_target_last_seen ON endorsement_edges(target_handle, last_seen_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_lower_target_first_seen ON endorsement_edges(LOWER(target_handle), first_seen_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_first_seen ON endorsement_edges(first_seen_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_lower_entity_target ON endorsement_edges(LOWER(entity_handle), target_followers_at_seen)`,
    `CREATE INDEX IF NOT EXISTS idx_endorsement_edges_mode_first_seen ON endorsement_edges(discovery_mode, first_seen_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_follower_snapshots_lower_handle_captured ON follower_snapshots(LOWER(project_handle), captured_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_lower_handle ON projects(LOWER(handle))`,
    `CREATE INDEX IF NOT EXISTS idx_projects_upper_grade ON projects(UPPER(grade))`,
    `CREATE INDEX IF NOT EXISTS idx_projects_pool_grade ON projects(pool_tier, UPPER(grade))`,
    `CREATE INDEX IF NOT EXISTS idx_projects_pool_updated_desc ON projects(pool_tier, updated_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_pool_surfaced_desc ON projects(pool_tier, surfaced_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_featured_at ON projects(featured_at)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_pool_polled ON projects(pool_tier, last_x_polled_at ASC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_lower_chain_pool ON projects(LOWER(chain_slug), pool_tier)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_entity_launchpad ON projects(entity_kind, is_independent_launchpad)`,
    `CREATE INDEX IF NOT EXISTS idx_raw_events_received_desc ON raw_events(received_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_signal_pool_occurred_desc ON signal_pool(event_occurred_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_signal_pool_lower_proj_occurred ON signal_pool(LOWER(project_handle), event_occurred_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_project_state_transitions_created ON project_state_transitions(created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_project_state_transitions_lower_proj_created ON project_state_transitions(LOWER(project_handle), created_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_project_milestones_lower_proj_status ON project_milestones(LOWER(project_handle), status)`,
    `CREATE INDEX IF NOT EXISTS idx_project_bio_diffs_lower_proj_detected ON project_bio_diffs(LOWER(project_handle), detected_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_smart_accounts_lower_handle ON smart_accounts(LOWER(handle))`,
    `CREATE INDEX IF NOT EXISTS idx_discovery_audit_lower_proj ON discovery_audit_records(LOWER(project_handle), first_observed_at ASC)`,
    `CREATE INDEX IF NOT EXISTS idx_agent_tasks_role_status_target ON agent_tasks(assigned_role, status, LOWER(target_handle))`,
    `CREATE INDEX IF NOT EXISTS idx_scout_mentions_effective_at_desc ON scout_mentions(COALESCE(posted_at, captured_at) DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_launchpad_mode_events_effective_at_desc ON launchpad_mode_events(COALESCE(NULLIF(published_at, ''), detected_at) DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_launchpad_mode_events_lp_effective_at ON launchpad_mode_events(launchpad_id, COALESCE(NULLIF(published_at, ''), detected_at) DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_signal_pool_type_status_occurred ON signal_pool(source_type, pool_status, event_occurred_at DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_pool_grade_signal ON projects(pool_tier, UPPER(grade), signal_score DESC)`,
    `CREATE INDEX IF NOT EXISTS idx_projects_health_pool ON projects(health_status, pool_tier)`,
  ];
  for (const sql of intelIndexes) {
    try { intelDb.exec(sql); } catch { /* optional table in minimal test schema */ }
  }
}

export function applyV3AppMigrations(appDb: DatabaseSync): void {
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS v3_alert_events (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      campaign_id TEXT,
      event_dedup_key TEXT NOT NULL,
      scenario TEXT NOT NULL,
      event_status TEXT NOT NULL DEFAULT 'upcoming',
      title_zh TEXT NOT NULL DEFAULT '',
      summary_zh TEXT NOT NULL DEFAULT '',
      announced_at TEXT,
      received_at TEXT NOT NULL,
      expected_open_at TEXT,
      confirmed_open_at TEXT,
      entry_url TEXT NOT NULL DEFAULT '',
      original_post_url TEXT NOT NULL DEFAULT '',
      sources_json TEXT NOT NULL DEFAULT '[]',
      is_backfill INTEGER NOT NULL DEFAULT 0,
      calendar_visible INTEGER NOT NULL DEFAULT 0,
      in_app_ack_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, event_dedup_key)
    );
    CREATE INDEX IF NOT EXISTS idx_v3_alert_events_user_handle
      ON v3_alert_events(user_id, project_handle, event_status);

    CREATE TABLE IF NOT EXISTS v3_scheduled_alerts (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      alert_kind TEXT NOT NULL,
      channel TEXT NOT NULL,
      browser_push INTEGER NOT NULL DEFAULT 0,
      telegram_push INTEGER NOT NULL DEFAULT 0,
      scheduled_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'scheduled',
      message_zh TEXT NOT NULL DEFAULT '',
      dedup_key TEXT NOT NULL,
      sent_at TEXT,
      revoked_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(user_id, dedup_key)
    );
    CREATE INDEX IF NOT EXISTS idx_v3_scheduled_alerts_event_status
      ON v3_scheduled_alerts(event_id, status);
    CREATE INDEX IF NOT EXISTS idx_v3_scheduled_alerts_user_channel
      ON v3_scheduled_alerts(user_id, channel, status);
    CREATE INDEX IF NOT EXISTS idx_v3_alert_events_user_ack_created
      ON v3_alert_events(user_id, in_app_ack_at, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_v3_scheduled_alerts_user_status_sched
      ON v3_scheduled_alerts(user_id, status, scheduled_for ASC);

    CREATE TABLE IF NOT EXISTS featured_pick_state (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      watermark_iso TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS featured_pick_log (
      project_handle TEXT PRIMARY KEY,
      announced_at TEXT NOT NULL,
      announced_day TEXT NOT NULL,
      grade TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'announced'
    );
    CREATE INDEX IF NOT EXISTS idx_featured_pick_log_day
      ON featured_pick_log(announced_day, status);

    -- User-level unified alert-rule defaults, saved even when the user has no Feishu/TG channel yet.
    -- Channels created later (official TG bind / custom bot / Feishu webhook) inherit these values.
    CREATE TABLE IF NOT EXISTS user_delivery_pref_defaults (
      user_id TEXT PRIMARY KEY,
      quiet_hours_start TEXT NOT NULL DEFAULT '',
      quiet_hours_end TEXT NOT NULL DEFAULT '',
      bypass_quiet_for_critical INTEGER NOT NULL DEFAULT 1,
      alert_prefs_json TEXT NOT NULL DEFAULT '{}',
      daily_digest_time TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
  `);
}
