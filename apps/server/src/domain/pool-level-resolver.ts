/**
 * Reson V2.1 — 4-Level Active Pool Resolver (`pool_level: 1|2|3|4`, `pool_sub_tag`)
 * & Wild-Ocean (`'wild'` / `'archived'`) Recapture Evaluator (`<= 230` lines).
 *
 * Delegates Level-1 tiered cadence (3d -> 7d -> 14d), follower-surge breakthrough, and
 * archival-to-observation state transitions directly to the SSOT (`project-vitality.ts` & `lifecycle-revive.ts`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';
import {
  DAY_MS,
  assessProjectVitality,
  isRevivalBlockedProject,
  resolveObservationPollTier,
} from './project-vitality.js';
import { reviveArchivedProjectToObservation } from '../scheduler/lifecycle-revive.js';

const HOUR_MS = 3_600_000;

export type ActivePoolLevel = 0 | 1 | 2 | 3 | 4;

export function isWildPoolTier(poolTier: string | null | undefined): boolean {
  const t = String(poolTier || '').trim().toLowerCase();
  return t === 'wild' || t === 'archived' || t === 'dropped';
}

export interface ResolvedPoolLevel {
  pool_level: ActivePoolLevel;
  pool_sub_tag: string;
  poll_interval_ms: number;
}

export function resolveProjectPoolLevel(input: {
  poolTier?: string | null;
  grade?: string | null;
  isUrgent48h?: boolean;
  isWarming?: boolean;
  backingScore?: number;
  milestones?: ReadonlyArray<CalendarMilestoneLike>;
  lastVitalityAt?: string | null;
  firstSeenAt?: string | null;
  nowMs?: number;
}): ResolvedPoolLevel {
  const nowMs = input.nowMs ?? Date.now();
  const tier = String(input.poolTier || '').trim().toLowerCase();
  const grade = String(input.grade || '').trim().toUpperCase();

  // Level 4: 100% manual tracked sniper pool (45s)
  if (tier === 'tracked') {
    return { pool_level: 4, pool_sub_tag: 'tracked_sniper', poll_interval_ms: 45_000 };
  }

  // Wild / archived / dropped: pool_level = 0 (off-radar wild ocean), 0 polling
  if (isWildPoolTier(tier)) {
    return { pool_level: 0, pool_sub_tag: 'wild_ocean', poll_interval_ms: Number.POSITIVE_INFINITY };
  }

  // Level 3: Active ongoing or upcoming milestone within 14 days
  const milestones = input.milestones ?? [];
  let hasOngoingOr48h = Boolean(input.isUrgent48h);
  let hasWindow14d = hasOngoingOr48h;
  for (const m of milestones) {
    const st = resolveMilestoneStatus(m, nowMs);
    if (st === 'ended') continue;
    if (st === 'ongoing' || st === 'live') {
      hasOngoingOr48h = true;
      hasWindow14d = true;
      break;
    }
    const startMs = parseRawTimestampMs(m.starts_at, nowMs);
    const endMs = parseRawTimestampMs(m.ends_at, nowMs);
    const targetMs = startMs ?? endMs;
    if (targetMs !== null && targetMs >= nowMs - HOUR_MS && targetMs - nowMs <= 14 * DAY_MS) {
      hasWindow14d = true;
      if (targetMs - nowMs <= 48 * HOUR_MS) hasOngoingOr48h = true;
    }
  }
  if (hasWindow14d && (tier === 'featured' || tier === 'observation')) {
    return hasOngoingOr48h
      ? { pool_level: 3, pool_sub_tag: 'window_urgent_48h', poll_interval_ms: 3 * 60_000 }
      : { pool_level: 3, pool_sub_tag: 'window_14d', poll_interval_ms: 15 * 60_000 };
  }

  // Level 2: Regular curated featured pool
  if (tier === 'featured') {
    const isHotOrS = grade === 'S' || Boolean(input.isWarming);
    return isHotOrS
      ? { pool_level: 2, pool_sub_tag: 'featured_hot', poll_interval_ms: 20 * 60_000 }
      : { pool_level: 2, pool_sub_tag: 'featured_steady', poll_interval_ms: 60 * 60_000 };
  }

  // Level 1: Observation / parked -> SSOT 3d -> 7d -> 14d tiered polling
  const obsTier = resolveObservationPollTier(input.lastVitalityAt, input.firstSeenAt, nowMs);
  return {
    pool_level: 1,
    pool_sub_tag: obsTier.poolSubTag,
    poll_interval_ms: obsTier.pollIntervalMs,
  };
}

export interface WildRecaptureCheckResult {
  canRecapture: boolean;
  reason: string;
}

/**
 * Checks whether a `'wild'` / `'archived'` / `'dropped'` project can re-enter Level 1 (`observation`)
 * when fresh signals arrive (preserving existing `project_memory`).
 */
export function evaluateWildProjectRecapture(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: { nowMs?: number; hasNewIndependentWebsite?: boolean } = {},
): WildRecaptureCheckResult {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { canRecapture: false, reason: 'invalid_handle' };
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  let row: {
    handle?: string; pool_tier?: string; grade?: string; health_status?: string;
    cooldown_until?: string; released_to_wild_at?: string; updated_at?: string;
    website_url?: string; first_seen_followers?: number | null; current_followers?: number | null;
    first_seen_at?: string; created_at?: string; last_tweet_at?: string;
    token_status?: string; sybil_status?: string; bought_account_score?: number;
    pool_reason_zh?: string; pool_reason_en?: string;
  } | undefined;

  try {
    row = intelDb
      .prepare(
        `SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(grade, '') AS grade,
                COALESCE(health_status, 'healthy') AS health_status,
                COALESCE(cooldown_until, '') AS cooldown_until,
                COALESCE(released_to_wild_at, '') AS released_to_wild_at,
                COALESCE(updated_at, '') AS updated_at, COALESCE(website_url, '') AS website_url,
                first_seen_followers, current_followers, COALESCE(first_seen_at, '') AS first_seen_at,
                COALESCE(created_at, '') AS created_at, COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(token_status, '') AS token_status, COALESCE(sybil_status, '') AS sybil_status,
                COALESCE(bought_account_score, 0) AS bought_account_score,
                COALESCE(pool_reason_zh, '') AS pool_reason_zh, COALESCE(pool_reason_en, '') AS pool_reason_en
         FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(handle) as typeof row;
  } catch {
    try {
      row = intelDb
        .prepare(
          `SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(cooldown_until, '') AS cooldown_until,
                  COALESCE(released_to_wild_at, '') AS released_to_wild_at,
                  COALESCE(updated_at, '') AS updated_at, COALESCE(website_url, '') AS website_url
           FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
        )
        .get(handle) as typeof row;
    } catch {
      try {
        row = intelDb
          .prepare(
            `SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(cooldown_until, '') AS cooldown_until,
                    '' AS released_to_wild_at, COALESCE(updated_at, '') AS updated_at, COALESCE(website_url, '') AS website_url
             FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
          )
          .get(handle) as typeof row;
      } catch {
        return { canRecapture: true, reason: 'minimal_schema' };
      }
    }
  }
  if (!row) return { canRecapture: true, reason: 'new_project' };

  const tier = String(row.pool_tier || '').toLowerCase();
  if (!isWildPoolTier(tier)) {
    return { canRecapture: false, reason: 'already_in_active_pool' };
  }

  // Breakthrough 1: newly attached independent website
  if (opts.hasNewIndependentWebsite && !String(row.website_url || '').trim()) {
    return { canRecapture: true, reason: 'breakthrough_new_website' };
  }

  // Breakthrough 2: >= 2 new S-tier/pinned smart follows since retirement
  const retiredSince = row.released_to_wild_at || row.updated_at || '';
  try {
    const cnt = intelDb
      .prepare(
        `SELECT COUNT(DISTINCT LOWER(e.entity_handle)) AS c
         FROM endorsement_edges e
         INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE LOWER(e.target_handle) = ?
           AND COALESCE(e.first_seen_at, '') > ?
           AND COALESCE(s.web3_purity, 1) != 0
           AND (s.pinned_immune = 1 OR UPPER(s.tier) = 'S')`,
      )
      .get(handle, retiredSince) as { c?: number } | undefined;
    if (Number(cnt?.c || 0) >= 2) {
      return { canRecapture: true, reason: 'breakthrough_elite_resonance' };
    }
  } catch { /* ignore */ }

  // Breakthrough 3 (SSOT Channel A): significant follower surge (e.g. 5 -> 62) bypasses cooldown
  if (!isRevivalBlockedProject(row).blocked) {
    const vit = assessProjectVitality(
      intelDb,
      {
        handle: row.handle || handle,
        last_tweet_at: row.last_tweet_at,
        first_seen_at: row.first_seen_at,
        created_at: row.created_at,
        updated_at: row.updated_at,
        first_seen_followers: row.first_seen_followers,
        current_followers: row.current_followers,
      },
      nowMs,
    );
    if (vit.follower_growth_active) {
      return { canRecapture: true, reason: 'breakthrough_follower_surge' };
    }
  }

  // Cooldown expired -> open for recapture
  if (!row.cooldown_until || row.cooldown_until <= nowIso) {
    return { canRecapture: true, reason: 'cooldown_expired' };
  }

  return { canRecapture: false, reason: 'cooldown_active' };
}

/**
 * Transitions a wild/archived/dropped project back to Level 1 (`observation`) while preserving `project_memory`.
 * Delegates the actual DB transition to the SSOT `reviveArchivedProjectToObservation`.
 */
export function recaptureWildProjectToObservation(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: { nowMs?: number; reasonZh?: string; hasNewIndependentWebsite?: boolean; websiteUrl?: string } = {},
): { recaptured: boolean; reason: string } {
  const check = evaluateWildProjectRecapture(intelDb, rawHandle, opts);
  if (!check.canRecapture) return { recaptured: false, reason: check.reason };

  const res = reviveArchivedProjectToObservation(intelDb, rawHandle, {
    channel: check.reason === 'breakthrough_follower_surge' ? 'follower_surge' : 'wild_recapture',
    reasonZh: opts.reasonZh || `广域重捕触发（${check.reason}），保留历史底稿重新进入 1 级观察池`,
    reasonEn: `Recaptured from wild ocean (${check.reason}) into Level 1 observation pool.`,
    actor: 'wild_recapture',
    websiteUrl: opts.websiteUrl,
    nowMs: opts.nowMs,
    allowFromDropped: true,
  });
  return { recaptured: res.revived, reason: res.revived ? check.reason : res.reason };
}

/**
 * Sets `cooldown_until` when AI gate rejects/drops a project (+14d) or retires to `'wild'` (+7d).
 */
export function setProjectCooldown(
  intelDb: DatabaseSync,
  handle: string,
  days: number,
  nowMs = Date.now(),
): void {
  const untilIso = new Date(nowMs + days * DAY_MS).toISOString();
  try {
    intelDb.prepare(`UPDATE projects SET cooldown_until = ? WHERE LOWER(handle) = LOWER(?)`).run(untilIso, handle);
  } catch { /* minimal schema without cooldown_until */ }
}
