import { apiRequest } from './api-client';

export interface CampaignPublicSettings {
  gate_enabled: boolean;
  campaign_enabled: boolean;
  target_x_handle: string;
  target_tweet_url: string;
  retention_days_required: number;
}

export interface EarlyWallUser {
  x_username: string;
  display_name: string;
  avatar_url: string;
  joined_at: string;
}

export interface EarlyUsersWallResponse {
  settings: CampaignPublicSettings;
  total_early_users: number;
  users: EarlyWallUser[];
}

export interface AdminControlUserRow {
  id: string;
  x_user_id: string;
  x_username: string;
  x_avatar_url: string;
  display_name: string;
  email: string;
  role: string;
  plan_code: string;
  plan_expires_at: string;
  created_at: string;
  last_login_at: string;
  grant_status: string;
  grant_source: string;
  proof_tweet_url: string;
  retention_days: number;
  retention_locked: boolean;
  has_access: boolean;
  access_reason: string;
  revoke_reason: string;
}

export interface AdminControlOverviewResponse {
  settings: CampaignPublicSettings & { updated_at: string };
  stats: {
    total_users: number;
    unlocked_users: number;
    campaign_active: number;
    retention_graduated: number;
    paid_users: number;
    revoked_or_banned: number;
  };
  users: AdminControlUserRow[];
}

export type AdminControlOverviewRawPayload = Partial<AdminControlOverviewResponse> & {
  access_gate?: Partial<CampaignPublicSettings & { updated_at?: string }> | null;
  campaign?: Partial<CampaignPublicSettings & { updated_at?: string }> | null;
  overview?: Partial<AdminControlOverviewResponse> | null;
};

export function resolveAdminControlSettings(
  raw?: AdminControlOverviewRawPayload | null,
): CampaignPublicSettings & { updated_at: string } {
  const settings = raw?.settings ?? raw?.overview?.settings ?? raw?.access_gate ?? raw?.campaign ?? undefined;
  const retentionRaw = Number(settings?.retention_days_required);
  const updatedAt = settings && 'updated_at' in settings && typeof settings.updated_at === 'string'
    ? settings.updated_at
    : '';
  return {
    gate_enabled: Boolean(settings?.gate_enabled ?? false),
    campaign_enabled: settings?.campaign_enabled ?? true,
    target_x_handle: typeof settings?.target_x_handle === 'string' && settings.target_x_handle.trim()
      ? settings.target_x_handle
      : '',
    target_tweet_url: typeof settings?.target_tweet_url === 'string' ? settings.target_tweet_url : '',
    retention_days_required: Number.isFinite(retentionRaw) && retentionRaw >= 1 ? retentionRaw : 7,
    updated_at: updatedAt,
  };
}

export function normalizeAdminControlOverview(
  raw?: AdminControlOverviewRawPayload | null,
): AdminControlOverviewResponse {
  const source = raw?.overview ?? raw;
  const stats = source?.stats;
  return {
    settings: resolveAdminControlSettings(raw),
    stats: {
      total_users: Number(stats?.total_users ?? 0) || 0,
      unlocked_users: Number(stats?.unlocked_users ?? 0) || 0,
      campaign_active: Number(stats?.campaign_active ?? 0) || 0,
      retention_graduated: Number(stats?.retention_graduated ?? 0) || 0,
      paid_users: Number(stats?.paid_users ?? 0) || 0,
      revoked_or_banned: Number(stats?.revoked_or_banned ?? 0) || 0,
    },
    users: Array.isArray(source?.users) ? source.users : [],
  };
}

export function fetchEarlyUsersWall(): Promise<EarlyUsersWallResponse> {
  return apiRequest<EarlyUsersWallResponse>('/api/v1/campaign/early-users');
}

export function fetchLandingShowcase(lang: string): Promise<{
  projects: unknown[];
  calendar: unknown;
  oracle: unknown;
}> {
  return apiRequest(`/api/v1/landing/showcase?lang=${encodeURIComponent(lang)}`);
}

export function verifyCampaignUnlock(proofUrl?: string): Promise<{ unlocked: boolean; proof_tweet_url: string }> {
  return apiRequest('/api/v1/campaign/verify', {
    method: 'POST',
    body: JSON.stringify({ proof_url: proofUrl || '' }),
  });
}

export async function fetchAdminControlOverview(adminToken?: string): Promise<AdminControlOverviewResponse> {
  const raw = await apiRequest<AdminControlOverviewRawPayload | null>('/api/v1/admin/control/overview', { adminToken });
  return normalizeAdminControlOverview(raw);
}

export function updateAdminControlSettings(
  patch: Partial<CampaignPublicSettings>,
  adminToken?: string,
): Promise<{ settings: CampaignPublicSettings }> {
  return apiRequest('/api/v1/admin/control/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
    adminToken,
  });
}

export function runAdminUserAction(
  userId: string,
  action: 'grant_free' | 'revoke' | 'grant_pro_30d' | 'ban' | 'unban',
  adminToken?: string,
): Promise<{ user_id: string; action: string }> {
  return apiRequest(`/api/v1/admin/control/users/${encodeURIComponent(userId)}/action`, {
    method: 'POST',
    body: JSON.stringify({ action }),
    adminToken,
  });
}

export function triggerAdminRetentionCheck(adminToken?: string): Promise<{
  checked: number;
  graduated: number;
  revoked: number;
  checked_at: string;
}> {
  return apiRequest('/api/v1/admin/control/retention-check', {
    method: 'POST',
    adminToken,
  });
}
