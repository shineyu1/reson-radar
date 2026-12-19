import { apiRequest } from './api-client';
import { peekSwrCache, withSwrCache } from './api-swr-cache';

export type ResonanceWindow = '24h' | '3d' | '7d';
export type ResonanceFilterMode = 'all' | 'follows' | 'discussed' | 'launchpad_mode';
export type ResonanceSignalKind = 'dual' | 'discussion' | 'follow' | 'launchpad_mode';
export type ResonanceItemType = 'smart_money' | 'launchpad_mode';

export interface LiveResonanceActorDto {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  brief_who: string;
  action: 'follow' | 'mention' | 'both';
  acted_at: string;
  locked: boolean;
}

export interface LiveResonanceMentionDto {
  scout_handle: string | null;
  scout_name: string;
  scout_avatar: string;
  scout_who: string;
  snippet: string;
  tweet_url: string | null;
  posted_at: string;
  locked: boolean;
}

export interface LiveResonanceFeedItem {
  type?: ResonanceItemType;
  handle: string | null;
  x_handle?: string;
  display_name: string;
  avatar_url?: string;
  chain_slug: string;
  chain_name: string;
  grade: string;
  is_early_discovery: boolean;
  followers_count: number;
  followers_24h_pct: number;
  one_liner_zh: string;
  website_url: string;
  resonance_kind: ResonanceSignalKind;
  latest_event_at: string;
  latest_follow_at: string;
  latest_mention_at: string;
  window_follow_count: number;
  window_mention_count: number;
  total_smart_count: number;
  actors: LiveResonanceActorDto[];
  mentions: LiveResonanceMentionDto[];
  locked: boolean;
  launchpad_id?: string;
  launchpad_name?: string;
  chain?: string;
  mode_name?: string;
  event_stage?: 'live' | 'teaser';
  summary_zh?: string;
  source_url?: string;
  source_channel?: string;
  signal_pool_id?: string;
  published_at?: string;
  occurred_at?: string;
}

export interface LiveResonanceFeedResponse {
  items: LiveResonanceFeedItem[];
  total: number;
  counts: { all: number; follows: number; discussed: number; early: number; launchpad_mode: number };
  chains: Array<{ slug: string; name: string; count: number }>;
  window: ResonanceWindow;
}

export interface FetchResonanceParams {
  window: ResonanceWindow;
  filter: ResonanceFilterMode;
  earlyOnly?: boolean;
  chain: string;
}

function buildKey(p: FetchResonanceParams): string {
  const effectiveEarly = p.filter === 'launchpad_mode' ? 0 : p.earlyOnly ? 1 : 0;
  return `resonance:v4:${p.window}:${p.filter}:${effectiveEarly}:${(p.chain || 'all').toLowerCase()}`;
}

export function buildResonanceFeedUrl(params: FetchResonanceParams): string {
  const effectiveEarly = params.filter === 'launchpad_mode' ? false : Boolean(params.earlyOnly);
  const qs = new URLSearchParams({
    window: params.window,
    filter: params.filter,
    early: effectiveEarly ? '1' : '0',
    chain: params.chain || 'all',
  });
  return `/api/v1/resonance/feed?${qs.toString()}`;
}

export function adaptResonanceFeedResponse(
  raw: unknown,
  fallbackWindow: ResonanceWindow = '3d',
): LiveResonanceFeedResponse {
  const rec = (raw && typeof raw === 'object' ? raw : {}) as Partial<LiveResonanceFeedResponse>;
  const items = Array.isArray(rec.items) ? rec.items : [];
  const c = (rec.counts && typeof rec.counts === 'object' ? rec.counts : {}) as Partial<
    LiveResonanceFeedResponse['counts']
  >;
  return {
    items,
    total: Number(rec.total ?? items.length),
    counts: {
      all: Number(c.all ?? items.length),
      follows: Number(c.follows ?? 0),
      discussed: Number(c.discussed ?? 0),
      early: Number(c.early ?? 0),
      launchpad_mode: Number(c.launchpad_mode ?? 0),
    },
    chains: Array.isArray(rec.chains) ? rec.chains : [],
    window: rec.window || fallbackWindow,
  };
}

export function peekLiveResonanceFeed(params: FetchResonanceParams): LiveResonanceFeedResponse | undefined {
  return peekSwrCache<LiveResonanceFeedResponse>(buildKey(params));
}

export function fetchLiveResonanceFeed(
  params: FetchResonanceParams,
  forceRefresh = false,
): Promise<LiveResonanceFeedResponse> {
  const url = buildResonanceFeedUrl(params);
  return withSwrCache(
    buildKey(params),
    async () => adaptResonanceFeedResponse(await apiRequest<LiveResonanceFeedResponse>(url), params.window),
    { freshMs: 25_000, staleMs: 180_000, forceRefresh },
  );
}
