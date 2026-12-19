/**
 * Signed Ingest Client posting passive Web Push payloads to `/api/v1/internal/bell-event`
 * and 60s health heartbeats to `/api/v1/internal/bell-heartbeat`.
 * Uses X-Internal-Token + HMAC-SHA256 X-Bell-Signature + X-Bell-Timestamp.
 */

import crypto from 'node:crypto';
import type { BellAgentConfig } from './config.js';

export interface BellEventPayload {
  event_id: string;
  account_id: string;
  project_handle: string;
  tweet_id?: string;
  tweet_url?: string;
  text: string;
  external_urls?: string[];
  photo_urls?: string[];
  replies_locked?: boolean;
  captured_at: string;
}

export function signBellPayload(rawBody: string, timestampSec: string, secret: string): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`${timestampSec}.${rawBody}`)
    .digest('hex');
}

export function createIngestClient(
  config: BellAgentConfig,
  fetchFn: typeof globalThis.fetch = globalThis.fetch
) {
  async function postSigned(url: string, body: Record<string, unknown>, nowMs = Date.now()) {
    if (!config.internalIngestToken) {
      throw new Error('INTERNAL_INGEST_TOKEN is required for bell-agent ingest');
    }
    const rawBody = JSON.stringify(body);
    const ts = String(Math.floor(nowMs / 1000));
    const sig = signBellPayload(rawBody, ts, config.signingSecret || config.internalIngestToken);

    if (config.dryRun) {
      return { ok: true, dryRun: true, url, signature: sig, timestamp: ts, body };
    }

    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Internal-Token': config.internalIngestToken,
        'X-Bell-Timestamp': ts,
        'X-Bell-Signature': sig,
      },
      body: rawBody,
      signal: AbortSignal.timeout(8000),
    });

    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { ok: res.ok, status: res.status, data: json };
  }

  return {
    sendBellEvent(payload: BellEventPayload, nowMs = Date.now()) {
      return postSigned(config.ingestUrl, payload as unknown as Record<string, unknown>, nowMs);
    },
    sendHeartbeat(stats: { activeSwCount: number; notificationsForwarded: number; status: 'ok' | 'auth_expired' | 'degraded' }, nowMs = Date.now()) {
      return postSigned(
        config.heartbeatUrl,
        {
          account_id: config.accountId,
          status: stats.status,
          active_sw_count: stats.activeSwCount,
          notifications_forwarded: stats.notificationsForwarded,
          captured_at: new Date(nowMs).toISOString(),
        },
        nowMs
      );
    },
  };
}
