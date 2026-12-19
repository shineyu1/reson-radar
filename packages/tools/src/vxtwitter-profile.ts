/**
 * Reson V3 Wave P2 — `api.vxtwitter.com/<handle>` Login-Free Profile Fallback & Dual-Source 404 Guard.
 * Cross-verifies `fxtwitter` 404 responses so transient/false 404s never trigger fake account deletion
 * or smart-account auto-pausing.
 */

import { normHandle, type FetchFn } from './types.js';
import { normalizeXUserRecord, type XUserProfile } from './x-fetcher-helpers.js';

export interface VxTwitterProfileResult {
  ok: boolean;
  status: number;
  notFound: boolean;
  reason: string;
  profile: XUserProfile | null;
}

export async function fetchProfileViaVxTwitter(
  handle: string,
  fetchFn: FetchFn = fetch,
  timeoutMs = 10_000,
): Promise<VxTwitterProfileResult> {
  const h = normHandle(handle);
  if (!h) {
    return { ok: false, status: 0, notFound: false, reason: 'invalid_handle', profile: null };
  }
  const url = `https://api.vxtwitter.com/${encodeURIComponent(h)}`;
  try {
    const res = await fetchFn(url, {
      headers: { 'user-agent': 'Reson-Reader/3.0', accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 404) {
      return { ok: false, status: 404, notFound: true, reason: 'not_found', profile: null };
    }
    if (!res.ok) {
      return { ok: false, status: res.status, notFound: false, reason: `http_${res.status}`, profile: null };
    }
    const body = (await res.json()) as Record<string, unknown>;
    if (body && typeof body.error === 'string' && /not\s*found/i.test(body.error)) {
      return { ok: false, status: 404, notFound: true, reason: 'not_found', profile: null };
    }
    const profile = normalizeXUserRecord(body, h);
    if (!profile) {
      return { ok: false, status: res.status, notFound: false, reason: 'invalid_profile_payload', profile: null };
    }
    return { ok: true, status: res.status, notFound: false, reason: '', profile };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      notFound: false,
      reason: `network:${String((err as Error)?.message || err)}`,
      profile: null,
    };
  }
}
