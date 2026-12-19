/**
 * Reson V2.1/V3 — Emerging-Chain Opportunity Seeds, Types & Slug Normalizer (`<= 100` lines).
 */

export interface OpportunityChainSeed {
  slug: string;
  displayName: string;
  displayNameZh: string;
  officialHandles: readonly string[];
  aliases: readonly string[];
}

export const OPPORTUNITY_CHAIN_SEEDS: ReadonlyArray<OpportunityChainSeed> = Object.freeze([
  { slug: 'elysium', displayName: 'Elysium', displayNameZh: 'Elysium', officialHandles: ['enter_elysium'], aliases: ['elysium', 'elysium-kinetiq'] },
  { slug: 'starknet', displayName: 'Starknet', displayNameZh: 'Starknet', officialHandles: ['starknet', 'starkneteco'], aliases: ['starknet', 'strk'] },
  { slug: 'robinhood', displayName: 'Robinhood Chain', displayNameZh: 'Robinhood 链', officialHandles: ['robinhoodcrypto', 'robinhoodapp'], aliases: ['robinhood', 'robinhood-chain', 'robinhood chain'] },
  { slug: 'arc', displayName: 'Arc', displayNameZh: 'Arc', officialHandles: ['arc'], aliases: ['arc', 'arc-network', 'arc network'] },
  { slug: 'xlayer', displayName: 'X Layer', displayNameZh: 'X Layer', officialHandles: ['xlayerofficial', 'okx'], aliases: ['xlayer', 'x-layer', 'x layer'] },
  { slug: 'rise', displayName: 'RISE', displayNameZh: 'RISE', officialHandles: ['risechain', 'rise_chain'], aliases: ['rise', 'risechain', 'rise-chain'] },
  { slug: 'giwa', displayName: 'GIWA', displayNameZh: 'GIWA', officialHandles: ['giwa_by_upbit'], aliases: ['giwa'] },
  { slug: 'zero', displayName: 'Zero', displayNameZh: 'Zero', officialHandles: ['layerzero_core'], aliases: ['zero', 'zero-chain'] },
  { slug: 'monad', displayName: 'Monad', displayNameZh: 'Monad', officialHandles: ['monad', 'monad_xyz'], aliases: ['monad'] },
  { slug: 'megaeth', displayName: 'MegaETH', displayNameZh: 'MegaETH', officialHandles: ['megaeth_labs', 'megaeth'], aliases: ['megaeth'] },
  { slug: 'hyperevm', displayName: 'HyperEVM', displayNameZh: 'HyperEVM', officialHandles: ['hyperliquidx'], aliases: ['hyperevm', 'hyperliquid'] },
  { slug: 'abstract', displayName: 'Abstract', displayNameZh: 'Abstract', officialHandles: ['abstractchain'], aliases: ['abstract'] },
]);

export interface ChainOnchainPulseOverride {
  tvlUsd?: number | null;
  tvlChange7dPct?: number | null;
  feeShare7dPct?: number | null;
  fees24hUsd?: number | null;
}

export interface ChainRecentLaunchpadItem {
  handle: string;
  display_name: string;
  is_pre_launch: boolean;
}

export interface ChainOpportunityItem {
  slug: string;
  display_name: string;
  display_name_zh: string;
  heat_tier: 'hot' | 'warm' | 'cold';
  signal_lamp: 'hot' | 'warm' | 'off';
  is_heating: boolean;
  has_mainnet_teaser: boolean;
  ignition_score: number;
  ignition_tier: 'igniting' | 'warming' | 'steady';
  ignition_reason_zh: string;
  tvl_usd: number | null;
  tvl_change_7d_pct: number | null;
  active_launchpads_count: number;
  new_launchpads_72h: number;
  new_projects_72h: number;
  recent_launchpads_7d: ChainRecentLaunchpadItem[];
  catalysts_7d: string[];
  filter_query: string;
  mainnet_announcement_url: string | null;
  expected_mainnet_at: string | null;
  expected_mainnet_text_zh: string | null;
  window_label_zh: string;
  new_projects_count: number;
  new_launchpads_count: number;
  summary_zh: string;
  filter_projects_query: string;
  filter_launchpads_query: string;
  updated_at: string;
}

const NON_REAL_CHAIN_SLUGS: ReadonlySet<string> = new Set([
  'unannounced', 'unknown', 'multichain', 'multi-chain', 'general', 'other',
  'tbd', 'chain-agnostic', 'chainagnostic', 'none', 'na', 'pending',
  'hoodi', 'sepolia', 'holesky', 'goerli', 'devnet', 'testnet',
  'ethereum-hoodi', 'ethereum-sepolia', 'ethereum-holesky', 'giwa-sepolia',
]);

const NON_REAL_CHAIN_LABEL_RE =
  /^(?:unannounced|unknown|multichain|multi[\s_-]?chain|general|other|tbd|chain[\s_-]?agnostic|待公布|多链|通用|未知|待定)$/i;

const TESTNET_CHAIN_RE =
  /(?:^|[\s(_-])(?:hoodi|sepolia|holesky|goerli|devnet|testnet)(?:$|[\s)_-])|测试网/i;

export function isNonRealPlaceholderChain(raw?: string | null): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return true;
  if (NON_REAL_CHAIN_LABEL_RE.test(trimmed) || TESTNET_CHAIN_RE.test(trimmed)) return true;
  const slug = trimmed.toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '');
  return !slug || NON_REAL_CHAIN_SLUGS.has(slug);
}

export function normalizeOpportunityChainSlug(raw: string): string {
  if (isNonRealPlaceholderChain(raw)) return '';
  const s = String(raw || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '');
  if (!s || NON_REAL_CHAIN_SLUGS.has(s)) return '';
  if (s === 'x-layer') return 'xlayer';
  if (s === 'robinhood-chain') return 'robinhood';
  if (s === 'elysium-kinetiq') return 'elysium';
  if (s === 'rise-chain' || s === 'risechain') return 'rise';
  return s;
}
