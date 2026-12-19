/**
 * Pod 1 Deterministic 5-Axis Smart Account Taxonomy & Unified 0–100 Scout Power Score.
 * Pure, side-effect-free SSOT consumed by Pod 1 lifecycle sync, cross-circle resonance,
 * Admin Smart Sources UI, and live DB backfill.
 */

import { CURATED_EARLY_BIRD_MAP, PINNED_SEED_HANDLES } from '@reson/core';
import * as P from './scout-power-patterns.js';
import type { ScoutHygieneTier, ScoutRoleAxis } from './scout-power-patterns.js';

export {
  OFFICIAL_EXCHANGE_OR_VC_HANDLES, SATIRICAL_OR_RETAIL_BIO_RE, SCOUT_CHAIN_TAGS, SCOUT_HYGIENE_TIERS, SCOUT_PLAY_TAGS,
  SCOUT_ROLE_AXES, SCOUT_SOCIAL_CIRCLES, UNVERIFIED_HUNTER_TITLE_RE, VERIFIED_INSTITUTION_RE,
  type ScoutHygieneTier, type ScoutRoleAxis,
} from './scout-power-patterns.js';

export interface ScoutFiveAxisInput {
  handle?: string;
  displayName?: string;
  bio?: string;
  entityType?: string;
  role?: string;
  staffRole?: string | null;
  pinnedImmune?: boolean;
  clusterTag?: string;
  ecosystemSlug?: string;
  ecosystemsJson?: string;
  scoutStyle?: string;
  orgOrTitle?: string;
  backgroundNote?: string;
  followingCount?: number | null;
  sampleCount?: number | null;
  noiseRatio?: number | null;
  observedChains?: ReadonlyArray<string>;
  verifiedInstitution?: boolean;
  verifiedFounder?: boolean;
  verifiedOfficial?: boolean;
  slotType?: string;
  isUnvettedPreMainnetProject?: boolean;
}

export interface ScoutFiveAxisProfile {
  roleAxis: ScoutRoleAxis;
  chainTags: string[];
  playTags: string[];
  socialCircle: string;
  hygieneTier: ScoutHygieneTier;
}

export interface ScoutPowerScoreInput {
  handle?: string;
  roleAxis?: ScoutRoleAxis | string;
  entityType?: string;
  staffRole?: string | null;
  pinnedImmune?: boolean;
  isVerifiedAuthority?: boolean;
  slotType?: string;
  isUnvettedPreMainnetProject?: boolean;
  earlyHits?: number | null;
  sampleCount?: number | null;
  wilsonLower95?: number | null;
  noiseRatio?: number | null;
  deltaHitCount?: number | null;
  avgLeadHours?: number | null;
  followingCount?: number | null;
}

export interface ScoutPowerScoreResult {
  score: number;
  breakdown: {
    base: number;
    winRateBoost: number;
    leadBoost: number;
    noisePenalty: number;
    wateryPenalty: number;
  };
}

function parseJsonStringArray(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function normalizeRoleAxis(raw: unknown): ScoutRoleAxis | null {
  const s = String(raw || '').trim().toLowerCase();
  return (P.SCOUT_ROLE_AXES as readonly string[]).includes(s) ? (s as ScoutRoleAxis) : null;
}

export function mapRoleAxisToLegacyEntityType(roleAxis: ScoutRoleAxis): string {
  if (roleAxis === 'vc_angel') return 'vc_fund';
  if (roleAxis === 'eco_official') return 'chain_official';
  if (roleAxis === 'launchpad_scout') return 'launchpad_exchange';
  if (roleAxis === 'founder_builder') return 'founder_builder';
  if (roleAxis === 'wire_sensor') return 'sensor';
  return 'community_hunter';
}

export function hasConcreteProjectFounderRef(text: string, ownHandle = ''): boolean {
  const self = String(ownHandle || '').trim().replace(/^@+/, '').toLowerCase();
  for (const m of String(text || '').matchAll(P.CONCRETE_FOUNDER_REF_RE)) {
    const cited = String(m[1] || '').toLowerCase();
    if (cited && cited !== self) return true;
  }
  return false;
}

export function sanitizeScoutOrgTitle(rawTitle: string, nextEntityType: string): string {
  const raw = String(rawTitle || '').trim();
  if (!raw) return '';
  const et = String(nextEntityType || '').toLowerCase();
  const parts = raw.split(/\s*[\/｜|]\s*/).map((p) => p.trim()).filter(Boolean);
  const kept = parts.filter((part) => {
    if (P.SATIRICAL_OR_RETAIL_BIO_RE.test(part)) return false;
    if (et === 'community_hunter' && P.UNVERIFIED_HUNTER_TITLE_RE.test(part)) return false;
    return true;
  });
  return kept.join(' / ');
}

export function inferScoutFiveAxisProfile(input: ScoutFiveAxisInput = {}): ScoutFiveAxisProfile {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const entityType = String(input.entityType || '').trim().toLowerCase();
  const role = String(input.role || '').trim().toLowerCase();
  const staffRole = String(input.staffRole || '').trim().toLowerCase();
  const isStaffBd = staffRole === 'chain_staff_bd';
  const cluster = String(input.clusterTag || '').trim().toLowerCase();
  const style = String(input.scoutStyle || '').trim();
  const ecoArr = parseJsonStringArray(input.ecosystemsJson);
  const bioNoNfa = String(input.bio || '').replace(P.NFA_DISCLAIMER_RE, '');
  const titleNoNfa = String(input.orgOrTitle || '').replace(P.NFA_DISCLAIMER_RE, '');
  const titleBio = `${titleNoNfa} ${bioNoNfa}`;
  const corpus = [
    handle, input.displayName || '', bioNoNfa, titleNoNfa, input.backgroundNote || '',
    cluster, input.ecosystemSlug || '', style, ...ecoArr, ...(input.observedChains || []),
  ].join(' ');
  const identityCorpus = [handle, input.displayName || '', titleNoNfa, bioNoNfa].join(' ');
  const isSatirical = P.SATIRICAL_OR_RETAIL_BIO_RE.test(titleBio);
  const isPreMainnetWatch =
    Boolean(input.isUnvettedPreMainnetProject) ||
    String(input.slotType || '').trim().toLowerCase() === 'pre_mainnet_watch';
  const nonInstCue = P.NON_INST_COMMUNITY_OR_DAPP_RE.test(`${titleBio} ${input.backgroundNote || ''}`);
  const isOfficialInstHandle = P.OFFICIAL_EXCHANGE_OR_VC_HANDLES.has(handle);
  const isChainOfficialContext = Boolean(input.verifiedOfficial) || entityType === 'chain_official';
  const isVerifiedInst =
    Boolean(input.verifiedInstitution) ||
    isOfficialInstHandle ||
    (!nonInstCue && !isChainOfficialContext && !isStaffBd && P.VERIFIED_INSTITUTION_RE.test(identityCorpus));
  const isVerifiedFounder =
    Boolean(input.verifiedFounder) ||
    P.KNOWN_ECOSYSTEM_FOUNDER_RE.test(titleBio);

  // 1. Role Axis (pre_mainnet_watch capped; personal founders > exchange/wallet BD > chain BD/official)
  const isPersonalVerifiedFounder =
    !isSatirical &&
    (isVerifiedFounder || isStaffBd) &&
    P.PERSONAL_FOUNDER_TITLE_RE.test(titleBio) &&
    !P.ORG_OFFICIAL_HANDLE_SUFFIX_RE.test(handle);
  const isExchangeWalletStaffBd =
    !isSatirical &&
    P.EXCHANGE_WALLET_BRAND_RE.test(identityCorpus) &&
    (isStaffBd || (!nonInstCue && P.EXCHANGE_BD_CUE_RE.test(titleBio)));
  const isChainStaffBd =
    !isSatirical &&
    (isStaffBd || (!nonInstCue && P.OFFICIAL_CHAIN_BD_TITLE_RE.test(titleBio) && P.KNOWN_CHAIN_BRAND_RE.test(identityCorpus)));
  const isPersonalTraderCue =
    /打新|土狗|金狗|链上交易员|交易员|撸毛|脚本开发|自由交易|空投猎手|\b(?:degen|trader|alpha\s*hunter|airdrop\s*hunter|nft\s*flipper)\b/i.test(titleBio);
  const isWireSensorCue =
    entityType === 'sensor' ||
    (!PINNED_SEED_HANDLES.has(handle) &&
      !isPersonalTraderCue &&
      (cluster === 'sensor_wire' || /\b(?:news|wire|alert|tracker|bot|digest|radar)\b|快讯|新闻|雷达|资讯站/i.test(`${entityType} ${titleBio}`)));

  let roleAxis: ScoutRoleAxis = 'roaming_hunter';
  if (isPreMainnetWatch) {
    roleAxis = isWireSensorCue ? 'wire_sensor' : 'roaming_hunter';
  } else if (!isSatirical && isVerifiedInst) {
    roleAxis = 'vc_angel';
  } else if (isPersonalVerifiedFounder) {
    roleAxis = 'founder_builder';
  } else if (isExchangeWalletStaffBd) {
    roleAxis = 'launchpad_scout';
  } else if (isChainStaffBd || (!isSatirical && isChainOfficialContext)) {
    roleAxis = 'eco_official';
  } else if (
    !isSatirical &&
    (entityType === 'launchpad_exchange' || /\b(?:launchpad|exchange|cex)\b|发射台|交易所/i.test(`${entityType} ${titleNoNfa}`))
  ) {
    roleAxis = 'launchpad_scout';
  } else if (!isSatirical && isVerifiedFounder) {
    roleAxis = 'founder_builder';
  } else if (isWireSensorCue) {
    roleAxis = 'wire_sensor';
  } else if (
    !PINNED_SEED_HANDLES.has(handle) &&
    /\b(?:kol|researcher|analyst|thread|alpha\s+caller)\b|投研|研究|博主/i.test(`${style} ${bioNoNfa} ${input.backgroundNote || ''}`)
  ) {
    roleAxis = 'alpha_kol';
  }

  // 2. Chain Tags
  const chains = new Set<string>();
  const ecoText = [input.ecosystemSlug || '', ...ecoArr, ...(input.observedChains || []), input.bio || '', cluster].join(' ');
  if (/全链|多链|multi-?chain|all[-_\s]?chain|roam/i.test(ecoText)) chains.add('all_chain_roamer');
  for (const [re, tag] of P.CHAIN_PATTERNS) {
    if (re.test(ecoText)) chains.add(tag);
  }
  if (chains.size === 0 || (chains.size >= 4 && !chains.has('all_chain_roamer'))) {
    chains.add('all_chain_roamer');
  }
  const chainTags = Array.from(chains).slice(0, 5);

  // 3. Play Tags
  const plays = new Set<string>();
  for (const [re, tag] of P.PLAY_PATTERNS) {
    if (re.test(corpus)) plays.add(tag);
  }
  if (plays.size === 0) {
    if (roleAxis === 'vc_angel' || roleAxis === 'founder_builder') plays.add('seed_stealth');
    else if (roleAxis === 'launchpad_scout') plays.add('launchpad_snipe');
    else plays.add('testnet_points');
  }
  const playTags = Array.from(plays).slice(0, 4);

  // 4. Social Circle
  let socialCircle = 'en_ct_alpha';
  const krBioText = `${cluster} ${input.ecosystemSlug || ''} ${input.bio || ''} ${input.backgroundNote || ''}`;
  if (roleAxis === 'vc_angel') {
    socialCircle = 'tier1_vc_circle';
  } else if (roleAxis === 'founder_builder') {
    socialCircle = 'founder_mafia';
  } else if (roleAxis === 'wire_sensor') {
    socialCircle = 'sensor_wire';
  } else if (
    PINNED_SEED_HANDLES.has(handle) ||
    /cn_|chinese|华语|中文|同圈|打新|撸毛/i.test(`${cluster} ${input.backgroundNote || ''} ${style}`) ||
    /[\u4e00-\u9fff]{3,}/.test(`${input.bio || ''} ${input.backgroundNote || ''}`)
  ) {
    socialCircle = 'cn_hunter_circle';
  } else if (/[\uac00-\ud7af]{2,}|\b(kr|korea|korean|upbit|bithumb)\b|kr_|韩国|韩系/i.test(krBioText)) {
    socialCircle = 'kr_asia_circle';
  } else if (cluster && /^[a-z0-9_]{3,28}$/.test(cluster) && cluster !== 'en_ct_hunter') {
    socialCircle = cluster;
  }

  // 5. Hygiene Tier (VCs/founders/eco/launchpad BD & pinned accounts follow 2.5K–6K builders; watery only >7500)
  const following = Number(input.followingCount || 0) || 0;
  const samples = Number(input.sampleCount || 0) || 0;
  const noise = Number(input.noiseRatio || 0) || 0;
  const isBroadNetworkAllowed =
    roleAxis === 'vc_angel' ||
    roleAxis === 'founder_builder' ||
    roleAxis === 'eco_official' ||
    roleAxis === 'launchpad_scout' ||
    Boolean(input.pinnedImmune);
  let hygieneTier: ScoutHygieneTier = 'normal';
  if (isBroadNetworkAllowed ? following > 7500 : (following > 2200 || (samples >= 8 && noise >= 0.55))) {
    hygieneTier = 'watery';
  } else if (following > 0 && following < 600) {
    hygieneTier = 'sniper';
  }

  return { roleAxis, chainTags, playTags, socialCircle, hygieneTier };
}

/**
 * Unified 0–100 Scout Power Score (decouples active-scan `pinnedImmune` from blind >=78 floor).
 * - Core sniper seeds (`PINNED_SEED_HANDLES`): base 42, hard floor >= 78
 * - Pinned insiders (founders, chain/exchange BD): base 68 (S authority) / 58 (inst/founder/launchpad) / 54,
 *   gentle broad-network discount >2500 (watery cliff only >7500), moderate floor >= 54
 * - Verified non-pinned authority: base 68, floor >= 68; regular verified inst/founder: base 52
 * - Cold-start roaming hunters: ~22; pre_mainnet_watch capped <= 45
 */
export function computeScoutPowerScore(input: ScoutPowerScoreInput = {}): ScoutPowerScoreResult {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const isPreMainnetWatch =
    Boolean(input.isUnvettedPreMainnetProject) ||
    String(input.slotType || '').trim().toLowerCase() === 'pre_mainnet_watch';
  const isCoreSniperSeed = Boolean(handle) && PINNED_SEED_HANDLES.has(handle);
  const isPinnedInsider = !isPreMainnetWatch && Boolean(input.pinnedImmune) && !isCoreSniperSeed;
  const roleAxis = normalizeRoleAxis(input.roleAxis) ??
    inferScoutFiveAxisProfile({
      handle, entityType: input.entityType, staffRole: input.staffRole, pinnedImmune: input.pinnedImmune,
      slotType: input.slotType, isUnvettedPreMainnetProject: input.isUnvettedPreMainnetProject,
    }).roleAxis;
  const isInstOrFounder =
    !isPreMainnetWatch && (roleAxis === 'vc_angel' || roleAxis === 'founder_builder' || roleAxis === 'eco_official');
  const isBroadNetworkRole = !isPreMainnetWatch && (isInstOrFounder || roleAxis === 'launchpad_scout');
  const isVerifiedAuthority = !isPreMainnetWatch && Boolean(input.isVerifiedAuthority) && isBroadNetworkRole;

  const base = isPreMainnetWatch
    ? 22
    : isCoreSniperSeed
      ? 42
      : isPinnedInsider
        ? (isVerifiedAuthority ? 68 : isBroadNetworkRole ? 58 : 54)
        : isVerifiedAuthority
          ? 68
          : isInstOrFounder
            ? 52
            : roleAxis === 'wire_sensor'
              ? 14
              : 22;

  const earlyHits = Math.max(0, Number(input.earlyHits || 0) || 0);
  const sampleCount = Math.max(0, Number(input.sampleCount || 0) || 0);
  const wilson = Math.max(0, Math.min(1, Number(input.wilsonLower95 || 0) || 0));
  const noiseRatio = Math.max(0, Math.min(1, Number(input.noiseRatio || 0) || 0));
  const deltaHits = Math.max(0, Number(input.deltaHitCount || 0) || 0);
  const avgLeadHours = Math.max(0, Number(input.avgLeadHours || 0) || 0);
  const followingCount = Math.max(0, Number(input.followingCount || 0) || 0);

  const wilsonPts = Math.min(44, Math.round(wilson * 62));
  const hitCredit = sampleCount < 10
    ? Math.min(14, earlyHits * 3)
    : Math.min(18, Math.round(Math.log2(1 + earlyHits) * 3.5));
  const winRateBoost = Math.min(44, wilsonPts + hitCredit);

  const deltaPts = Math.min(14, Math.round(deltaHits * 1.5));
  const leadHourPts = avgLeadHours >= 24 ? 6 : avgLeadHours >= 6 ? 3 : 0;
  const leadBoost = Math.min(14, deltaPts + leadHourPts);

  const noisePenalty = sampleCount >= 5 ? Math.round(Math.max(0, noiseRatio - 0.25) * 42) : 0;
  const broadNetworkDiscount = followingCount > 2500
    ? Math.min(8, Math.round((followingCount - 2500) / 600) * 2)
    : 0;
  const wateryPenalty = isPinnedInsider
    ? (followingCount > 7500 ? 15 : broadNetworkDiscount)
    : isBroadNetworkRole
      ? (followingCount > 7500 ? 15 : followingCount > 3500 ? broadNetworkDiscount : 0)
      : (followingCount > 2200 ? 15 : 0);

  const raw = base + winRateBoost + leadBoost - noisePenalty - wateryPenalty;
  const clamped = Math.max(5, Math.min(98, Math.round(raw)));
  const curatedFloor = !isPreMainnetWatch ? (CURATED_EARLY_BIRD_MAP.get(handle)?.minPowerScore ?? 0) : 0;
  const baseScore = isPreMainnetWatch
    ? Math.min(45, clamped)
    : isCoreSniperSeed
      ? Math.max(78, clamped)
      : isVerifiedAuthority
        ? Math.max(68, clamped)
        : isPinnedInsider
          ? Math.max(54, clamped)
          : clamped;
  const score = curatedFloor > 0 ? Math.min(98, Math.max(baseScore, curatedFloor)) : baseScore;

  return {
    score,
    breakdown: { base, winRateBoost, leadBoost, noisePenalty, wateryPenalty },
  };
}
