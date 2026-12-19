/**
 * Fault-Isolated Live Sensor Ingestion Job (`live_sensor_ingest` & `tracked_x_fast_poll`).
 * Polls due `public_tg_channels` and `tracked`/`featured` projects (with optional batched
 * `twitterapi.io` search to capture newly pinned tweets + `fxtwitter` fallback).
 */

import type { DatabaseSync } from 'node:sqlite';
import { isNewerTimestamp, normalizeIsoTimestamp, redactSecrets } from '@reson/core';
import {
  assessTrackerTweet,
  canonicalizeUrlForDiff,
  detectProfileChanges,
  isCosmeticBioDiff,
  fetchBatchUserTweetsViaTwitterApiIo,
  getSharedXFetcher,
  scoreAgedAccountAnomaly,
  wrapUntrustedExternalData,
} from '@reson/tools';
import type { FastLaneDecision, IncomingFastEvent } from '../domain/fast-lane.js';
import type { EnvMap } from '../middleware/client-ip.js';
import {
  detectPolledIdentityAnomaly,
  evaluateTweetFreshnessForFastLane,
  findNewestOwnTweet,
} from './live-sensor-guards.js';
import { selectProjectsForXPoll } from './sensor-priority.js';
import { reviveArchivedOnOfficialTweet } from './lifecycle-revive.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';
import { isNotFoundError, isUpstreamOutageError, recordXPollFailure, recordXPollSuccess } from './x-account-health-guard.js';
import { enqueueAnalystTaskDeduped, extractCandidateHandleFromText, pollDuePublicTgChannels } from './live-sensor-tg.js';

export { extractCandidateHandleFromText };

export interface LiveSensorIngestDeps {
  intelDb: DatabaseSync;
  appDb?: DatabaseSync;
  fastLane: {
    processEvent(input: IncomingFastEvent, nowMs?: number): Promise<FastLaneDecision>;
  };
  env: EnvMap;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxTgChannels?: number;
  maxXProjects?: number;
  trackedOnly?: boolean;
  xConcurrency?: number;
  minGapMs?: number;
}

export interface LiveSensorIngestSummary {
  tg_channels_polled: number;
  tg_novel_events: number;
  x_projects_polled: number;
  x_novel_tweets: number;
  fast_lane_routed: number;
  profile_changes_logged: number;
  analyst_tasks_enqueued: number;
  errors: string[];
}

const CA_RE = /\b0x[a-fA-F0-9]{40}\b/g;

export async function runLiveSensorIngestOnce(deps: LiveSensorIngestDeps): Promise<LiveSensorIngestSummary> {
  const nowFn = deps.nowFn ?? (() => Date.now());
  const nowMs = nowFn();
  const nowIso = new Date(nowMs).toISOString();
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const maxTg = deps.trackedOnly ? 0 : Math.max(0, Math.min(5, deps.maxTgChannels ?? 4));
  const maxX = Math.max(1, Math.min(30, deps.maxXProjects ?? 16));
  const xConcurrency = Math.max(1, Math.min(6, deps.xConcurrency ?? (deps.trackedOnly ? 3 : 2)));

  const summary: LiveSensorIngestSummary = {
    tg_channels_polled: 0, tg_novel_events: 0, x_projects_polled: 0, x_novel_tweets: 0,
    fast_lane_routed: 0, profile_changes_logged: 0, analyst_tasks_enqueued: 0, errors: [],
  };

  // 1. Gentle Public TG Channel Polling (3-5 due channels)
  const tgRes = await pollDuePublicTgChannels({ intelDb: deps.intelDb, maxTg, fetchFn, nowMs, nowIso });
  summary.tg_channels_polled = tgRes.polled;
  summary.tg_novel_events = tgRes.novelEvents;
  summary.analyst_tasks_enqueued += tgRes.enqueued;
  summary.errors.push(...tgRes.errors);

  // 2. Tracked-First Project X Polling (fair round-robin + emerging launchpads + non-B observation)
  const projects = selectProjectsForXPoll(deps.intelDb, deps.appDb, maxX, Boolean(deps.trackedOnly), nowMs);
  const userTrackedSet = new Set<string>();
  if (deps.appDb) {
    try {
      for (const r of deps.appDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM user_project_states WHERE work_state IN ('tracking','participated','claimable')`).all() as Array<{ h?: string }>) {
        if (r.h) userTrackedSet.add(r.h);
      }
    } catch { /* ignore minimal unit test DB */ }
  }

  if (projects.length > 0) {
    const xFetcher = getSharedXFetcher({
      env: deps.env,
      minGapMs: deps.minGapMs ?? (deps.trackedOnly ? 140 : 200),
      timeoutMs: deps.trackedOnly ? 6_000 : 9_000,
      fetchFn: deps.fetchFn,
      nowFn: deps.nowFn,
    });

    const twitterApiIoKey = String(deps.env.TWITTERAPI_IO_KEY || '').trim();
    const batchTweetsMap =
      deps.trackedOnly && twitterApiIoKey
        ? (await fetchBatchUserTweetsViaTwitterApiIo(projects.map((p) => p.handle), { twitterApiIoKey, fetchFn, timeoutMs: 10_000 })).tweetsByHandle
        : null;

    let pCursor = 0;
    const pollOneProject = async (proj: (typeof projects)[number]): Promise<void> => {
      let pollSucceeded = false;
      try {
        const batchTweets = batchTweetsMap?.get(proj.handle.toLowerCase()) ?? null;
        const tweetsRes = batchTweets
          ? { ok: true as const, data: { profile: null, tweets: batchTweets, provider: 'twitterapi_io_batch' }, error_code: undefined, error: undefined }
          : await xFetcher.fetchUserTweets(proj.handle, 5);
        let profRes = !tweetsRes.data?.profile && !deps.trackedOnly ? await xFetcher.fetchProfile(proj.handle) : null;
        if (!tweetsRes.ok && !profRes) profRes = await xFetcher.fetchProfile(proj.handle);
        summary.x_projects_polled += 1;

        if (!tweetsRes.ok) {
          const tCode = tweetsRes.error_code || 'X_TWEETS_FAILED';
          const tMsg = tweetsRes.error || 'fetchUserTweets failed';
          const pCode = profRes && !profRes.ok ? (profRes.error_code || 'X_PROFILE_FAILED') : undefined;
          const pMsg = profRes && !profRes.ok ? (profRes.error || '') : undefined;
          summary.errors.push(redactSecrets(`x_tweets:${proj.handle}:${tCode}:${tMsg.slice(0, 80)}`));
          if (!profRes?.ok) {
            const tweetsNf = isNotFoundError(tCode, tMsg);
            const profNf = isNotFoundError(pCode, pMsg);
            recordXPollFailure(
              deps.intelDb,
              proj.handle,
              {
                tweetsErrorCode: tCode, tweetsErrorMessage: tMsg,
                profileErrorCode: pCode, profileErrorMessage: pMsg,
                tweetsNotFound: tweetsNf, profileNotFound: profNf,
                crossSourceNotFound: tweetsNf && profNf,
                isUpstreamOutage: isUpstreamOutageError(tCode, tMsg) || isUpstreamOutageError(pCode, pMsg),
                sourcesChecked: ['fx_statuses', ...(profRes ? ['fx_profile', ...(profNf ? ['vx_profile'] : [])] : [])],
              },
              nowFn(),
            );
            return;
          }
        }
        pollSucceeded = true;

        const profile = tweetsRes.ok && tweetsRes.data?.profile ? tweetsRes.data.profile : (profRes?.ok ? profRes.data?.profile ?? null : null);
        const tweets = tweetsRes.ok ? tweetsRes.data?.tweets ?? [] : [];
        const ownTweets = tweets.filter((t) => Boolean(t.id && t.isOwn));
        const { newestTweetId, newestTweetAt } = findNewestOwnTweet(ownTweets, proj.last_tracker_tweet_id || '');
        const identityAnomaly = detectPolledIdentityAnomaly(proj, profile, newestTweetAt, nowMs);

        if (identityAnomaly.anomalous) {
          summary.errors.push(`x_identity_guard:${proj.handle}:${identityAnomaly.reason}`);
          return;
        }

        if (profile) {
          let prevProfileObj: Record<string, unknown> = {};
          try {
            const parsedPrev = JSON.parse(String(proj.profile_json || '{}'));
            if (parsedPrev && typeof parsedPrev === 'object' && !Array.isArray(parsedPrev)) {
              prevProfileObj = parsedPrev as Record<string, unknown>;
            }
          } catch { /* ignore malformed prev json */ }
          const prevWeb = String(prevProfileObj.website || '').trim();
          const prevBio = String(prevProfileObj.bio || prevProfileObj.description || '').trim();
          const mergedProfile = {
            ...profile,
            website: String(profile.website || '').trim() || prevWeb,
            bio:
              prevBio &&
              profile.bio &&
              isCosmeticBioDiff(prevBio, profile.bio) &&
              /https?:\/\/t\.co\//i.test(profile.bio) &&
              !/https?:\/\/t\.co\//i.test(prevBio)
                ? prevBio
                : profile.bio,
          };
          const diff = detectProfileChanges({ handle: proj.handle, prevProfile: proj.profile_json, newProfile: mergedProfile, ownTweets });
          for (const chg of diff.changes) {
            if (chg.field === 'website' && prevWeb && canonicalizeUrlForDiff(prevWeb) === canonicalizeUrlForDiff(chg.newVal)) continue;
            deps.intelDb
              .prepare(`INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at) VALUES (?, ?, ?, ?, ?, ?)`)
              .run(proj.handle, chg.field, chg.oldVal.slice(0, 240), chg.newVal.slice(0, 240), chg.isStrong ? 1 : 0, nowIso);
            summary.profile_changes_logged += 1;
          }

          const earliestTweetAt = tweets.length > 0 ? tweets[tweets.length - 1]?.createdAt : undefined;
          const anomaly = scoreAgedAccountAnomaly({
            createdAt: mergedProfile.createdAt, followers: mergedProfile.followers, tweetsCount: mergedProfile.tweetsCount,
            earliestVisibleTweetAt: earliestTweetAt, verified: mergedProfile.verified, nowMs,
          });

          if (mergedProfile.followers > 0) {
            deps.intelDb
              .prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, ?, ?, ?)`)
              .run(proj.handle, mergedProfile.followers, mergedProfile.following || 0, mergedProfile.tweetsCount || 0, nowIso);
          }

          deps.intelDb
            .prepare(
              `UPDATE projects
               SET current_followers = COALESCE(NULLIF(?, 0), current_followers),
                   avatar_url = COALESCE(NULLIF(?, ''), avatar_url),
                   bought_account_score = MAX(bought_account_score, ?),
                   profile_json = ?, updated_at = ?
               WHERE handle = ?`,
            )
            .run(mergedProfile.followers || 0, mergedProfile.avatarUrl || '', anomaly.score, JSON.stringify(mergedProfile), nowIso, proj.handle);
        }

        for (let idx = 0; idx < ownTweets.length; idx++) {
          const tw = ownTweets[idx]!;
          const parentContextText = idx + 1 < ownTweets.length ? ownTweets[idx + 1]!.text.slice(0, 320) : undefined;
          const freshness = evaluateTweetFreshnessForFastLane(tw.createdAt, nowMs);
          const occurredAt = freshness.occurredAtIso || tw.createdAt || nowIso;
          const cas = tw.text.match(CA_RE) || [];
          deps.intelDb
            .prepare(
              `INSERT OR IGNORE INTO tracked_tweet_artifacts (
                tweet_id, project_handle, author_handle, kind, text_excerpt,
                extracted_cas_json, extracted_urls_json, captured_at, last_checked_at, status
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'alive')`,
            )
            .run(tw.id, proj.handle, tw.author || proj.handle, cas.length > 0 ? 'ca' : 'announcement', tw.text.slice(0, 400), JSON.stringify(cas), JSON.stringify(tw.urls.slice(0, 6)), occurredAt, nowIso);

          const wrapped = wrapUntrustedExternalData(tw.text, { source: `x_tweet:${proj.handle}`, url: tw.url });
          const rawIns = deps.intelDb
            .prepare(
              `INSERT OR IGNORE INTO raw_events (
                source_type, project_handle, external_id, payload_json,
                untrusted_wrapped, injection_detected, processed_status, received_at
              ) VALUES ('tracked_tweet', ?, ?, ?, 1, ?, 'pending', ?)`,
            )
            .run(
              proj.handle, `x:${tw.id}`,
              JSON.stringify({
                tweet_id: tw.id, url: tw.url, created_at: occurredAt,
                wrapped_text: wrapped.wrapped.slice(0, 2200), urls: tw.urls.slice(0, 6),
                photo_urls: tw.photoUrls.slice(0, 4), replies_locked: tw.isRepliesLocked,
              }),
              wrapped.injection.detected ? 1 : 0, nowIso,
            );

          if (Number(rawIns.changes || 0) === 0) continue;
          summary.x_novel_tweets += 1;
          const markRawProcessed = () => {
            try { deps.intelDb.prepare(`UPDATE raw_events SET processed_status = 'processed' WHERE source_type = 'tracked_tweet' AND external_id = ?`).run(`x:${tw.id}`); } catch { /* ignore */ }
          };

          // Iron Law 2: Hard 36h Freshness Gate + true tweet timestamp (`occurredAtIso`, NEVER `nowIso`)!
          if (!freshness.fresh) { markRawProcessed(); continue; }

          const assessed = assessTrackerTweet(tw.text, tw.urls, proj);
          const isFastEligible = proj.pool_tier === 'tracked' || proj.pool_tier === 'featured' || Boolean(deps.trackedOnly) || userTrackedSet.has(proj.handle.toLowerCase());
          if (isFastEligible && (!assessed.isNoise || assessed.phishingRisk || wrapped.injection.detected)) {
            await deps.fastLane.processEvent(
              {
                eventId: `x_live_${tw.id}`, projectHandle: proj.handle, sourceType: 'tracked_tweet',
                text: tw.text, parentContextText, sourceUrl: tw.url, externalUrls: tw.urls, photoUrls: tw.photoUrls,
                repliesLocked: tw.isRepliesLocked, lockedRootDomain: proj.canonical_root_domain,
                capturedAt: freshness.occurredAtIso,
              },
              nowMs,
            );
            summary.fast_lane_routed += 1;
          } else if (assessed.matched && !assessed.isNoise) {
            const enq = enqueueAnalystTaskDeduped(deps.intelDb, {
              taskType: 'x_live_signal_research', handle: proj.handle, chainSlug: proj.chain_slug, priority: 80,
              payload: { source_type: 'tracked_tweet', tweet_id: tw.id, source_url: tw.url, tweet_text: tw.text.slice(0, 1400), poster_urls: tw.photoUrls.slice(0, 3) },
              nowIso,
            });
            if (enq) summary.analyst_tasks_enqueued += 1;
          }
          markRawProcessed();
          if (idx + 1 < ownTweets.length) await yieldToEventLoop();
        }

        if (newestTweetId && (newestTweetId !== proj.last_tracker_tweet_id || isNewerTimestamp(newestTweetAt, proj.last_tweet_at))) {
          const effTweetIso = normalizeIsoTimestamp(newestTweetAt) || nowIso;
          const nextTweetIso = isNewerTimestamp(effTweetIso, proj.last_tweet_at)
            ? effTweetIso
            : (normalizeIsoTimestamp(proj.last_tweet_at) || effTweetIso);
          deps.intelDb
            .prepare(`UPDATE projects SET last_tracker_tweet_id = ?, last_tweet_at = ?, updated_at = ? WHERE handle = ?`)
            .run(newestTweetId, nextTweetIso, nowIso, proj.handle);
          reviveArchivedOnOfficialTweet(deps.intelDb, proj.handle, nextTweetIso, { nowMs, actor: 'live_sensor_ingest' });
        }
      } catch (err) {
        const msg = redactSecrets(`x:${proj.handle}:${String((err as Error)?.message || err).slice(0, 120)}`);
        summary.errors.push(msg);
        recordXPollFailure(deps.intelDb, proj.handle, {
          tweetsErrorCode: 'EXCEPTION', tweetsErrorMessage: msg,
          tweetsNotFound: false, profileNotFound: false, crossSourceNotFound: false,
          isUpstreamOutage: true, sourcesChecked: ['exception'],
        }, nowFn());
      } finally {
        // ONLY advance last_x_polled_at when the poll actually succeeded; failures use x_poll_health_state backoff!
        if (pollSucceeded) {
          recordXPollSuccess(deps.intelDb, proj.handle, nowFn());
        }
      }
    };

    const boundedMs = deps.trackedOnly ? 10_000 : 18_000;
    const runBounded = (item: (typeof projects)[number]) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(() => {
          summary.errors.push(`x_timeout:${item.handle}`);
          recordXPollFailure(deps.intelDb, item.handle, {
            tweetsErrorCode: 'TIMEOUT', tweetsErrorMessage: `timeout_${boundedMs}ms`,
            tweetsNotFound: false, profileNotFound: false, crossSourceNotFound: false,
            isUpstreamOutage: true, sourcesChecked: ['timeout'],
          }, nowFn());
          resolve();
        }, boundedMs);
        t.unref?.();
        pollOneProject(item).finally(() => {
          clearTimeout(t);
          resolve();
        });
      });

    const workers = Math.min(xConcurrency, projects.length);
    await Promise.all(
      Array.from({ length: workers }, async () => {
        while (pCursor < projects.length) {
          const idx = pCursor++;
          const item = projects[idx];
          if (item) {
            await runBounded(item);
            await yieldToEventLoop();
          }
        }
      }),
    );
  }

  return summary;
}
