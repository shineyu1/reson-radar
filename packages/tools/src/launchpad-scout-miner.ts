/**
 * Reson V2.1 — Semi-Automatic Read-Only Early Launchpad Scout Co-Occurrence Miner (`launchpad-scout-miner.ts`).
 * IRON LAW: 100% READ-ONLY. NEVER writes to `smart_accounts` or any database table.
 * Output is strictly for manual Owner review & sign-off.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  HARD_INFRA_HANDLES,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
} from '@reson/core';
import { normHandle, type FetchFn } from './types.js';
import {
  fetchUserFollowersViaTwitterApiIo,
  searchTweetsByKeywordViaTwitterApiIo,
} from './x-batch-search.js';
import { classifyScoutNoiseRisk, classifyWeb3Purity } from './watcher-quality.js';

export type MinedScoutSource = 'tweet_mention' | 'follower';
export type MinedScoutRecommendation = 'strong_candidate' | 'review_candidate' | 'skip_high_noise';

export interface MinedScoutCandidate {
  handle: string;
  display_name: string;
  bio: string;
  followers: number;
  following: number;
  hit_count: number;
  hit_launchpads: string[];
  sources: MinedScoutSource[];
  risk_flags: string[];
  recommendation: MinedScoutRecommendation;
}

export interface LaunchpadScoutMinerOptions {
  launchpadHandles: ReadonlyArray<string>;
  existingSmartHandles?: Iterable<string>;
  twitterApiIoKey: string;
  fetchFn?: FetchFn;
  maxTweetsPerLaunchpad?: number;
  maxFollowersPerLaunchpad?: number;
  includeFollowers?: boolean;
  minHits?: number;
  minFollowers?: number;
  timeoutMs?: number;
}

export interface LaunchpadScoutMinerResult {
  scanned_launchpads: string[];
  queries_sent: number;
  excluded_existing_smart: number;
  excluded_self_official: number;
  candidates: MinedScoutCandidate[];
  markdown: string;
  errors: string[];
}

interface CandidateAccumulator {
  handle: string;
  displayName: string;
  bio: string;
  followers: number;
  following: number;
  hitLaunchpads: Set<string>;
  sources: Set<MinedScoutSource>;
}

/**
 * Strictly READ-ONLY query returning existing `smart_accounts` handles (lowercase) for exclusion.
 */
export function loadExistingSmartAccountHandlesReadOnly(intelDb: DatabaseSync): Set<string> {
  const out = new Set<string>();
  try {
    const rows = intelDb
      .prepare(`SELECT LOWER(handle) AS h FROM smart_accounts`)
      .all() as Array<{ h?: string }>;
    for (const r of rows) {
      const h = normHandle(r.h || '');
      if (h) out.add(h);
    }
  } catch { /* minimal schema */ }
  return out;
}

/**
 * Strictly READ-ONLY query returning recent active Meme Launchpad handles from `projects`.
 */
export function selectRecentLaunchpadsReadOnly(intelDb: DatabaseSync, limit = 8): string[] {
  const cap = Math.max(1, Math.min(30, limit));
  const out: string[] = [];
  const seen = new Set<string>();
  try {
    const rows = intelDb
      .prepare(
        `SELECT handle, COALESCE(display_name, '') AS display_name,
                COALESCE(sector_narrative, '') AS sector_narrative,
                COALESCE(mechanism_type, '') AS mechanism_type,
                COALESCE(one_liner_zh, '') AS one_liner_zh,
                COALESCE(one_liner_en, '') AS one_liner_en,
                COALESCE(website_url, '') AS website_url
         FROM projects
         WHERE COALESCE(pool_tier, 'observation') IN ('featured', 'tracked', 'observation')
           AND UPPER(COALESCE(grade, '')) != 'REJECT'
         ORDER BY COALESCE(first_seen_at, created_at) DESC
         LIMIT 120`,
      )
      .all() as Array<{
      handle?: string;
      display_name?: string;
      sector_narrative?: string;
      mechanism_type?: string;
      one_liner_zh?: string;
      one_liner_en?: string;
      website_url?: string;
    }>;

    for (const r of rows) {
      const h = normHandle(r.handle || '');
      if (!h || seen.has(h) || HARD_INFRA_HANDLES.has(h) || isMajorInfraOrChainHandle(h)) continue;
      if (
        isMemeLaunchpadCandidate({
          handle: h,
          displayName: r.display_name,
          website: r.website_url,
          sector_narrative: r.sector_narrative,
          mechanism_type: r.mechanism_type,
          one_liner_zh: r.one_liner_zh,
          one_liner_en: r.one_liner_en,
        })
      ) {
        seen.add(h);
        out.push(h);
        if (out.length >= cap) break;
      }
    }
  } catch { /* minimal schema */ }
  return out;
}

export function formatMinedScoutsMarkdown(
  candidates: ReadonlyArray<MinedScoutCandidate>,
  scannedLaunchpads: ReadonlyArray<string> = [],
): string {
  const lines: string[] = [];
  if (scannedLaunchpads.length > 0) {
    lines.push(`> 扫描新发射台 (${scannedLaunchpads.length}): ${scannedLaunchpads.map((h) => `@${h}`).join(', ')}`);
    lines.push('> 模式: 100% 只读反挖（未写入 `smart_accounts`，仅供主人人工审核拍板）');
    lines.push('');
  }
  lines.push('| Handle | Followers | Following | Hits | Hit Launchpads | Risk Flags | Recommendation |');
  lines.push('| --- | ---: | ---: | ---: | --- | --- | --- |');
  if (candidates.length === 0) {
    lines.push('| _(无符合共现门槛的候选猎手)_ | - | - | 0 | - | - | - |');
    return lines.join('\n');
  }
  for (const c of candidates) {
    const lps = c.hit_launchpads.map((h) => `@${h}`).join(', ');
    const flags = c.risk_flags.join(', ');
    lines.push(
      `| @${c.handle} | ${c.followers} | ${c.following} | ${c.hit_count} | ${lps} | ${flags} | ${c.recommendation} |`,
    );
  }
  return lines.join('\n');
}

/**
 * Pure, read-only co-occurrence miner across early mention authors & followers of cold launchpads.
 */
export async function mineLaunchpadEarlyScouts(
  opts: LaunchpadScoutMinerOptions,
): Promise<LaunchpadScoutMinerResult> {
  const launchpads = Array.from(new Set(opts.launchpadHandles.map((h) => normHandle(h)).filter(Boolean)));
  const existingSet = new Set<string>();
  for (const h of opts.existingSmartHandles ?? []) {
    const clean = normHandle(h);
    if (clean) existingSet.add(clean);
  }
  const selfSet = new Set(launchpads);
  const apiKey = String(opts.twitterApiIoKey || '').trim();
  const minHits = Math.max(1, opts.minHits ?? (launchpads.length >= 2 ? 2 : 1));
  const minFollowers = Math.max(0, opts.minFollowers ?? 200);
  const includeFollowers = opts.includeFollowers !== false;

  const errors: string[] = [];
  if (!apiKey) {
    return {
      scanned_launchpads: launchpads,
      queries_sent: 0,
      excluded_existing_smart: 0,
      excluded_self_official: 0,
      candidates: [],
      markdown: formatMinedScoutsMarkdown([], launchpads),
      errors: ['missing_api_key'],
    };
  }
  if (launchpads.length === 0) {
    return {
      scanned_launchpads: [],
      queries_sent: 0,
      excluded_existing_smart: 0,
      excluded_self_official: 0,
      candidates: [],
      markdown: formatMinedScoutsMarkdown([], []),
      errors: [],
    };
  }

  let queriesSent = 0;
  const excludedExistingSet = new Set<string>();
  const excludedSelfSet = new Set<string>();
  const accMap = new Map<string, CandidateAccumulator>();

  const recordHit = (
    rawHandle: string,
    launchpad: string,
    source: MinedScoutSource,
    meta: { displayName?: string; bio?: string; followers?: number; following?: number },
  ) => {
    const h = normHandle(rawHandle);
    if (!h || HARD_INFRA_HANDLES.has(h) || isMajorInfraOrChainHandle(h)) return;
    if (selfSet.has(h)) {
      excludedSelfSet.add(h);
      return;
    }
    if (existingSet.has(h)) {
      excludedExistingSet.add(h);
      return;
    }
    let acc = accMap.get(h);
    if (!acc) {
      acc = {
        handle: h,
        displayName: String(meta.displayName || h).trim(),
        bio: String(meta.bio || '').trim(),
        followers: Math.max(0, Number(meta.followers || 0) || 0),
        following: Math.max(0, Number(meta.following || 0) || 0),
        hitLaunchpads: new Set(),
        sources: new Set(),
      };
      accMap.set(h, acc);
    } else {
      if (!acc.bio && meta.bio) acc.bio = String(meta.bio).trim();
      if (acc.displayName === acc.handle && meta.displayName) acc.displayName = String(meta.displayName).trim();
      if (Number(meta.followers || 0) > acc.followers) acc.followers = Math.floor(Number(meta.followers));
      if (Number(meta.following || 0) > acc.following) acc.following = Math.floor(Number(meta.following));
    }
    acc.hitLaunchpads.add(launchpad);
    acc.sources.add(source);
  };

  for (const lp of launchpads) {
    const q = `(@${lp} OR "${lp}") -from:${lp} -is:retweet`;
    queriesSent += 1;
    const searchRes = await searchTweetsByKeywordViaTwitterApiIo(q, {
      twitterApiIoKey: apiKey,
      queryType: 'Latest',
      maxTweets: opts.maxTweetsPerLaunchpad ?? 20,
      timeoutMs: opts.timeoutMs,
      fetchFn: opts.fetchFn,
    });
    if (!searchRes.ok && searchRes.error) {
      errors.push(`search:${lp}:${searchRes.error}`);
    } else {
      for (const tw of searchRes.tweets) {
        const prof = searchRes.authorProfiles.get(tw.author);
        recordHit(tw.author, lp, 'tweet_mention', {
          displayName: prof?.name,
          bio: prof?.bio,
          followers: prof?.followers,
          following: prof?.following,
        });
      }
    }

    if (includeFollowers) {
      queriesSent += 1;
      const folRes = await fetchUserFollowersViaTwitterApiIo(lp, {
        twitterApiIoKey: apiKey,
        limit: opts.maxFollowersPerLaunchpad ?? 40,
        timeoutMs: opts.timeoutMs,
        fetchFn: opts.fetchFn,
      });
      if (!folRes.ok && folRes.error) {
        errors.push(`followers:${lp}:${folRes.error}`);
      } else {
        for (const u of folRes.users) {
          recordHit(u.handle, lp, 'follower', {
            displayName: u.name,
            bio: u.bio,
            followers: u.followers,
            following: u.following,
          });
        }
      }
    }
  }

  const candidates: MinedScoutCandidate[] = [];
  for (const acc of accMap.values()) {
    if (acc.hitLaunchpads.size < minHits) continue;
    const noiseRisk = classifyScoutNoiseRisk({
      followingCount: acc.following,
      entityType: 'community_hunter',
    });
    const purity = classifyWeb3Purity({
      handle: acc.handle,
      displayName: acc.displayName,
      bio: acc.bio,
    });
    const flags: string[] = [];
    if (noiseRisk.isWideFollowing) flags.push('wide_following(多)');
    if (noiseRisk.isNoisyWatery) flags.push('noisy_watery(水)');
    if (acc.followers < minFollowers) flags.push('low_followers');
    if (purity.web3Purity === 0) flags.push('non_web3_purity');
    const riskFlags = flags.length > 0 ? flags : ['ok'];

    const recommendation: MinedScoutRecommendation =
      noiseRisk.isHighNoiseWatery || purity.web3Purity === 0
        ? 'skip_high_noise'
        : acc.hitLaunchpads.size >= 2 && acc.followers >= minFollowers
          ? 'strong_candidate'
          : 'review_candidate';

    candidates.push({
      handle: acc.handle,
      display_name: acc.displayName,
      bio: acc.bio.slice(0, 180),
      followers: acc.followers,
      following: acc.following,
      hit_count: acc.hitLaunchpads.size,
      hit_launchpads: Array.from(acc.hitLaunchpads).sort(),
      sources: Array.from(acc.sources).sort() as MinedScoutSource[],
      risk_flags: riskFlags,
      recommendation,
    });
  }

  const rankRec = (r: MinedScoutRecommendation) =>
    r === 'strong_candidate' ? 0 : r === 'review_candidate' ? 1 : 2;
  candidates.sort(
    (a, b) =>
      rankRec(a.recommendation) - rankRec(b.recommendation) ||
      b.hit_count - a.hit_count ||
      (a.following || 999999) - (b.following || 999999) ||
      b.followers - a.followers,
  );

  return {
    scanned_launchpads: launchpads,
    queries_sent: queriesSent,
    excluded_existing_smart: excludedExistingSet.size,
    excluded_self_official: excludedSelfSet.size,
    candidates,
    markdown: formatMinedScoutsMarkdown(candidates, launchpads),
    errors,
  };
}
