import { apiRequest } from './api-client';
import { invalidateSwrPrefix, peekSwrCache, withSwrCache } from './api-swr-cache';
import type { LangCode, SmartCircleSummary } from '../types/api';

export type SpotlightKind = 'chain' | 'protocol_eco';

export interface SpotlightSummaryDto {
  slug: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en: string;
  tagline_zh: string;
  tagline_en: string;
  parent_chain_slug: string;
  seed_handles: string[];
  keywords: string[];
  status: string;
  pinned_order: number;
  project_count: number;
  new_7d_count: number;
  early_bird_count: number;
  funded_count: number;
  smart_total: number;
  top_apps_preview: Array<{ handle: string | null; display_name: string; avatar_url: string }>;
}

export interface EmergingCandidateDto {
  slug: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en: string;
  parent_chain_slug: string;
  project_count: number;
  new_7d_count: number;
  smart_total: number;
  seed_handles: string[];
  keywords: string[];
  reason_zh: string;
  reason_en: string;
  sample_projects: string[];
}

export interface SpotlightProjectItemDto {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  grade: string;
  pool_tier: string;
  heat_status: 'heating' | 'steady' | 'cooling';
  signal_score: number;
  chain_slug: string;
  subsector_id: string;
  subsector_label_zh: string;
  subsector_label_en: string;
  is_funded: boolean;
  funding_label_zh: string;
  followers_now: number;
  followers_24h_delta: number;
  smart_count: number;
  smart_delta_7d: number;
  smart_circle?: SmartCircleSummary | null;
  first_seen_at: string;
  one_liner_zh: string;
  one_liner_en: string;
  website_url: string;
  locked: boolean;
  locked_band?: string;
}

export interface SpotlightSubsectorStatDto {
  id: string;
  label_zh: string;
  label_en: string;
  count: number;
  smart_total: number;
  new_7d_count: number;
  heat_share_pct: number;
}

export interface SpotlightFeedItemDto {
  id: string;
  kind: 'official_signal' | 'profile_change' | 'smart_money';
  project_handle: string | null;
  display_name: string;
  title_zh: string;
  summary_zh: string;
  source_url: string;
  occurred_at: string;
  locked: boolean;
}

export interface SpotlightMilestoneItemDto {
  id: number;
  project_handle: string | null;
  display_name: string;
  stage_name_zh: string;
  time_label_zh: string;
  starts_at: string | null;
  ends_at: string | null;
  status: string;
  entry_url: string;
  locked: boolean;
}

export interface SpotlightCorePersonDto {
  handle: string | null;
  display_name: string;
  avatar_url: string;
  entity_type: string;
  role_label_zh: string;
  tier: string;
  org_or_title: string;
  backed_count: number;
  is_seed: boolean;
  twitter_url: string | null;
  recent_targets: Array<{ handle: string | null; display_name: string; locked: boolean }>;
}

export interface SpotlightDetailDto {
  spotlight: {
    slug: string;
    kind: SpotlightKind;
    display_name_zh: string;
    display_name_en: string;
    tagline_zh: string;
    tagline_en: string;
    parent_chain_slug: string;
    seed_handles: string[];
    keywords: string[];
    status: string;
    pinned_order: number;
  };
  metrics: {
    total_projects: number;
    new_7d_count: number;
    early_bird_count: number;
    funded_count: number;
    smart_total: number;
  };
  subsectors: SpotlightSubsectorStatDto[];
  smart_focus: SpotlightProjectItemDto[];
  projects: SpotlightProjectItemDto[];
  live_feed: SpotlightFeedItemDto[];
  milestones: SpotlightMilestoneItemDto[];
  core_people: SpotlightCorePersonDto[];
}

export interface SpotlightsListResponse {
  spotlights: SpotlightSummaryDto[];
  emerging_candidates: EmergingCandidateDto[];
}

export function peekSpotlightsCache(lang: LangCode = 'zh'): SpotlightsListResponse | undefined {
  return peekSwrCache<SpotlightsListResponse>(`eco:spotlights:${lang}`);
}

export function fetchEcosystemSpotlights(lang: LangCode = 'zh', force = false): Promise<SpotlightsListResponse> {
  const key = `eco:spotlights:${lang}`;
  if (force) invalidateSwrPrefix('eco:spotlights:');
  return withSwrCache(key, () => apiRequest<SpotlightsListResponse>(`/api/v1/ecosystems/spotlights?lang=${encodeURIComponent(lang)}`));
}

export function peekSpotlightDetailCache(slug: string, lang: LangCode = 'zh'): SpotlightDetailDto | undefined {
  return peekSwrCache<SpotlightDetailDto>(`eco:detail:${slug.toLowerCase()}:${lang}`);
}

export function fetchSpotlightDetail(slug: string, lang: LangCode = 'zh', force = false): Promise<SpotlightDetailDto> {
  const clean = slug.trim().toLowerCase();
  const key = `eco:detail:${clean}:${lang}`;
  if (force) invalidateSwrPrefix(`eco:detail:${clean}:`);
  return withSwrCache(key, () => apiRequest<SpotlightDetailDto>(`/api/v1/ecosystems/spotlights/${encodeURIComponent(clean)}?lang=${encodeURIComponent(lang)}`));
}

export async function createSpotlightEcosystem(payload: {
  slug?: string;
  kind: SpotlightKind;
  display_name_zh: string;
  display_name_en?: string;
  tagline_zh?: string;
  parent_chain_slug?: string;
  seed_handles: string[];
  keywords: string[];
}): Promise<{ slug: string; seeds_registered: number; detail: SpotlightDetailDto | null }> {
  const res = await apiRequest<{ slug: string; seeds_registered: number; detail: SpotlightDetailDto | null }>('/api/v1/ecosystems/spotlights', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  invalidateSwrPrefix('eco:');
  return res;
}

export async function archiveSpotlightEcosystem(slug: string): Promise<{ ok: boolean }> {
  const res = await apiRequest<{ ok: boolean }>(`/api/v1/ecosystems/spotlights/${encodeURIComponent(slug)}`, {
    method: 'PATCH',
    body: JSON.stringify({ status: 'archived' }),
  });
  invalidateSwrPrefix('eco:');
  return res;
}

export async function addSpotlightSeed(slug: string, handle: string): Promise<{ ok: boolean; handle: string; seed_handles: string[] }> {
  const res = await apiRequest<{ ok: boolean; handle: string; seed_handles: string[] }>(
    `/api/v1/ecosystems/spotlights/${encodeURIComponent(slug)}/seeds`,
    {
      method: 'POST',
      body: JSON.stringify({ handle }),
    },
  );
  invalidateSwrPrefix('eco:');
  return res;
}
