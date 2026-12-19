/**
 * Reson V3 Wave P1 — Low-Frequency Deleted-Artifact Risk Audit Worker Job (`<= 110` lines).
 * Periodically samples recent `alive` key tweets (`tracked_tweet_artifacts`) from `tracked`/`featured`
 * projects via `checkDeletedArtifacts` (with C1 Global SourceHealthGate), yielding between batches
 * so the Worker event loop is never blocked.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  checkDeletedArtifacts,
  defaultFetchTweetStatus,
  resolveXFetcherEnvConfig,
  type ArtifactRowInput,
  type SourceHealthGate,
} from '@reson/tools';
import type { EnvMap } from '../middleware/client-ip.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface DeletedArtifactsJobSummary {
  sampled: number;
  alive: number;
  deleted: number;
  check_errors: number;
  paused_by_health_gate: boolean;
}

export const DELETED_ARTIFACTS_HANDLE_CHUNK_SIZE = 80;

interface RankedArtifactKey {
  tweet_id: string;
  last_checked_at: string;
  captured_at: string;
}

function compareArtifactKeys(a: RankedArtifactKey, b: RankedArtifactKey): number {
  if (a.last_checked_at !== b.last_checked_at) {
    return a.last_checked_at < b.last_checked_at ? -1 : 1;
  }
  if (a.captured_at !== b.captured_at) {
    return a.captured_at > b.captured_at ? -1 : 1;
  }
  return 0;
}

async function selectDueArtifactsChunked(
  intelDb: DatabaseSync,
  cutoff14dIso: string,
  limit: number,
  handleChunkSize = DELETED_ARTIFACTS_HANDLE_CHUNK_SIZE,
  onChunkYield?: () => void,
): Promise<ArtifactRowInput[]> {
  const handles = (
    intelDb
      .prepare(
        `SELECT DISTINCT LOWER(handle) AS h
         FROM projects
         WHERE pool_tier IN ('tracked', 'featured')
           AND health_status != 'confirmed_gone'`,
      )
      .all() as Array<{ h?: string }>
  )
    .map((r) => String(r.h || '').trim())
    .filter(Boolean);
  if (handles.length === 0) return [];

  const safeChunk = Math.max(10, Math.min(200, Math.floor(handleChunkSize)));
  const batches = chunkArray(handles, safeChunk);
  const top: RankedArtifactKey[] = [];

  for (let i = 0; i < batches.length; i += 1) {
    const slice = batches[i]!;
    const ph = slice.map(() => '?').join(',');
    const keys = intelDb
      .prepare(
        `SELECT tweet_id, COALESCE(last_checked_at, '') AS last_checked_at, captured_at
         FROM tracked_tweet_artifacts
         WHERE LOWER(project_handle) IN (${ph})
           AND status = 'alive'
           AND captured_at >= ?`,
      )
      .all(...slice, cutoff14dIso) as unknown as RankedArtifactKey[];
    if (keys.length > 0) {
      top.push(...keys);
      top.sort(compareArtifactKeys);
      if (top.length > limit) top.length = limit;
    }
    if (i + 1 < batches.length) {
      await yieldToEventLoop();
      onChunkYield?.();
    }
  }

  if (top.length === 0) return [];
  const winnerIds = top.map((k) => k.tweet_id);
  const idPh = winnerIds.map(() => '?').join(',');
  const fullRows = intelDb
    .prepare(
      `SELECT tweet_id, project_handle, author_handle, kind, text_excerpt,
              extracted_cas_json, extracted_urls_json, captured_at
       FROM tracked_tweet_artifacts
       WHERE tweet_id IN (${idPh})`,
    )
    .all(...winnerIds) as unknown as ArtifactRowInput[];

  const byId = new Map<string, ArtifactRowInput>();
  for (const r of fullRows) byId.set(r.tweet_id, r);
  const ordered: ArtifactRowInput[] = [];
  for (const id of winnerIds) {
    const row = byId.get(id);
    if (row) ordered.push(row);
  }
  return ordered;
}

export async function runDeletedArtifactsCheckJobOnce(deps: {
  intelDb: DatabaseSync;
  env?: EnvMap;
  fetchFn?: typeof globalThis.fetch;
  healthGate?: SourceHealthGate;
  nowFn?: () => number;
  limit?: number;
  minGapMs?: number;
  handleChunkSize?: number;
  onChunkYield?: () => void;
}): Promise<DeletedArtifactsJobSummary> {
  const nowMs = (deps.nowFn ?? Date.now)();
  const limit = Math.max(1, Math.min(20, deps.limit ?? 10));
  const cutoff14dIso = new Date(nowMs - 14 * 86_400_000).toISOString();

  let rows: ArtifactRowInput[] = [];
  try {
    rows = await selectDueArtifactsChunked(
      deps.intelDb,
      cutoff14dIso,
      limit,
      deps.handleChunkSize ?? DELETED_ARTIFACTS_HANDLE_CHUNK_SIZE,
      deps.onChunkYield,
    );
  } catch {
    return { sampled: 0, alive: 0, deleted: 0, check_errors: 0, paused_by_health_gate: false };
  }

  if (rows.length === 0) {
    return { sampled: 0, alive: 0, deleted: 0, check_errors: 0, paused_by_health_gate: false };
  }

  const envCfg = resolveXFetcherEnvConfig(deps.env);
  const res = await checkDeletedArtifacts({
    artifacts: rows,
    db: deps.intelDb,
    healthGate: deps.healthGate,
    minGapMs: deps.minGapMs ?? (deps.fetchFn ? 0 : 250),
    nowMs,
    fetchTweetFn: async (tweetId, authorHandle) => {
      await yieldToEventLoop();
      return defaultFetchTweetStatus(tweetId, authorHandle, {
        fxBase: envCfg.fxBase,
        fetchFn: deps.fetchFn,
      });
    },
  });

  await yieldToEventLoop();
  const data = res.data;
  return {
    sampled: data?.checked ?? 0,
    alive: data?.alive ?? 0,
    deleted: data?.deleted ?? 0,
    check_errors: data?.checkErrors ?? 0,
    paused_by_health_gate: Boolean(data?.pausedByHealthGate),
  };
}
