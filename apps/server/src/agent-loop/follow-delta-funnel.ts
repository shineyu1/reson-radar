/**
 * Reson V2.1 — Four-Step Follow-Delta Funnel (Step 2 Dual-Track Admission + Step 3 0-Token Hard Rules).
 * Shared by `follow-delta-sync.ts`, `analyst-task-gate.ts`, and `v21-queue-purge.ts` so live discovery,
 * dequeue gating, and backlog purge enforce the exact same deterministic 0-Token filter with zero bypasses.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  HARD_INFRA_HANDLES,
  MATURE_PROTOCOL_FOLLOWER_FLOOR,
  PINNED_SEED_HANDLES,
  isDotFunHandleOrWebsite,
  isLaunchpadNamingHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
  isThirdPartyLaunchpadHostUrl,
  normalizeSignalRole,
} from '@reson/core';
import {
  SATIRICAL_OR_RETAIL_BIO_RE,
  classifyScoutNoiseRisk,
  classifyWeb3Purity,
  isHighProfileMajorEventBypass,
  sanitizeProjectWebsiteUrl,
} from '@reson/tools';

export const ELITE_SINGLE_FOLLOW_MIN_QUALITY = 85;
export const MULTI_RESONANCE_PRIORITY_MIN = 85;
export const MULTI_RESONANCE_PRIORITY_MAX = 92;
export const ELITE_SINGLE_PRIORITY_MIN = 72;
export const ELITE_SINGLE_PRIORITY_MAX = 78;
export const LAUNCHPAD_FAST_LANE_PRIORITY = 94;
export { isStrongNewLaunchpadFastPass, type StrongLaunchpadFastPassInput } from './launchpad-fast-lane.js';

export function hasLaunchpadSnipeTag(playTagsRaw: string | ReadonlyArray<string> | null | undefined): boolean {
  if (Array.isArray(playTagsRaw)) {
    return playTagsRaw.some((t) => String(t || '').trim().toLowerCase() === 'launchpad_snipe');
  }
  return String(playTagsRaw || '').toLowerCase().includes('launchpad_snipe');
}

const DEFAULT_DROPPED_COOLDOWN_MS = 7 * 86_400_000;
const MATURE_GIANT_FOLLOWERS_CAP = 100_000;

const PERSONAL_WALLET_OR_TRADER_URL_RE =
  /(?:^|\/\/|\.)(?:pump\.fun\/(?:u|profile)\/|four\.meme\/(?:user|profile)\/|gmgn\.ai\/[^/\s]+\/address\/|debank\.com\/profile\/|solscan\.io\/account\/|etherscan\.io\/address\/|birdeye\.so\/profile\/|axiom\.trade\/@|photon-sol\.tinyastro\.io\/)/i;

const PERSONAL_SOCIAL_URL_RE =
  /(?:^|\/\/|\.)(?:x\.com|twitter\.com|t\.me|telegram\.me|linktr\.ee|link3\.to|instagram\.com|tiktok\.com|youtube\.com|youtu\.be)\b/i;

const RETAIL_DEGEN_TRADER_BIO_RE =
  /\b(degen|crypto\s+degen|memecoin\s+trader|meme\s+trader|shitcoin|trench(?:es)?\s+(?:warrior|degen|trader|hunter)|day\s+trader|swing\s+trader|futures?\s+trader|perps?\s+trader|full[- ]?time\s+trader|crypto\s+trader|sol(?:ana)?\s+trader|btc\s+trader|eth\s+trader|on-?chain\s+trader|scalper|ape(?:ing)?\s+into|navigating\s+the\s+crypto|crypto\s+minefield|not\s+financial\s+advice|\bnfa\b|\bdyor\b|views?\s+(?:are\s+)?my\s+own|personal\s+account|just\s+a\s+guy|dm\s+for\s+(?:promo|collab|marketing|calls)|alpha\s+caller|call\s+channel|follow\s+for\s+follow|\bf4f\b|follow\s+back|mutual\s+follow|giveaway|rt\s+to\s+win|drop\s+your\s+(?:sol|eth|wallet)\s+address|airdrop\s+hunter|airdrop\s+farmer|sybil|rekt|bagholder|gambler|gambling\s+on\s+sol|pump\.fun\s+(?:trader|degen|dev))\b|炒币|交易员|交易日记|合约带单|土狗|打狗|冲狗|撸毛|空投猎人|互关|回关|抽奖|个人号|纯个人|不构成投资建议|接广|商务合作|喊单/i;

const STRONG_PROTOCOL_OFFICIAL_RE =
  /\b(protocol|network|rollup|zk\s*rollup|zk\b|testnet|mainnet|launchpad|marketplace|infrastructure|foundation|labs\b|dao\b|dapp\b|dex\b|amm\b|clob\b|lending|restaking|stablecoin|oracle|bridge|official\s+account|building\s+(?:the|a|an)\b|built\s+on\b|powered\s+by\b|backed\s+by\b|incubated\s+by\b)\b|协议|公链|测试网|主网|官方|基础设施|发射台|去中心化交易所|借贷|稳定币|项目方/i;

const HANDLE_PROTOCOL_SUFFIX_RE =
  /(?:protocol|network|finance|labs|chain|swap|dex|dao|hq|official|xyz)$/i;

export interface ScoutQualitySnapshot {
  handle: string; qualityScore: number; web3Purity: 0 | 1; radarTier: string;
  signalRole: string; isTrustedHunter: boolean; isActiveRadar: boolean; isPinnedActive: boolean;
  isHighNoiseWatery: boolean; countsForResonance: boolean; isEliteSingleEligible: boolean; isLaunchpadHunter: boolean;
}

export function resolveScoutWatcherQualityFromRow(row: {
  handle?: string; watcher_quality_score?: number | null; weight?: number | null;
  web3_purity?: number | null; radar_tier?: string | null; pinned_immune?: number | null;
  signal_role?: string | null; trusted_qualified_at?: string | null;
  following_count?: number | null; role_axis?: string | null; entity_type?: string | null;
  hygiene_tier?: string | null; play_tags_json?: string | null;
  noise_ratio?: number | null; sample_count?: number | null;
  avg_promo_score?: number | null; shill_cluster_count?: number | null;
}): ScoutQualitySnapshot {
  const handle = String(row.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const radarTier = String(row.radar_tier || '').trim().toLowerCase();
  const web3Purity: 0 | 1 = Number(row.web3_purity ?? 1) === 0 ? 0 : 1;
  const isActiveRadar = radarTier !== 'vault_only';
  const storedQuality = Number(row.watcher_quality_score ?? 0);
  const weightFallback = Number(row.weight ?? 0);
  const qualityScore = storedQuality > 0 ? storedQuality : weightFallback;
  const isPinned = Number(row.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(handle);
  const signalRole = normalizeSignalRole(row.signal_role);
  const noiseRisk = classifyScoutNoiseRisk({
    followingCount: row.following_count, roleAxis: row.role_axis, entityType: row.entity_type,
    pinnedImmune: isPinned, noiseRatio: row.noise_ratio, sampleCount: row.sample_count,
    hygieneTier: row.hygiene_tier, avgPromoScore: row.avg_promo_score, shillClusterCount: row.shill_cluster_count,
  });
  const effectiveScore = web3Purity === 0 || !isActiveRadar ? 0 : Math.max(0, Math.min(100, Math.round(qualityScore)));
  // V3 Constitution: `pinned_immune=1` NEVER grants solo admission privilege; strictly requires `signal_role='trusted_hunter'`
  const isTrustedHunter = web3Purity > 0 && isActiveRadar && !noiseRisk.isHighNoiseWatery && signalRole === 'trusted_hunter';
  return {
    handle, qualityScore: effectiveScore, web3Purity, radarTier, signalRole, isTrustedHunter, isActiveRadar,
    isPinnedActive: web3Purity > 0 && isActiveRadar && isPinned,
    isHighNoiseWatery: noiseRisk.isHighNoiseWatery,
    countsForResonance: web3Purity > 0 && isActiveRadar && noiseRisk.countsForResonance,
    isEliteSingleEligible: isTrustedHunter,
    isLaunchpadHunter: web3Purity > 0 && isActiveRadar && !noiseRisk.isHighNoiseWatery && hasLaunchpadSnipeTag(row.play_tags_json),
  };
}

export function lookupScoutWatcherQuality(intelDb: DatabaseSync, rawHandle: string): ScoutQualitySnapshot | null {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return null;
  let css: { noise_ratio?: number; sample_count?: number } | undefined;
  try {
    css = intelDb
      .prepare(`SELECT noise_ratio, sample_count FROM compounding_source_scores WHERE LOWER(handle) = ? LIMIT 1`)
      .get(handle) as typeof css;
  } catch { /* minimal schema */ }
  try {
    const row = intelDb
      .prepare(
        `SELECT LOWER(handle) AS handle, COALESCE(watcher_quality_score, 0) AS watcher_quality_score,
                COALESCE(weight, 0) AS weight, COALESCE(web3_purity, 1) AS web3_purity,
                COALESCE(radar_tier, '') AS radar_tier, COALESCE(pinned_immune, 0) AS pinned_immune,
                COALESCE(signal_role, 'standard') AS signal_role, trusted_qualified_at,
                COALESCE(following_count, 0) AS following_count, COALESCE(role_axis, '') AS role_axis,
                COALESCE(entity_type, '') AS entity_type, COALESCE(hygiene_tier, 'normal') AS hygiene_tier,
                COALESCE(play_tags_json, '[]') AS play_tags_json
         FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(handle) as Record<string, unknown> | undefined;
    if (!row) return null;
    return resolveScoutWatcherQualityFromRow({
      ...(row as Parameters<typeof resolveScoutWatcherQualityFromRow>[0]),
      noise_ratio: css?.noise_ratio ?? 0,
      sample_count: css?.sample_count ?? 0,
    });
  } catch {
    try {
      const row = intelDb
        .prepare(
          `SELECT LOWER(handle) AS handle, COALESCE(weight, 0) AS weight, COALESCE(pinned_immune, 0) AS pinned_immune,
                  COALESCE(following_count, 0) AS following_count
           FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`,
        )
        .get(handle) as Record<string, unknown> | undefined;
      if (!row) return null;
      return resolveScoutWatcherQualityFromRow({
        ...(row as Parameters<typeof resolveScoutWatcherQualityFromRow>[0]),
        noise_ratio: css?.noise_ratio ?? 0,
        sample_count: css?.sample_count ?? 0,
      });
    } catch {
      return null;
    }
  }
}

export interface FollowDeltaAdmissionDecision {
  admitted: boolean;
  track: 'launchpad_fast_lane' | 'multi_resonance' | 'elite_single' | 'baseline_only';
  poolTier: 'observation' | 'parked';
  priority: number;
  reason: string;
}

export function evaluateFollowDeltaAdmission(input: {
  resonanceCount: number;
  scoutQuality: ScoutQualitySnapshot;
  rawResonancePriority?: number;
  isL1Resonance?: boolean;
  launchpadFastPass?: boolean;
}): FollowDeltaAdmissionDecision {
  if (input.launchpadFastPass) {
    return {
      admitted: true,
      track: 'launchpad_fast_lane',
      poolTier: 'observation',
      priority: LAUNCHPAD_FAST_LANE_PRIORITY,
      reason: 'strong_launchpad_fast_lane',
    };
  }
  if (input.resonanceCount >= 2) {
    const base = input.isL1Resonance
      ? MULTI_RESONANCE_PRIORITY_MAX
      : Math.max(MULTI_RESONANCE_PRIORITY_MIN, Number(input.rawResonancePriority || 88));
    const priority = Math.max(MULTI_RESONANCE_PRIORITY_MIN, Math.min(MULTI_RESONANCE_PRIORITY_MAX, Math.round(base)));
    return {
      admitted: true,
      track: 'multi_resonance',
      poolTier: 'observation',
      priority,
      reason: `multi_resonance_${input.resonanceCount}`,
    };
  }

  if (input.scoutQuality.isEliteSingleEligible) {
    const scoreAboveFloor = Math.max(0, input.scoutQuality.qualityScore - ELITE_SINGLE_FOLLOW_MIN_QUALITY);
    const bonus = Math.min(
      ELITE_SINGLE_PRIORITY_MAX - ELITE_SINGLE_PRIORITY_MIN,
      Math.floor(scoreAboveFloor / 2.5),
    );
    const priority = ELITE_SINGLE_PRIORITY_MIN + bonus;
    return {
      admitted: true,
      track: 'elite_single',
      poolTier: 'observation',
      priority,
      reason: `elite_single_q${input.scoutQuality.qualityScore}`,
    };
  }

  return {
    admitted: false,
    track: 'baseline_only',
    poolTier: 'parked',
    priority: 0,
    reason: `single_below_elite_q${input.scoutQuality.qualityScore}`,
  };
}

export function isPersonalWalletOrTraderUrl(rawUrl: string | null | undefined, handle?: string | null): boolean {
  const s = String(rawUrl || '').trim();
  return Boolean(s && (PERSONAL_WALLET_OR_TRADER_URL_RE.test(s) || isThirdPartyLaunchpadHostUrl(handle, s)));
}

export function isPersonalSocialUrl(rawUrl: string | null | undefined): boolean {
  const s = String(rawUrl || '').trim();
  return Boolean(s && PERSONAL_SOCIAL_URL_RE.test(s));
}

export function hasIndependentProjectWebsite(rawUrl: string | null | undefined, handle?: string | null): boolean {
  const s = String(rawUrl || '').trim();
  if (!s || isPersonalWalletOrTraderUrl(s, handle) || isPersonalSocialUrl(s)) return false;
  return Boolean(sanitizeProjectWebsiteUrl(s));
}

export interface FollowTargetHardRuleInput {
  handle: string; displayName?: string; bio?: string; website?: string;
  followers?: number | null; hasProfileMetadata?: boolean; validResonanceCount?: number;
  tokenStatus?: string | null; fundingStatus?: string | null; fundingAmountUsd?: number | null;
  nowMs?: number; checkQueueDedup?: boolean; checkProjectCooldown?: boolean;
}

export interface FollowTargetHardRuleResult {
  allow: boolean;
  reason: string;
}

/**
 * Step 3 — Mandatory 0-Token Target Hard-Rule Filter (zero bypasses across Track 1 & Track 2):
 * Blocks personal retail/degen/trader/giveaway accounts, personal wallet/social URLs,
 * empty-bio non-project accounts, non-crypto noise, mature giant official accounts,
 * dropped/archived targets in cooldown, and already queued/running duplicate handles.
 */
export function evaluateFollowTargetHardRules(
  intelDb: DatabaseSync | null,
  input: FollowTargetHardRuleInput,
): FollowTargetHardRuleResult {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { allow: false, reason: 'empty_handle' };

  if (HARD_INFRA_HANDLES.has(handle) || isMajorInfraOrChainHandle(handle)) {
    return { allow: false, reason: 'major_infra_or_old_coin' };
  }

  const bio = String(input.bio || '').trim();
  const displayName = String(input.displayName || '').trim();
  const rawWebsite = String(input.website || '').trim();
  const followers = typeof input.followers === 'number' && Number.isFinite(input.followers) ? input.followers : null;

  const fundedPreTgeUnder50k =
    followers !== null && followers < MATURE_PROTOCOL_FOLLOWER_FLOOR &&
    String(input.tokenStatus || 'pre_tge').trim().toLowerCase() !== 'post_tge' &&
    (Number(input.fundingAmountUsd || 0) >= 2_000_000 ||
      ['verified', 'confirmed', 'tier1_backed'].includes(String(input.fundingStatus || '').trim().toLowerCase()) ||
      /\b(raised|backed\s+by|seed\s+round|series\s+[ab]|pre-?seed|pre-?tge|testnet|waitlist|airdrop|points?\s*(?:program|season)|paradigm|a16z|polychain|dragonfly|multicoin|pantera|sequoia|binance\s+labs|yzilabs|coinbase\s+ventures)\b|融资|领投|测试网|未发币|候补|空投/i.test(bio));

  if (followers !== null) {
    if (followers >= MATURE_GIANT_FOLLOWERS_CAP) {
      return { allow: false, reason: 'mature_giant_official_account' };
    }
    if (followers >= 15_000 && !fundedPreTgeUnder50k && !isHighProfileMajorEventBypass(bio, followers)) {
      return { allow: false, reason: 'oversized_follower_cap' };
    }
  }

  const purity = classifyWeb3Purity({
    handle,
    displayName,
    bio,
    recentText: rawWebsite,
  });
  if (purity.web3Purity === 0) {
    return { allow: false, reason: `non_crypto_noise:${purity.reason}` };
  }

  const hasIndependentSite = hasIndependentProjectWebsite(rawWebsite, handle);
  const personalWalletUrl = isPersonalWalletOrTraderUrl(rawWebsite, handle);
  const personalSocialUrl = isPersonalSocialUrl(rawWebsite);
  const hasProtocolCue = STRONG_PROTOCOL_OFFICIAL_RE.test(`${displayName} ${bio}`);
  const hasHandleProtocolSuffix = HANDLE_PROTOCOL_SUFFIX_RE.test(handle);
  const isMemeLaunchpad = !personalWalletUrl && isMemeLaunchpadCandidate({ handle, displayName, bio, website: rawWebsite });
  const isDotFunTarget = !personalWalletUrl && isDotFunHandleOrWebsite(handle, rawWebsite);
  const isNamingLaunchpad = !personalWalletUrl && isLaunchpadNamingHandleOrWebsite(handle, rawWebsite);
  const hasEndorsedDotFun = (isDotFunTarget || isNamingLaunchpad) && Number(input.validResonanceCount || 0) >= 1;
  const hasStrongProjectFeature = hasIndependentSite || hasProtocolCue || isMemeLaunchpad;

  if (personalWalletUrl && !hasStrongProjectFeature) {
    return { allow: false, reason: 'retail_personal_wallet_url' };
  }

  if ((RETAIL_DEGEN_TRADER_BIO_RE.test(bio) || SATIRICAL_OR_RETAIL_BIO_RE.test(bio)) && !hasStrongProjectFeature) {
    return { allow: false, reason: 'retail_degen_or_trader_bio' };
  }

  if (personalSocialUrl && !hasStrongProjectFeature && !hasEndorsedDotFun) {
    return { allow: false, reason: 'personal_social_url_no_project_cue' };
  }

  if (
    input.hasProfileMetadata &&
    bio.length === 0 &&
    !hasIndependentSite &&
    !hasHandleProtocolSuffix &&
    !isMemeLaunchpad &&
    !hasEndorsedDotFun
  ) {
    return { allow: false, reason: 'empty_bio_no_project_site' };
  }

  if (intelDb && input.checkProjectCooldown !== false) {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    try {
      const pRow = intelDb
        .prepare(
          `SELECT COALESCE(pool_tier, '') AS pool_tier, COALESCE(cooldown_until, '') AS cooldown_until,
                  COALESCE(updated_at, '') AS updated_at
           FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
        )
        .get(handle) as { pool_tier?: string; cooldown_until?: string; updated_at?: string } | undefined;
      if (pRow) {
        const tier = String(pRow.pool_tier || '').toLowerCase();
        if (tier === 'dropped' || tier === 'archived') {
          if (pRow.cooldown_until && pRow.cooldown_until > nowIso) {
            return { allow: false, reason: 'dropped_or_archived_in_cooldown' };
          }
          const updatedMs = pRow.updated_at ? Date.parse(pRow.updated_at) : NaN;
          if (!pRow.cooldown_until && Number.isFinite(updatedMs) && nowMs - updatedMs < DEFAULT_DROPPED_COOLDOWN_MS) {
            return { allow: false, reason: 'dropped_or_archived_recent_cooldown' };
          }
        }
      }
    } catch { /* minimal schema without cooldown_until */ }
  }

  if (intelDb && input.checkQueueDedup) {
    try {
      const existing = intelDb
        .prepare(
          `SELECT id FROM agent_tasks
           WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst' AND status IN ('queued', 'running')
           LIMIT 1`,
        )
        .get(handle) as { id?: string } | undefined;
      if (existing?.id) {
        return { allow: false, reason: 'already_queued_or_running' };
      }
    } catch { /* minimal schema */ }
  }

  return { allow: true, reason: 'ok' };
}
