/**
 * Fail-Closed Local Single-Owner Mode & Dev Preview Helpers (`<80` lines).
 * - `LOCAL_SINGLE_OWNER_MODE=1` (explicit opt-in for single-founder localhost workstations):
 *   binds direct loopback requests in `development` directly to the single `role='owner'` row
 *   so every local browser shares the exact same Owner account, tracking list, and Feishu channel.
 * - Strictly disabled in `production`, `test`, behind `TRUST_PROXY=1`, or for non-loopback / forwarded IPs.
 */

import type { IncomingMessage } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { readHeaderFirstValue, type EnvMap } from './client-ip.js';
import type { UserRow } from './auth-context.js';

export const LOCAL_PREVIEW_USER_ID = 'usr_local_preview';
const LOOPBACK_IPS = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function isOpenBetaProPreviewEnabled(env: EnvMap = process.env): boolean {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'production' || nodeEnv === 'test') return false;
  return String(env.OPEN_BETA_PRO_PREVIEW || '').trim() === '1';
}

export function ensureLocalPreviewUser(appDb: DatabaseSync, nowIso: string): string {
  appDb.prepare(`
    INSERT OR IGNORE INTO users (
      id, email, display_name, role, plan_code, plan_expires_at, preferred_lang, created_at, last_login_at, updated_at
    ) VALUES (?, 'preview@local.alpharadar', '内测体验账号', 'member', 'pro_personal', '', 'zh', ?, ?, ?)
  `).run(LOCAL_PREVIEW_USER_ID, nowIso, nowIso, nowIso);
  return LOCAL_PREVIEW_USER_ID;
}

export function isLocalSingleOwnerModeEnabled(
  env: EnvMap = process.env,
  req?: Pick<IncomingMessage, 'headers'> & { socket?: { remoteAddress?: string | undefined } },
): boolean {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'production' || nodeEnv === 'test') return false;
  if (String(env.LOCAL_SINGLE_OWNER_MODE || '').trim() !== '1') return false;
  if (String(env.TRUST_PROXY || '').trim() === '1') return false;
  if (req) {
    if (
      readHeaderFirstValue(req.headers, 'x-forwarded-for') ||
      readHeaderFirstValue(req.headers, 'x-real-ip') ||
      readHeaderFirstValue(req.headers, 'forwarded')
    ) {
      return false;
    }
    const remote = String(req.socket?.remoteAddress || '').trim();
    if (remote && !LOOPBACK_IPS.has(remote)) return false;
  }
  return true;
}

export function loadLocalSingleOwnerRow(appDb: DatabaseSync): UserRow | null {
  const row = appDb
    .prepare(
      `SELECT id, email, telegram_user_id, display_name, role,
              plan_code, plan_expires_at, preferred_lang, created_at, last_login_at
       FROM users
       WHERE LOWER(role) = 'owner'
       ORDER BY created_at ASC
       LIMIT 1`,
    )
    .get() as UserRow | undefined;
  if (!row) return null;
  return { ...row, preferred_lang: row.preferred_lang === 'en' ? 'en' : 'zh' };
}
