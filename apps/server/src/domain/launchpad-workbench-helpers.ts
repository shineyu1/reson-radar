/**
 * Launchpad Workbench Types, Loaders & Tab/Filter Partition Helpers (`<= 240L`).
 * Keeps `launchpad-workbench.ts` strictly `<= 400L`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  LAUNCHPAD_CHAINS,
  type LaunchpadDeploymentInfo,
  type LaunchpadMatchStatus,
  type LaunchpadReadinessResult,
} from '@reson/core';

export type LaunchpadWorkbenchTab = 'overview' | 'upcoming' | 'new' | 'open' | 'mature' | 'tracked';

export interface RecentMaterialDelta {
  kind: string;
  label_zh: string;
  source_channel: string;
  occurred_at: string;
  received_at: string;
}

export interface LaunchpadWorkbenchItem {
  id: string;
  canonical_id: string;
  name: string;
  x_handle: string;
  avatar_url: string;
  website: string;
  chains: string[];
  primary_chain: string;
  tier: 'head' | 'standard' | 'emerging';
  grade: string;
  pool_tier: string;
  match_status: LaunchpadMatchStatus;
  aliases: string[];
  deployments: LaunchpadDeploymentInfo[];
  one_liner_zh: string;
  first_recorded_at: string;
  last_material_change_at: string;
  is_historical_backfill: boolean;
  readiness: LaunchpadReadinessResult;
  recent_changes: RecentMaterialDelta[];
  latest_event: {
    id: string;
    mode_name: string;
    summary_zh: string;
    event_stage: string;
    event_kind: string;
    source_channel: string;
    published_at: string;
    received_at: string;
    source_url: string;
  } | null;
  events_7d_count: number;
  mentions_72h_scouts: number;
  follows_72h_scouts: number;
  playing_now_score: number;
  monitoring: {
    tier: string;
    health_status: string;
    last_success_at: string;
    rate_limit_until: string;
    last_error: string;
    is_stale: boolean;
    core_status: 'confirmed' | 'nominated' | 'standard' | 'rejected';
    core_reason_zh: string;
  };
  is_tracked: boolean;
  is_unread: boolean;
  is_mature_verified: boolean;
  recommendation_evidence_zh: string[];
}

export interface LaunchpadWorkbenchQuery {
  tab?: string;
  chain?: string;
  days?: string;
  readState?: string;
  q?: string;
  page?: number;
  pageSize?: number;
  userId?: string | null;
  nowMs?: number;
}

export const WORKBENCH_CHAIN_LABELS = new Map<string, string>([
  ...LAUNCHPAD_CHAINS.map((c): [string, string] => [c.slug, c.label]),
  ['multi', '多链'],
  ['unknown', '链待定'],
]);
export const WORKBENCH_HARD_GARBAGE_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam|空号个人账号/i;

const NON_PLATFORM_OPEN_MILESTONE_RE =
  /建号|账号创建|账号注册|创号|联名|nft|pfp|白名单抽奖|抽奖|空投活动|ama|twitter\s*space|spaces?|直播|社区活动|giveaway|collab|merch|podcast|account[\s_-]*creat|joined[\s_-]*x|genesis[\s_-]*nft/i;

const PLATFORM_OPEN_MILESTONE_RE =
  /主网|公众开放|正式开放|公测开放|平台开放|发射台开放|平台上线|主网上线|开盘|正式上线|上线发射|mainnet|public[\s_-]*(?:open|launch|beta|release)|platform[\s_-]*(?:open|launch)|launchpad[\s_-]*(?:open|launch)|go[\s_-]*live|official[\s_-]*launch|public[\s_-]*access|\blaunch(?:_open|_date)?\b/i;

const GENERIC_EVENT_MODE_RE =
  /^(?:[\w.\-\s]{0,28}\s*)?(?:新模式|新玩法|新机制|新机制动态|平台机制动态|机制动态|玩法更新|平台动态|new\s*mode|new\s*mechanism)(?:上线|更新|发布|预告|动态)?$/i;

const BOILERPLATE_SUMMARY_RE =
  /发布机制动态「[^」]*(?:新模式|新玩法|平台机制动态|新机制动态|机制动态)[^」]*」|具体细节请以原文为准|待\s*AI\s*深度解析/i;

export function normWorkbenchChain(raw?: string | null): string {
  const c = String(raw || '').trim().toLowerCase();
  if (!c || c === 'all') return 'all';
  if (c === 'unannounced' || c === 'unknown' || c === 'unknown_chain' || c === 'tbd' || c === 'n/a' || c === 'none') {
    return 'unknown';
  }
  if (c === 'bnb' || c === 'bnb-chain' || c === 'bnb_chain') return 'bsc';
  if (c === 'sol') return 'solana';
  if (c === 'eth') return 'ethereum';
  return c;
}

export function isPlatformOpenMilestone(row: {
  stage_key?: string | null;
  stage_name_zh?: string | null;
  stage_name_en?: string | null;
  time_label_zh?: string | null;
  time_label_en?: string | null;
}): boolean {
  const combined = [row.stage_key, row.stage_name_zh, row.stage_name_en, row.time_label_zh, row.time_label_en]
    .filter(Boolean)
    .join(' ')
    .trim();
  if (!combined) return false;
  if (NON_PLATFORM_OPEN_MILESTONE_RE.test(combined)) return false;
  return PLATFORM_OPEN_MILESTONE_RE.test(combined);
}

export function extractSubstantiveEventLabel(ev: {
  mode_name?: string | null;
  summary_zh?: string | null;
} | null | undefined): string | null {
  if (!ev) return null;
  const mode = String(ev.mode_name || '').trim();
  if (mode && !GENERIC_EVENT_MODE_RE.test(mode)) {
    return mode;
  }
  const summary = String(ev.summary_zh || '').trim().replace(/^[\s\-—·:：]+/, '');
  if (
    summary &&
    summary.length >= 8 &&
    !GENERIC_EVENT_MODE_RE.test(summary) &&
    !BOILERPLATE_SUMMARY_RE.test(summary)
  ) {
    const firstClause = summary.split(/[。！？\n]/)[0]?.trim() || summary;
    if (firstClause.length >= 6 && !GENERIC_EVENT_MODE_RE.test(firstClause)) {
      return firstClause.length > 36 ? `${firstClause.slice(0, 35)}…` : firstClause;
    }
  }
  return null;
}

export function loadFirstMilestonesByHandle(intelDb: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const rows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, stage_key, stage_name_zh, stage_name_en, time_label_zh, time_label_en, starts_at
         FROM project_milestones
         WHERE status != 'ended' AND COALESCE(starts_at, '') != ''
         ORDER BY starts_at ASC`,
      )
      .all() as Array<{
        h?: string;
        stage_key?: string;
        stage_name_zh?: string;
        stage_name_en?: string;
        time_label_zh?: string;
        time_label_en?: string;
        starts_at?: string;
      }>;
    for (const r of rows) {
      if (!r.h || !r.starts_at || map.has(r.h)) continue;
      if (!isPlatformOpenMilestone(r)) continue;
      map.set(r.h, r.starts_at);
    }
  } catch { /* optional table */ }
  return map;
}

export function loadEarliestAuditByHandle(intelDb: DatabaseSync): Map<string, string> {
  const map = new Map<string, string>();
  try {
    const rows = intelDb
      .prepare(`SELECT LOWER(project_handle) AS h, MIN(NULLIF(first_observed_at, '')) AS fa FROM discovery_audit_records GROUP BY LOWER(project_handle)`)
      .all() as Array<{ h?: string; fa?: string }>;
    for (const r of rows) {
      if (r.h && r.fa) map.set(r.h, r.fa);
    }
  } catch { /* optional table */ }
  return map;
}

export function pickImmutableFirstRecordedAt(candidates: Array<string | null | undefined>): string {
  const valid = candidates
    .map((s) => String(s || '').trim())
    .filter((s) => s && Number.isFinite(Date.parse(s)))
    .sort((a, b) => Date.parse(a) - Date.parse(b));
  return valid[0] || '';
}

export function partitionAndPaginateWorkbench(opts: {
  allItems: LaunchpadWorkbenchItem[];
  activeTab: LaunchpadWorkbenchTab;
  chainFilter: string;
  daysNum: number;
  readState: string;
  qLower: string;
  page: number;
  pageSize: number;
  events7dCount: number;
  nowMs: number;
  nowIso: string;
}) {
  const { allItems, activeTab, chainFilter, daysNum, readState, qLower, page, pageSize, events7dCount, nowMs, nowIso } = opts;
  const cutoffMs = daysNum > 0 ? nowMs - daysNum * 86_400_000 : 0;

  const matchesSharedFilters = (it: LaunchpadWorkbenchItem, skipChain = false): boolean => {
    if (!skipChain && chainFilter !== 'all' && !it.chains.includes(chainFilter)) return false;
    if (readState === 'unread' && !it.is_unread) return false;
    if (readState === 'seen' && it.is_unread) return false;
    if (cutoffMs > 0) {
      if (activeTab === 'new') {
        // In `最新发现`, time window MUST filter strictly by immutable `first_recorded_at` (excluding historical backfill!)
        if (it.is_historical_backfill) return false;
        const recMs = it.first_recorded_at ? Date.parse(it.first_recorded_at) : NaN;
        if (!Number.isFinite(recMs) || recMs < cutoffMs) return false;
      } else {
        const refIso = it.last_material_change_at || it.first_recorded_at;
        const refMs = refIso ? Date.parse(refIso) : NaN;
        if (!Number.isFinite(refMs) || refMs < cutoffMs) return false;
      }
    }
    if (qLower) {
      const hay = `${it.id} ${it.name} ${it.x_handle} ${it.aliases.join(' ')} ${it.chains.join(' ')} ${it.one_liner_zh} ${it.website}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  };

  const preChainItems = allItems.filter((it) => matchesSharedFilters(it, true));
  const chainCountMap = new Map<string, number>();
  for (const it of preChainItems) {
    for (const c of it.chains) chainCountMap.set(c, (chainCountMap.get(c) || 0) + 1);
  }
  const chainFacets = Array.from(chainCountMap.entries())
    .map(([slug, count]) => ({ slug, label: WORKBENCH_CHAIN_LABELS.get(slug) || slug.toUpperCase(), count }))
    .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));

  const filtered = allItems.filter((it) => matchesSharedFilters(it, false));
  // Upcoming ONLY includes items with actual upcoming/waitlist/overdue signals (NEVER pure unknown!)
  const upcomingAll = filtered.filter(
    (it) => !it.readiness.is_public_open_confirmed && it.readiness.open_time_group !== 'unknown',
  );
  const newAll = [...filtered].sort((a, b) => {
    if (a.is_historical_backfill !== b.is_historical_backfill) return a.is_historical_backfill ? 1 : -1;
    return (b.first_recorded_at || '').localeCompare(a.first_recorded_at || '');
  });
  const openAll = filtered
    .filter((it) => it.readiness.is_public_open_confirmed)
    .sort((a, b) => b.events_7d_count - a.events_7d_count || b.playing_now_score - a.playing_now_score);
  // Mature ONLY includes venues with traceable operational evidence OR explicit manual core confirmation!
  const matureAll = filtered
    .filter((it) => it.is_mature_verified)
    .sort((a, b) => b.events_7d_count - a.events_7d_count || b.mentions_72h_scouts - a.mentions_72h_scouts || b.playing_now_score - a.playing_now_score);
  const trackedAll = filtered
    .filter((it) => it.is_tracked)
    .sort((a, b) => (b.last_material_change_at || '').localeCompare(a.last_material_change_at || ''));

  const upcomingGroups = {
    exact_time: upcomingAll
      .filter((it) => it.readiness.open_time_group === 'exact_time')
      .sort((a, b) => (a.readiness.exact_open_ms ?? Number.MAX_SAFE_INTEGER) - (b.readiness.exact_open_ms ?? Number.MAX_SAFE_INTEGER)),
    window_clue: upcomingAll
      .filter((it) => it.readiness.open_time_group === 'window_clue')
      .sort((a, b) => (b.last_material_change_at || '').localeCompare(a.last_material_change_at || '')),
    waitlist_only: upcomingAll
      .filter((it) => it.readiness.open_time_group === 'waitlist_only')
      .sort((a, b) => (b.first_recorded_at || '').localeCompare(a.first_recorded_at || '')),
    overdue_pending: upcomingAll.filter((it) => it.readiness.open_time_group === 'overdue_pending'),
    unknown: filtered.filter((it) => !it.readiness.is_public_open_confirmed && it.readiness.open_time_group === 'unknown'),
  };

  const tabItems =
    activeTab === 'overview'
      ? [...filtered].sort(
          (a, b) =>
            (b.recommendation_evidence_zh.length > 0 ? 1 : 0) - (a.recommendation_evidence_zh.length > 0 ? 1 : 0) ||
            b.events_7d_count - a.events_7d_count ||
            (b.last_material_change_at || '').localeCompare(a.last_material_change_at || ''),
        )
      : activeTab === 'upcoming'
        ? [...upcomingGroups.exact_time, ...upcomingGroups.window_clue, ...upcomingGroups.waitlist_only, ...upcomingGroups.overdue_pending]
        : activeTab === 'new'
          ? newAll
          : activeTab === 'open'
            ? openAll
            : activeTab === 'mature'
              ? matureAll
              : trackedAll;

  const total = tabItems.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(page, totalPages);
  const pagedItems = tabItems.slice((safePage - 1) * pageSize, safePage * pageSize);

  // Scoped & filter-linked recommendations: NEVER leak already-open venues into `upcoming`!
  const recPool = activeTab === 'overview' ? filtered : tabItems;
  const recommended = recPool
    .filter((it) => it.recommendation_evidence_zh.length > 0)
    .sort(
      (a, b) =>
        (b.readiness.open_time_group === 'exact_time' ? 1 : 0) - (a.readiness.open_time_group === 'exact_time' ? 1 : 0) ||
        b.events_7d_count - a.events_7d_count ||
        b.mentions_72h_scouts - a.mentions_72h_scouts ||
        b.recommendation_evidence_zh.length - a.recommendation_evidence_zh.length,
    )
    .slice(0, 4);

  // Overview `近期开放` ONLY shows future exact_time + credible window_clue (NEVER overdue_pending or testnet-only!)
  // Overview `成熟台重要变化` ONLY shows substantive events (NEVER generic "新模式" boilerplate!)
  const overviewSections = {
    upcoming_preview: [...upcomingGroups.exact_time, ...upcomingGroups.window_clue].slice(0, 4),
    overdue_preview: upcomingGroups.overdue_pending.slice(0, 4),
    new_preview: newAll.filter((it) => !it.is_historical_backfill).slice(0, 4),
    mature_changes_preview: filtered
      .filter((it) => extractSubstantiveEventLabel(it.latest_event) !== null)
      .slice(0, 4),
  };

  const newFreshCount = newAll.filter((it) => !it.is_historical_backfill).length;
  const newBackfillCount = newAll.length - newFreshCount;

  const rateLimitedCount = allItems.filter((it) => it.monitoring.health_status === 'rate_limited').length;
  const degradedCount = allItems.filter((it) => it.monitoring.health_status === 'degraded').length;
  const staleCount = allItems.filter((it) => it.monitoring.is_stale).length;
  const lastSuccessIso = allItems.map((it) => it.monitoring.last_success_at).filter(Boolean).sort().pop() || '';
  const isRealtime = Boolean(lastSuccessIso && nowMs - Date.parse(lastSuccessIso) <= 15 * 60_000 && rateLimitedCount === 0);
  const cutoff24hMs = nowMs - 86_400_000;

  return {
    summary: {
      total_unified: allItems.length,
      new_24h_count: allItems.filter((it) => !it.is_historical_backfill && it.first_recorded_at && Date.parse(it.first_recorded_at) >= cutoff24hMs).length,
      upcoming_confirmed_count: upcomingGroups.exact_time.length + upcomingGroups.window_clue.length,
      mature_events_7d_count: events7dCount,
      tracked_changes_count: allItems.filter((it) => it.is_tracked && it.recent_changes.length > 0).length,
      patrol_health: {
        status: rateLimitedCount > 0 ? 'rate_limited' : degradedCount > 0 ? 'degraded' : isRealtime ? 'ok' : 'stale',
        last_success_at: lastSuccessIso,
        rate_limited_count: rateLimitedCount,
        degraded_count: degradedCount,
        stale_count: staleCount,
        is_realtime: isRealtime,
      },
    },
    recommended,
    overview_sections: overviewSections,
    tab_counts: {
      overview: filtered.length,
      upcoming: upcomingAll.length,
      new: newAll.length,
      open: openAll.length,
      mature: matureAll.length,
      tracked: trackedAll.length,
    },
    chain_facets: chainFacets,
    upcoming_groups: {
      exact_time_count: upcomingGroups.exact_time.length,
      window_clue_count: upcomingGroups.window_clue.length,
      waitlist_only_count: upcomingGroups.waitlist_only.length,
      overdue_pending_count: upcomingGroups.overdue_pending.length,
      unknown_count: upcomingGroups.unknown.length,
    },
    new_groups: {
      fresh_count: newFreshCount,
      backfill_count: newBackfillCount,
    },
    pagination: { page: safePage, page_size: pageSize, total, total_pages: totalPages },
    items: pagedItems,
    updated_at: nowIso,
  };
}
