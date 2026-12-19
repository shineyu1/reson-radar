import { adaptDiscoverResponse } from './api-adapters';
import { apiRequest } from './api-client';
import { clearSwrCache, peekSwrCache, withSwrCache } from './api-swr-cache';
import type {
  AdminAffiliateCommissionItem,
  AdminRedeemCodeItem,
  DiscoverQuery,
  DiscoverResponse,
  LangCode,
  RedeemCodeResponse,
  UserAffiliateSummary,
} from '../types/api';

type AnyRec = Record<string, unknown>;

export async function redeemProCode(code: string): Promise<RedeemCodeResponse> {
  const res = await apiRequest<RedeemCodeResponse>('/api/v1/billing/redeem', {
    method: 'POST',
    body: JSON.stringify({ code: code.trim().toUpperCase() }),
  });
  clearSwrCache();
  return res;
}

export async function fetchAffiliateSummary(): Promise<UserAffiliateSummary> {
  const raw = await apiRequest<AnyRec>('/api/v1/billing/affiliate');
  return {
    referral_code: String(raw.referral_code || ''),
    referral_url: String(raw.referral_url || ''),
    commission_rate: Number(raw.commission_rate ?? 0.3),
    referred_users_count: Number(raw.referred_users_count ?? 0),
    paid_orders_count: Number(raw.paid_orders_count ?? 0),
    total_earned_usd: Number(raw.total_earned_usd ?? 0),
    pending_payout_usd: Number(raw.pending_payout_usd ?? 0),
    paid_out_usd: Number(raw.paid_out_usd ?? 0),
    recent_commissions: Array.isArray(raw.recent_commissions)
      ? (raw.recent_commissions as AdminAffiliateCommissionItem[])
      : [],
  };
}

export function bindAffiliateReferrer(referralCode: string) {
  return apiRequest<{ bound: boolean; referrer_user_id: string | null; reason?: string }>(
    '/api/v1/billing/affiliate/bind',
    {
      method: 'POST',
      body: JSON.stringify({ referral_code: referralCode.trim().toUpperCase() }),
    }
  );
}

function buildIcmQueryString(query: DiscoverQuery = {}, lang: LangCode = 'zh'): string {
  const params = new URLSearchParams();
  params.set('lang', lang);
  if (query.chain && query.chain !== 'all') params.set('chain', query.chain);
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.sort === 'latest') params.set('sort', 'latest');
  else if (query.sort === 'growth') params.set('sort', 'followers');
  else params.set('sort', 'icm_score');
  if (typeof query.offset === 'number' && query.offset > 0) params.set('offset', String(query.offset));
  if (typeof query.limit === 'number' && query.limit > 0) params.set('limit', String(query.limit));
  return params.toString();
}

export function peekOfficialIcmCache(query: DiscoverQuery = {}, lang: LangCode = 'zh'): DiscoverResponse | undefined {
  return peekSwrCache<DiscoverResponse>(`icm:${buildIcmQueryString(query, lang)}`);
}

export function fetchOfficialIcmProjects(
  query: DiscoverQuery = {},
  lang: LangCode = 'zh',
  signal?: AbortSignal
): Promise<DiscoverResponse> {
  const qs = buildIcmQueryString(query, lang);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return withSwrCache(
    `icm:${qs}`,
    async () => adaptDiscoverResponse(await apiRequest<AnyRec>(`/api/v1/projects/icm?${qs}`)),
    { freshMs: 60_000 }
  );
}

export async function fetchAdminRedeemCodes(adminToken?: string): Promise<AdminRedeemCodeItem[]> {
  const raw = await apiRequest<AnyRec>('/api/v1/admin/redeem-codes', { adminToken });
  return Array.isArray(raw.items) ? (raw.items as AdminRedeemCodeItem[]) : [];
}

export async function createAdminRedeemCodes(
  input: {
    plan_code?: 'pro_personal' | 'pro_curator';
    duration_days?: number;
    count?: number;
    max_uses?: number;
    custom_code?: string;
    note?: string;
  },
  adminToken?: string
): Promise<AdminRedeemCodeItem[]> {
  const raw = await apiRequest<AnyRec>('/api/v1/admin/redeem-codes', {
    method: 'POST',
    body: JSON.stringify(input),
    adminToken,
  });
  return Array.isArray(raw.items) ? (raw.items as AdminRedeemCodeItem[]) : [];
}

export function revokeAdminRedeemCode(code: string, adminToken?: string) {
  return apiRequest<{ revoked: boolean; code: string }>(
    `/api/v1/admin/redeem-codes/${encodeURIComponent(code)}/revoke`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export async function fetchAdminAffiliates(adminToken?: string): Promise<AdminAffiliateCommissionItem[]> {
  const raw = await apiRequest<AnyRec>('/api/v1/admin/affiliates', { adminToken });
  return Array.isArray(raw.items) ? (raw.items as AdminAffiliateCommissionItem[]) : [];
}

export function markAdminAffiliatePaid(id: string, payoutNote = '', adminToken?: string) {
  return apiRequest<{ updated: boolean; id: string }>(
    `/api/v1/admin/affiliates/${encodeURIComponent(id)}/mark-paid`,
    { method: 'POST', body: JSON.stringify({ payout_note: payoutNote }), adminToken }
  );
}
