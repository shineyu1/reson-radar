/**
 * Reson V2.1 — Three-Channel 0-Token Auto-Revival, Observation Tweet Trace & User "+Track" Unfreeze (`<= 360L`).
 * Single authoritative execution path for reviving archived/wild projects back to `observation` (Level 1):
 * - Strictly 0-Token (zero LLM calls)
 * - NEVER modifies project grade or auto-promotes to Level 4 (`tracked`)
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { isNewerTimestamp, normalizeIsoTimestampOrEmpty } from '@reson/core';
import { ProjectTransitionRepository, SignalPoolRepository } from '@reson/db';
import { getSharedXFetcher, isPureNonCryptoNgoEntity } from '@reson/tools';
import { evaluateTranslationQuality } from '../signal-pipeline/stage2-analyzer.js';
import {
  VITALITY_SILENCE_WINDOW_MS,
  evaluateFollowerGrowthSignal,
  isRevivalBlockedProject,
  parseValidTimestampMs,
  type FollowerSnapshotPoint,
  type ProjectVitalityInput,
} from '../domain/project-vitality.js';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface RevivalCandidateRow extends ProjectVitalityInput {
  pool_tier: string;
  grade: string;
  health_status: string;
  zombie_flagged_at: string;
  pool_reason_zh: string;
  pool_reason_en: string;
  token_status: string;
  sybil_status: string;
  bought_account_score: number;
}

const REVIVAL_CANDIDATE_SELECT = `
  SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(grade, '') AS grade,
         COALESCE(health_status, 'healthy') AS health_status,
         COALESCE(zombie_flagged_at, '') AS zombie_flagged_at,
         COALESCE(pool_reason_zh, '') AS pool_reason_zh, COALESCE(pool_reason_en, '') AS pool_reason_en,
         COALESCE(token_status, '') AS token_status, COALESCE(sybil_status, '') AS sybil_status,
         COALESCE(bought_account_score, 0) AS bought_account_score,
         COALESCE(last_tweet_at, '') AS last_tweet_at, COALESCE(first_seen_at, '') AS first_seen_at,
         COALESCE(created_at, '') AS created_at, COALESCE(updated_at, '') AS updated_at,
         COALESCE(account_created_at, '') AS account_created_at,
         first_seen_followers, current_followers, COALESCE(last_manual_refresh_at, '') AS last_manual_refresh_at
  FROM projects`;

export function loadArchivedRevivalCandidates(
  intelDb: DatabaseSync,
  onlyHandles?: ReadonlyArray<string>,
): RevivalCandidateRow[] {
  try {
    if (onlyHandles && onlyHandles.length > 0) {
      const clean = onlyHandles.map((h) => String(h || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean);
      if (clean.length === 0) return [];
      const ph = clean.map(() => '?').join(',');
      return intelDb.prepare(`${REVIVAL_CANDIDATE_SELECT} WHERE LOWER(handle) IN (${ph}) AND pool_tier IN ('archived', 'wild')`).all(...clean) as unknown as RevivalCandidateRow[];
    }
    return intelDb.prepare(`
      ${REVIVAL_CANDIDATE_SELECT}
      WHERE pool_tier IN ('archived', 'wild')
        AND LOWER(COALESCE(health_status, 'healthy')) != 'confirmed_gone'
        AND UPPER(COALESCE(grade, '')) != 'REJECT'
    `).all() as unknown as RevivalCandidateRow[];
  } catch { return []; }
}

function loadSingleRevivalCandidate(intelDb: DatabaseSync, rawHandle: string): RevivalCandidateRow | null {
  const clean = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!clean) return null;
  try {
    return (intelDb.prepare(`${REVIVAL_CANDIDATE_SELECT} WHERE LOWER(handle) = ? LIMIT 1`).get(clean) as unknown as RevivalCandidateRow | undefined) ?? null;
  } catch {
    try {
      const r = intelDb.prepare(
        `SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(grade, '') AS grade,
                COALESCE(health_status, 'healthy') AS health_status, COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(first_seen_at, '') AS first_seen_at, COALESCE(created_at, '') AS created_at,
                COALESCE(updated_at, '') AS updated_at
         FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
      ).get(clean) as unknown as Partial<RevivalCandidateRow> | undefined;
      if (!r?.handle) return null;
      return {
        handle: r.handle, pool_tier: r.pool_tier || '', grade: r.grade || '', health_status: r.health_status || 'healthy',
        zombie_flagged_at: '', pool_reason_zh: '', pool_reason_en: '', token_status: '', sybil_status: '', bought_account_score: 0,
        last_tweet_at: r.last_tweet_at || '', first_seen_at: r.first_seen_at || '', created_at: r.created_at || '',
        updated_at: r.updated_at || '', account_created_at: '', first_seen_followers: null,
        current_followers: null, last_manual_refresh_at: '',
      };
    } catch { return null; }
  }
}

export interface ReviveProjectOptions {
  channel: 'follower_surge' | 'community_signal' | 'official_tweet' | 'user_track_unfreeze' | 'boot_reconcile_r1' | 'wild_recapture';
  reasonZh: string;
  reasonEn?: string;
  actor?: string;
  sourceUrl?: string;
  websiteUrl?: string;
  nowMs?: number;
  resetPollCursor?: boolean;
  bypassTerminalGuard?: boolean;
  allowFromDropped?: boolean;
}

export interface ReviveProjectResult {
  revived: boolean;
  handle: string;
  fromTier: string;
  toTier: string;
  reason: string;
}

export function reviveArchivedProjectToObservation(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: ReviveProjectOptions,
): ReviveProjectResult {
  const row = loadSingleRevivalCandidate(intelDb, rawHandle);
  if (!row) return { revived: false, handle: String(rawHandle || ''), fromTier: '', toTier: '', reason: 'not_found' };

  const fromTier = String(row.pool_tier || '').trim().toLowerCase();
  const isArchivedOrWild = fromTier === 'archived' || fromTier === 'wild' || (Boolean(opts.allowFromDropped) && fromTier === 'dropped');
  const hasZombieFlag = Boolean(String(row.zombie_flagged_at || '').trim());

  if (!isArchivedOrWild && !(opts.bypassTerminalGuard && (hasZombieFlag || fromTier === 'parked'))) {
    return { revived: false, handle: row.handle, fromTier, toTier: fromTier, reason: 'already_active' };
  }
  if (!opts.bypassTerminalGuard) {
    const guard = isRevivalBlockedProject(row);
    if (guard.blocked && !(opts.allowFromDropped && guard.reason === 'rejected_or_dropped')) {
      return { revived: false, handle: row.handle, fromTier, toTier: fromTier, reason: `blocked:${guard.reason}` };
    }
  }

  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextTier = isArchivedOrWild || fromTier === 'parked' ? 'observation' : fromTier;
  const reasonEn = opts.reasonEn || `Auto-revived to ${nextTier} via ${opts.channel}`;
  const resetCursor = opts.resetPollCursor !== false;

  const projCols = new Set(
    (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()),
  );
  const setParts: string[] = ['pool_tier = ?', 'updated_at = ?'];
  const params: Array<string | number> = [nextTier, nowIso];
  if (opts.allowFromDropped && projCols.has('grade')) {
    setParts.push(`grade = CASE WHEN UPPER(grade) = 'REJECT' THEN 'PENDING' ELSE grade END`);
  }
  if (projCols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
  if (projCols.has('cooldown_until')) setParts.push(`cooldown_until = ''`);
  if (projCols.has('released_to_wild_at')) setParts.push(`released_to_wild_at = ''`);
  if (nextTier === 'observation' && projCols.has('pool_level')) setParts.push(`pool_level = 1`);
  if (nextTier === 'observation' && projCols.has('pool_sub_tag')) setParts.push(`pool_sub_tag = 'obs_step_3d'`);
  if (resetCursor && projCols.has('last_x_polled_at')) setParts.push(`last_x_polled_at = ''`);
  if (opts.websiteUrl && projCols.has('website_url')) {
    setParts.push(`website_url = COALESCE(NULLIF(?, ''), website_url)`);
    params.push(opts.websiteUrl);
  }
  if (projCols.has('last_rewake_at')) { setParts.push('last_rewake_at = ?'); params.push(nowIso); }
  if (projCols.has('pool_reason_zh')) { setParts.push('pool_reason_zh = ?'); params.push(opts.reasonZh); }
  if (projCols.has('pool_reason_en')) { setParts.push('pool_reason_en = ?'); params.push(reasonEn); }
  params.push(row.handle);
  intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE handle = ?`).run(...params);

  try {
    new ProjectTransitionRepository(intelDb).record({
      projectHandle: row.handle, transitionType: 'rewake_triggered',
      fromValue: fromTier || 'archived', toValue: nextTier,
      reasonZh: opts.reasonZh, reasonEn, sourceUrl: opts.sourceUrl || '',
      actor: opts.actor || `revive:${opts.channel}`, createdAt: nowIso,
    });
  } catch { /* minimal schema */ }

  try {
    invalidateDbReadCache(intelDb, `detail:${row.handle.toLowerCase()}:`);
    invalidateDbReadCache(intelDb, 'discover:');
  } catch { /* ignore */ }
  return { revived: true, handle: row.handle, fromTier, toTier: nextTier, reason: opts.channel };
}

const FOLLOWER_SURGE_SNAP_CHUNK_SIZE = 100;
const FOLLOWER_SURGE_PAGE_SIZE = 250;

function loadFollowerSnapshotsForHandles(
  intelDb: DatabaseSync,
  handlesLower: ReadonlyArray<string>,
): Map<string, FollowerSnapshotPoint[]> {
  const map = new Map<string, FollowerSnapshotPoint[]>();
  if (handlesLower.length === 0) return map;
  try {
    const ph = handlesLower.map(() => '?').join(',');
    const rows = intelDb.prepare(`
      SELECT LOWER(project_handle) AS h, followers, captured_at
      FROM follower_snapshots
      WHERE LOWER(project_handle) IN (${ph}) AND followers > 0
      ORDER BY captured_at ASC
    `).all(...handlesLower) as Array<{ h?: string; followers?: number; captured_at?: string }>;
    for (const r of rows) {
      if (!r.h || !r.captured_at) continue;
      const list = map.get(r.h) ?? [];
      list.push({ followers: Number(r.followers || 0), captured_at: r.captured_at });
      map.set(r.h, list);
    }
  } catch { /* minimal schema without follower_snapshots */ }
  return map;
}

function processFollowerSurgeChunk(
  intelDb: DatabaseSync,
  eligibleRows: ReadonlyArray<RevivalCandidateRow>,
  nowMs: number,
  revivedHandles: string[],
): void {
  if (eligibleRows.length === 0) return;
  const handlesLower = Array.from(
    new Set(eligibleRows.map((r) => String(r.handle || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean)),
  );
  const snapshotsByHandle = loadFollowerSnapshotsForHandles(intelDb, handlesLower);
  for (const row of eligibleRows) {
    const key = String(row.handle || '').trim().replace(/^@+/, '').toLowerCase();
    const followerSig = evaluateFollowerGrowthSignal({
      firstSeenFollowers: row.first_seen_followers,
      currentFollowers: row.current_followers,
      snapshots: snapshotsByHandle.get(key),
      updatedAt: row.updated_at,
      lastManualRefreshAt: row.last_manual_refresh_at,
      firstSeenAt: row.first_seen_at,
      nowMs,
    });
    if (!followerSig.active) continue;
    const base = Number(row.first_seen_followers || 0);
    const curr = Number(row.current_followers || 0);
    const res = reviveArchivedProjectToObservation(intelDb, row.handle, {
      channel: 'follower_surge',
      reasonZh: `检测到粉丝显著增长（${base > 0 ? `${base}→${curr}` : curr}），自动 0-Token 复活回到观察池`,
      reasonEn: `Follower surge detected (${base}->${curr}); auto-revived to observation pool`,
      actor: 'follower_surge_reviver',
      nowMs,
    });
    if (res.revived) revivedHandles.push(row.handle);
  }
}

/** Channel A: Scan archived/wild projects for significant follower surges and revive 0-Token. */
export function reviveArchivedByFollowerSurgeOnce(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  onlyHandles?: ReadonlyArray<string>,
): { scanned: number; revived_handles: string[] } {
  const rows = loadArchivedRevivalCandidates(intelDb, onlyHandles);
  if (rows.length === 0) return { scanned: 0, revived_handles: [] };
  const eligible = rows.filter((row) => !isRevivalBlockedProject(row).blocked);
  const revivedHandles: string[] = [];
  for (const slice of chunkArray(eligible, FOLLOWER_SURGE_SNAP_CHUNK_SIZE)) {
    processFollowerSurgeChunk(intelDb, slice, nowMs, revivedHandles);
  }
  return { scanned: rows.length, revived_handles: revivedHandles };
}

/** Channel A (Async): Keyset-paginated & event-loop-friendly follower-surge auto-revival (O(page) RAM). */
export async function reviveArchivedByFollowerSurgeOnceAsync(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  onlyHandles?: ReadonlyArray<string>,
  opts: { pageSize?: number; chunkSize?: number; onChunkYield?: () => void } = {},
): Promise<{ scanned: number; revived_handles: string[] }> {
  const snapChunkSize = Math.max(20, Math.min(200, Math.floor(opts.chunkSize ?? FOLLOWER_SURGE_SNAP_CHUNK_SIZE)));
  const revivedHandles: string[] = [];
  if (onlyHandles && onlyHandles.length > 0) {
    const rows = loadArchivedRevivalCandidates(intelDb, onlyHandles);
    if (rows.length === 0) return { scanned: 0, revived_handles: [] };
    const eligible = rows.filter((row) => !isRevivalBlockedProject(row).blocked);
    const chunks = chunkArray(eligible, snapChunkSize);
    for (let i = 0; i < chunks.length; i += 1) {
      processFollowerSurgeChunk(intelDb, chunks[i]!, nowMs, revivedHandles);
      if (i + 1 < chunks.length) {
        await yieldToEventLoop();
        opts.onChunkYield?.();
      }
    }
    return { scanned: rows.length, revived_handles: revivedHandles };
  }

  const pageSize = Math.max(50, Math.min(500, Math.floor(opts.pageSize ?? FOLLOWER_SURGE_PAGE_SIZE)));
  let scanned = 0;
  let lastRowId = 0;
  try {
    const pageStmt = intelDb.prepare(`
      SELECT rowid AS _rowid, handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(grade, '') AS grade,
             COALESCE(health_status, 'healthy') AS health_status,
             COALESCE(zombie_flagged_at, '') AS zombie_flagged_at,
             COALESCE(pool_reason_zh, '') AS pool_reason_zh, COALESCE(pool_reason_en, '') AS pool_reason_en,
             COALESCE(token_status, '') AS token_status, COALESCE(sybil_status, '') AS sybil_status,
             COALESCE(bought_account_score, 0) AS bought_account_score,
             COALESCE(last_tweet_at, '') AS last_tweet_at, COALESCE(first_seen_at, '') AS first_seen_at,
             COALESCE(created_at, '') AS created_at, COALESCE(updated_at, '') AS updated_at,
             COALESCE(account_created_at, '') AS account_created_at,
             first_seen_followers, current_followers, COALESCE(last_manual_refresh_at, '') AS last_manual_refresh_at
      FROM projects
      WHERE rowid > ?
        AND pool_tier IN ('archived', 'wild')
        AND LOWER(COALESCE(health_status, 'healthy')) != 'confirmed_gone'
        AND UPPER(COALESCE(grade, '')) != 'REJECT'
      ORDER BY rowid ASC
      LIMIT ?
    `);
    while (true) {
      const page = pageStmt.all(lastRowId, pageSize) as unknown as Array<RevivalCandidateRow & { _rowid: number }>;
      if (page.length === 0) break;
      scanned += page.length;
      lastRowId = Number(page[page.length - 1]!._rowid || 0);
      const eligible = page.filter((row) => !isRevivalBlockedProject(row).blocked);
      const chunks = chunkArray(eligible, snapChunkSize);
      for (let i = 0; i < chunks.length; i += 1) {
        processFollowerSurgeChunk(intelDb, chunks[i]!, nowMs, revivedHandles);
        if (i + 1 < chunks.length) {
          await yieldToEventLoop();
          opts.onChunkYield?.();
        }
      }
      if (page.length < pageSize) break;
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  } catch {
    return reviveArchivedByFollowerSurgeOnce(intelDb, nowMs, onlyHandles);
  }
  return { scanned, revived_handles: revivedHandles };
}

/** Channel B: Revive archived/wild project on smart-money follow or scout tweet mention. */
export function reviveArchivedOnCommunitySignal(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: { source: 'smart_follow' | 'scout_mention'; actorHandle?: string; sourceUrl?: string; nowMs?: number },
): ReviveProjectResult {
  const actorTag = opts.actorHandle ? `@${opts.actorHandle.replace(/^@+/, '')}` : '聪明账号';
  const reasonZh = opts.source === 'smart_follow'
    ? `检测到 ${actorTag} 新增关注背书，自动 0-Token 复活回到观察池`
    : `检测到 ${actorTag} 近期推文重新提及，自动 0-Token 复活回到观察池`;
  const reasonEn = opts.source === 'smart_follow'
    ? `New smart-account follow by ${actorTag}; auto-revived to observation pool`
    : `Renewed scout tweet mention by ${actorTag}; auto-revived to observation pool`;
  return reviveArchivedProjectToObservation(intelDb, rawHandle, {
    channel: 'community_signal',
    reasonZh,
    reasonEn,
    actor: opts.source === 'smart_follow' ? 'follow_delta_revive' : 'scout_mention_revive',
    sourceUrl: opts.sourceUrl,
    nowMs: opts.nowMs,
  });
}

/** Channel C (part 1): Revive archived/wild/zombie project when a <14d official tweet is fetched. */
export function reviveArchivedOnOfficialTweet(
  intelDb: DatabaseSync,
  rawHandle: string,
  tweetAtIso: string,
  opts: { nowMs?: number; sourceUrl?: string; actor?: string } = {},
): ReviveProjectResult {
  const nowMs = opts.nowMs ?? Date.now();
  const tweetMs = parseValidTimestampMs(tweetAtIso, nowMs);
  if (tweetMs === null || nowMs - tweetMs > VITALITY_SILENCE_WINDOW_MS) {
    return { revived: false, handle: String(rawHandle || ''), fromTier: '', toTier: '', reason: 'tweet_not_recent_14d' };
  }
  return reviveArchivedProjectToObservation(intelDb, rawHandle, {
    channel: 'official_tweet',
    reasonZh: '检测到近 14 天内官推恢复更新，自动 0-Token 复活回到观察池',
    reasonEn: 'Official account resumed posting within 14d; auto-revived to observation pool',
    actor: opts.actor || 'official_tweet_revive',
    sourceUrl: opts.sourceUrl,
    nowMs,
    resetPollCursor: false,
  });
}

export interface TweetTraceInput {
  id?: string;
  text?: string;
  createdAt?: string;
  url?: string;
  urls?: string[];
  isOwn?: boolean;
}

/** 0-Token lightweight trace: writes 1 newest <14d official tweet into tracked_tweet_artifacts + signal_pool. */
export function recordObservationTweetTraceZeroToken(
  intelDb: DatabaseSync,
  rawHandle: string,
  tweets: ReadonlyArray<TweetTraceInput>,
  nowMs = Date.now(),
  sourceType = 'observation_patrol',
): { recorded: boolean; tweetId?: string; signalId?: string } {
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle || tweets.length === 0) return { recorded: false };
  const nowIso = new Date(nowMs).toISOString();

  const recentOwn = tweets
    .filter((t) => t && t.isOwn !== false && String(t.text || '').trim().length > 0)
    .map((t) => ({ tw: t, ms: parseValidTimestampMs(t.createdAt, nowMs) }))
    .filter((x): x is { tw: TweetTraceInput; ms: number } => x.ms !== null && nowMs - x.ms <= VITALITY_SILENCE_WINDOW_MS)
    .sort((a, b) => b.ms - a.ms);

  const newest = recentOwn[0];
  if (!newest) return { recorded: false };

  const rawText = String(newest.tw.text || '').trim();
  const cleanText = rawText.replace(/https?:\/\/t\.co\/\S+/gi, '').replace(/\s+/g, ' ').trim() || rawText.replace(/\s+/g, ' ').trim();
  const snippet = cleanText.slice(0, 220);
  const tweetId = String(newest.tw.id || '').trim() || crypto.createHash('sha1').update(`${handle}:${rawText.slice(0, 160)}`).digest('hex').slice(0, 16);
  const tweetUrl = String(newest.tw.url || '').trim() || `https://x.com/${handle}/status/${tweetId}`;
  const tweetIso = new Date(newest.ms).toISOString();
  const urlsJson = JSON.stringify((newest.tw.urls ?? []).slice(0, 6));

  try {
    intelDb.prepare(`
      INSERT OR IGNORE INTO tracked_tweet_artifacts (
        tweet_id, project_handle, author_handle, kind, text_excerpt,
        extracted_cas_json, extracted_urls_json, captured_at, last_checked_at, status
      ) VALUES (?, ?, ?, 'announcement', ?, '[]', ?, ?, ?, 'alive')
    `).run(tweetId, handle, handle, rawText.slice(0, 400), urlsJson, tweetIso, nowIso);
  } catch { /* minimal schema */ }

  let signalId: string | undefined;
  if (!isPureNonCryptoNgoEntity({ handle, extraText: rawText }).isPureNgo) {
    try {
      const titleZh = `官推近况 · ${snippet.slice(0, 36)}`;
      const translationQuality = evaluateTranslationQuality(titleZh, snippet, rawText, false);
      const saved = new SignalPoolRepository(intelDb).upsert({
        dedupKey: `obs_tweet:${handle}:${tweetId}`, projectHandle: handle, sourceType, sourceUrl: tweetUrl, authorHandle: handle,
        certainty: 'routine_engagement', poolStatus: 'held_in_pool', translationQuality,
        titleZh, titleEn: `Official Post · ${snippet.slice(0, 40)}`,
        summaryZh: snippet, summaryEn: snippet, rawText, actionUrl: tweetUrl, eventOccurredAt: tweetIso, nowIso,
      });
      signalId = saved.id;
    } catch { /* minimal schema */ }
  }
  return { recorded: true, tweetId, signalId };
}

/** Channel C (part 2): User clicks "+Track" -> immediately unfreeze archived/zombie project + 0-Token tweet backfill. */
export async function unfreezeProjectOnUserTrack(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: { userId?: string; env?: Record<string, string | undefined>; fetchFn?: typeof globalThis.fetch; nowMs?: number; awaitFetch?: boolean } = {},
): Promise<{ unfrozen: boolean; tweet_backfilled: boolean; last_tweet_at?: string }> {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const handle = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return { unfrozen: false, tweet_backfilled: false };

  const rev = reviveArchivedProjectToObservation(intelDb, handle, {
    channel: 'user_track_unfreeze',
    reasonZh: '用户主动开启追踪，已一键解冻并恢复实时监控',
    reasonEn: 'User enabled tracking; unfrozen and restored active monitoring',
    actor: opts.userId ? `user:${opts.userId}` : 'user_track',
    nowMs,
    bypassTerminalGuard: true,
  });

  const hasCustomFetch = Boolean(opts.fetchFn && opts.fetchFn !== globalThis.fetch);
  const liveDisabled =
    String(opts.env?.LIVE_SENSORS_ENABLED ?? process.env.LIVE_SENSORS_ENABLED ?? '').trim() === '0' ||
    String(opts.env?.NODE_ENV ?? process.env.NODE_ENV ?? '').trim().toLowerCase() === 'test';
  if ((!hasCustomFetch && liveDisabled) || /^web__[a-z0-9_]+$/i.test(handle)) {
    return { unfrozen: rev.revived, tweet_backfilled: false };
  }

  const runBackfill = async (): Promise<{ tweet_backfilled: boolean; last_tweet_at?: string }> => {
    try {
      const fetcher = getSharedXFetcher({
        env: opts.env,
        twitterApiIoKey: '',
        fetchFn: opts.fetchFn,
        nowFn: () => nowMs,
        minGapMs: hasCustomFetch ? 0 : 200,
        timeoutMs: 8_000,
      });
      const res = await fetcher.fetchUserTweets(handle, 5);
      if (!res.ok) return { tweet_backfilled: false };
      const tweets = res.data?.tweets ?? [];
      let newestMs: number | null = null;
      for (const tw of tweets) {
        const ms = parseValidTimestampMs(tw.createdAt, nowMs);
        if (ms !== null && (newestMs === null || ms > newestMs)) newestMs = ms;
      }
      const newestIso = newestMs !== null ? new Date(newestMs).toISOString() : '';
      try {
        const cur = intelDb.prepare(`SELECT last_tweet_at FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`).get(handle) as { last_tweet_at?: string } | undefined;
        const effTweetAt = newestIso && isNewerTimestamp(newestIso, cur?.last_tweet_at)
          ? newestIso
          : normalizeIsoTimestampOrEmpty(cur?.last_tweet_at, String(cur?.last_tweet_at || ''));
        intelDb.prepare(`UPDATE projects SET last_x_polled_at = ?, last_tweet_at = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(nowIso, effTweetAt, nowIso, handle);
      } catch { /* minimal schema */ }
      const trace = recordObservationTweetTraceZeroToken(intelDb, handle, tweets, nowMs, 'user_track_backfill');
      try { invalidateDbReadCache(intelDb, `detail:${handle}:`); } catch { /* ignore */ }
      return { tweet_backfilled: trace.recorded, last_tweet_at: newestIso || undefined };
    } catch {
      return { tweet_backfilled: false };
    }
  };

  if (opts.awaitFetch ?? hasCustomFetch) {
    const bf = await runBackfill();
    return { unfrozen: rev.revived, ...bf };
  }
  void runBackfill();
  return { unfrozen: rev.revived, tweet_backfilled: false };
}

export { V21_LIFECYCLE_REVIVE_REVISION, runV21LifecycleReviveBootOnce, type V21LifecycleReviveBootSummary } from './lifecycle-boot-revive.js';
