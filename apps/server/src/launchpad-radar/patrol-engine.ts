/**
 * $0 Dual-Layer Launchpad Patrol Engine:
 * - Layer A (`runLaunchpadOfficialXPatrolOnce`): smooth serial X polling for official handles AND
 *   configured `founder_handles` (`source_channel: 'x_founder'`) via free `XFetcher`
 *   (`twitterApiIoKey: ''`, NEVER calls `fetchProfile`, 4m head / 18m standard, strict per-account
 *   error isolation, 429-only circuit breaker).
 * - Layer B (`runLaunchpadHeadProbePatrolOnce`): re-exported from `./head-probe-patrol.js`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { LAUNCHPAD_WATCHLIST, type LaunchpadWatchlistEntry } from '@reson/core';
import { toUtcIsoTimestamp } from '@reson/db';
import { getSharedXFetcher, type XFetcher } from '@reson/tools';
import { loadDynamicLaunchpadPatrolEntries } from './emerging-launchpads.js';
import {
  LaunchpadRadarStore,
  type LaunchpadWatchStateRecord,
} from './launchpad-db.js';
import {
  filterTweetForModeCandidate,
  ingestLaunchpadModeCandidate,
  isWithinLaunchpadFreshnessWindow,
  type ModeEventConfirmFn,
} from './noise-funnel.js';
import type { StoredProbeSnapshot } from './head-probes.js';
import { isFxNotFoundError, recordFxOutageOrHeal } from '../scheduler/fx-outage-alert.js';

export {
  runLaunchpadHeadProbePatrolOnce,
  type HeadProbePatrolOptions,
  type HeadProbePatrolResult,
} from './head-probe-patrol.js';

export const BOOSTED_X_POLL_INTERVAL_MS = 3 * 60_000;
export const HEAD_X_POLL_INTERVAL_MS = 4 * 60_000;
export const STANDARD_X_POLL_INTERVAL_MS = 18 * 60_000;
export const RATE_LIMIT_BACKOFF_MS = 15 * 60_000;
export const DEFAULT_X_BATCH_SIZE = 9;
export const DEFAULT_X_MIN_GAP_MS = 400;

export interface FounderTweetCursor {
  last_polled_at: string;
  last_tweet_id: string;
  last_tweet_at: string;
}

export interface OfficialXPatrolOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  xFetcher?: Pick<XFetcher, 'fetchUserTweets'>;
  nowFn?: () => number;
  batchSize?: number;
  minGapMs?: number;
  watchlist?: ReadonlyArray<LaunchpadWatchlistEntry>;
  boostedIds?: ReadonlySet<string>;
  confirmFn?: ModeEventConfirmFn;
}

export interface OfficialXPatrolResult {
  polled: number;
  skipped_no_handle: number;
  rate_limited: boolean;
  events_created: number;
  events_deduplicated: number;
  polled_ids: string[];
  founder_polled_handles: string[];
  errors: Array<{ launchpad_id: string; error: string }>;
}

interface XPatrolTask {
  kind: 'official' | 'founder';
  lp: LaunchpadWatchlistEntry;
  handle: string;
  lastPolledAt: string;
}

function parseSnapshotsRecord(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readFounderCursors(state: LaunchpadWatchStateRecord | undefined): Record<string, FounderTweetCursor> {
  const snapshots = parseSnapshotsRecord(state?.probe_snapshots_json || '{}');
  const raw = snapshots.founder_tweets;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  return raw as Record<string, FounderTweetCursor>;
}

function isTimestampDue(lastPolledAt: string, intervalMs: number, nowMs: number): boolean {
  if (!lastPolledAt) return true;
  const lastMs = Date.parse(lastPolledAt);
  if (!Number.isFinite(lastMs)) return true;
  return nowMs - lastMs >= intervalMs;
}

function isRateLimitError(code?: string, message?: string): boolean {
  const combined = `${code || ''} ${message || ''}`.toUpperCase();
  return combined.includes('FX_RATE_LIMITED') || combined.includes('RATE_LIMITED') || combined.includes('429');
}

function buildDuePatrolQueue(
  watchlist: ReadonlyArray<LaunchpadWatchlistEntry>,
  states: Map<string, LaunchpadWatchStateRecord>,
  nowMs: number,
  batchSize: number,
  boostedIds?: ReadonlySet<string>,
): { queue: XPatrolTask[]; skippedNoHandle: number } {
  const officialDue: XPatrolTask[] = [];
  const founderDue: XPatrolTask[] = [];
  let skippedNoHandle = 0;

  for (const lp of watchlist) {
    const isBoosted = Boolean(boostedIds?.has(lp.id.toLowerCase()));
    const intervalMs = isBoosted
      ? BOOSTED_X_POLL_INTERVAL_MS
      : lp.tier === 'head'
        ? HEAD_X_POLL_INTERVAL_MS
        : STANDARD_X_POLL_INTERVAL_MS;
    const state = states.get(lp.id);
    const backoffUntilMs = state?.rate_limit_until ? Date.parse(state.rate_limit_until) : NaN;
    if (Number.isFinite(backoffUntilMs) && backoffUntilMs > nowMs) continue;
    const officialHandle = lp.x_handle.trim();

    if (!officialHandle) {
      skippedNoHandle += 1;
    } else if (isTimestampDue(state?.last_x_polled_at || '', intervalMs, nowMs)) {
      officialDue.push({
        kind: 'official',
        lp,
        handle: officialHandle,
        lastPolledAt: state?.last_x_polled_at || '',
      });
    }

    const founderCursors = readFounderCursors(state);
    const seenFounders = new Set<string>();
    const officialLower = officialHandle.toLowerCase();
    for (const rawFounder of lp.founder_handles ?? []) {
      const fh = rawFounder.trim().replace(/^@/, '');
      const fhLower = fh.toLowerCase();
      if (!fh || fhLower === officialLower || seenFounders.has(fhLower)) continue;
      seenFounders.add(fhLower);
      const cursor = founderCursors[fhLower];
      if (isTimestampDue(cursor?.last_polled_at || '', intervalMs, nowMs)) {
        founderDue.push({
          kind: 'founder',
          lp,
          handle: fh,
          lastPolledAt: cursor?.last_polled_at || '',
        });
      }
    }
  }

  const sortTasks = (a: XPatrolTask, b: XPatrolTask): number => {
    const aBoosted = Boolean(boostedIds?.has(a.lp.id.toLowerCase()));
    const bBoosted = Boolean(boostedIds?.has(b.lp.id.toLowerCase()));
    if (aBoosted !== bBoosted) return aBoosted ? -1 : 1;
    if (a.lp.tier !== b.lp.tier) return a.lp.tier === 'head' ? -1 : 1;
    return a.lastPolledAt.localeCompare(b.lastPolledAt) || a.lp.sort_order - b.lp.sort_order;
  };

  officialDue.sort(sortTasks);
  founderDue.sort(sortTasks);

  return {
    queue: [...officialDue, ...founderDue].slice(0, batchSize),
    skippedNoHandle,
  };
}

export async function runLaunchpadOfficialXPatrolOnce(
  opts: OfficialXPatrolOptions,
): Promise<OfficialXPatrolResult> {
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();
  const store = new LaunchpadRadarStore(opts.intelDb);
  const watchlist = opts.watchlist ?? [
    ...LAUNCHPAD_WATCHLIST,
    ...loadDynamicLaunchpadPatrolEntries(opts.intelDb, nowMs),
  ];
  const batchSize = Math.max(1, Math.min(20, opts.batchSize ?? DEFAULT_X_BATCH_SIZE));

  const states = store.getAllWatchStates();
  const { queue, skippedNoHandle } = buildDuePatrolQueue(watchlist, states, nowMs, batchSize, opts.boostedIds);

  // Strictly $0 free fxtwitter mirror: twitterApiIoKey is ALWAYS forced to '' and
  // fxFailureThreshold is disabled so a single account 404/timeout NEVER poisons subsequent accounts.
  const fetcher: Pick<XFetcher, 'fetchUserTweets'> =
    opts.xFetcher ??
    getSharedXFetcher({
      env: opts.env,
      twitterApiIoKey: '',
      minGapMs: opts.minGapMs ?? DEFAULT_X_MIN_GAP_MS,
      fxFailureThreshold: Number.MAX_SAFE_INTEGER,
      fetchFn: opts.fetchFn,
      nowFn: opts.nowFn,
    });

  const result: OfficialXPatrolResult = {
    polled: 0,
    skipped_no_handle: skippedNoHandle,
    rate_limited: false,
    events_created: 0,
    events_deduplicated: 0,
    polled_ids: [],
    founder_polled_handles: [],
    errors: [],
  };

  let fxAttempted = 0;
  let fxSucceeded = 0;
  let fxNotFoundCount = 0;
  let lastFxError = '';

  for (const task of queue) {
    const { lp, handle, kind } = task;
    const prevState = store.getWatchState(lp.id);

    let res: Awaited<ReturnType<Pick<XFetcher, 'fetchUserTweets'>['fetchUserTweets']>>;
    try {
      res = await fetcher.fetchUserTweets(handle, 12);
    } catch (err) {
      res = {
        ok: false,
        error_code: 'FX_EXCEPTION',
        error: String((err as Error)?.message || err),
        evidence_ref: [],
      };
    }

    result.polled += 1;
    fxAttempted += 1;
    if (kind === 'official') result.polled_ids.push(lp.id);
    else result.founder_polled_handles.push(handle);

    if (!res.ok || !res.data) {
      const errCode = res.error_code || 'FETCH_ERROR';
      const errMsg = res.error || 'fetchUserTweets failed';
      if (isFxNotFoundError(errCode, errMsg)) fxNotFoundCount += 1;
      lastFxError = `${errCode}: ${errMsg}`.slice(0, 160);

      if (isRateLimitError(errCode, errMsg)) {
        if (kind === 'official') {
          store.upsertWatchState({
            launchpad_id: lp.id,
            last_x_polled_at: nowIso,
            health_status: 'rate_limited',
            rate_limit_until: new Date(nowMs + RATE_LIMIT_BACKOFF_MS).toISOString(),
            is_stale: 1,
            last_error: `${errCode}: ${errMsg}`.slice(0, 200),
            updated_at: nowIso,
          });
        }
        result.rate_limited = true;
        result.errors.push({ launchpad_id: lp.id, error: errCode });
        // Circuit breaker: ONLY true HTTP 429 aborts remaining items in this tick
        break;
      }

      if (kind === 'official') {
        store.upsertWatchState({
          launchpad_id: lp.id,
          last_x_polled_at: nowIso,
          health_status: 'degraded',
          is_stale: 1,
          last_error: `${errCode}: ${errMsg}`.slice(0, 200),
          updated_at: nowIso,
        });
        result.errors.push({ launchpad_id: lp.id, error: errCode });
      } else {
        // Founder handle failure is strictly isolated: update founder poll cursor, NEVER degrade official state
        const snapshots = parseSnapshotsRecord(prevState.probe_snapshots_json);
        const founderMap = readFounderCursors(prevState);
        const fhKey = handle.toLowerCase();
        founderMap[fhKey] = {
          last_polled_at: nowIso,
          last_tweet_id: founderMap[fhKey]?.last_tweet_id || '',
          last_tweet_at: founderMap[fhKey]?.last_tweet_at || '',
        };
        snapshots.founder_tweets = founderMap;
        store.upsertWatchState({
          launchpad_id: lp.id,
          probe_snapshots_json: JSON.stringify(snapshots),
          updated_at: nowIso,
        });
        result.errors.push({ launchpad_id: lp.id, error: `founder:@${handle}:${errCode}` });
      }
      continue;
    }

    fxSucceeded += 1;
    const tweets = res.data.tweets || [];
    const fhKey = handle.toLowerCase();
    const founderMap = readFounderCursors(prevState);
    const lastSeenId = kind === 'official'
      ? prevState.last_tweet_id || ''
      : founderMap[fhKey]?.last_tweet_id || '';
    let newestId = lastSeenId;
    let newestAt = kind === 'official'
      ? prevState.last_tweet_at || ''
      : founderMap[fhKey]?.last_tweet_at || '';

    for (const tw of tweets) {
      const tweetPublishedIso = toUtcIsoTimestamp(tw.createdAt, nowIso);
      if (tw.id && (!newestId || tw.id > newestId)) {
        newestId = tw.id;
        newestAt = tweetPublishedIso;
      }
      if (lastSeenId && tw.id && tw.id <= lastSeenId) continue;

      const filtered = filterTweetForModeCandidate(tw.text, {
        isOwn: tw.isOwn,
        replyingTo: tw.replyingTo,
        launchpadName: lp.name,
      });
      if (!filtered.passed) continue;
      if (!isWithinLaunchpadFreshnessWindow(tweetPublishedIso, nowMs)) continue;

      const ingested = await ingestLaunchpadModeCandidate(
        opts.intelDb,
        {
          launchpad: lp,
          sourceChannel: kind === 'founder' ? 'x_founder' : 'x_official',
          rawText: tw.text,
          sourceUrl: tw.url || `https://x.com/${handle}`,
          heuristicModeName: filtered.modeName,
          heuristicStage: filtered.eventStage,
          heuristicSummaryZh: filtered.summaryZh,
          publishedAtIso: tweetPublishedIso,
          occurredAtIso: tweetPublishedIso,
        },
        { nowMs, confirmFn: opts.confirmFn },
      );

      if (ingested.inserted) result.events_created += 1;
      else if (ingested.deduplicated) result.events_deduplicated += 1;
    }

    if (kind === 'official') {
      const prevSnapshots = parseSnapshotsRecord(prevState.probe_snapshots_json);
      const activeProbeKeys = new Set(lp.probes.map((p) => p.key));
      const hasActiveFailedProbe = Object.entries(prevSnapshots).some(([key, snap]) => {
        if (!activeProbeKeys.has(key) || !snap || typeof snap !== 'object') return false;
        return (snap as StoredProbeSnapshot).status === 'degraded';
      });
      const profileAvatarUrl = String(res.data.profile?.avatarUrl || '').trim();
      store.upsertWatchState({
        launchpad_id: lp.id,
        last_x_polled_at: nowIso,
        last_tweet_id: newestId,
        last_tweet_at: newestAt,
        last_success_at: nowIso,
        rate_limit_until: '',
        is_stale: 0,
        health_status: hasActiveFailedProbe ? 'degraded' : 'ok',
        last_error: hasActiveFailedProbe ? prevState.last_error || '' : '',
        ...(profileAvatarUrl ? { avatar_url: profileAvatarUrl } : {}),
        updated_at: nowIso,
      });
    } else {
      const snapshots = parseSnapshotsRecord(prevState.probe_snapshots_json);
      founderMap[fhKey] = {
        last_polled_at: nowIso,
        last_tweet_id: newestId,
        last_tweet_at: newestAt,
      };
      snapshots.founder_tweets = founderMap;
      store.upsertWatchState({
        launchpad_id: lp.id,
        probe_snapshots_json: JSON.stringify(snapshots),
        updated_at: nowIso,
      });
    }
  }

  if (fxAttempted > 0) {
    try {
      recordFxOutageOrHeal(opts.intelDb, {
        sourceJob: 'launchpad_official_x_patrol',
        attempted: fxAttempted,
        succeeded: fxSucceeded,
        fxNotFoundCount,
        sampleError: lastFxError,
        nowIso,
      });
    } catch { /* ignore minimal test schema */ }
  }

  return result;
}
