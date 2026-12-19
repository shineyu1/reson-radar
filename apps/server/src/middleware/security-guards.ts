/**
 * Proxy-safe, Fail-Closed Security Guards.
 * - Constant-time token comparison via crypto.timingSafeEqual.
 * - ZERO legacy /api/* routes (only /api/v1/* and /api/avatar/* are non-legacy).
 * - Admin access strictly requires ADMIN_API_TOKEN or verified owner session (NEVER trusts 127.0.0.1).
 * - Internal ingest strictly requires configured INTERNAL_INGEST_TOKEN (503 if unset, 403 if invalid).
 */

import crypto from 'node:crypto';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import { readHeaderFirstValue, type EnvMap } from './client-ip.js';
import { isLocalSingleOwnerModeEnabled } from './local-owner-mode.js';

export function timingSafeTokenEqual(provided: unknown, expected: unknown): boolean {
  if (provided === null || provided === undefined || expected === null || expected === undefined) {
    return false;
  }
  const aStr = String(provided);
  const bStr = String(expected);
  if (!aStr || !bStr) return false;

  const aBuf = Buffer.from(aStr, 'utf8');
  const bBuf = Buffer.from(bStr, 'utf8');
  if (aBuf.length !== bBuf.length) return false;

  return crypto.timingSafeEqual(aBuf, bBuf);
}

export function extractHeaderOrBearerToken(
  req: Pick<IncomingMessage, 'headers'> | null | undefined,
  headerName: string
): string {
  const headers = req?.headers;
  if (!headers || typeof headers !== 'object') return '';

  if (headerName) {
    const direct = readHeaderFirstValue(headers, headerName);
    if (direct) return direct;
  }

  const authHeader = readHeaderFirstValue(headers, 'authorization');
  if (!authHeader) return '';

  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  if (!match || !match[1]) return '';
  return match[1].trim();
}

/**
 * Detects legacy /api/* paths (including traversal attempts like /api/v1/../overview or //api/entities).
 * Only /api/v1/* and /api/avatar/* are valid API namespaces.
 */
export function isLegacyApiPath(pathname: string): boolean {
  if (typeof pathname !== 'string') return false;
  const stripped = pathname.trim().split(/[?#]/, 1)[0] ?? '';
  if (!stripped || !stripped.startsWith('/')) return false;

  let decoded = stripped;
  try {
    decoded = decodeURIComponent(stripped);
  } catch {
    decoded = stripped;
  }

  const collapsed = '/' + decoded.replace(/^\/+/, '');
  const normalized = path.posix.normalize(collapsed).toLowerCase();
  if (normalized === '/api/v1' || normalized.startsWith('/api/v1/')) {
    return false;
  }
  if (normalized === '/api/avatar' || normalized.startsWith('/api/avatar/')) {
    return false;
  }
  return normalized === '/api' || normalized.startsWith('/api/') || normalized === '/legacy' || normalized.startsWith('/legacy/');
}

export interface OwnerAuthCandidate {
  authenticated?: boolean;
  devOverrideUsed?: boolean;
  is_owner?: boolean;
  role?: string;
  id?: string;
  userId?: string;
  activeUserId?: string | null;
  user?: {
    id?: string;
    userId?: string;
    role?: string;
  } | null;
}

function resolveAuthenticatedOwnerActor(candidate: OwnerAuthCandidate | null | undefined): string | null {
  if (!candidate || typeof candidate !== 'object') return null;

  const isAuthContextShape =
    Object.prototype.hasOwnProperty.call(candidate, 'authenticated') ||
    (candidate.user !== undefined && candidate.user !== null && typeof candidate.user === 'object');

  if (isAuthContextShape) {
    if (candidate.authenticated !== true) return null;
    if (candidate.devOverrideUsed === true) return null;

    const innerUser = candidate.user && typeof candidate.user === 'object' ? candidate.user : null;
    if (innerUser) {
      const innerRole = String(innerUser.role || '').trim().toLowerCase();
      if (innerRole !== 'owner') return null;
      if (Object.prototype.hasOwnProperty.call(candidate, 'is_owner') && candidate.is_owner === false) {
        return null;
      }
      return String(innerUser.userId || innerUser.id || candidate.activeUserId || candidate.userId || candidate.id || 'owner');
    }

    if (Object.prototype.hasOwnProperty.call(candidate, 'role')) {
      const role = String(candidate.role || '').trim().toLowerCase();
      if (role !== 'owner') return null;
      if (Object.prototype.hasOwnProperty.call(candidate, 'is_owner') && candidate.is_owner === false) {
        return null;
      }
      return String(candidate.userId || candidate.id || candidate.activeUserId || 'owner');
    }

    if (candidate.is_owner === true) {
      return String(candidate.userId || candidate.id || candidate.activeUserId || 'owner');
    }
    return null;
  }

  const role = String(candidate.role || '').trim().toLowerCase();
  if (role !== 'owner') return null;
  if (Object.prototype.hasOwnProperty.call(candidate, 'is_owner') && candidate.is_owner === false) {
    return null;
  }
  return String(candidate.userId || candidate.id || 'owner');
}

export type AdminAccessResult =
  | { ok: true; method: 'admin_token' | 'owner_session'; actor: string }
  | { ok: false; status: 403; code: 'FORBIDDEN'; error: string };

/**
 * Strict Admin authentication (NEVER exempts 127.0.0.1 / ::1 behind reverse proxies).
 */
export function verifyStrictAdminAccess(
  req: Pick<IncomingMessage, 'headers' | 'socket'> | null | undefined,
  options: {
    authCtx?: OwnerAuthCandidate | null;
    sessionUser?: OwnerAuthCandidate | null;
    env?: EnvMap;
  } = {}
): AdminAccessResult {
  const env = options.env !== undefined ? options.env : process.env;

  const expectedToken = String(env?.ADMIN_API_TOKEN || '').trim();
  if (expectedToken) {
    const providedToken = extractHeaderOrBearerToken(req, 'x-admin-token');
    if (timingSafeTokenEqual(providedToken, expectedToken)) {
      return { ok: true, method: 'admin_token', actor: 'admin_token' };
    }
  }

  const ownerActor = resolveAuthenticatedOwnerActor(options.sessionUser ?? options.authCtx);
  if (ownerActor) {
    return { ok: true, method: 'owner_session', actor: ownerActor };
  }

  const cand = options.sessionUser ?? options.authCtx;
  if (
    cand &&
    cand.authenticated === true &&
    cand.is_owner === true &&
    cand.user &&
    String(cand.user.role || '').toLowerCase() === 'owner' &&
    isLocalSingleOwnerModeEnabled(env, req ?? undefined)
  ) {
    const localActor = String(cand.user.userId || cand.user.id || cand.activeUserId || 'local_owner');
    return { ok: true, method: 'owner_session', actor: localActor };
  }

  return {
    ok: false,
    status: 403,
    code: 'FORBIDDEN',
    error: 'Admin access requires authenticated owner session or valid ADMIN_API_TOKEN',
  };
}

export type InternalIngestAccessResult =
  | { ok: true }
  | { ok: false; status: 503; code: 'INTERNAL_INGEST_NOT_CONFIGURED'; error: string }
  | { ok: false; status: 403; code: 'FORBIDDEN'; error: string };

/**
 * Fail-closed internal ingest verification (bell-agent / worker ingest).
 */
export function verifyInternalIngestAccess(
  req: Pick<IncomingMessage, 'headers'> | null | undefined,
  env: EnvMap = process.env
): InternalIngestAccessResult {
  const expected = String(env?.INTERNAL_INGEST_TOKEN || '').trim();
  if (!expected) {
    return {
      ok: false,
      status: 503,
      code: 'INTERNAL_INGEST_NOT_CONFIGURED',
      error: 'INTERNAL_INGEST_TOKEN is not configured',
    };
  }
  const provided = extractHeaderOrBearerToken(req, 'x-internal-token');
  if (!timingSafeTokenEqual(provided, expected)) {
    return {
      ok: false,
      status: 403,
      code: 'FORBIDDEN',
      error: 'Invalid or missing INTERNAL_INGEST_TOKEN',
    };
  }
  return { ok: true };
}
