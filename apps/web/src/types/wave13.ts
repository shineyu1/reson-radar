export type CostDisplayMode =
  | 'free'
  | 'gas_only'
  | 'fixed_price'
  | 'flexible_capital'
  | 'paid_tba'
  | 'undisclosed';

export interface StructuredCostDisplay {
  mode: CostDisplayMode;
  badge_zh: string;
  badge_en: string;
  headline_zh: string;
  headline_en: string;
  detail_zh: string;
  detail_en: string;
  unit_price_text: string;
  is_locked_capital: boolean;
}

export interface CampaignMilestoneItem {
  id: string | number;
  stage_key: string;
  stage_name: string;
  milestone_kind: 'dated' | 'condition' | string;
  progress_text: string;
  change_note: string;
  stage_order: number;
  starts_at: string | null;
  ends_at: string | null;
  previous_starts_at?: string | null;
  time_label: string;
  status: string;
  source_url: string;
}

export interface CampaignRecentUpdate {
  id: string;
  occurred_at: string;
  title: string;
  summary: string;
  source_url: string;
  certainty: string;
  is_campaign_update?: boolean;
  is_new: boolean;
}

export interface ProjectCampaignState {
  phase: string;
  summary: string;
  upcoming: CampaignMilestoneItem[];
  ended?: CampaignMilestoneItem[];
  recent_updates: CampaignRecentUpdate[];
}

export interface ProjectTransitionItem {
  id: number | string;
  project_handle: string;
  transition_type: string;
  from_value: string;
  to_value: string;
  reason_zh: string;
  reason_en: string;
  source_ref?: string;
  source_url?: string;
  created_at: string;
}

export interface ProjectTrackingUpdateItem {
  id: string;
  kind: 'milestone_reschedule' | 'stage_unlock' | 'rewake_triggered' | 'push_alert' | 'pool_transition' | string;
  badge_zh: string;
  badge_en: string;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  source_url: string;
  occurred_at: string;
  was_pushed: boolean;
}

export interface ProfileChangeItem {
  id: number | string;
  project_handle?: string;
  field_name: string;
  old_value: string;
  new_value: string;
  is_strong: boolean;
  detected_at: string;
}

export interface DewateredEndorsements {
  total: number;
  s_count: number;
  a_count: number;
  b_count: number;
  insider_count: number;
  watery_filtered_count: number;
  new_7d_count: number;
  summary_zh: string;
  summary_en: string;
}

export type UserProjectFeedbackKind =
  | 'useful'
  | 'useless'
  | 'already_knew'
  | 'ended_sold_out'
  | 'ended_expired'
  | 'ended_rug';

export interface UserProjectFeedback {
  id?: string | number;
  project_handle?: string;
  feedback_kind: UserProjectFeedbackKind;
  note?: string;
  updated_at?: string;
}

export type PushScopeMode = 'watchlist_plus_s' | 'watchlist_only' | 'all';

export interface AlertPrefs {
  tracked_new_stage: boolean;
  tracked_ddl_1h: boolean;
  tracked_rule_change: boolean;
  scam_alert: boolean;
  mainnet_launch_alert?: boolean;
  featured_project_alert?: boolean;
  push_scope?: PushScopeMode;
  daily_push_cap?: number;
}

export interface DigestCounts {
  today_new: number;
  updated: number;
  unread: number;
  observation_count: number;
  parked_count?: number;
  removed_7d_count: number;
}

export type DiscoverPoolMode = 'selected' | 'observation' | 'parked' | 'removed_7d';
export type DiscoverDigestMode = 'today_new' | 'updated' | 'unread';

export interface SmartBackingPublicEntity {
  display_name: string;
  avatar_url?: string | null;
  entity_type: string;
  tier?: string;
  short_intro_zh: string;
  short_intro_en?: string;
  handle?: string | null;
  twitter_url?: string | null;
}

export interface SmartBackingOwnerScout {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  tier?: string;
  entity_type: string;
  short_intro_zh: string;
  short_intro_en?: string;
  twitter_url?: string | null;
}

export interface SmartBackingBreakdown {
  total_count: number;
  private_hunter_count: number;
  public_entities: SmartBackingPublicEntity[];
  owner_scouts?: SmartBackingOwnerScout[] | null;
  grouped_counts?: {
    vc_count: number;
    builder_official_count: number;
    hunter_count: number;
    external_elite_count: number;
  };
  role_counts?: {
    vc_fund: number;
    founder_builder: number;
    chain_official: number;
    launchpad_exchange: number;
    community_hunter: number;
    sensor: number;
  };
}

declare module './api' {
  interface ProjectSummary {
    recommend_score?: number;
    momentum_score?: number;
  }
  interface ProjectDetail {
    smart_backing?: SmartBackingBreakdown | null;
  }
}
