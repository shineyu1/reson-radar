/**
 * Reson V2.1 — Launchpad 3-Column Board Aggregator SSOT (`<= 340L`).
 * Fuses active `meme_launchpad` projects (`featured + tracked + observation`, excluding personal
 * commentary/KOL/garbage accounts) with the 69-venue `LAUNCHPAD_WATCHLIST` (deduped by handle)
 * into strictly MECE 3 columns: `mature_live` | `upcoming_launch` | `newly_discovered`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  LAUNCHPAD_CHAINS,
  LAUNCHPAD_WATCHLIST,
  classifyProjectSector,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isThirdPartyLaunchpadHostUrl,
  isZeroAiPlaceholderSummary,
  normalizeIndependentLaunchpadFlag,
  resolveLaunchpadBoardColumn,
  resolveProjectLaunchStage,
  type LaunchpadBoardColumn,
  type LaunchpadWatchlistEntry,
  type ProjectLaunchStage,
} from '@reson/core';
import { UserProjectStateRepository, type UserProjectStateRecord } from '@reson/db';
import { resolveLaunchpadAvatarUrl, type LaunchpadModeEventRecord } from '../launchpad-radar/index.js';
import type { CalendarMilestoneLike } from './calendar-utils.js';
import { resolveDisplaySignalScore } from './copy-hygiene.js';
import { normalizeCanonicalChain, resolveProjectCanonicalChain, selectNextMilestoneForProject } from './project-detail-helpers.js';
import { evaluateProjectInboxState, loadBatchProjectCatalystContext, resolveProjectLatestCatalystMs } from './project-inbox-policy.js';
import { evaluateProjectPlayingNow, loadPlayingNowMetricsMapCached } from './project-playing-now.js';
import type { ProjectRow } from './project-types.js';
import { safeJsonParse } from './tracking-export.js';

export interface LaunchpadBoardModeEventDto {
  mode_name: string; summary_zh: string; event_stage: string; published_at: string; source_url: string;
}

export interface LaunchpadBoardCardDto {
  handle: string; name: string; avatar_url: string; ecosystem: string; grade: string; score: number;
  one_liner_zh: string; followers: number; smart_followers_count: number; first_seen_at: string;
  launch_stage: ProjectLaunchStage; launchpad_bucket: LaunchpadBoardColumn; playing_now_score: number;
  next_milestone: unknown | null; latest_mode_event: LaunchpadBoardModeEventDto | null;
  website: string; is_tracked: boolean; is_unread: boolean;
}

export interface LaunchpadBoardChainFacet { slug: string; label: string; count: number; }

export interface LaunchpadBoardResponse {
  columns: { mature_live: LaunchpadBoardCardDto[]; upcoming_launch: LaunchpadBoardCardDto[]; newly_discovered: LaunchpadBoardCardDto[] };
  counts: { mature_live: number; upcoming_launch: number; newly_discovered: number; total: number };
  chain_facets: LaunchpadBoardChainFacet[];
  updated_at: string;
}

export interface LaunchpadBoardQuery {
  chain?: string; q?: string; unreadOnly?: boolean; limitPerCol?: number; userId?: string | null; nowMs?: number;
}

const HARD_GARBAGE_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam|空号个人账号/i;
const CHAIN_LABEL_MAP = new Map<string, string>(LAUNCHPAD_CHAINS.map((c) => [c.slug, c.label]));

const GRADE_RANK: Record<string, number> = { S: 0, A: 1, B: 2, PENDING: 3, C: 4 };
const gradeRank = (g: string): number => GRADE_RANK[String(g || '').toUpperCase()] ?? 5;

function toModeEventDto(ev: LaunchpadModeEventRecord | null | undefined): LaunchpadBoardModeEventDto | null {
  if (!ev) return null;
  return { mode_name: ev.mode_name || '', summary_zh: ev.summary_zh || '', event_stage: ev.event_stage || 'live', published_at: ev.published_at || ev.detected_at || '', source_url: ev.source_url || '' };
}

function normalizeBoardChainSlug(raw: string): string {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean || clean === 'all') return 'all';
  if (clean === 'bnb' || clean === 'bnb-chain' || clean === 'bnb_chain') return 'bsc';
  if (clean === 'eth') return 'ethereum';
  if (clean === 'sol') return 'solana';
  if (clean === 'arb') return 'arbitrum';
  if (clean === 'x-layer') return 'xlayer';
  if (clean === 'rise-chain' || clean === 'risechain') return 'rise';
  const canon = normalizeCanonicalChain(clean, clean);
  return canon?.slug || clean;
}

function resolveChainDisplayLabel(slug: string): string {
  if (CHAIN_LABEL_MAP.has(slug)) return CHAIN_LABEL_MAP.get(slug)!;
  const canon = normalizeCanonicalChain(slug, slug);
  if (canon?.name) return canon.name;
  return slug ? slug.charAt(0).toUpperCase() + slug.slice(1) : 'Multi';
}

function loadRecentSignalsTextByHandle(intelDb: DatabaseSync, cutoff7dIso: string): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const rows = intelDb
      .prepare(
        `SELECT LOWER(project_handle) AS h, title_zh, summary_zh
         FROM signal_pool
         WHERE pool_status != 'dismissed' AND event_occurred_at >= ?
         ORDER BY event_occurred_at DESC LIMIT 400`,
      )
      .all(cutoff7dIso) as Array<{ h?: string; title_zh?: string; summary_zh?: string }>;
    for (const r of rows) {
      if (!r.h) continue;
      const prev = out.get(r.h) || '';
      if (prev.length < 300) {
        out.set(r.h, `${prev} ${r.title_zh || ''} ${r.summary_zh || ''}`.trim());
      }
    }
  } catch { /* optional table */ }
  return out;
}

function loadSmartFollowersCountMap(intelDb: DatabaseSync): Map<string, number> {
  const out = new Map<string, number>();
  try {
    const rows = intelDb
      .prepare(`SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS cnt FROM endorsement_edges GROUP BY LOWER(target_handle)`)
      .all() as Array<{ h?: string; cnt?: number }>;
    for (const r of rows) if (r.h) out.set(r.h, Number(r.cnt || 0));
  } catch { /* optional table */ }
  return out;
}

function loadWatchStatesReadOnly(intelDb: DatabaseSync): Map<string, { avatar_url: string; updated_at: string }> {
  const out = new Map<string, { avatar_url: string; updated_at: string }>();
  try {
    for (const r of intelDb.prepare(`SELECT launchpad_id, COALESCE(avatar_url, '') AS avatar_url, COALESCE(updated_at, '') AS updated_at FROM launchpad_watch_states`).all() as Array<{ launchpad_id?: string; avatar_url?: string; updated_at?: string }>) {
      if (r.launchpad_id) out.set(r.launchpad_id, { avatar_url: r.avatar_url || '', updated_at: r.updated_at || '' });
    }
  } catch { /* optional table */ }
  return out;
}

function loadLatestModeEventsReadOnly(intelDb: DatabaseSync): Map<string, LaunchpadModeEventRecord> {
  const out = new Map<string, LaunchpadModeEventRecord>();
  try {
    for (const r of intelDb.prepare(`SELECT * FROM launchpad_mode_events ORDER BY COALESCE(NULLIF(published_at, ''), detected_at) DESC LIMIT 400`).all() as unknown as LaunchpadModeEventRecord[]) {
      if (r.launchpad_id && !out.has(r.launchpad_id)) out.set(r.launchpad_id, r);
    }
  } catch { /* optional table */ }
  return out;
}

function loadProjectMetaReadOnly(
  intelDb: DatabaseSync,
  handles: string[],
): Map<string, { avatar_url: string; followers: number; one_liner_zh: string; first_seen_at: string }> {
  const out = new Map<string, { avatar_url: string; followers: number; one_liner_zh: string; first_seen_at: string }>();
  const clean = Array.from(new Set(handles.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)));
  if (clean.length === 0) return out;
  try {
    const ph = clean.map(() => '?').join(',');
    for (const r of intelDb.prepare(`SELECT LOWER(handle) AS h, COALESCE(avatar_url, '') AS a, MAX(COALESCE(current_followers, 0), COALESCE(first_seen_followers, 0)) AS f, COALESCE(one_liner_zh, '') AS ol, COALESCE(first_seen_at, '') AS fs FROM projects WHERE LOWER(handle) IN (${ph})`).all(...clean) as Array<{ h?: string; a?: string; f?: number; ol?: string; fs?: string }>) {
      if (r.h) out.set(r.h, { avatar_url: r.a || '', followers: Math.max(0, Number(r.f || 0)), one_liner_zh: String(r.ol || '').trim(), first_seen_at: String(r.fs || '').trim() });
    }
  } catch { /* optional table */ }
  return out;
}

export function buildLaunchpadBoard(
  appDb: DatabaseSync | null,
  intelDb: DatabaseSync,
  query: LaunchpadBoardQuery = {},
): LaunchpadBoardResponse {
  const nowMs = query.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cutoff7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const chainFilter = normalizeBoardChainSlug(query.chain || 'all');
  const qLower = String(query.q || '').trim().toLowerCase();
  const unreadOnly = Boolean(query.unreadOnly);
  const limitPerCol = Math.max(1, Math.min(200, Math.floor(query.limitPerCol ?? 60)));

  const watchStates = loadWatchStatesReadOnly(intelDb);
  const latestModeByLpId = loadLatestModeEventsReadOnly(intelDb);
  const playingNowMap = loadPlayingNowMetricsMapCached(intelDb, nowMs);
  const catalystCtx = loadBatchProjectCatalystContext(intelDb, nowMs);
  const recentSignalsMap = loadRecentSignalsTextByHandle(intelDb, cutoff7dIso);
  const smartCountMap = loadSmartFollowersCountMap(intelDb);

  const userStateMap = new Map<string, UserProjectStateRecord>();
  if (appDb && query.userId) {
    try {
      for (const s of new UserProjectStateRepository(appDb).listByUser(query.userId)) {
        userStateMap.set(s.projectHandle.toLowerCase(), s);
      }
    } catch { /* optional appDb */ }
  }

  const msByHandle = new Map<string, CalendarMilestoneLike[]>();
  try {
    const msRows = intelDb
      .prepare(`SELECT * FROM project_milestones WHERE status != 'ended'`)
      .all() as unknown as Array<CalendarMilestoneLike & { project_handle: string }>;
    for (const m of msRows) {
      const h = String(m.project_handle || '').toLowerCase();
      if (!h) continue;
      const list = msByHandle.get(h) ?? [];
      list.push(m);
      msByHandle.set(h, list);
    }
  } catch { /* optional table */ }

  const watchlistByHandle = new Map<string, LaunchpadWatchlistEntry>();
  for (const lp of LAUNCHPAD_WATCHLIST) {
    const h = String(lp.x_handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (h) watchlistByHandle.set(h, lp);
  }

  const cardByHandle = new Map<string, { card: LaunchpadBoardCardDto; createdAt: string; chains: string[] }>();

  // 1. Active `meme_launchpad` projects (`featured + tracked + observation`, excluding personal/garbage)
  let projRows: ProjectRow[] = [];
  try {
    projRows = intelDb
      .prepare(
        `SELECT * FROM projects
         WHERE LOWER(COALESCE(pool_tier, '')) IN ('featured', 'tracked', 'observation')
           AND UPPER(COALESCE(grade, '')) != 'REJECT'
         ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) DESC
         LIMIT 2000`,
      )
      .all() as unknown as ProjectRow[];
  } catch {
    projRows = [];
  }

  for (const row of projRows) {
    const handle = String(row.handle || '').trim();
    const hLow = handle.toLowerCase();
    if (!hLow) continue;

    if (String(row.sybil_status || '').trim().toLowerCase() === 'suspected_farm') continue;
    if (isNonProtocolEntityKind(row.entity_kind)) continue;
    if (normalizeIndependentLaunchpadFlag(row.is_independent_launchpad) === 0) continue;
    if (HARD_GARBAGE_RE.test(`${row.pool_reason_zh || ''} ${row.risk_note_zh || ''}`)) continue;
    if (isPersonalOrNonPlayableAccount(row) || isThirdPartyLaunchpadHostUrl(handle, row.website_url)) continue;

    const wl = watchlistByHandle.get(hLow) ?? null;
    if (!wl && isZeroAiPlaceholderSummary(row.one_liner_zh)) continue;
    const sector = classifyProjectSector(row);
    if (sector !== 'meme_launchpad' && !wl) continue;

    const milestones = msByHandle.get(hLow) ?? [];
    const nextMs = selectNextMilestoneForProject(milestones as Array<CalendarMilestoneLike & Record<string, unknown>>, nowMs);
    const launchStage = resolveProjectLaunchStage({ ...row, milestones: milestones as Array<Record<string, unknown>> });
    const recentText = recentSignalsMap.get(hLow) || '';
    const bucket = resolveLaunchpadBoardColumn({
      ...row,
      launch_stage: launchStage,
      in_watchlist: Boolean(wl),
      has_upcoming_milestone: Boolean(nextMs),
      recent_activity_text: recentText,
    });

    const chainInfo = resolveProjectCanonicalChain(row);
    const ecoSlug = normalizeBoardChainSlug(chainInfo?.slug || row.chain_slug || wl?.chains[0] || 'multi');
    const allChains = Array.from(new Set([ecoSlug, ...(wl?.chains.map(normalizeBoardChainSlug) ?? [])].filter(Boolean)));
    const followers = Math.max(0, Number(row.current_followers ?? row.first_seen_followers ?? 0) || 0);
    const endTotal = Number(safeJsonParse<Record<string, unknown>>(row.endorsement_summary_json, {}).total || 0);
    const smartFollowers = Math.max(smartCountMap.get(hLow) ?? 0, endTotal);
    const m = playingNowMap.get(hLow);
    const pn = evaluateProjectPlayingNow({ metrics: m, poolTier: row.pool_tier, grade: row.grade, currentFollowers: followers, sybilStatus: row.sybil_status });
    const userState = userStateMap.get(hLow) ?? null;
    const inbox = evaluateProjectInboxState(userState, resolveProjectLatestCatalystMs(row, catalystCtx, nowMs), null, nowMs);
    const isTracked = userState ? ['tracking', 'participated', 'claimable', 'claimed'].includes(userState.workState) : String(row.pool_tier || '').toLowerCase() === 'tracked';
    const latestEv = wl ? toModeEventDto(latestModeByLpId.get(wl.id)) : null;
    const watchAvatar = wl ? watchStates.get(wl.id)?.avatar_url : '';

    cardByHandle.set(hLow, {
      createdAt: String(row.created_at || row.first_seen_at || ''),
      chains: allChains,
      card: {
        handle, name: String(row.display_name || wl?.name || handle).trim(),
        avatar_url: String(row.avatar_url || watchAvatar || ''), ecosystem: ecoSlug,
        grade: String(row.grade || 'B').toUpperCase(), score: resolveDisplaySignalScore(row.signal_score, row.grade),
        one_liner_zh: String(row.one_liner_zh || row.one_liner_en || '').trim(),
        followers, smart_followers_count: smartFollowers, first_seen_at: String(row.first_seen_at || row.created_at || ''),
        launch_stage: launchStage, launchpad_bucket: bucket, playing_now_score: pn.playing_now_score,
        next_milestone: nextMs ?? null, latest_mode_event: latestEv,
        website: String(row.website_url || wl?.website || '').trim(), is_tracked: isTracked, is_unread: inbox.is_inbox_unread,
      },
    });
  }

  // 2. Merge remaining 69-venue watchlist entries not yet in active `projects` (deduped by handle)
  const missingWlHandles = LAUNCHPAD_WATCHLIST
    .map((lp) => lp.x_handle)
    .filter((h) => h && !cardByHandle.has(h.toLowerCase()));
  const projMetaMap = loadProjectMetaReadOnly(intelDb, missingWlHandles);
  const projAvatarMap = new Map<string, string>();
  for (const [k, v] of projMetaMap) if (v.avatar_url) projAvatarMap.set(k, v.avatar_url);

  for (const lp of LAUNCHPAD_WATCHLIST) {
    const hLow = String(lp.x_handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!hLow || cardByHandle.has(hLow)) continue;
    const st = watchStates.get(lp.id);
    const meta = projMetaMap.get(hLow);
    const latestEv = toModeEventDto(latestModeByLpId.get(lp.id));
    const avatarUrl = resolveLaunchpadAvatarUrl(st?.avatar_url, lp.x_handle, projAvatarMap);
    const followers = meta?.followers ?? 0;
    const m = playingNowMap.get(hLow);
    const pn = evaluateProjectPlayingNow({
      metrics: m,
      poolTier: 'featured',
      grade: lp.tier === 'head' ? 'S' : 'A',
      currentFollowers: followers,
    });
    const ecoSlug = normalizeBoardChainSlug(lp.chains[0] || 'multi');
    const allChains = Array.from(new Set(lp.chains.map(normalizeBoardChainSlug).filter(Boolean)));
    const userState = userStateMap.get(hLow) ?? null;
    const isTracked = Boolean(userState && ['tracking', 'participated', 'claimable', 'claimed'].includes(userState.workState));
    const isUnread = !userState?.isRead;
    const modesText = lp.known_modes.length > 0 ? `，核心玩法涵盖 ${lp.known_modes.slice(0, 3).join(' / ')}` : '';
    const oneLinerZh = meta?.one_liner_zh && !isZeroAiPlaceholderSummary(meta.one_liner_zh)
      ? meta.one_liner_zh
      : `${lp.name} 是 ${resolveChainDisplayLabel(ecoSlug)} 生态成熟 Meme 发射台${modesText}。`;

    cardByHandle.set(hLow, {
      createdAt: meta?.first_seen_at || '',
      chains: allChains,
      card: {
        handle: lp.x_handle, name: lp.name, avatar_url: avatarUrl, ecosystem: ecoSlug,
        grade: lp.tier === 'head' ? 'S' : 'A', score: lp.tier === 'head' ? 88 : 76,
        one_liner_zh: oneLinerZh, followers, smart_followers_count: smartCountMap.get(hLow) ?? 0,
        first_seen_at: meta?.first_seen_at || st?.updated_at || '', launch_stage: 'live_operating', launchpad_bucket: 'mature_live',
        playing_now_score: pn.playing_now_score, next_milestone: null, latest_mode_event: latestEv,
        website: lp.website || '', is_tracked: isTracked, is_unread: isUnread,
      },
    });
  }

  // 3. Apply q + unread_only filters, build chain_facets, then apply chain filter
  const baseMatched = Array.from(cardByHandle.values()).filter(({ card }) => {
    if (unreadOnly && !card.is_unread) return false;
    if (qLower) {
      const hay = `${card.handle} ${card.name} ${card.ecosystem} ${card.one_liner_zh} ${card.website}`.toLowerCase();
      if (!hay.includes(qLower)) return false;
    }
    return true;
  });

  const facetCounts = new Map<string, number>();
  for (const item of baseMatched) {
    const primary = item.card.ecosystem || 'multi';
    facetCounts.set(primary, (facetCounts.get(primary) || 0) + 1);
  }
  const chainFacets: LaunchpadBoardChainFacet[] = Array.from(facetCounts.entries())
    .map(([slug, count]) => ({ slug, label: resolveChainDisplayLabel(slug), count }))
    .sort((a, b) => b.count - a.count || a.slug.localeCompare(b.slug));

  const filtered = chainFilter === 'all'
    ? baseMatched
    : baseMatched.filter((item) => item.chains.includes(chainFilter) || item.card.ecosystem === chainFilter);

  // 4. Strictly MECE 3-column partition & deterministic sorting
  const mature: typeof filtered = [];
  const upcoming: typeof filtered = [];
  const newly: typeof filtered = [];
  for (const item of filtered) {
    if (item.card.launchpad_bucket === 'mature_live') mature.push(item);
    else if (item.card.launchpad_bucket === 'upcoming_launch') upcoming.push(item);
    else newly.push(item);
  }

  mature.sort((a, b) =>
    b.card.playing_now_score - a.card.playing_now_score ||
    gradeRank(a.card.grade) - gradeRank(b.card.grade) ||
    b.card.score - a.card.score ||
    String(b.card.latest_mode_event?.published_at || '').localeCompare(String(a.card.latest_mode_event?.published_at || '')) ||
    b.card.followers - a.card.followers,
  );
  upcoming.sort((a, b) =>
    (b.card.next_milestone ? 1 : 0) - (a.card.next_milestone ? 1 : 0) ||
    b.card.playing_now_score - a.card.playing_now_score ||
    gradeRank(a.card.grade) - gradeRank(b.card.grade) ||
    b.card.score - a.card.score ||
    b.card.first_seen_at.localeCompare(a.card.first_seen_at),
  );
  newly.sort((a, b) =>
    b.card.first_seen_at.localeCompare(a.card.first_seen_at) ||
    b.createdAt.localeCompare(a.createdAt) ||
    b.card.followers - a.card.followers,
  );

  return {
    columns: { mature_live: mature.slice(0, limitPerCol).map((x) => x.card), upcoming_launch: upcoming.slice(0, limitPerCol).map((x) => x.card), newly_discovered: newly.slice(0, limitPerCol).map((x) => x.card) },
    counts: { mature_live: mature.length, upcoming_launch: upcoming.length, newly_discovered: newly.length, total: mature.length + upcoming.length + newly.length },
    chain_facets: chainFacets,
    updated_at: nowIso,
  };
}
