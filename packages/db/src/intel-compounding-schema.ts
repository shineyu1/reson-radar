/**
 * `intel.db` Smart Accounts, Endorsement Graph, Public TG Channels,
 * Local Compounding Moat tables, Watch State, Health Gate & FTS5 DDL.
 */

import type { DatabaseSync } from 'node:sqlite';

export function initIntelCompoundingAndFtsSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS smart_accounts (
      handle TEXT PRIMARY KEY,
      display_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'probation', 'paused', 'demoted', 'rejected')),
      role TEXT NOT NULL DEFAULT 'scout',
      tier TEXT NOT NULL DEFAULT 'A',
      weight REAL NOT NULL DEFAULT 6.0,
      pinned_immune INTEGER NOT NULL DEFAULT 0,
      entity_type TEXT NOT NULL DEFAULT 'community_hunter',
      ecosystem_slug TEXT NOT NULL DEFAULT '',
      cluster_tag TEXT NOT NULL DEFAULT '',
      staff_role TEXT NOT NULL DEFAULT '',
      slot_type TEXT NOT NULL DEFAULT 'core',
      scout_style TEXT NOT NULL DEFAULT '',
      org_or_title TEXT NOT NULL DEFAULT '',
      background_note TEXT NOT NULL DEFAULT '',
      ecosystems_json TEXT NOT NULL DEFAULT '[]',
      avatar_url TEXT NOT NULL DEFAULT '',
      followers INTEGER NOT NULL DEFAULT 0,
      following_count INTEGER DEFAULT NULL,
      bio TEXT NOT NULL DEFAULT '',
      following_head_json TEXT NOT NULL DEFAULT '[]',
      last_tweet_id TEXT NOT NULL DEFAULT '',
      hit_count INTEGER NOT NULL DEFAULT 0,
      delta_hit_count INTEGER NOT NULL DEFAULT 0,
      noise_count INTEGER NOT NULL DEFAULT 0,
      total_followed INTEGER NOT NULL DEFAULT 0,
      precision_rate REAL NOT NULL DEFAULT 0,
      lead_score REAL NOT NULL DEFAULT 0,
      noise_rate REAL NOT NULL DEFAULT 0,
      endorse_weight REAL NOT NULL DEFAULT 0,
      demoted_at TEXT NOT NULL DEFAULT '',
      demote_reason TEXT NOT NULL DEFAULT '',
      last_scanned_at TEXT NOT NULL DEFAULT '',
      last_tweet_scanned_at TEXT NOT NULL DEFAULT '',
      last_bio_scanned_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS endorsement_edges (
      entity_handle TEXT NOT NULL,
      target_handle TEXT NOT NULL,
      discovery_mode TEXT NOT NULL DEFAULT 'live_delta'
        CHECK(discovery_mode IN ('baseline_sync', 'live_delta')),
      source TEXT NOT NULL DEFAULT 'following_sync',
      source_type TEXT NOT NULL DEFAULT 'twitter_follow',
      cluster_tag TEXT NOT NULL DEFAULT '',
      target_followers_at_seen INTEGER DEFAULT NULL,
      endorse_weight REAL NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      PRIMARY KEY (entity_handle, target_handle)
    );

    CREATE TABLE IF NOT EXISTS public_tg_channels (
      channel_handle TEXT PRIMARY KEY,
      public_url TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '',
      subscribers_label TEXT NOT NULL DEFAULT '',
      ecosystem_coverage_json TEXT NOT NULL DEFAULT '[]',
      language TEXT NOT NULL DEFAULT 'en',
      signal_type TEXT NOT NULL DEFAULT 'official_announcements',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'error')),
      latest_post_at TEXT NOT NULL DEFAULT '',
      last_polled_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS follower_snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      followers INTEGER NOT NULL DEFAULT 0,
      following INTEGER NOT NULL DEFAULT 0,
      tweets_count INTEGER NOT NULL DEFAULT 0,
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tracked_tweet_artifacts (
      tweet_id TEXT PRIMARY KEY,
      project_handle TEXT NOT NULL,
      author_handle TEXT NOT NULL DEFAULT '',
      kind TEXT NOT NULL DEFAULT 'announcement',
      text_excerpt TEXT NOT NULL DEFAULT '',
      extracted_cas_json TEXT NOT NULL DEFAULT '[]',
      extracted_urls_json TEXT NOT NULL DEFAULT '[]',
      captured_at TEXT NOT NULL,
      last_checked_at TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'alive' CHECK(status IN ('alive', 'deleted', 'check_error')),
      detected_deleted_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS profile_changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      field_name TEXT NOT NULL,
      old_val TEXT NOT NULL DEFAULT '',
      new_val TEXT NOT NULL DEFAULT '',
      is_strong INTEGER NOT NULL DEFAULT 0,
      detected_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compounding_source_scores (
      handle TEXT PRIMARY KEY,
      pinned_immune INTEGER NOT NULL DEFAULT 0,
      sample_count INTEGER NOT NULL DEFAULT 0,
      early_hits INTEGER NOT NULL DEFAULT 0,
      wilson_lower_95 REAL NOT NULL DEFAULT 0,
      noise_ratio REAL NOT NULL DEFAULT 0,
      avg_lead_hours REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'active',
      computed_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compounding_shill_clusters (
      cluster_id TEXT PRIMARY KEY,
      member_handles_json TEXT NOT NULL DEFAULT '[]',
      burst_window_minutes INTEGER NOT NULL DEFAULT 30,
      mainstream_overlap_ratio REAL NOT NULL DEFAULT 0,
      sample_projects_json TEXT NOT NULL DEFAULT '[]',
      confidence REAL NOT NULL DEFAULT 0,
      detected_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS compounding_founder_graph (
      founder_key TEXT NOT NULL,
      project_handle TEXT NOT NULL,
      relation_type TEXT NOT NULL,
      evidence_json TEXT NOT NULL DEFAULT '{}',
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (founder_key, project_handle, relation_type)
    );

    CREATE TABLE IF NOT EXISTS compounding_win_lineage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT NOT NULL,
      chain_slug TEXT NOT NULL DEFAULT '',
      sector_narrative TEXT NOT NULL DEFAULT '',
      first_discoverer_handle TEXT NOT NULL DEFAULT '',
      multiplier REAL DEFAULT NULL,
      outcome_label TEXT NOT NULL DEFAULT 'pending',
      lineage_json TEXT NOT NULL DEFAULT '{}',
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_watch_state (
      project_handle TEXT PRIMARY KEY,
      website_url TEXT NOT NULL DEFAULT '',
      last_http_status INTEGER DEFAULT NULL,
      last_semantic_hash TEXT NOT NULL DEFAULT '',
      last_semantic_tokens_json TEXT NOT NULL DEFAULT '[]',
      last_frontend_fingerprint TEXT NOT NULL DEFAULT '',
      last_crawl_status TEXT NOT NULL DEFAULT '',
      docs_url TEXT NOT NULL DEFAULT '',
      docs_semantic_hash TEXT NOT NULL DEFAULT '',
      github_target TEXT NOT NULL DEFAULT '',
      github_etag TEXT NOT NULL DEFAULT '',
      github_last_modified TEXT NOT NULL DEFAULT '',
      github_last_release_tag TEXT NOT NULL DEFAULT '',
      github_last_repo_seen TEXT NOT NULL DEFAULT '',
      github_last_commit_at TEXT NOT NULL DEFAULT '',
      contract_address TEXT NOT NULL DEFAULT '',
      contract_chain TEXT NOT NULL DEFAULT '',
      code_deployed INTEGER NOT NULL DEFAULT 0,
      paused_state INTEGER DEFAULT NULL,
      public_mint_state INTEGER DEFAULT NULL,
      total_supply_gt0 INTEGER NOT NULL DEFAULT 0,
      last_checked_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS source_health_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider TEXT NOT NULL,
      project_handle TEXT NOT NULL DEFAULT '',
      http_status INTEGER NOT NULL DEFAULT 0,
      error_code TEXT NOT NULL DEFAULT '',
      occurred_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_team_members (
      project_handle TEXT NOT NULL,
      person_handle TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      role TEXT NOT NULL DEFAULT 'founder'
        CHECK(role IN ('founder', 'co_founder', 'core_dev', 'operator', 'advisor', 'creator_studio')),
      role_label_zh TEXT NOT NULL DEFAULT '',
      role_label_en TEXT NOT NULL DEFAULT '',
      bio TEXT NOT NULL DEFAULT '',
      followers INTEGER NOT NULL DEFAULT 0,
      confidence INTEGER NOT NULL DEFAULT 50,
      bidirectional_verified INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL DEFAULT 'project_bio',
      evidence_url TEXT NOT NULL DEFAULT '',
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (project_handle, person_handle)
    );

    CREATE TABLE IF NOT EXISTS signal_pool (
      id TEXT PRIMARY KEY,
      dedup_key TEXT NOT NULL UNIQUE,
      project_handle TEXT NOT NULL DEFAULT '',
      source_type TEXT NOT NULL DEFAULT 'tracked_tweet',
      source_url TEXT NOT NULL DEFAULT '',
      author_handle TEXT NOT NULL DEFAULT '',
      certainty TEXT NOT NULL DEFAULT 'uncertain_teaser'
        CHECK(certainty IN ('security_alert', 'confirmed_actionable', 'uncertain_teaser', 'routine_engagement', 'noise')),
      pool_status TEXT NOT NULL DEFAULT 'held_in_pool'
        CHECK(pool_status IN ('held_in_pool', 'pending_retranslate', 'pushed', 'suppressed', 'dismissed')),
      translation_quality TEXT NOT NULL DEFAULT 'pending'
        CHECK(translation_quality IN ('verified_zh', 'fallback_raw', 'pending')),
      title_zh TEXT NOT NULL DEFAULT '',
      title_en TEXT NOT NULL DEFAULT '',
      summary_zh TEXT NOT NULL DEFAULT '',
      summary_en TEXT NOT NULL DEFAULT '',
      raw_text TEXT NOT NULL DEFAULT '',
      parent_context_text TEXT NOT NULL DEFAULT '',
      rule_trace_json TEXT NOT NULL DEFAULT '[]',
      push_reason TEXT NOT NULL DEFAULT '',
      push_policy_version TEXT NOT NULL DEFAULT 'v1',
      action_url TEXT NOT NULL DEFAULT '',
      event_occurred_at TEXT NOT NULL,
      pushed_at TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS intel_fts USING fts5(
      doc_id UNINDEXED,
      doc_type,
      project_handle,
      chain_slug,
      title,
      body,
      tokenize='unicode61'
    );

    CREATE INDEX IF NOT EXISTS idx_projects_pool_grade ON projects(pool_tier, grade, first_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_projects_chain ON projects(chain_slug, pool_tier);
    CREATE INDEX IF NOT EXISTS idx_opportunities_pub ON opportunities(published_at DESC, chain_slug);
    CREATE INDEX IF NOT EXISTS idx_opportunities_project ON opportunities(project_handle, kind);
    CREATE INDEX IF NOT EXISTS idx_milestones_status ON project_milestones(status, starts_at);
    CREATE INDEX IF NOT EXISTS idx_aliases_target ON project_aliases(project_handle);
    CREATE INDEX IF NOT EXISTS idx_entity_links_src ON entity_links(source_handle);
    CREATE INDEX IF NOT EXISTS idx_entity_links_dst ON entity_links(target_handle);
    CREATE INDEX IF NOT EXISTS idx_sitreps_chain ON warroom_sitreps(chain_slug, generated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_tasks_queue ON agent_tasks(status, assigned_role, priority DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_tasks_created_at ON agent_tasks(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_tasks_status_created_at ON agent_tasks(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_issues_open ON agent_issues(status, severity, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_issues_created_at ON agent_issues(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_issues_status_created_at ON agent_issues(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_smart_accounts_status ON smart_accounts(status, ecosystem_slug, cluster_tag);
    CREATE INDEX IF NOT EXISTS idx_edges_target_mode ON endorsement_edges(target_handle, discovery_mode);
    CREATE INDEX IF NOT EXISTS idx_edges_mode_seen ON endorsement_edges(discovery_mode, last_seen_at DESC);
    CREATE INDEX IF NOT EXISTS idx_snapshots_proj ON follower_snapshots(project_handle, captured_at DESC);
    CREATE INDEX IF NOT EXISTS idx_source_health_time ON source_health_events(provider, occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_team_person ON project_team_members(person_handle);
    CREATE INDEX IF NOT EXISTS idx_team_project ON project_team_members(project_handle, confidence DESC);
    CREATE INDEX IF NOT EXISTS idx_signal_pool_project ON signal_pool(project_handle, event_occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_signal_pool_filter ON signal_pool(certainty, pool_status, event_occurred_at DESC);
    CREATE INDEX IF NOT EXISTS idx_signal_pool_time ON signal_pool(event_occurred_at DESC);
  `);
}
