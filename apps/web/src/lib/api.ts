import { apiRequest } from './api-client';
import { clearSwrCache, invalidateSwrPrefix, peekSwrCache, setSwrCache, withSwrCache } from './api-swr-cache';
import { submitOwnerProjectVerdict as rawSubmitOwnerProjectVerdict, type OwnerProjectVerdict, type OwnerVerdictResponse } from './admin-rl-api';
import {
  createDeliveryChannel as rawCreateDeliveryChannel,
  deleteDeliveryChannel as rawDeleteDeliveryChannel,
  fetchDeliveryChannels as rawFetchDeliveryChannels,
  fetchOfficialTgStatus,
  initTgDeliveryBind,
  sendDeliveryTestPush as rawSendDeliveryTestPush,
  unbindOfficialTg as rawUnbindOfficialTg,
  updateAllDeliveryPreferences as rawUpdateAllDeliveryPreferences,
  updateDeliveryChannel as rawUpdateDeliveryChannel,
  updateOfficialTgPreferences as rawUpdateOfficialTgPreferences,
} from './api-delivery';
import { fetchDeliveryHistory as rawFetchDeliveryHistory, type DeliveryHistoryItem, type DeliveryHistoryResponse, type DeliveryHistoryStats } from './api-delivery-history';
import {
  fetchDailyActionPlan,
  saveUserPlayProfile,
  sendDailyActionPlanToFeishu as rawSendDailyActionPlanToFeishu,
  submitProjectOutcome,
  triggerProjectDeepResearch,
} from './api-wave20';
import {
  adaptAuthMe, adaptBillingOrder, adaptCalendarResponse, adaptDiscoverResponse,
  adaptOracleResponse, adaptProjectDetail, adaptProjectSummary, adaptUserState,
  adaptWarRoomDetail, normalizeAnchors,
} from './api-adapters';
import { adaptSignalPoolResponse } from './signal-helpers';
import { extractCleanHandleFromInput } from './search-query';
import { buildDiscoverCacheKey } from './v3-discover-query';
import { getStoredReferralCode } from './app-bootstrap';
import type {
  ActionStatus, AuthMeResponse, BillingOrder, CalendarResponse, DiscoverQuery,
  DiscoverResponse, LangCode, OracleResponse, ProjectDetail, ProjectSummary,
  SignalPoolQuery, SignalPoolResponse, UserProjectState, WarRoomChainItem, WarRoomDetailResponse,
} from '../types/api';

export * from './admin-api';
export type { OwnerProjectVerdict, OwnerVerdictResponse, DeliveryHistoryItem, DeliveryHistoryResponse, DeliveryHistoryStats };
export * from './api-wave13';
export { fetchDailyActionPlan, saveUserPlayProfile, submitProjectOutcome, triggerProjectDeepResearch };
export { refreshProjectLivePulse, fetchProjectSharePreview, fetchCalendarSAutoRemind, toggleCalendarSAutoRemind } from './api-wave21';
export { clearSwrCache, invalidateSwrPrefix, initTgDeliveryBind, fetchOfficialTgStatus };

export async function sendDailyActionPlanToFeishu() {
  const res = await rawSendDailyActionPlanToFeishu();
  invalidateSwrPrefix('delivery:history:');
  return res;
}

type AnyRec = Record<string, unknown>;

export async function submitOwnerProjectVerdict(
  handle: string,
  verdict: OwnerProjectVerdict,
  note?: string,
  adminToken?: string
): Promise<OwnerVerdictResponse> {
  const res = await rawSubmitOwnerProjectVerdict(handle, verdict, note, adminToken);
  invalidateSwrPrefix('discover:');
  invalidateSwrPrefix('heavyweights:');
  invalidateSwrPrefix('tracking:');
  invalidateSwrPrefix('warroom:');
  invalidateSwrPrefix('oracle:');
  return res;
}

/* ------------------------------ Auth -------------------------------------- */

export async function fetchAuthMe(): Promise<AuthMeResponse> {
  try {
    return adaptAuthMe(await apiRequest<AnyRec>('/api/v1/auth/me'));
  } catch {
    return { authenticated: false, plan_tier: 'free', user: null };
  }
}

export function requestEmailOtp(email: string) {
  const isLocalHost =
    typeof window !== 'undefined' &&
    (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost');
  return apiRequest<{ sent?: boolean; delivery_mode?: 'smtp' | 'dev_console' | 'resend'; dev_code?: string; expires_in_sec?: number; message?: string }>(
    '/api/v1/auth/email/send-code',
    { method: 'POST', body: JSON.stringify({ email, ...(isLocalHost ? { return_dev_code: true } : {}) }) }
  );
}

export async function verifyEmailOtp(email: string, code: string): Promise<AuthMeResponse> {
  const ref = getStoredReferralCode();
  const raw = await apiRequest<AnyRec>('/api/v1/auth/email/verify', {
    method: 'POST',
    body: JSON.stringify({ email, code, ...(ref ? { referral_code: ref } : {}) }),
  });
  clearSwrCache();
  return adaptAuthMe(raw);
}

export function initTelegramAuth() {
  return apiRequest<{ token: string; deep_link: string; bot_username: string; expires_at: string }>('/api/v1/auth/telegram/init', { method: 'POST' });
}

export async function pollTelegramAuth(token: string): Promise<{ status: 'pending' | 'authenticated' | 'expired'; auth?: AuthMeResponse }> {
  const ref = getStoredReferralCode();
  const refQs = ref ? `&referral_code=${encodeURIComponent(ref)}` : '';
  const raw = await apiRequest<AnyRec>(`/api/v1/auth/telegram/poll?token=${encodeURIComponent(token)}${refQs}`);
  const status = String(raw.status || 'pending') as 'pending' | 'authenticated' | 'expired';
  if (status === 'authenticated') clearSwrCache();
  return { status, auth: status === 'authenticated' ? adaptAuthMe((raw.auth as AnyRec) || raw) : undefined };
}

export async function logoutAuth() {
  try {
    return await apiRequest<{ ok?: boolean }>('/api/v1/auth/logout', { method: 'POST' });
  } finally {
    clearSwrCache();
  }
}

/* ------------------------------ Discover & Projects ----------------------- */

export { buildDiscoverCacheKey };

export function peekDiscoverCache(query: DiscoverQuery = {}, lang: LangCode = 'zh'): DiscoverResponse | undefined {
  return peekSwrCache<DiscoverResponse>(buildDiscoverCacheKey(query, lang));
}

export async function fetchDiscoverProjects(query: DiscoverQuery = {}, lang: LangCode = 'zh', signal?: AbortSignal): Promise<DiscoverResponse> {
  const key = buildDiscoverCacheKey(query, lang);
  const qs = key.slice('discover:'.length);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return withSwrCache(key, async () => adaptDiscoverResponse(await apiRequest<AnyRec>(`/api/v1/projects?${qs}`, { signal })));
}

function detailCacheKey(handle: string, lang: LangCode = 'zh'): string {
  return `project-detail:${handle.replace(/^@+/, '').trim().toLowerCase()}:${lang}`;
}

export function peekProjectDetailCache(handle: string, lang: LangCode = 'zh'): ProjectDetail | undefined {
  if (!handle) return undefined;
  return peekSwrCache<ProjectDetail>(detailCacheKey(handle, lang));
}

export function setProjectDetailCache(detail: ProjectDetail, lang: LangCode = 'zh'): void {
  if (!detail?.handle) return;
  setSwrCache(detailCacheKey(detail.handle, lang), detail);
}

export function prefetchProjectDetail(handle?: string | null, lang: LangCode = 'zh'): void {
  const clean = String(handle || '').replace(/^@+/, '').trim();
  if (!clean || clean.startsWith('locked-')) return;
  if (peekProjectDetailCache(clean, lang)) return;
  void fetchProjectDetail(clean, lang).catch(() => { /* silent hover/idle prefetch */ });
}

export async function fetchProjectDetail(handle: string, lang: LangCode = 'zh', signal?: AbortSignal): Promise<ProjectDetail> {
  const clean = handle.replace(/^@+/, '').trim();
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  return withSwrCache(
    detailCacheKey(clean, lang),
    async () => adaptProjectDetail(await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}?lang=${encodeURIComponent(lang)}`, { signal })),
    { freshMs: 60_000, staleMs: 300_000 }
  );
}

export async function searchProjects(q: string): Promise<ProjectSummary[]> {
  const raw = await apiRequest<AnyRec>(`/api/v1/search?q=${encodeURIComponent(q)}`);
  const list = Array.isArray(raw.projects) ? raw.projects : Array.isArray(raw.items) ? raw.items : Array.isArray(raw.results) ? raw.results : [];
  return (list as AnyRec[]).map((item, idx) => adaptProjectSummary(item, idx));
}

export function triggerResearchNow(handle: string) {
  const clean = extractCleanHandleFromInput(handle) || handle.replace(/^[@＠]+/, '').trim();
  return apiRequest<{ task_id?: string; handle: string; status?: string; message?: string }>('/api/v1/projects/research-now', {
    method: 'POST',
    body: JSON.stringify({ handle: clean }),
  });
}

/* ------------------------------ Tracking ---------------------------------- */

export function fetchTrackingList(lang: LangCode = 'zh'): Promise<{ items: ProjectSummary[]; total: number }> {
  const qs = `lang=${encodeURIComponent(lang)}`;
  return withSwrCache(`tracking:${qs}`, async () => {
    const raw = await apiRequest<AnyRec>(`/api/v1/tracking?${qs}`).catch(() => apiRequest<AnyRec>(`/api/v1/projects?tab=tracking&${qs}`));
    const items = Array.isArray(raw.items) ? (raw.items as AnyRec[]).map((it, idx) => adaptProjectSummary(it, idx)) : [];
    return { items, total: typeof raw.total === 'number' ? raw.total : items.length };
  });
}

export async function patchUserProjectState(
  handle: string,
  patch: Partial<{ is_tracked: boolean; is_skipped: boolean; work_state: 'following' | 'skipped' | 'inbox'; action_status: ActionStatus; user_note: string; expected_version: number }>
): Promise<UserProjectState> {
  const work_state =
    patch.work_state ??
    (patch.is_skipped ? 'skipped' : patch.is_tracked === true ? 'tracking' : patch.is_tracked === false ? 'inbox' : undefined);
  const body: AnyRec = {
    ...(work_state ? { work_state } : {}),
    ...(patch.action_status !== undefined ? { action_status: patch.action_status, progress_capsule: patch.action_status === 'joined' ? 'participated' : patch.action_status } : {}),
    ...(patch.user_note !== undefined ? { user_note: patch.user_note } : {}),
  };
  const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(handle.replace(/^@+/, ''))}/state`, {
    method: 'PATCH',
    body: JSON.stringify(body),
  });
  invalidateSwrPrefix('tracking:');
  invalidateSwrPrefix('discover:');
  invalidateSwrPrefix('heavyweights:');
  invalidateSwrPrefix('calendar:');
  invalidateSwrPrefix(`project-detail:${handle.replace(/^@+/, '').trim().toLowerCase()}:`);
  return (
    adaptUserState(raw.user_state || raw) || {
      is_tracked: work_state === 'following',
      is_skipped: work_state === 'skipped',
      action_status: patch.action_status || 'watching',
      user_note: patch.user_note || '',
    }
  );
}

/* ------------------------------ War Rooms --------------------------------- */

export async function fetchWarRoomChains(): Promise<{ chains: WarRoomChainItem[] }> {
  const raw = await apiRequest<AnyRec>('/api/v1/warrooms');
  const list = Array.isArray(raw.chains) ? (raw.chains as AnyRec[]) : [];
  return {
    chains: list.map((c) => ({
      slug: String(c.slug || ''),
      name: String(c.display_name || c.name || c.slug || ''),
      heat: String(c.heat_tier || c.heat || c.temperature || 'warm'),
      patrol_interval_hours: Number(c.patrol_interval_hours || 12),
      project_count: Number(c.project_count || 0),
      updated_at: typeof (c.last_patrolled_at || c.updated_at) === 'string' ? String(c.last_patrolled_at || c.updated_at) : null,
      official_anchors: c.official_anchors ? normalizeAnchors(c.official_anchors) : undefined,
    })),
  };
}

export async function fetchWarRoomDetail(slug: string, lang: LangCode = 'zh'): Promise<WarRoomDetailResponse> {
  return adaptWarRoomDetail(await apiRequest<AnyRec>(`/api/v1/warrooms/${encodeURIComponent(slug)}?lang=${encodeURIComponent(lang)}`));
}

/* ------------------------------ Calendar & Oracle ------------------------- */

export function fetchCalendar(params: { chain?: string; trackedOnly?: boolean } = {}, lang: LangCode = 'zh'): Promise<CalendarResponse> {
  const qs = new URLSearchParams();
  qs.set('scope', params.trackedOnly ? 'mine' : 'all');
  qs.set('lang', lang);
  if (params.chain && params.chain !== 'all') qs.set('chain', params.chain);
  const qStr = qs.toString();
  return withSwrCache(`calendar:${qStr}`, async () => adaptCalendarResponse(await apiRequest<AnyRec>(`/api/v1/calendar?${qStr}`)));
}

export function fetchOracle(lang: LangCode = 'zh'): Promise<OracleResponse> {
  return withSwrCache(`oracle:${lang}`, async () => adaptOracleResponse(await apiRequest<AnyRec>(`/api/v1/oracle?lang=${encodeURIComponent(lang)}`)));
}

/* ------------------------------ Delivery ---------------------------------- */

export function fetchDeliveryChannels() {
  return withSwrCache('delivery:channels', () => rawFetchDeliveryChannels(), { freshMs: 25_000, staleMs: 180_000 });
}

export async function createDeliveryChannel(payload: Parameters<typeof rawCreateDeliveryChannel>[0]) {
  const res = await rawCreateDeliveryChannel(payload);
  invalidateSwrPrefix('delivery:');
  return res;
}

export async function updateDeliveryChannel(id: string, patch: Parameters<typeof rawUpdateDeliveryChannel>[1]) {
  const res = await rawUpdateDeliveryChannel(id, patch);
  invalidateSwrPrefix('delivery:');
  return res;
}

export async function updateAllDeliveryPreferences(patch: object) {
  const res = await rawUpdateAllDeliveryPreferences(patch);
  invalidateSwrPrefix('delivery:');
  return res;
}

export async function deleteDeliveryChannel(id: string) {
  const res = await rawDeleteDeliveryChannel(id);
  invalidateSwrPrefix('delivery:');
  return res;
}

export async function sendDeliveryTestPush(channelId: string) {
  const res = await rawSendDeliveryTestPush(channelId);
  invalidateSwrPrefix('delivery:history:');
  return res;
}

export async function updateOfficialTgPreferences(patch: Record<string, unknown>) {
  const res = await rawUpdateOfficialTgPreferences(patch);
  invalidateSwrPrefix('delivery:');
  return res;
}

export async function unbindOfficialTg() {
  const res = await rawUnbindOfficialTg();
  invalidateSwrPrefix('delivery:');
  return res;
}

export function fetchDeliveryHistory(params: { event_type?: string; limit?: number } = {}) {
  const key = `delivery:history:${params.event_type || 'all'}:${params.limit || 50}`;
  return withSwrCache(key, () => rawFetchDeliveryHistory(params), { freshMs: 12_000, staleMs: 25_000 });
}

/* ------------------------------ Billing (BEpusdt) ------------------------- */

export async function createBillingOrder(payload: {
  plan_tier?: 'pro' | 'pro_curator';
  billing_cycle?: 'monthly' | 'quarterly' | 'yearly';
  chain_code: BillingOrder['chain_code'];
}): Promise<BillingOrder> {
  const target_plan_code = payload.plan_tier === 'pro_curator' ? 'pro_curator' : 'pro_personal';
  const raw = await apiRequest<AnyRec>('/api/v1/billing/orders', {
    method: 'POST',
    body: JSON.stringify({
      target_plan_code,
      billing_cycle: payload.billing_cycle || 'monthly',
      trade_type: payload.chain_code,
    }),
  });
  return adaptBillingOrder(raw);
}

export async function fetchBillingOrderStatus(orderId: string): Promise<BillingOrder> {
  return adaptBillingOrder(await apiRequest<AnyRec>(`/api/v1/billing/orders/${encodeURIComponent(orderId)}/status`));
}

export async function submitBillingOrderTxHash(orderId: string, txHash: string): Promise<BillingOrder> {
  return adaptBillingOrder(
    await apiRequest<AnyRec>(`/api/v1/billing/orders/${encodeURIComponent(orderId)}/submit-tx-hash`, {
      method: 'POST',
      body: JSON.stringify({ tx_hash: txHash.trim() }),
    })
  );
}

/* ------------------------------ Signal Pool ------------------------------- */

function buildSignalPoolKey(query: SignalPoolQuery = {}): { key: string; suffix: string } {
  const qs = new URLSearchParams();
  if (query.certainty && query.certainty !== 'all') qs.set('certainty', query.certainty);
  if (query.status && query.status !== 'all') qs.set('status', query.status);
  if (query.handle) qs.set('handle', query.handle.replace(/^@+/, '').toLowerCase());
  if (query.limit) qs.set('limit', String(query.limit));
  const raw = qs.toString();
  return { key: `signal-pool:${raw || 'default'}`, suffix: raw ? `?${raw}` : '' };
}

export function peekSignalPoolCache(query: SignalPoolQuery = {}): SignalPoolResponse | undefined {
  return peekSwrCache<SignalPoolResponse>(buildSignalPoolKey(query).key);
}

export function fetchSignalPool(query: SignalPoolQuery = {}, forceRefresh = false): Promise<SignalPoolResponse> {
  const { key, suffix } = buildSignalPoolKey(query);
  return withSwrCache(
    key,
    async () => adaptSignalPoolResponse(await apiRequest<AnyRec>(`/api/v1/signals/pool${suffix}`)),
    { freshMs: 45_000, forceRefresh }
  );
}

export async function promoteSignalPoolItem(id: string) {
  const res = await apiRequest<{ signal?: AnyRec; delivery?: { enqueued?: number; reason?: string } }>(
    `/api/v1/signals/pool/${encodeURIComponent(id)}/promote-push`,
    { method: 'POST', body: JSON.stringify({}) }
  );
  invalidateSwrPrefix('signal-pool:');
  return res;
}

export async function dismissSignalPoolItem(id: string) {
  const res = await apiRequest<{ signal?: AnyRec }>(
    `/api/v1/signals/pool/${encodeURIComponent(id)}/dismiss`,
    { method: 'POST', body: JSON.stringify({}) }
  );
  invalidateSwrPrefix('signal-pool:');
  return res;
}
