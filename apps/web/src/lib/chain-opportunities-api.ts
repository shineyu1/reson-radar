/**
 * Read-Only Emerging-Chain Signal Lamp API Client (`GET /api/v1/chains/opportunities`).
 * Silent-degrade invariant: any non-200 status, auth error, invalid JSON, timeout,
 * or network failure MUST resolve to an empty chains array without throwing or toasting.
 */

import { peekSwrCache, withSwrCache, type SwrCacheOptions } from './api-swr-cache';

export type ChainSignalLampLevel = 'hot' | 'warm' | 'off';
export type ChainHeatTier = 'hot' | 'warm' | 'cold';
export type ChainIgnitionTier = 'igniting' | 'warming' | 'steady';

export interface ChainOpportunityItem {
  slug: string;
  display_name: string;
  display_name_zh: string;
  heat_tier: ChainHeatTier;
  signal_lamp: ChainSignalLampLevel;
  is_heating?: boolean;
  has_mainnet_teaser?: boolean;
  ignition_score: number;
  ignition_tier: ChainIgnitionTier;
  ignition_reason_zh: string;
  tvl_usd: number | null;
  tvl_change_7d_pct: number | null;
  active_launchpads_count: number;
  new_launchpads_72h: number;
  new_projects_72h: number;
  filter_query: string;
  mainnet_announcement_url?: string | null;
  expected_mainnet_at?: string | null;
  expected_mainnet_text_zh?: string | null;
  window_label_zh?: string;
  new_projects_count?: number;
  new_launchpads_count?: number;
  summary_zh?: string;
  filter_projects_query?: string;
  filter_launchpads_query?: string;
  updated_at?: string;
}

export interface ChainOpportunitiesResponse {
  chains: ChainOpportunityItem[];
  total: number;
  has_heating_chains?: boolean;
  heating_chains_count?: number;
  mainnet_teaser_chains_count?: number;
  updated_at: string;
}

export interface ChainOpportunitiesQuery {
  tier?: 'all' | 'hot' | 'warm';
  minScore?: number;
  limit?: number;
}

export interface FetchChainOpportunitiesOptions extends SwrCacheOptions {
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 8_000;
const EMPTY_RESPONSE: ChainOpportunitiesResponse = {
  chains: [],
  total: 0,
  has_heating_chains: false,
  updated_at: '',
};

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

function normHeatTier(v: unknown): ChainHeatTier {
  const s = asStr(v).toLowerCase();
  if (s === 'hot' || s === 'warm') return s;
  return 'cold';
}

function normSignalLamp(v: unknown): ChainSignalLampLevel {
  const s = asStr(v).toLowerCase();
  if (s === 'hot' || s === 'warm') return s;
  return 'off';
}

function normIgnitionTier(v: unknown): ChainIgnitionTier {
  const s = asStr(v).toLowerCase();
  if (s === 'igniting' || s === 'warming') return s;
  return 'steady';
}

export function isTrueHeatingChain(item: ChainOpportunityItem): boolean {
  const newProjects = Math.max(0, Math.floor(Number(item.new_projects_count ?? item.new_projects_72h ?? 0)));
  if (newProjects <= 0) return false;
  if (typeof item.is_heating === 'boolean') return item.is_heating;
  return item.signal_lamp === 'hot' || item.signal_lamp === 'warm';
}

export function isMainnetTeaserChain(item: ChainOpportunityItem): boolean {
  if (isTrueHeatingChain(item)) return false;
  return Boolean(item.has_mainnet_teaser || item.expected_mainnet_text_zh || item.expected_mainnet_at);
}

export function adaptChainOpportunityItem(raw: unknown): ChainOpportunityItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const slug = asStr(r.slug).toLowerCase();
  if (!slug) return null;

  const display_name = asStr(r.display_name) || slug;
  const display_name_zh = asStr(r.display_name_zh) || display_name;
  const updated_at = asStr(r.updated_at);
  const signal_lamp = normSignalLamp(r.signal_lamp);
  const new_projects_72h = Math.max(0, Math.floor(asNum(r.new_projects_72h, 0)));
  const new_projects_count = Math.max(0, Math.floor(asNum(r.new_projects_count ?? r.new_projects_72h, 0)));
  const expected_mainnet_at = asStr(r.expected_mainnet_at) || null;
  const expected_mainnet_text_zh = asStr(r.expected_mainnet_text_zh) || null;
  const is_heating =
    typeof r.is_heating === 'boolean'
      ? r.is_heating && new_projects_count > 0
      : (signal_lamp === 'hot' || signal_lamp === 'warm') && new_projects_count > 0;
  const has_mainnet_teaser =
    typeof r.has_mainnet_teaser === 'boolean'
      ? r.has_mainnet_teaser
      : Boolean(expected_mainnet_text_zh || expected_mainnet_at);

  return {
    slug,
    display_name,
    display_name_zh,
    heat_tier: normHeatTier(r.heat_tier),
    signal_lamp: is_heating ? signal_lamp : 'off',
    is_heating,
    has_mainnet_teaser,
    ignition_score: Math.max(0, Math.min(100, Math.round(asNum(r.ignition_score, 0)))),
    ignition_tier: normIgnitionTier(r.ignition_tier),
    ignition_reason_zh: asStr(r.ignition_reason_zh),
    tvl_usd: asNullableNum(r.tvl_usd),
    tvl_change_7d_pct: asNullableNum(r.tvl_change_7d_pct),
    active_launchpads_count: Math.max(0, Math.floor(asNum(r.active_launchpads_count, 0))),
    new_launchpads_72h: Math.max(0, Math.floor(asNum(r.new_launchpads_72h, 0))),
    new_projects_72h,
    filter_query: asStr(r.filter_query) || `chain=${slug}`,
    mainnet_announcement_url: asStr(r.mainnet_announcement_url) || null,
    expected_mainnet_at,
    expected_mainnet_text_zh,
    window_label_zh: asStr(r.window_label_zh) || undefined,
    new_projects_count,
    new_launchpads_count: Math.max(0, Math.floor(asNum(r.new_launchpads_count ?? r.new_launchpads_72h, 0))),
    summary_zh: asStr(r.summary_zh) || asStr(r.ignition_reason_zh) || undefined,
    filter_projects_query: asStr(r.filter_projects_query) || `?tab=all&chains=${slug}`,
    filter_launchpads_query: asStr(r.filter_launchpads_query) || `?tab=all&chains=${slug}&category=meme_launchpad`,
    ...(updated_at ? { updated_at } : {}),
  };
}

export function adaptChainOpportunitiesResponse(raw: unknown): ChainOpportunitiesResponse {
  if (!raw || typeof raw !== 'object') return { ...EMPTY_RESPONSE };
  const top = raw as Record<string, unknown>;
  const payload =
    top.data && typeof top.data === 'object'
      ? (top.data as Record<string, unknown>)
      : top;

  const rawChains = Array.isArray(payload.chains) ? payload.chains : [];
  const chains = rawChains
    .map(adaptChainOpportunityItem)
    .filter((item): item is ChainOpportunityItem => item !== null);

  const trueHeatingCount = chains.filter(isTrueHeatingChain).length;
  const teaserCount = chains.filter(isMainnetTeaserChain).length;
  const hasHeating =
    typeof payload.has_heating_chains === 'boolean'
      ? payload.has_heating_chains && trueHeatingCount > 0
      : trueHeatingCount > 0;

  return {
    chains,
    total: Math.max(chains.length, Math.floor(asNum(payload.total, chains.length))),
    has_heating_chains: hasHeating,
    heating_chains_count: trueHeatingCount,
    mainnet_teaser_chains_count: teaserCount,
    updated_at: asStr(payload.updated_at),
  };
}

export function buildChainOpportunitiesUrl(query: ChainOpportunitiesQuery = {}): string {
  const tier = query.tier === 'hot' || query.tier === 'warm' ? query.tier : 'all';
  const minScore =
    typeof query.minScore === 'number' && Number.isFinite(query.minScore) && query.minScore > 0
      ? Math.floor(query.minScore)
      : 0;
  const limit =
    typeof query.limit === 'number' && Number.isFinite(query.limit) && query.limit > 0
      ? Math.min(30, Math.floor(query.limit))
      : 10;

  const qs = new URLSearchParams({
    tier,
    min_score: String(minScore),
    limit: String(limit),
  });
  return `/api/v1/chains/opportunities?${qs.toString()}`;
}

export async function fetchChainOpportunitiesSilent(
  query: ChainOpportunitiesQuery = {},
  opts: { fetchFn?: typeof globalThis.fetch; timeoutMs?: number } = {},
): Promise<ChainOpportunitiesResponse> {
  if (!opts.fetchFn && typeof globalThis.fetch !== 'function') return { ...EMPTY_RESPONSE };

  const url = buildChainOpportunitiesUrl(query);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer =
    ctrl && timeoutMs > 0
      ? globalThis.setTimeout(() => ctrl.abort(), timeoutMs)
      : null;

  try {
    const init: RequestInit = {
      method: 'GET',
      credentials: 'include',
      headers: { Accept: 'application/json' },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    };
    const res = opts.fetchFn ? await opts.fetchFn(url, init) : await globalThis.fetch(url, init);
    if (!res || !res.ok) return { ...EMPTY_RESPONSE };

    const text = await res.text();
    if (!text) return { ...EMPTY_RESPONSE };
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (!parsed || parsed.ok === false) return { ...EMPTY_RESPONSE };
    return adaptChainOpportunitiesResponse(parsed);
  } catch {
    return { ...EMPTY_RESPONSE };
  } finally {
    if (timer !== null) globalThis.clearTimeout(timer);
  }
}

export function peekChainOpportunities(
  query: ChainOpportunitiesQuery = {},
): ChainOpportunitiesResponse | undefined {
  return peekSwrCache<ChainOpportunitiesResponse>(
    `chains:opportunities:${buildChainOpportunitiesUrl(query)}`,
  );
}

export async function fetchChainOpportunities(
  query: ChainOpportunitiesQuery = {},
  opts: FetchChainOpportunitiesOptions = {},
): Promise<ChainOpportunitiesResponse> {
  const { fetchFn, timeoutMs, ...swrOpts } = opts;
  if (fetchFn) {
    return fetchChainOpportunitiesSilent(query, { fetchFn, timeoutMs });
  }
  const url = buildChainOpportunitiesUrl(query);
  try {
    return await withSwrCache(
      `chains:opportunities:${url}`,
      () => fetchChainOpportunitiesSilent(query, { timeoutMs }),
      { freshMs: 60_000, ...swrOpts },
    );
  } catch {
    return { ...EMPTY_RESPONSE };
  }
}

export interface ChainDropdownOption {
  slug: string;
  name: string;
  count: number;
  signalLamp: ChainSignalLampLevel;
  isHeating?: boolean;
  hasMainnetTeaser?: boolean;
  ignitionReasonZh?: string;
}

function lampPriority(lamp: ChainSignalLampLevel): number {
  return lamp === 'hot' ? 2 : lamp === 'warm' ? 1 : 0;
}

export function buildChainDropdownOptions(
  chains: ReadonlyArray<{ slug: string; name: string; count: number }>,
  opportunities: ReadonlyArray<ChainOpportunityItem>,
): ChainDropdownOption[] {
  const heatingMap = new Map<string, ChainOpportunityItem>();
  const teaserMap = new Map<string, ChainOpportunityItem>();
  for (const opp of opportunities) {
    const slug = String(opp.slug || '').trim().toLowerCase();
    if (!slug) continue;
    if (isTrueHeatingChain(opp)) heatingMap.set(slug, opp);
    else if (isMainnetTeaserChain(opp)) teaserMap.set(slug, opp);
  }
  const bySlug = new Map<string, ChainDropdownOption>();
  for (const c of chains) {
    const slug = String(c.slug || '').trim().toLowerCase();
    if (!slug) continue;
    const hotOpp = heatingMap.get(slug);
    const teaserOpp = !hotOpp ? teaserMap.get(slug) : undefined;
    bySlug.set(slug, {
      slug,
      name: c.name || hotOpp?.display_name_zh || hotOpp?.display_name || teaserOpp?.display_name_zh || teaserOpp?.display_name || slug,
      count: c.count ?? 0,
      signalLamp: hotOpp ? (hotOpp.signal_lamp === 'hot' ? 'hot' : 'warm') : 'off',
      isHeating: Boolean(hotOpp),
      hasMainnetTeaser: Boolean(teaserOpp),
      ignitionReasonZh: hotOpp?.ignition_reason_zh || teaserOpp?.ignition_reason_zh || undefined,
    });
  }
  for (const [slug, opp] of heatingMap.entries()) {
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        name: opp.display_name_zh || opp.display_name || slug,
        count: opp.active_launchpads_count || opp.new_projects_count || opp.new_projects_72h || 0,
        signalLamp: opp.signal_lamp === 'hot' ? 'hot' : 'warm',
        isHeating: true,
        hasMainnetTeaser: false,
        ignitionReasonZh: opp.ignition_reason_zh || undefined,
      });
    }
  }
  for (const [slug, opp] of teaserMap.entries()) {
    if (!bySlug.has(slug)) {
      bySlug.set(slug, {
        slug,
        name: opp.display_name_zh || opp.display_name || slug,
        count: opp.active_launchpads_count || 0,
        signalLamp: 'off',
        isHeating: false,
        hasMainnetTeaser: true,
        ignitionReasonZh: opp.ignition_reason_zh || undefined,
      });
    }
  }
  return Array.from(bySlug.values()).sort((a, b) => {
    const lp = lampPriority(b.signalLamp) - lampPriority(a.signalLamp);
    if (lp !== 0) return lp;
    if (Boolean(b.hasMainnetTeaser) !== Boolean(a.hasMainnetTeaser)) return b.hasMainnetTeaser ? 1 : -1;
    if (b.count !== a.count) return b.count - a.count;
    return a.name.localeCompare(b.name);
  });
}
