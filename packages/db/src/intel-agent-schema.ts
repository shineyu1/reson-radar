/**
 * `intel.db` Wave 7 Autonomous Agent Loop Schema:
 * - `owner_feedback`: owner ratings, instructions, approvals, rollbacks & attribution
 * - `dynamic_signal_rules`: live noise/teaser/actionable patterns & handle mutes
 * - `agent_policies`: runtime key-value policy configuration
 * - `agent_goals`: idempotent, retry-safe proactive/follow-up goal queue
 * - `owner_chat_messages`: Owner <-> Chief conversational thread history
 */

import type { DatabaseSync } from 'node:sqlite';

export const INTEL_AGENT_LOOP_TABLES = [
  'owner_feedback',
  'dynamic_signal_rules',
  'agent_policies',
  'agent_goals',
  'owner_chat_messages',
  'scout_mentions',
  'project_hypotheses',
  'route_reward_snapshots',
  'watch_mandates',
] as const;

export function initIntelAgentLoopSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS owner_feedback (
      id TEXT PRIMARY KEY,
      target_type TEXT NOT NULL
        CHECK(target_type IN ('signal', 'project', 'source', 'chat', 'proposal')),
      target_id TEXT NOT NULL DEFAULT '',
      project_handle TEXT NOT NULL DEFAULT '',
      feedback_kind TEXT NOT NULL
        CHECK(feedback_kind IN ('good', 'noise', 'teaser', 'instruction', 'approve', 'reject', 'rollback')),
      note_text TEXT NOT NULL DEFAULT '',
      attribution_json TEXT NOT NULL DEFAULT '{}',
      applied_action_json TEXT NOT NULL DEFAULT '{}',
      rollback_ref TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'applied'
        CHECK(status IN ('applied', 'rolled_back', 'pending_approval', 'rejected')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS dynamic_signal_rules (
      id TEXT PRIMARY KEY,
      rule_kind TEXT NOT NULL
        CHECK(rule_kind IN ('noise_pattern', 'teaser_pattern', 'actionable_pattern', 'handle_mute')),
      pattern TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      source_feedback_id TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'owner',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_policies (
      key TEXT PRIMARY KEY,
      value_json TEXT NOT NULL DEFAULT '{}',
      updated_by TEXT NOT NULL DEFAULT 'owner',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS agent_goals (
      id TEXT PRIMARY KEY,
      dedup_key TEXT NOT NULL UNIQUE,
      goal_type TEXT NOT NULL
        CHECK(goal_type IN (
          'teaser_followup',
          'retranslate_retry',
          'grade_b_wake',
          'proactive_hunt',
          'outcome_review',
          'owner_request'
        )),
      target_handle TEXT NOT NULL DEFAULT '',
      target_ref_id TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'scheduled'
        CHECK(status IN ('scheduled', 'running', 'completed', 'failed', 'cancelled')),
      priority INTEGER NOT NULL DEFAULT 50,
      attempts INTEGER NOT NULL DEFAULT 0,
      max_attempts INTEGER NOT NULL DEFAULT 3,
      scheduled_for TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      result_json TEXT NOT NULL DEFAULT '{}',
      last_error TEXT NOT NULL DEFAULT '',
      created_by TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS owner_chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      thread_id TEXT NOT NULL DEFAULT 'default',
      role TEXT NOT NULL CHECK(role IN ('owner', 'chief')),
      content TEXT NOT NULL,
      actions_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS scout_mentions (
      id TEXT PRIMARY KEY,
      dedup_key TEXT NOT NULL UNIQUE,
      scout_handle TEXT NOT NULL,
      scout_tier TEXT NOT NULL DEFAULT 'A',
      target_handle TEXT NOT NULL DEFAULT '',
      mentioned_domain TEXT NOT NULL DEFAULT '',
      cashtag TEXT NOT NULL DEFAULT '',
      tweet_id TEXT NOT NULL DEFAULT '',
      tweet_url TEXT NOT NULL DEFAULT '',
      tweet_text TEXT NOT NULL DEFAULT '',
      promo_score INTEGER NOT NULL DEFAULT 0,
      source_type TEXT NOT NULL DEFAULT 'scout_tweet',
      posted_at TEXT NOT NULL,
      captured_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS project_hypotheses (
      id TEXT PRIMARY KEY,
      project_handle TEXT NOT NULL,
      source_route TEXT NOT NULL DEFAULT 'unknown',
      hypothesis_text_zh TEXT NOT NULL DEFAULT '',
      validation_criteria_zh TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'proposed'
        CHECK(status IN ('proposed', 'active', 'validated', 'rejected', 'abandoned')),
      baseline_followers INTEGER NOT NULL DEFAULT 0,
      latest_followers INTEGER NOT NULL DEFAULT 0,
      expected_days INTEGER NOT NULL DEFAULT 14,
      expires_at TEXT NOT NULL,
      reward_score REAL NOT NULL DEFAULT 0,
      outcome_note_zh TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS route_reward_snapshots (
      id TEXT PRIMARY KEY,
      window_days INTEGER NOT NULL,
      snapshot_date TEXT NOT NULL,
      route_key TEXT NOT NULL,
      candidates_discovered INTEGER NOT NULL DEFAULT 0,
      analyst_tasks_consumed INTEGER NOT NULL DEFAULT 0,
      promoted_sa_count INTEGER NOT NULL DEFAULT 0,
      promoted_b_count INTEGER NOT NULL DEFAULT 0,
      rejected_noise_count INTEGER NOT NULL DEFAULT 0,
      owner_good_count INTEGER NOT NULL DEFAULT 0,
      owner_noise_count INTEGER NOT NULL DEFAULT 0,
      verified_wins_count INTEGER NOT NULL DEFAULT 0,
      follower_2x_hits INTEGER NOT NULL DEFAULT 0,
      snr_roi_score REAL NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      UNIQUE(window_days, snapshot_date, route_key)
    );

    CREATE TABLE IF NOT EXISTS watch_mandates (
      id TEXT PRIMARY KEY,
      mandate_kind TEXT NOT NULL DEFAULT 'spinoff_watch'
        CHECK(mandate_kind IN ('spinoff_watch', 'window_watch', 'topic_rescope')),
      target_handle TEXT NOT NULL DEFAULT '',
      chain_slug TEXT NOT NULL DEFAULT '',
      pattern_text TEXT NOT NULL DEFAULT '',
      instruction_zh TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active'
        CHECK(status IN ('active', 'fulfilled', 'expired', 'cancelled')),
      priority INTEGER NOT NULL DEFAULT 90,
      triggered_count INTEGER NOT NULL DEFAULT 0,
      last_triggered_at TEXT DEFAULT NULL,
      expires_at TEXT DEFAULT NULL,
      created_by TEXT NOT NULL DEFAULT 'owner',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_owner_feedback_created ON owner_feedback(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_owner_feedback_target ON owner_feedback(target_type, target_id);
    CREATE INDEX IF NOT EXISTS idx_owner_feedback_handle ON owner_feedback(project_handle, status);
    CREATE INDEX IF NOT EXISTS idx_dynamic_rules_enabled ON dynamic_signal_rules(enabled, rule_kind, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_dynamic_rules_feedback ON dynamic_signal_rules(source_feedback_id);
    CREATE INDEX IF NOT EXISTS idx_agent_goals_due ON agent_goals(status, scheduled_for ASC, priority DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_goals_type ON agent_goals(goal_type, status, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_owner_chat_thread ON owner_chat_messages(thread_id, id DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_target ON scout_mentions(target_handle, posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_domain ON scout_mentions(mentioned_domain, posted_at DESC);
    CREATE INDEX IF NOT EXISTS idx_scout_mentions_scout ON scout_mentions(scout_handle, posted_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_hypotheses_handle_route ON project_hypotheses(project_handle, source_route);
    CREATE INDEX IF NOT EXISTS idx_hypotheses_status_exp ON project_hypotheses(status, expires_at);
    CREATE INDEX IF NOT EXISTS idx_route_reward_win_date ON route_reward_snapshots(window_days, snapshot_date DESC);
    CREATE INDEX IF NOT EXISTS idx_watch_mandates_status ON watch_mandates(status, priority DESC, updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_watch_mandates_target ON watch_mandates(target_handle, status);
    CREATE INDEX IF NOT EXISTS idx_watch_mandates_chain ON watch_mandates(chain_slug, status);
  `);
}
