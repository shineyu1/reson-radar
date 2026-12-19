/**
 * Types, Default Sub-Sectors, Seed Spotlights (BTC & IMD), and Protocol Auto-Discovery Patterns (`<= 180L`).
 */

export type SpotlightKind = 'chain' | 'protocol_eco';

export interface SubsectorDef {
  id: string;
  label_zh: string;
  label_en: string;
  pattern: string;
}

export interface SpotlightRow {
  slug: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en: string;
  tagline_zh: string;
  tagline_en: string;
  parent_chain_slug: string;
  seed_handles_json: string;
  keywords_json: string;
  subsectors_json: string;
  status: 'active' | 'candidate' | 'archived';
  pinned_order: number;
  auto_discovered: number;
  created_at: string;
  updated_at: string;
}

export interface SpotlightProjectItemDto {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  grade: string;
  pool_tier: string;
  heat_status: 'heating' | 'steady' | 'cooling';
  signal_score: number;
  chain_slug: string;
  subsector_id: string;
  subsector_label_zh: string;
  subsector_label_en: string;
  is_funded: boolean;
  funding_label_zh: string;
  followers_now: number;
  followers_24h_delta: number;
  smart_count: number;
  smart_delta_7d: number;
  smart_circle?: { total_count: number; top_tier_count: number; avatar_urls: string[]; members: Array<{ avatar_url?: string; display_name?: string; role_label_zh?: string; org_or_title?: string; entity_type?: string; tier?: string; handle?: string }> } | null;
  first_seen_at: string;
  one_liner_zh: string;
  one_liner_en: string;
  website_url: string;
  locked: boolean;
  locked_band?: string;
}

export interface SpotlightSummaryDto {
  slug: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en: string;
  tagline_zh: string;
  tagline_en: string;
  parent_chain_slug: string;
  seed_handles: string[];
  keywords: string[];
  status: string;
  pinned_order: number;
  project_count: number;
  new_7d_count: number;
  early_bird_count: number;
  funded_count: number;
  smart_total: number;
  top_apps_preview: Array<{ handle: string | null; display_name: string; avatar_url: string }>;
}

export interface EmergingCandidateDto {
  slug: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en: string;
  parent_chain_slug: string;
  project_count: number;
  new_7d_count: number;
  smart_total: number;
  seed_handles: string[];
  keywords: string[];
  reason_zh: string;
  reason_en: string;
  sample_projects: string[];
}

export const DEFAULT_SUBSECTORS: SubsectorDef[] = [
  { id: 'core', label_zh: '核心与基建', label_en: 'Core & Infra', pattern: 'infra|protocol|core|wallet|bridge|sdk|rpc|node|layer' },
  { id: 'defi', label_zh: 'DeFi 与交易', label_en: 'DeFi & Trading', pattern: 'defi|dex|perp|swap|lend|yield|stable|vault|pool|liquid' },
  { id: 'ai_app', label_zh: 'AI 与应用', label_en: 'AI & Apps', pattern: 'ai|agent|swarm|bot|app|game|social|nft|consumer|market' },
  { id: 'other', label_zh: '生态项目', label_en: 'Ecosystem', pattern: '' },
];

export const SEED_SPOTLIGHTS: Array<Omit<SpotlightRow, 'created_at' | 'updated_at'>> = [
  {
    slug: 'bitcoin',
    kind: 'chain',
    display_name_zh: 'BTC 生态',
    display_name_en: 'Bitcoin Ecosystem',
    tagline_zh: '比特币原生协议（RGB / Alkanes / Ordinals / Runes）与 BTC L2 / BitVM 早期项目全景',
    tagline_en: 'Native Bitcoin protocols (RGB, Alkanes, Ordinals, Runes) & BTC L2 / BitVM early apps',
    parent_chain_slug: 'bitcoin',
    seed_handles_json: JSON.stringify(['laz1m0v', 'unseenordo', 'citrea_xyz', 'babylonlabs_io']),
    keywords_json: JSON.stringify(['bitcoin', 'btc', 'rgb', 'alkanes', 'ordinals', 'runes', 'bitvm', 'citrea', 'babylon', 'fractal', 'lightning', 'satsea']),
    subsectors_json: JSON.stringify([
      { id: 'rgb', label_zh: 'RGB 协议', label_en: 'RGB Protocol', pattern: '\\brgb\\b|rgb\\+\\+|bihelical|bitlight|utxo\\s*seal' },
      { id: 'alkanes', label_zh: 'Alkanes / 新资产协议', label_en: 'Alkanes / Meta-Assets', pattern: 'alkanes?|protorunes|brc-?20|crc-?20|cat20|oyl' },
      { id: 'ordinals_runes', label_zh: 'Ordinals & Runes', label_en: 'Ordinals & Runes', pattern: 'ordinals?|runes?|inscription|铭文|符文|satoshi|unisat|satsea|ord\\.io' },
      { id: 'btc_l2', label_zh: 'BTC L2 · BitVM', label_en: 'BTC L2 & BitVM', pattern: 'bitvm|citrea|babylon|fractal|botanix|merlin|lightning|闪电|rollup|layer\\s*2|\\bl2\\b' },
      { id: 'defi_infra', label_zh: 'BTCFi & 基础设施', label_en: 'BTCFi & Infra', pattern: '' },
    ] satisfies SubsectorDef[]),
    status: 'active',
    pinned_order: 100,
    auto_discovered: 0,
  },
  {
    slug: 'imd',
    kind: 'protocol_eco',
    display_name_zh: 'IMD · identity.md 生态',
    display_name_en: 'IMD (identity.md)',
    tagline_zh: '围绕 @surfcoderepeat 与 identity.md 构建的 AI Agent 蜂群与链上公司衍生子生态',
    tagline_en: 'AI agent swarm & decentralized company micro-ecosystem built around @surfcoderepeat & identity.md',
    parent_chain_slug: 'ethereum',
    seed_handles_json: JSON.stringify(['surfcoderepeat', 'identitymd', 'identityunits', 'frenpet']),
    keywords_json: JSON.stringify(['identity.md', 'surfcoderepeat', 'frenpet', '$imd', 'simd', 'pool4', 'identityunits']),
    subsectors_json: JSON.stringify([
      { id: 'core', label_zh: '母体与核心', label_en: 'Core & Hub', pattern: 'identity\\.md|surfcoderepeat|frenpet|identityunits' },
      { id: 'swarm_agents', label_zh: 'AI Agent 蜂群', label_en: 'AI Swarm', pattern: 'agent|swarm|daemon|labor|inference|ai' },
      { id: 'token_liquidity', label_zh: '代币与 POOL4', label_en: 'Token & Liquidity', pattern: 'pool4|simd|\\$imd|v4|hook|burn|stak|swap' },
      { id: 'apps', label_zh: '生态衍生应用', label_en: 'Swarm Apps', pattern: '' },
    ] satisfies SubsectorDef[]),
    status: 'active',
    pinned_order: 90,
    auto_discovered: 0,
  },
];

export const PROTOCOL_PATTERNS: Array<{
  slug: string; display_name_zh: string; display_name_en: string; parent: string;
  keywords: string[]; seeds: string[]; re: RegExp;
}> = [
  { slug: 'virtuals', display_name_zh: 'Virtuals 生态', display_name_en: 'Virtuals Eco', parent: 'base', keywords: ['virtuals', 'acp', 'virtual protocol'], seeds: ['virtuals_io'], re: /\bvirtuals?\b|virtual\s*protocol/i },
  { slug: 'clanker', display_name_zh: 'Clanker / Farcaster 生态', display_name_en: 'Clanker & Farcaster', parent: 'base', keywords: ['clanker', 'farcaster', 'warpcast'], seeds: ['clanker_world', 'farcaster_xyz'], re: /\bclanker\b|\bfarcaster\b|\bwarpcast\b/i },
  { slug: 'x402', display_name_zh: 'x402 Agent 支付生态', display_name_en: 'x402 Agent Payments', parent: 'base', keywords: ['x402', 'erc-8004', 'agent payment'], seeds: ['coinbasedev'], re: /\bx402\b|erc-?8004|agent\s*payment/i },
  { slug: 'polymarket', display_name_zh: '预测市场衍生生态', display_name_en: 'Prediction Ecosystem', parent: 'polygon', keywords: ['polymarket', 'kalshi', 'prediction market'], seeds: ['polymarket'], re: /\bpolymarket\b|\bkalshi\b|预测市场|prediction\s*market/i },
  { slug: 'bittensor', display_name_zh: 'Bittensor 子网生态', display_name_en: 'Bittensor Subnets', parent: 'bittensor', keywords: ['bittensor', 'tao', 'subnet'], seeds: ['opentensor'], re: /\bbittensor\b|\bsubnet\s*\d+|\btao\b.*subnet/i },
  { slug: 'eigenlayer', display_name_zh: 'EigenLayer AVS 生态', display_name_en: 'EigenLayer AVS', parent: 'ethereum', keywords: ['eigenlayer', 'avs', 'restaking'], seeds: ['eigenlayer'], re: /\beigenlayer\b|\bavs\b|restaking/i },
];
