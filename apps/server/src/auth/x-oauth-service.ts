/**
 * X (Twitter) OAuth 2.0 PKCE Authentication Service.
 * - Confidential client flow (Client ID + Client Secret + PKCE S256)
 * - Captures x_user_id, x_username, display_name, and high-res x_avatar_url
 * - Issues standard HttpOnly Reson session cookie on callback
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import type { EnvMap } from '../middleware/client-ip.js';
import { serializeUserProfile, type UserRow } from '../middleware/auth-context.js';
import { createSession, generateUserId } from './auth-service.js';

export const X_OAUTH_STATE_TTL_SECONDS = 10 * 60;

export interface XOAuthConfig {
  clientId: string;
  clientSecret: string;
  publicAppUrl: string;
  configured: boolean;
}

export function resolveXOAuthConfig(env: EnvMap = process.env): XOAuthConfig {
  const clientId = String(env.X_OAUTH_CLIENT_ID || '').trim();
  const clientSecret = String(env.X_OAUTH_CLIENT_SECRET || '').trim();
  const publicAppUrl = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
  return {
    clientId,
    clientSecret,
    publicAppUrl,
    configured: Boolean(clientId && clientSecret),
  };
}

export function resolveXCallbackUri(hostHeader: string | undefined, env: EnvMap = process.env): string {
  const cfg = resolveXOAuthConfig(env);
  const host = String(hostHeader || '').split(',')[0].trim().toLowerCase();
  try {
    const base = new URL(cfg.publicAppUrl);
    const baseHost = base.hostname.toLowerCase().replace(/^www\./, '');
    if (host && baseHost && (host === baseHost || host === `www.${baseHost}`)) {
      return `${base.protocol}//${host}/api/v1/auth/x/callback`;
    }
  } catch { /* fallback to cfg.publicAppUrl */ }
  return `${cfg.publicAppUrl}/api/v1/auth/x/callback`;
}

function toBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function sanitizeReturnTo(raw: string | null | undefined): string {
  const s = String(raw || '/').trim();
  if (!s.startsWith('/') || s.startsWith('//')) return '/';
  return s.slice(0, 256);
}

export function initXOAuthLogin(
  appDb: DatabaseSync,
  opts: {
    hostHeader?: string;
    returnTo?: string | null;
    referralCode?: string | null;
    nowMs?: number;
    env?: EnvMap;
  } = {}
): { authorizeUrl: string; state: string; redirectUri: string } {
  const env = opts.env ?? process.env;
  const cfg = resolveXOAuthConfig(env);
  if (!cfg.configured) {
    throw new HttpError(503, 'X_OAUTH_NOT_CONFIGURED', 'X OAuth login is not configured on this server');
  }

  const nowMs = opts.nowMs ?? Date.now();
  const state = toBase64Url(crypto.randomBytes(24));
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(crypto.createHash('sha256').update(codeVerifier).digest());
  const redirectUri = resolveXCallbackUri(opts.hostHeader, env);
  const returnTo = sanitizeReturnTo(opts.returnTo);
  const referralCode = String(opts.referralCode || '').trim().slice(0, 64);

  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + X_OAUTH_STATE_TTL_SECONDS * 1000).toISOString();

  appDb.prepare(`
    INSERT INTO x_oauth_states (state, code_verifier, redirect_uri, return_to, referral_code, created_at, expires_at, consumed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '')
  `).run(state, codeVerifier, redirectUri, returnTo, referralCode, createdAt, expiresAt);

  const params = new URLSearchParams({
    response_type: 'code',
    client_id: cfg.clientId,
    redirect_uri: redirectUri,
    scope: 'users.read tweet.read',
    state,
    code_challenge: codeChallenge,
    code_challenge_method: 'S256',
  });

  return {
    authorizeUrl: `https://x.com/i/oauth2/authorize?${params.toString()}`,
    state,
    redirectUri,
  };
}

interface XTokenResponse {
  access_token?: string;
  token_type?: string;
  error?: string;
  error_description?: string;
}

interface XUserMeResponse {
  data?: {
    id?: string;
    name?: string;
    username?: string;
    profile_image_url?: string;
  };
  detail?: string;
  title?: string;
}

export async function completeXOAuthCallback(
  appDb: DatabaseSync,
  opts: {
    code: string;
    state: string;
    userAgent?: string;
    ipHash?: string;
    nowMs?: number;
    env?: EnvMap;
    fetchFn?: typeof globalThis.fetch;
  }
) {
  const env = opts.env ?? process.env;
  const cfg = resolveXOAuthConfig(env);
  if (!cfg.configured) {
    throw new HttpError(503, 'X_OAUTH_NOT_CONFIGURED', 'X OAuth login is not configured');
  }
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  const stateRow = appDb.prepare(`
    SELECT state, code_verifier, redirect_uri, return_to, referral_code, expires_at, consumed_at
    FROM x_oauth_states
    WHERE state = ?
    LIMIT 1
  `).get(opts.state) as {
    state: string;
    code_verifier: string;
    redirect_uri: string;
    return_to: string;
    referral_code: string;
    expires_at: string;
    consumed_at: string;
  } | undefined;

  if (!stateRow || stateRow.consumed_at) {
    throw new HttpError(400, 'INVALID_OAUTH_STATE', 'Invalid or already used X OAuth state');
  }
  if (Date.parse(stateRow.expires_at) <= nowMs) {
    throw new HttpError(400, 'EXPIRED_OAUTH_STATE', 'X OAuth login session expired, please try again');
  }
  appDb.prepare(`UPDATE x_oauth_states SET consumed_at = ? WHERE state = ?`).run(nowIso, stateRow.state);

  const basicAuth = Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`, 'utf8').toString('base64');
  const tokenResp = await fetchFn('https://api.x.com/2/oauth2/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      code: opts.code,
      grant_type: 'authorization_code',
      client_id: cfg.clientId,
      redirect_uri: stateRow.redirect_uri,
      code_verifier: stateRow.code_verifier,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });

  const tokenData = (await tokenResp.json().catch(() => ({}))) as XTokenResponse;
  if (!tokenResp.ok || !tokenData.access_token) {
    throw new HttpError(
      502,
      'X_TOKEN_EXCHANGE_FAILED',
      tokenData.error_description || tokenData.error || `X token HTTP ${tokenResp.status}`
    );
  }

  const meResp = await fetchFn(
    'https://api.x.com/2/users/me?user.fields=profile_image_url,username,name',
    {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
      signal: AbortSignal.timeout(15_000),
    }
  );
  const meData = (await meResp.json().catch(() => ({}))) as XUserMeResponse;
  const xUser = meData.data;
  if (!meResp.ok || !xUser?.id || !xUser?.username) {
    throw new HttpError(502, 'X_PROFILE_FETCH_FAILED', meData.detail || meData.title || `X profile HTTP ${meResp.status}`);
  }

  const xUserId = String(xUser.id).trim();
  const xUsername = String(xUser.username).trim().replace(/^@/, '');
  const displayName = String(xUser.name || `@${xUsername}`).trim().slice(0, 80);
  const avatarUrl = String(xUser.profile_image_url || '').trim().replace(/_normal(\.[a-z0-9]+)$/i, '_400x400$1');

  let existing = appDb.prepare(`
    SELECT id, email, telegram_user_id, x_user_id, x_username, x_avatar_url, display_name, role,
           plan_code, plan_expires_at, preferred_lang, created_at, last_login_at
    FROM users WHERE x_user_id = ? LIMIT 1
  `).get(xUserId) as UserRow | undefined;

  let isNewUser = false;
  if (!existing) {
    isNewUser = true;
    const userId = generateUserId();
    appDb.prepare(`
      INSERT INTO users (
        id, email, telegram_user_id, x_user_id, x_username, x_avatar_url,
        display_name, role, plan_code, plan_expires_at, preferred_lang, created_at, last_login_at, updated_at
      ) VALUES (?, NULL, NULL, ?, ?, ?, ?, 'member', 'free', '', 'zh', ?, ?, ?)
    `).run(userId, xUserId, xUsername, avatarUrl, displayName, nowIso, nowIso, nowIso);
    existing = appDb.prepare(`
      SELECT id, email, telegram_user_id, x_user_id, x_username, x_avatar_url, display_name, role,
             plan_code, plan_expires_at, preferred_lang, created_at, last_login_at
      FROM users WHERE id = ? LIMIT 1
    `).get(userId) as unknown as UserRow;
  } else {
    appDb.prepare(`
      UPDATE users
      SET x_username = ?, x_avatar_url = ?, display_name = ?, last_login_at = ?, updated_at = ?
      WHERE id = ?
    `).run(xUsername, avatarUrl, displayName, nowIso, nowIso, existing.id);
    existing = { ...existing, x_username: xUsername, x_avatar_url: avatarUrl, display_name: displayName, last_login_at: nowIso };
  }

  const session = createSession(appDb, existing.id, {
    userAgent: opts.userAgent,
    ipHash: opts.ipHash,
    nowMs,
    env,
  });

  return {
    authenticated: true,
    is_new_user: isNewUser,
    user: serializeUserProfile(appDb, existing, nowMs),
    referral_code: stateRow.referral_code,
    return_to: stateRow.return_to,
    setCookieHeader: session.setCookieHeader,
    expires_at: session.expiresAt,
  };
}
