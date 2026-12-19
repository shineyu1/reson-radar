/**
 * Reson V2.1 3-Column Board Contracts (Launchpads Board + Chains Board).
 * Matches backend read-only endpoints:
 *   - GET /api/v1/launchpads/board
 *   - GET /api/v1/chains/board
 */

export type BoardSortKey = 'default' | 'heat' | 'latest';

export type LaunchpadBoardBucket = 'mature_live' | 'upcoming_launch' | 'newly_discovered';

export interface LaunchpadBoardModeEvent {
  mode_name: string;
  summary_zh: string;
  event_stage: 'live' | 'teaser' | string;
  published_at: string;
  source_url: string;
}

export interface LaunchpadBoardMilestone {
  title?: string;
  date?: string;
  event_type?: string;
  label?: string;
}

export interface LaunchpadBoardCardItem {
  handle: string;
  name: string;
  avatar_url: string;
  ecosystem: string;
  grade: string;
  score: number;
  one_liner_zh: string;
  followers: number;
  smart_followers_count: number;
  first_seen_at: string;
  launch_stage: string;
  launchpad_bucket: LaunchpadBoardBucket;
  playing_now_score: number;
  next_milestone: string | LaunchpadBoardMilestone | null;
  latest_mode_event: LaunchpadBoardModeEvent | null;
  website: string;
  is_tracked: boolean;
  is_unread: boolean;
}

export interface LaunchpadBoardChainFacet {
  slug: string;
  label: string;
  count: number;
}

export interface LaunchpadBoardColumns {
  mature_live: LaunchpadBoardCardItem[];
  upcoming_launch: LaunchpadBoardCardItem[];
  newly_discovered: LaunchpadBoardCardItem[];
}

export interface LaunchpadBoardCounts {
  mature_live: number;
  upcoming_launch: number;
  newly_discovered: number;
  total: number;
}

export interface LaunchpadBoardResponse {
  columns: LaunchpadBoardColumns;
  counts: LaunchpadBoardCounts;
  chain_facets: LaunchpadBoardChainFacet[];
  updated_at: string;
}

export interface LaunchpadBoardQuery {
  chain?: string;
  q?: string;
  unread_only?: boolean;
  limit_per_col?: number;
}

export type ChainBoardBucket = 'mature_active' | 'upcoming_mainnet' | 'newly_discovered';
export type ChainBoardType = 'L1' | 'L2' | 'AppChain' | 'Ecosystem' | string;
export type ChainSignalLamp = 'hot' | 'warm' | 'off';

export interface ChainBoardCardItem {
  slug: string;
  display_name: string;
  display_name_zh: string;
  chain_type: ChainBoardType;
  chain_bucket: ChainBoardBucket;
  signal_lamp: ChainSignalLamp;
  ignition_score: number;
  ignition_reason_zh: string;
  active_launchpads_count: number;
  new_launchpads_72h: number;
  new_projects_72h: number;
  tvl_usd: number;
  tvl_change_7d_pct: number | null;
  handle: string;
  avatar_url: string;
  one_liner_zh: string;
  website: string;
  first_seen_at: string;
  filter_query: string;
}

export interface ChainBoardColumns {
  mature_active: ChainBoardCardItem[];
  upcoming_mainnet: ChainBoardCardItem[];
  newly_discovered: ChainBoardCardItem[];
}

export interface ChainBoardCounts {
  mature_active: number;
  upcoming_mainnet: number;
  newly_discovered: number;
  total: number;
}

export interface ChainBoardResponse {
  columns: ChainBoardColumns;
  counts: ChainBoardCounts;
  updated_at: string;
}

export interface ChainBoardQuery {
  q?: string;
  limit_per_col?: number;
}

export interface BoardSafeResult<T> {
  data: T;
  degraded: boolean;
  error: string | null;
}
