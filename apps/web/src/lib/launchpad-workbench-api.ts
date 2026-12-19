/**
 * API Client for the Unified Launchpad Workbench & Detail Timeline (`<= 120L`).
 */

import { apiRequest } from './api-client';
import { invalidateSwrPrefix, peekSwrCache, withSwrCache, type SwrCacheOptions } from './api-swr-cache';
import type {
  LaunchpadDaysFilter,
  LaunchpadReadFilter,
  LaunchpadUnifiedDetailResponse,
  LaunchpadWorkbenchResponse,
  LaunchpadWorkbenchTab,
} from '../types/launchpad-workbench';

export interface LaunchpadWorkbenchQueryParams {
  tab: LaunchpadWorkbenchTab;
  chain: string;
  days: LaunchpadDaysFilter;
  read_state: LaunchpadReadFilter;
  q: string;
  page: number;
  page_size?: number;
}

export function buildLaunchpadWorkbenchUrl(params: LaunchpadWorkbenchQueryParams): string {
  const qs = new URLSearchParams();
  qs.set('tab', params.tab);
  if (params.chain && params.chain !== 'all') qs.set('chain', params.chain);
  if (params.days && params.days !== 'all') qs.set('days', params.days);
  if (params.read_state && params.read_state !== 'all') qs.set('read_state', params.read_state);
  if (params.q && params.q.trim()) qs.set('q', params.q.trim());
  qs.set('page', String(Math.max(1, params.page)));
  qs.set('page_size', String(params.page_size ?? 24));
  return `/api/v1/launchpads/workbench?${qs.toString()}`;
}

export function peekLaunchpadWorkbench(params: LaunchpadWorkbenchQueryParams): LaunchpadWorkbenchResponse | undefined {
  return peekSwrCache<LaunchpadWorkbenchResponse>(`lp-wb:${buildLaunchpadWorkbenchUrl(params)}`);
}

export function fetchLaunchpadWorkbench(
  params: LaunchpadWorkbenchQueryParams,
  opts: SwrCacheOptions = {},
): Promise<LaunchpadWorkbenchResponse> {
  const url = buildLaunchpadWorkbenchUrl(params);
  return withSwrCache(
    `lp-wb:${url}`,
    async () => apiRequest<LaunchpadWorkbenchResponse>(url),
    { freshMs: 30_000, ...opts },
  );
}

export function fetchLaunchpadUnifiedDetail(
  id: string,
  opts: SwrCacheOptions = {},
): Promise<LaunchpadUnifiedDetailResponse> {
  const clean = encodeURIComponent(String(id || '').trim());
  return withSwrCache(
    `lp-detail-u:${clean}`,
    async () => apiRequest<LaunchpadUnifiedDetailResponse>(`/api/v1/launchpads/${clean}`),
    { freshMs: 25_000, ...opts },
  );
}

export async function toggleLaunchpadSpecialTrack(handleOrId: string, nextTracked: boolean): Promise<void> {
  const clean = String(handleOrId || '').trim().replace(/^@+/, '');
  if (!clean) return;
  await apiRequest(`/api/v1/projects/${encodeURIComponent(clean)}/state`, {
    method: 'PATCH',
    body: JSON.stringify({ work_state: nextTracked ? 'tracking' : 'inbox' }),
  });
  invalidateSwrPrefix('lp-wb:');
  invalidateSwrPrefix('lp-detail-u:');
  invalidateSwrPrefix('tracking:');
}

export async function setLaunchpadReadState(handleOrId: string, action: 'seen' | 'unread'): Promise<void> {
  const clean = String(handleOrId || '').trim().replace(/^@+/, '');
  if (!clean) return;
  await apiRequest(`/api/v1/projects/${encodeURIComponent(clean)}/inbox`, {
    method: 'POST',
    body: JSON.stringify({ action }),
  });
  invalidateSwrPrefix('lp-wb:');
  invalidateSwrPrefix('lp-detail-u:');
}
