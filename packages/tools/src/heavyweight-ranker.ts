/**
 * Wave 17 — Evergreen Heavyweights (`大毛精选`) Eligibility & Zero-Decay Ranker (<240L).
 * Pure, side-effect-free SSOT consumed by `heavyweights-presenter.ts` and Discover Stage Pulse.
 *
 * Design ("动静分离"):
 *   - Strict Pre-TGE + Featured/Tracked + >=1,200 followers + ($2M+ OR verified Tier-1 VC/Incubator) gate
 *   - ZERO `ageDays` decay & ZERO `stallDecay` (hard pedigree & actionable readiness stay evergreen)
 *   - Stage Pulse (+16..20 pts) promotes newly awakened or active-window heavyweights immediately
 */

import { isMajorInfraOrChainHandle } from '@reson/core';

export const HEAVYWEIGHT_PLAY_CATEGORIES = [
  'deposit_points',
  'testnet',
  'role_quest',
  'waitlist',
] as const;
export type HeavyweightPlayCategory = (typeof HEAVYWEIGHT_PLAY_CATEGORIES)[number];

export const HEAVYWEIGHT_FUNDING_TIERS = ['all', 'mega_10m', 'tier1_vc', 'early_under_10m'] as const;
export type HeavyweightFundingTier = (typeof HEAVYWEIGHT_FUNDING_TIERS)[number];

export interface HeavyweightEligibilityInput {
  handle?: string; tokenStatus?: string | null; poolTier?: string | null; grade?: string | null;
  isMajorInfra?: boolean; extraInfraHandles?: ReadonlySet<string>;
  followers?: number | null; currentFollowers?: number | null; firstSeenFollowers?: number | null;
  fundingAmountUsd?: number | null; fundingVerificationStatus?: string | null;
  fundingLabelZh?: string | null; leadInvestors?: ReadonlyArray<string> | string | null;
  text?: string | null;
}

export interface HeavyweightEligibilityResult {
  eligible: boolean; reason: string; effectiveFollowers: number;
  hasDisclosedFunding2M: boolean; hasVerifiedTier1Backing: boolean;
}

export interface EvergreenHeavyweightScoreInput {
  fundingAmountUsd?: number | null; fundingVerificationStatus?: string | null;
  fundingLabelZh?: string | null; leadInvestors?: ReadonlyArray<string> | string | null;
  playCategory?: HeavyweightPlayCategory | string | null; entryPlayTagZh?: string | null; text?: string | null;
  justRewaked7d?: boolean; hasConfirmedActionable48h?: boolean; isUrgent48h?: boolean; hasActiveDatedMilestone?: boolean;
  totalSmartScouts?: number | null;
  /** Accepted for interface symmetry; intentionally ignored (ZERO time decay). */
  effectiveAgeDays?: number | null; ageDays?: number | null;
}

export interface EvergreenHeavyweightScoreResult {
  evergreenScore: number; fundingPedigreePoints: number; entryReadinessPoints: number;
  stagePulsePoints: number; playCategory: HeavyweightPlayCategory; stagePulseActive: boolean;
}

export const HEAVYWEIGHT_MIN_FOLLOWERS = 1_200;
export const HEAVYWEIGHT_MIN_FUNDING_USD = 2_000_000;

const DEPOSIT_POINTS_RE =
  /预存款?|预存|积分|金库|质押|交易(?:积分|累积|挖矿)|生息|稳定币|保证金|\b(?:pre-?deposit|deposit|points?|vault|yield|staking|margin|liquidity|cp\s*points?|genesis\s*points?)\b/i;

const TESTNET_RE =
  /测试网|激励测试|封测|内测|节点交互|\b(?:testnet|devnet|closed\s*beta|alpha\s*test|incentivized\s*test)\b/i;

const ROLE_QUEST_RE =
  /discord\s*身份|创世身份|角色领取|任务|徽章|早期体验|早期交互|钱包体验|\b(?:discord\s*role|og\s*role|quest(?:\s*campaign)?|galxe|zealy|guild|pass|badge)\b/i;

const WAITLIST_RE =
  /waitlist|候补|白名单|白单|排队|抢先体验|预约|申请|\b(?:early\s*access|whitelist|allowlist)\b/i;

const TIER1_INVESTOR_RE =
  /\b(?:a16z|andreessen|paradigm|polychain|coinbase(?:\s*ventures)?|yzi\s*labs|binance\s*labs|multicoin|dragonfly|bain\s*capital|pantera|sequoia|jump(?:\s*crypto)?|founders\s*fund|lightspeed|framework|electric\s*capital|hack\s*vc|tether|aptos|ribbit|haun|placeholder|variant|robot\s*ventures|founders\s*club|hashkey|okx\s*ventures)\b|孵化|领投/i;

const DEPOSIT_OR_TVL_LABEL_RE = /预存款?|锁仓|\b(?:tvl|pre-?deposit|deposits?)\b/i;
const FUNDING_ROUND_LABEL_RE = /融资|轮|领投|参投|投资|孵化|\b(?:raised|funding|round|series|seed|backed|ventures)\b/i;

const NAMED_VC_CATALOG: ReadonlyArray<{ re: RegExp; canonical: string }> = [
  { re: /\byzi\s*labs\b/i, canonical: 'YZi Labs' },
  { re: /\bbinance\s*labs\b/i, canonical: 'Binance Labs' },
  { re: /\ba16z(?:\s*csx)?\b|\bandreessen\b/i, canonical: 'a16z' },
  { re: /\bparadigm\b/i, canonical: 'Paradigm' },
  { re: /\bpolychain\b/i, canonical: 'Polychain' },
  { re: /\bcoinbase\s*ventures\b/i, canonical: 'Coinbase Ventures' },
  { re: /\bmulticoin(?:\s*capital)?\b/i, canonical: 'Multicoin Capital' },
  { re: /\bdragonfly\b/i, canonical: 'Dragonfly' },
  { re: /\bbain\s*capital(?:\s*crypto)?\b/i, canonical: 'Bain Capital Crypto' },
  { re: /\bpantera\b/i, canonical: 'Pantera' },
  { re: /\bsequoia\b/i, canonical: 'Sequoia' },
  { re: /\bjump\s*crypto\b/i, canonical: 'Jump Crypto' },
  { re: /\bframework\b/i, canonical: 'Framework' },
  { re: /\belectric\s*capital\b/i, canonical: 'Electric Capital' },
  { re: /\bhack\s*vc\b/i, canonical: 'Hack VC' },
  { re: /\bhashkey\b/i, canonical: 'HashKey' },
  { re: /\bokx\s*ventures\b/i, canonical: 'OKX Ventures' },
  { re: /\bfounders\s*fund\b/i, canonical: 'Founders Fund' },
  { re: /\blightspeed\b/i, canonical: 'Lightspeed' },
];
const VC_BACKING_VERB_RE = /投资方|参投|领投|投资|背书|支持|孵化|\b(?:backed\s+by|invested\s+by|investors?\s+include|led\s+by|incubated\s+by)\b/i;

export function isDepositOrTvlOnlyLabel(label?: string | null): boolean {
  const s = String(label || '').trim();
  return Boolean(s && DEPOSIT_OR_TVL_LABEL_RE.test(s) && !FUNDING_ROUND_LABEL_RE.test(s));
}

export function sanitizeEffectiveFundingUsd(fundingAmountUsd?: number | null, fundingLabelZh?: string | null): number | null {
  const usd = Number(fundingAmountUsd || 0);
  if (!Number.isFinite(usd) || usd <= 0) return null;
  if (isDepositOrTvlOnlyLabel(fundingLabelZh)) return null;
  return usd;
}

export function inferFundingFromProjectText(text?: string | null): {
  hasTextTier1Vc: boolean;
  inferredInvestors: string[];
  inferredLabelZh: string;
} {
  const body = String(text || '').trim();
  if (!body || !VC_BACKING_VERB_RE.test(body)) {
    return { hasTextTier1Vc: false, inferredInvestors: [], inferredLabelZh: '' };
  }
  const found: string[] = [];
  for (const item of NAMED_VC_CATALOG) {
    if (item.re.test(body) && !found.includes(item.canonical)) {
      found.push(item.canonical);
    }
  }
  if (found.length === 0) {
    return { hasTextTier1Vc: false, inferredInvestors: [], inferredLabelZh: '' };
  }
  const label = found.length === 1 ? `${found[0]} 参投` : `${found.slice(0, 2).join(' + ')} 参投`;
  return { hasTextTier1Vc: true, inferredInvestors: found, inferredLabelZh: label };
}

export function matchesHeavyweightFundingTier(
  tier: HeavyweightFundingTier | string | null | undefined,
  input: {
    fundingAmountUsd?: number | null;
    fundingLabelZh?: string | null;
    leadInvestors?: ReadonlyArray<string> | string | null;
  },
): boolean {
  const norm = String(tier || 'all').trim().toLowerCase();
  if (!norm || norm === 'all') return true;
  const usd = sanitizeEffectiveFundingUsd(input.fundingAmountUsd, input.fundingLabelZh) ?? 0;
  const label = String(input.fundingLabelZh || '').trim();
  const investors = parseLeadInvestors(input.leadInvestors);
  const hasTier1Vc = TIER1_INVESTOR_RE.test(`${label} ${investors.join(' ')}`);
  if (norm === 'mega_10m') return usd >= 10_000_000;
  if (norm === 'tier1_vc') return hasTier1Vc;
  if (norm === 'early_under_10m') return usd > 0 && usd < 10_000_000;
  return true;
}

const PLAY_READINESS_POINTS: Readonly<Record<HeavyweightPlayCategory, number>> = {
  deposit_points: 26,
  testnet: 24,
  role_quest: 20,
  waitlist: 16,
};

function parseLeadInvestors(raw: ReadonlyArray<string> | string | null | undefined): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x || '').trim()).filter(Boolean);
  const str = String(raw || '').trim();
  if (!str) return [];
  if (str.startsWith('[')) {
    try {
      const parsed = JSON.parse(str) as unknown;
      return Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }
  return str.split(/[,，、/|]+/).map((x) => x.trim()).filter(Boolean);
}

function normalizePlayCategory(raw: unknown): HeavyweightPlayCategory | null {
  const s = String(raw || '').trim().toLowerCase();
  return (HEAVYWEIGHT_PLAY_CATEGORIES as readonly string[]).includes(s)
    ? (s as HeavyweightPlayCategory)
    : null;
}

export function classifyHeavyweightPlayCategory(
  text?: string | null,
  entryPlayTag?: string | null,
): HeavyweightPlayCategory {
  const tag = String(entryPlayTag || '').trim();
  const body = String(text || '').trim();
  for (const hay of [tag, `${tag} ${body}`.trim()]) {
    if (!hay) continue;
    if (DEPOSIT_POINTS_RE.test(hay)) return 'deposit_points';
    if (TESTNET_RE.test(hay)) return 'testnet';
    if (ROLE_QUEST_RE.test(hay)) return 'role_quest';
    if (WAITLIST_RE.test(hay)) return 'waitlist';
  }
  return 'waitlist';
}

export function evaluateHeavyweightEligibility(
  input: HeavyweightEligibilityInput = {},
): HeavyweightEligibilityResult {
  const effectiveFollowers = Math.max(
    0,
    Number(input.followers ?? 0) || 0,
    Number(input.currentFollowers ?? 0) || 0,
    Number(input.firstSeenFollowers ?? 0) || 0,
  );
  const label = String(input.fundingLabelZh || '').trim();
  const depositOnly = isDepositOrTvlOnlyLabel(label);
  const fundingUsd = sanitizeEffectiveFundingUsd(input.fundingAmountUsd, label) ?? 0;
  const fundStatus = String(input.fundingVerificationStatus || '').trim().toLowerCase();
  const isVerifiedStatus = fundStatus === 'verified' || fundStatus === 'tier1_backed';
  const hasDisclosedFunding2M = fundingUsd >= HEAVYWEIGHT_MIN_FUNDING_USD;
  const hasAnyVerifiedFunding = fundingUsd > 0 && (hasDisclosedFunding2M || isVerifiedStatus);
  const investors = parseLeadInvestors(input.leadInvestors);
  const textInferred = inferFundingFromProjectText(input.text);
  const hasVerifiedTier1Backing =
    (isVerifiedStatus && ((!depositOnly && Boolean(label)) || investors.length > 0)) ||
    textInferred.hasTextTier1Vc;

  const tokenStatus = String(input.tokenStatus || 'pre_tge').trim().toLowerCase();
  if (tokenStatus !== 'pre_tge') {
    return { eligible: false, reason: 'not_pre_tge', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
  }

  const poolTier = String(input.poolTier || '').trim().toLowerCase();
  const grade = String(input.grade || '').trim().toUpperCase();
  if ((poolTier !== 'featured' && poolTier !== 'tracked') || grade === 'REJECT') {
    return { eligible: false, reason: 'pool_tier_excluded', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
  }

  const majorInfra =
    Boolean(input.isMajorInfra) ||
    (Boolean(input.handle) && isMajorInfraOrChainHandle(String(input.handle), input.extraInfraHandles));
  if (majorInfra) {
    return { eligible: false, reason: 'major_infra_excluded', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
  }

  if (effectiveFollowers < HEAVYWEIGHT_MIN_FOLLOWERS) {
    return { eligible: false, reason: 'followers_below_1200', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
  }

  if (!hasAnyVerifiedFunding && !hasVerifiedTier1Backing) {
    return { eligible: false, reason: 'insufficient_funding_pedigree', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
  }

  return { eligible: true, reason: 'eligible', effectiveFollowers, hasDisclosedFunding2M, hasVerifiedTier1Backing };
}

export function computeEvergreenHeavyweightScore(
  input: EvergreenHeavyweightScoreInput = {},
): EvergreenHeavyweightScoreResult {
  const label = String(input.fundingLabelZh || '').trim();
  const depositOnly = isDepositOrTvlOnlyLabel(label);
  const usd = sanitizeEffectiveFundingUsd(input.fundingAmountUsd, label) ?? 0;
  const fundStatus = String(input.fundingVerificationStatus || '').trim().toLowerCase();
  const investors = parseLeadInvestors(input.leadInvestors);
  const hasTier1Vc = TIER1_INVESTOR_RE.test(`${label} ${investors.join(' ')}`);

  // Pillar 1 (0–52 pts): Funding & Institutional Pedigree
  let fundingPedigreePoints = 0;
  if (usd >= 50_000_000) fundingPedigreePoints = hasTier1Vc ? 52 : 51;
  else if (usd >= 25_000_000) fundingPedigreePoints = hasTier1Vc ? 48 : 46;
  else if (usd >= 10_000_000) fundingPedigreePoints = hasTier1Vc ? 42 : 40;
  else if (usd >= 5_000_000) fundingPedigreePoints = hasTier1Vc ? 37 : 35;
  else if (usd >= 2_000_000) fundingPedigreePoints = hasTier1Vc ? 31 : 29;
  else if (usd >= 1_000_000) fundingPedigreePoints = hasTier1Vc ? 27 : 24;
  else if (usd > 0) fundingPedigreePoints = hasTier1Vc ? 24 : 20;
  else if (
    hasTier1Vc ||
    ((fundStatus === 'verified' || fundStatus === 'tier1_backed') && ((!depositOnly && Boolean(label)) || investors.length > 0))
  ) {
    fundingPedigreePoints = 38;
  }

  // Pillar 2 (0–28 pts): Actionable Entry Readiness
  const playCategory =
    normalizePlayCategory(input.playCategory) ??
    classifyHeavyweightPlayCategory(input.text, input.entryPlayTagZh);
  const entryReadinessPoints = PLAY_READINESS_POINTS[playCategory];

  // Pillar 3 (0–20 pts): Stage Pulse Boost (ZERO ageDays decay & ZERO stallDecay!)
  const stagePulseActive = Boolean(
    input.justRewaked7d ||
      input.hasConfirmedActionable48h ||
      input.isUrgent48h ||
      input.hasActiveDatedMilestone,
  );
  let stagePulsePoints = 0;
  if (stagePulseActive) {
    stagePulsePoints = 16;
    if (input.isUrgent48h) stagePulsePoints += 2;
    if (input.hasConfirmedActionable48h && (input.hasActiveDatedMilestone || input.justRewaked7d)) {
      stagePulsePoints += 2;
    }
    stagePulsePoints = Math.min(20, stagePulsePoints);
  } else {
    const scouts = Math.max(0, Math.floor(Number(input.totalSmartScouts || 0)));
    stagePulsePoints = Math.min(6, Math.floor(scouts * 0.5));
  }

  const evergreenScore = Math.max(
    0,
    Math.min(100, Math.round(fundingPedigreePoints + entryReadinessPoints + stagePulsePoints)),
  );

  return {
    evergreenScore,
    fundingPedigreePoints,
    entryReadinessPoints,
    stagePulsePoints,
    playCategory,
    stagePulseActive,
  };
}
