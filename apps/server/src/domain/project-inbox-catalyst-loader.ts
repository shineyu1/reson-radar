/**
 * Chunked & Indexed Catalyst Context Loader for Inbox Policy (`<= 140L`).
 * Scopes `project_state_transitions`, `signal_pool`, and `endorsement_edges` queries to active
 * foreground handle batches (`<= 120` handles/batch) with `yieldToEventLoop()` between batches.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle, isDowngradeVerdictTransition, isInternalSystemTransition } from '@reson/core';
import { chunkArray, DEFAULT_HANDLE_BATCH_SIZE, yieldToEventLoop } from './event-loop-yield.js';
import type { ProjectCatalystContext } from './project-inbox-policy.js';
import { withDbReadCache } from './read-cache.js';
import { loadActiveForegroundHandles } from './v3-list-context.js';

const CLOCK_SKEW_MS = 300_000;

function parseBoundedMs(iso: string | null | undefined, capMs: number): number {
  const raw = String(iso || '').trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0 || ms > capMs) return 0;
  return ms;
}

function loadHighPriorityAccounts(intelDb: DatabaseSync): Set<string> {
  const highPriorityAccounts = new Set<string>();
  try {
    const sRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h, status, hygiene_tier, pinned_immune, tier, scout_power_score, entity_type FROM smart_accounts`)
      .all() as Array<{ h?: string; status?: string; hygiene_tier?: string; pinned_immune?: number; tier?: string; scout_power_score?: number; entity_type?: string }>;
    for (const s of sRows) {
      if (!s.h || isDisabledSmartAccountHandle(s.h)) continue;
      if (String(s.status || 'active').toLowerCase() !== 'active') continue;
      if (String(s.hygiene_tier || '').toLowerCase() === 'watery') continue;
      const et = String(s.entity_type || '').toLowerCase();
      if (
        Number(s.pinned_immune || 0) === 1 || String(s.tier || '').toUpperCase() === 'S' ||
        Number(s.scout_power_score || 0) >= 75 ||
        et === 'vc_fund' || et === 'chain_official' || et === 'launchpad_exchange' || et === 'founder_builder'
      ) {
        highPriorityAccounts.add(s.h);
      }
    }
  } catch { /* minimal test schema */ }
  return highPriorityAccounts;
}

function processCatalystBatch(
  intelDb: DatabaseSync,
  batch: string[],
  capMs: number,
  capIso: string,
  highPriorityAccounts: ReadonlySet<string>,
  ctx: ProjectCatalystContext,
): void {
  if (batch.length === 0) return;
  const ph = batch.map(() => '?').join(',');
  try {
    const trRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, transition_type, from_value, to_value, actor, reason_zh, created_at
         FROM project_state_transitions
         WHERE LOWER(project_handle) IN (${ph})
           AND transition_type IN ('rewake_triggered', 'pool_promotion', 'stage_unlock', 'milestone_reschedule', 'verdict_change')
           AND created_at <= ?
         ORDER BY created_at DESC`,
      )
      .all(...batch, capIso) as Array<{ h?: string; transition_type?: string; from_value?: string; to_value?: string; actor?: string; reason_zh?: string; created_at?: string }>;
    for (const r of trRows) {
      if (!r.h || ctx.majorTransitionAtMap.has(r.h)) continue;
      if (isInternalSystemTransition(r.actor, r.reason_zh)) continue;
      if (isDowngradeVerdictTransition({ transitionType: r.transition_type, fromValue: r.from_value, toValue: r.to_value, reasonZh: r.reason_zh })) continue;
      const ms = parseBoundedMs(r.created_at, capMs);
      if (ms > 0) ctx.majorTransitionAtMap.set(r.h, ms);
    }
  } catch { /* minimal test schema */ }

  try {
    const sigRows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h,
                MAX(COALESCE(NULLIF(event_occurred_at, ''), created_at)) AS latest_at
         FROM signal_pool
         WHERE LOWER(project_handle) IN (${ph})
           AND certainty IN ('confirmed_actionable', 'security_alert')
           AND pool_status != 'dismissed'
           AND COALESCE(NULLIF(event_occurred_at, ''), created_at) <= ?
         GROUP BY LOWER(project_handle)`,
      )
      .all(...batch, capIso) as Array<{ h?: string; latest_at?: string }>;
    for (const r of sigRows) {
      if (!r.h) continue;
      const ms = parseBoundedMs(r.latest_at, capMs);
      if (ms > 0) ctx.majorSignalAtMap.set(r.h, ms);
    }
  } catch { /* minimal test schema */ }

  if (highPriorityAccounts.size > 0) {
    try {
      const endRows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS h, LOWER(entity_handle) AS eh, first_seen_at
           FROM endorsement_edges
           WHERE LOWER(target_handle) IN (${ph})
             AND first_seen_at > '' AND first_seen_at <= ?`,
        )
        .all(...batch, capIso) as Array<{ h?: string; eh?: string; first_seen_at?: string }>;
      for (const r of endRows) {
        if (!r.h || !r.eh || !highPriorityAccounts.has(r.eh)) continue;
        const ms = parseBoundedMs(r.first_seen_at, capMs);
        if (ms > (ctx.highPriorityEndorsementAtMap.get(r.h) ?? 0)) {
          ctx.highPriorityEndorsementAtMap.set(r.h, ms);
        }
      }
    } catch { /* minimal test schema */ }
  }
}

export function loadBatchProjectCatalystContext(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): ProjectCatalystContext {
  if (targetHandles) return loadBatchProjectCatalystContextUncached(intelDb, nowMs, targetHandles);
  return withDbReadCache(intelDb, 'inbox_catalyst_ctx_v1', 45_000, nowMs, () =>
    loadBatchProjectCatalystContextUncached(intelDb, nowMs),
  );
}

function loadBatchProjectCatalystContextUncached(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles?: ReadonlyArray<string>,
): ProjectCatalystContext {
  const capMs = nowMs + CLOCK_SKEW_MS;
  const capIso = new Date(capMs).toISOString();
  const ctx: ProjectCatalystContext = {
    majorTransitionAtMap: new Map(), majorSignalAtMap: new Map(), highPriorityEndorsementAtMap: new Map(),
  };
  const handles = targetHandles
    ? Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)))
    : loadActiveForegroundHandles(intelDb);
  const highPriorityAccounts = loadHighPriorityAccounts(intelDb);
  for (const batch of chunkArray(handles, DEFAULT_HANDLE_BATCH_SIZE)) {
    processCatalystBatch(intelDb, batch, capMs, capIso, highPriorityAccounts, ctx);
  }
  return ctx;
}

export async function loadBatchProjectCatalystContextAsync(
  intelDb: DatabaseSync,
  nowMs: number,
  targetHandles: ReadonlyArray<string>,
  opts: { batchSize?: number; onBatchYield?: () => void } = {},
): Promise<ProjectCatalystContext> {
  const capMs = nowMs + CLOCK_SKEW_MS;
  const capIso = new Date(capMs).toISOString();
  const ctx: ProjectCatalystContext = {
    majorTransitionAtMap: new Map(), majorSignalAtMap: new Map(), highPriorityEndorsementAtMap: new Map(),
  };
  const handles = Array.from(new Set(targetHandles.map((h) => h.toLowerCase()).filter(Boolean)));
  const highPriorityAccounts = loadHighPriorityAccounts(intelDb);
  const batches = chunkArray(handles, opts.batchSize ?? DEFAULT_HANDLE_BATCH_SIZE);
  for (let i = 0; i < batches.length; i += 1) {
    processCatalystBatch(intelDb, batches[i]!, capMs, capIso, highPriorityAccounts, ctx);
    if (i + 1 < batches.length) {
      opts.onBatchYield?.();
      await yieldToEventLoop();
    }
  }
  return ctx;
}
