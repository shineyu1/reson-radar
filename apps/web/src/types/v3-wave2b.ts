/**
 * Reson V3 Wave 2B — Frozen API & UI Contracts.
 * Strictly aligned with `docs/V3-WAVE2A-DELIVERY-REPORT.md` & `docs/PRODUCT_CONSTITUTION_V3.md`.
 */

export type V3DiscoverScope = 'selected' | 'all';

export type V3DiscoverCategory =
  | 'meme_launchpad'
  | 'gamefi'
  | 'btc_eco'
  | 'nft'
  | 'mechanism'
  | 'early_meme';

export type V3DiscoverTopNavId =
  | 'selected'
  | 'all'
  | 'meme_launchpad'
  | 'gamefi'
  | 'btc_eco'
  | 'nft';

export type V3ParticipationAccessStatus = 'public_open' | 'gated' | 'restricted' | 'unknown';
export type V3ParticipationEffortLevel = 'instant' | 'short_term' | 'long_grind' | 'unknown';
export type V3OpportunityFocusTag = 'new_launchpad_open' | 'early_watch' | 'post_tge_archive' | 'routine';

export interface V3ParticipationProfileDto {
  access_status: V3ParticipationAccessStatus;
  access_label_zh: string;
  effort_level: V3ParticipationEffortLevel;
  effort_label_zh: string;
  hard_limits_zh: string;
  opportunity_focus_tag: V3OpportunityFocusTag;
  opportunity_focus_label_zh: string;
}

export type V3LaunchTimingStatus =
  | 'confirmed_pre_launch'
  | 'launch_time_unknown'
  | 'live_open'
  | 'post_tge';

export type V3DiscoverSort =
  | 'recommend'
  | 'first_observed'
  | 'surfaced'
  | 'upcoming'
  | 'recent_update'
  | 'hunters_24h';

export type V3SignalSourceFilter =
  | 'trusted_hunter'
  | 'cross_circle'
  | 'original_post'
  | 'official_site'
  | 'catchup_scout';

export type V3RatingFilter = 'S' | 'A' | 'B';

export type V3RiskFilter =
  | 'twitter_change'
  | 'engagement_anomaly'
  | 'promo_or_same_source'
  | 'clean';

export type V3FirstObservedDays = 1 | 3 | 7 | 14 | 30;

export interface V3DiscoverCountsContract {
  scope_counts: {
    selected: number;
    all: number;
  };
  category_counts: {
    meme_launchpad: number;
    gamefi: number;
    btc_eco: number;
    nft: number;
    mechanism: number;
    early_meme: number;
  };
  stage_counts: {
    confirmed_pre_launch: number;
    launch_time_unknown: number;
    live_open: number;
    post_tge: number;
  };
  access_counts?: {
    public_open: number;
    unknown: number;
    gated_or_restricted: number;
  };
}

export interface V3RiskBadgeDto {
  code: 'twitter_change' | 'engagement_anomaly' | 'promo_or_same_source';
  tone: 'neutral' | 'yellow';
  label_zh: string;
}

export interface V3ActiveCampaignSummaryDto {
  id: string;
  campaign_kind: 'nft' | 'whitelist' | 'points_sprint' | 'testnet_sprint' | 'other' | string;
  title_zh: string;
  status: 'teaser' | 'pending_confirm' | 'upcoming' | 'live' | 'ended' | 'full' | 'cancelled' | string;
  starts_at: string | null;
  ends_at: string | null;
  time_display_zh: string;
  quota_text_zh: string;
  entry_url: string;
  eligibility_zh: string;
  has_funding_badge: boolean;
  original_source_url: string;
}

export interface V3InspectorDiscoveryItem {
  handle: string;
  action: 'follow' | 'original_post' | 'repost' | 'official_site';
  observed_at: string | null;
  evidence_url: string | null;
  is_independent: boolean;
  label_zh: string;
}

export interface V3InspectorDto {
  what_play: {
    one_liner_zh: string;
    threshold_zh: string | null;
    participation_profile?: V3ParticipationProfileDto | null;
  };
  who_first_found: {
    first_hunter_handle: string | null;
    first_action: 'follow' | 'original_post' | 'official_site' | 'unknown';
    first_observed_at: string | null;
    evidence_url: string | null;
    evidence_note_zh: string;
    independent_signal_count: number;
    smart_money_count?: number;
    signal_breakdown_zh?: string | null;
    discovery_channel_label_zh?: string | null;
    propagation_count: number;
    items: V3InspectorDiscoveryItem[];
  };
  when_actionable: {
    timing_status: V3LaunchTimingStatus;
    beijing_time_text_zh: string;
    eligibility_zh: string | null;
    official_entry_url: string | null;
    original_post_url: string | null;
    is_live_confirmed: boolean;
  };
  risk_signals: {
    twitter_change: {
      changed: boolean;
      before_summary_zh: string | null;
      after_summary_zh: string | null;
      display_zh: string | null;
      changed_at: string | null;
    };
    engagement_anomaly: {
      flagged: boolean;
      status: 'normal' | 'yellow_flag' | 'insufficient_data';
      account_age_days: number | null;
      followers_count: number | null;
      observation_window_zh: string;
      evidence_zh: string;
    };
    promo_or_same_source: {
      flagged: boolean;
      kind: 'referral' | 'concentrated_promo' | 'same_source_rt' | null;
      evidence_zh: string | null;
      awaiting_corroboration: boolean;
    };
    verified_fake_blocked: boolean;
  };
}

export interface V3SourceGapItem {
  source: string;
  label_zh: string;
  last_updated_at: string | null;
  reason_zh?: string | null;
}

export interface V3CalendarCampaignDto extends V3ActiveCampaignSummaryDto {
  project_handle: string;
  display_name?: string;
  chain?: string | null;
  grade?: string | null;
  settlement_rule_zh?: string | null;
  previous_starts_at?: string | null;
  reschedule_note_zh?: string | null;
  is_tracked?: boolean;
}

export interface V3InAppAlertItem {
  id: string;
  event_id: string;
  project_handle: string;
  alert_kind: string;
  channel: 'in_app';
  browser_push: boolean;
  telegram_push: boolean;
  event_status: string;
  title_zh: string;
  message_zh: string;
  announced_at: string | null;
  received_at: string | null;
  expected_open_at: string | null;
  entry_url: string;
  original_post_url: string;
  calendar_visible: boolean;
  acked_at: string | null;
  created_at: string;
}

export interface V3InAppAlertListResponse {
  items: V3InAppAlertItem[];
  total: number;
  unread_count: number;
}

export interface V3InAppAlertAckResponse {
  acked: boolean;
  event_id: string | null;
  acked_at: string | null;
}

declare module './api' {
  interface ProjectSummary {
    independent_signal_count?: number;
    smart_money_count?: number;
    signal_breakdown_zh?: string | null;
    discovery_channel_label_zh?: string | null;
    launch_timing_status?: V3LaunchTimingStatus;
    beijing_time_text_zh?: string;
    risk_badges?: V3RiskBadgeDto[];
    active_campaign?: V3ActiveCampaignSummaryDto | null;
    has_funding_badge?: boolean;
    first_observed_at?: string | null;
    surfaced_at?: string | null;
    hunters_24h_count?: number;
    collection_gap_flag?: boolean;
    active_source_gaps?: V3SourceGapItem[];
    chain_tags?: Array<{ slug: string; name: string }>;
    participation_profile?: V3ParticipationProfileDto | null;
  }

  interface ProjectDetail {
    v3_inspector?: V3InspectorDto | null;
    chain_tags?: Array<{ slug: string; name: string }>;
    participation_profile?: V3ParticipationProfileDto | null;
    independent_signal_count?: number;
    smart_money_count?: number;
    signal_breakdown_zh?: string | null;
    discovery_channel_label_zh?: string | null;
    active_campaign?: V3ActiveCampaignSummaryDto | null;
    risk_badges?: V3RiskBadgeDto[];
    launch_timing_status?: V3LaunchTimingStatus;
    beijing_time_text_zh?: string;
    collection_gap_flag?: boolean;
    active_source_gaps?: V3SourceGapItem[];
  }

  interface DiscoverQuery {
    v3Tab?: V3DiscoverScope;
    v3Category?: V3DiscoverCategory | null;
    v3Chains?: string[];
    v3Stages?: V3LaunchTimingStatus[];
    v3Sort?: V3DiscoverSort;
    v3Mechanism?: boolean;
    v3EarlyMeme?: boolean;
    v3HasFunding?: boolean;
    v3SignalSources?: V3SignalSourceFilter[];
    v3Ratings?: V3RatingFilter[];
    v3Risks?: V3RiskFilter[];
    v3FirstObservedDays?: V3FirstObservedDays | null;
    v3Access?: 'public_open' | null;
    v3IncludeUnknown?: boolean;
  }

  interface DiscoverResponse {
    scope_counts?: V3DiscoverCountsContract['scope_counts'];
    category_counts?: V3DiscoverCountsContract['category_counts'];
    stage_counts?: V3DiscoverCountsContract['stage_counts'];
    access_counts?: V3DiscoverCountsContract['access_counts'];
  }

  interface CalendarResponse {
    calendar_campaigns?: V3CalendarCampaignDto[];
  }
}
