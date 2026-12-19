import type { ProjectDetail } from './api';

export type PersonalBillingCycle = 'monthly' | 'quarterly' | 'yearly';
export type DiscoverSectorSlug =
  | 'all'
  | 'meme_launchpad'
  | 'gamefi'
  | 'perp_dex'
  | 'tcg_rwa'
  | 'stable_yield'
  | 'ai_agent'
  | 'prediction'
  | 'infra_chain';
export type SybilSurgeStatus = 'organic' | 'watch' | 'suspected_farm' | 'unknown';
export type MomentumQuadrant = 'hot_now' | 'rising_early' | 'cooling' | 'steady';

export interface PersonalCyclePlanItem {
  cycle: PersonalBillingCycle;
  plan_code: 'pro_personal';
  label_zh: string;
  label_en: string;
  duration_days: number;
  price_usd: number;
  per_month_usd: number;
  discount_badge_zh: string;
  discount_badge_en: string;
}

export interface DeviceSessionsInfo {
  active_count: number;
  max_devices: number;
}

export type DiscoverQuickViewKey = 'meme_launchpad' | 'btc_ecosystem' | 'gamefi';

export interface DiscoverQuickViewCounts {
  meme_launchpad?: number;
  btc_ecosystem?: number;
  gamefi?: number;
}

export interface SectorFacetItem {
  slug: DiscoverSectorSlug;
  label_zh: string;
  label_en: string;
  count: number;
}

export interface MorningBriefSpotlight {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  grade?: string | null;
  followers_now?: number | null;
  followers_24h_pct?: number | null;
  smart_delta_24h?: number | null;
  smart_endorser_count?: number | null;
  metric_label_zh?: string | null;
  metric_label_en?: string | null;
}

export interface PlayingNowTop3Item {
  handle: string;
  display_name: string;
  grade: string;
  pool_tier?: string;
  chain_label?: string;
  playing_now_score: number;
  playing_now_reason_zh: string;
  mention_scouts_72h?: number;
  mention_scouts_24h?: number;
  follow_scouts_72h?: number;
  followers_now?: number;
  one_liner_zh?: string;
}

export interface DiscoverMorningBrief {
  new_24h_count: number;
  s_grade_24h_count: number;
  top_smart_focus: MorningBriefSpotlight | null;
  fastest_organic_riser: MorningBriefSpotlight | null;
  playing_now_top3?: PlayingNowTop3Item[];
}

export interface ProjectBioDiffItem {
  id: number | string;
  field_name: string;
  old_value: string;
  new_value: string;
  summary_zh: string;
  summary_en?: string;
  detected_at: string;
}

export interface SharePreviewDto {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  grade?: string | null;
  chain?: string | null;
  sector_label_zh?: string | null;
  followers_first_seen?: number | null;
  followers_now?: number | null;
  smart_endorser_count: number;
  institutional_count: number;
  locked_for_guest: boolean;
  one_liner_teaser_zh?: string | null;
}

export interface RefreshPulseResponse {
  refreshed: boolean;
  cooldown_remaining_sec: number;
  followers_now?: number | null;
  followers_24h_delta?: number | null;
  sybil_status?: SybilSurgeStatus;
  bio_changed?: boolean;
  detail?: ProjectDetail | null;
}

export interface CalendarSAutoRemindState {
  enabled: boolean;
  is_pro?: boolean;
}

export type TrackingHeatStatus = 'heating' | 'steady' | 'cooling';

export interface GrowthLedgerEntryDto {
  id: string;
  kind: 'profile_change' | 'follower_milestone';
  field_name?: string;
  label_zh: string;
  label_en: string;
  detail_zh: string;
  detail_en: string;
  old_value?: string;
  new_value?: string;
  followers_from?: number;
  followers_to?: number;
  is_strong: boolean;
  occurred_at: string;
}

export interface UpcomingInferredItemDto {
  id: string;
  title_zh: string;
  title_en: string;
  date_label_zh: string;
  date_label_en: string;
  target_at: string | null;
  is_inferred: boolean;
  source_url: string;
  occurred_at: string;
}

export interface ProjectTrackingTelemetryDto {
  followers_now: number;
  followers_24h_delta: number;
  followers_24h_pct: number;
  followers_7d_delta: number;
  followers_7d_pct: number;
  sparkline_7d: number[];
  smart_total: number;
  smart_delta_24h: number;
  smart_delta_7d: number;
  heat_status: TrackingHeatStatus;
  heat_label_zh: string;
  heat_label_en: string;
  heat_reason_zh: string;
  heat_reason_en: string;
  last_checked_at: string | null;
  growth_ledger: GrowthLedgerEntryDto[];
  upcoming_inferred: UpcomingInferredItemDto[];
}

export interface MarkProjectSeenResult {
  ok: boolean;
  skipped_auth?: boolean;
  handle?: string;
  seen_at?: string | null;
  is_seen?: boolean;
}

export interface MarkProjectsSeenBatchResult {
  ok: boolean;
  skipped_auth?: boolean;
  updated: number;
  seen_at: string;
  handles: string[];
}

declare module './api' {
  interface ProjectSummary {
    sector_slug?: DiscoverSectorSlug | 'other' | string;
    sector_label_zh?: string | null;
    sector_label_en?: string | null;
    sybil_status?: SybilSurgeStatus;
    sybil_confidence?: number;
    sybil_reason_zh?: string | null;
    smart_delta_24h?: number;
    smart_delta_7d?: number;
    momentum_quadrant?: MomentumQuadrant;
    heat_status?: TrackingHeatStatus;
    heat_label_zh?: string | null;
    heat_label_en?: string | null;
    last_checked_at?: string | null;
    seen_at?: string | null;
    is_seen?: boolean;
    has_fresh_catalyst?: boolean;
    is_pre_launch?: boolean;
    playing_now_score?: number;
    playing_now_reason_zh?: string;
    mention_scouts_72h?: number;
  }
  interface ProjectDetail {
    bio_diffs?: ProjectBioDiffItem[];
    tracking_telemetry?: ProjectTrackingTelemetryDto | null;
  }
  interface DiscoverQuery {
    sector?: DiscoverSectorSlug;
    quickView?: DiscoverQuickViewKey | null;
    excludeSybil?: boolean;
    unreadOnly?: boolean;
    preLaunchOnly?: boolean;
  }
  interface DiscoverResponse {
    morning_brief?: DiscoverMorningBrief | null;
    sector_facets?: SectorFacetItem[];
    quick_view_counts?: DiscoverQuickViewCounts;
    unread_count?: number;
  }
}
