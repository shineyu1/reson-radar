/**
 * Reson V2.1 — Meme Launchpad Ultra-Fast Lane SSOT (`launchpad-fast-lane.ts`).
 * Single deterministic evaluator shared across `follow-delta-funnel.ts`, `follow-delta-sync.ts`,
 * `discovery-faucets-helpers.ts`, and `analyst-task-gate.ts` for:
 *   1. Dedicated per-tick launchpad hunter slot quota (8~10 slots out of Top 40 non-watery hunters).
 *   2. Strict dual-condition single-scout fast-pass (`priority = 94`) for strong new launchpads.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  isDotFunHandleOrWebsite,
  isLaunchpadNamingHandleOrWebsite,
  isMemeLaunchpadCandidate,
  isPersonalOrNonPlayableAccount,
  isThirdPartyLaunchpadHostUrl,
  resolveProjectLaunchStage,
} from '@reson/core';
import {
  LAUNCHPAD_FAST_LANE_PRIORITY,
  evaluateFollowTargetHardRules,
  hasIndependentProjectWebsite,
  hasLaunchpadSnipeTag,
  isPersonalWalletOrTraderUrl,
  type ScoutQualitySnapshot,
} from './follow-delta-funnel.js';

export { LAUNCHPAD_FAST_LANE_PRIORITY, hasLaunchpadSnipeTag };
export const LAUNCHPAD_FAST_LANE_TOP_HUNTERS_POOL = 40;
export const SCOUT_PINNED_TWEET_COOLDOWN_MS = 3 * 60_000;

const STRONG_LAUNCHPAD_FAST_PASS_SEMANTIC_RE =
  /\b(?:launchpad|launch\s*pad|bonding[\s_-]*curve|fair[\s_-]*launch|memepad|token\s+launch\s*platform)\b|发币平台|发射台|发射平台|发币台|公平发射|联合曲线/i;

export function computeLaunchpadFastLaneQuota(maxAccounts: number): number {
  if (maxAccounts <= 2) return 0;
  return Math.min(maxAccounts, Math.min(10, Math.max(8, Math.floor(maxAccounts * 0.4))));
}

export interface StrongLaunchpadFastPassInput {
  scoutQuality: ScoutQualitySnapshot | null | undefined;
  handle: string;
  displayName?: string | null;
  bio?: string | null;
  website?: string | null;
  text?: string | null;
  followers?: number | null;
  accountCreatedAt?: string | null;
  intelDb?: DatabaseSync | null;
  nowMs?: number;
}

/**
 * Dual-path fast-pass for genuinely new Meme Launchpads (never parks into `parked`):
 *   Path A (High-Recall Naming/Domain): Any active non-watery Web3 scout + handle/website with
 *     strong launchpad naming (`.fun`, `pad`, `launch`, `memepad`, `pump`), even if Bio is not yet hydrated.
 *   Path B (VIP Semantic): `launchpad_snipe` or `elite_hunter` non-watery scout + independent site/dotfun
 *     + explicit launchpad / bonding-curve / fair-launch semantics.
 */
export function isStrongNewLaunchpadFastPass(input: StrongLaunchpadFastPassInput): boolean {
  const sq = input.scoutQuality;
  if (!sq || !sq.countsForResonance || sq.isHighNoiseWatery) return false;

  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return false;
  const website = String(input.website || '').trim();
  if (isPersonalWalletOrTraderUrl(website, handle) || isThirdPartyLaunchpadHostUrl(handle, website)) return false;
  if (isPersonalOrNonPlayableAccount({ handle, displayName: input.displayName, bio: input.bio, website_url: website, text: input.text })) {
    return false;
  }

  const semanticText = [input.displayName, input.bio, input.text].filter(Boolean).join(' ').trim();
  const nowMs = input.nowMs ?? Date.now();
  const createdMs = input.accountCreatedAt ? Date.parse(String(input.accountCreatedAt)) : NaN;
  const accountAgeDays = Number.isFinite(createdMs) ? (nowMs - createdMs) / 86_400_000 : 0;
  const followers = typeof input.followers === 'number' && Number.isFinite(input.followers) ? input.followers : 0;
  const hasIndepSite = hasIndependentProjectWebsite(website, handle);
  const hasExplicitLaunchpadBio = STRONG_LAUNCHPAD_FAST_PASS_SEMANTIC_RE.test(semanticText);
  if (accountAgeDays > 180 && followers >= 1_000 && !hasIndepSite && !hasExplicitLaunchpadBio) {
    return false;
  }

  const hard = evaluateFollowTargetHardRules(input.intelDb ?? null, {
    handle,
    displayName: input.displayName ?? undefined,
    bio: input.bio ?? undefined,
    website,
    followers: input.followers ?? null,
    hasProfileMetadata: Boolean(input.bio || website || input.displayName),
    validResonanceCount: 1,
    nowMs: input.nowMs,
    checkProjectCooldown: Boolean(input.intelDb),
    checkQueueDedup: false,
  });
  if (!hard.allow) return false;

  if (
    resolveProjectLaunchStage({
      handle,
      display_name: input.displayName,
      website_url: website,
      current_followers: input.followers,
    }) === 'post_tge'
  ) {
    return false;
  }

  const hasNamingSignal = isLaunchpadNamingHandleOrWebsite(handle, website);
  if (hasNamingSignal) {
    if (!semanticText) return true;
    if (isMemeLaunchpadCandidate({ handle, displayName: input.displayName, bio: input.bio, website, text: input.text })) {
      return true;
    }
    if (!/\b(?:ico|ido|ieo|crowdfund|fundrais|sniper\s*bot|trading\s*terminal|lending|borrowing|nft\s*launchpad)\b/i.test(semanticText)) {
      return true;
    }
  }

  if (!sq.isLaunchpadHunter && sq.radarTier !== 'elite_hunter') return false;
  const hasDotFunOrSite = isDotFunHandleOrWebsite(handle, website) || hasIndepSite;
  if (!hasDotFunOrSite) return false;
  if (!hasExplicitLaunchpadBio) return false;

  return isMemeLaunchpadCandidate({
    handle,
    displayName: input.displayName,
    bio: input.bio,
    website,
    text: input.text,
  });
}
