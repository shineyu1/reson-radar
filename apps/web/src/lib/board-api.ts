/**
 * Read-Only API Client & Defensive Adapters for Reson V2.1 3-Column Boards:
 *   - GET /api/v1/launchpads/board
 *   - GET /api/v1/chains/board
 * Supports `{ data, error, meta }` and `{ ok, data }` envelopes with graceful
 * empty/legacy-backend degradation.
 */

import { peekSwrCache, withSwrCache, type SwrCacheOptions } from './api-swr-cache';
import type {
  BoardSafeResult,
  ChainBoardBucket,
  ChainBoardCardItem,
  ChainBoardQuery,
  ChainBoardResponse,
  ChainSignalLamp,
  LaunchpadBoardBucket,
  LaunchpadBoardCardItem,
  LaunchpadBoardChainFacet,
  LaunchpadBoardMilestone,
  LaunchpadBoardModeEvent,
  LaunchpadBoardQuery,
  LaunchpadBoardResponse,
} from '../types/board';

export interface BoardFetchOptions extends SwrCacheOptions {
  fetchFn?: typeof globalThis.fetch;
}

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v.trim() : fallback;
}

function asNum(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function unwrapEnvelope(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  let cur = raw as Record<string, unknown>;
  for (let depth = 0; depth < 2; depth += 1) {
    if (
      !('columns' in cur) &&
      cur.data &&
      typeof cur.data === 'object' &&
      !Array.isArray(cur.data)
    ) {
      cur = cur.data as Record<string, unknown>;
    } else {
      break;
    }
  }
  return cur;
}

function normLaunchpadBucket(raw: unknown, fallback: LaunchpadBoardBucket): LaunchpadBoardBucket {
  const s = asStr(raw).toLowerCase();
  if (s === 'mature_live' || s === 'upcoming_launch' || s === 'newly_discovered') return s;
  return fallback;
}

function normChainBucket(raw: unknown, fallback: ChainBoardBucket): ChainBoardBucket {
  const s = asStr(raw).toLowerCase();
  if (s === 'mature_active' || s === 'upcoming_mainnet' || s === 'newly_discovered') return s;
  return fallback;
}

function normSignalLamp(raw: unknown): ChainSignalLamp {
  const s = asStr(raw).toLowerCase();
  if (s === 'hot' || s === 'warm') return s;
  return 'off';
}

function adaptMilestone(raw: unknown): string | LaunchpadBoardMilestone | null {
  if (typeof raw === 'string') {
    const clean = raw.trim();
    return clean || null;
  }
  if (raw && typeof raw === 'object') {
    const r = raw as Record<string, unknown>;
    const title = asStr(r.title || r.label || r.name);
    const date = asStr(r.date || r.deadline_at || r.scheduled_at);
    const event_type = asStr(r.event_type);
    if (!title && !date && !event_type) return null;
    return {
      ...(title ? { title } : {}),
      ...(date ? { date } : {}),
      ...(event_type ? { event_type } : {}),
    };
  }
  return null;
}

function adaptModeEvent(raw: unknown): LaunchpadBoardModeEvent | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const mode_name = asStr(r.mode_name);
  const summary_zh = asStr(r.summary_zh);
  if (!mode_name && !summary_zh) return null;
  return {
    mode_name,
    summary_zh,
    event_stage: asStr(r.event_stage, 'live'),
    published_at: asStr(r.published_at || r.detected_at),
    source_url: asStr(r.source_url),
  };
}

export function adaptLaunchpadBoardCard(
  raw: unknown,
  fallbackBucket: LaunchpadBoardBucket = 'mature_live',
): LaunchpadBoardCardItem {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const handle = asStr(r.handle || r.x_handle).replace(/^@+/, '');
  return {
    handle,
    name: asStr(r.name || r.display_name) || handle || '未命名发射台',
    avatar_url: asStr(r.avatar_url),
    ecosystem: asStr(r.ecosystem || r.primary_chain || r.chain),
    grade: asStr(r.grade).toUpperCase(),
    score: asNum(r.score),
    one_liner_zh: asStr(r.one_liner_zh),
    followers: asNum(r.followers ?? r.followers_now),
    smart_followers_count: asNum(r.smart_followers_count),
    first_seen_at: asStr(r.first_seen_at),
    launch_stage: asStr(r.launch_stage),
    launchpad_bucket: normLaunchpadBucket(r.launchpad_bucket, fallbackBucket),
    playing_now_score: asNum(r.playing_now_score),
    next_milestone: adaptMilestone(r.next_milestone),
    latest_mode_event: adaptModeEvent(r.latest_mode_event),
    website: asStr(r.website || r.website_url),
    is_tracked: Boolean(r.is_tracked),
    is_unread: Boolean(r.is_unread),
  };
}

export function emptyLaunchpadsBoardResponse(): LaunchpadBoardResponse {
  return {
    columns: { mature_live: [], upcoming_launch: [], newly_discovered: [] },
    counts: { mature_live: 0, upcoming_launch: 0, newly_discovered: 0, total: 0 },
    chain_facets: [],
    updated_at: '',
  };
}

export function adaptLaunchpadsBoardResponse(raw: unknown): LaunchpadBoardResponse {
  const d = unwrapEnvelope(raw);
  const cols = (d.columns && typeof d.columns === 'object' ? d.columns : {}) as Record<string, unknown>;
  const mature_live = Array.isArray(cols.mature_live)
    ? cols.mature_live.map((it) => adaptLaunchpadBoardCard(it, 'mature_live'))
    : [];
  const upcoming_launch = Array.isArray(cols.upcoming_launch)
    ? cols.upcoming_launch.map((it) => adaptLaunchpadBoardCard(it, 'upcoming_launch'))
    : [];
  const newly_discovered = Array.isArray(cols.newly_discovered)
    ? cols.newly_discovered.map((it) => adaptLaunchpadBoardCard(it, 'newly_discovered'))
    : [];

  const c = (d.counts && typeof d.counts === 'object' ? d.counts : {}) as Record<string, unknown>;
  const matureCount = asNum(c.mature_live, mature_live.length);
  const upcomingCount = asNum(c.upcoming_launch, upcoming_launch.length);
  const newlyCount = asNum(c.newly_discovered, newly_discovered.length);
  const totalCount = asNum(c.total, matureCount + upcomingCount + newlyCount);

  const chain_facets: LaunchpadBoardChainFacet[] = Array.isArray(d.chain_facets)
    ? d.chain_facets
        .map((f) => {
          const rec = (f && typeof f === 'object' ? f : {}) as Record<string, unknown>;
          const slug = asStr(rec.slug).toLowerCase();
          return { slug, label: asStr(rec.label) || slug, count: asNum(rec.count) };
        })
        .filter((f) => f.slug.length > 0)
    : [];

  return {
    columns: { mature_live, upcoming_launch, newly_discovered },
    counts: {
      mature_live: matureCount,
      upcoming_launch: upcomingCount,
      newly_discovered: newlyCount,
      total: totalCount,
    },
    chain_facets,
    updated_at: asStr(d.updated_at),
  };
}

export function adaptChainBoardCard(
  raw: unknown,
  fallbackBucket: ChainBoardBucket = 'mature_active',
): ChainBoardCardItem {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const slug = asStr(r.slug).toLowerCase();
  const display_name = asStr(r.display_name) || slug || 'Unknown';
  const display_name_zh = asStr(r.display_name_zh) || display_name;
  const filter_query = asStr(r.filter_query) || (slug ? `?chain=${encodeURIComponent(slug)}` : '');
  return {
    slug,
    display_name,
    display_name_zh,
    chain_type: asStr(r.chain_type, 'Ecosystem'),
    chain_bucket: normChainBucket(r.chain_bucket, fallbackBucket),
    signal_lamp: normSignalLamp(r.signal_lamp),
    ignition_score: asNum(r.ignition_score),
    ignition_reason_zh: asStr(r.ignition_reason_zh),
    active_launchpads_count: asNum(r.active_launchpads_count),
    new_launchpads_72h: asNum(r.new_launchpads_72h),
    new_projects_72h: asNum(r.new_projects_72h),
    tvl_usd: asNum(r.tvl_usd),
    tvl_change_7d_pct: asNullableNum(r.tvl_change_7d_pct),
    handle: asStr(r.handle).replace(/^@+/, ''),
    avatar_url: asStr(r.avatar_url),
    one_liner_zh: asStr(r.one_liner_zh),
    website: asStr(r.website),
    first_seen_at: asStr(r.first_seen_at),
    filter_query,
  };
}

export function emptyChainsBoardResponse(): ChainBoardResponse {
  return {
    columns: { mature_active: [], upcoming_mainnet: [], newly_discovered: [] },
    counts: { mature_active: 0, upcoming_mainnet: 0, newly_discovered: 0, total: 0 },
    updated_at: '',
  };
}

export function adaptChainsBoardResponse(raw: unknown): ChainBoardResponse {
  const d = unwrapEnvelope(raw);
  const cols = (d.columns && typeof d.columns === 'object' ? d.columns : {}) as Record<string, unknown>;
  const mature_active = Array.isArray(cols.mature_active)
    ? cols.mature_active.map((it) => adaptChainBoardCard(it, 'mature_active'))
    : [];
  const upcoming_mainnet = Array.isArray(cols.upcoming_mainnet)
    ? cols.upcoming_mainnet.map((it) => adaptChainBoardCard(it, 'upcoming_mainnet'))
    : [];
  const newly_discovered = Array.isArray(cols.newly_discovered)
    ? cols.newly_discovered.map((it) => adaptChainBoardCard(it, 'newly_discovered'))
    : [];

  const c = (d.counts && typeof d.counts === 'object' ? d.counts : {}) as Record<string, unknown>;
  const matureCount = asNum(c.mature_active, mature_active.length);
  const upcomingCount = asNum(c.upcoming_mainnet, upcoming_mainnet.length);
  const newlyCount = asNum(c.newly_discovered, newly_discovered.length);
  const totalCount = asNum(c.total, matureCount + upcomingCount + newlyCount);

  return {
    columns: { mature_active, upcoming_mainnet, newly_discovered },
    counts: {
      mature_active: matureCount,
      upcoming_mainnet: upcomingCount,
      newly_discovered: newlyCount,
      total: totalCount,
    },
    updated_at: asStr(d.updated_at),
  };
}

export function buildLaunchpadsBoardUrl(query: LaunchpadBoardQuery = {}): string {
  const qs = new URLSearchParams();
  const chain = asStr(query.chain || 'all').toLowerCase();
  if (chain) qs.set('chain', chain);
  const q = asStr(query.q);
  if (q) qs.set('q', q);
  if (query.unread_only) qs.set('unread_only', '1');
  const limit = Number.isFinite(query.limit_per_col) && (query.limit_per_col as number) > 0
    ? Math.floor(query.limit_per_col as number)
    : 60;
  qs.set('limit_per_col', String(limit));
  return `/api/v1/launchpads/board?${qs.toString()}`;
}

export function buildChainsBoardUrl(query: ChainBoardQuery = {}): string {
  const qs = new URLSearchParams();
  const q = asStr(query.q);
  if (q) qs.set('q', q);
  const limit = Number.isFinite(query.limit_per_col) && (query.limit_per_col as number) > 0
    ? Math.floor(query.limit_per_col as number)
    : 40;
  qs.set('limit_per_col', String(limit));
  return `/api/v1/chains/board?${qs.toString()}`;
}

const BOARD_FETCH_TIMEOUT_MS = 12_000;

async function fetchJsonEnvelope(
  url: string,
  fetchFn?: typeof globalThis.fetch,
): Promise<{ ok: boolean; status: number; json: unknown }> {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    ctrl && BOARD_FETCH_TIMEOUT_MS > 0
      ? globalThis.setTimeout(() => ctrl.abort(), BOARD_FETCH_TIMEOUT_MS)
      : null;
  try {
    const init: RequestInit = {
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    };
    // Avoid detached `globalThis.fetch` invocation (`Illegal invocation` in Chromium/WebKit)
    const res = fetchFn ? await fetchFn(url, init) : await globalThis.fetch(url, init);
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { ok: res.ok, status: res.status, json };
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }
}

export function peekLaunchpadsBoard(query: LaunchpadBoardQuery = {}): LaunchpadBoardResponse | undefined {
  return peekSwrCache<LaunchpadBoardResponse>(`board:launchpads:${buildLaunchpadsBoardUrl(query)}`);
}

export async function fetchLaunchpadsBoardSafe(
  query: LaunchpadBoardQuery = {},
  opts: BoardFetchOptions = {},
): Promise<BoardSafeResult<LaunchpadBoardResponse>> {
  const url = buildLaunchpadsBoardUrl(query);
  try {
    const fetcher = async (): Promise<LaunchpadBoardResponse> => {
      const { ok, status, json } = await fetchJsonEnvelope(url, opts.fetchFn);
      if (!ok || !json || typeof json !== 'object') {
        throw new Error(`HTTP_${status}`);
      }
      const env = json as Record<string, unknown>;
      if (env.ok === false || (env.error && !env.data)) {
        throw new Error(typeof env.error === 'string' ? env.error : `HTTP_${status}`);
      }
      return adaptLaunchpadsBoardResponse(json);
    };
    const data = opts.fetchFn
      ? await fetcher()
      : await withSwrCache(`board:launchpads:${url}`, fetcher, { freshMs: 30_000, ...opts });
    return { data, degraded: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BOARD_UNAVAILABLE';
    return { data: emptyLaunchpadsBoardResponse(), degraded: true, error: msg };
  }
}

export function peekChainsBoard(query: ChainBoardQuery = {}): ChainBoardResponse | undefined {
  return peekSwrCache<ChainBoardResponse>(`board:chains:${buildChainsBoardUrl(query)}`);
}

export async function fetchChainsBoardSafe(
  query: ChainBoardQuery = {},
  opts: BoardFetchOptions = {},
): Promise<BoardSafeResult<ChainBoardResponse>> {
  const url = buildChainsBoardUrl(query);
  try {
    const fetcher = async (): Promise<ChainBoardResponse> => {
      const { ok, status, json } = await fetchJsonEnvelope(url, opts.fetchFn);
      if (!ok || !json || typeof json !== 'object') {
        throw new Error(`HTTP_${status}`);
      }
      const env = json as Record<string, unknown>;
      if (env.ok === false || (env.error && !env.data)) {
        throw new Error(typeof env.error === 'string' ? env.error : `HTTP_${status}`);
      }
      return adaptChainsBoardResponse(json);
    };
    const data = opts.fetchFn
      ? await fetcher()
      : await withSwrCache(`board:chains:${url}`, fetcher, { freshMs: 45_000, ...opts });
    return { data, degraded: false, error: null };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'BOARD_UNAVAILABLE';
    return { data: emptyChainsBoardResponse(), degraded: true, error: msg };
  }
}
