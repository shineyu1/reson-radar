/**
 * Free Keyless `fxtwitter` Profile Hydrator, Live Pulse Refresh & Signal Score Backfill (`< 345L`).
 * Never uses paid keys (`twitterApiIoKey: ''`), safe bounded concurrency,
 * and strict non-destructive updates on `intel.db.projects`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '@reson/db';
import { recordProjectBioDiffIfChanged, type RecordProjectBioDiffResult } from './bio-diff-tracker.js';
import { evaluateSybilFollowerSurge, type FollowerBioSampleItem, type SybilSurgeResult } from './sybil-surge-detector.js';
import { errResult, mapConcurrent, normHandle, type ToolResult } from './types.js';
import { XFetcher, type XUserProfile } from './x-fetcher.js';

export interface HydrateProfilesOptions { xFetcher?: XFetcher; limit?: number; concurrency?: number; nowFn?: () => number; pageSize?: number; onChunkYield?: () => void; }
export interface HydrateProfilesResult { checked: number; updated: number; avatarsFilled: number; followersFilled: number; failed: number; skippedTest?: boolean; }
export interface RefreshFollowerPulseResult { checked: number; updated: number; failed: number; skippedTest?: boolean; }
export interface RefreshSinglePulseOptions { xFetcher?: XFetcher; nowMs?: number; cooldownMs?: number; }
export interface RefreshSinglePulseResult {
  refreshed: boolean; handle: string; cooldownRemainingSec?: number; skippedTest?: boolean; error?: string;
  followers?: number; followers24hDelta?: number; followers24hPct?: number; sybil?: SybilSurgeResult; bioDiff?: RecordProjectBioDiffResult;
}

interface MissingProfileRow { handle: string; avatar_url: string; current_followers: number | null; first_seen_followers: number | null; account_created_at: string; }
interface ActivePulseRow { handle: string; avatar_url: string; current_followers: number | null; first_seen_followers: number | null; first_seen_at: string; }

const PLACEHOLDER_HANDLE_RE = /(?:_official_handle|_handle|_placeholder|^unknown_project)/i;
const toPosInt = (v: unknown): number => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
const isInvalidHandle = (h: string): boolean => h.length > 15 || PLACEHOLDER_HANDLE_RE.test(h);
const makeFreeFetcher = (xFetcher?: XFetcher): XFetcher => xFetcher || new XFetcher({ twitterApiIoKey: '', minGapMs: 120, timeoutMs: 10_000 });
const tableExists = (db: DatabaseSync, name: string): boolean => Boolean(db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name));
const getProjectCols = (db: DatabaseSync): Set<string> =>
  new Set((db.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));

export function upgradeTwitterAvatarUrl(url: string): string {
  const clean = String(url || '').trim();
  return !clean || !/^https:\/\//i.test(clean) ? '' : clean.replace('_normal.', '_200x200.');
}

async function fetchFreeProfile(fetcher: XFetcher, handle: string): Promise<ToolResult<{ profile?: XUserProfile } & Partial<XUserProfile>>> {
  const f = fetcher as unknown as { fetchProfile?: (h: string) => Promise<ToolResult<{ profile?: XUserProfile } & Partial<XUserProfile>>>; getProfile?: (h: string) => Promise<ToolResult<{ profile?: XUserProfile } & Partial<XUserProfile>>> };
  if (typeof f.fetchProfile === 'function') return f.fetchProfile(handle);
  if (typeof f.getProfile === 'function') return f.getProfile(handle);
  return errResult('NO_FETCH_METHOD', 'XFetcher missing fetchProfile');
}

function computePulse24h(intelDb: DatabaseSync, hasSnapshots: boolean, row: ActivePulseRow, followers: number, nowMs: number): { delta24h: number; pct24h: number } {
  const prevFirst = Number(row.first_seen_followers || 0);
  const prevCurrent = Number(row.current_followers || 0);
  const snap = hasSnapshots
    ? (intelDb.prepare(
        `SELECT followers FROM follower_snapshots
         WHERE LOWER(project_handle) = LOWER(?) AND followers > 0 AND captured_at BETWEEN ? AND ?
         ORDER BY ABS(CAST(strftime('%s', captured_at) AS INTEGER) - ?) ASC LIMIT 1`
      ).get(row.handle, new Date(nowMs - 30 * 3600_000).toISOString(), new Date(nowMs - 18 * 3600_000).toISOString(), Math.floor((nowMs - 24 * 3600_000) / 1000)) as { followers?: number } | undefined)
    : undefined;
  const firstSeenMs = row.first_seen_at ? Date.parse(row.first_seen_at) : NaN;
  const baseline24h = Number(snap?.followers || 0) > 0
    ? Number(snap!.followers)
    : Number.isFinite(firstSeenMs) && nowMs - firstSeenMs <= 48 * 3600_000 && prevFirst > 0
      ? prevFirst : prevCurrent > 0 ? prevCurrent : prevFirst > 0 ? prevFirst : followers;
  const delta24h = followers - baseline24h;
  const pct24h = baseline24h > 0 ? Math.round(((delta24h / baseline24h) * 100) * 10) / 10 : 0;
  return { delta24h, pct24h };
}

export async function hydrateMissingProjectProfiles(intelDb: DatabaseSync, opts: HydrateProfilesOptions = {}): Promise<HydrateProfilesResult> {
  if (process.env.NODE_ENV === 'test' && !opts.xFetcher) {
    return { checked: 0, updated: 0, avatarsFilled: 0, followersFilled: 0, failed: 0, skippedTest: true };
  }
  const limit = Math.max(1, Math.min(1000, Number(opts.limit ?? 30) || 30));
  const concurrency = Math.max(1, Math.min(16, Number(opts.concurrency ?? 4) || 4));
  const nowFn = opts.nowFn || Date.now;
  const xFetcher = makeFreeFetcher(opts.xFetcher);

  const rows = intelDb.prepare(
    `SELECT handle, COALESCE(avatar_url, '') AS avatar_url, current_followers, first_seen_followers, COALESCE(account_created_at, '') AS account_created_at
     FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation')
       AND (COALESCE(avatar_url, '') = '' OR COALESCE(current_followers, 0) <= 0 OR COALESCE(account_created_at, '') = '')
     ORDER BY CASE pool_tier WHEN 'featured' THEN 0 WHEN 'tracked' THEN 1 ELSE 2 END, first_seen_at DESC LIMIT ?`
  ).all(limit) as unknown as MissingProfileRow[];

  const updateStmt = intelDb.prepare(
    `UPDATE projects SET avatar_url = CASE WHEN ? != '' THEN ? ELSE avatar_url END,
       current_followers = CASE WHEN ? > 0 THEN ? ELSE current_followers END,
       first_seen_followers = CASE WHEN COALESCE(first_seen_followers, 0) <= 0 AND ? > 0 THEN ? ELSE first_seen_followers END,
       account_created_at = CASE WHEN COALESCE(account_created_at, '') = '' AND ? != '' THEN ? ELSE account_created_at END,
       updated_at = ? WHERE handle = ?`
  );

  let updated = 0, avatarsFilled = 0, followersFilled = 0, failed = 0;
  await mapConcurrent(rows, concurrency, async (row) => {
    try {
      if (isInvalidHandle(row.handle)) { failed++; return; }
      const res = await fetchFreeProfile(xFetcher, row.handle);
      if (!res?.ok || !res.data) { failed++; return; }
      const p = (res.data.profile ?? res.data) as Partial<XUserProfile>;
      const avatar = upgradeTwitterAvatarUrl(String(p.avatarUrl || p.rawAvatarUrl || ''));
      const followers = toPosInt(p.followers);
      const createdAt = String(p.createdAt || '').trim();
      const prevFirst = Number(row.first_seen_followers || 0);
      if (prevFirst >= 5000 && followers > 0 && followers < prevFirst * 0.2) { failed++; return; }
      const fillAvatar = !row.avatar_url && avatar !== '';
      const fillFollowers = Number(row.current_followers || 0) <= 0 && followers > 0;
      const fillFirstSeen = prevFirst <= 0 && followers > 0;
      const fillCreatedAt = !row.account_created_at && createdAt !== '';
      if (!avatar && followers <= 0 && !fillCreatedAt) { failed++; return; }
      const nowIso = new Date(nowFn()).toISOString();
      updateStmt.run(avatar, avatar, followers, followers, followers, followers, createdAt, createdAt, nowIso, row.handle);
      if (fillAvatar || fillFollowers || fillFirstSeen || fillCreatedAt || avatar || followers > 0) updated++;
      if (fillAvatar) avatarsFilled++;
      if (fillFollowers) followersFilled++;
      await new Promise<void>((r) => setImmediate(r));
    } catch { failed++; }
  });
  return { checked: rows.length, updated, avatarsFilled, followersFilled, failed };
}

const ensuredSnapshotIndexDbs = new WeakSet<DatabaseSync>();
function ensureFollowerSnapshotsLowerIndex(db: DatabaseSync): void {
  if (ensuredSnapshotIndexDbs.has(db)) return;
  try {
    db.exec(`CREATE INDEX IF NOT EXISTS idx_follower_snapshots_lower_project ON follower_snapshots(LOWER(project_handle), captured_at DESC)`);
  } catch { /* minimal schema or read-only */ }
  ensuredSnapshotIndexDbs.add(db);
}

const yieldImmediate = (): Promise<void> => new Promise((r) => setImmediate(r));

async function selectActivePulseCandidatesChunked(
  intelDb: DatabaseSync,
  limit: number,
  hasEdges: boolean,
  hasSnapshots: boolean,
  pageSize = 150,
  onChunkYield?: () => void,
): Promise<ActivePulseRow[]> {
  type RankedCandidate = ActivePulseRow & { edgeBoost: number; tierRank: number; lastSnap: string };
  const safePageSize = Math.max(40, Math.min(400, Math.floor(pageSize)));
  const top: RankedCandidate[] = [];
  let lastRowId = 0;
  const pageStmt = intelDb.prepare(
    `SELECT rowid AS _rowid, handle, COALESCE(avatar_url, '') AS avatar_url,
            current_followers, first_seen_followers, COALESCE(first_seen_at, '') AS first_seen_at,
            pool_tier, COALESCE(updated_at, '') AS updated_at
     FROM projects
     WHERE rowid > ? AND pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) != 'REJECT'
     ORDER BY rowid ASC
     LIMIT ?`,
  );

  while (true) {
    const page = pageStmt.all(lastRowId, safePageSize) as unknown as Array<
      ActivePulseRow & { _rowid: number; pool_tier: string; updated_at: string }
    >;
    if (page.length === 0) break;
    lastRowId = Number(page[page.length - 1]!._rowid || 0);

    const handlesLower = Array.from(new Set(page.map((r) => r.handle.toLowerCase()).filter(Boolean)));
    const ph = handlesLower.map(() => '?').join(',');
    const edgeMaxMap = new Map<string, number>();
    if (hasEdges && handlesLower.length > 0) {
      try {
        for (const r of intelDb.prepare(
          `SELECT LOWER(target_handle) AS h, MAX(target_followers_at_seen) AS max_f
           FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) GROUP BY LOWER(target_handle)`,
        ).all(...handlesLower) as Array<{ h?: string; max_f?: number | null }>) {
          if (r.h) edgeMaxMap.set(r.h, Number(r.max_f || 0));
        }
      } catch { /* minimal schema */ }
    }
    const snapMaxMap = new Map<string, string>();
    if (hasSnapshots && handlesLower.length > 0) {
      try {
        for (const r of intelDb.prepare(
          `SELECT LOWER(project_handle) AS h, MAX(captured_at) AS max_at
           FROM follower_snapshots WHERE LOWER(project_handle) IN (${ph}) GROUP BY LOWER(project_handle)`,
        ).all(...handlesLower) as Array<{ h?: string; max_at?: string | null }>) {
          if (r.h && r.max_at !== null && r.max_at !== undefined) snapMaxMap.set(r.h, String(r.max_at));
        }
      } catch { /* minimal schema */ }
    }

    for (const r of page) {
      const hLow = r.handle.toLowerCase();
      const edgeMax = hasEdges ? (edgeMaxMap.get(hLow) ?? 0) : 0;
      const edgeBoost = hasEdges && edgeMax > Number(r.current_followers || 0) ? 0 : 1;
      const tierRank = r.pool_tier === 'featured' ? 0 : r.pool_tier === 'tracked' ? 1 : 2;
      const snapAt = hasSnapshots ? snapMaxMap.get(hLow) : undefined;
      const lastSnap = snapAt !== undefined ? snapAt : (r.updated_at || '');
      top.push({
        handle: r.handle,
        avatar_url: r.avatar_url,
        current_followers: r.current_followers,
        first_seen_followers: r.first_seen_followers,
        first_seen_at: r.first_seen_at,
        edgeBoost,
        tierRank,
        lastSnap,
      });
    }
    top.sort((a, b) =>
      (a.edgeBoost - b.edgeBoost) ||
      (a.tierRank - b.tierRank) ||
      (a.lastSnap < b.lastSnap ? -1 : a.lastSnap > b.lastSnap ? 1 : 0),
    );
    if (top.length > limit) top.length = limit;

    if (page.length < safePageSize) break;
    await yieldImmediate();
    onChunkYield?.();
  }

  return top.map(({ handle, avatar_url, current_followers, first_seen_followers, first_seen_at }) => ({
    handle, avatar_url, current_followers, first_seen_followers, first_seen_at,
  }));
}

export async function refreshActiveProjectFollowerPulse(intelDb: DatabaseSync, opts: HydrateProfilesOptions = {}): Promise<RefreshFollowerPulseResult> {
  if (process.env.NODE_ENV === 'test' && !opts.xFetcher) return { checked: 0, updated: 0, failed: 0, skippedTest: true };
  const limit = Math.max(1, Math.min(1000, Number(opts.limit ?? 25) || 25));
  const concurrency = Math.max(1, Math.min(16, Number(opts.concurrency ?? 4) || 4));
  const nowFn = opts.nowFn || Date.now;
  const xFetcher = makeFreeFetcher(opts.xFetcher);
  const hasSnapshots = tableExists(intelDb, 'follower_snapshots');
  if (hasSnapshots) ensureFollowerSnapshotsLowerIndex(intelDb);
  const hasEdges = tableExists(intelDb, 'endorsement_edges');

  const rows = await selectActivePulseCandidatesChunked(
    intelDb, limit, hasEdges, hasSnapshots, opts.pageSize ?? 150, opts.onChunkYield,
  );

  const insSnapStmt = hasSnapshots ? intelDb.prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, ?, ?, ?)`) : null;
  const updateStmt = intelDb.prepare(
    `UPDATE projects SET current_followers = ?, first_seen_followers = CASE WHEN COALESCE(first_seen_followers, 0) <= 0 THEN ? ELSE first_seen_followers END,
       followers_24h_delta = ?, followers_24h_pct = ?, avatar_url = CASE WHEN COALESCE(avatar_url, '') = '' AND ? != '' THEN ? ELSE avatar_url END,
       updated_at = ? WHERE handle = ?`
  );

  let updated = 0, failed = 0;
  await mapConcurrent(rows, concurrency, async (row) => {
    try {
      if (isInvalidHandle(row.handle)) { failed++; return; }
      const res = await fetchFreeProfile(xFetcher, row.handle);
      if (!res?.ok || !res.data) { failed++; return; }
      const p = (res.data.profile ?? res.data) as Partial<XUserProfile>;
      const followers = toPosInt(p.followers);
      if (followers <= 0) { failed++; return; }
      const prevRef = Math.max(Number(row.first_seen_followers || 0), Number(row.current_followers || 0));
      if (prevRef >= 5000 && followers < prevRef * 0.2) { failed++; return; }
      const avatar = upgradeTwitterAvatarUrl(String(p.avatarUrl || p.rawAvatarUrl || ''));
      const nowMs = nowFn(), nowIso = new Date(nowMs).toISOString();
      const { delta24h, pct24h } = computePulse24h(intelDb, hasSnapshots, row, followers, nowMs);
      updateStmt.run(followers, followers, delta24h, pct24h, avatar, avatar, nowIso, row.handle);
      insSnapStmt?.run(row.handle, followers, toPosInt(p.following), toPosInt(p.tweetsCount), nowIso);
      if (p.bio) recordProjectBioDiffIfChanged(intelDb, { handle: row.handle, nextBio: p.bio, nextWebsite: p.website || undefined, nowIso });
      updated++;
      await yieldImmediate();
    } catch { failed++; }
  });
  return { checked: rows.length, updated, failed };
}

export async function refreshSingleProjectLivePulse(
  intelDb: DatabaseSync,
  handle: string,
  opts: RefreshSinglePulseOptions = {}
): Promise<RefreshSinglePulseResult> {
  const clean = normHandle(handle);
  if (!clean || isInvalidHandle(clean)) return { refreshed: false, handle: clean, error: 'INVALID_HANDLE' };

  const cols = getProjectCols(intelDb);
  const hasManualCol = cols.has('last_manual_refresh_at');
  const hasSybilCols = cols.has('sybil_status') && cols.has('sybil_confidence') && cols.has('sybil_reason_zh');
  const row = intelDb.prepare(
    `SELECT handle, COALESCE(avatar_url, '') AS avatar_url, current_followers, first_seen_followers,
            COALESCE(first_seen_at, '') AS first_seen_at${hasManualCol ? `, COALESCE(last_manual_refresh_at, '') AS last_manual_refresh_at` : ''}
     FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`
  ).get(clean) as (ActivePulseRow & { last_manual_refresh_at?: string }) | undefined;
  if (!row) return { refreshed: false, handle: clean, error: 'PROJECT_NOT_FOUND' };

  const nowMs = opts.nowMs ?? Date.now();
  const cooldownMs = Math.max(0, Number(opts.cooldownMs ?? 180_000));
  const lastManualMs = row.last_manual_refresh_at ? Date.parse(row.last_manual_refresh_at) : NaN;
  if (cooldownMs > 0 && Number.isFinite(lastManualMs) && nowMs - lastManualMs < cooldownMs) {
    return { refreshed: false, handle: row.handle, cooldownRemainingSec: Math.ceil((cooldownMs - (nowMs - lastManualMs)) / 1000) };
  }
  if (process.env.NODE_ENV === 'test' && !opts.xFetcher) return { refreshed: false, handle: row.handle, skippedTest: true };

  const xFetcher = makeFreeFetcher(opts.xFetcher);
  const res = await fetchFreeProfile(xFetcher, row.handle);
  if (!res?.ok || !res.data) return { refreshed: false, handle: row.handle, error: res?.error || 'PROFILE_FETCH_FAILED' };

  const p = (res.data.profile ?? res.data) as Partial<XUserProfile>;
  const followers = toPosInt(p.followers);
  if (followers <= 0) return { refreshed: false, handle: row.handle, error: 'EMPTY_FOLLOWERS' };
  const prevRef = Math.max(Number(row.first_seen_followers || 0), Number(row.current_followers || 0));
  if (prevRef >= 5000 && followers < prevRef * 0.2) return { refreshed: false, handle: row.handle, error: 'FOLLOWER_MISMATCH_GUARD' };

  const hasSnapshots = tableExists(intelDb, 'follower_snapshots');
  const hasEdges = tableExists(intelDb, 'endorsement_edges');
  const nowIso = new Date(nowMs).toISOString();
  const avatar = upgradeTwitterAvatarUrl(String(p.avatarUrl || p.rawAvatarUrl || ''));
  const { delta24h, pct24h } = computePulse24h(intelDb, hasSnapshots, row, followers, nowMs);

  let followerBiosSample: FollowerBioSampleItem[] = [];
  let botRatio: number | null = null;
  try {
    const fRes = typeof xFetcher.fetchFollowers === 'function' ? await xFetcher.fetchFollowers(row.handle, 30) : null;
    if (fRes?.ok && fRes.data) {
      followerBiosSample = (Array.isArray(fRes.data.users) ? fRes.data.users : []).map((u) => ({
        handle: u.handle, bio: u.bio, followers: u.followers, following: u.following, hasAvatar: Boolean(u.avatarUrl || u.rawAvatarUrl),
      }));
      if (fRes.data.botEvaluation && Number.isFinite(Number(fRes.data.botEvaluation.botRatio))) botRatio = Number(fRes.data.botEvaluation.botRatio);
    }
  } catch { /* best-effort follower sample */ }

  const smartRow = hasEdges
    ? (intelDb.prepare(`SELECT COUNT(DISTINCT entity_handle) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) = LOWER(?)`).get(row.handle) as { cnt?: number } | undefined)
    : undefined;
  const sybil = evaluateSybilFollowerSurge({
    followersFirstSeen: Number(row.first_seen_followers || 0) || followers,
    followersNow: followers, followers24hDelta: delta24h, followers24hPct: pct24h,
    smartEndorserCount: Number(smartRow?.cnt ?? 0), botRatio, followerBiosSample,
  });

  intelDb.prepare(
    `UPDATE projects SET current_followers = ?, first_seen_followers = CASE WHEN COALESCE(first_seen_followers, 0) <= 0 THEN ? ELSE first_seen_followers END,
       followers_24h_delta = ?, followers_24h_pct = ?, avatar_url = CASE WHEN COALESCE(avatar_url, '') = '' AND ? != '' THEN ? ELSE avatar_url END,
       updated_at = ? WHERE handle = ?`
  ).run(followers, followers, delta24h, pct24h, avatar, avatar, nowIso, row.handle);

  if (hasManualCol) intelDb.prepare(`UPDATE projects SET last_manual_refresh_at = ? WHERE handle = ?`).run(nowIso, row.handle);
  if (hasSybilCols) intelDb.prepare(`UPDATE projects SET sybil_status = ?, sybil_confidence = ?, sybil_reason_zh = ? WHERE handle = ?`).run(sybil.sybilStatus, sybil.sybilConfidence, sybil.sybilReasonZh, row.handle);
  if (hasSnapshots) intelDb.prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, ?, ?, ?)`).run(row.handle, followers, toPosInt(p.following), toPosInt(p.tweetsCount), nowIso);

  const bioDiff = recordProjectBioDiffIfChanged(intelDb, { handle: row.handle, nextBio: String(p.bio || ''), nextWebsite: p.website || undefined, nowIso });
  return { refreshed: true, handle: row.handle, followers, followers24hDelta: delta24h, followers24hPct: pct24h, sybil, bioDiff };
}

const GRADE_BASE_SCORE: Readonly<Record<string, number>> = { S: 86, A: 76, B: 66, C: 54 };

export function backfillZeroSignalScores(intelDb: DatabaseSync): { updated: number } {
  const rows = intelDb.prepare(`SELECT handle, grade FROM projects WHERE pool_tier IN ('featured', 'tracked') AND COALESCE(signal_score, 0) <= 0`).all() as Array<{ handle: string; grade: string }>;
  if (rows.length === 0) return { updated: 0 };
  const targetHandles = Array.from(new Set(rows.map((r) => String(r.handle || '').toLowerCase()).filter(Boolean)));
  const smartCounts = new Map<string, number>();
  const upcomingHandles = new Set<string>();
  const batchSize = 100;
  for (let i = 0; i < targetHandles.length; i += batchSize) {
    const slice = targetHandles.slice(i, i + batchSize);
    const ph = slice.map(() => '?').join(',');
    try {
      for (const r of intelDb.prepare(
        `SELECT LOWER(target_handle) AS h, COUNT(DISTINCT entity_handle) AS cnt
         FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) GROUP BY LOWER(target_handle)`,
      ).all(...slice) as Array<{ h: string; cnt: number }>) {
        smartCounts.set(String(r.h || ''), Number(r.cnt || 0));
      }
    } catch { /* minimal schema */ }
    try {
      for (const r of intelDb.prepare(
        `SELECT DISTINCT LOWER(project_handle) AS h FROM project_milestones
         WHERE LOWER(project_handle) IN (${ph}) AND status IN ('upcoming', 'live', 'ongoing')`,
      ).all(...slice) as Array<{ h: string }>) {
        upcomingHandles.add(String(r.h || ''));
      }
    } catch { /* minimal schema */ }
  }
  const updateStmt = intelDb.prepare(`UPDATE projects SET signal_score = ? WHERE handle = ?`);
  let updated = 0;
  withTransaction(intelDb, () => {
    for (const row of rows) {
      const key = String(row.handle || '').toLowerCase();
      const base = GRADE_BASE_SCORE[String(row.grade || '').toUpperCase()] ?? 52;
      const rawScore = base + Math.min(10, (smartCounts.get(key) ?? 0) * 1.5) + (upcomingHandles.has(key) ? 3 : 0);
      updateStmt.run(Math.min(98, Math.round(rawScore * 10) / 10), row.handle);
      updated++;
    }
  });
  return { updated };
}
