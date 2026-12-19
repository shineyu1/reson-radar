/**
 * Multi-Tenant Session Extraction & Plan/Quota Authority.
 * Hard rules:
 * - Unauthenticated / expired requests ALWAYS default to minimum-privilege `free` / `guest`.
 * - NEVER trusts client `?plan=pro` query strings.
 * - Fails closed in production if AUTH_SESSION_SALT is missing.
 */

import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { UserProjectStateRepository } from '@reson/db';
import { countUserCustomChannels } from '../delivery/channel-config.js';
import { readHeaderFirstValue, type EnvMap } from './client-ip.js';
import {
  LOCAL_PREVIEW_USER_ID,
  ensureLocalPreviewUser,
  isLocalSingleOwnerModeEnabled,
  isOpenBetaProPreviewEnabled,
  loadLocalSingleOwnerRow,
} from './local-owner-mode.js';

export {
  LOCAL_PREVIEW_USER_ID,
  ensureLocalPreviewUser,
  isLocalSingleOwnerModeEnabled,
  isOpenBetaProPreviewEnabled,
} from './local-owner-mode.js';

export const SESSION_COOKIE_NAME = 'ar_session';
export const SESSION_TTL_SECONDS = 30 * 24 * 3600;

export interface PlanQuotaSpec {
  max_tracking: number;
  max_channels: number;
  max_custom_channels: number;
  official_tg_allowed: boolean;
  curator_card_enabled: boolean;
}

export const PLAN_QUOTAS: Readonly<Record<'free' | 'pro_personal' | 'pro_curator' | 'owner', Readonly<PlanQuotaSpec>>> = Object.freeze({
  free: Object.freeze({ max_tracking: 0, max_channels: 0, max_custom_channels: 0, official_tg_allowed: true, curator_card_enabled: false }),
  pro_personal: Object.freeze({ max_tracking: 150, max_channels: 2, max_custom_channels: 2, official_tg_allowed: true, curator_card_enabled: true }),
  pro_curator: Object.freeze({ max_tracking: 300, max_channels: 5, max_custom_channels: 5, official_tg_allowed: true, curator_card_enabled: true }),
  owner: Object.freeze({ max_tracking: 99999, max_channels: 99, max_custom_channels: 99, official_tg_allowed: true, curator_card_enabled: true }),
});

export interface UserRow {
  id: string;
  email: string | null;
  telegram_user_id: string | null;
  x_user_id?: string | null;
  x_username?: string | null;
  x_avatar_url?: string | null;
  display_name: string;
  role: 'guest' | 'member' | 'owner';
  plan_code: 'free' | 'pro_personal' | 'pro_curator';
  plan_expires_at: string;
  preferred_lang: 'zh' | 'en';
  created_at: string;
  last_login_at: string;
  updated_at?: string;
}

export interface ComputedPlanInfo {
  raw_plan_code: 'free' | 'pro_personal' | 'pro_curator';
  effective_plan: 'free' | 'pro';
  plan_tier: 'free' | 'pro_personal' | 'pro_curator';
  is_pro: boolean;
  is_curator: boolean;
  is_owner: boolean;
  is_expired: boolean;
  plan_expires_at: string;
  quotas: PlanQuotaSpec;
}

export interface AuthContext {
  authenticated: boolean;
  user: UserRow | null;
  activeUserId: string | null;
  sessionToken: string;
  lang: 'zh' | 'en';
  plan: 'free' | 'pro';
  effective_plan: 'free' | 'pro';
  plan_tier: 'free' | 'pro_personal' | 'pro_curator';
  is_pro: boolean;
  is_curator: boolean;
  is_owner: boolean;
  is_expired: boolean;
  quotas: PlanQuotaSpec;
  devOverrideUsed: boolean;
}

export function getAuthSalt(env: EnvMap = process.env): string {
  const configured = String(env.AUTH_SESSION_SALT || '').trim();
  if (configured) return configured;
  if (String(env.NODE_ENV || '').toLowerCase() === 'production') {
    throw new Error('AUTH_SESSION_SALT is required in production');
  }
  return 'alpharadar_dev_local_salt_v1';
}

export function hashSecretToken(rawToken: string, env: EnvMap = process.env): string {
  return crypto.createHash('sha256').update(`${getAuthSalt(env)}:${String(rawToken || '')}`).digest('hex');
}

export function parseCookieHeader(headerValue: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const str = String(headerValue || '');
  if (!str) return out;
  for (const part of str.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(val);
    } catch {
      out[key] = val;
    }
  }
  return out;
}

export function shouldUseSecureCookie(env: Record<string, string | undefined> = process.env): boolean {
  const pub = String(env.PUBLIC_APP_URL || '').trim().toLowerCase();
  if (pub.startsWith('http://')) return false;
  if (pub.startsWith('https://')) return true;
  return String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
}

export function resolveCookieDomain(env: Record<string, string | undefined> = process.env): string | null {
  const pub = String(env.PUBLIC_APP_URL || '').trim().toLowerCase();
  try {
    if (pub.startsWith('http://') || pub.startsWith('https://')) {
      const host = new URL(pub).hostname.replace(/^www\./, '');
      if (host && host !== 'localhost' && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.includes('.')) {
        return `.${host}`;
      }
    }
  } catch { /* ignore */ }
  return null;
}

export function buildSessionCookieHeader(
  rawToken: string,
  opts: { maxAgeSeconds?: number; secure?: boolean; domain?: string | null } = {}
): string {
  const maxAge = opts.maxAgeSeconds ?? SESSION_TTL_SECONDS;
  const secure = opts.secure ?? shouldUseSecureCookie(process.env);
  const domain = opts.domain !== undefined ? opts.domain : resolveCookieDomain(process.env);
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(rawToken)}`,
    'HttpOnly',
    'SameSite=Lax',
    'Path=/',
    `Max-Age=${Math.max(0, Math.floor(maxAge))}`,
  ];
  if (domain) parts.push(`Domain=${domain}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function buildClearSessionCookieHeader(opts: { secure?: boolean; domain?: string | null } = {}): string {
  const secure = opts.secure ?? shouldUseSecureCookie(process.env);
  const domain = opts.domain !== undefined ? opts.domain : resolveCookieDomain(process.env);
  const parts = [`${SESSION_COOKIE_NAME}=`, 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age=0'];
  if (domain) parts.push(`Domain=${domain}`);
  if (secure) parts.push('Secure');
  return parts.join('; ');
}

export function hasActiveCampaignGrant(appDb: DatabaseSync, userId: string | null | undefined): boolean {
  const uid = String(userId || '').trim();
  if (!uid) return false;
  try {
    const row = appDb.prepare(`
      SELECT status, grant_source FROM user_campaign_grants WHERE user_id = ? LIMIT 1
    `).get(uid) as { status?: string; grant_source?: string } | undefined;
    if (!row) return false;
    const status = String(row.status || '').toLowerCase();
    const source = String(row.grant_source || '').toLowerCase();
    return status === 'active' && (source === 'campaign' || source === 'manual');
  } catch {
    return false;
  }
}

export function computeUserPlanAndQuotas(
  user: Partial<UserRow> | null | undefined,
  nowMs = Date.now(),
  opts: { hasActiveCampaignGrant?: boolean } = {},
): ComputedPlanInfo {
  if (!user) {
    return {
      raw_plan_code: 'free', effective_plan: 'free', plan_tier: 'free',
      is_pro: false, is_curator: false, is_owner: false, is_expired: false,
      plan_expires_at: '', quotas: { ...PLAN_QUOTAS.free },
    };
  }

  const role = String(user.role || 'member').toLowerCase();
  const rawPlan = String(user.plan_code || 'free').toLowerCase();
  const expiresAt = String(user.plan_expires_at || '').trim();

  if (role === 'owner' && !expiresAt) {
    return {
      raw_plan_code: 'pro_curator', effective_plan: 'pro', plan_tier: 'pro_curator',
      is_pro: true, is_curator: true, is_owner: true, is_expired: false,
      plan_expires_at: '', quotas: { ...PLAN_QUOTAS.owner },
    };
  }

  const normalizedRaw: 'free' | 'pro_personal' | 'pro_curator' =
    rawPlan === 'pro_curator' ? 'pro_curator' : rawPlan === 'pro_personal' ? 'pro_personal' : 'free';

  const campaignUnlocked = Boolean(opts.hasActiveCampaignGrant);

  if (normalizedRaw === 'free') {
    if (campaignUnlocked) {
      return {
        raw_plan_code: 'free', effective_plan: 'pro', plan_tier: 'pro_personal',
        is_pro: true, is_curator: false, is_owner: role === 'owner', is_expired: false,
        plan_expires_at: expiresAt, quotas: { ...PLAN_QUOTAS.pro_personal },
      };
    }
    return {
      raw_plan_code: 'free', effective_plan: 'free', plan_tier: 'free',
      is_pro: false, is_curator: false, is_owner: role === 'owner', is_expired: false,
      plan_expires_at: expiresAt, quotas: { ...PLAN_QUOTAS.free },
    };
  }

  let isExpired = false;
  if (expiresAt) {
    const expMs = Date.parse(expiresAt);
    if (Number.isFinite(expMs) && expMs <= nowMs) isExpired = true;
  }

  if (isExpired) {
    if (campaignUnlocked) {
      return {
        raw_plan_code: normalizedRaw, effective_plan: 'pro', plan_tier: 'pro_personal',
        is_pro: true, is_curator: false, is_owner: role === 'owner', is_expired: false,
        plan_expires_at: expiresAt, quotas: { ...PLAN_QUOTAS.pro_personal },
      };
    }
    return {
      raw_plan_code: normalizedRaw, effective_plan: 'free', plan_tier: 'free',
      is_pro: false, is_curator: false, is_owner: role === 'owner', is_expired: true,
      plan_expires_at: expiresAt, quotas: { ...PLAN_QUOTAS.free },
    };
  }

  const isCurator = normalizedRaw === 'pro_curator' || role === 'owner';
  const quotas = role === 'owner'
    ? { ...PLAN_QUOTAS.owner }
    : isCurator ? { ...PLAN_QUOTAS.pro_curator } : { ...PLAN_QUOTAS.pro_personal };

  return {
    raw_plan_code: normalizedRaw, effective_plan: 'pro',
    plan_tier: isCurator ? 'pro_curator' : 'pro_personal',
    is_pro: true, is_curator: isCurator, is_owner: role === 'owner', is_expired: false,
    plan_expires_at: expiresAt, quotas,
  };
}

export function serializeUserProfile(appDb: DatabaseSync, user: UserRow | null, nowMs = Date.now()) {
  if (!user) return null;
  const planInfo = computeUserPlanAndQuotas(user, nowMs, {
    hasActiveCampaignGrant: hasActiveCampaignGrant(appDb, user.id),
  });
  const stateRepo = new UserProjectStateRepository(appDb);
  const trackingUsed = stateRepo.countTrackedByUser(user.id);
  const tgRow = appDb.prepare(`
    SELECT enabled FROM user_delivery_channels
    WHERE user_id = ? AND channel_type = 'telegram_official' AND enabled = 1
      AND id LIKE 'ch_tg_official_%'
    LIMIT 1
  `).get(user.id) as { enabled?: number } | undefined;
  const customChannelsUsed = countUserCustomChannels(appDb, user.id);

  return {
    id: user.id,
    email: user.email || null,
    telegram_user_id: user.telegram_user_id || null,
    x_user_id: user.x_user_id || null,
    x_username: user.x_username || null,
    x_avatar_url: user.x_avatar_url || null,
    display_name: user.display_name || (user.x_username ? `@${user.x_username}` : '') || user.email?.split('@')[0] || user.id,
    role: user.role,
    plan_code: planInfo.plan_tier,
    effective_plan: planInfo.effective_plan,
    plan_tier: planInfo.plan_tier,
    plan_expires_at: planInfo.plan_expires_at || null,
    is_pro: planInfo.is_pro,
    is_curator: planInfo.is_curator,
    is_owner: planInfo.is_owner,
    is_expired: planInfo.is_expired,
    preferred_lang: user.preferred_lang || 'zh',
    quotas: {
      ...planInfo.quotas,
      tracking_used: trackingUsed,
      custom_channels_used: customChannelsUsed,
    },
    telegram_bound: Boolean(tgRow && Number(tgRow.enabled) === 1),
    created_at: user.created_at,
    last_login_at: user.last_login_at,
  };
}

export function extractSessionTokenFromRequest(req: Pick<IncomingMessage, 'headers'>): string {
  const cookies = parseCookieHeader(readHeaderFirstValue(req.headers, 'cookie'));
  if (cookies[SESSION_COOKIE_NAME]) return cookies[SESSION_COOKIE_NAME]!.trim();

  const authHeader = readHeaderFirstValue(req.headers, 'authorization');
  if (/^bearer\s+/i.test(authHeader)) {
    return authHeader.replace(/^bearer\s+/i, '').trim();
  }
  return '';
}

export function extractAuthContext(
  appDb: DatabaseSync,
  req: Pick<IncomingMessage, 'headers'> & { socket?: { remoteAddress?: string | undefined } },
  url: URL,
  opts: { nowMs?: number; env?: EnvMap } = {}
): AuthContext {
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;

  const queryLang = url.searchParams.get('lang');
  let lang: 'zh' | 'en' = 'zh';
  let hasExplicitLang = false;
  if (queryLang) {
    lang = queryLang.toLowerCase().startsWith('en') ? 'en' : 'zh';
    hasExplicitLang = true;
  } else {
    const accept = readHeaderFirstValue(req.headers, 'accept-language').toLowerCase();
    if (accept.startsWith('en') || (accept.includes('en') && !accept.includes('zh'))) {
      lang = 'en';
    }
  }

  const rawToken = extractSessionTokenFromRequest(req);
  let sessionUser: UserRow | null = null;

  if (rawToken) {
    const sessionId = hashSecretToken(rawToken, env);
    const row = appDb.prepare(`
      SELECT s.expires_at, s.revoked_at,
             u.id, u.email, u.telegram_user_id, u.x_user_id, u.x_username, u.x_avatar_url, u.display_name, u.role,
             u.plan_code, u.plan_expires_at, u.preferred_lang, u.created_at, u.last_login_at
      FROM sessions s
      INNER JOIN users u ON u.id = s.user_id
      WHERE s.session_id = ?
    `).get(sessionId) as (UserRow & { expires_at: string; revoked_at: string }) | undefined;

    if (row && !row.revoked_at) {
      const expMs = Date.parse(row.expires_at);
      if (Number.isFinite(expMs) && expMs > nowMs) {
        sessionUser = {
          id: row.id,
          email: row.email,
          telegram_user_id: row.telegram_user_id,
          x_user_id: row.x_user_id || null,
          x_username: row.x_username || null,
          x_avatar_url: row.x_avatar_url || null,
          display_name: row.display_name,
          role: row.role,
          plan_code: row.plan_code,
          plan_expires_at: row.plan_expires_at,
          preferred_lang: row.preferred_lang === 'en' ? 'en' : 'zh',
          created_at: row.created_at,
          last_login_at: row.last_login_at,
        };
      }
    }
  }

  if (sessionUser) {
    const planInfo = computeUserPlanAndQuotas(sessionUser, nowMs, {
      hasActiveCampaignGrant: hasActiveCampaignGrant(appDb, sessionUser.id),
    });
    if (!hasExplicitLang && sessionUser.preferred_lang) lang = sessionUser.preferred_lang === 'en' ? 'en' : 'zh';
    return {
      authenticated: true, user: sessionUser, activeUserId: sessionUser.id, sessionToken: rawToken, lang,
      plan: planInfo.effective_plan, effective_plan: planInfo.effective_plan, plan_tier: planInfo.plan_tier,
      is_pro: planInfo.is_pro, is_curator: planInfo.is_curator, is_owner: planInfo.is_owner,
      is_expired: planInfo.is_expired, quotas: planInfo.quotas, devOverrideUsed: false,
    };
  }

  if (!sessionUser && isLocalSingleOwnerModeEnabled(env, req)) {
    const ownerRow = loadLocalSingleOwnerRow(appDb);
    if (ownerRow) {
      const planInfo = computeUserPlanAndQuotas(ownerRow, nowMs);
      if (!hasExplicitLang && ownerRow.preferred_lang) lang = ownerRow.preferred_lang === 'en' ? 'en' : 'zh';
      return {
        authenticated: true, user: ownerRow, activeUserId: ownerRow.id, sessionToken: '', lang,
        plan: planInfo.effective_plan, effective_plan: planInfo.effective_plan, plan_tier: planInfo.plan_tier,
        is_pro: planInfo.is_pro, is_curator: planInfo.is_curator, is_owner: planInfo.is_owner,
        is_expired: planInfo.is_expired, quotas: planInfo.quotas, devOverrideUsed: true,
      };
    }
  }

  if (isOpenBetaProPreviewEnabled(env)) {
    return {
      authenticated: false, user: null, activeUserId: LOCAL_PREVIEW_USER_ID, sessionToken: '', lang,
      plan: 'pro', effective_plan: 'pro', plan_tier: 'pro_personal',
      is_pro: true, is_curator: false, is_owner: false, is_expired: false,
      quotas: { ...PLAN_QUOTAS.pro_personal }, devOverrideUsed: true,
    };
  }

  // Strictly default guest = free (NEVER trusts ?plan=pro)
  return {
    authenticated: false, user: null, activeUserId: null, sessionToken: '', lang,
    plan: 'free', effective_plan: 'free', plan_tier: 'free',
    is_pro: false, is_curator: false, is_owner: false, is_expired: false,
    quotas: { ...PLAN_QUOTAS.free }, devOverrideUsed: false,
  };
}
