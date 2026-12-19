export * from './domain';
export * from './wave13';
export * from './wave20';
export * from './api-wave19';
export * from './api-wave21';
export * from './inbox-v22';
export * from './reson-v21';
export * from './v3-wave2b';
import type { UserOutcomeVerdict } from './wave20';

export type LangCode = 'zh' | 'en';
export type ThemeMode = 'light' | 'dark';
export type FontScale = 'sm' | 'md' | 'lg';
export type NavTab = 'discover' | 'launchpads' | 'heavyweights' | 'warroom' | 'radar' | 'meme' | 'calendar' | 'oracle' | 'tracking' | 'delivery' | 'roadmap' | 'feedback';

export type PlanTier = 'free' | 'pro' | 'pro_curator' | 'owner';
export type PoolTier = 'observation' | 'featured' | 'tracked' | 'archived' | 'dropped' | 'parked';
export type OpportunityKind = 'new_project' | 'old_protocol_play' | 'fast_alert';
export type ActionStatus = 'watching' | 'joined' | 'claimable' | 'claimed' | 'stopped';
export type VetoBadgeCode = 'kyc_required' | 'geo_restricted' | 'lockup_required' | 'fcfs_limited';

export interface VetoBadgeItem {
  code?: VetoBadgeCode;
  key?: VetoBadgeCode;
  state: 'yes' | 'no' | 'unknown';
  label_zh?: string;
  label_en?: string;
  evidence?: string | null;
}

export type ParticipationGateCode =
  | 'kyc_required'
  | 'geo_restricted'
  | 'lockup_required'
  | 'fcfs_limited'
  | 'invite_required'
  | 'whitelist_required'
  | 'client_required'
  | 'deposit_required'
  | 'staking_required'
  | 'deposit_or_stake'
  | 'capital_required'
  | 'paid_entry'
  | 'gas_only'
  | 'free'
  | 'no_gate';

export interface ParticipationGateItem {
  code: ParticipationGateCode;
  label_zh: string;
  label_en: string;
  tone: 'restrictive' | 'low_friction';
  evidence?: string;
}

export interface ParticipationGateSummary {
  status: 'gated' | 'low_friction' | 'unknown';
  items: ParticipationGateItem[];
  display_zh: string;
  display_en: string;
}

export type ProjectActivityStatusCode = 'open' | 'watching' | 'ended' | 'needs_update' | 'inactive' | 'archived_filtered';

export interface ProjectActivityStatus {
  status: ProjectActivityStatusCode;
  label_zh: string;
  label_en: string;
  expired_deadline_at?: string | null;
  expired_deadline_label_zh?: string | null;
  expired_deadline_label_en?: string | null;
  reason_zh?: string;
  reason_en?: string;
}

export type MonitoringMode =
  | 'tracked_realtime'
  | 'featured_active'
  | 'observation_tiered'
  | 'archived_silent'
  | 'archived_filtered';

export type EmptyFeedReason =
  | 'none'
  | 'observation_low_freq_untracked'
  | 'archived_silent_paused'
  | 'archived_filtered_paused'
  | 'no_recent_tweets';

export interface VitalitySignalsDto {
  tweet_active: boolean;
  follower_growth_active: boolean;
  community_active: boolean;
  last_vitality_at: string | null;
}

export interface ProjectMonitoringState {
  mode: MonitoringMode;
  poll_cadence_days: 3 | 7 | 14 | number | null;
  is_truly_inactive: boolean;
  empty_feed_reason: EmptyFeedReason;
  label_zh: string;
  label_en?: string | null;
  hint_zh: string;
  hint_en?: string | null;
  vitality_signals: VitalitySignalsDto;
}

export interface SecurityAlert {
  active: boolean;
  level: 'critical' | 'warning' | 'none';
  headline_zh?: string | null;
  headline_en?: string | null;
  evidence_url?: string | null;
  reply_locked?: boolean;
  detected_at?: string | null;
}

export interface DomainVerification {
  status: 'verified' | 'unverified' | 'changed_alert' | 'none';
  canonical_root_domain?: string | null;
  current_root_domain?: string | null;
  previous_root_domain?: string | null;
  current_url?: string | null;
  sources?: string[];
  degraded?: boolean;
}

export interface SmartCircleMember {
  avatar_url?: string; display_name?: string; role_label_zh?: string;
  org_or_title?: string; entity_type?: string; tier?: string; handle?: string;
}

export interface SmartCircleSummary {
  total_count: number;
  top_tier_count: number;
  institutional_count?: number;
  circle_labels_zh?: string[];
  circle_labels_en?: string[];
  avatar_urls?: string[];
  members?: SmartCircleMember[];
  signal_count?: number;
  latest_signal_at?: string | null;
  latest_signal_type?: string | null;
}

export interface UserProjectState {
  project_id?: string;
  handle?: string;
  is_tracked: boolean;
  is_skipped: boolean;
  action_status: ActionStatus;
  user_note: string;
  ddl_muted?: boolean;
  has_rule_change_alert?: boolean;
  has_security_alert?: boolean;
  last_viewed_at?: string | null;
  outcome_verdict?: UserOutcomeVerdict;
  outcome_note?: string;
  outcome_updated_at?: string | null;
  updated_at?: string | null;
  version?: number;
}

export type CalendarActionCategory =
  | 'mint_wl'
  | 'airdrop_claim'
  | 'testnet_points'
  | 'mainnet_tge'
  | 'other';

export interface MilestoneItem {
  id: string;
  project_id?: string;
  handle?: string;
  project_name?: string;
  avatar_url?: string | null;
  website_url?: string | null;
  chain?: string | null;
  grade?: string | null;
  stage_name_zh: string;
  stage_name_en?: string | null;
  action_category?: CalendarActionCategory;
  action_label_zh?: string | null;
  action_label_en?: string | null;
  cost_tier?: 'free' | 'gas_only' | 'capital' | 'unknown';
  cost_label_zh?: string | null;
  status: 'ongoing' | 'upcoming' | 'live' | 'ended' | 'tba';
  starts_at?: string | null;
  ends_at?: string | null;
  effective_at?: string | null;
  previous_starts_at?: string | null;
  previous_ends_at?: string | null;
  reschedule_note_zh?: string | null;
  reschedule_note_en?: string | null;
  source_url?: string | null;
  bucket?: 'urgent_48h' | 'this_week' | 'later' | 'ongoing' | 'tba' | 'recently_ended';
  is_tracked?: boolean;
  locked?: boolean;
}

export interface GameplayGuide {
  narrative_zh?: string | null;
  entry_and_cost_zh?: string | null;
  entry_and_cost_en?: string | null;
  hidden_fees_zh?: string | null;
  hidden_fees_en?: string | null;
  steps_zh?: string[];
  steps_en?: string[];
  profit_logic_zh?: string | null;
  profit_logic_en?: string | null;
  risk_warning_zh?: string | null;
  risk_warning_en?: string | null;
  cost_tier?: 'free' | 'gas_only' | 'capital' | 'unknown';
  mechanism_tag?: string | null;
}

export interface RiskCheckRow {
  account_age_days?: number | null;
  aged_rebrand_flag?: boolean;
  rename_count?: number;
  rename_history?: Array<{ from: string; to: string; at?: string }>;
  deleted_artifacts_count?: number;
  bot_shill_risk?: 'low' | 'medium' | 'high' | 'unknown';
  funding_status?: 'verified' | 'self_claimed' | 'unannounced';
  funding_summary_zh?: string | null;
  funding_summary_en?: string | null;
  founder_trace_zh?: string | null;
  founder_trace_en?: string | null;
  contract_risk_flags?: string[];
  bull_points_zh?: string[];
  bull_points_en?: string[];
  bear_points_zh?: string[];
  bear_points_en?: string[];
}

export interface MemoryDiffEntry {
  version: number;
  updated_at: string;
  updated_by?: string;
  summary_zh: string;
  summary_en?: string | null;
  changed_fields?: string[];
  evidence_refs?: string[];
}

export interface EntityLinkItem {
  id: string;
  related_handle: string;
  related_name?: string | null;
  relation_type: string;
  relation_label_zh: string;
  relation_label_en?: string | null;
  confidence?: number;
  risk_flag?: boolean;
  evidence_ref?: string | null;
}

export type SignalCertainty =
  | 'security_alert'
  | 'confirmed_actionable'
  | 'uncertain_teaser'
  | 'routine_engagement'
  | 'noise';

export interface SignalEventItem {
  id: string;
  occurred_at: string;
  sequence_no?: number;
  signal_type_zh: string;
  signal_type_en?: string | null;
  certainty?: SignalCertainty;
  pool_status?: string;
  translation_quality?: string;
  title_zh?: string | null;
  title_en?: string | null;
  summary_zh: string;
  summary_en?: string | null;
  raw_text?: string | null;
  parent_context_text?: string | null;
  push_reason?: string | null;
  evidence_url?: string | null;
  project_handle?: string;
  project_name?: string;
  project_chain?: string;
  project_grade?: string;
  project_one_liner_zh?: string;
  author_handle?: string | null;
  pushed_at?: string | null;
}

export interface SignalPoolQuery {
  certainty?: 'all' | SignalCertainty;
  status?: 'all' | 'held_in_pool' | 'pending_retranslate' | 'pushed' | 'suppressed' | 'dismissed';
  handle?: string;
  limit?: number;
}

export interface SignalPoolCounts {
  total: number;
  security_alert: number;
  confirmed_actionable: number;
  uncertain_teaser: number;
  routine_engagement: number;
  pushed: number;
  held_in_pool: number;
}

export interface SignalPoolResponse {
  items: SignalEventItem[];
  counts: SignalPoolCounts;
  is_pro: boolean;
}

export * from './project';
