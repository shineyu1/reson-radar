/**
 * Cross-Circle Resonance Evaluator & `parked` Seed Retention Helper (`<135 lines`).
 * Used by `follow-delta-sync.ts` and `proactive-hunter-job.ts` so:
 *  - Weak single-scout signals (<35 resonance) park into `pool_tier = 'parked'` (100% preserved, 0 LLM burn)
 *  - Cross-circle / multi-role follow-ups automatically wake `parked -> observation` and log `pool_promotion`
 *  - Strong cross-circle consensus (>=65) fast-tracks to `L1_resonance` (priority 95)
 */

import type { DatabaseSync } from 'node:sqlite';
import { PINNED_SEED_HANDLES, isDisabledSmartAccountHandle } from '@reson/core';
import {
  classifyScoutNoiseRisk,
  computeCrossCircleResonance,
  computeDiscoverySignalTier,
  computeScoutPowerScore,
  inferScoutFiveAxisProfile,
  type CrossCircleResonanceResult,
  type CrossCircleScoutSignal,
  type DiscoverySignalTierResult,
  type ScoutQualityInput,
} from '@reson/tools';

export interface TargetResonanceEvaluation {
  crossCircle: CrossCircleResonanceResult;
  tier: DiscoverySignalTierResult;
  effectivePoolTier: 'parked' | 'observation';
  effectiveSignalLayer: 'L1_resonance' | 'L2_watch_seed' | 'L3_low_signal';
  effectivePriority: number;
  shouldEnqueueAnalyst: boolean;
  focusChainInsiderBoost?: { chainSlug: string; insiderCount: number; handles: string[] } | null;
  summaryZh: string;
  summaryEn: string;
}

const FOCUS_WARZONE_SET = new Set(['zero', 'giwa', 'elysium', 'bitcoin', 'btc_rgb']);
const INSIDER_ROLE_SET = new Set(['eco_official', 'founder_builder']);

export function detectFocusChainInsiderBoost(
  entries: Array<{ handle: string; roleAxis: string; chainTags: string[] }>,
): { chainSlug: string; insiderCount: number; handles: string[] } | null {
  const byChain = new Map<string, Set<string>>();
  for (const e of entries) {
    if (!INSIDER_ROLE_SET.has(String(e.roleAxis || '').trim().toLowerCase())) continue;
    const h = String(e.handle || '').trim().toLowerCase();
    if (!h) continue;
    for (const rawTag of e.chainTags) {
      const tag = String(rawTag || '').trim().toLowerCase();
      if (!FOCUS_WARZONE_SET.has(tag)) continue;
      let set = byChain.get(tag);
      if (!set) { set = new Set(); byChain.set(tag, set); }
      set.add(h);
    }
  }
  let best: { chainSlug: string; insiderCount: number; handles: string[] } | null = null;
  for (const [chainSlug, set] of byChain.entries()) {
    if (set.size >= 2 && (!best || set.size > best.insiderCount)) {
      best = { chainSlug, insiderCount: set.size, handles: Array.from(set) };
    }
  }
  return best;
}

interface EdgeScoutRow {
  h: string;
  last_seen_at?: string;
  tier?: string;
  weight?: number;
  entity_type?: string;
  pinned_immune?: number;
  cluster_tag?: string;
  following_count?: number;
  scout_power_score?: number;
  role_axis?: string;
  chain_tags_json?: string;
  social_circle?: string;
  hygiene_tier?: string;
}

function parseChainTags(raw?: string): string[] {
  try {
    const a = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(a) ? a.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function evaluateTargetCrossCircleResonance(
  intelDb: DatabaseSync,
  handle: string,
  target: { followers?: number; bio?: string; website?: string; chainSlug?: string },
  noiseMap: Map<string, { noiseRatio: number; sampleCount: number }>,
  nowMs: number,
): TargetResonanceEvaluation {
  const cutoff7dMs = nowMs - 7 * 86_400_000;
  let rows: EdgeScoutRow[] = [];
  try {
    rows = intelDb
      .prepare(
        `SELECT LOWER(e.entity_handle) AS h, e.last_seen_at,
                COALESCE(s.tier, 'B') AS tier, COALESCE(s.weight, 0) AS weight,
                COALESCE(s.entity_type, 'community_hunter') AS entity_type,
                COALESCE(s.pinned_immune, 0) AS pinned_immune,
                COALESCE(s.cluster_tag, '') AS cluster_tag,
                COALESCE(s.following_count, 0) AS following_count,
                COALESCE(s.scout_power_score, 0) AS scout_power_score,
                COALESCE(s.role_axis, '') AS role_axis,
                COALESCE(s.chain_tags_json, '[]') AS chain_tags_json,
                COALESCE(s.social_circle, '') AS social_circle,
                COALESCE(s.hygiene_tier, '') AS hygiene_tier
         FROM endorsement_edges e
         LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE LOWER(e.target_handle) = LOWER(?)
           AND COALESCE(s.web3_purity, 1) != 0
           AND COALESCE(s.radar_tier, '') != 'vault_only'
           AND COALESCE(s.status, 'active') NOT IN ('paused', 'rejected', 'demoted')`,
      )
      .all(handle) as unknown as EdgeScoutRow[];
  } catch {
    rows = intelDb
      .prepare(
        `SELECT LOWER(e.entity_handle) AS h, e.last_seen_at,
                COALESCE(s.tier, 'B') AS tier, COALESCE(s.weight, 0) AS weight,
                COALESCE(s.entity_type, 'community_hunter') AS entity_type,
                COALESCE(s.pinned_immune, 0) AS pinned_immune,
                COALESCE(s.cluster_tag, '') AS cluster_tag,
                COALESCE(s.following_count, 0) AS following_count
         FROM endorsement_edges e
         LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE LOWER(e.target_handle) = LOWER(?)`,
      )
      .all(handle) as unknown as EdgeScoutRow[];
  }

  const qualityScouts: Array<ScoutQualityInput & { isRecent7d?: boolean }> = [];
  const crossScouts: CrossCircleScoutSignal[] = [];
  const insiderProbeEntries: Array<{ handle: string; roleAxis: string; chainTags: string[] }> = [];

  for (const r of rows) {
    if (isDisabledSmartAccountHandle(r.h)) continue;
    const noise = noiseMap.get(r.h);
    const seenMs = r.last_seen_at ? Date.parse(r.last_seen_at) : NaN;
    const isRecent7d = Number.isFinite(seenMs) && seenMs >= cutoff7dMs;
    const isPinned = Number(r.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(r.h);
    const noiseRatio = noise?.noiseRatio ?? 0;
    const sampleCount = noise?.sampleCount ?? 0;
    const followingCount = Number(r.following_count || 0);

    qualityScouts.push({
      tier: r.tier, entityType: r.entity_type, pinnedImmune: isPinned,
      noiseRatio, sampleCount, followingCount, isRecent7d,
    });

    const inferred = inferScoutFiveAxisProfile({
      handle: r.h, entityType: r.entity_type, clusterTag: r.cluster_tag,
      followingCount, sampleCount, noiseRatio,
    });
    const roleAxis = r.role_axis?.trim() || inferred.roleAxis;
    const socialCircle = r.social_circle?.trim() || inferred.socialCircle;
    const noiseRisk = classifyScoutNoiseRisk({
      followingCount, roleAxis, entityType: r.entity_type, pinnedImmune: isPinned,
      noiseRatio, sampleCount, hygieneTier: r.hygiene_tier?.trim() || inferred.hygieneTier,
    });
    const hygieneTier = noiseRisk.isHighNoiseWatery ? 'watery' : (r.hygiene_tier?.trim() || inferred.hygieneTier);
    const chainTags = parseChainTags(r.chain_tags_json);
    const storedPower = Number(r.scout_power_score || 0);
    const fallbackWeight = Number(r.weight || 0);
    const powerScore = storedPower > 0
      ? storedPower
      : fallbackWeight >= 20
        ? Math.min(98, fallbackWeight)
        : computeScoutPowerScore({
            handle: r.h, roleAxis, entityType: r.entity_type, pinnedImmune: isPinned,
            noiseRatio, sampleCount, followingCount,
          }).score;

    const resolvedChainTags = chainTags.length > 0 ? chainTags : inferred.chainTags;
    crossScouts.push({
      powerScore, roleAxis, socialCircle, hygieneTier,
      chainTags: resolvedChainTags,
      isRecent7d,
    });
    insiderProbeEntries.push({
      handle: r.h,
      roleAxis,
      chainTags: target.chainSlug ? [...resolvedChainTags, target.chainSlug] : resolvedChainTags,
    });
  }

  const insiderBoost = detectFocusChainInsiderBoost(insiderProbeEntries);
  const baseCrossCircle = computeCrossCircleResonance({
    scouts: crossScouts,
    targetFollowers: target.followers,
    targetChainSlug: target.chainSlug,
  });
  const crossCircle: CrossCircleResonanceResult = insiderBoost
    ? {
        ...baseCrossCircle,
        resonanceScore: Math.max(baseCrossCircle.resonanceScore, 75),
        routeTier: 'featured_fast_track',
        consensusSummaryZh: `⚡ 本链官方/创始人圈异动：${insiderBoost.insiderCount} 位 ${insiderBoost.chainSlug.toUpperCase()} 官方/创始人同时背书`,
        consensusSummaryEn: `Focus chain insider boost: ${insiderBoost.insiderCount} ${insiderBoost.chainSlug.toUpperCase()} official/founder insiders endorsed`,
      }
    : baseCrossCircle;
  const tier = computeDiscoverySignalTier({
    scouts: qualityScouts,
    targetFollowers: target.followers,
    bio: target.bio || '',
    website: target.website || '',
  });

  const isFastTrack = crossCircle.routeTier === 'featured_fast_track' || Boolean(insiderBoost);
  const isLegacyL1 = tier.signalLayer === 'L1_resonance';
  const isParked = !insiderBoost && crossCircle.routeTier === 'parked_seed' && tier.insiderCount === 0;

  const effectivePoolTier: 'parked' | 'observation' = isParked ? 'parked' : 'observation';
  const effectiveSignalLayer = isFastTrack || isLegacyL1
    ? 'L1_resonance'
    : effectivePoolTier === 'observation'
      ? 'L2_watch_seed'
      : 'L3_low_signal';
  const effectivePriority = isFastTrack ? 95 : isLegacyL1 ? 92 : effectivePoolTier === 'observation' ? 78 : 35;

  try {
    intelDb
      .prepare(`UPDATE projects SET signal_layer = ?, signal_score = MAX(COALESCE(signal_score, 0), ?) WHERE LOWER(handle) = LOWER(?)`)
      .run(effectiveSignalLayer, crossCircle.resonanceScore, handle);
  } catch { /* minimal legacy schema */ }

  return {
    crossCircle,
    tier,
    effectivePoolTier,
    effectiveSignalLayer,
    effectivePriority,
    shouldEnqueueAnalyst: effectivePoolTier === 'observation',
    focusChainInsiderBoost: insiderBoost,
    summaryZh: crossCircle.consensusSummaryZh,
    summaryEn: crossCircle.consensusSummaryEn,
  };
}
