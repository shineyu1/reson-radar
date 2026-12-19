/**
 * Internal Ingest Routes (`/api/v1/internal/bell-event`, `/api/v1/internal/bell-heartbeat`).
 * Strictly fail-closed via `INTERNAL_INGEST_TOKEN` (503 if unset, 403 if invalid).
 * Routes incoming bell events straight into the 1-second Fast-Lane engine (with root-domain
 * whitelist hard circuit breaker & foreign-URL stripping).
 */

import crypto from 'node:crypto';
import { extractHandleString } from '@reson/core';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export const internalRoutes: RouteDef[] = [
  {
    method: 'POST',
    pattern: '/api/v1/internal/bell-event',
    access: 'internal',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        event_id?: string;
        account_id?: string;
        project_handle?: string;
        handle?: string;
        tweet_id?: string;
        tweet_url?: string;
        source_url?: string;
        text?: string;
        external_urls?: string[];
        photo_urls?: string[];
        replies_locked?: boolean;
        locked_root_domain?: string;
        captured_at?: string;
      }>(ctx.req);

      const handle = extractHandleString(body.project_handle ?? body.handle);
      if (!handle) {
        throw new HttpError(400, 'INVALID_HANDLE', 'project_handle is required and must be a valid X handle');
      }
      const text = String(body.text || '').trim();
      if (!text) {
        throw new HttpError(400, 'TEXT_REQUIRED', 'Event text is required');
      }

      const nowMs = ctx.deps.nowFn();
      const nowIso = body.captured_at || new Date(nowMs).toISOString();
      const cleanTweetId = String(body.tweet_id || '').trim();
      const eventId = body.event_id || (cleanTweetId ? `x_live_${cleanTweetId}` : `bell_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`);

      // Record raw event idempotently in intel.db + mark x:<tweet_id> so Layer 3 fallback poller skips duplicates in 0ms
      try {
        ctx.deps.intelDb.prepare(`
          INSERT OR IGNORE INTO raw_events (
            source_type, project_handle, external_id, payload_json,
            untrusted_wrapped, injection_detected, processed_status, received_at
          ) VALUES ('bell_push', ?, ?, ?, 1, 0, 'pending', ?)
        `).run(handle, eventId, JSON.stringify(body), nowIso);
        if (cleanTweetId) {
          ctx.deps.intelDb.prepare(`
            INSERT OR IGNORE INTO raw_events (
              source_type, project_handle, external_id, payload_json,
              untrusted_wrapped, injection_detected, processed_status, received_at
            ) VALUES ('tracked_tweet', ?, ?, ?, 1, 0, 'processed', ?)
          `).run(handle, `x:${cleanTweetId}`, JSON.stringify(body), nowIso);
          ctx.deps.intelDb.prepare(`
            UPDATE projects SET last_tracker_tweet_id = ?, last_tweet_at = ?, updated_at = ?
            WHERE LOWER(handle) = LOWER(?)
          `).run(cleanTweetId, nowIso, nowIso, handle);
        }
      } catch { /* non-fatal if duplicate */ }

      const decision = await ctx.deps.fastLane.processEvent(
        {
          eventId,
          projectHandle: handle,
          sourceType: 'bell_push',
          text,
          sourceUrl: body.tweet_url || body.source_url,
          externalUrls: Array.isArray(body.external_urls) ? body.external_urls : [],
          photoUrls: Array.isArray(body.photo_urls) ? body.photo_urls : [],
          repliesLocked: Boolean(body.replies_locked),
          lockedRootDomain: body.locked_root_domain,
          capturedAt: nowIso,
        },
        nowMs
      );

      // Update raw_events status
      try {
        ctx.deps.intelDb.prepare(`
          UPDATE raw_events
          SET injection_detected = ?, processed_status = 'processed', processed_at = ?
          WHERE source_type = 'bell_push' AND external_id = ?
        `).run(decision.prompt_injection_detected ? 1 : 0, new Date(ctx.deps.nowFn()).toISOString(), eventId);
      } catch { /* ignore */ }

      return { status: 200, data: { decision } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/internal/bell-heartbeat',
    access: 'internal',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        account_id?: string;
        status?: string;
        active_sw_count?: number;
        notifications_forwarded?: number;
        captured_at?: string;
      }>(ctx.req);

      const accountId = String(body.account_id || 'default').trim();
      const record = {
        account_id: accountId,
        status: String(body.status || 'ok'),
        active_sw_count: Number(body.active_sw_count ?? 1),
        notifications_forwarded: Number(body.notifications_forwarded ?? 0),
        last_seen_at: body.captured_at || new Date(ctx.deps.nowFn()).toISOString(),
      };
      ctx.deps.bellHeartbeats.set(accountId, record);
      return { data: { ok: true, heartbeat: record } };
    },
  },
];
