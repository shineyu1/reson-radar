import type { AlertPrefs, MilestoneItem, PlanTier, ProjectSummary, PushScopeMode } from './api';
import type { DeviceSessionsInfo, PersonalBillingCycle } from './api-wave21';
import type { UserPlayProfile } from './wave20';

export interface OfficialAnchorItem {
  kind: string;
  kind_zh?: string;
  kind_en?: string;
  label: string;
  label_zh?: string;
  label_en?: string;
  value: string;
  href?: string | null;
}

export interface WarRoomChainItem {
  slug: string;
  name: string;
  heat: 'hot' | 'warm' | 'niche' | string;
  patrol_interval_hours: number;
  project_count: number;
  updated_at?: string | null;
  official_anchors?: OfficialAnchorItem[];
}

export interface WarRoomLeaderboardRow {
  rank: number;
  handle: string;
  display_name: string;
  sector: string;
  grade: string;
  score: number;
  edge_summary_zh: string;
  edge_summary_en?: string | null;
  risk_note_zh?: string | null;
  risk_note_en?: string | null;
  locked?: boolean;
}

export interface WarRoomRadarItem {
  id: string;
  layer: 'L1' | 'L2' | 'L3';
  source_name: string;
  source_handle?: string | null;
  summary_zh: string;
  summary_en?: string | null;
  occurred_at: string;
  related_handle?: string | null;
  evidence_url?: string | null;
}

export interface WarRoomDetailResponse {
  chain: WarRoomChainItem;
  sitrep: {
    generated_at?: string | null;
    headline_zh: string;
    headline_en?: string | null;
    summary_zh: string;
    summary_en?: string | null;
    key_signals_zh?: string[];
    key_signals_en?: string[];
  } | null;
  leaderboard: WarRoomLeaderboardRow[];
  radar_feed: WarRoomRadarItem[];
}

export interface CalendarResponse {
  timezone?: string;
  chains: Array<{ slug: string; name: string }>;
  buckets: {
    urgent_48h: MilestoneItem[];
    this_week: MilestoneItem[];
    later: MilestoneItem[];
    ongoing: MilestoneItem[];
    tba: MilestoneItem[];
    recently_ended?: MilestoneItem[];
  };
  total: number;
}

export interface OracleWinItem {
  id: string;
  handle: string;
  display_name: string;
  chain?: string | null;
  first_seen_at: string;
  first_seen_followers?: number | null;
  real_cost_zh: string;
  real_cost_en?: string | null;
  peak_multiple: string;
  verified_at: string;
  notes_zh?: string | null;
  notes_en?: string | null;
  evidence_url?: string | null;
}

export interface OracleAvoidedRiskCase {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  chain_slug?: string | null;
  chain?: string | null;
  risk_reason_zh: string;
  risk_reason_en?: string | null;
  first_seen_at?: string | null;
}

export interface OracleEarlyCaptureProof {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  chain_slug?: string | null;
  chain?: string | null;
  grade: string;
  sub_narrative?: string | null;
  cashtag?: string | null;
  funding_label_zh?: string | null;
  first_seen_at: string;
  first_seen_followers: number;
  current_followers: number;
  smart_scout_count: number;
  growth_multiple: number;
  one_liner_zh: string;
  one_liner_en?: string | null;
}

export interface OracleResponse {
  denominator: {
    total_featured: number;
    verified_wins: number;
    incubating: number;
    risks_avoided: number;
    window_label_zh?: string;
    window_label_en?: string;
    denominator_note_zh?: string;
    denominator_note_en?: string;
  };
  wins: OracleWinItem[];
  avoided_risk_cases?: OracleAvoidedRiskCase[];
  early_capture_proofs?: OracleEarlyCaptureProof[];
  stealth_cases: ProjectSummary[];
  leaderboard: Array<{
    rank: number;
    label_zh: string;
    label_en?: string | null;
    lead_score: number;
    hit_rate_pct: number;
    early_hits?: number;
    sample_count?: number;
    median_followers: number;
    sample_hits: Array<{ handle: string; display_name: string; multiple?: string }>;
  }>;
}

export interface AuthMeResponse {
  authenticated: boolean;
  plan_tier: PlanTier;
  user: {
    id: string;
    email?: string | null;
    tg_username?: string | null;
    x_user_id?: string | null;
    x_username?: string | null;
    x_avatar_url?: string | null;
    display_name?: string | null;
    role: 'user' | 'owner' | 'admin';
    expires_at?: string | null;
  } | null;
  quotas?: {
    max_tracked?: number;
    max_channels?: number;
    max_custom_channels?: number;
    official_tg_allowed?: boolean;
    custom_channels_used?: number;
    curator_card_enabled?: boolean;
  };
  official_tg_bot?: string | null;
  x_oauth_enabled?: boolean;
  access?: {
    has_access: boolean;
    access_reason: string;
    gate_enabled: boolean;
    campaign_enabled: boolean;
    target_x_handle: string;
    target_tweet_url: string;
    retention_days: number;
    retention_days_required: number;
    retention_locked: boolean;
    proof_tweet_url: string;
    revoke_reason: string;
  };
  play_profile?: UserPlayProfile;
  device_sessions?: DeviceSessionsInfo;
}

export interface DeliveryChannel {
  id: string;
  channel_type: 'web' | 'telegram' | 'feishu';
  label: string;
  target_masked: string;
  enabled: boolean;
  watchlist_only: boolean;
  push_scope?: PushScopeMode;
  daily_push_cap?: number;
  today_sent_count?: number;
  quiet_start_hour?: number | null;
  quiet_end_hour?: number | null;
  quiet_hours_start?: string;
  quiet_hours_end?: string;
  timezone?: string;
  bypass_quiet_for_critical?: boolean;
  alert_prefs?: AlertPrefs;
  daily_digest_time?: string;
  last_digest_sent_date?: string;
  last_test_at?: string | null;
  last_test_status?: string | null;
  created_at?: string;
  updated_at?: string;
  managed_by_official_bot?: boolean;
  custom_bot?: boolean;
  chat_id?: string;
  topic_id?: string;
  username?: string;
  has_secret?: boolean;
  has_webhook_url?: boolean;
  webhook_masked?: string;
}

export interface OfficialTelegramBinding {
  user_id?: string;
  channel_id?: string;
  telegram_user_id?: string;
  telegram_chat_id?: string;
  telegram_username?: string;
  quiet_hours_start?: string;
  quiet_hours_end?: string;
  timezone?: string;
  bypass_quiet_for_critical?: boolean;
  alert_prefs?: AlertPrefs;
  daily_digest_time?: string;
  enabled?: boolean;
  tier?: string;
  updated_at?: string;
}

export interface OfficialTelegramStatus {
  bound: boolean;
  bot_username?: string | null;
  binding?: OfficialTelegramBinding | null;
}

/** User-level unified alert-rule defaults, saved even before any channel is bound. */
export interface DeliveryPrefDefaults {
  quiet_hours_start: string;
  quiet_hours_end: string;
  bypass_quiet_for_critical: boolean;
  alert_prefs?: AlertPrefs;
  daily_digest_time: string;
  updated_at?: string;
}

export interface BillingOrder {
  order_id: string;
  trade_id?: string | null;
  plan_tier: 'pro' | 'pro_curator';
  billing_cycle?: PersonalBillingCycle;
  duration_days?: number;
  chain_code: 'usdt.trc20' | 'usdt.bep20' | 'usdc.arbitrum' | 'usdc.base' | 'usdc.solana';
  fiat: 'USD';
  amount_usd: number;
  actual_amount: string;
  token_symbol: string;
  pay_address: string;
  status: 'pending' | 'paid' | 'expired' | 'cancelled';
  expires_at: string;
  created_at: string;
}

export interface AdminOrderRow {
  order_id: string;
  user_email?: string | null;
  plan_tier: string;
  chain_code: string;
  amount_usd: number;
  actual_amount: string;
  status: string;
  created_at: string;
}

export interface SchedulerJobHealth {
  name: string;
  interval_ms: number;
  running: boolean;
  run_count?: number;
  last_run_at?: string | null;
  last_status: 'ok' | 'error' | 'idle';
  last_duration_ms?: number | null;
  last_error?: string | null;
}

export interface AgentTaskRow {
  id: string;
  role: 'chief' | 'analyst' | 'patrol' | string;
  task_type: string;
  target_handle?: string | null;
  chain_slug?: string | null;
  status: 'queued' | 'running' | 'done' | 'failed' | string;
  priority: number;
  steps_used?: number;
  max_steps?: number;
  created_at: string;
  updated_at?: string | null;
  summary?: string | null;
}

export interface AgentIssueRow {
  id: string;
  severity: 'critical' | 'warning' | 'info' | string;
  source_agent: string;
  code: string;
  message: string;
  target_handle?: string | null;
  resolved: boolean;
  created_at: string;
}

export interface AdminErrorCenterResponse {
  items: AgentIssueRow[];
  counts_by_category: Record<string, number>;
  open_count: number;
}

export interface AdminRuntimeStatusResponse {
  overall_status: 'healthy' | 'warning' | 'degraded';
  server: {
    uptime_seconds: number;
    memory_rss_mb: number;
    brain_engine: string;
    soul_verified: boolean;
  };
  scheduler: {
    total: number;
    enabled: number;
    jobs: SchedulerJobHealth[];
  };
  error_center: {
    open_count: number;
    critical_count: number;
    error_count: number;
    warn_count: number;
    counts_by_category: Record<string, number>;
  };
  autonomous_loop: {
    active_dynamic_rules: number;
    scheduled_goals: number;
    completed_goals_24h: number;
    owner_feedback_24h: number;
    signal_pool_held: number;
    signal_pool_pushed: number;
    outbox_sent_24h: number;
  };
}

export interface SkillVersionRow {
  id: string;
  skill_path: string;
  version: number;
  summary: string;
  diff_text: string;
  author_agent: string;
  status: 'active' | 'rolled_back' | 'superseded' | string;
  created_at: string;
}

export * from './admin-rl';
