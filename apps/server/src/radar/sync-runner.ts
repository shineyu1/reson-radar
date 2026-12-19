/**
 * Track A: Bounded-Concurrency Source Sync Runner.
 * Updates `radar_sources` health (`syncing` -> `running` | `degraded`) with `last_error`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import { getAdapterForSource } from './adapters-launchpad.js';
import type {
  RadarEventDraft,
  RadarSourceRecord,
  RadarSyncResult,
  RadarSyncSourceOutcome,
} from './types.js';

const SYNC_CONCURRENCY = 3;

export interface SyncRunnerDeps {
  intelDb: DatabaseSync;
  fetchFn: typeof globalThis.fetch;
  nowFn: () => number;
  ingestEvents: (drafts: RadarEventDraft[], nowMs?: number) => { inserted: number; deduped: number };
}

export async function runSourcesSync(
  deps: SyncRunnerDeps,
  targets: RadarSourceRecord[],
  timeoutMs?: number
): Promise<RadarSyncResult> {
  const updateHealthStmt = deps.intelDb.prepare(`
    UPDATE radar_sources
    SET health = ?, last_sync_at = ?, last_error = ?,
        items_last_sync = ?, total_events = total_events + ?, updated_at = ?
    WHERE id = ?
  `);
  const markSyncingStmt = deps.intelDb.prepare(`
    UPDATE radar_sources SET health = 'syncing', updated_at = ? WHERE id = ?
  `);

  const outcomes: RadarSyncSourceOutcome[] = [];
  const queue = [...targets];

  const worker = async () => {
    while (queue.length > 0) {
      const src = queue.shift();
      if (!src) break;
      const startMs = deps.nowFn();
      const startIso = new Date(startMs).toISOString();
      markSyncingStmt.run(startIso, src.id);

      const adapter = getAdapterForSource(src.id);
      if (!adapter) {
        updateHealthStmt.run('degraded', startIso, 'No adapter registered', 0, 0, startIso, src.id);
        outcomes.push({
          source_id: src.id,
          health: 'degraded',
          fetched: 0,
          inserted: 0,
          deduped: 0,
          error: 'No adapter registered',
        });
        continue;
      }

      const res = await adapter({ source: src, fetchFn: deps.fetchFn, nowMs: startMs, timeoutMs });
      const endIso = new Date(deps.nowFn()).toISOString();

      if (!res.ok) {
        const errMsg = String(res.error || 'Upstream error').slice(0, 180);
        updateHealthStmt.run('degraded', endIso, errMsg, 0, 0, endIso, src.id);
        outcomes.push({
          source_id: src.id,
          health: 'degraded',
          fetched: 0,
          inserted: 0,
          deduped: 0,
          error: errMsg,
        });
        continue;
      }

      const ingested = deps.ingestEvents(res.events, deps.nowFn());
      updateHealthStmt.run('running', endIso, '', res.events.length, ingested.inserted, endIso, src.id);
      outcomes.push({
        source_id: src.id,
        health: 'running',
        fetched: res.events.length,
        inserted: ingested.inserted,
        deduped: ingested.deduped,
      });
    }
  };

  const workerCount = Math.min(SYNC_CONCURRENCY, Math.max(1, targets.length));
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  invalidateDbReadCache(deps.intelDb, 'radar:');

  return {
    synced_at: new Date(deps.nowFn()).toISOString(),
    sources_attempted: targets.length,
    total_fetched: outcomes.reduce((acc, o) => acc + o.fetched, 0),
    total_inserted: outcomes.reduce((acc, o) => acc + o.inserted, 0),
    total_deduped: outcomes.reduce((acc, o) => acc + o.deduped, 0),
    outcomes,
  };
}
