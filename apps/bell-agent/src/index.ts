/**
 * Standalone Bell-Agent Entrypoint Skeleton.
 * Connects passively to slimmed Chromium CDP (`about:blank` + `sw.js`),
 * forwards deduplicated signed Web Push notifications to `/api/v1/internal/bell-event`,
 * and sends periodic 60s heartbeats to `/api/v1/internal/bell-heartbeat`.
 */

import { loadBellAgentConfig, type BellAgentConfig } from './config.js';
import { buildSlimChromiumArgs, validateChromiumArgsSafety } from './chromium-launcher.js';
import { createIngestClient, type BellEventPayload } from './ingest-client.js';
import { BoundedDedupCache, parseSwNotificationToBellEvent, type RawWebPushNotification } from './sw-listener.js';

export { loadBellAgentConfig, buildSlimChromiumArgs, validateChromiumArgsSafety, createIngestClient, parseSwNotificationToBellEvent, BoundedDedupCache };
export type { BellAgentConfig, BellEventPayload, RawWebPushNotification };

export function createBellAgentRuntime(config: BellAgentConfig = loadBellAgentConfig(), fetchFn = globalThis.fetch) {
  const args = buildSlimChromiumArgs(config);
  const check = validateChromiumArgsSafety(args);
  if (!check.ok) {
    throw new Error(`Unsafe Chromium configuration: ${check.errors.join('; ')}`);
  }

  const client = createIngestClient(config, fetchFn);
  const dedup = new BoundedDedupCache();
  let forwarded = 0;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  async function handleNotification(raw: RawWebPushNotification, nowMs = Date.now()) {
    const event = parseSwNotificationToBellEvent(raw, config.accountId, nowMs);
    if (!event) return { forwarded: false, reason: 'unparseable_notification' };
    if (dedup.hasOrAdd(event.event_id, nowMs)) {
      return { forwarded: false, reason: 'duplicate_event', event_id: event.event_id };
    }
    const res = await client.sendBellEvent(event, nowMs);
    if (res.ok) forwarded += 1;
    return { forwarded: res.ok, event, response: res };
  }

  function startHeartbeat(): void {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(() => {
      void client.sendHeartbeat({ activeSwCount: 1, notificationsForwarded: forwarded, status: 'ok' }).catch(() => {});
    }, config.heartbeatIntervalMs);
    heartbeatTimer.unref?.();
  }

  function stop(): void {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  return {
    config,
    chromiumArgs: args,
    handleNotification,
    startHeartbeat,
    stop,
    getStats: () => ({ account_id: config.accountId, notifications_forwarded: forwarded }),
  };
}
