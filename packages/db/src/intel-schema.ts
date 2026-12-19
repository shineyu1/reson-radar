/**
 * `intel.db` Core Intelligence, Living Memory, War-Room & Agent Task Board Schema.
 * Supports arbitrary dynamic chains via `chain_rosters` (ZERO hardcoded 3-chain cap),
 * Day-1 CN+EN bilingual columns, optimistic lock `version`, and FTS5 `intel_fts`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { initIntelCompoundingAndFtsSchema } from './intel-compounding-schema.js';
import { initIntelAgentLoopSchema } from './intel-agent-schema.js';
import { applyWave13IntelMigrations } from './wave13-migrations.js';
import { applyWave19IntelMigrations } from './wave19-migrations.js';
import { applyWave20IntelMigrations } from './wave20-migrations.js';
import { applyWave21IntelMigrations } from './wave21-migrations.js';
import { applyWave22IntelMigrations } from './wave22-migrations.js';
import { applyWave23IntelMigrations } from './wave23-migrations.js';

export const INTEL_DB_TABLES = [
  'projects',
  'project_memory',
  'opportunities',
  'project_milestones',
  'project_aliases',
  'entity_links',
  'chain_rosters',
  'warroom_sitreps',
  'raw_events',
  'agent_tasks',
  'agent_issues',
  'skill_versions',
  'smart_accounts',
  'endorsement_edges',
  'public_tg_channels',
  'follower_snapshots',
  'tracked_tweet_artifacts',
  'profile_changes',
  'compounding_source_scores',
  'compounding_shill_clusters',
  'compounding_founder_graph',
  'compounding_win_lineage',
  'project_watch_state',
  'source_health_events',
  'project_team_members',
  'signal_pool',
  'owner_feedback',
  'dynamic_signal_rules',
  'agent_policies',
  'agent_goals',
  'owner_chat_messages',
  'scout_mentions',
  'project_hypotheses',
  'route_reward_snapshots',
  'watch_mandates',
  'intel_fts',
] as const;

export function initIntelSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      handle TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT '',
      avatar_url TEXT NOT NULL DEFAULT '',
      pool_tier TEXT NOT NULL DEFAULT 'observation'
        CHECK(pool_tier IN ('observation', 'featured', 'tracked', 'archived', 'dropped', 'parked')),
      grade TEXT NOT NULL DEFAULT 'PENDING'
        CHECK(grade IN ('S', 'A', 'B', 'REJECT', 'PENDING')),
      opportunity_kind TEXT NOT NULL DEFAULT 'new_project'
        CHECK(opportunity_kind IN ('new_project', 'old_protocol_play', 'fast_alert')),
      is_old_protocol_whitelist INTEGER NOT NULL DEFAULT 0,
      chain_slug TEXT NOT NULL DEFAULT '',
      chain_label TEXT NOT NULL DEFAULT '',
      sector_narrative TEXT NOT NULL DEFAULT '',
      mechanism_type TEXT NOT NULL DEFAULT '',
      sub_narrative TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL DEFAULT '',
      one_liner_zh TEXT NOT NULL DEFAULT '',
      one_liner_en TEXT NOT NULL DEFAULT '',
      why_worth_zh TEXT NOT NULL DEFAULT '',
      why_worth_en TEXT NOT NULL DEFAULT '',
      how_to_play_zh TEXT NOT NULL DEFAULT '',
      how_to_play_en TEXT NOT NULL DEFAULT '',
      risk_note_zh TEXT NOT NULL DEFAULT '',
      risk_note_en TEXT NOT NULL DEFAULT '',
      window_text_zh TEXT NOT NULL DEFAULT '',
      window_text_en TEXT NOT NULL DEFAULT '',
      website_url TEXT NOT NULL DEFAULT '',
      canonical_root_domain TEXT NOT NULL DEFAULT '',
      domain_verification_json TEXT NOT NULL DEFAULT '{}',
      frontend_fingerprint TEXT NOT NULL DEFAULT '',
      docs_url TEXT NOT NULL DEFAULT '',
      github_url TEXT NOT NULL DEFAULT '',
      contract_address TEXT NOT NULL DEFAULT '',
      contract_chain TEXT NOT NULL DEFAULT '',
      tg_channel_url TEXT NOT NULL DEFAULT '',
      farcaster_handle TEXT NOT NULL DEFAULT '',
      best_tweet_url TEXT NOT NULL DEFAULT '',
      health_status TEXT NOT NULL DEFAULT 'healthy'
        CHECK(health_status IN ('healthy', 'degraded', 'confirmed_gone')),
      degraded_since TEXT NOT NULL DEFAULT '',
      confidence INTEGER NOT NULL DEFAULT 0,
      signal_score REAL NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL,
      first_seen_followers INTEGER DEFAULT NULL,
      current_followers INTEGER DEFAULT NULL,
      followers_24h_delta INTEGER NOT NULL DEFAULT 0,
      followers_24h_pct REAL NOT NULL DEFAULT 0,
      first_discoverer TEXT NOT NULL DEFAULT '',
      account_created_at TEXT NOT NULL DEFAULT '',
      bought_account_score REAL NOT NULL DEFAULT 0,
      veto_badges_json TEXT NOT NULL DEFAULT '{}',
      cost_breakdown_json TEXT NOT NULL DEFAULT '{}',
      security_alert_json TEXT NOT NULL DEFAULT '{}',
      funding_verification_status TEXT NOT NULL DEFAULT 'unannounced',
      funding_amount_usd REAL DEFAULT NULL,
      funding_label_zh TEXT NOT NULL DEFAULT '',
      lead_investors_json TEXT NOT NULL DEFAULT '[]',
      entry_play_tag_zh TEXT NOT NULL DEFAULT '',
      endorsement_summary_json TEXT NOT NULL DEFAULT '{}',
      bot_grade TEXT NOT NULL DEFAULT 'unknown',
      bot_ratio REAL DEFAULT NULL,
      bot_evidence_json TEXT NOT NULL DEFAULT '[]',
      deleted_artifacts_json TEXT NOT NULL DEFAULT '[]',
      rename_history_json TEXT NOT NULL DEFAULT '[]',
      profile_json TEXT NOT NULL DEFAULT '{}',
      last_researched_at TEXT NOT NULL DEFAULT '',
      last_tweet_at TEXT NOT NULL DEFAULT '',
      last_tracker_tweet_id TEXT NOT NULL DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_memory (
      project_handle TEXT PRIMARY KEY REFERENCES projects(handle) ON DELETE CASCADE,
      version INTEGER NOT NULL DEFAULT 1,
      summary_zh TEXT NOT NULL DEFAULT '',
      summary_en TEXT NOT NULL DEFAULT '',
      living_doc_json TEXT NOT NULL DEFAULT '{}',
      diff_history_json TEXT NOT NULL DEFAULT '[]',
      provenance_json TEXT NOT NULL DEFAULT '{}',
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      updated_by_agent TEXT NOT NULL DEFAULT 'system',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS opportunities (
      id TEXT PRIMARY KEY,
      project_handle TEXT NOT NULL REFERENCES projects(handle) ON DELETE CASCADE,
      kind TEXT NOT NULL DEFAULT 'new_project'
        CHECK(kind IN ('new_project', 'old_protocol_play', 'fast_alert')),
      title_zh TEXT NOT NULL,
      title_en TEXT NOT NULL,
      summary_zh TEXT NOT NULL DEFAULT '',
      summary_en TEXT NOT NULL DEFAULT '',
      action_url TEXT NOT NULL DEFAULT '',
      source_tweet_url TEXT NOT NULL DEFAULT '',
      chain_slug TEXT NOT NULL DEFAULT '',
      grade TEXT NOT NULL DEFAULT 'PENDING',
      pool_tier TEXT NOT NULL DEFAULT 'observation',
      signal_score REAL NOT NULL DEFAULT 0,
      is_security_alert INTEGER NOT NULL DEFAULT 0,
      strip_external_links INTEGER NOT NULL DEFAULT 0,
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      published_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_milestones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL REFERENCES projects(handle) ON DELETE CASCADE,
      stage_key TEXT NOT NULL,
      stage_name_zh TEXT NOT NULL,
      stage_name_en TEXT NOT NULL DEFAULT '',
      starts_at TEXT DEFAULT NULL,
      ends_at TEXT DEFAULT NULL,
      previous_starts_at TEXT DEFAULT NULL,
      time_label_zh TEXT NOT NULL DEFAULT '',
      time_label_en TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'tba'
        CHECK(status IN ('ongoing', 'upcoming', 'live', 'ended', 'tba')),
      entry_url TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'official_tweet',
      source_url TEXT NOT NULL DEFAULT '',
      evidence_ref_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(project_handle, stage_key)
    );

    CREATE TABLE IF NOT EXISTS project_aliases (
      alias_type TEXT NOT NULL
        CHECK(alias_type IN ('x_rest_id', 'old_handle', 'handle_rename', 'domain', 'contract', 'cashtag')),
      alias_value TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'system',
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (alias_type, alias_value)
    );

    CREATE TABLE IF NOT EXISTS entity_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_handle TEXT NOT NULL,
      target_handle TEXT NOT NULL,
      link_type TEXT NOT NULL
        CHECK(link_type IN ('same_founder', 'same_github', 'same_frontend_fp', 'same_deployer_funding', 'ecosystem_sibling', 'shill_ring')),
      confidence INTEGER NOT NULL DEFAULT 50,
      evidence_json TEXT NOT NULL DEFAULT '{}',
      discovered_by_agent TEXT NOT NULL DEFAULT 'patrol',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(source_handle, target_handle, link_type)
    );

    CREATE TABLE IF NOT EXISTS chain_rosters (
      slug TEXT PRIMARY KEY,
      display_name TEXT NOT NULL,
      display_name_zh TEXT NOT NULL,
      chain_id INTEGER DEFAULT NULL,
      heat_tier TEXT NOT NULL DEFAULT 'warm' CHECK(heat_tier IN ('hot', 'warm', 'cold')),
      patrol_interval_hours INTEGER NOT NULL DEFAULT 12,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'archived')),
      skill_file_path TEXT NOT NULL DEFAULT '',
      l1_official_handles_json TEXT NOT NULL DEFAULT '[]',
      l2_protocol_handles_json TEXT NOT NULL DEFAULT '[]',
      l3_hunter_handles_json TEXT NOT NULL DEFAULT '[]',
      official_anchors_json TEXT NOT NULL DEFAULT '{}',
      external_feeds_json TEXT NOT NULL DEFAULT '[]',
      last_patrolled_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS warroom_sitreps (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chain_slug TEXT NOT NULL REFERENCES chain_rosters(slug) ON DELETE CASCADE,
      summary_zh TEXT NOT NULL,
      summary_en TEXT NOT NULL,
      rankings_json TEXT NOT NULL DEFAULT '[]',
      anomalies_json TEXT NOT NULL DEFAULT '[]',
      blindspots_json TEXT NOT NULL DEFAULT '[]',
      evidence_refs_json TEXT NOT NULL DEFAULT '[]',
      generated_by_agent TEXT NOT NULL DEFAULT 'patrol',
      generated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS raw_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL,
      project_handle TEXT NOT NULL DEFAULT '',
      external_id TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      untrusted_wrapped INTEGER NOT NULL DEFAULT 1,
      injection_detected INTEGER NOT NULL DEFAULT 0,
      processed_status TEXT NOT NULL DEFAULT 'pending'
        CHECK(processed_status IN ('pending', 'processed', 'rejected', 'error')),
      received_at TEXT NOT NULL,
      processed_at TEXT NOT NULL DEFAULT '',
      UNIQUE(source_type, external_id)
    );

    CREATE TABLE IF NOT EXISTS agent_tasks (
      id TEXT PRIMARY KEY,
      task_type TEXT NOT NULL,
      assigned_role TEXT NOT NULL CHECK(assigned_role IN ('chief', 'analyst', 'patrol')),
      target_handle TEXT NOT NULL DEFAULT '',
      chain_slug TEXT NOT NULL DEFAULT '',
      priority INTEGER NOT NULL DEFAULT 50,
      status TEXT NOT NULL DEFAULT 'queued'
        CHECK(status IN ('queued', 'running', 'completed', 'failed', 'cancelled')),
      max_steps INTEGER NOT NULL DEFAULT 8,
      timeout_ms INTEGER NOT NULL DEFAULT 90000,
      steps_used INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT NOT NULL DEFAULT '{}',
      error_text TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'scheduler',
      created_at TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT '',
      finished_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS agent_issues (
      id TEXT PRIMARY KEY,
      severity TEXT NOT NULL DEFAULT 'warn' CHECK(severity IN ('info', 'warn', 'error', 'critical')),
      source_role TEXT NOT NULL,
      category TEXT NOT NULL,
      project_handle TEXT NOT NULL DEFAULT '',
      chain_slug TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      detail_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open', 'acknowledged', 'resolved')),
      boss_notified_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      resolved_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS skill_versions (
      version_id TEXT PRIMARY KEY,
      skill_path TEXT NOT NULL,
      previous_version_id TEXT NOT NULL DEFAULT '',
      sha256 TEXT NOT NULL,
      diff_text TEXT NOT NULL DEFAULT '',
      content TEXT NOT NULL,
      author TEXT NOT NULL,
      reason_zh TEXT NOT NULL DEFAULT '',
      reason_en TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'rolled_back', 'superseded')),
      created_at TEXT NOT NULL
    );
  `);

  initIntelCompoundingAndFtsSchema(db);
  initIntelAgentLoopSchema(db);
  applyWave13IntelMigrations(db);
  applyWave19IntelMigrations(db);
  applyWave20IntelMigrations(db);
  applyWave21IntelMigrations(db);
  applyWave22IntelMigrations(db);
  applyWave23IntelMigrations(db);
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_endorsement_edges_target_lower ON endorsement_edges(LOWER(target_handle));
    CREATE INDEX IF NOT EXISTS idx_endorsement_edges_last_seen ON endorsement_edges(last_seen_at);
    CREATE INDEX IF NOT EXISTS idx_smart_accounts_handle_lower ON smart_accounts(LOWER(handle));
    CREATE INDEX IF NOT EXISTS idx_project_hypotheses_handle_lower ON project_hypotheses(LOWER(project_handle));
    CREATE INDEX IF NOT EXISTS idx_agent_tasks_lower_target ON agent_tasks(LOWER(target_handle));
    CREATE INDEX IF NOT EXISTS idx_raw_events_lower_project ON raw_events(LOWER(project_handle), id DESC);
    CREATE INDEX IF NOT EXISTS idx_tracked_tweet_artifacts_lower_project ON tracked_tweet_artifacts(LOWER(project_handle), captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_target ON scout_mentions(LOWER(target_handle), posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_scout ON scout_mentions(LOWER(scout_handle), posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_signal_pool_lower_project ON signal_pool(LOWER(project_handle), event_occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_canonical_domain_lower ON projects(LOWER(canonical_root_domain));
    CREATE INDEX IF NOT EXISTS idx_follower_snapshots_lower_project ON follower_snapshots(LOWER(project_handle), captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_lower_domain ON scout_mentions(LOWER(mentioned_domain), posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_project_team_members_lower_person ON project_team_members(LOWER(person_handle));
    CREATE INDEX IF NOT EXISTS idx_project_team_members_lower_project ON project_team_members(LOWER(project_handle));
    CREATE INDEX IF NOT EXISTS idx_project_bio_diffs_lower_handle_time ON project_bio_diffs(LOWER(project_handle), detected_at DESC);
    CREATE INDEX IF NOT EXISTS idx_profile_changes_lower_handle_field ON profile_changes(LOWER(project_handle), field_name, id DESC);
  `);
}
