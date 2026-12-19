/**
 * Unified Emerging & Observed Launchpads Loader (`<= 140L`).
 * Delegates directly to `loadUnifiedLaunchpadBaseSnapshot` (`launchpad-candidates.ts`) so
 * `/api/v1/launchpads`, `/api/v1/launchpads/workbench`, and `loadDynamicLaunchpadPatrolEntries`
 * share ONE identical candidate set (including `is_independent_launchpad = 1` cross-category venues).
 */

import type { DatabaseSync } from 'node:sqlite';
import type {
  LaunchpadMatchStatus,
  LaunchpadReadinessResult,
  LaunchpadWatchlistEntry,
} from '@reson/core';
import { loadUnifiedLaunchpadBaseSnapshot } from '../domain/launchpad-candidates.js';
import { formatPlayingNowReasonZh, type PlayingNowMetrics } from '../domain/project-playing-now.js';

export interface EmergingLaunchpadItem {
  id: string;
  canonical_id: string;
  match_status: LaunchpadMatchStatus;
  aliases: string[];
  name: string;
  chains: string[];
  primary_chain: string;
  tier: 'emerging';
  source_kind: 'emerging';
  is_emerging: true;
  grade: string;
  pool_tier: string;
  x_handle: string;
  avatar_url: string;
  founder_handles: string[];
  website: string;
  github_org: string;
  known_modes: string[];
  probes: Array<{ key: string; kind: string; label: string }>;
  sort_order: number;
  first_recorded_at: string;
  watch_state: {
    health_status: string;
    last_x_polled_at: string;
    last_success_at: string;
    last_tweet_id: string;
    last_tweet_at: string;
    last_probe_polled_at: string;
    last_error: string;
    is_stale: boolean;
    updated_at: string;
  };
  readiness: LaunchpadReadinessResult;
  latest_event: null;
  events_7d_count: number;
  mentions_72h_scouts: number;
  mentions_24h_scouts: number;
  follows_72h_scouts: number;
  playing_now_score: number;
  playing_now_reason_zh: string;
  followers_now: number;
  one_liner_zh: string;
}

export function loadEmergingLaunchpads(
  intelDb: DatabaseSync,
  _watchlistHandles: ReadonlySet<string>,
  _metricsMap: ReadonlyMap<string, PlayingNowMetrics>,
  filters: { chainParam: string; tierParam: string; qParam: string },
  nowMs: number = Date.now(),
): EmergingLaunchpadItem[] {
  if (filters.tierParam === 'head' || filters.tierParam === 'standard') return [];

  try {
    const snapshot = loadUnifiedLaunchpadBaseSnapshot(intelDb, nowMs);
    const out: EmergingLaunchpadItem[] = [];

    for (const entry of snapshot.entries) {
      if (!entry.is_emerging) continue;
      const it = entry.base_item;
      const chain = it.primary_chain || 'multi';
      if (filters.chainParam !== 'all' && !it.chains.includes(filters.chainParam)) continue;
      if (filters.qParam) {
        const hay = `${it.x_handle} ${it.name} ${it.chains.join(' ')} ${it.one_liner_zh}`.toLowerCase();
        if (!hay.includes(filters.qParam)) continue;
      }

      out.push({
        id: it.canonical_id,
        canonical_id: it.canonical_id,
        match_status: it.match_status,
        aliases: it.aliases,
        name: it.name,
        chains: it.chains,
        primary_chain: chain,
        tier: 'emerging',
        source_kind: 'emerging',
        is_emerging: true,
        grade: it.grade,
        pool_tier: it.pool_tier,
        x_handle: it.x_handle,
        avatar_url: it.avatar_url,
        founder_handles: [],
        website: it.website,
        github_org: '',
        known_modes: [],
        probes: [],
        sort_order: entry.sort_order,
        first_recorded_at: it.first_recorded_at,
        watch_state: {
          health_status: it.monitoring.health_status,
          last_x_polled_at: '',
          last_success_at: it.monitoring.last_success_at,
          last_tweet_id: '',
          last_tweet_at: entry.last_tweet_at,
          last_probe_polled_at: '',
          last_error: it.monitoring.last_error,
          is_stale: it.monitoring.is_stale,
          updated_at: entry.project_updated_at,
        },
        readiness: it.readiness,
        latest_event: null,
        events_7d_count: it.events_7d_count,
        mentions_72h_scouts: it.mentions_72h_scouts,
        mentions_24h_scouts: entry.mentions_24h_scouts,
        follows_72h_scouts: it.follows_72h_scouts,
        playing_now_score: it.playing_now_score,
        playing_now_reason_zh: formatPlayingNowReasonZh(it.mentions_72h_scouts, it.follows_72h_scouts),
        followers_now: entry.followers_now,
        one_liner_zh: it.one_liner_zh.slice(0, 140),
      });
    }

    out.sort(
      (a, b) =>
        b.mentions_72h_scouts - a.mentions_72h_scouts ||
        b.playing_now_score - a.playing_now_score ||
        a.sort_order - b.sort_order ||
        b.first_recorded_at.localeCompare(a.first_recorded_at),
    );
    return out;
  } catch {
    return [];
  }
}

/**
 * Converts ALL verified dynamic `meme_launchpad` projects (including `observation/B` and
 * `is_independent_launchpad = 1` cross-category venues like Moss AI) into patrol targets.
 */
export function loadDynamicLaunchpadPatrolEntries(
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): LaunchpadWatchlistEntry[] {
  const items = loadEmergingLaunchpads(
    intelDb,
    new Set<string>(),
    new Map(),
    { chainParam: 'all', tierParam: 'all', qParam: '' },
    nowMs,
  );
  return items
    .filter((it) => Boolean(it.x_handle && it.x_handle.trim()))
    .map((it) => ({
      id: it.canonical_id,
      name: it.name,
      chains: it.chains as LaunchpadWatchlistEntry['chains'],
      tier: 'standard' as const,
      x_handle: it.x_handle,
      website: it.website || '',
      known_modes: [],
      probes: [],
      sort_order: it.sort_order,
    }));
}
