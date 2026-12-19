/**
 * Independent Read-Only Launchpad Monitor Frontend Types (Reson V2.1, item:260).
 * Matches backend contract:
 *   - GET /api/v1/launchpads
 *   - GET /api/v1/launchpads/events
 *   - GET /api/v1/launchpads/:id
 */

export type LaunchpadTier = 'head' | 'standard' | 'emerging';
export type LaunchpadTierFilter = 'all' | LaunchpadTier;

export type LaunchpadHealthStatus = 'ok' | 'degraded' | 'rate_limited' | 'idle';
export type LaunchpadSourceChannel = 'x_official' | 'x_founder' | 'api_probe' | 'github' | 'site_diff';
export type LaunchpadEventStage = 'live' | 'teaser';
export type LaunchpadEventKind =
  | 'new_mode_live'
  | 'new_mode_teaser'
  | 'rule_or_migration'
  | 'probe_diff'
  | 'mainnet_evidence';
export type LaunchpadEventStageFilter = 'all' | LaunchpadEventStage | 'migration';
export type LaunchpadEventsDays = 1 | 7 | 14;
export type LaunchpadMainTab = 'board' | 'events' | 'directory';

export type LaunchpadProbeStatus = 'ok' | 'error' | 'idle' | 'degraded' | 'unsupported';

export interface LaunchpadWatchState {
  health_status: LaunchpadHealthStatus;
  last_x_polled_at: string;
  last_tweet_id: string;
  last_tweet_at: string;
  last_probe_polled_at: string;
  last_error: string;
  updated_at: string;
}

export interface LaunchpadProbeSummary {
  key: string;
  kind: string;
  label: string;
}

export interface LaunchpadProbeDetail {
  key: string;
  kind: string;
  label: string;
  url: string;
  status: LaunchpadProbeStatus | string;
  item_count: number;
  last_checked_at: string;
  last_error: string;
}

export interface LaunchpadEventItem {
  id: string;
  launchpad_id: string;
  launchpad_name: string;
  tier: LaunchpadTier;
  x_handle: string;
  avatar_url?: string;
  website: string;
  chain: string;
  source_channel: LaunchpadSourceChannel;
  event_stage: LaunchpadEventStage;
  event_kind?: LaunchpadEventKind;
  mode_name: string;
  summary_zh: string;
  raw_text?: string;
  source_url: string;
  signal_pool_id: string;
  published_at?: string;
  detected_at: string;
  received_at?: string;
  is_historical_backfill?: boolean;
}

export interface LaunchpadDirectoryItem {
  id: string;
  name: string;
  chains: string[];
  primary_chain: string;
  tier: LaunchpadTier;
  source_kind?: 'watchlist' | 'emerging';
  is_emerging?: boolean;
  grade?: string;
  pool_tier?: string;
  x_handle: string;
  avatar_url?: string;
  founder_handles: string[];
  website: string;
  github_org: string;
  known_modes: string[];
  probes: LaunchpadProbeSummary[];
  sort_order: number;
  watch_state: LaunchpadWatchState;
  latest_event: LaunchpadEventItem | null;
  events_7d_count: number;
  mentions_72h_scouts?: number;
  mentions_24h_scouts?: number;
  follows_72h_scouts?: number;
  playing_now_score?: number;
  playing_now_reason_zh?: string;
  followers_now?: number;
  one_liner_zh?: string;
}

export interface LaunchpadChainFacet {
  slug: string;
  label: string;
  count: number;
  head_count: number;
  events_7d_count: number;
}

export interface LaunchpadSummaryStats {
  total_launchpads: number;
  head_launchpads: number;
  emerging_launchpads_count?: number;
  events_7d_count: number;
  live_7d_count: number;
  teaser_7d_count: number;
}

export interface LaunchpadListResponse {
  summary: LaunchpadSummaryStats;
  chain_facets: LaunchpadChainFacet[];
  emerging_launchpads?: LaunchpadDirectoryItem[];
  items: LaunchpadDirectoryItem[];
}

export interface LaunchpadEventsResponse {
  total: number;
  items: LaunchpadEventItem[];
}

export interface LaunchpadProfileRecord {
  id: string;
  name: string;
  chains: string[];
  primary_chain: string;
  tier: LaunchpadTier;
  x_handle: string;
  avatar_url?: string;
  founder_handles: string[];
  website: string;
  github_org: string;
  known_modes: string[];
  sort_order: number;
}

export interface LaunchpadDetailResponse {
  launchpad: LaunchpadProfileRecord;
  watch_state: LaunchpadWatchState;
  probes: LaunchpadProbeDetail[];
  events: LaunchpadEventItem[];
}

export interface LaunchpadListQuery {
  chain?: string;
  tier?: LaunchpadTierFilter;
  q?: string;
}

export interface LaunchpadEventsQuery {
  chain?: string;
  tier?: LaunchpadTierFilter;
  launchpad_id?: string;
  stage?: LaunchpadEventStageFilter;
  days?: LaunchpadEventsDays;
  limit?: number;
}
