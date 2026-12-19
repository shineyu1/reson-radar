/**
 * Reson V2.1 — Pure SSOT Lifecycle Policy (`<= 280L`, zero SQL):
 * Single authoritative source for:
 * 1. Observation tiered polling cadence (3d -> 7d -> 14d)
 * 2. Three-signal vitality evaluation (official tweets, follower surge e.g. 5->62, smart-money/mentions)
 * 3. Unified archival decision (`observation`/`parked` 14d all-3-silent; `featured` 21d; `tracked` immune)
 * 4. Terminal/blacklist revival guard
 */

import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';

export const DAY_MS = 86_400_000;
export const VITALITY_SILENCE_WINDOW_MS = 14 * DAY_MS;
export const FEATURED_SILENCE_WINDOW_MS = 21 * DAY_MS;
export const OBS_STEP_3D_MS = 3 * DAY_MS;
export const OBS_STEP_7D_MS = 7 * DAY_MS;
export const OBS_STEP_14D_MS = 14 * DAY_MS;

export const FOLLOWER_SURGE_MIN_RATIO = 3;
export const FOLLOWER_SURGE_MIN_DELTA = 30;
export const FOLLOWER_MID_BASE_MIN_RATIO = 1.5;
export const FOLLOWER_MID_BASE_MIN_DELTA = 500;
export const FOLLOWER_14D_SNAP_MIN_DELTA = 30;
export const FOLLOWER_14D_SNAP_MIN_PCT = 0.25;

export type ObservationPollStepDays = 3 | 7 | 14;
export type ObservationPoolSubTag = 'obs_step_3d' | 'obs_step_7d' | 'obs_step_14d';

export interface FollowerSnapshotPoint { followers: number; captured_at: string; }
export interface FollowerGrowthSignalResult { active: boolean; atIso: string | null; reason: string; ratio: number; delta: number; }
export interface ObservationPollTier { stepDays: ObservationPollStepDays; pollIntervalMs: number; poolSubTag: ObservationPoolSubTag; }
export interface ProjectVitalityInput {
  handle: string; last_tweet_at?: string | null; first_seen_at?: string | null; created_at?: string | null;
  updated_at?: string | null; account_created_at?: string | null; first_seen_followers?: number | null;
  current_followers?: number | null; last_manual_refresh_at?: string | null;
}

export interface ProjectVitalityResult {
  tweet_active: boolean;
  follower_growth_active: boolean;
  community_active: boolean;
  last_tweet_at: string | null;
  follower_growth_at: string | null;
  last_community_at: string | null;
  last_vitality_at: string | null;
  all_three_silent_14d: boolean;
  poll_step_days: ObservationPollStepDays;
  poll_interval_ms: number;
  pool_sub_tag: ObservationPoolSubTag;
}

export interface VitalityBatchLookups {
  latestArtifactTweetAt: Map<string, string>;
  snapshotsByHandle: Map<string, FollowerSnapshotPoint[]>;
  latestCommunityAt: Map<string, string>;
}

const FUTURE_SKEW_MS = 5 * 60_000;

const TERMINAL_ARCHIVE_REASON_RE =
  /主代币已完成\s*TGE|上线现货流通|代币已上线|代币已流通|已发币老协议|已成熟\/发币|成熟公链|纯工具|纯\s*B2B|无散户|无早期回报|无发币预期|非加密|泛科技|个人闲聊|买壳|换皮|刷粉|虚假粉丝|水军|仿盘|钓鱼|诈骗|貔貅|资金盘|\b(?:post[-\s]?tge|token\s+live|already\s+launched\s+token|pure\s+tool|b2b\s+only|no\s+retail|non[-\s]?crypto|bought\s+account|sybil|suspected_farm|scam|phishing|honeypot)\b/i;

const SILENCE_ARCHIVE_REASON_RE =
  /停更|静默|无新动态|无新推|无官推更新|无新增有效背书|退池归海|退回广域大海|单点弱信号|僵尸|\b(?:inactive|silent|stale|zombie|no\s+tweets|retired\s+to\s+wild|wild\s+ocean)\b/i;

export function parseValidTimestampMs(raw: string | null | undefined, nowMs: number): number | null {
  const s = String(raw || '').trim();
  if (!s) return null;
  const ms = Date.parse(s);
  if (!Number.isFinite(ms) || ms <= 0 || ms > nowMs + FUTURE_SKEW_MS) return null;
  return ms;
}

export function maxTimestampMs(values: ReadonlyArray<string | null | undefined>, nowMs: number): number | null {
  let best: number | null = null;
  for (const v of values) {
    const ms = parseValidTimestampMs(v, nowMs);
    if (ms !== null && (best === null || ms > best)) best = ms;
  }
  return best;
}

export function evaluateFollowerGrowthSignal(input: {
  firstSeenFollowers?: number | null;
  currentFollowers?: number | null;
  snapshots?: ReadonlyArray<FollowerSnapshotPoint>;
  updatedAt?: string | null;
  lastManualRefreshAt?: string | null;
  firstSeenAt?: string | null;
  nowMs: number;
}): FollowerGrowthSignalResult {
  const { nowMs } = input;
  const baseFirst = Number(input.firstSeenFollowers || 0);
  const currField = Number(input.currentFollowers || 0);

  const validSnaps = (input.snapshots ?? [])
    .map((s) => ({
      followers: Number(s.followers || 0),
      captured_at: String(s.captured_at || '').trim(),
      ms: parseValidTimestampMs(s.captured_at, nowMs),
    }))
    .filter((s): s is { followers: number; captured_at: string; ms: number } => s.followers > 0 && s.ms !== null)
    .sort((a, b) => a.ms - b.ms);

  const latestSnap = validSnaps.length > 0 ? validSnaps[validSnaps.length - 1]! : null;
  const effectiveCurrent = Math.max(currField, latestSnap?.followers ?? 0);
  const cutoff14dMs = nowMs - VITALITY_SILENCE_WINDOW_MS;

  if (latestSnap && latestSnap.ms >= cutoff14dMs) {
    const within14d = validSnaps.filter((s) => s.ms >= cutoff14dMs);
    const before14d = validSnaps.filter((s) => s.ms < cutoff14dMs);
    const refFollowers = within14d.length >= 2
      ? within14d[0]!.followers
      : before14d.length >= 1
        ? before14d[before14d.length - 1]!.followers
        : baseFirst > 0 ? baseFirst : 0;
    const peakFol = Math.max(latestSnap.followers, currField);
    if (refFollowers > 0) {
      const delta = peakFol - refFollowers;
      const pct = delta / refFollowers;
      if (delta >= FOLLOWER_14D_SNAP_MIN_DELTA && pct >= FOLLOWER_14D_SNAP_MIN_PCT) {
        const atMs = currField > latestSnap.followers
          ? (parseValidTimestampMs(input.updatedAt, nowMs) ?? latestSnap.ms)
          : latestSnap.ms;
        return {
          active: true,
          atIso: new Date(atMs).toISOString(),
          reason: `snapshot_14d_surge:${refFollowers}->${peakFol}`,
          ratio: Math.round((peakFol / refFollowers) * 100) / 100,
          delta,
        };
      }
    }
  }

  if (baseFirst > 0 && effectiveCurrent > baseFirst) {
    const delta = effectiveCurrent - baseFirst;
    const ratio = effectiveCurrent / baseFirst;
    const hitTier = (delta >= FOLLOWER_SURGE_MIN_DELTA && ratio >= FOLLOWER_SURGE_MIN_RATIO)
      || (delta >= FOLLOWER_MID_BASE_MIN_DELTA && ratio >= FOLLOWER_MID_BASE_MIN_RATIO);
    if (hitTier) {
      const atMs =
        latestSnap?.ms ??
        parseValidTimestampMs(input.lastManualRefreshAt, nowMs) ??
        parseValidTimestampMs(input.updatedAt, nowMs) ??
        parseValidTimestampMs(input.firstSeenAt, nowMs) ??
        nowMs;
      return {
        active: true,
        atIso: new Date(atMs).toISOString(),
        reason: `baseline_surge:${baseFirst}->${effectiveCurrent}`,
        ratio: Math.round(ratio * 100) / 100,
        delta,
      };
    }
  }

  const fallbackRatio = baseFirst > 0 && effectiveCurrent > 0 ? Math.round((effectiveCurrent / baseFirst) * 100) / 100 : 1;
  return {
    active: false,
    atIso: null,
    reason: 'no_significant_growth',
    ratio: fallbackRatio,
    delta: baseFirst > 0 && effectiveCurrent > 0 ? effectiveCurrent - baseFirst : 0,
  };
}

export function resolveObservationPollTier(
  lastVitalityAt: string | null | undefined,
  firstSeenAt: string | null | undefined,
  nowMs = Date.now(),
): ObservationPollTier {
  const refMs = parseValidTimestampMs(lastVitalityAt, nowMs) ?? parseValidTimestampMs(firstSeenAt, nowMs);
  if (refMs === null) return { stepDays: 3, pollIntervalMs: OBS_STEP_3D_MS, poolSubTag: 'obs_step_3d' };
  const ageMs = Math.max(0, nowMs - refMs);
  if (ageMs <= OBS_STEP_3D_MS) return { stepDays: 3, pollIntervalMs: OBS_STEP_3D_MS, poolSubTag: 'obs_step_3d' };
  if (ageMs <= OBS_STEP_7D_MS) return { stepDays: 7, pollIntervalMs: OBS_STEP_7D_MS, poolSubTag: 'obs_step_7d' };
  return { stepDays: 14, pollIntervalMs: OBS_STEP_14D_MS, poolSubTag: 'obs_step_14d' };
}

export function computeProjectVitalityFromLookups(
  proj: ProjectVitalityInput,
  lookups: VitalityBatchLookups,
  nowMs = Date.now(),
  opts: { emptyTweetsConfirmed?: boolean } = {},
): ProjectVitalityResult {
  const key = String(proj.handle || '').trim().replace(/^@+/, '').toLowerCase();
  const tweetMs = maxTimestampMs([proj.last_tweet_at, lookups.latestArtifactTweetAt.get(key)], nowMs);
  const tweetActive = tweetMs !== null && nowMs - tweetMs <= VITALITY_SILENCE_WINDOW_MS;

  const followerSig = evaluateFollowerGrowthSignal({
    firstSeenFollowers: proj.first_seen_followers,
    currentFollowers: proj.current_followers,
    snapshots: lookups.snapshotsByHandle.get(key),
    updatedAt: proj.updated_at,
    lastManualRefreshAt: proj.last_manual_refresh_at,
    firstSeenAt: proj.first_seen_at,
    nowMs,
  });

  const communityMs = parseValidTimestampMs(lookups.latestCommunityAt.get(key), nowMs);
  const communityActive = communityMs !== null && nowMs - communityMs <= VITALITY_SILENCE_WINDOW_MS;

  const lastVitalityMs = maxTimestampMs(
    [
      tweetMs !== null ? new Date(tweetMs).toISOString() : null,
      followerSig.active ? followerSig.atIso : null,
      communityMs !== null ? new Date(communityMs).toISOString() : null,
    ],
    nowMs,
  );
  const lastVitalityAt = lastVitalityMs !== null ? new Date(lastVitalityMs).toISOString() : null;

  let allThreeSilent14d = false;
  if (!tweetActive && !followerSig.active && !communityActive) {
    if (lastVitalityMs !== null) {
      allThreeSilent14d = nowMs - lastVitalityMs > VITALITY_SILENCE_WINDOW_MS;
    } else if (opts.emptyTweetsConfirmed) {
      const acctBaseMs = maxTimestampMs([proj.account_created_at, proj.first_seen_at, proj.created_at], nowMs);
      allThreeSilent14d = acctBaseMs !== null && nowMs - acctBaseMs > VITALITY_SILENCE_WINDOW_MS;
    } else {
      const seenBaseMs = maxTimestampMs([proj.first_seen_at, proj.created_at], nowMs);
      allThreeSilent14d = seenBaseMs !== null && nowMs - seenBaseMs > VITALITY_SILENCE_WINDOW_MS;
    }
  }

  const tier = resolveObservationPollTier(lastVitalityAt, proj.first_seen_at || proj.created_at, nowMs);
  return {
    tweet_active: tweetActive,
    follower_growth_active: followerSig.active,
    community_active: communityActive,
    last_tweet_at: tweetMs !== null ? new Date(tweetMs).toISOString() : null,
    follower_growth_at: followerSig.active ? followerSig.atIso : null,
    last_community_at: communityMs !== null ? new Date(communityMs).toISOString() : null,
    last_vitality_at: lastVitalityAt,
    all_three_silent_14d: allThreeSilent14d,
    poll_step_days: tier.stepDays,
    poll_interval_ms: tier.pollIntervalMs,
    pool_sub_tag: tier.poolSubTag,
  };
}

export interface ProjectArchiveDecision {
  shouldArchive: boolean;
  reasonZh: string;
  reasonEn: string;
  fromTier: string;
}

/** Unified SSOT archive gate shared by lifecycle hygiene, observation patrol, and pod3 featured sweep. */
export function evaluateProjectArchiveDecision(input: {
  poolTier?: string | null;
  healthStatus?: string | null;
  milestones?: ReadonlyArray<CalendarMilestoneLike>;
  vitality: ProjectVitalityResult;
  latestSignalAt?: string | null;
  firstSeenAt?: string | null;
  createdAt?: string | null;
  nowMs: number;
}): ProjectArchiveDecision {
  const tier = String(input.poolTier || '').trim().toLowerCase();
  if (tier === 'tracked' || tier === 'archived' || tier === 'wild' || tier === 'dropped') {
    return { shouldArchive: false, reasonZh: '', reasonEn: '', fromTier: tier };
  }
  if (String(input.healthStatus || '').trim().toLowerCase() === 'confirmed_gone') {
    return {
      shouldArchive: true,
      reasonZh: '官方账号已确认失效或停运，退回广域大海',
      reasonEn: 'Official account confirmed gone or inactive; retired to wild',
      fromTier: tier,
    };
  }

  const { nowMs, vitality } = input;
  const milestones = input.milestones ?? [];
  const activeMilestones = milestones.filter((m) => resolveMilestoneStatus(m, nowMs) !== 'ended');
  if (activeMilestones.length > 0) {
    return { shouldArchive: false, reasonZh: '', reasonEn: '', fromTier: tier };
  }

  if (tier === 'observation' || tier === 'parked') {
    if (vitality.all_three_silent_14d) {
      return {
        shouldArchive: true,
        reasonZh: tier === 'parked'
          ? '超14天官推/粉丝/圈内全静默，陈旧种子自动归档'
          : '连续超14天官推/粉丝/聪明钱全静默，自动归档暂停轮询',
        reasonEn: 'All 3 vitality signals silent for >14 days; auto-archived (0-polling)',
        fromTier: tier,
      };
    }
    return { shouldArchive: false, reasonZh: '', reasonEn: '', fromTier: tier };
  }

  // Level 2 (`featured`): unified 21-day threshold
  const tweetMs = parseValidTimestampMs(vitality.last_tweet_at, nowMs);
  const commMs = parseValidTimestampMs(vitality.last_community_at, nowMs);
  const sigMs = parseValidTimestampMs(input.latestSignalAt, nowMs);
  const lastActivityMs = maxTimestampMs([vitality.last_tweet_at, input.latestSignalAt], nowMs)
    ?? maxTimestampMs([input.firstSeenAt, input.createdAt], nowMs);
  const hasRecentCommunity21d = commMs !== null && nowMs - commMs <= FEATURED_SILENCE_WINDOW_MS;
  const hasRecentSignal21d = sigMs !== null && nowMs - sigMs <= FEATURED_SILENCE_WINDOW_MS;

  if (
    !hasRecentCommunity21d &&
    !vitality.follower_growth_active &&
    ((tweetMs !== null && nowMs - tweetMs > FEATURED_SILENCE_WINDOW_MS) ||
      (tweetMs === null && lastActivityMs !== null && nowMs - lastActivityMs > FEATURED_SILENCE_WINDOW_MS))
  ) {
    return {
      shouldArchive: true,
      reasonZh: '超21天无官推更新且无未来节点，自动静默归档',
      reasonEn: 'No official tweet for >21 days and no upcoming milestones; auto-archived',
      fromTier: tier,
    };
  }

  if (milestones.length > 0 && !hasRecentCommunity21d && !hasRecentSignal21d && !vitality.follower_growth_active) {
    let latestEndMs: number | null = null;
    for (const m of milestones) {
      const ems = parseRawTimestampMs(m.ends_at || m.starts_at, nowMs) ?? parseValidTimestampMs(m.ends_at || m.starts_at, nowMs);
      if (ems !== null && (latestEndMs === null || ems > latestEndMs)) latestEndMs = ems;
    }
    const noRecentAct = lastActivityMs === null || nowMs - lastActivityMs > FEATURED_SILENCE_WINDOW_MS;
    if (latestEndMs !== null && nowMs - latestEndMs > VITALITY_SILENCE_WINDOW_MS && noRecentAct) {
      return {
        shouldArchive: true,
        reasonZh: '全部活动窗口已结束且超21天无后续进展，退回广域大海',
        reasonEn: 'All campaign windows ended >14d ago with >21d inactivity; retired to wild',
        fromTier: tier,
      };
    }
  }

  return { shouldArchive: false, reasonZh: '', reasonEn: '', fromTier: tier };
}

export interface RevivalGuardRow {
  pool_tier?: string | null;
  grade?: string | null;
  health_status?: string | null;
  zombie_flagged_at?: string | null;
  pool_reason_zh?: string | null;
  pool_reason_en?: string | null;
  token_status?: string | null;
  sybil_status?: string | null;
  bought_account_score?: number | null;
}

export function isRevivalBlockedProject(row: RevivalGuardRow): { blocked: boolean; reason: string } {
  const health = String(row.health_status || 'healthy').trim().toLowerCase();
  if (health === 'confirmed_gone') return { blocked: true, reason: 'confirmed_gone' };
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  const grade = String(row.grade || '').trim().toUpperCase();
  if (tier === 'dropped' || grade === 'REJECT') return { blocked: true, reason: 'rejected_or_dropped' };
  const tokenStatus = String(row.token_status || '').trim().toLowerCase();
  if (['live', 'launched', 'post_tge', 'tge_done'].includes(tokenStatus)) {
    return { blocked: true, reason: 'post_tge_terminal' };
  }
  if (Number(row.bought_account_score || 0) >= 70 || String(row.sybil_status || '').trim().toLowerCase() === 'suspected_farm') {
    return { blocked: true, reason: 'risk_sybil_or_bought' };
  }
  const reasonText = `${row.pool_reason_zh || ''} ${row.pool_reason_en || ''}`.trim();
  if (reasonText && TERMINAL_ARCHIVE_REASON_RE.test(reasonText)) {
    return { blocked: true, reason: 'terminal_archive_reason' };
  }
  return { blocked: false, reason: 'eligible' };
}

export function isSilenceOrRecoverableArchive(row: RevivalGuardRow): boolean {
  if (String(row.zombie_flagged_at || '').trim()) return true;
  const reasonText = `${row.pool_reason_zh || ''} ${row.pool_reason_en || ''}`.trim();
  return !reasonText || SILENCE_ARCHIVE_REASON_RE.test(reasonText);
}
const ACTIVE_POOL_TIERS = new Set(['observation', 'featured', 'tracked']);
export function isTrueSilenceZombie(row: RevivalGuardRow): boolean {
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  if (ACTIVE_POOL_TIERS.has(tier) || (tier !== 'archived' && tier !== 'wild')) return false;
  return !isRevivalBlockedProject(row).blocked && isSilenceOrRecoverableArchive(row);
}
