/**
 * Independent Read-Only Launchpad Monitor API Client & Adapters.
 * Consumes:
 *   - GET /api/v1/launchpads
 *   - GET /api/v1/launchpads/events
 *   - GET /api/v1/launchpads/:id
 */

import { apiRequest } from './api-client';
import { peekSwrCache, withSwrCache, type SwrCacheOptions } from './api-swr-cache';
import type {
  LaunchpadChainFacet,
  LaunchpadDetailResponse,
  LaunchpadDirectoryItem,
  LaunchpadEventItem,
  LaunchpadEventsQuery,
  LaunchpadEventsResponse,
  LaunchpadHealthStatus,
  LaunchpadListQuery,
  LaunchpadListResponse,
  LaunchpadProbeDetail,
  LaunchpadSourceChannel,
  LaunchpadSummaryStats,
  LaunchpadTier,
  LaunchpadWatchState,
} from '../types/launchpad';

const DEFAULT_WATCH_STATE: LaunchpadWatchState = {
  health_status: 'idle',
  last_x_polled_at: '',
  last_tweet_id: '',
  last_tweet_at: '',
  last_probe_polled_at: '',
  last_error: '',
  updated_at: '',
};

const DEFAULT_SUMMARY: LaunchpadSummaryStats = {
  total_launchpads: 0,
  head_launchpads: 0,
  events_7d_count: 0,
  live_7d_count: 0,
  teaser_7d_count: 0,
};

function asNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

function asStrArr(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : [];
}

function adaptWatchState(raw: unknown): LaunchpadWatchState {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_WATCH_STATE };
  const r = raw as Record<string, unknown>;
  const hs = asStr(r.health_status, 'idle');
  const health_status: LaunchpadHealthStatus =
    hs === 'ok' || hs === 'degraded' || hs === 'rate_limited' || hs === 'idle' ? hs : 'idle';
  return {
    health_status,
    last_x_polled_at: asStr(r.last_x_polled_at),
    last_tweet_id: asStr(r.last_tweet_id),
    last_tweet_at: asStr(r.last_tweet_at),
    last_probe_polled_at: asStr(r.last_probe_polled_at),
    last_error: asStr(r.last_error),
    updated_at: asStr(r.updated_at),
  };
}

export function adaptLaunchpadEvent(raw: unknown): LaunchpadEventItem {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ch = asStr(r.source_channel, 'x_official');
  const source_channel: LaunchpadSourceChannel =
    ch === 'api_probe' ||
    ch === 'x_official' ||
    ch === 'x_founder' ||
    ch === 'github' ||
    ch === 'site_diff'
      ? ch
      : 'x_official';
  const stage = asStr(r.event_stage, 'teaser') === 'live' ? 'live' : 'teaser';
  const rawKind = asStr(r.event_kind);
  const event_kind =
    rawKind === 'new_mode_live' ||
    rawKind === 'new_mode_teaser' ||
    rawKind === 'rule_or_migration' ||
    rawKind === 'probe_diff' ||
    rawKind === 'mainnet_evidence'
      ? rawKind
      : undefined;
  const published_at = asStr(r.published_at);
  const received_at = asStr(r.received_at);
  const raw_text = asStr(r.raw_text);
  const avatar_url = asStr(r.avatar_url);
  return {
    id: asStr(r.id),
    launchpad_id: asStr(r.launchpad_id),
    launchpad_name: asStr(r.launchpad_name) || asStr(r.launchpad_id),
    tier: asStr(r.tier) === 'head' ? 'head' : 'standard',
    x_handle: asStr(r.x_handle),
    ...(avatar_url ? { avatar_url } : {}),
    website: asStr(r.website),
    chain: asStr(r.chain),
    source_channel,
    event_stage: stage,
    ...(event_kind ? { event_kind } : {}),
    mode_name: asStr(r.mode_name),
    summary_zh: asStr(r.summary_zh),
    ...(raw_text ? { raw_text } : {}),
    source_url: asStr(r.source_url),
    signal_pool_id: asStr(r.signal_pool_id),
    ...(published_at ? { published_at } : {}),
    detected_at: asStr(r.detected_at),
    ...(received_at ? { received_at } : {}),
    ...(r.is_historical_backfill ? { is_historical_backfill: true } : {}),
  };
}

function normTier(raw: unknown): LaunchpadTier {
  const t = asStr(raw).trim().toLowerCase();
  if (t === 'head' || t === 'emerging') return t;
  return 'standard';
}

function adaptLaunchpadDirectoryItem(it: unknown): LaunchpadDirectoryItem {
  const rec = (it && typeof it === 'object' ? it : {}) as Record<string, unknown>;
  const chains = asStrArr(rec.chains);
  const probes = Array.isArray(rec.probes)
    ? rec.probes.map((p) => {
        const pr = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return { key: asStr(pr.key), kind: asStr(pr.kind), label: asStr(pr.label) };
      })
    : [];
  const avatar_url = asStr(rec.avatar_url);
  const tier = normTier(rec.tier);
  const is_emerging = Boolean(rec.is_emerging) || tier === 'emerging' || asStr(rec.source_kind) === 'emerging';
  const grade = asStr(rec.grade).trim().toUpperCase();
  const pool_tier = asStr(rec.pool_tier).trim();
  const one_liner_zh = asStr(rec.one_liner_zh).trim();
  const playing_now_reason_zh = asStr(rec.playing_now_reason_zh).trim();
  return {
    id: asStr(rec.id),
    name: asStr(rec.name) || asStr(rec.id),
    chains,
    primary_chain: asStr(rec.primary_chain) || chains[0] || '',
    tier: is_emerging ? 'emerging' : tier,
    source_kind: is_emerging ? 'emerging' : 'watchlist',
    is_emerging,
    ...(grade ? { grade } : {}),
    ...(pool_tier ? { pool_tier } : {}),
    x_handle: asStr(rec.x_handle),
    ...(avatar_url ? { avatar_url } : {}),
    founder_handles: asStrArr(rec.founder_handles),
    website: asStr(rec.website),
    github_org: asStr(rec.github_org),
    known_modes: asStrArr(rec.known_modes),
    probes,
    sort_order: asNum(rec.sort_order),
    watch_state: adaptWatchState(rec.watch_state),
    latest_event: rec.latest_event ? adaptLaunchpadEvent(rec.latest_event) : null,
    events_7d_count: asNum(rec.events_7d_count),
    mentions_72h_scouts: asNum(rec.mentions_72h_scouts),
    mentions_24h_scouts: asNum(rec.mentions_24h_scouts),
    follows_72h_scouts: asNum(rec.follows_72h_scouts),
    playing_now_score: asNum(rec.playing_now_score),
    playing_now_reason_zh,
    ...(typeof rec.followers_now === 'number' && Number.isFinite(rec.followers_now)
      ? { followers_now: rec.followers_now }
      : {}),
    ...(one_liner_zh ? { one_liner_zh } : {}),
  };
}

export function adaptLaunchpadListResponse(raw: unknown): LaunchpadListResponse {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const s = (r.summary && typeof r.summary === 'object' ? r.summary : {}) as Record<string, unknown>;
  const chain_facets: LaunchpadChainFacet[] = Array.isArray(r.chain_facets)
    ? r.chain_facets.map((f) => {
        const rec = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
        return {
          slug: asStr(rec.slug),
          label: asStr(rec.label) || asStr(rec.slug),
          count: asNum(rec.count),
          head_count: asNum(rec.head_count),
          events_7d_count: asNum(rec.events_7d_count),
        };
      })
    : [];

  const items: LaunchpadDirectoryItem[] = Array.isArray(r.items)
    ? r.items.map(adaptLaunchpadDirectoryItem)
    : [];
  const emerging_launchpads: LaunchpadDirectoryItem[] = Array.isArray(r.emerging_launchpads)
    ? r.emerging_launchpads.map(adaptLaunchpadDirectoryItem)
    : items.filter((it) => Boolean(it.is_emerging));

  const summary: LaunchpadSummaryStats = {
    total_launchpads: asNum(s.total_launchpads, DEFAULT_SUMMARY.total_launchpads),
    head_launchpads: asNum(s.head_launchpads, DEFAULT_SUMMARY.head_launchpads),
    emerging_launchpads_count: asNum(s.emerging_launchpads_count, emerging_launchpads.length),
    events_7d_count: asNum(s.events_7d_count, DEFAULT_SUMMARY.events_7d_count),
    live_7d_count: asNum(s.live_7d_count, DEFAULT_SUMMARY.live_7d_count),
    teaser_7d_count: asNum(s.teaser_7d_count, DEFAULT_SUMMARY.teaser_7d_count),
  };

  return { summary, chain_facets, emerging_launchpads, items };
}

export function adaptLaunchpadEventsResponse(raw: unknown): LaunchpadEventsResponse {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const items = Array.isArray(r.items) ? r.items.map(adaptLaunchpadEvent) : [];
  return {
    total: asNum(r.total, items.length),
    items,
  };
}

export function adaptLaunchpadDetailResponse(raw: unknown): LaunchpadDetailResponse {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const lp = (r.launchpad && typeof r.launchpad === 'object' ? r.launchpad : {}) as Record<string, unknown>;
  const chains = asStrArr(lp.chains);
  const probes: LaunchpadProbeDetail[] = Array.isArray(r.probes)
    ? r.probes.map((p) => {
        const pr = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return {
          key: asStr(pr.key),
          kind: asStr(pr.kind),
          label: asStr(pr.label),
          url: asStr(pr.url),
          status: asStr(pr.status, 'idle'),
          item_count: asNum(pr.item_count),
          last_checked_at: asStr(pr.last_checked_at),
          last_error: asStr(pr.last_error),
        };
      })
    : [];
  const events = Array.isArray(r.events) ? r.events.map(adaptLaunchpadEvent) : [];
  const avatar_url = asStr(lp.avatar_url);

  return {
    launchpad: {
      id: asStr(lp.id),
      name: asStr(lp.name) || asStr(lp.id),
      chains,
      primary_chain: asStr(lp.primary_chain) || chains[0] || '',
      tier: asStr(lp.tier) === 'head' ? 'head' : 'standard',
      x_handle: asStr(lp.x_handle),
      ...(avatar_url ? { avatar_url } : {}),
      founder_handles: asStrArr(lp.founder_handles),
      website: asStr(lp.website),
      github_org: asStr(lp.github_org),
      known_modes: asStrArr(lp.known_modes),
      sort_order: asNum(lp.sort_order),
    },
    watch_state: adaptWatchState(r.watch_state),
    probes,
    events,
  };
}

export function buildLaunchpadsListUrl(query: LaunchpadListQuery = {}): string {
  const qs = new URLSearchParams();
  if (query.chain && query.chain !== 'all') qs.set('chain', query.chain);
  if (query.tier && query.tier !== 'all') qs.set('tier', query.tier);
  if (query.q && query.q.trim()) qs.set('q', query.q.trim());
  const suffix = qs.toString();
  return suffix ? `/api/v1/launchpads?${suffix}` : '/api/v1/launchpads';
}

export function buildLaunchpadEventsUrl(query: LaunchpadEventsQuery = {}): string {
  const qs = new URLSearchParams();
  if (query.chain && query.chain !== 'all') qs.set('chain', query.chain);
  if (query.tier && query.tier !== 'all') qs.set('tier', query.tier);
  if (query.launchpad_id && query.launchpad_id.trim()) qs.set('launchpad_id', query.launchpad_id.trim());
  if (query.stage && query.stage !== 'all') qs.set('stage', query.stage);
  if (query.days && Number.isFinite(query.days) && query.days > 0) {
    qs.set('days', String(Math.floor(query.days)));
  }
  if (query.limit && Number.isFinite(query.limit)) qs.set('limit', String(query.limit));
  const suffix = qs.toString();
  return suffix ? `/api/v1/launchpads/events?${suffix}` : '/api/v1/launchpads/events';
}

export function buildLaunchpadDetailUrl(id: string): string {
  return `/api/v1/launchpads/${encodeURIComponent(String(id || '').trim())}`;
}

export function peekLaunchpadsList(query: LaunchpadListQuery = {}): LaunchpadListResponse | undefined {
  return peekSwrCache<LaunchpadListResponse>(`launchpads:list:${buildLaunchpadsListUrl(query)}`);
}

export function fetchLaunchpadsList(
  query: LaunchpadListQuery = {},
  opts: SwrCacheOptions = {},
): Promise<LaunchpadListResponse> {
  const url = buildLaunchpadsListUrl(query);
  return withSwrCache(
    `launchpads:list:${url}`,
    async () => adaptLaunchpadListResponse(await apiRequest<unknown>(url)),
    { freshMs: 45_000, ...opts },
  );
}

export function peekLaunchpadEvents(query: LaunchpadEventsQuery = {}): LaunchpadEventsResponse | undefined {
  return peekSwrCache<LaunchpadEventsResponse>(`launchpads:events:${buildLaunchpadEventsUrl(query)}`);
}

export function fetchLaunchpadEvents(
  query: LaunchpadEventsQuery = {},
  opts: SwrCacheOptions = {},
): Promise<LaunchpadEventsResponse> {
  const url = buildLaunchpadEventsUrl(query);
  return withSwrCache(
    `launchpads:events:${url}`,
    async () => adaptLaunchpadEventsResponse(await apiRequest<unknown>(url)),
    { freshMs: 30_000, ...opts },
  );
}

export function peekLaunchpadDetail(id: string): LaunchpadDetailResponse | undefined {
  if (!id) return undefined;
  return peekSwrCache<LaunchpadDetailResponse>(`launchpads:detail:${id}`);
}

export function fetchLaunchpadDetail(
  id: string,
  opts: SwrCacheOptions = {},
): Promise<LaunchpadDetailResponse> {
  const url = buildLaunchpadDetailUrl(id);
  return withSwrCache(
    `launchpads:detail:${id}`,
    async () => adaptLaunchpadDetailResponse(await apiRequest<unknown>(url)),
    { freshMs: 30_000, ...opts },
  );
}
