import { adaptProjectSummary } from './api-adapters';
import { apiRequest } from './api-client';
import { peekSwrCache, withSwrCache } from './api-swr-cache';
import { extractInboxCounts } from './inbox-v22-api';
import { normalizeUserSearchQuery } from './search-query';
import type { InboxCounts, InboxMode, LangCode, ProjectSummary } from '../types/api';

type AnyRec = Record<string, unknown>;

export type HeavyweightPlayCategory = 'all' | 'deposit_points' | 'testnet' | 'role_quest' | 'waitlist';
export type HeavyweightFundingTier = 'all' | 'mega_10m' | 'tier1_vc' | 'early_under_10m';
export type HeavyweightSort = 'recommended' | 'heating' | 'latest' | 'evergreen' | 'funding' | 'pulse';
export type HeavyweightTimeWindow = 'all' | '24h' | '3d' | '7d';

export interface HeavyweightsQuery {
  play_category?: HeavyweightPlayCategory;
  funding_tier?: HeavyweightFundingTier;
  pulse_only?: boolean;
  tracked_only?: boolean;
  pre_launch_only?: boolean;
  chain?: string;
  sort?: HeavyweightSort;
  inbox_mode?: InboxMode;
  time_window?: HeavyweightTimeWindow;
  q?: string;
  offset?: number;
  limit?: number;
}

export interface HeavyweightsFundingTierCounts {
  all: number;
  mega_10m: number;
  tier1_vc: number;
  early_under_10m: number;
}

export interface HeavyweightsChainFacet {
  slug: string;
  name: string;
  count: number;
}

export interface HeavyweightsResponse {
  items: ProjectSummary[];
  total: number;
  unread_count?: number;
  today_new_count: number;
  today_active_count: number;
  has_more?: boolean;
  chains: HeavyweightsChainFacet[];
  funding_tier_counts: HeavyweightsFundingTierCounts;
  play_counts?: Record<string, number>;
  counts: {
    total: number;
    joined_needs_action: number;
    unacted: number;
    joined_waiting: number;
    joined_total: number;
    pulse_total: number;
  };
  inbox_counts?: InboxCounts;
}

function deriveBucket(item: ProjectSummary): 'joined_needs_action' | 'unacted' | 'joined_waiting' {
  if (item.user_bucket) return item.user_bucket;
  const st = item.user_state;
  const joined = Boolean(st?.is_tracked || (st?.action_status && ['joined', 'claimable', 'claimed'].includes(st.action_status)));
  if (!joined) return 'unacted';
  return item.has_unread_update || item.just_rewaked ? 'joined_needs_action' : 'joined_waiting';
}

export function adaptHeavyweightsResponse(raw: AnyRec): HeavyweightsResponse {
  const items = (Array.isArray(raw.items) ? (raw.items as AnyRec[]) : []).map((it, idx) => adaptProjectSummary(it, idx));
  const facets = raw.facets && typeof raw.facets === 'object' ? (raw.facets as AnyRec) : null;
  const rawChains = Array.isArray(raw.chains) ? raw.chains : Array.isArray(facets?.chains) ? facets.chains : [];
  const chains: HeavyweightsChainFacet[] = rawChains
    .map((c) => {
      if (typeof c === 'string') {
        return { slug: c.toLowerCase(), name: c, count: items.filter((i) => (i.chain || '').toLowerCase() === c.toLowerCase()).length };
      }
      const obj = (c || {}) as AnyRec;
      return {
        slug: String(obj.slug || obj.id || obj.name || '').toLowerCase(),
        name: String(obj.name || obj.label || obj.slug || ''),
        count: Number(obj.count ?? 0),
      };
    })
    .filter((c) => Boolean(c.slug));

  const rawCounts = raw.counts && typeof raw.counts === 'object' ? (raw.counts as AnyRec) : null;
  const rawTierCounts = facets?.funding_tier_counts && typeof facets.funding_tier_counts === 'object'
    ? (facets.funding_tier_counts as AnyRec)
    : null;
  let joinedNeedsAction = 0;
  let unacted = 0;
  let joinedWaiting = 0;
  let pulseCount = 0;
  for (const item of items) {
    if (item.stage_pulse_active || item.just_rewaked) pulseCount += 1;
    const b = deriveBucket(item);
    if (b === 'joined_needs_action') joinedNeedsAction += 1;
    else if (b === 'joined_waiting') joinedWaiting += 1;
    else unacted += 1;
  }

  const total = typeof raw.total === 'number' ? raw.total : items.length;
  const baseTotal = Number(rawCounts?.total ?? total);
  const inbox_counts = extractInboxCounts(raw, facets);
  const rawPlayCounts = facets?.play_counts && typeof facets.play_counts === 'object'
    ? (facets.play_counts as Record<string, unknown>)
    : null;
  const play_counts: Record<string, number> | undefined = rawPlayCounts
    ? Object.fromEntries(
        Object.entries(rawPlayCounts).map(([k, v]) => [k, Math.max(0, Number(v ?? 0))]),
      )
    : undefined;
  return {
    items,
    total,
    ...(typeof raw.unread_count === 'number' ? { unread_count: raw.unread_count } : {}),
    today_new_count: Math.max(0, Number(raw.today_new_count ?? 0)),
    today_active_count: Math.max(0, Number(raw.today_active_count ?? 0)),
    has_more: typeof raw.has_more === 'boolean' ? raw.has_more : items.length < total,
    chains,
    funding_tier_counts: {
      all: Number(rawTierCounts?.all ?? baseTotal),
      mega_10m: Number(rawTierCounts?.mega_10m ?? 0),
      tier1_vc: Number(rawTierCounts?.tier1_vc ?? 0),
      early_under_10m: Number(rawTierCounts?.early_under_10m ?? 0),
    },
    ...(play_counts ? { play_counts } : {}),
    counts: {
      total: baseTotal,
      joined_needs_action: Number(rawCounts?.joined_needs_action ?? joinedNeedsAction),
      unacted: Number(rawCounts?.unacted ?? unacted),
      joined_waiting: Number(rawCounts?.joined_waiting ?? joinedWaiting),
      joined_total: Number(rawCounts?.joined_total ?? joinedNeedsAction + joinedWaiting),
      pulse_total: Number(rawCounts?.pulse_total ?? pulseCount),
    },
    ...(inbox_counts ? { inbox_counts } : {}),
  };
}

export function buildHeavyweightsCacheKey(query: HeavyweightsQuery = {}, lang: LangCode = 'zh'): string {
  const params = new URLSearchParams();
  params.set('lang', lang);
  if (query.play_category && query.play_category !== 'all') params.set('play_category', query.play_category);
  if (query.funding_tier && query.funding_tier !== 'all') params.set('funding_tier', query.funding_tier);
  if (query.pulse_only) params.set('pulse_only', '1');
  if (query.tracked_only) params.set('tracked_only', '1');
  if (query.pre_launch_only) params.set('pre_launch_only', '1');
  if (query.chain && query.chain !== 'all') params.set('chain', query.chain.trim().toLowerCase());
  if (query.sort) params.set('sort', query.sort);
  if (query.inbox_mode) params.set('inbox_mode', query.inbox_mode);
  if (query.time_window && query.time_window !== 'all') params.set('time_window', query.time_window);
  if (typeof query.offset === 'number' && query.offset > 0) params.set('offset', String(query.offset));
  if (typeof query.limit === 'number' && query.limit > 0) params.set('limit', String(query.limit));
  if (query.q?.trim()) {
    const parsed = normalizeUserSearchQuery(query.q);
    params.set('q', parsed.explicitHandle ? parsed.extractedHandle : parsed.normalizedQuery || parsed.rawTrimmed);
  }
  return `heavyweights:${params.toString()}`;
}

export function peekHeavyweightsCache(query: HeavyweightsQuery = {}, lang: LangCode = 'zh'): HeavyweightsResponse | undefined {
  return peekSwrCache<HeavyweightsResponse>(buildHeavyweightsCacheKey(query, lang));
}

export function fetchHeavyweights(
  query: HeavyweightsQuery = {},
  lang: LangCode = 'zh',
  opts: { force?: boolean } = {}
): Promise<HeavyweightsResponse> {
  const key = buildHeavyweightsCacheKey(query, lang);
  const qs = key.slice('heavyweights:'.length);
  const run = async () => adaptHeavyweightsResponse(await apiRequest<AnyRec>(`/api/v1/projects/heavyweights?${qs}`));
  if (opts.force) return run();
  return withSwrCache(key, run, { freshMs: 45_000, staleMs: 300_000 });
}
