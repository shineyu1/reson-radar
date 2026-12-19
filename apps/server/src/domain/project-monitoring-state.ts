/**
 * Reson V2.1 — Frontend Monitoring Semantic Contract & Dewatered Endorsements Helper (`<= 240L`).
 * Clearly separates:
 * - `tracked_realtime`: user-tracked or Level 4 sniper (45s realtime)
 * - `featured_active`: curated featured pool monitoring
 * - `observation_tiered`: Grade-B low-frequency 3d/7d/14d patrol (NOT truly inactive!)
 * - `archived_silent`: >14d all-3-signal silent archival (paused 0-polling; 1-click "+Track" unfreezes)
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { classifyScoutQuality, computeDiscoverySignalTier, type ScoutQualityInput } from '@reson/tools';
import { isTrueSilenceZombie, type ProjectVitalityResult, type RevivalGuardRow } from './project-vitality-policy.js';

export { isTrueSilenceZombie };

export type MonitoringMode =
  | 'tracked_realtime'
  | 'featured_active'
  | 'observation_tiered'
  | 'archived_silent'
  | 'archived_filtered';

export type EmptyFeedReason =
  | 'none'
  | 'observation_low_freq_untracked'
  | 'archived_silent_paused'
  | 'archived_filtered_paused'
  | 'no_recent_tweets';

export interface VitalitySignalsDto {
  tweet_active: boolean;
  follower_growth_active: boolean;
  community_active: boolean;
  last_vitality_at: string | null;
}

export interface ProjectMonitoringStateDto {
  mode: MonitoringMode;
  poll_cadence_days: number | null;
  is_truly_inactive: boolean;
  empty_feed_reason: EmptyFeedReason;
  label_zh: string;
  label_en: string;
  hint_zh: string;
  hint_en: string;
  vitality_signals: VitalitySignalsDto;
}

export function buildProjectMonitoringState(input: {
  poolTier?: string | null;
  grade?: string | null;
  healthStatus?: string | null;
  zombieFlaggedAt?: string | null;
  poolReasonZh?: string | null;
  poolReasonEn?: string | null;
  tokenStatus?: string | null;
  sybilStatus?: string | null;
  boughtAccountScore?: number | null;
  userWorkState?: string | null;
  hasRecentFeed: boolean;
  vitality: ProjectVitalityResult;
}): ProjectMonitoringStateDto {
  const tier = String(input.poolTier || '').trim().toLowerCase();
  const work = String(input.userWorkState || '').trim().toLowerCase();
  const isArchiveTier = tier === 'archived' || tier === 'wild' || tier === 'dropped';
  const isUserTracked = ['tracking', 'participated', 'claimable'].includes(work);

  const vitality_signals: VitalitySignalsDto = {
    tweet_active: input.vitality.tweet_active,
    follower_growth_active: input.vitality.follower_growth_active,
    community_active: input.vitality.community_active,
    last_vitality_at: input.vitality.last_vitality_at,
  };

  if (isArchiveTier) {
    const guardRow: RevivalGuardRow = {
      pool_tier: tier,
      grade: input.grade,
      health_status: input.healthStatus,
      zombie_flagged_at: input.zombieFlaggedAt,
      pool_reason_zh: input.poolReasonZh,
      pool_reason_en: input.poolReasonEn,
      token_status: input.tokenStatus,
      sybil_status: input.sybilStatus,
      bought_account_score: input.boughtAccountScore,
    };
    if (isTrueSilenceZombie(guardRow)) {
      return {
        mode: 'archived_silent',
        poll_cadence_days: null,
        is_truly_inactive: true,
        empty_feed_reason: input.hasRecentFeed ? 'none' : 'archived_silent_paused',
        label_zh: '三信号停更归档',
        label_en: 'Archived (3-Signal Silent)',
        hint_zh: '该标的已连续超 14 天官推/粉丝/圈内全静默而暂停轮询，点「+追踪」可立即解冻并抓取最新动态',
        hint_en: 'Polling paused after >14d silence across tweets, followers, and smart-money activity. Click "+Track" to unfreeze and fetch updates now.',
        vitality_signals,
      };
    }
    const reasonZh = String(input.poolReasonZh || '').trim();
    const reasonEn = String(input.poolReasonEn || '').trim();
    return {
      mode: 'archived_filtered',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: input.hasRecentFeed ? 'none' : 'archived_filtered_paused',
      label_zh: '规则过滤归档',
      label_en: 'Filtered Archive',
      hint_zh: reasonZh || '该标的因规则过滤已归档暂停监控',
      hint_en: reasonEn || 'Archived by filtering rules; monitoring is paused.',
      vitality_signals,
    };
  }

  if (tier === 'tracked' || isUserTracked) {
    return {
      mode: 'tracked_realtime',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: input.hasRecentFeed ? 'none' : 'no_recent_tweets',
      label_zh: '实时追踪中（45秒监控）',
      label_en: 'Realtime Tracking (45s)',
      hint_zh: input.hasRecentFeed
        ? '已开启 45 秒实时监控，官推重要进展将第一时间沉淀与提醒'
        : '已开启 45 秒实时监控，该标的近期暂无新官推动态',
      hint_en: input.hasRecentFeed
        ? '45s realtime monitoring is active for official updates.'
        : '45s realtime monitoring is active; no recent official tweets yet.',
      vitality_signals,
    };
  }

  if (tier === 'featured') {
    return {
      mode: 'featured_active',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: input.hasRecentFeed ? 'none' : 'no_recent_tweets',
      label_zh: '高优精选监控中',
      label_en: 'Featured Active Monitoring',
      hint_zh: input.hasRecentFeed
        ? '处于高优精选池持续监控中，点「+追踪」可升级至 45 秒实时提醒'
        : '处于高优精选池监控中，暂未检测到近期官推更新，点「+追踪」可升级至 45 秒实时监控',
      hint_en: input.hasRecentFeed
        ? 'Actively monitored in Featured pool; click "+Track" for 45s realtime alerts.'
        : 'Actively monitored in Featured pool; no recent official tweets detected yet.',
      vitality_signals,
    };
  }

  const cadenceDays = input.vitality.poll_step_days;
  return {
    mode: 'observation_tiered',
    poll_cadence_days: cadenceDays,
    is_truly_inactive: false,
    empty_feed_reason: input.hasRecentFeed ? 'none' : 'observation_low_freq_untracked',
    label_zh: `低频观察（${cadenceDays}天巡检）`,
    label_en: `Low-Freq Observation (${cadenceDays}d cycle)`,
    hint_zh: `当前为 B 级低频观察（每 ${cadenceDays} 天巡检），点「+追踪」立即开启 45 秒实时动态监控`,
    hint_en: `Currently in Grade-B low-frequency observation (every ${cadenceDays}d). Click "+Track" to enable 45s realtime monitoring.`,
    vitality_signals,
  };
}

export interface DewateredEndorsementsDto {
  total: number;
  s_count: number;
  a_count: number;
  b_count: number;
  insider_count: number;
  watery_filtered_count: number;
  new_7d_count: number;
  summary_zh: string;
  summary_en: string;
}

const TRUE_INST_ENTITY_TYPES = new Set(['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder']);

export function loadDewateredEndorsements(
  intelDb: DatabaseSync,
  handle: string,
  nowMs: number,
  firstDiscoverer?: string | null,
): DewateredEndorsementsDto {
  const target = String(handle || '').trim().toLowerCase();
  const cutoff7dMs = nowMs - 7 * 86_400_000;
  let rows: Array<{
    eh?: string; tier?: string; entity_type?: string; pinned_immune?: number; status?: string;
    last_seen_at?: string; noise_ratio?: number; sample_count?: number;
  }> = [];

  try {
    rows = intelDb.prepare(`
      SELECT LOWER(e.entity_handle) AS eh, COALESCE(MAX(s.tier), 'B') AS tier,
             COALESCE(MAX(s.entity_type), 'community_hunter') AS entity_type,
             COALESCE(MAX(s.pinned_immune), 0) AS pinned_immune,
             COALESCE(MAX(s.status), 'active') AS status,
             MAX(e.last_seen_at) AS last_seen_at,
             COALESCE(MAX(c.noise_ratio), 0) AS noise_ratio, COALESCE(MAX(c.sample_count), 0) AS sample_count
      FROM endorsement_edges e
      LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
      LEFT JOIN compounding_source_scores c ON LOWER(c.handle) = LOWER(e.entity_handle)
      WHERE LOWER(e.target_handle) = LOWER(?) GROUP BY LOWER(e.entity_handle)
    `).all(handle) as typeof rows;
  } catch {
    try {
      rows = intelDb.prepare(`
        SELECT LOWER(e.entity_handle) AS eh, COALESCE(MAX(s.tier), 'B') AS tier,
               COALESCE(MAX(s.entity_type), 'community_hunter') AS entity_type,
               COALESCE(MAX(s.pinned_immune), 0) AS pinned_immune,
               COALESCE(MAX(s.status), 'active') AS status,
               MAX(e.last_seen_at) AS last_seen_at
        FROM endorsement_edges e LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
        WHERE LOWER(e.target_handle) = LOWER(?) GROUP BY LOWER(e.entity_handle)
      `).all(handle) as typeof rows;
    } catch { rows = []; }
  }

  const seen = new Set(rows.map((r) => String(r.eh || '').trim().toLowerCase()).filter(Boolean));
  const disc = String(firstDiscoverer || '').trim().replace(/^@+/, '').toLowerCase();
  if (disc && disc !== target && !disc.includes(':') && !isDisabledSmartAccountHandle(disc) && !seen.has(disc)) {
    try {
      const cols = new Set((intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
      const hExpr = cols.has('hygiene_tier') ? `COALESCE(hygiene_tier, '')` : `''`;
      const d = intelDb.prepare(`
        SELECT LOWER(handle) AS eh, COALESCE(tier, 'A') AS tier, COALESCE(entity_type, 'community_hunter') AS entity_type,
               COALESCE(pinned_immune, 0) AS pinned_immune, ${hExpr} AS hygiene_tier, COALESCE(status, 'active') AS status
        FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1
      `).get(disc) as { eh?: string; tier?: string; entity_type?: string; pinned_immune?: number; hygiene_tier?: string; status?: string } | undefined;
      if (d && String(d.status || '').toLowerCase() === 'active' && String(d.hygiene_tier || '').toLowerCase() !== 'watery') {
        rows.push({ eh: d.eh || disc, tier: d.tier, entity_type: d.entity_type, pinned_immune: d.pinned_immune, status: d.status });
      }
    } catch { /* minimal schema */ }
  }

  let sCount = 0; let aCount = 0; let bCount = 0; let insiderCount = 0; let wateryFilteredCount = 0; let new7dCount = 0;
  const scouts: Array<ScoutQualityInput & { isRecent7d?: boolean }> = [];

  for (const r of rows) {
    const eh = String(r.eh || '').trim().toLowerCase();
    const st = String(r.status || 'active').toLowerCase();
    if (!eh || eh === target || isDisabledSmartAccountHandle(eh) || ['paused', 'rejected', 'demoted', 'inactive'].includes(st)) continue;
    const tierUp = String(r.tier || 'B').toUpperCase();
    const etLower = String(r.entity_type || 'community_hunter').toLowerCase();
    const seenMs = r.last_seen_at ? Date.parse(r.last_seen_at) : NaN;
    const isRecent7d = Number.isFinite(seenMs) && seenMs >= cutoff7dMs;
    const inp: ScoutQualityInput & { isRecent7d?: boolean } = {
      tier: tierUp, entityType: etLower, pinnedImmune: Number(r.pinned_immune || 0) === 1,
      noiseRatio: Number(r.noise_ratio || 0), sampleCount: Number(r.sample_count || 0), isRecent7d,
    };
    const q = classifyScoutQuality(inp);
    inp.isRecent7d = q.quality !== 'watery' && isRecent7d;
    scouts.push(inp);
    if (q.quality === 'watery') {
      wateryFilteredCount += 1;
    } else {
      if (TRUE_INST_ENTITY_TYPES.has(etLower)) insiderCount += 1;
      if (tierUp === 'S') sCount += 1;
      else if (tierUp === 'A') aCount += 1;
      else bCount += 1;
      if (isRecent7d) new7dCount += 1;
    }
  }

  const validTotal = sCount + aCount + bCount;
  const clampedNew7d = Math.min(validTotal, new7dCount);
  const tierEval = computeDiscoverySignalTier({ scouts });
  const summaryZh = clampedNew7d > 0
    ? tierEval.summaryZh.replace(/近\s*7\s*日新增\s*\d+\s*位/, `近 7 日新增 ${clampedNew7d} 位`)
    : tierEval.summaryZh.replace(/（近\s*7\s*日新增\s*\d+\s*位）/g, '');
  const summaryEn = clampedNew7d > 0
    ? tierEval.summaryEn.replace(/\d+\s+new in 7d/, `${clampedNew7d} new in 7d`)
    : tierEval.summaryEn.replace(/\s*\(\d+\s+new in 7d\)/g, '');
  return {
    total: validTotal + wateryFilteredCount,
    s_count: sCount,
    a_count: aCount,
    b_count: bCount,
    insider_count: insiderCount,
    watery_filtered_count: wateryFilteredCount,
    new_7d_count: clampedNew7d,
    summary_zh: summaryZh,
    summary_en: summaryEn,
  };
}
