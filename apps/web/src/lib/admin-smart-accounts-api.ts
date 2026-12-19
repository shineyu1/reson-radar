import { apiRequest } from './api-client';
import type { AdminSmartRadarSummary, LangCode, RadarTier, WatcherScoreBreakdown } from '../types/api';

export interface AdminSmartAccountItem {
  handle: string;
  display_name: string;
  status: 'active' | 'probation' | 'paused' | 'rejected' | string;
  role: string;
  tier: string;
  scout_power_score: number;
  weight: number;
  pinned_immune: boolean;
  entity_type: string;
  role_axis: string;
  chain_tags: string[];
  play_tags: string[];
  social_circle: string;
  hygiene_tier: 'sniper' | 'normal' | 'watery' | string;
  bio: string;
  note: string;
  avatar_url: string;
  followers: number;
  following_count: number;
  early_hits: number;
  sample_count: number;
  wilson_lower_95: number;
  noise_ratio: number;
  last_scanned_at: string;
  demote_reason: string;
  updated_at: string;
  radar_tier?: RadarTier | string | null;
  watcher_quality_score?: number | null;
  score_breakdown?: WatcherScoreBreakdown | null;
}

export interface AdminSmartAccountsKpis {
  active_count: number;
  probation_auto_count: number;
  elite_75_count: number;
  never_scanned_count: number;
}

export interface AdminSmartAccountsFacetItem {
  value: string;
  count: number;
}

export interface AdminSmartAccountsListResponse {
  items: AdminSmartAccountItem[];
  total: number;
  offset: number;
  limit: number;
  kpis: AdminSmartAccountsKpis;
  radar_summary?: AdminSmartRadarSummary | null;
  facets: {
    role_axes: AdminSmartAccountsFacetItem[];
    chains: AdminSmartAccountsFacetItem[];
    play_tags: AdminSmartAccountsFacetItem[];
    social_circles: AdminSmartAccountsFacetItem[];
    statuses: AdminSmartAccountsFacetItem[];
  };
}

export interface AdminSmartAccountBatchPayload {
  raw_text?: string;
  handles?: string[];
  status?: 'active' | 'probation';
  role_axis?: string;
  social_circle?: string;
  chain_tags?: string[];
  play_tags?: string[];
  note?: string;
}

export interface AdminSmartAccountBatchResult {
  created_count: number;
  updated_count: number;
  skipped_count: number;
  skipped: string[];
}

export interface AdminSmartAccountPatchPayload {
  status?: 'active' | 'probation' | 'paused' | 'rejected';
  radar_tier?: RadarTier;
  pinned_immune?: boolean;
  role_axis?: string;
  chain_tags?: string[];
  play_tags?: string[];
  social_circle?: string;
  note?: string;
}

export const ROLE_AXIS_LABELS: Record<string, { zh: string; en: string }> = {
  roaming_hunter: { zh: '跨链猎手', en: 'Roaming Hunter' },
  founder_builder: { zh: '创始人/建设者', en: 'Founder/Builder' },
  vc_angel: { zh: 'VC/天使', en: 'VC/Angel' },
  eco_official: { zh: '生态官方', en: 'Eco Official' },
  launchpad_scout: { zh: '打新捕手', en: 'Launchpad Scout' },
  alpha_kol: { zh: 'Alpha KOL', en: 'Alpha KOL' },
  wire_sensor: { zh: '快讯雷达', en: 'Wire Sensor' },
};

export const PLAY_TAG_LABELS: Record<string, { zh: string; en: string }> = {
  launchpad_snipe: { zh: '打新/公募', en: 'Launchpad' },
  free_mint_wl: { zh: '白单/FreeMint', en: 'FreeMint/WL' },
  testnet_points: { zh: '测试网/积分', en: 'Testnet/Pts' },
  defi_yield_vault: { zh: 'DeFi/收益库', en: 'DeFi/Vault' },
  ai_agent_meme: { zh: 'AI/Agent', en: 'AI/Agent' },
  seed_stealth: { zh: '潜伏早期', en: 'Seed/Stealth' },
};

export const CIRCLE_LABELS: Record<string, { zh: string; en: string }> = {
  cn_hunter_circle: { zh: '华语猎手圈', en: 'CN Hunters' },
  en_ct_alpha: { zh: '英文 CT 圈', en: 'EN CT Alpha' },
  kr_asia_circle: { zh: '韩日亚太圈', en: 'KR/Asia' },
  tier1_vc_circle: { zh: '一线 VC 圈', en: 'Tier1 VC' },
  founder_mafia: { zh: '创始人圈', en: 'Founders' },
  sensor_wire: { zh: '情报哨兵', en: 'Wire Sensor' },
};

export const HYGIENE_LABELS: Record<string, { zh: string; en: string }> = {
  sniper: { zh: '精准狙击', en: 'Sniper' },
  normal: { zh: '正常关注', en: 'Normal' },
  watery: { zh: '偏水降权', en: 'Watery' },
};

export function labelOf(
  dict: Record<string, { zh: string; en: string }>,
  key: string,
  lang: LangCode,
): string {
  const hit = dict[key];
  if (!hit) return key;
  return lang === 'en' ? hit.en : hit.zh;
}

export async function fetchAdminSmartAccounts(
  query: {
    q?: string;
    status?: string;
    role_axis?: string;
    chain?: string;
    play_tag?: string;
    social_circle?: string;
    radar_tier?: string;
    hygiene_tier?: string;
    sort?: string;
    limit?: number;
    offset?: number;
  } = {},
  adminToken?: string,
): Promise<AdminSmartAccountsListResponse> {
  const qs = new URLSearchParams();
  if (query.q?.trim()) qs.set('q', query.q.trim());
  if (query.status && query.status !== 'all') qs.set('status', query.status);
  if (query.role_axis && query.role_axis !== 'all') qs.set('role_axis', query.role_axis);
  if (query.chain && query.chain !== 'all') qs.set('chain', query.chain);
  if (query.play_tag && query.play_tag !== 'all') qs.set('play_tag', query.play_tag);
  if (query.social_circle && query.social_circle !== 'all') qs.set('social_circle', query.social_circle);
  if (query.radar_tier && query.radar_tier !== 'all') qs.set('radar_tier', query.radar_tier);
  if (query.hygiene_tier && query.hygiene_tier !== 'all') qs.set('hygiene_tier', query.hygiene_tier);
  if (query.sort) qs.set('sort', query.sort);
  if (query.limit) qs.set('limit', String(query.limit));
  if (query.offset) qs.set('offset', String(query.offset));
  return apiRequest<AdminSmartAccountsListResponse>(`/api/v1/admin/smart-accounts?${qs.toString()}`, { adminToken });
}

export function batchAddAdminSmartAccounts(
  payload: AdminSmartAccountBatchPayload,
  adminToken?: string,
): Promise<AdminSmartAccountBatchResult> {
  return apiRequest<AdminSmartAccountBatchResult>('/api/v1/admin/smart-accounts/batch', {
    method: 'POST',
    body: JSON.stringify(payload),
    adminToken,
  });
}

export function patchAdminSmartAccount(
  handle: string,
  payload: AdminSmartAccountPatchPayload,
  adminToken?: string,
) {
  return apiRequest<Partial<AdminSmartAccountItem>>(
    `/api/v1/admin/smart-accounts/${encodeURIComponent(handle)}`,
    { method: 'PATCH', body: JSON.stringify(payload), adminToken },
  );
}
