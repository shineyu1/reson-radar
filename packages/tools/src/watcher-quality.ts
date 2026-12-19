/**
 * Reson V2.1 — Deterministic Web3 Purity Classifier, 5-Dimension Watcher Quality Score (0–100),
 * Role-Based Active Radar Tiers, and Project Backing Quality Synthesis (`<= 340` lines).
 */

import { CURATED_EARLY_BIRD_HANDLES, CURATED_EARLY_BIRD_MAP, PINNED_SEED_HANDLES } from '@reson/core';
import {
  OFFICIAL_EXCHANGE_OR_VC_HANDLES,
  SATIRICAL_OR_RETAIL_BIO_RE,
  VERIFIED_INSTITUTION_RE,
  type ScoutHygieneTier,
  type ScoutRoleAxis,
} from './scout-power-patterns.js';
import {
  CORE_TRUSTED_ROLES,
  DIRTY_MASS_MEDIA_HANDLES,
  DIRTY_NON_CRYPTO_AI_HANDLES,
  DIRTY_POLITICS_HANDLES,
  DIRTY_SPORTS_ENT_HANDLES,
  FAKE_INST_CLAIM_RE,
  LIFESTYLE_PET_TEXT_RE,
  MASS_MEDIA_TEXT_RE,
  MEDIA_HANDLE_SUFFIX_RE,
  NON_CRYPTO_AI_ACADEMIC_RE,
  NON_PROJECT_DISCLAIMER_RE,
  POLITICS_HANDLE_RE,
  POLITICS_TEXT_RE,
  POLITICS_URL_OR_MEDIA_RE,
  SPORTS_ENT_TEXT_RE,
  SPORTS_HANDLE_SUFFIX_RE,
  WEB3_PURITY_CUE_RE,
  isPureNonCryptoNgoEntity,
} from './watcher-purity-patterns.js';

export type RadarTier = 'elite_hunter' | 'vc_ecosystem' | 'founder_builder' | 'probation_kol' | 'vault_only';

export const ACTIVE_RADAR_TIERS: readonly RadarTier[] = Object.freeze([
  'elite_hunter',
  'vc_ecosystem',
  'founder_builder',
  'probation_kol',
]);

export const RADAR_TIER_POLL_INTERVALS_MS: Readonly<
  Record<RadarTier, { followMs: number; tweetMs: number; bioMs: number }>
> = Object.freeze({
  elite_hunter: { followMs: 2 * 60_000, tweetMs: 90_000, bioMs: 30 * 60_000 },
  vc_ecosystem: { followMs: 6 * 60_000, tweetMs: 60 * 60_000, bioMs: 60 * 60_000 },
  founder_builder: { followMs: 10 * 60_000, tweetMs: 60 * 60_000, bioMs: 10 * 60_000 },
  probation_kol: { followMs: 45 * 60_000, tweetMs: 45 * 60_000, bioMs: 60 * 60_000 },
  vault_only: { followMs: Number.POSITIVE_INFINITY, tweetMs: Number.POSITIVE_INFINITY, bioMs: Number.POSITIVE_INFINITY },
});

export type ScoutNoiseRiskFlag =
  | 'wide_following'
  | 'high_noise_ratio'
  | 'watery_hygiene'
  | 'heavy_shill_promo';

export interface ScoutNoiseRiskInput {
  followingCount?: number | null;
  roleAxis?: string | null;
  entityType?: string | null;
  pinnedImmune?: boolean | number | null;
  noiseRatio?: number | null;
  sampleCount?: number | null;
  hygieneTier?: string | null;
  avgPromoScore?: number | null;
  shillClusterCount?: number | null;
}

export interface ScoutNoiseRiskResult {
  isWideFollowing: boolean;
  isNoisyWatery: boolean;
  isHighNoiseWatery: boolean;
  countsForResonance: boolean;
  effectiveResonanceWeight: number;
  riskFlags: ScoutNoiseRiskFlag[];
  labelZh: string;
}

export const HUNTER_WIDE_FOLLOWING_CAP = 2500;
export const BROAD_ROLE_WIDE_FOLLOWING_CAP = 7500;
export const HIGH_NOISE_RATIO_FLOOR = 0.65;
export const HIGH_NOISE_MIN_SAMPLES = 8;

/**
 * SSOT — "多 / 水" Scout Noise Risk Classifier.
 * - 「多」(wide_following): hunter following > 2500 (or VC/BD/official/founder/pinned > 7500)
 * - 「水」(noisy/watery): sampleCount >= 8 & noiseRatio >= 0.65, hygiene_tier === 'watery',
 *   or heavy shill/promo activity (avgPromoScore >= 0.65 or shillClusterCount >= 3).
 * High-noise watery scouts are demoted (effectiveResonanceWeight = 0, countsForResonance = false).
 */
export function classifyScoutNoiseRisk(input: ScoutNoiseRiskInput = {}): ScoutNoiseRiskResult {
  const following = Math.max(0, Number(input.followingCount || 0) || 0);
  const roleAxis = String(input.roleAxis || '').trim().toLowerCase();
  const entityType = String(input.entityType || '').trim().toLowerCase();
  const isPinned = input.pinnedImmune === true || Number(input.pinnedImmune || 0) === 1;
  const isBroadRole =
    isPinned ||
    roleAxis === 'vc_angel' ||
    roleAxis === 'eco_official' ||
    roleAxis === 'launchpad_scout' ||
    roleAxis === 'founder_builder' ||
    ['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder'].includes(entityType);

  const followingCap = isBroadRole ? BROAD_ROLE_WIDE_FOLLOWING_CAP : HUNTER_WIDE_FOLLOWING_CAP;
  const isWideFollowing = following > followingCap;

  const sampleCount = Math.max(0, Number(input.sampleCount || 0) || 0);
  const noiseRatio = Math.max(0, Number(input.noiseRatio || 0) || 0);
  const isHighNoiseRatio = sampleCount >= HIGH_NOISE_MIN_SAMPLES && noiseRatio >= HIGH_NOISE_RATIO_FLOOR;
  const isWateryHygiene = String(input.hygieneTier || '').trim().toLowerCase() === 'watery';

  const promoRaw = Math.max(0, Number(input.avgPromoScore || 0) || 0);
  const promoNorm = promoRaw > 1 ? Math.min(1, promoRaw / 100) : Math.min(1, promoRaw);
  const shillClusters = Math.max(0, Number(input.shillClusterCount || 0) || 0);
  const isHeavyShill = promoNorm >= 0.65 || shillClusters >= 3;

  const riskFlags: ScoutNoiseRiskFlag[] = [];
  if (isWideFollowing) riskFlags.push('wide_following');
  if (isHighNoiseRatio) riskFlags.push('high_noise_ratio');
  if (isWateryHygiene) riskFlags.push('watery_hygiene');
  if (isHeavyShill) riskFlags.push('heavy_shill_promo');

  const isNoisyWatery = isHighNoiseRatio || isWateryHygiene || isHeavyShill;
  const isHighNoiseWatery = isWideFollowing || isNoisyWatery;
  const labelZh = isWideFollowing && isNoisyWatery
    ? '广撒网+高噪水号(多/水)'
    : isWideFollowing
      ? '广撒网(多)'
      : isNoisyWatery
        ? '高噪水号(水)'
        : '正常';

  return {
    isWideFollowing,
    isNoisyWatery,
    isHighNoiseWatery,
    countsForResonance: !isHighNoiseWatery,
    effectiveResonanceWeight: isHighNoiseWatery ? 0 : 1,
    riskFlags,
    labelZh,
  };
}

export interface Web3PurityInput {
  handle?: string;
  displayName?: string;
  bio?: string;
  orgOrTitle?: string;
  backgroundNote?: string;
  recentText?: string;
  entityType?: string;
  role?: string;
  earlyHits?: number | null;
  sampleCount?: number | null;
  pinnedImmune?: boolean;
  ownerCustomized?: boolean;
  verifiedInstitution?: boolean;
  verifiedFounder?: boolean;
  verifiedOfficial?: boolean;
  hasMountedProject?: boolean;
  requireWeb3Evidence?: boolean;
}

export interface Web3PurityResult {
  web3Purity: 0 | 1;
  reason: string;
}

export function classifyWeb3Purity(input: Web3PurityInput): Web3PurityResult {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (handle && (PINNED_SEED_HANDLES.has(handle) || CURATED_EARLY_BIRD_HANDLES.has(handle) || OFFICIAL_EXCHANGE_OR_VC_HANDLES.has(handle))) {
    return { web3Purity: 1, reason: 'core_whitelist' };
  }

  const rawBio = String(input.bio || '');
  const hasNonProjectDisclaimer = NON_PROJECT_DISCLAIMER_RE.test(rawBio);
  NON_PROJECT_DISCLAIMER_RE.lastIndex = 0;
  const cleanBio = rawBio.replace(NON_PROJECT_DISCLAIMER_RE, ' ');
  const corpus = [input.displayName || '', cleanBio, input.orgOrTitle || '', input.recentText || ''].join(' ').trim();
  const hasExplicitWeb3Cue = WEB3_PURITY_CUE_RE.test(`${handle} ${corpus} ${input.backgroundNote || ''}`);
  const hasAuthorityCue = Boolean(input.verifiedInstitution || input.verifiedOfficial || input.hasMountedProject);
  const hasWeb3Cue = hasExplicitWeb3Cue || hasAuthorityCue || Boolean(input.verifiedFounder);

  if (handle && (DIRTY_POLITICS_HANDLES.has(handle) || (POLITICS_HANDLE_RE.test(handle) && !hasExplicitWeb3Cue && !hasAuthorityCue))) {
    return { web3Purity: 0, reason: 'politics_handle_blacklist' };
  }
  if (handle && (DIRTY_MASS_MEDIA_HANDLES.has(handle) || (MEDIA_HANDLE_SUFFIX_RE.test(handle) && !hasExplicitWeb3Cue && !hasAuthorityCue))) {
    return { web3Purity: 0, reason: 'mass_media_handle_blacklist' };
  }
  if (handle && (DIRTY_SPORTS_ENT_HANDLES.has(handle) || (SPORTS_HANDLE_SUFFIX_RE.test(handle) && !hasExplicitWeb3Cue && !hasAuthorityCue))) {
    return { web3Purity: 0, reason: 'sports_entertainment_handle_blacklist' };
  }
  if (handle && DIRTY_NON_CRYPTO_AI_HANDLES.has(handle)) {
    return { web3Purity: 0, reason: 'non_crypto_ai_handle_blacklist' };
  }
  const ngoCheck = !hasAuthorityCue ? isPureNonCryptoNgoEntity({ handle, displayName: input.displayName, bio: cleanBio, websiteUrl: input.recentText, extraText: corpus }) : null;
  if (ngoCheck?.isPureNgo) return { web3Purity: 0, reason: ngoCheck.reason };

  if (hasNonProjectDisclaimer && !hasAuthorityCue) return { web3Purity: 0, reason: 'non_project_personal_disclaimer' };
  if (POLITICS_URL_OR_MEDIA_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'politics_media_url_noise' };
  if (POLITICS_TEXT_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'politics_bio_noise' };
  if (MASS_MEDIA_TEXT_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'mass_media_bio_noise' };
  if (SPORTS_ENT_TEXT_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'sports_entertainment_bio_noise' };
  if (LIFESTYLE_PET_TEXT_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'lifestyle_pet_noise' };
  if (NON_CRYPTO_AI_ACADEMIC_RE.test(corpus) && !hasExplicitWeb3Cue && !hasAuthorityCue) return { web3Purity: 0, reason: 'non_crypto_ai_academic_noise' };

  const titleBio = `${input.orgOrTitle || ''} ${cleanBio}`;
  const claimsInst = FAKE_INST_CLAIM_RE.test(titleBio);
  const inInstWhitelist = Boolean(input.verifiedInstitution) || VERIFIED_INSTITUTION_RE.test(`${handle} ${titleBio}`);
  const isSatirical = SATIRICAL_OR_RETAIL_BIO_RE.test(titleBio);
  if (isSatirical && claimsInst && !inInstWhitelist && !input.hasMountedProject && !input.verifiedFounder && !input.verifiedOfficial) {
    return { web3Purity: 0, reason: 'satirical_fake_institution' };
  }

  // Zero-Evidence Gate: unverified smart accounts with 0 hits and no Web3/Crypto signal must NEVER default to 1.
  const roleLower = String(input.role || '').trim().toLowerCase();
  const earlyHits = Math.max(0, Number(input.earlyHits || 0) || 0);
  const sampleCount = Math.max(0, Number(input.sampleCount || 0) || 0);
  const isCoreRole = CORE_TRUSTED_ROLES.has(roleLower);
  const checkZeroEvidence =
    Boolean(input.requireWeb3Evidence) ||
    (input.role !== undefined && !isCoreRole && (input.sampleCount === undefined || (sampleCount === 0 && earlyHits === 0)));
  if (checkZeroEvidence && !isCoreRole && !input.ownerCustomized && !hasAuthorityCue && earlyHits === 0 && !hasExplicitWeb3Cue) {
    return { web3Purity: 0, reason: 'no_web3_evidence_zero_hits' };
  }

  return { web3Purity: 1, reason: hasWeb3Cue ? 'web3_verified' : 'web3_ok' };
}

export interface WatcherQualityScoreInput {
  handle?: string;
  displayName?: string;
  bio?: string;
  orgOrTitle?: string;
  backgroundNote?: string;
  recentText?: string;
  roleAxis?: ScoutRoleAxis | string;
  entityType?: string;
  role?: string;
  pinnedImmune?: boolean;
  ownerCustomized?: boolean;
  verifiedInstitution?: boolean;
  verifiedFounder?: boolean;
  verifiedOfficial?: boolean;
  hasMountedProject?: boolean;
  wilsonLower95?: number | null;
  earlyHits?: number | null;
  earlySub3kHits?: number | null;
  deltaHitCount?: number | null;
  avgLeadHours?: number | null;
  followingCount?: number | null;
  sampleCount?: number | null;
  noiseRatio?: number | null;
  avgPromoScore?: number | null;
  shillClusterCount?: number | null;
  explicitWeb3Purity?: number | null;
}

export interface WatcherQualityBreakdown {
  web3_purity: 0 | 1;
  role_base_score: number;
  hit_win_score: number;
  sniper_hygiene_delta: number;
  shill_penalty: number;
}

export interface WatcherQualityScoreResult {
  score: number;
  web3Purity: 0 | 1;
  purityReason: string;
  hygieneTier: ScoutHygieneTier;
  breakdown: WatcherQualityBreakdown;
}

export function computeWatcherQualityScore(input: WatcherQualityScoreInput = {}): WatcherQualityScoreResult {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const purityCheck =
    input.explicitWeb3Purity === 0
      ? { web3Purity: 0 as const, reason: 'explicit_zero' }
      : classifyWeb3Purity({
          handle,
          displayName: input.displayName,
          bio: input.bio,
          orgOrTitle: input.orgOrTitle,
          backgroundNote: input.backgroundNote,
          recentText: input.recentText,
          entityType: input.entityType,
          role: input.role,
          earlyHits: input.earlyHits,
          sampleCount: input.sampleCount,
          pinnedImmune: input.pinnedImmune,
          ownerCustomized: input.ownerCustomized,
          verifiedInstitution: input.verifiedInstitution,
          verifiedFounder: input.verifiedFounder,
          verifiedOfficial: input.verifiedOfficial,
          hasMountedProject: input.hasMountedProject,
          requireWeb3Evidence: Boolean(input.role !== undefined || input.sampleCount !== undefined),
        });

  const following = Math.max(0, Number(input.followingCount || 0) || 0);
  const roleAxis = String(input.roleAxis || '').trim().toLowerCase();
  const entityType = String(input.entityType || '').trim().toLowerCase();
  const isBroadRole =
    roleAxis === 'vc_angel' ||
    roleAxis === 'eco_official' ||
    roleAxis === 'launchpad_scout' ||
    roleAxis === 'founder_builder' ||
    ['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder'].includes(entityType);

  let hygieneTier: ScoutHygieneTier = 'normal';
  let sniperHygieneDelta = 0;
  if (following > 0 && following < 600) {
    hygieneTier = 'sniper';
    sniperHygieneDelta = 15;
  } else if (isBroadRole ? following > 7500 : following > 2500) {
    hygieneTier = 'watery';
    sniperHygieneDelta = -20;
  } else {
    hygieneTier = 'normal';
    sniperHygieneDelta = 0;
  }

  if (purityCheck.web3Purity === 0) {
    return {
      score: 0, web3Purity: 0, purityReason: purityCheck.reason, hygieneTier,
      breakdown: { web3_purity: 0, role_base_score: 0, hit_win_score: 0, sniper_hygiene_delta: 0, shill_penalty: 0 },
    };
  }

  // Dim 2: role_base_score (15..36) — V3: VC role base lowered below roaming_hunter (30) so elite hunters win high-freq slots
  let roleBase = 30;
  if (roleAxis === 'vc_angel' || entityType === 'vc_fund') {
    roleBase = 24;
  } else if (
    roleAxis === 'eco_official' ||
    roleAxis === 'launchpad_scout' ||
    ['chain_official', 'launchpad_exchange'].includes(entityType)
  ) {
    roleBase = 36;
  } else if (
    roleAxis === 'roaming_hunter' ||
    PINNED_SEED_HANDLES.has(handle) ||
    CURATED_EARLY_BIRD_HANDLES.has(handle)
  ) {
    roleBase = 30;
  } else if (roleAxis === 'founder_builder' || entityType === 'founder_builder') {
    roleBase = 25;
  } else if (roleAxis === 'alpha_kol' || roleAxis === 'wire_sensor' || entityType === 'sensor') {
    roleBase = 15;
  }

  // Dim 3: hit_win_score (0..35) — Wilson 95% lower bound + <3k early-hit + real lead-hours bonus
  const wilson = Math.max(0, Math.min(1, Number(input.wilsonLower95 || 0) || 0));
  const earlyHits = Math.max(0, Number(input.earlyHits || 0) || 0);
  const sub3kHits = Math.max(0, Number(input.earlySub3kHits || 0) || 0);
  const deltaHits = Math.max(0, Number(input.deltaHitCount || 0) || 0);
  const leadHours = Math.max(0, Number(input.avgLeadHours || 0) || 0);
  const wilsonPts = Math.round(wilson * 22);
  const leadPts = leadHours > 0 ? Math.min(8, Math.round(Math.log2(1 + leadHours) * 1.4)) : 0;
  const earlyBonus = Math.min(13, sub3kHits * 3 + Math.min(7, Math.round(Math.log2(1 + earlyHits + deltaHits) * 2.2)));
  const hitWinScore = Math.max(0, Math.min(35, wilsonPts + leadPts + earlyBonus));

  // Dim 5: shill_penalty (-30..0)
  const promoRaw = Math.max(0, Number(input.avgPromoScore || 0) || 0);
  const promoNorm = promoRaw > 1 ? Math.min(1, promoRaw / 100) : Math.min(1, promoRaw);
  const promoDeduct = promoNorm >= 0.3 ? Math.min(15, Math.round((promoNorm - 0.2) * 20)) : 0;
  const clusterDeduct = Math.min(15, Math.max(0, Number(input.shillClusterCount || 0) || 0) * 6);
  const shillPenalty = -Math.min(30, promoDeduct + clusterDeduct);

  let total = Math.max(0, Math.min(100, Math.round(roleBase + hitWinScore + sniperHygieneDelta + shillPenalty)));
  if (PINNED_SEED_HANDLES.has(handle)) total = Math.max(78, total);
  const curatedFloor = CURATED_EARLY_BIRD_MAP.get(handle)?.minPowerScore ?? 0;
  if (curatedFloor > 0) total = Math.max(curatedFloor, total);

  return {
    score: total,
    web3Purity: 1,
    purityReason: purityCheck.reason,
    hygieneTier,
    breakdown: {
      web3_purity: 1,
      role_base_score: roleBase,
      hit_win_score: hitWinScore,
      sniper_hygiene_delta: sniperHygieneDelta,
      shill_penalty: shillPenalty,
    },
  };
}

export {
  computeProjectBackingQuality,
  type BackingQualityEndorserInput,
  type ProjectBackingQualityDto,
} from './project-backing-quality.js';
