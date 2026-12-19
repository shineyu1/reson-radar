/**
 * Proxy-safe client IP extraction.
 * - Defaults to TRUST_PROXY !== '1' (ignores spoofable X-Forwarded-For / CF-Connecting-IP).
 * - Only trusts proxy headers when TRUST_PROXY === '1'.
 * - Never used to bypass authentication (rate limiting & audit logging only).
 */

import type { IncomingMessage } from 'node:http';

export type EnvMap = Record<string, string | undefined>;

export function isTrustProxyEnabled(env: EnvMap = process.env): boolean {
  return String(env?.TRUST_PROXY || '').trim() === '1';
}

export function normalizeIp(raw: unknown): string {
  if (raw === null || raw === undefined) return 'unknown';
  let value = String(raw).trim();
  if (!value) return 'unknown';

  if (/^::ffff:/i.test(value)) {
    value = value.replace(/^::ffff:/i, '').trim();
    if (!value) return 'unknown';
  }
  return value;
}

export function readHeaderFirstValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  targetName: string
): string {
  if (!headers || typeof headers !== 'object' || !targetName) return '';
  const targetLower = targetName.toLowerCase();

  let raw = headers[targetLower];
  if (raw === undefined) {
    for (const key of Object.keys(headers)) {
      if (key.toLowerCase() === targetLower) {
        raw = headers[key];
        break;
      }
    }
  }

  if (Array.isArray(raw)) {
    raw = raw.length > 0 ? raw[0] : '';
  }
  if (raw === null || raw === undefined) return '';
  return String(raw).trim();
}

export function getClientIp(
  req: Pick<IncomingMessage, 'headers' | 'socket'> | null | undefined,
  env: EnvMap = process.env
): string {
  const socketIp = req?.socket?.remoteAddress || 'unknown';

  if (!isTrustProxyEnabled(env)) {
    return normalizeIp(socketIp);
  }

  const headers = req?.headers;
  const cfIpRaw = readHeaderFirstValue(headers, 'cf-connecting-ip');
  if (cfIpRaw) {
    const cfIp = normalizeIp(cfIpRaw);
    if (cfIp !== 'unknown') return cfIp;
  }

  const xffRaw = readHeaderFirstValue(headers, 'x-forwarded-for');
  if (xffRaw) {
    for (const part of xffRaw.split(',')) {
      const hop = part.trim();
      if (!hop) continue;
      const normalizedHop = normalizeIp(hop);
      if (normalizedHop !== 'unknown') return normalizedHop;
    }
  }

  return normalizeIp(socketIp);
}
