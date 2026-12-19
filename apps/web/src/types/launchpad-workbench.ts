/**
 * Unified Launchpad 30-Second Overview & Workbench Frontend Types (`<= 160L`).
 */

export type LaunchpadWorkbenchTab = 'overview' | 'upcoming' | 'new' | 'open' | 'mature' | 'tracked';
export type LaunchpadReadFilter = 'all' | 'unread' | 'seen';
export type LaunchpadDaysFilter = 'all' | '1' | '7' | '14';

export interface LaunchpadReadinessDto {
  identity_status: 'verified' | 'unverified' | 'conflict';
  waitlist_status: 'open' | 'closed' | 'none' | 'unknown';
  testnet_status: 'active' | 'ended' | 'none' | 'unknown';
  public_open_status:
    | 'public_open'
    | 'announced_date'
    | 'announced_window'
    | 'waitlist_only'
    | 'testnet_only'
    | 'not_open'
    | 'unknown';
  public_create_status: 'verified_open' | 'not_open' | 'unknown';
  first_public_token_status: 'verified' | 'first_observed' | 'unknown';
  platform_token_status: 'live' | 'pre_tge' | 'none' | 'unknown';
  is_public_open_confirmed: boolean;
  is_mature_evidenced?: boolean;
  open_time_group: 'exact_time' | 'window_clue' | 'waitlist_only' | 'overdue_pending' | 'unknown';
  exact_open_at: string | null;
  exact_open_ms: number | null;
  first_open_at?: string | null;
  imminent_clue_zh: string | null;
  readiness_summary_zh: string;
  deployment_readiness?: Array<{
    chain: string;
    public_open_status: 'public_open' | 'unknown';
    public_create_status: 'verified_open' | 'unknown';
    first_public_token_status: 'verified' | 'first_observed' | 'unknown';
    evidence_ids: string[];
  }>;
  open_evidence_refs?: string[];
}

export interface LaunchpadRecentChangeDto {
  kind: string;
  label_zh: string;
  source_channel: string;
  occurred_at: string;
  received_at: string;
}

export interface LaunchpadWorkbenchItemDto {
  id: string;
  canonical_id: string;
  name: string;
  x_handle: string;
  avatar_url: string;
  website: string;
  chains: string[];
  primary_chain: string;
  tier: 'head' | 'standard' | 'emerging';
  grade: string;
  pool_tier: string;
  match_status: string;
  aliases: string[];
  deployments: Array<{ chain: string; status: string; website?: string }>;
  one_liner_zh: string;
  first_recorded_at: string;
  last_material_change_at: string;
  is_historical_backfill: boolean;
  readiness: LaunchpadReadinessDto;
  recent_changes: LaunchpadRecentChangeDto[];
  latest_event: {
    id: string;
    mode_name: string;
    summary_zh: string;
    event_stage: string;
    event_kind: string;
    source_channel: string;
    published_at: string;
    received_at: string;
    source_url: string;
  } | null;
  events_7d_count: number;
  mentions_72h_scouts: number;
  follows_72h_scouts: number;
  playing_now_score: number;
  monitoring: {
    tier: string;
    health_status: string;
    last_success_at: string;
    rate_limit_until: string;
    last_error?: string;
    is_stale: boolean;
    core_status: 'confirmed' | 'nominated' | 'standard' | 'rejected';
    core_reason_zh: string;
  };
  is_tracked: boolean;
  is_unread: boolean;
  recommendation_evidence_zh: string[];
}

export interface LaunchpadWorkbenchResponse {
  summary: {
    total_unified: number;
    new_24h_count: number;
    upcoming_confirmed_count: number;
    mature_events_7d_count: number;
    tracked_changes_count: number;
    patrol_health: {
      status: 'ok' | 'rate_limited' | 'degraded' | 'stale';
      last_success_at: string;
      rate_limited_count: number;
      degraded_count: number;
      stale_count: number;
      is_realtime: boolean;
    };
  };
  recommended: LaunchpadWorkbenchItemDto[];
  overview_sections?: {
    upcoming_preview: LaunchpadWorkbenchItemDto[];
    overdue_preview?: LaunchpadWorkbenchItemDto[];
    new_preview: LaunchpadWorkbenchItemDto[];
    mature_changes_preview: LaunchpadWorkbenchItemDto[];
  };
  tab_counts: Record<LaunchpadWorkbenchTab, number>;
  chain_facets: Array<{ slug: string; label: string; count: number }>;
  upcoming_groups: {
    exact_time_count: number;
    window_clue_count: number;
    waitlist_only_count?: number;
    overdue_pending_count: number;
    unknown_count: number;
  };
  new_groups?: {
    fresh_count: number;
    backfill_count: number;
  };
  pagination: {
    page: number;
    page_size: number;
    total: number;
    total_pages: number;
  };
  items: LaunchpadWorkbenchItemDto[];
  updated_at: string;
}

export interface LaunchpadEvidenceNodeDto {
  id: string;
  node_type: string;
  label_zh: string;
  occurred_at: string;
  received_at: string;
  source_channel: string;
  source_url: string;
  summary_zh: string;
  is_historical_backfill: boolean;
  is_unknown?: boolean;
}

export interface LaunchpadUnifiedDetailResponse {
  launchpad: {
    id: string;
    canonical_id: string;
    name: string;
    chains: string[];
    primary_chain: string;
    tier: string;
    match_status: string;
    aliases: string[];
    domains: string[];
    deployments: Array<{ chain: string; status: string; website?: string }>;
    x_handle: string;
    avatar_url: string;
    founder_handles: string[];
    website: string;
    github_org: string;
    known_modes: string[];
    one_liner_zh: string;
    first_recorded_at: string;
  };
  readiness: LaunchpadReadinessDto;
  watch_state: {
    health_status: string;
    monitoring_tier: string;
    last_x_polled_at: string;
    last_success_at: string;
    rate_limit_until: string;
    is_stale: boolean;
    last_probe_polled_at: string;
    last_error: string;
    updated_at: string;
  };
  core_nomination: {
    canonical_id: string;
    status: string;
    nomination_reason_code: string;
    nomination_reason_zh: string;
    confirmed_by: string;
    confirmed_at: string;
  };
  is_tracked: boolean;
  is_unread: boolean;
  notification_policy: {
    active_push_enabled: boolean;
    channels_note_zh: string;
  };
  probes: Array<{
    key: string;
    kind: string;
    label: string;
    url: string;
    status: string;
    item_count: number;
    last_checked_at: string;
    last_error: string;
  }>;
  probe_history: Array<{
    probe_key?: string;
    received_at?: string;
    snapshot_hash?: string;
    item_count?: number;
    kind?: string;
    added?: string[];
    unlocked?: string[];
  }>;
  events: Array<{
    id: string;
    mode_name: string;
    summary_zh: string;
    event_stage: string;
    event_kind: string;
    source_channel: string;
    published_at: string;
    received_at: string;
    source_url: string;
    is_historical_backfill?: boolean;
  }>;
  evidence_timeline: LaunchpadEvidenceNodeDto[];
}
