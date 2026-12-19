/**
 * Gentle Public TG Channel Polling Helper for `live-sensor-ingest.ts` (`<= 110` lines).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString, redactSecrets } from '@reson/core';
import {
  detectLowSnrNoise,
  detectPromptInjection,
  matchHighSnrCategories,
  probePublicTgChannel,
  wrapUntrustedExternalData,
} from '@reson/tools';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

const STRONG_OPPORTUNITY_RE =
  /\b(testnet|mainnet|airdrop|claim|mint\s+(?:is\s+)?live|public\s+sale|whitelist|points\s+program|launch(?:ed|ing)?|tge|pre-?deposit|vault|staking)\b|测试网|主网|空投|领取|铸造|公售|白名单|积分|预存/i;
const X_RESERVED_PATHS = new Set(['i', 'intent', 'share', 'search', 'home', 'explore', 'hashtag', 'status', 'messages', 'settings', 'notifications', 'compose']);
const X_URL_HANDLE_RE = /(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{3,28})(?=$|[/?#\s.,;)\]])/gi;

export function hasQueuedOrRunningAnalystTask(intelDb: DatabaseSync, handle: string): boolean {
  const row = intelDb
    .prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued','running') LIMIT 1`)
    .get(handle);
  return Boolean(row);
}

export function enqueueAnalystTaskDeduped(
  intelDb: DatabaseSync,
  params: { taskType: string; handle: string; chainSlug?: string; priority: number; payload: Record<string, unknown>; nowIso: string },
): boolean {
  const cleanHandle = extractHandleString(params.handle);
  if (!cleanHandle || hasQueuedOrRunningAnalystTask(intelDb, cleanHandle)) return false;
  const taskId = `task_ls_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, 'live_sensor', ?)`,
    )
    .run(
      taskId, params.taskType, cleanHandle, params.chainSlug || '', params.priority,
      AGENT_STEP_BUDGETS.analyst_deep.maxSteps, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify(params.payload), params.nowIso,
    );
  return true;
}

export function extractCandidateHandleFromText(text: string, externalUrls: ReadonlyArray<string> = []): string {
  const isCandidate = (raw?: string | null): string => {
    const h = raw ? extractHandleString(raw) : null;
    return h && !HARD_INFRA_HANDLES.has(h) && !X_RESERVED_PATHS.has(h) ? h : '';
  };
  for (const m of String(text || '').matchAll(/@([a-zA-Z0-9_]{3,28})\b/g)) {
    const ok = isCandidate(m[1]);
    if (ok) return ok;
  }
  for (const chunk of [String(text || ''), ...externalUrls]) {
    for (const m of String(chunk || '').matchAll(X_URL_HANDLE_RE)) {
      const ok = isCandidate(m[1]);
      if (ok) return ok;
    }
  }
  return '';
}

export async function pollDuePublicTgChannels(input: {
  intelDb: DatabaseSync;
  maxTg: number;
  fetchFn: typeof globalThis.fetch;
  nowMs: number;
  nowIso: string;
}): Promise<{ polled: number; novelEvents: number; enqueued: number; errors: string[] }> {
  const out = { polled: 0, novelEvents: 0, enqueued: 0, errors: [] as string[] };
  if (input.maxTg <= 0) return out;
  const tgChannels = input.intelDb
    .prepare(`SELECT channel_handle, ecosystem_coverage_json FROM public_tg_channels WHERE status = 'active' ORDER BY last_polled_at ASC, created_at ASC LIMIT ?`)
    .all(input.maxTg) as Array<{ channel_handle: string; ecosystem_coverage_json?: string }>;

  for (const ch of tgChannels) {
    try {
      const probe = await probePublicTgChannel({ channel: ch.channel_handle, limit: 8, fetchFn: input.fetchFn, timeoutMs: 8_000, nowMs: input.nowMs });
      out.polled += 1;
      const latestPostAt = probe.ok && probe.data?.messages[0]?.publishedAt ? probe.data.messages[0].publishedAt : '';
      input.intelDb
        .prepare(`UPDATE public_tg_channels SET last_polled_at = ?, latest_post_at = COALESCE(NULLIF(?, ''), latest_post_at), updated_at = ? WHERE channel_handle = ?`)
        .run(input.nowIso, latestPostAt, input.nowIso, ch.channel_handle);

      if (!probe.ok || !probe.data) {
        if (probe.error) out.errors.push(redactSecrets(`tg:${ch.channel_handle}:${String(probe.error).slice(0, 120)}`));
        continue;
      }

      for (const msg of probe.data.messages.slice(0, 6)) {
        const wrapped = wrapUntrustedExternalData(msg.text, { source: `tg_public:${ch.channel_handle}`, url: msg.url });
        const inj = detectPromptInjection(msg.text);
        const noise = detectLowSnrNoise(msg.text, msg.externalUrls);
        const targetHandle = extractCandidateHandleFromText(msg.text, msg.externalUrls);
        const ins = input.intelDb
          .prepare(
            `INSERT OR IGNORE INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, injection_detected, processed_status, received_at)
             VALUES ('tg_public', ?, ?, ?, 1, ?, 'pending', ?)`,
          )
          .run(
            targetHandle, `tg:${msg.postId}`,
            JSON.stringify({
              channel: ch.channel_handle, url: msg.url, created_at: msg.publishedAt || input.nowIso, published_at: msg.publishedAt,
              wrapped_text: wrapped.wrapped.slice(0, 2200), external_urls: msg.externalUrls.slice(0, 6),
              photo_urls: msg.photoUrls.slice(0, 4), noise_reason: noise.reason,
            }),
            inj.detected || msg.promptInjectionDetected ? 1 : 0, input.nowIso,
          );
        if (Number(ins.changes || 0) === 0) continue;
        out.novelEvents += 1;

        const strongSignal = !noise.isNoise && !inj.autoScamVerdict && (matchHighSnrCategories(msg.text).length > 0 || STRONG_OPPORTUNITY_RE.test(msg.text));
        if (strongSignal && targetHandle) {
          const enq = enqueueAnalystTaskDeduped(input.intelDb, {
            taskType: 'tg_signal_research', handle: targetHandle, priority: 75, nowIso: input.nowIso,
            payload: { source_type: 'tg_public', channel: ch.channel_handle, source_url: msg.url, tweet_text: msg.text.slice(0, 1400), poster_urls: msg.photoUrls.slice(0, 3) },
          });
          if (enq) out.enqueued += 1;
        }
      }
    } catch (err) {
      out.errors.push(redactSecrets(`tg:${ch.channel_handle}:${String((err as Error)?.message || err).slice(0, 120)}`));
    }
    await yieldToEventLoop();
  }
  return out;
}
