/**
 * Auth Routes (`/api/v1/auth/*`):
 * - Zero-wallet login via native SMTP Email OTP + Official TG (@your_reson_bot) Deep Link
 * - Default guest state is ALWAYS `free`
 */

import crypto from 'node:crypto';
import { MAX_CONCURRENT_SESSIONS_PERSONAL } from '@reson/core';
import {
  BillingGrowthRepository,
  USER_PLAY_STYLES,
  UserPlayProfileRepository,
  type UserPlayProfile,
  type UserPlayStyle,
} from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import {
  buildClearSessionCookieHeader,
  serializeUserProfile,
  shouldUseSecureCookie,
} from '../middleware/auth-context.js';
import {
  getUserDeviceSessionSummary,
  initTelegramLogin,
  pollTelegramLogin,
  revokeSession,
  sendEmailOtp,
  verifyEmailOtp,
} from '../auth/auth-service.js';
import {
  completeXOAuthCallback,
  initXOAuthLogin,
  resolveXOAuthConfig,
} from '../auth/x-oauth-service.js';
import { computeUserAccessState } from '../auth/campaign-access-service.js';
import type { RouteDef, RouteResult } from '../types.js';

const VALID_PLAY_STYLES = new Set<string>(USER_PLAY_STYLES);
const DEFAULT_PLAY_PROFILE = Object.freeze({ style: 'all' as UserPlayStyle, preferred_chains: [] as string[], max_entry_usd: null as number | null, updated_at: '' });

function hashIp(ip: string): string {
  return crypto.createHash('sha256').update(ip || 'unknown').digest('hex').slice(0, 24);
}

export const authRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/auth/me',
    access: 'public',
    handler: (ctx) => {
      const { auth, deps } = ctx;
      const nowMs = deps.nowFn();
      const userProfile = auth.user ? serializeUserProfile(deps.appDb, auth.user, nowMs) : null;
      let playProfile: UserPlayProfile = { ...DEFAULT_PLAY_PROFILE, preferred_chains: [] };
      if (auth.activeUserId) {
        try {
          playProfile = new UserPlayProfileRepository(deps.appDb).getPlayProfile(auth.activeUserId);
        } catch { /* fallback default */ }
      }
      const deviceSessions = auth.authenticated && auth.activeUserId
        ? getUserDeviceSessionSummary(deps.appDb, auth.activeUserId, auth.user?.role || (auth.is_owner ? 'owner' : 'member'), nowMs)
        : { active_count: 0, max_devices: MAX_CONCURRENT_SESSIONS_PERSONAL };
      return {
        data: {
          authenticated: auth.authenticated,
          user: userProfile,
          play_profile: playProfile,
          plan: auth.plan,
          effective_plan: auth.effective_plan,
          plan_tier: auth.plan_tier,
          is_pro: auth.is_pro,
          is_curator: auth.is_curator,
          is_owner: auth.is_owner,
          is_expired: auth.is_expired,
          quotas: auth.quotas,
          device_sessions: deviceSessions,
          // Telegram channel is currently marked "coming soon" in the UI; do not expose official bot username.
          bot_username: null,
          x_oauth_enabled: resolveXOAuthConfig(deps.env).configured,
          access: computeUserAccessState(deps.appDb, auth.user, nowMs),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/auth/x/start',
    access: 'public',
    handler: (ctx) => {
      const returnTo = ctx.url.searchParams.get('return_to') || '/';
      const referralCode = ctx.url.searchParams.get('referral_code') || '';
      const hostHeader = String(ctx.req.headers['x-forwarded-host'] || ctx.req.headers.host || '');
      const { authorizeUrl } = initXOAuthLogin(ctx.deps.appDb, {
        hostHeader,
        returnTo,
        referralCode,
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return {
        status: 302,
        raw: {
          contentType: 'text/plain; charset=utf-8',
          body: 'Redirecting to X...',
          headers: {
            Location: authorizeUrl,
            'Cache-Control': 'no-store',
          },
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/auth/x/callback',
    access: 'public',
    handler: async (ctx): Promise<RouteResult> => {
      const errorParam = ctx.url.searchParams.get('error');
      const code = ctx.url.searchParams.get('code') || '';
      const state = ctx.url.searchParams.get('state') || '';
      if (errorParam || !code || !state) {
        const msg = encodeURIComponent(errorParam === 'access_denied' ? 'cancelled' : (errorParam || 'missing_code'));
        return {
          status: 302,
          raw: {
            contentType: 'text/plain; charset=utf-8',
            body: 'Redirecting...',
            headers: { Location: `/?auth_error=${msg}`, 'Cache-Control': 'no-store' },
          },
        };
      }
      try {
        const nowMs = ctx.deps.nowFn();
        const result = await completeXOAuthCallback(ctx.deps.appDb, {
          code,
          state,
          userAgent: String(ctx.req.headers['user-agent'] || ''),
          ipHash: hashIp(ctx.clientIp),
          nowMs,
          env: ctx.deps.env,
          fetchFn: ctx.deps.fetchFn,
        });
        if (result.user?.id && result.referral_code) {
          try {
            new BillingGrowthRepository(ctx.deps.appDb).bindUserReferrerOnce(
              String(result.user.id),
              result.referral_code,
              new Date(nowMs).toISOString(),
            );
          } catch { /* best-effort referral bind */ }
        }
        return {
          status: 302,
          raw: {
            contentType: 'text/plain; charset=utf-8',
            body: 'Signed in via X, redirecting...',
            headers: {
              Location: result.return_to || '/',
              'Set-Cookie': result.setCookieHeader,
              'Cache-Control': 'no-store',
            },
          },
        };
      } catch (err) {
        const msg = encodeURIComponent(err instanceof Error ? err.message.slice(0, 120) : 'x_oauth_failed');
        return {
          status: 302,
          raw: {
            contentType: 'text/plain; charset=utf-8',
            body: 'Redirecting...',
            headers: { Location: `/?auth_error=${msg}`, 'Cache-Control': 'no-store' },
          },
        };
      }
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/auth/play-profile',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ style?: unknown; preferred_chains?: unknown; max_entry_usd?: unknown }>(ctx.req);
      if (body.style !== undefined && !VALID_PLAY_STYLES.has(String(body.style))) {
        throw new HttpError(400, 'INVALID_PLAY_STYLE', `Unsupported play style: ${String(body.style)}`);
      }
      if (body.preferred_chains !== undefined && !Array.isArray(body.preferred_chains)) {
        throw new HttpError(400, 'INVALID_PREFERRED_CHAINS', 'preferred_chains must be an array of chain slugs');
      }
      if (body.max_entry_usd !== undefined && body.max_entry_usd !== null && body.max_entry_usd !== '') {
        const n = Number(body.max_entry_usd);
        if (!Number.isFinite(n) || n < 0) {
          throw new HttpError(400, 'INVALID_MAX_ENTRY_USD', 'max_entry_usd must be a non-negative number or null');
        }
      }
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const play_profile = new UserPlayProfileRepository(ctx.deps.appDb).savePlayProfile(
        ctx.auth.activeUserId!,
        {
          ...(body.style !== undefined ? { style: String(body.style) as UserPlayStyle } : {}),
          ...(body.preferred_chains !== undefined ? { preferred_chains: body.preferred_chains as string[] } : {}),
          ...(body.max_entry_usd !== undefined
            ? { max_entry_usd: body.max_entry_usd === null || body.max_entry_usd === '' ? null : Number(body.max_entry_usd) }
            : {}),
        },
        nowIso,
      );
      return { data: { play_profile } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/auth/email/send-code',
    access: 'public',
    handler: async (ctx) => {
      const body = await readJsonBody<{ email?: string; return_dev_code?: boolean }>(ctx.req);
      if (!body.email) throw new HttpError(400, 'EMAIL_REQUIRED', 'Email is required');
      const result = await sendEmailOtp(ctx.deps.appDb, body.email, {
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
        returnDevCode: Boolean(body.return_dev_code),
      });
      return { data: result };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/auth/email/verify',
    access: 'public',
    handler: async (ctx) => {
      const body = await readJsonBody<{ email?: string; code?: string; referral_code?: string }>(ctx.req);
      const nowMs = ctx.deps.nowFn();
      const result = verifyEmailOtp(ctx.deps.appDb, body.email || '', body.code || '', {
        nowMs,
        userAgent: String(ctx.req.headers['user-agent'] || ''),
        ipHash: hashIp(ctx.clientIp),
        env: ctx.deps.env,
      });
      const referralCode = String(body.referral_code || '').trim();
      if (result.authenticated && result.user?.id && referralCode) {
        try {
          new BillingGrowthRepository(ctx.deps.appDb).bindUserReferrerOnce(
            String(result.user.id),
            referralCode,
            new Date(nowMs).toISOString(),
          );
        } catch { /* best-effort referral bind */ }
      }
      return {
        data: {
          authenticated: result.authenticated,
          is_new_user: result.is_new_user,
          user: result.user,
          expires_at: result.expires_at,
        },
        extraHeaders: { 'Set-Cookie': result.setCookieHeader },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/auth/telegram/init',
    access: 'public',
    handler: (ctx) => {
      const result = initTelegramLogin(ctx.deps.appDb, {
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return { data: result };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/auth/telegram/poll',
    access: 'public',
    handler: (ctx) => {
      const token = ctx.url.searchParams.get('token') || '';
      const referralCode = String(ctx.url.searchParams.get('referral_code') || '').trim();
      const nowMs = ctx.deps.nowFn();
      const result = pollTelegramLogin(ctx.deps.appDb, token, {
        nowMs,
        userAgent: String(ctx.req.headers['user-agent'] || ''),
        ipHash: hashIp(ctx.clientIp),
        env: ctx.deps.env,
      });
      if (result.authenticated && 'setCookieHeader' in result && result.setCookieHeader) {
        if (result.user?.id && referralCode) {
          try {
            new BillingGrowthRepository(ctx.deps.appDb).bindUserReferrerOnce(
              String(result.user.id),
              referralCode,
              new Date(nowMs).toISOString(),
            );
          } catch { /* best-effort referral bind */ }
        }
        return {
          data: {
            status: result.status,
            authenticated: true,
            is_new_user: result.is_new_user,
            user: result.user,
            expires_at: result.expires_at,
          },
          extraHeaders: { 'Set-Cookie': result.setCookieHeader },
        };
      }
      return { data: result };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/auth/logout',
    access: 'public',
    handler: (ctx) => {
      if (ctx.auth.sessionToken) {
        revokeSession(ctx.deps.appDb, ctx.auth.sessionToken, {
          nowMs: ctx.deps.nowFn(),
          env: ctx.deps.env,
        });
      }
      return {
        data: { logged_out: true },
        extraHeaders: {
          'Set-Cookie': buildClearSessionCookieHeader({
            secure: shouldUseSecureCookie(ctx.deps.env),
          }),
        },
      };
    },
  },
];
