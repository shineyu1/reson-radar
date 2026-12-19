import type {
  DeepResearchDossier,
  DewateredEndorsements,
  DigestCounts,
  DiscoverDigestMode,
  DiscoverPoolMode,
  DomainVerification,
  EntityLinkItem,
  GameplayGuide,
  MemoryDiffEntry,
  MilestoneItem,
  MonitoringMode,
  OpportunityKind,
  ParticipationGateSummary,
  PoolTier,
  ProfileChangeItem,
  ProjectActivityStatus,
  ProjectCampaignState,
  ProjectMonitoringState,
  ProjectTrackingUpdateItem,
  ProjectTransitionItem,
  RiskCheckRow,
  SecurityAlert,
  SignalCertainty,
  SignalEventItem,
  SmartCircleSummary,
  StructuredCostDisplay,
  UserProjectFeedback,
  UserProjectState,
  VetoBadgeItem,
} from './api';

export interface ProjectLatestSignal {
  id: string;
  title_zh?: string | null;
  title_en?: string | null;
  summary_zh: string;
  summary_en?: string | null;
  occurred_at: string;
  source_url?: string | null;
  certainty?: SignalCertainty;
}

export interface ProjectSummary {
  id: string;
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  website_url?: string | null;
  chain?: string | null;
  sector?: string | null;
  pool_tier: PoolTier;
  opportunity_kind: OpportunityKind;
  grade: 'S' | 'A' | 'B' | 'C' | string;
  signal_score: number;
  one_liner_zh: string;
  one_liner_en?: string | null;
  memory_summary_zh?: string | null;
  reject_reason?: string | null;
  followers_now?: number | null;
  followers_first_seen?: number | null;
  followers_24h_delta?: number | null;
  followers_7d_growth_pct?: number | null;
  follower_sparkline?: number[];
  first_discovered_at?: string | null;
  latest_activity_at?: string | null;
  latest_signal?: ProjectLatestSignal | null;
  next_milestone?: MilestoneItem | null;
  veto_badges?: VetoBadgeItem[];
  participation_gates?: ParticipationGateSummary | null;
  activity_status?: ProjectActivityStatus | null;
  monitoring_mode?: MonitoringMode | null;
  monitoring_state?: ProjectMonitoringState | null;
  security_alert?: SecurityAlert | null;
  domain_verification?: DomainVerification | null;
  smart_circle?: SmartCircleSummary | null;
  vc_badge_zh?: string | null;
  vc_badge_en?: string | null;
  has_official_eco_endorsement?: boolean;
  has_launchpad_endorsement?: boolean;
  cost_tier?: 'free' | 'gas_only' | 'capital' | 'unknown';
  mechanism_tag?: string | null;
  signal_layer?: string;
  pool_reason?: string | null;
  campaign_phase?: string | null;
  cost_display?: StructuredCostDisplay | null;
  just_promoted?: boolean;
  just_rewaked?: boolean;
  has_unread_update?: boolean;
  zombie_warning?: boolean;
  funding_amount_usd?: number | null;
  funding_label_zh?: string;
  lead_investors?: string[];
  entry_play_tag_zh?: string;
  evergreen_score?: number;
  play_category?: string;
  stage_pulse_active?: boolean;
  user_bucket?: 'joined_needs_action' | 'unacted' | 'joined_waiting';
  locked: boolean;
  lock_reason?: string | null;
  unlocks_at?: string | null;
  user_state?: UserProjectState | null;
}

export interface TeamMemberOtherProject {
  handle: string;
  display_name: string;
  grade?: string | null;
  pool_tier?: string | null;
}

export interface TeamMemberItem {
  person_handle: string;
  display_name: string;
  role: string;
  role_label_zh: string;
  role_label_en: string;
  bio?: string | null;
  followers?: number | null;
  confidence?: number | null;
  bidirectional_verified: boolean;
  evidence_url?: string | null;
  other_projects?: TeamMemberOtherProject[];
}

export interface AffiliatedFounderItem {
  handle: string;
  display_name: string;
  followers_count: number;
  role_zh: string;
  x_url: string;
}

export interface ProjectDetail extends ProjectSummary {
  website_url?: string | null;
  github_url?: string | null;
  docs_url?: string | null;
  tg_channel_url?: string | null;
  memory_version?: number;
  gameplay?: GameplayGuide | null;
  milestones?: MilestoneItem[];
  risk_check?: RiskCheckRow | null;
  team_members?: TeamMemberItem[];
  affiliated_founders?: AffiliatedFounderItem[];
  memory_diffs?: MemoryDiffEntry[];
  entity_links?: EntityLinkItem[];
  signal_timeline?: SignalEventItem[];
  verification_evidence?: Array<{
    label_zh: string;
    label_en?: string | null;
    ref: string;
    status: 'verified' | 'warning' | 'unverified';
  }>;
  campaign?: ProjectCampaignState | null;
  transitions?: ProjectTransitionItem[];
  tracking_updates?: ProjectTrackingUpdateItem[];
  updates_since_last_view?: ProjectTransitionItem[];
  profile_changes?: ProfileChangeItem[];
  has_strong_profile_change?: boolean;
  endorsements_dewatered?: DewateredEndorsements | null;
  user_feedback?: UserProjectFeedback | null;
  deep_research?: DeepResearchDossier | null;
}

export interface DiscoverQuery {
  subtab?: 'featured' | 'surging' | 'latest' | 'icm';
  pool?: DiscoverPoolMode;
  digest?: DiscoverDigestMode | null;
  kind?: 'all' | OpportunityKind;
  chain?: string;
  urgent48h?: boolean;
  early1k?: boolean;
  minSmart?: number;
  endorsement?: 'all' | 'vc' | 'funded' | 'launchpad' | 'eco';
  timeframe?: 'all' | '24h' | '3d' | '7d';
  cost?: 'all' | 'free_gas' | 'capital';
  mechanism?: string;
  sort?: 'score' | 'resonance' | 'growth' | 'window' | 'latest' | 'newest' | 'playing_now';
  showSkipped?: boolean;
  q?: string;
  offset?: number;
  limit?: number;
}

export interface DiscoverResponse {
  items: ProjectSummary[];
  total: number;
  has_more?: boolean;
  chains: Array<{ slug: string; name: string; count: number }>;
  counts?: {
    featured: number;
    surging: number;
    latest: number;
    urgent48h: number;
    early1k: number;
    skipped: number;
  };
  digest_counts?: DigestCounts;
}
