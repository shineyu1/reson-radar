/**
 * Single Source of Truth (SSOT) constants for AlphaRadar.
 * Zero hardcoded 3-chain cap: chains are dynamically configured via intel.db `chain_rosters`.
 */

export const FREE_LOCK_HOURS = 48;
export const FREE_OPEN_HOURS = 72;

export const POOL_TIERS = [
  'observation',
  'featured',
  'tracked',
  'archived',
  'dropped',
  'parked',
] as const;
export type PoolTier = (typeof POOL_TIERS)[number];

export const PROJECT_GRADES = ['S', 'A', 'B', 'REJECT', 'PENDING'] as const;
export type ProjectGrade = (typeof PROJECT_GRADES)[number];

export const OPPORTUNITY_KINDS = [
  'new_project',
  'old_protocol_play',
  'fast_alert',
] as const;
export type OpportunityKind = (typeof OPPORTUNITY_KINDS)[number];

export const MILESTONE_STATUSES = [
  'ongoing',
  'upcoming',
  'live',
  'ended',
  'tba',
] as const;
export type MilestoneStatus = (typeof MILESTONE_STATUSES)[number];

export const USER_ROLES = ['guest', 'member', 'owner'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const PLAN_CODES = ['free', 'pro_personal', 'pro_curator'] as const;
export type PlanCode = (typeof PLAN_CODES)[number];

export const USER_WORK_STATES = [
  'inbox',
  'tracking',
  'participated',
  'claimable',
  'claimed',
  'stopped',
  'skipped',
] as const;
export type UserWorkState = (typeof USER_WORK_STATES)[number];

export const PROGRESS_CAPSULES = [
  'watching',
  'participated',
  'claimable',
  'claimed',
  'stopped',
] as const;
export type ProgressCapsule = (typeof PROGRESS_CAPSULES)[number];

export const AGENT_ROLES = ['chief', 'analyst', 'patrol'] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export const CHAIN_HEAT_TIERS = ['hot', 'warm', 'cold'] as const;
export type ChainHeatTier = (typeof CHAIN_HEAT_TIERS)[number];

export const DEFAULT_CHAIN_PATROL_HOURS: Readonly<Record<ChainHeatTier, number>> = Object.freeze({
  hot: 6,
  warm: 12,
  cold: 24,
});

export const AGENT_STEP_BUDGETS = Object.freeze({
  fast_triage: { maxSteps: 2, timeoutMs: 8_000 },
  analyst_deep: { maxSteps: 8, timeoutMs: 90_000 },
  patrol_cycle: { maxSteps: 12, timeoutMs: 120_000 },
  chief_review: { maxSteps: 8, timeoutMs: 60_000 },
});

export const DELIVERY_LIMITS = Object.freeze({
  projectCooldownMs: 30 * 60 * 1000,
  burstLockMs: 60 * 1000,
  outboxIntervalMs: 15_000,
  outboxBatchLimit: 50,
  studioMaxChannels: 5,
  day27ReceiptDay: 27,
});

export const SOURCE_HEALTH_LIMITS = Object.freeze({
  windowMs: 5 * 60 * 1000,
  unrelated404Threshold: 3,
  degradedBufferHours: 24,
  confirmedGoneHours: 72,
  rpcTimeoutBreakerCount: 3,
  rpcBackoffMs: 5 * 60 * 1000,
});

export const BEPUSDT_CONFIG = Object.freeze({
  fiat: 'USD' as const,
  checkStatusPathPrefix: '/pay/check-status/',
  maxPendingOrdersPerUser: 2,
  orderTtlMinutes: 30,
  chains: [
    { tradeType: 'usdt.trc20', chain: 'tron', asset: 'USDT', label: 'TRC20 USDT' },
    { tradeType: 'usdt.bep20', chain: 'bsc', asset: 'USDT', label: 'BSC BEP20 USDT' },
    { tradeType: 'usdc.arbitrum', chain: 'arbitrum', asset: 'USDC', label: 'Arbitrum USDC' },
    { tradeType: 'usdc.base', chain: 'base', asset: 'USDC', label: 'Base USDC' },
    { tradeType: 'usdc.solana', chain: 'solana', asset: 'USDC', label: 'Solana USDC' },
  ] as const,
});

export interface PinnedSeedDef {
  readonly handle: string;
  readonly role: 'core_hunter';
  readonly tier: 'S' | 'A';
  readonly weight: number;
  readonly note: string;
}

/**
 * Permanently protected core smart accounts (`pinned_immune = 1`).
 * Never auto-demoted or evicted by automated source health audits.
 *
 * Kept empty by default in the open-source release so no private curated accounts
 * are bundled. Self-hosters may register their own core handles here, e.g.:
 *   { handle: 'example_core_hunter', role: 'core_hunter', tier: 'S', weight: 10, note: 'Core signal source' }
 */
export const PINNED_SEEDS: readonly PinnedSeedDef[] = Object.freeze([]);

export const PINNED_SEED_HANDLES: ReadonlySet<string> = new Set(
  PINNED_SEEDS.map((s) => s.handle.toLowerCase()),
);

export const HARD_INFRA_HANDLES: ReadonlySet<string> = new Set([
  'x', 'twitter', 'elonmusk', 'grok', 'cz_binance', 'heyibinance', 'binance', 'binancezh',
  'binancewallet', 'okx', 'okxchinese', 'gate_io', 'bybit_official', 'coinbase',
  'telegram', 'discord', 'opensea', 'magiceden', 'polymarket', 'metamask', 'rabby_io',
  'phantom', 'uniswap', 'pancakeswap', 'toly', 'vitalikbuterin', 'aveai_info', 'dexscreener',
  'dextoolsapp', 'coingecko', 'coinmarketcap', 'defillama', 'etherscan', 'solscan',
  'kobeissiletter', 'therealkiyosaki', 'trump', 'realdonaldtrump',
]);

export const INFRA_HANDLES: ReadonlySet<string> = new Set([
  ...HARD_INFRA_HANDLES,
  'krakenfx', 'hyperliquid', 'hyperevm', 'arbitrum', 'optimism', 'base', 'solana', 'ethereum',
]);

export const IGNORED_DOMAINS: ReadonlySet<string> = new Set([
  'x.com', 'twitter.com', 't.co', 't.me', 'telegram.me', 'discord.gg', 'discord.com',
  'youtube.com', 'youtu.be', 'medium.com', 'mirror.xyz', 'docs.google.com', 'forms.gle',
  'github.com', 'gitbook.io', 'notion.so', 'notion.site', 'opensea.io', 'magiceden.io',
  'dexscreener.com', 'ave.ai', 'etherscan.io', 'bscscan.com', 'solscan.io', 'basescan.org',
  'binance.com', 'okx.com', 'gate.io', 'bybit.com', 'coinmarketcap.com', 'coingecko.com',
  'defillama.com', 'polymarket.com',
]);

export const FORBIDDEN_FAKE_BOT_USERNAMES: ReadonlySet<string> = new Set([
  'alpharadaralertbot',
  'testbot',
  'fakebot',
  'placeholderbot',
  'examplebot',
]);

export interface BilingualText {
  zh: string;
  en: string;
}

export interface EvidenceRef {
  sourceType:
    | 'tweet'
    | 'website'
    | 'github'
    | 'contract'
    | 'tg_channel'
    | 'docs'
    | 'funding'
    | 'profile'
    | 'endorsement'
    | 'tool_result';
  url?: string;
  refId: string;
  capturedAt: string;
  excerpt?: string;
  toolOk: true;
}
