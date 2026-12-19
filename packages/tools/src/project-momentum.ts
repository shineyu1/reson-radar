/**
 * Unified True Signal Momentum Engine (`@reson/tools`).
 *
 * Replaces legacy retail-follower-growth (`followers_24h_pct`) ranking across:
 *   1. `发现 -> 升温` (`surging` / `hot` subtab & `growth` sort)
 *   2. `全链动态` (`chain-pulse-service` & `chain-deep-radar` active warming counts)
 *
 * Weighting philosophy ("去散户涨粉崇拜 · 回归真信号"):
 *   - Pillar 1 (0–50 pts): Fresh 7d vetted smart-money & insider inflows (who is entering)
 *   - Pillar 2 (0–42 pts): Real 48h actionable updates, dated milestones & cross-circle promotion (what is shipping)
 *   - Pillar 3 (0–8 pts):  Strictly capped logarithmic organic attention tie-breaker (immune to giveaway/bot spikes)
 */

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface ProjectMomentumInput {
  recent7dSmartScouts?: number;
  recent7dInsiderScouts?: number;
  recent72hMentionScouts?: number;
  playingNowScore?: number;
  totalSmartScouts?: number;
  latestSignalMs?: number;
  hasConfirmedActionable48h?: boolean;
  hasActiveDatedMilestone?: boolean;
  isUrgent48h?: boolean;
  justPromoted72h?: boolean;
  justRewaked7d?: boolean;
  signalScore?: number;
  followers24hDelta?: number;
  followers24hPct?: number;
  nowMs?: number;
}

export interface ProjectMomentumResult {
  momentumScore: number;
  isWarming: boolean;
  smartInflowPoints: number;
  actionableProgressPoints: number;
  organicTieBreakerPoints: number;
}

export function evaluateProjectMomentum(input: ProjectMomentumInput = {}): ProjectMomentumResult {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now();
  const recentSmart = Math.max(0, Math.floor(Number(input.recent7dSmartScouts || 0)));
  const recentInsider = Math.min(recentSmart, Math.max(0, Math.floor(Number(input.recent7dInsiderScouts || 0))));
  const recentStandard = Math.max(0, recentSmart - recentInsider);
  const recentMentions = Math.max(0, Math.floor(Number(input.recent72hMentionScouts || 0)));
  const playingNow = Math.max(0, Math.min(100, Number(input.playingNowScore || 0)));
  const totalSmart = Math.max(recentSmart, Math.floor(Number(input.totalSmartScouts || 0)));

  // Pillar 1: Smart-Money Fresh Inflows & Active 72h Scout Discussions (0–50 pts)
  const mentionPts = Math.min(28, recentMentions * 6);
  const freshScoutPts = Math.min(44, recentInsider * 22 + recentStandard * 14 + mentionPts);
  const depthAnchorPts = Math.min(6, Math.floor(totalSmart * 0.6));
  const smartInflowPoints = Math.min(50, freshScoutPts + depthAnchorPts);

  // Pillar 2: Real Business & Actionable Window Progression (0–42 pts)
  const sigMs = Number(input.latestSignalMs || 0);
  const sigAgeMs = sigMs > 0 && nowMs >= sigMs ? nowMs - sigMs : Number.POSITIVE_INFINITY;
  let signalPts = 0;
  if (input.hasConfirmedActionable48h) {
    signalPts = 20;
  } else if (sigAgeMs <= 48 * HOUR_MS) {
    signalPts = 14;
  } else if (sigAgeMs <= 7 * DAY_MS) {
    signalPts = 6;
  }

  const windowPts = input.isUrgent48h ? 16 : input.hasActiveDatedMilestone ? 10 : 0;
  const lifecyclePts = input.justPromoted72h || input.justRewaked7d ? 8 : 0;
  const actionableProgressPoints = Math.min(42, signalPts + windowPts + lifecyclePts);

  // Pillar 3: Capped Organic Attention Tie-Breaker (0–8 pts max, <= 8% of scale)
  const delta = Number(input.followers24hDelta || 0);
  const pct = Number(input.followers24hPct || 0);
  const organicTieBreakerPoints =
    delta > 0
      ? Math.min(
          8,
          Math.round(
            Math.log1p(Math.min(delta, 2000)) * 0.65 +
              Math.min(Math.max(0, pct), 40) * 0.08,
          ),
        )
      : 0;

  const momentumScore = Math.max(
    0,
    Math.min(100, smartInflowPoints + actionableProgressPoints + organicTieBreakerPoints),
  );

  const sigScore = Number(input.signalScore || 0);
  const hasRealCatalyst =
    recentSmart >= 1 ||
    recentMentions >= 2 ||
    playingNow >= 40 ||
    Boolean(input.hasConfirmedActionable48h) ||
    Boolean(input.isUrgent48h) ||
    Boolean(input.hasActiveDatedMilestone) ||
    Boolean(input.justPromoted72h) ||
    Boolean(input.justRewaked7d) ||
    sigAgeMs <= 72 * HOUR_MS;

  const isWarming = hasRealCatalyst || (delta >= 30 && sigScore >= 35);

  return {
    momentumScore,
    isWarming,
    smartInflowPoints,
    actionableProgressPoints,
    organicTieBreakerPoints,
  };
}

export type RecommendCostMode =
  | 'free'
  | 'gas_only'
  | 'fixed_price'
  | 'flexible_capital'
  | 'paid_tba'
  | 'undisclosed';

export interface PostOpenPaidLoopInput {
  costMode?: RecommendCostMode | string;
  text?: string;
  stage?: string;
  mechanismType?: string;
}

export interface RecommendedScoreInput {
  signalScore?: number;
  grade?: string;
  totalSmartScouts?: number;
  institutionalCount?: number;
  recent72hSmartScouts?: number;
  recent72hInsiderScouts?: number;
  recent72hMentionScouts?: number;
  playingNowScore?: number;
  hasConfirmedActionable48h?: boolean;
  isUrgent48h?: boolean;
  hasActiveDatedMilestone?: boolean;
  justPromoted72h?: boolean;
  justRewaked7d?: boolean;
  isVerifiedHeavyweight?: boolean;
  effectiveAgeDays?: number;
  costMode?: RecommendCostMode | string;
  opportunityKind?: string;
  text?: string;
  stage?: string;
  mechanismType?: string;
}

export interface RecommendedScoreResult {
  recommendScore: number;
  baseScore: number;
  inflowScore: number;
  freshnessScore: number;
  evAdjustment: number;
  isPostWavePaidLoop: boolean;
  effectiveAgeDays: number;
}

const PAID_COST_MODES = new Set(['fixed_price', 'flexible_capital', 'paid_tba']);

const PAID_GACHA_OR_WAGERING_RE =
  /拆包|抽卡|开包|开卡包|开盲盒|盲盒抽奖|付费抽奖|赌场|博彩|轮盘|押注|PVP\s*奖池|未命中铸造\s*\$[A-Z]{2,10}|Season\s*[2-9]\s*(?:挖矿|质押)|第[二三四2-9]季.{0,6}(?:挖矿|质押)|\b(?:gacha|pack\s*open|blind\s*box|raffle|wager|betting|casino)\b/i;

/**
 * Pure domain detector (zero hardcoded handles) for paid gacha / pack-opening / wagering /
 * PVP-pot / Season-2+ paid mining loops whose +EV window is front-loaded into Wave 1.
 */
export function detectPostOpenPaidWageringOrGacha(input: PostOpenPaidLoopInput = {}): boolean {
  const mode = String(input.costMode || '').trim().toLowerCase();
  if (!PAID_COST_MODES.has(mode)) return false;
  const hay = [input.text, input.stage, input.mechanismType].filter(Boolean).join(' ');
  return PAID_GACHA_OR_WAGERING_RE.test(hay);
}

/**
 * Global First-Wave Alpha, Retail EV Asymmetry & Time-Decayed Recommendation Engine.
 *
 * Strictly cost-tier neutral (`free` = `gas_only` = `fixed_price` = `flexible_capital` = `paid_tba` = `undisclosed`),
 * zero hardcoded project handles, 36 + 38 + 26 = 100-point scale:
 *   1. Capped Fundamental & Backing Base (0–36 pts): prevents stale high scores from dominating forever.
 *   2. Marginal 72h Smart-Money Inflow & Catalyst (0–38 pts): prioritizes active breakout velocity.
 *   3. First-Wave Freshness & Cooldown Decay (0–26 pts minus stall decay): decays cooled projects smoothly.
 *   4. Post-Wave Consumptive Loop Guard (0 for all normal plays; -24..-30 ONLY for cooled gacha/wagering/Season-2+ fatigue).
 */
export function evaluateRecommendedScore(input: RecommendedScoreInput = {}): RecommendedScoreResult {
  const signalScore = Math.min(100, Math.max(0, Number(input.signalScore || 0)));
  const grade = String(input.grade || '').trim().toUpperCase();
  const recentSmart = Math.max(0, Math.floor(Number(input.recent72hSmartScouts || 0)));
  const recentInsider = Math.min(recentSmart, Math.max(0, Math.floor(Number(input.recent72hInsiderScouts || 0))));
  const recentStandard = Math.max(0, recentSmart - recentInsider);
  const recentMentions = Math.max(0, Math.floor(Number(input.recent72hMentionScouts || 0)));
  const playingNow = Math.max(0, Math.min(100, Number(input.playingNowScore || 0)));
  const totalSmart = Math.max(recentSmart, Math.floor(Number(input.totalSmartScouts || 0)));
  const institutionalCount = Math.max(0, Math.floor(Number(input.institutionalCount || 0)));
  const ageDays = Math.max(0, Number.isFinite(input.effectiveAgeDays) ? Number(input.effectiveAgeDays) : 0);
  const costMode = String(input.costMode || 'undisclosed').trim().toLowerCase();
  const oppKind = String(input.opportunityKind || 'new_project').trim().toLowerCase();
  const isOldProtocol = oppKind === 'old_protocol_play';
  const inflowRatio = totalSmart > 0 ? recentSmart / totalSmart : 0;

  const isPaidGacha = detectPostOpenPaidWageringOrGacha({
    costMode,
    text: input.text,
    stage: input.stage,
    mechanismType: input.mechanismType,
  });
  const isPostWavePaidLoop = isPaidGacha && ageDays > 2 && (recentSmart < 2 || inflowRatio < 0.1);

  // Pillar 1: Fundamental & Real Smart-Money Backing Base (0–42 pts)
  const normSigPts = Math.round(signalScore * 0.19);
  const gradeBonus = grade === 'S' ? 8 : grade === 'A' ? 4 : 0;
  const backingPts = Math.min(
    15,
    Math.round(Math.log2(1 + totalSmart) * 2.8) + Math.min(4, institutionalCount),
  );
  const baseScore = Math.min(42, normSigPts + gradeBonus + backingPts);

  // Pillar 2: Marginal Smart-Money Inflow, 72h Scout Buzz & Fresh Actionable Catalyst (0–38 pts)
  const crowdDamp = totalSmart >= 25 && inflowRatio < 0.08 && recentMentions < 2 ? 0.45 : 1;
  const mentionInflowPts = Math.min(22, Math.round(recentMentions * 3.5 + playingNow * 0.08));
  const rawInflowPts = Math.min(28, Math.round(recentInsider * 7 + recentStandard * 3.5 + mentionInflowPts));
  const inflowPts = Math.round(rawInflowPts * crowdDamp);
  const catalystPts = input.hasConfirmedActionable48h ? (isPostWavePaidLoop ? 2 : 10) : 0;
  const windowPts = isPostWavePaidLoop
    ? 0
    : input.isUrgent48h
      ? 9
      : input.hasActiveDatedMilestone
        ? 4
        : 0;
  const lifecyclePts = !isPostWavePaidLoop && (input.justPromoted72h || input.justRewaked7d) ? 6 : 0;
  const inflowScore = Math.min(38, inflowPts + catalystPts + windowPts + lifecyclePts);

  // Pillar 3: First-Wave Freshness & Cooldown Decay (0–16 pts minus stall/crowd exhaustion)
  let rawFreshness = 0;
  if (ageDays <= 3) {
    rawFreshness = Math.round(16 - ageDays * 1.33);
  } else if (ageDays <= 7) {
    rawFreshness = Math.round(12 - ((ageDays - 3) / 4) * 5);
  } else {
    rawFreshness = Math.round(Math.min(7, 16 * Math.exp(-ageDays / 10)));
  }

  const isHeavyweightReigniting =
    Boolean(input.isVerifiedHeavyweight) &&
    Boolean(input.justRewaked7d || input.hasConfirmedActionable48h || input.isUrgent48h);

  let stallDecay = 0;
  if (
    !isHeavyweightReigniting &&
    totalSmart >= 8 &&
    recentSmart === 0 &&
    recentMentions < 2 &&
    !input.hasConfirmedActionable48h &&
    !input.justPromoted72h &&
    !input.justRewaked7d
  ) {
    stallDecay = Math.min(18, 8 + Math.floor((totalSmart - 8) / 3));
  } else if (!isHeavyweightReigniting && totalSmart >= 25 && recentSmart <= 2 && recentMentions < 2 && inflowRatio < 0.08 && ageDays >= 5) {
    stallDecay = Math.min(14, 6 + Math.floor((totalSmart - 20) / 4));
  }
  const freshnessScore = rawFreshness - stallDecay;

  // Pillar 4: Strictly Cost-Tier Neutral EV & Lifecycle Adjustment
  // Normal capital plays (Pre-deposit, DEX/Perps LP, Launchpad, Staking, Mint, AI/DePIN) get 0 penalty.
  let evAdjustment = 0;
  if (isPostWavePaidLoop) {
    evAdjustment =
      ageDays >= 6 || recentSmart === 0 || (totalSmart >= 20 && inflowRatio < 0.1) ? -30 : -24;
  } else if (isOldProtocol && !input.justRewaked7d) {
    evAdjustment = -6;
  }
  const heavyweightPulseBoost = isHeavyweightReigniting ? 16 : 0;

  let recommendScore = Math.max(
    0,
    Math.min(100, Math.round(baseScore + inflowScore + freshnessScore + evAdjustment + heavyweightPulseBoost)),
  );
  // Prevent 1-2 low-conviction fresh entries from hijacking #1/#2 above multi-scout S/A consensus
  if (totalSmart <= 2 && !input.isVerifiedHeavyweight && grade !== 'S') {
    recommendScore = Math.min(recommendScore, grade === 'B' ? 52 : 62);
  }

  return {
    recommendScore,
    baseScore,
    inflowScore,
    freshnessScore,
    evAdjustment,
    isPostWavePaidLoop,
    effectiveAgeDays: Math.round(ageDays * 10) / 10,
  };
}
