import type { OfficialAnchorItem, WarRoomDetailResponse } from './domain';
import type { ChainMainnetReadiness, ChainReadinessSummary } from './mainnet-readiness';

export * from './mainnet-readiness';

export type ChainPulseFeedKind = 'official_signal' | 'smart_money' | 'funding_or_dev';

export type EcosystemCategoryId =
  | 'dex_trading'
  | 'lending_stable'
  | 'launchpad_meme'
  | 'rwa_stocks'
  | 'gaming_nft'
  | 'ai_compute'
  | 'infra_bridge'
  | 'tools_community';

export type EcosystemRole =
  | 'core_infra'
  | 'pre_tge_gem'
  | 'live_token'
  | 'observation_newcomer';

export type ChainStage = 'testnet' | 'early_mainnet' | 'mainnet';
export type ChainGroup = 'emerging' | 'major';

export interface ChainPassport {
  slug: string;
  chain_id: number | null;
  stage: ChainStage;
  group: ChainGroup;
  native_gas: string;
  rpc_url: string;
  bridge_url: string;
  explorer_url: string;
  faucet_url: string;
  website_url: string;
  official_x: string;
  tagline_zh: string;
  tagline_en: string;
}

export interface ChainOverviewPreviewApp {
  display_name: string;
  avatar_url: string;
  handle: string | null;
}

export interface EcosystemAppItem {
  id: string;
  handle: string | null;
  display_name: string;
  avatar_url: string;
  website_url: string;
  category: EcosystemCategoryId;
  role: EcosystemRole;
  is_native: boolean;
  grade: string;
  signal_score: number;
  followers_count: number;
  followers_24h_pct: number;
  smart_count: number;
  tvl_usd: number | null;
  tvl_change_7d: number | null;
  token_symbol: string;
  one_liner_zh: string;
  one_liner_en: string;
  risk_note_zh: string;
  latest_signal_zh: string;
  latest_signal_at: string;
  source: 'intel' | 'defillama' | 'merged';
  locked: boolean;
  volume_24h?: number | null;
  fees_24h?: number | null;
  sparkline_7d?: number[];
  fresh_change_zh?: string;
  fresh_change_kind?: 'website' | 'bio' | null;
  has_rename_flag?: boolean;
}

export type SmartMoneyCircleKind = 'vc_institution' | 'protocol_core' | 'top_hunter';

export interface SmartMoneyFollowedProject {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  chain_slug: string;
  grade: string;
  followers_count: number;
  first_seen_at: string;
  locked?: boolean;
}

export interface SmartMoneyScoutItem {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  tier: string;
  scout_power_score: number;
  scout_style: string;
  org_or_title: string;
  hit_count: number;
  precision_rate: number;
  circle_kind: SmartMoneyCircleKind;
  followed_count: number;
  active_chains?: string[];
  followed_projects: SmartMoneyFollowedProject[];
  locked: boolean;
}

export interface ChainOnchainFlowMetrics {
  dex_volume_24h: number | null;
  dex_volume_7d: number | null;
  dex_change_1d: number | null;
  fees_24h: number | null;
  wallets_count: number | null;
  wallets_kind: 'daa' | 'total_wallets' | null;
  tx_24h: number | null;
  tvl_change_7d: number | null;
  wallets_sparkline: number[];
}

export interface SectorHeatItem {
  category: EcosystemCategoryId;
  app_count: number;
  tvl_usd: number;
  volume_24h: number;
  fees_24h: number;
  capital_share_pct: number;
  pre_tge_count: number;
  smart_total: number;
  early_share_pct: number;
  top_protocols: string[];
}

export interface HotProjectItem {
  id: string;
  handle: string | null;
  display_name: string;
  avatar_url: string;
  category: EcosystemCategoryId;
  role: EcosystemRole;
  website_url: string;
  hot_kind: 'onchain' | 'smart_money';
  hot_reason_zh: string;
  hot_reason_en: string;
  metric_primary: string;
  metric_delta_pct: number | null;
  sparkline_7d: number[];
  locked: boolean;
}

export interface ChainSmartMoneyMigration {
  smart_inflow_7d: number;
  active_scouts_count: number;
  scouts: SmartMoneyScoutItem[];
}

export interface GlobalResonantProjectItem {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  chain_slug: string;
  chain_name: string;
  grade: string;
  sector_category: EcosystemCategoryId;
  followers_count: number;
  followers_24h_pct: number;
  one_liner_zh: string;
  one_liner_en: string;
  sparkline_7d: number[];
  smart_count: number;
  recent_7d_count?: number;
  circle_counts?: { vc: number; core: number; hunter: number };
  scouts: SmartMoneyScoutItem[];
  website_url: string;
  locked: boolean;
}

export interface GlobalSmartMoneyRadarResponse {
  top_migration_chains: Array<{
    slug: string;
    name: string;
    smart_inflow_7d: number;
    top_scouts: SmartMoneyScoutItem[];
  }>;
  hot_resonant_projects: GlobalResonantProjectItem[];
  top_scouts_feed: SmartMoneyScoutItem[];
}

export interface EcosystemPersonItem {
  handle: string;
  display_name: string;
  avatar_url: string;
  role_label_zh: string;
  project_handle?: string;
}

export interface EcosystemPeople {
  l1: string[];
  l2: string[];
  l3: string[];
  l3_count: number;
  l1_items: EcosystemPersonItem[];
  l2_items: EcosystemPersonItem[];
  l3_items: EcosystemPersonItem[];
}

export interface ChainOnchainPulseSnapshot {
  stage_kind: 'launch_eve' | 'mainnet_live';
  stage_label_zh: string;
  tvl_usd: number | null;
  tvl_label: string;
  tvl_change_7d_pct: number | null;
  tx_24h: number | null;
  tx_24h_label: string;
  tx_change_7d_pct: number | null;
  total_wallets: number | null;
  wallets_label: string;
  latest_block: number | null;
  ignition_score: number;
  ignition_tier: 'igniting' | 'warming' | 'steady';
  ignition_label_zh: string;
  ignition_reason_zh: string;
  popular_trend_zh: string;
  updated_at: string;
}

export interface ChainInsiderPublicAccount {
  handle: string;
  display_name: string;
  role_label_zh: string;
  project_handle?: string;
}

export interface ChainInsiderSummary {
  l1_official_count: number;
  l2_protocol_count: number;
  l2_founder_ops_count: number;
  l3_hunter_count: number;
  public_official_and_founders: ChainInsiderPublicAccount[];
}

export interface ChainPulseSidebarItem {
  slug: string;
  name: string;
  heat_tier: string;
  curated_count: number;
  sa_count: number;
  surging_24h_count: number;
  live_signals_count: number;
  upcoming_milestones_count: number;
  smart_endorsements_count: number;
  tvl_usd: number | null;
  tvl_label: string;
  is_focus_warzone?: boolean;
  stage_kind?: 'launch_eve' | 'mainnet_live';
  stage_label_zh?: string;
  onchain_pulse?: ChainOnchainPulseSnapshot;
  ecosystem_total_count?: number;
  core_infra_count?: number;
  chain_group?: ChainGroup;
  stage?: ChainStage;
  tagline_zh?: string;
  tagline_en?: string;
  top_apps_preview?: ChainOverviewPreviewApp[];
  tvl_change_7d?: number | null;
  dex_volume_24h?: number | null;
  dex_change_1d?: number | null;
  fees_24h?: number | null;
  wallets_count?: number | null;
  wallets_kind?: 'daa' | 'total_wallets' | null;
  tx_24h?: number | null;
  smart_inflow_7d?: number;
  top_scouts?: SmartMoneyScoutItem[];
  top_sector?: EcosystemCategoryId | null;
  wallets_sparkline?: number[];
  mainnet_readiness?: ChainReadinessSummary;
}

export interface ChainPulseFeedItem {
  id: string;
  kind: ChainPulseFeedKind;
  chain_slug: string;
  chain_name: string;
  project_handle: string | null;
  display_name: string;
  title_zh: string;
  summary_zh: string;
  source_url: string;
  source_tag_zh?: string;
  occurred_at: string;
  locked: boolean;
}

export interface ChainPulseMilestoneItem {
  id: number;
  project_handle: string | null;
  display_name: string;
  chain_slug: string;
  stage_name_zh: string;
  time_label_zh: string;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  entry_url: string;
  locked: boolean;
}

export interface ChainPulseProjectCard {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  grade: string;
  signal_score: number;
  sector: string;
  followers_count: number;
  followers_24h_pct: number;
  smart_count: number;
  one_liner_zh: string;
  one_liner_en: string;
  gameplay_hint_zh: string;
  risk_note_zh: string;
  website_url: string;
  locked: boolean;
}

export interface AllChainsOverviewResponse {
  chains: ChainPulseSidebarItem[];
  focus_chains?: ChainPulseSidebarItem[];
  top_surging_chains: ChainPulseSidebarItem[];
  top_smart_money_chains: ChainPulseSidebarItem[];
  global_hot_feed: ChainPulseFeedItem[];
}

export interface SingleChainPulseResponse {
  chain: { slug: string; name: string; heat_tier: string; tvl_usd: number | null; tvl_label: string; official_anchors: Record<string, string> };
  metrics: { sa_count: number; curated_count: number; surging_24h_count: number; upcoming_milestones_count: number; smart_endorsements_count: number; live_signals_count: number; tvl_usd: number | null; tvl_label: string };
  chain_passport?: ChainPassport;
  ecosystem_directory?: EcosystemAppItem[];
  ecosystem_people?: EcosystemPeople;
  live_feed: ChainPulseFeedItem[];
  upcoming_milestones: ChainPulseMilestoneItem[];
  projects_matrix: ChainPulseProjectCard[];
  onchain_pulse?: ChainOnchainPulseSnapshot;
  insider_summary?: ChainInsiderSummary;
  onchain_flow?: ChainOnchainFlowMetrics;
  sector_heat?: SectorHeatItem[];
  hot_projects_top5?: HotProjectItem[];
  smart_money_migration?: ChainSmartMoneyMigration;
  mainnet_readiness?: ChainMainnetReadiness;
  launch_alert_subscribed?: boolean;
}

export interface ChainPulseBriefing {
  stageLineZh: string;
  opportunityLineZh: string;
  riskLineZh: string;
  cleanBulletsZh: string[];
}

export interface ChainTgChannelItem {
  channel_username: string;
  title: string;
  member_count: number | null;
  url: string | null;
  last_message_at?: string | null;
}

export interface WarRoomPulseDetailPayload {
  detail: WarRoomDetailResponse;
  pulse: SingleChainPulseResponse | null;
  briefing: ChainPulseBriefing | null;
  official_anchors: OfficialAnchorItem[];
  tg_channels: ChainTgChannelItem[];
}
