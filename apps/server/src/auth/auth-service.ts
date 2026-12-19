/**
 * Zero-Wallet Auth Service:
 * - Email 6-digit OTP via native SMTP mailer (60s cooldown, 10m TTL, 5-attempt lock, fail-closed in prod)
 * - Official Telegram (@your_reson_bot) 1-click Deep Link login (never hardcodes fake bot username!)
 * - CSPRNG session creation & revocation
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  FORBIDDEN_FAKE_BOT_USERNAMES,
  MAX_CONCURRENT_SESSIONS_OWNER,
  MAX_CONCURRENT_SESSIONS_PERSONAL,
  normalizeBotUsername,
} from '@reson/core';
import { HttpError } from '../middleware/envelope.js';
import {
  SESSION_TTL_SECONDS,
  buildSessionCookieHeader,
  getAuthSalt,
  hashSecretToken,
  serializeUserProfile,
  shouldUseSecureCookie,
  type UserRow,
} from '../middleware/auth-context.js';
import type { EnvMap } from '../middleware/client-ip.js';
import { resolveResendConfig, sendEmailOtpViaResend } from './resend-mailer.js';
import { resolveSmtpConfig, sendEmailOtpViaSmtp } from './smtp-mailer.js';

export const OTP_TTL_SECONDS = 10 * 60;
export const OTP_COOLDOWN_SECONDS = 60;
export const OTP_MAX_ATTEMPTS = 5;
export const TG_LOGIN_TTL_SECONDS = 10 * 60;

export function normalizeEmail(raw: unknown): string {
  return String(raw || '').trim().toLowerCase();
}

export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(normalizeEmail(email));
}

export function generateUserId(): string {
  return `usr_${crypto.randomBytes(8).toString('hex')}`;
}

export function hashEmailOtp(email: string, code: string, env: EnvMap = process.env): string {
  return crypto
    .createHash('sha256')
    .update(`${getAuthSalt(env)}:otp:${normalizeEmail(email)}:${String(code || '')}`)
    .digest('hex');
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (!a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

export function resolveOfficialBotUsername(explicit?: string, env: EnvMap = process.env): string {
  const name = normalizeBotUsername(explicit ?? env.OFFICIAL_TG_BOT_USERNAME ?? '');
  if (!name || FORBIDDEN_FAKE_BOT_USERNAMES.has(name.toLowerCase())) {
    return '';
  }
  return name;
}

export function getUserDeviceSessionSummary(
  appDb: DatabaseSync,
  userId: string | null | undefined,
  roleRaw = 'member',
  nowMs = Date.now(),
): { active_count: number; max_devices: number } {
  const isOwner = String(roleRaw || '').trim().toLowerCase() === 'owner';
  const maxDevices = isOwner ? MAX_CONCURRENT_SESSIONS_OWNER : MAX_CONCURRENT_SESSIONS_PERSONAL;
  if (!userId) return { active_count: 0, max_devices: maxDevices };
  const nowIso = new Date(nowMs).toISOString();
  const row = appDb.prepare(`
    SELECT COUNT(*) AS cnt FROM sessions WHERE user_id = ? AND revoked_at = '' AND expires_at > ?
  `).get(userId, nowIso) as { cnt?: number } | undefined;
  return { active_count: Number(row?.cnt || 0), max_devices: maxDevices };
}

export function createSession(
  appDb: DatabaseSync,
  userId: string,
  opts: { userAgent?: string; ipHash?: string; nowMs?: number; ttlSeconds?: number; env?: EnvMap } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const ttlSeconds = opts.ttlSeconds ?? SESSION_TTL_SECONDS;
  const env = opts.env ?? process.env;
  const rawToken = crypto.randomBytes(32).toString('hex');
  const sessionId = hashSecretToken(rawToken, env);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + ttlSeconds * 1000).toISOString();

  const userRow = appDb.prepare(`SELECT role FROM users WHERE id = ? LIMIT 1`).get(userId) as { role?: string } | undefined;
  const role = String(userRow?.role || 'member').trim().toLowerCase();
  if (role !== 'owner') {
    const keepExisting = Math.max(0, MAX_CONCURRENT_SESSIONS_PERSONAL - 1);
    const activeRows = appDb.prepare(`
      SELECT session_id FROM sessions
      WHERE user_id = ? AND revoked_at = '' AND expires_at > ?
      ORDER BY created_at DESC, rowid DESC
    `).all(userId, createdAt) as Array<{ session_id: string }>;
    const toRevoke = activeRows.slice(keepExisting);
    if (toRevoke.length > 0) {
      const revokeStmt = appDb.prepare(`UPDATE sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at = ''`);
      for (const s of toRevoke) revokeStmt.run(createdAt, s.session_id);
    }
  }

  appDb.prepare(`
    INSERT INTO sessions (session_id, user_id, user_agent, ip_hash, created_at, expires_at, revoked_at)
    VALUES (?, ?, ?, ?, ?, ?, '')
  `).run(sessionId, userId, String(opts.userAgent || '').slice(0, 256), String(opts.ipHash || '').slice(0, 64), createdAt, expiresAt);

  appDb.prepare(`UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?`).run(createdAt, createdAt, userId);

  return {
    sessionToken: rawToken, sessionId, createdAt, expiresAt,
    setCookieHeader: buildSessionCookieHeader(rawToken, {
      maxAgeSeconds: ttlSeconds, secure: shouldUseSecureCookie(env),
    }),
  };
}

export function revokeSession(appDb: DatabaseSync, rawToken: string, opts: { nowMs?: number; env?: EnvMap } = {}): boolean {
  if (!rawToken) return false;
  const sessionId = hashSecretToken(rawToken, opts.env ?? process.env);
  const res = appDb.prepare(`UPDATE sessions SET revoked_at = ? WHERE session_id = ? AND revoked_at = ''`).run(new Date(opts.nowMs ?? Date.now()).toISOString(), sessionId);
  return Number(res.changes || 0) > 0;
}

export async function sendEmailOtp(
  appDb: DatabaseSync, rawEmail: string,
  opts: { nowMs?: number; env?: EnvMap; smtpSendFn?: typeof sendEmailOtpViaSmtp; returnDevCode?: boolean } = {}
) {
  const email = normalizeEmail(rawEmail);
  if (!isValidEmail(email)) throw new HttpError(400, 'INVALID_EMAIL', 'Invalid email address');
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const isProd = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const resendCfg = resolveResendConfig(env);
  const smtpCfg = resolveSmtpConfig({}, env as NodeJS.ProcessEnv);
  const smtpSendFn = opts.smtpSendFn ?? sendEmailOtpViaSmtp;
  if (isProd && !resendCfg.configured && !smtpCfg.configured) {
    throw new HttpError(503, 'EMAIL_DELIVERY_UNAVAILABLE', 'Email delivery (Resend or SMTP) is not configured in production');
  }

  const latest = appDb.prepare(`SELECT id, created_at FROM email_otps WHERE email = ? ORDER BY id DESC LIMIT 1`).get(email) as { id: number; created_at: string } | undefined;
  if (latest?.created_at) {
    const elapsedSec = Math.floor((nowMs - Date.parse(latest.created_at)) / 1000);
    if (elapsedSec >= 0 && elapsedSec < OTP_COOLDOWN_SECONDS) {
      const retryAfter = OTP_COOLDOWN_SECONDS - elapsedSec;
      throw new HttpError(429, 'OTP_RATE_LIMITED', `Please wait ${retryAfter}s before requesting another code`, { retry_after_seconds: retryAfter });
    }
  }

  const code = String(crypto.randomInt(100000, 1000000));
  const codeHash = hashEmailOtp(email, code, env);
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + OTP_TTL_SECONDS * 1000).toISOString();

  // Expire prior pending codes for this email
  appDb.prepare(`UPDATE email_otps SET status = 'expired' WHERE email = ? AND status = 'pending'`).run(email);
  const insertInfo = appDb.prepare(`
    INSERT INTO email_otps (email, code_hash, attempts, status, created_at, expires_at)
    VALUES (?, ?, 0, 'pending', ?, ?)
  `).run(email, codeHash, createdAt, expiresAt);

  let deliveryMode: 'resend' | 'smtp' | 'dev_console' = 'dev_console';
  if (resendCfg.configured && !opts.smtpSendFn) {
    try {
      await sendEmailOtpViaResend({ to: email, code, ttlMinutes: Math.round(OTP_TTL_SECONDS / 60), env });
      deliveryMode = 'resend';
    } catch (err) {
      if (isProd && !smtpCfg.configured) {
        appDb.prepare(`DELETE FROM email_otps WHERE id = ?`).run(insertInfo.lastInsertRowid);
        throw new HttpError(503, 'EMAIL_DELIVERY_UNAVAILABLE', `Failed to send verification email: ${(err as Error).message}`);
      }
    }
  }
  if (deliveryMode === 'dev_console' && smtpCfg.configured) {
    try {
      await smtpSendFn({
        to: email,
        code,
        ttlMinutes: Math.round(OTP_TTL_SECONDS / 60),
        env: env as NodeJS.ProcessEnv,
      });
      deliveryMode = 'smtp';
    } catch (err) {
      if (isProd) {
        appDb.prepare(`DELETE FROM email_otps WHERE id = ?`).run(insertInfo.lastInsertRowid);
        throw new HttpError(503, 'EMAIL_DELIVERY_UNAVAILABLE', `Failed to send verification email: ${(err as Error).message}`);
      }
    }
  }
  if (deliveryMode === 'dev_console' && !isProd && String(env.NODE_ENV || '').toLowerCase() !== 'test') {
    console.log(`[alpharadar-auth] DEV Email OTP for ${email}: ${code}`);
  }

  const out: Record<string, unknown> = {
    sent: true,
    email,
    delivery_mode: deliveryMode,
    ttl_seconds: OTP_TTL_SECONDS,
    cooldown_seconds: OTP_COOLDOWN_SECONDS,
    expires_at: expiresAt,
  };

  // Plaintext OTP NEVER returned in production!
  const allowDevEcho = !isProd && (Boolean(opts.returnDevCode) || String(env.RETURN_PLAINTEXT_OTP || '').trim() === '1');
  if (deliveryMode === 'dev_console' && allowDevEcho) {
    out.dev_code = code;
  }

  return out;
}

export function verifyEmailOtp(
  appDb: DatabaseSync,
  rawEmail: string,
  rawCode: string,
  opts: { nowMs?: number; userAgent?: string; ipHash?: string; env?: EnvMap } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const email = normalizeEmail(rawEmail);
  const code = String(rawCode || '').trim();

  if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
    throw new HttpError(400, 'INVALID_OTP_FORMAT', 'Invalid email or 6-digit verification code');
  }

  const row = appDb.prepare(`
    SELECT id, email, code_hash, attempts, status, expires_at
    FROM email_otps
    WHERE email = ? AND status = 'pending'
    ORDER BY id DESC LIMIT 1
  `).get(email) as { id: number; email: string; code_hash: string; attempts: number; status: string; expires_at: string } | undefined;

  if (!row) {
    throw new HttpError(400, 'INVALID_OR_EXPIRED_CODE', 'Verification code not found or already used');
  }
  if (Date.parse(row.expires_at) <= nowMs) {
    appDb.prepare(`UPDATE email_otps SET status = 'expired' WHERE id = ?`).run(row.id);
    throw new HttpError(400, 'CODE_EXPIRED', 'Verification code expired');
  }
  if (Number(row.attempts) >= OTP_MAX_ATTEMPTS) {
    appDb.prepare(`UPDATE email_otps SET status = 'locked' WHERE id = ?`).run(row.id);
    throw new HttpError(429, 'OTP_LOCKED', 'Too many failed attempts; please request a new code');
  }

  const expectedHash = hashEmailOtp(email, code, env);
  if (!timingSafeHexEqual(row.code_hash, expectedHash)) {
    const nextAttempts = Number(row.attempts) + 1;
    const nextStatus = nextAttempts >= OTP_MAX_ATTEMPTS ? 'locked' : 'pending';
    appDb.prepare(`UPDATE email_otps SET attempts = ?, status = ? WHERE id = ?`).run(nextAttempts, nextStatus, row.id);
    throw new HttpError(
      nextStatus === 'locked' ? 429 : 400,
      nextStatus === 'locked' ? 'OTP_LOCKED' : 'INVALID_CODE',
      nextStatus === 'locked' ? 'Too many failed attempts; code locked' : 'Incorrect verification code',
      { remaining_attempts: Math.max(0, OTP_MAX_ATTEMPTS - nextAttempts) }
    );
  }

  appDb.prepare(`UPDATE email_otps SET status = 'verified' WHERE id = ?`).run(row.id);

  const nowIso = new Date(nowMs).toISOString();
  let user = appDb.prepare(`SELECT * FROM users WHERE email = ?`).get(email) as UserRow | undefined;
  let isNewUser = false;
  if (!user) {
    isNewUser = true;
    const newId = generateUserId();
    const displayName = (email.split('@')[0] || 'user').slice(0, 48);
    appDb.prepare(`
      INSERT INTO users (
        id, email, telegram_user_id, display_name, role, plan_code,
        plan_expires_at, preferred_lang, created_at, last_login_at, updated_at
      ) VALUES (?, ?, NULL, ?, 'member', 'free', '', 'zh', ?, ?, ?)
    `).run(newId, email, displayName, nowIso, nowIso, nowIso);
    user = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(newId) as unknown as UserRow;
  }

  const session = createSession(appDb, user.id, { userAgent: opts.userAgent, ipHash: opts.ipHash, nowMs, env });
  return {
    authenticated: true,
    is_new_user: isNewUser,
    user: serializeUserProfile(appDb, user, nowMs),
    sessionToken: session.sessionToken,
    setCookieHeader: session.setCookieHeader,
    expires_at: session.expiresAt,
  };
}

export function initTelegramLogin(
  appDb: DatabaseSync,
  opts: { nowMs?: number; botUsername?: string; env?: EnvMap } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const botUsername = resolveOfficialBotUsername(opts.botUsername, opts.env ?? process.env);
  if (!botUsername) {
    throw new HttpError(503, 'TG_BOT_NOT_CONFIGURED', 'Official Telegram Bot is not configured');
  }

  const token = crypto.randomBytes(18).toString('base64url');
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + TG_LOGIN_TTL_SECONDS * 1000).toISOString();

  appDb.prepare(`
    INSERT INTO telegram_bind_tokens (
      token, user_id, purpose, status, telegram_user_id, telegram_chat_id,
      telegram_username, telegram_first_name, created_at, expires_at, consumed_at
    ) VALUES (?, '', 'login', 'pending', '', '', '', '', ?, ?, '')
  `).run(token, createdAt, expiresAt);

  return {
    token,
    login_token: token,
    deep_link: `https://t.me/${botUsername}?start=login_${token}`,
    bot_username: botUsername,
    expires_at: expiresAt,
    ttl_seconds: TG_LOGIN_TTL_SECONDS,
  };
}

export function pollTelegramLogin(
  appDb: DatabaseSync,
  rawToken: string,
  opts: { nowMs?: number; userAgent?: string; ipHash?: string; env?: EnvMap } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const env = opts.env ?? process.env;
  const token = String(rawToken || '').trim();
  if (!token) throw new HttpError(400, 'MISSING_LOGIN_TOKEN', 'Missing login token');

  const row = appDb.prepare(`
    SELECT * FROM telegram_bind_tokens WHERE token = ? AND purpose = 'login'
  `).get(token) as Record<string, string> | undefined;

  if (!row) throw new HttpError(404, 'TOKEN_NOT_FOUND', 'Login token not found');
  if (row.status === 'consumed') return { status: 'consumed' as const, authenticated: false };

  if (Date.parse(row.expires_at || '') <= nowMs) {
    appDb.prepare(`UPDATE telegram_bind_tokens SET status = 'expired' WHERE token = ? AND status = 'pending'`).run(token);
    return { status: 'expired' as const, authenticated: false };
  }

  // Bot sets telegram_user_id when user clicks /start login_<token>
  if (!row.telegram_user_id) {
    return { status: 'pending' as const, authenticated: false, expires_at: row.expires_at };
  }

  const nowIso = new Date(nowMs).toISOString();
  const consumeRes = appDb.prepare(`
    UPDATE telegram_bind_tokens
    SET status = 'consumed', consumed_at = ?
    WHERE token = ? AND purpose = 'login' AND status = 'pending' AND telegram_user_id != ''
  `).run(nowIso, token);

  if (Number(consumeRes.changes || 0) !== 1) {
    return { status: 'consumed' as const, authenticated: false };
  }

  const tgUserId = String(row.telegram_user_id).trim();
  const tgUsername = String(row.telegram_username || '').trim();
  const tgFirstName = String(row.telegram_first_name || '').trim();

  let user = appDb.prepare(`SELECT * FROM users WHERE telegram_user_id = ?`).get(tgUserId) as UserRow | undefined;
  let isNewUser = false;
  if (!user) {
    isNewUser = true;
    const newId = generateUserId();
    const displayName = tgFirstName || (tgUsername ? `@${tgUsername}` : `tg_${tgUserId.slice(-6)}`);
    // New Telegram users ALWAYS start as 'free' (NEVER auto-upgraded to Pro!)
    appDb.prepare(`
      INSERT INTO users (
        id, email, telegram_user_id, display_name, role, plan_code,
        plan_expires_at, preferred_lang, created_at, last_login_at, updated_at
      ) VALUES (?, NULL, ?, ?, 'member', 'free', '', 'zh', ?, ?, ?)
    `).run(newId, tgUserId, displayName, nowIso, nowIso, nowIso);
    user = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(newId) as unknown as UserRow;
  }

  const session = createSession(appDb, user.id, { userAgent: opts.userAgent, ipHash: opts.ipHash, nowMs, env });
  return {
    status: 'authenticated' as const,
    authenticated: true,
    is_new_user: isNewUser,
    user: serializeUserProfile(appDb, user, nowMs),
    sessionToken: session.sessionToken,
    setCookieHeader: session.setCookieHeader,
    expires_at: session.expiresAt,
  };
}
