/**
 * Module M1 Pure Engine — Discovery Signal Tiering & Scout Quality Stratification.
 * Side-effect-free, zero DB/IO coupling, and strictly aggregate user-facing summaries
 * (NEVER exposes individual scout handles in summary strings).
 */

import { STRONG_BIO_RE } from './signal-rules-patterns.js';
import {
  SATIRICAL_OR_RETAIL_BIO_RE,
  type ScoutHygieneTier,
  type ScoutRoleAxis,
} from './scout-power-profile.js';

export type ScoutQualityClass = 'insider' | 'standard' | 'watery';
export type DiscoverySignalLayer = 'L1_resonance' | 'L2_watch_seed' | 'L3_low_signal';

export interface ScoutQualityInput {
  tier?: string;
  entityType?: string;
  pinnedImmune?: boolean;
  noiseRatio?: number;
  sampleCount?: number;
  followingCount?: number;
  bio?: string;
  orgOrTitle?: string;
}

export interface ScoutQualityResult {
  quality: ScoutQualityClass;
  weightMultiplier: number;
  reasonZh: string;
}

export interface Web3BioCluesResult {
  strong: boolean;
  matchedSignals: string[];
}

export interface DiscoverySignalTierInput {
  scouts: Array<ScoutQualityInput & { isRecent7d?: boolean }>;
  targetFollowers?: number;
  bio?: string;
  website?: string;
}

export interface DiscoverySignalTierResult {
  signalLayer: DiscoverySignalLayer;
  priority: number;
  insiderCount: number;
  standardCount: number;
  wateryCount: number;
  nonWateryCount: number;
  new7dCount: number;
  hasStrongWeb3Bio: boolean;
  matchedBioSignals: string[];
  summaryZh: string;
  summaryEn: string;
}

const INSIDER_ENTITY_TYPES: ReadonlySet<string> = new Set([
  'vc_fund',
  'chain_official',
  'launchpad_exchange',
  'founder_builder',
]);

const TOP_VC_CLUE_RE =
  /\b(a16z|paradigm|coinbase\s+ventures|polychain|dragonfly|alliance(?:\s+dao)?|sequoia|multicoin|pantera|binance\s+labs|yzilabs|yzi\s+labs|okx\s+ventures|framework(?:\s+ventures)?|electric\s+capital|hack\s+vc|founders\s+fund|ribbit\s+capital|lightspeed|galaxy\s+ventures|animoca|wintermute|jump\s+crypto|hashkey)\b/gi;

const WEB3_BUILDER_CLUE_RE =
  /\b(dex|perps?|options|l2|rollup|zk(?:evm|vm)?|defi|protocol|chain|mainnet|testnet|wallet|rgb|bitcoin|solana|base|ethereum|exchange|launchpad|infrastructure|building\s+on|built\s+on|on-?chain|orderbook|clob|amm|restaking|stablecoin|rwa)\b/gi;

export function classifyScoutQuality(input: ScoutQualityInput = {}): ScoutQualityResult {
  const tier = String(input.tier || '').trim().toUpperCase();
  const entityType = String(input.entityType || '').trim().toLowerCase();
  const noiseRatio = Number.isFinite(Number(input.noiseRatio)) ? Number(input.noiseRatio) : 0;
  const sampleCount = Number.isFinite(Number(input.sampleCount)) ? Number(input.sampleCount) : 0;
  const followingCount = Number.isFinite(Number(input.followingCount)) ? Number(input.followingCount) : 0;

  const hasParodyBio = SATIRICAL_OR_RETAIL_BIO_RE.test(`${input.orgOrTitle || ''} ${input.bio || ''}`);
  const isInsiderRole = INSIDER_ENTITY_TYPES.has(entityType) && !hasParodyBio;

  if ((input.pinnedImmune || isInsiderRole) && followingCount > 7500) {
    return { quality: 'watery', weightMultiplier: 0.35, reasonZh: '超泛关注水号信源' };
  }
  if (input.pinnedImmune) {
    return { quality: 'insider', weightMultiplier: 1.5, reasonZh: '核心锁定高权信源' };
  }
  if (isInsiderRole) {
    return { quality: 'insider', weightMultiplier: 1.5, reasonZh: '机构/官方/核心建设者信源' };
  }
  if (tier === 'S' && noiseRatio < 0.45) {
    return { quality: 'insider', weightMultiplier: 1.5, reasonZh: 'S 级低噪核心信源' };
  }

  if (sampleCount >= 8 && noiseRatio >= 0.55) {
    return { quality: 'watery', weightMultiplier: 0.35, reasonZh: '高噪水号信源' };
  }
  if (followingCount >= 2500) {
    return { quality: 'watery', weightMultiplier: 0.35, reasonZh: '泛关注水号信源' };
  }

  return { quality: 'standard', weightMultiplier: 1.0, reasonZh: '常规观察信源' };
}

export function hasStrongWeb3BioClues(bio: string, website?: string): Web3BioCluesResult {
  const combined = [String(bio || '').trim(), String(website || '').trim()].filter(Boolean).join(' ');
  if (!combined) return { strong: false, matchedSignals: [] };

  const signals: string[] = [];
  const seen = new Set<string>();
  const add = (tag: string) => {
    const clean = tag.toLowerCase().replace(/\s+/g, ' ').trim();
    if (!clean || seen.has(clean) || signals.length >= 10) return;
    seen.add(clean);
    signals.push(clean);
  };

  for (const m of combined.matchAll(TOP_VC_CLUE_RE)) {
    if (m[1]) add(`vc:${m[1]}`);
  }
  for (const m of combined.matchAll(WEB3_BUILDER_CLUE_RE)) {
    if (m[1]) add(`web3:${m[1]}`);
  }
  if (STRONG_BIO_RE.test(combined)) {
    add('bio:action_clue');
  }

  return { strong: signals.length > 0, matchedSignals: signals };
}

export function computeDiscoverySignalTier(input: DiscoverySignalTierInput): DiscoverySignalTierResult {
  const scouts = Array.isArray(input?.scouts) ? input.scouts : [];
  let insiderCount = 0;
  let standardCount = 0;
  let wateryCount = 0;
  let new7dCount = 0;

  for (const s of scouts) {
    const cls = classifyScoutQuality(s);
    if (cls.quality === 'insider') insiderCount++;
    else if (cls.quality === 'watery') wateryCount++;
    else standardCount++;
    if (cls.quality !== 'watery' && s.isRecent7d) new7dCount++;
  }

  const nonWateryCount = insiderCount + standardCount;
  new7dCount = Math.min(nonWateryCount, new7dCount);
  const bioClues = hasStrongWeb3BioClues(input?.bio || '', input?.website);
  const followersKnown = input?.targetFollowers !== undefined && Number.isFinite(Number(input.targetFollowers));
  const isEarlyFollowers = followersKnown && Number(input.targetFollowers) < 5000;

  let signalLayer: DiscoverySignalLayer = 'L3_low_signal';
  let priority = 35;

  if (nonWateryCount >= 2 || (insiderCount >= 1 && bioClues.strong) || insiderCount >= 2) {
    signalLayer = 'L1_resonance';
    priority = 92;
  } else if (insiderCount >= 1 || (nonWateryCount >= 1 && (isEarlyFollowers || bioClues.strong))) {
    signalLayer = 'L2_watch_seed';
    priority = 76;
  }

  const recentSuffixZh = new7dCount > 0 ? `（近 7 日新增 ${new7dCount} 位）` : '';
  const recentSuffixEn = new7dCount > 0 ? ` (${new7dCount} new in 7d)` : '';
  const bioZh = bioClues.strong ? '，且简介命中强 Web3/机构线索' : '';
  const bioEn = bioClues.strong ? ' with strong Web3/institutional bio clues' : '';

  let summaryZh: string;
  let summaryEn: string;
  if (signalLayer === 'L1_resonance') {
    summaryZh = `高置信共振信号：${nonWateryCount} 位有效信源（含 ${insiderCount} 位核心高权）共同关注${recentSuffixZh}${bioZh}。`;
    summaryEn = `High-conviction resonance: ${nonWateryCount} vetted scouts (${insiderCount} insider) aligned${recentSuffixEn}${bioEn}.`;
  } else if (signalLayer === 'L2_watch_seed') {
    summaryZh = `早期观察种子：${nonWateryCount} 位有效信源（含 ${insiderCount} 位核心高权）关注${recentSuffixZh}${bioZh}，建议持续追踪。`;
    summaryEn = `Early watch seed: ${nonWateryCount} vetted scouts (${insiderCount} insider) tracking${recentSuffixEn}${bioEn}.`;
  } else {
    summaryZh = wateryCount > 0
      ? `低信噪比线索：仅 ${wateryCount} 位泛关注/高噪信源触发，暂无核心圈层共振。`
      : '弱发现信号：暂未形成有效高权信源共振。';
    summaryEn = wateryCount > 0
      ? `Low-SNR lead: triggered only by ${wateryCount} watery/high-noise scouts without core resonance.`
      : 'Weak discovery signal: no vetted scout resonance yet.';
  }

  return {
    signalLayer,
    priority,
    insiderCount,
    standardCount,
    wateryCount,
    nonWateryCount,
    new7dCount,
    hasStrongWeb3Bio: bioClues.strong,
    matchedBioSignals: bioClues.matchedSignals,
    summaryZh,
    summaryEn,
  };
}

// ── Pod 1 Cross-Circle Resonance Engine (3-Stage Routing + Echo-Chamber Decay) ──

export type CrossCircleRouteTier = 'parked_seed' | 'observation' | 'featured_fast_track';

export interface CrossCircleScoutSignal {
  powerScore: number;
  roleAxis: ScoutRoleAxis | string;
  socialCircle: string;
  hygieneTier?: ScoutHygieneTier | string;
  chainTags?: ReadonlyArray<string>;
  isRecent7d?: boolean;
}

export interface CrossCircleResonanceInput {
  scouts: ReadonlyArray<CrossCircleScoutSignal>;
  targetFollowers?: number | null;
  targetChainSlug?: string;
}

export interface CrossCircleResonanceResult {
  resonanceScore: number;
  routeTier: CrossCircleRouteTier;
  poolTier: 'parked' | 'observation';
  signalLayer: DiscoverySignalLayer;
  priority: number;
  distinctCircles: number;
  crossRoleCombo: boolean;
  crossEcoBreakout: boolean;
  wateryCappedPoints: number;
  consensusSummaryZh: string;
  consensusSummaryEn: string;
}

const HUNTER_ROLES = new Set(['roaming_hunter', 'launchpad_scout']);
const INSTITUTIONAL_BUILDER_ROLES = new Set(['vc_angel', 'founder_builder', 'eco_official']);
const CIRCLE_DECAY = [1.0, 0.5, 0.25] as const;

export function computeCrossCircleResonance(
  input: CrossCircleResonanceInput,
): CrossCircleResonanceResult {
  const scouts = Array.isArray(input?.scouts) ? input.scouts : [];
  const byCircle = new Map<string, number[]>();
  let wateryCount = 0;

  const qualifiedCircles = new Set<string>();
  const specificChains = new Set<string>();
  let hasQualifiedHunter = false;
  let hasQualifiedInstBuilder = false;

  for (const s of scouts) {
    const score = Math.max(0, Math.min(100, Number(s.powerScore || 0) || 0));
    const hygiene = String(s.hygieneTier || 'normal').trim().toLowerCase();
    if (hygiene === 'watery') {
      wateryCount += 1;
      continue;
    }
    const circle = String(s.socialCircle || 'en_ct_alpha').trim().toLowerCase() || 'en_ct_alpha';
    const list = byCircle.get(circle) ?? [];
    list.push(score);
    byCircle.set(circle, list);

    if (score >= 30) {
      qualifiedCircles.add(circle);
      const role = String(s.roleAxis || '').trim().toLowerCase();
      if (HUNTER_ROLES.has(role)) hasQualifiedHunter = true;
      if (INSTITUTIONAL_BUILDER_ROLES.has(role)) hasQualifiedInstBuilder = true;
      for (const ct of s.chainTags || []) {
        const cleanCt = String(ct || '').trim().toLowerCase();
        if (cleanCt && cleanCt !== 'all_chain_roamer') specificChains.add(cleanCt);
      }
    }
  }

  let baseCirclePoints = 0;
  for (const scores of byCircle.values()) {
    scores.sort((a, b) => b - a);
    for (let i = 0; i < scores.length; i += 1) {
      const decay = i < CIRCLE_DECAY.length ? CIRCLE_DECAY[i]! : 0.1;
      baseCirclePoints += scores[i]! * 0.38 * decay;
    }
  }

  const wateryCappedPoints = wateryCount > 0 ? Math.min(3, wateryCount * 1.5) : 0;
  const distinctCircles = qualifiedCircles.size;
  const circleBonus = distinctCircles >= 2 ? 12 * Math.min(2, distinctCircles - 1) : 0;
  const crossRoleCombo = hasQualifiedHunter && hasQualifiedInstBuilder;
  const roleBonus = crossRoleCombo ? 18 : 0;
  const targetChain = String(input.targetChainSlug || '').trim().toLowerCase();
  const crossEcoBreakout =
    specificChains.size >= 2 ||
    (Boolean(targetChain) && specificChains.size >= 1 && !specificChains.has(targetChain));
  const ecoBonus = crossEcoBreakout ? 8 : 0;

  // Follower size is purely a tiny early-stage tie-breaker (+3/<1K, +1/<5K) ONLY when vetted scouts exist
  const followers =
    typeof input.targetFollowers === 'number' && Number.isFinite(input.targetFollowers) && input.targetFollowers > 0
      ? input.targetFollowers
      : null;
  const earlyFollowerBonus =
    distinctCircles >= 1 && followers !== null ? (followers < 1000 ? 3 : followers < 5000 ? 1 : 0) : 0;

  const resonanceScore = Math.max(
    0,
    Math.min(100, Math.round(baseCirclePoints + wateryCappedPoints + circleBonus + roleBonus + ecoBonus + earlyFollowerBonus)),
  );

  let routeTier: CrossCircleRouteTier = 'parked_seed';
  let poolTier: 'parked' | 'observation' = 'parked';
  let signalLayer: DiscoverySignalLayer = 'L3_low_signal';
  let priority = 35;

  if (resonanceScore >= 65) {
    routeTier = 'featured_fast_track';
    poolTier = 'observation';
    signalLayer = 'L1_resonance';
    priority = 95;
  } else if (resonanceScore >= 35) {
    routeTier = 'observation';
    poolTier = 'observation';
    signalLayer = 'L2_watch_seed';
    priority = 76;
  }

  const nonWateryCount = scouts.length - wateryCount;
  const bonusTagsZh: string[] = [];
  const bonusTagsEn: string[] = [];
  if (distinctCircles >= 2) {
    bonusTagsZh.push(`跨 ${distinctCircles} 个独立圈层共振`);
    bonusTagsEn.push(`${distinctCircles} independent circles aligned`);
  }
  if (crossRoleCombo) {
    bonusTagsZh.push('打新实战派+机构/建设者交叉验证');
    bonusTagsEn.push('hunter + VC/builder cross-role confirmation');
  }
  if (crossEcoBreakout) {
    bonusTagsZh.push('跨生态破圈关注');
    bonusTagsEn.push('cross-ecosystem breakout');
  }
  const detailZh = bonusTagsZh.length > 0 ? `（${bonusTagsZh.join('、')}）` : '';
  const detailEn = bonusTagsEn.length > 0 ? ` (${bonusTagsEn.join('; ')})` : '';

  const consensusSummaryZh =
    routeTier === 'featured_fast_track'
      ? `强跨圈共振（${resonanceScore} 分）：${nonWateryCount} 位有效信源形成高置信共识${detailZh}，直通高速研判通道。`
      : routeTier === 'observation'
        ? `早期跨圈信号（${resonanceScore} 分）：${nonWateryCount} 位有效信源关注${detailZh}，已纳入观察池跟进。`
        : `弱单点潜伏种子（${resonanceScore} 分）：暂未形成跨圈共振，已留档潜伏种子库等待二次信号唤醒。`;
  const consensusSummaryEn =
    routeTier === 'featured_fast_track'
      ? `High-conviction cross-circle resonance (${resonanceScore}/100): ${nonWateryCount} vetted scouts aligned${detailEn}; fast-tracked.`
      : routeTier === 'observation'
        ? `Early watch resonance (${resonanceScore}/100): ${nonWateryCount} vetted scouts tracking${detailEn}; routed to observation.`
        : `Latent weak seed (${resonanceScore}/100): no cross-circle resonance yet; retained in parked seed vault awaiting wakeup.`;

  return {
    resonanceScore,
    routeTier,
    poolTier,
    signalLayer,
    priority,
    distinctCircles,
    crossRoleCombo,
    crossEcoBreakout,
    wateryCappedPoints,
    consensusSummaryZh,
    consensusSummaryEn,
  };
}
