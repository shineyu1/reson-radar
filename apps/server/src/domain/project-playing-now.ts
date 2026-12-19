/**
 * P0 Playing-Now Real-Time Buzz Aggregation (`<= 220L`, 0-Token deterministic).
 * Aggregates 72h/24h clean scout discussions (`scout_mentions`) + smart-money new follows
 * (`endorsement_edges`), filters watery/wide-following scouts & >100k mature old coins,
 * computes 0-100 `playing_now_score`, human-readable `playing_now_reason_zh`, and Top 3 dark horses.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle } from '@reson/core';
import { withDbReadCache } from './read-cache.js';
import {
  DAY_MS, HOUR_MS, PLAYING_NOW_HALF_LIFE_HOURS, PLAYING_NOW_STALE_DECAY_DAYS,
  PLAYING_NOW_STALE_DECAY_FACTOR, PLAYING_NOW_STALE_ZERO_DAYS, SURGING_OBS_DARK_HORSE_MIN_SCORE,
  computeHourlyDecay, formatPlayingNowReasonZh, formatPlayingNowTop3DigestLines,
  hasFreshBoundedMilestone, isSurgingObservationDarkHorse,
  type PlayingNowEvaluation, type PlayingNowMetrics, type PlayingNowMilestoneLike, type PlayingNowTop3Item,
} from './project-playing-now-rules.js';

export {
  PLAYING_NOW_HALF_LIFE_HOURS, PLAYING_NOW_STALE_DECAY_DAYS, PLAYING_NOW_STALE_DECAY_FACTOR,
  PLAYING_NOW_STALE_ZERO_DAYS, SURGING_OBS_DARK_HORSE_MIN_SCORE,
  computeHourlyDecay, formatPlayingNowReasonZh, formatPlayingNowTop3DigestLines,
  hasFreshBoundedMilestone, isSurgingObservationDarkHorse,
  type PlayingNowEvaluation, type PlayingNowMetrics, type PlayingNowMilestoneLike, type PlayingNowTop3Item,
};

const WIDE_FOLLOWING_LIMIT = 2500;
const MATURE_FOLLOWERS_CAP = 100_000;
const OBS_FOLLOWERS_CAP = 15_000;

interface ScoutWeightMeta { excluded: boolean; weight: number; }

function loadScoutWeightMap(intelDb: DatabaseSync): Map<string, ScoutWeightMeta> {
  const map = new Map<string, ScoutWeightMeta>();
  try {
    let rows: Array<{ h?: string; status?: string; hygiene_tier?: string; following_count?: number | null; pinned_immune?: number; tier?: string; scout_power_score?: number; entity_type?: string }> = [];
    try {
      rows = intelDb.prepare(
        `SELECT LOWER(handle) AS h, COALESCE(status, 'active') AS status, hygiene_tier, following_count, pinned_immune, tier, scout_power_score, entity_type FROM smart_accounts`,
      ).all() as typeof rows;
    } catch {
      rows = intelDb.prepare(
        `SELECT LOWER(handle) AS h, hygiene_tier, following_count, pinned_immune, tier, scout_power_score, entity_type FROM smart_accounts`,
      ).all() as typeof rows;
    }
    for (const s of rows) {
      if (!s.h) continue;
      const st = String(s.status || 'active').trim().toLowerCase();
      const hygiene = String(s.hygiene_tier || '').trim().toLowerCase();
      const pinned = Number(s.pinned_immune || 0) === 1;
      const excluded =
        isDisabledSmartAccountHandle(s.h) ||
        ['paused', 'rejected', 'demoted', 'inactive'].includes(st) ||
        hygiene === 'watery' ||
        (!pinned && Number(s.following_count ?? 0) > WIDE_FOLLOWING_LIMIT);
      const et = String(s.entity_type || '').trim().toLowerCase();
      const isCore = !excluded && (
        pinned || String(s.tier || '').trim().toUpperCase() === 'S' || Number(s.scout_power_score || 0) >= 75 ||
        et === 'vc_fund' || et === 'chain_official' || et === 'launchpad_exchange' || et === 'founder_builder'
      );
      map.set(s.h, { excluded, weight: isCore ? 2.0 : 1.0 });
    }
  } catch { /* minimal test schema */ }
  return map;
}

interface PlayingNowBucket {
  m72: Map<string, number>; mDecayed: Map<string, number>; m24: Set<string>; m24Core: Set<string>;
  f72: Map<string, number>; fDecayed: Map<string, number>; f24: Set<string>;
  latestMs: number;
}

function ensureBucket(buckets: Map<string, PlayingNowBucket>, key: string): PlayingNowBucket {
  let b = buckets.get(key);
  if (!b) {
    b = { m72: new Map(), mDecayed: new Map(), m24: new Set(), m24Core: new Set(), f72: new Map(), fDecayed: new Map(), f24: new Set(), latestMs: 0 };
    buckets.set(key, b);
  }
  return b;
}

export function loadPlayingNowMetricsMap(
  intelDb: DatabaseSync,
  nowMs: number,
): Map<string, PlayingNowMetrics> {
  const cutoff72hIso = new Date(nowMs - 72 * HOUR_MS).toISOString();
  const cutoff24hIso = new Date(nowMs - 24 * HOUR_MS).toISOString();
  const scoutMeta = loadScoutWeightMap(intelDb);
  const buckets = new Map<string, PlayingNowBucket>();

  // 1. Aggregate 72h / 24h clean scout_mentions (index-friendly on posted_at DESC & captured_at DESC)
  try {
    let mRows: Array<{ th?: string; sh?: string; at?: string; action_type?: string; promo_score?: number }> = [];
    try {
      const byPosted = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS th, LOWER(scout_handle) AS sh,
                  posted_at AS at,
                  COALESCE(action_type, 'body_mention') AS action_type,
                  COALESCE(promo_score, 0) AS promo_score
           FROM scout_mentions
           WHERE posted_at >= ? AND target_handle != ''`,
        )
        .all(cutoff72hIso) as typeof mRows;
      const byCapturedFallback = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS th, LOWER(scout_handle) AS sh,
                  captured_at AS at,
                  COALESCE(action_type, 'body_mention') AS action_type,
                  COALESCE(promo_score, 0) AS promo_score
           FROM scout_mentions
           WHERE captured_at >= ? AND COALESCE(posted_at, '') = '' AND target_handle != ''`,
        )
        .all(cutoff72hIso) as typeof mRows;
      mRows = byCapturedFallback.length > 0 ? [...byPosted, ...byCapturedFallback] : byPosted;
    } catch {
      mRows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS th, LOWER(scout_handle) AS sh,
                  posted_at AS at,
                  COALESCE(promo_score, 0) AS promo_score
           FROM scout_mentions
           WHERE posted_at >= ? AND target_handle != ''`,
        )
        .all(cutoff72hIso) as typeof mRows;
    }

    for (const m of mRows) {
      const th = String(m.th || '').trim();
      const sh = String(m.sh || '').trim();
      if (!th || !sh || th === sh || isDisabledSmartAccountHandle(sh)) continue;
      const meta = scoutMeta.get(sh);
      if (meta?.excluded) continue;
      const act = String(m.action_type || '').trim().toLowerCase();
      const rawPromo = Number(m.promo_score || 0);
      const promoNorm = rawPromo > 1 ? rawPromo / 100 : rawPromo;
      if ((act === 'retweet' || act === 'pure_retweet') && promoNorm >= 0.6) continue;

      const b = ensureBucket(buckets, th);
      const w = meta?.weight ?? 1.0;
      const atStr = String(m.at || '');
      const atMs = Date.parse(atStr);
      const ageHours = Number.isFinite(atMs) ? Math.max(0, (nowMs - atMs) / HOUR_MS) : 36;
      const dw = w * computeHourlyDecay(ageHours);
      if ((b.m72.get(sh) ?? 0) < w) b.m72.set(sh, w);
      if ((b.mDecayed.get(sh) ?? 0) < dw) b.mDecayed.set(sh, dw);
      if (Number.isFinite(atMs) && atMs <= nowMs + 300_000 && atMs > b.latestMs) b.latestMs = atMs;
      if (atStr >= cutoff24hIso) {
        b.m24.add(sh);
        if (w >= 2.0) b.m24Core.add(sh);
      }
    }
  } catch { /* scout_mentions absent in minimal schema */ }

  // 2. Aggregate 72h / 24h clean endorsement_edges
  try {
    const eRows = intelDb
      .prepare(
        `SELECT LOWER(target_handle) AS th, LOWER(entity_handle) AS eh, COALESCE(first_seen_at, '') AS at
         FROM endorsement_edges
         WHERE first_seen_at >= ?`,
      )
      .all(cutoff72hIso) as Array<{ th?: string; eh?: string; at?: string }>;
    for (const e of eRows) {
      const th = String(e.th || '').trim();
      const eh = String(e.eh || '').trim();
      if (!th || !eh || th === eh || isDisabledSmartAccountHandle(eh)) continue;
      const meta = scoutMeta.get(eh);
      if (meta?.excluded) continue;
      const b = ensureBucket(buckets, th);
      const w = meta?.weight ?? 1.0;
      const atStr = String(e.at || '');
      const atMs = Date.parse(atStr);
      const ageHours = Number.isFinite(atMs) ? Math.max(0, (nowMs - atMs) / HOUR_MS) : 36;
      const dw = w * computeHourlyDecay(ageHours);
      if ((b.f72.get(eh) ?? 0) < w) b.f72.set(eh, w);
      if ((b.fDecayed.get(eh) ?? 0) < dw) b.fDecayed.set(eh, dw);
      if (Number.isFinite(atMs) && atMs <= nowMs + 300_000 && atMs > b.latestMs) b.latestMs = atMs;
      if (atStr >= cutoff24hIso) b.f24.add(eh);
    }
  } catch { /* ignore */ }

  const result = new Map<string, PlayingNowMetrics>();
  for (const [h, b] of buckets) {
    let wm = 0;
    for (const w of b.m72.values()) wm += w;
    let dm = 0;
    for (const w of b.mDecayed.values()) dm += w;
    let wf = 0;
    for (const w of b.f72.values()) wf += w;
    let df = 0;
    for (const w of b.fDecayed.values()) df += w;
    const latestHours = b.latestMs > 0 ? Math.max(0, Math.round(((nowMs - b.latestMs) / HOUR_MS) * 10) / 10) : null;
    result.set(h, {
      mention_scouts_72h: b.m72.size,
      mention_scouts_24h: b.m24.size,
      core_mention_scouts_24h: b.m24Core.size,
      weighted_mentions_72h: wm,
      decayed_mentions_72h: dm,
      follow_scouts_72h: b.f72.size,
      follow_scouts_24h: b.f24.size,
      weighted_follows_72h: wf,
      decayed_follows_72h: df,
      latest_activity_ms: b.latestMs,
      latest_activity_hours: latestHours,
    });
  }
  return result;
}

export function loadPlayingNowMetricsMapCached(
  intelDb: DatabaseSync,
  nowMs: number,
): Map<string, PlayingNowMetrics> {
  return withDbReadCache(intelDb, 'playing_now_72h_map', 45_000, nowMs, () =>
    loadPlayingNowMetricsMap(intelDb, nowMs),
  );
}

export function evaluateProjectPlayingNow(input: {
  metrics?: PlayingNowMetrics | null;
  poolTier?: string | null;
  grade?: string | null;
  currentFollowers?: number | null;
  sybilStatus?: string | null;
  opportunityKind?: string | null;
  tokenStatus?: string | null;
  isOldProtocolWhitelist?: boolean | number | null;
  latestActivityAt?: string | number | null;
  nowMs?: number;
  hasConfirmedActionable72h?: boolean;
  hasActiveMilestone?: boolean;
  milestones?: ReadonlyArray<PlayingNowMilestoneLike> | null;
}): PlayingNowEvaluation {
  const m = input.metrics;
  const m72 = m?.mention_scouts_72h ?? 0;
  const m24 = m?.mention_scouts_24h ?? 0;
  const f72 = m?.follow_scouts_72h ?? 0;
  const f24 = m?.follow_scouts_24h ?? 0;
  const latestMs = m?.latest_activity_ms ?? 0;
  const latestHours = m?.latest_activity_hours ?? null;
  const zero: PlayingNowEvaluation = {
    playing_now_score: 0, playing_now_reason_zh: '',
    mention_scouts_72h: m72, mention_scouts_24h: m24,
    follow_scouts_72h: f72, follow_scouts_24h: f24,
    latest_activity_ms: latestMs, latest_activity_hours: latestHours, qualifies: false,
  };

  if (String(input.sybilStatus || '').trim().toLowerCase() === 'suspected_farm') return zero;
  const oppKind = String(input.opportunityKind || '').trim().toLowerCase();
  const tokStatus = String(input.tokenStatus || '').trim().toLowerCase();
  if (oppKind === 'old_protocol_play' || Number(input.isOldProtocolWhitelist || 0) === 1 || tokStatus === 'post_tge') return zero;
  const followers = Number(input.currentFollowers ?? 0);
  const tier = String(input.poolTier || '').trim().toLowerCase();
  if (followers > MATURE_FOLLOWERS_CAP) return zero;
  if (tier === 'observation' && followers > OBS_FOLLOWERS_CAP) return zero;

  const qualifies = m72 >= 2 || f72 >= 3 || (m72 >= 1 && f72 >= 2);
  if (!qualifies) return zero;

  const decayedMentions = m?.decayed_mentions_72h ?? ((m?.weighted_mentions_72h ?? m72) * 0.5 + m24 * 0.35);
  const decayedFollows = m?.decayed_follows_72h ?? ((m?.weighted_follows_72h ?? f72) * 0.5 + f24 * 0.35);
  const discussPts = Math.min(54, Math.round(decayedMentions * 14));
  const followPts = Math.min(30, Math.round(decayedFollows * 8));
  const refNowMs = input.nowMs ?? Date.now();
  const hasBoundedMilestone = input.milestones !== undefined
    ? hasFreshBoundedMilestone(input.milestones, refNowMs)
    : Boolean(input.hasActiveMilestone);
  const recencyGate = latestHours !== null ? Math.max(0.25, computeHourlyDecay(latestHours, 36)) : 1;
  const catalystBase = (input.hasConfirmedActionable72h ? 10 : 0) + (hasBoundedMilestone ? 6 : 0);
  const catalystPts = Math.round(catalystBase * recencyGate);
  const grade = String(input.grade || '').trim().toUpperCase();
  const gradePts = grade === 'S' ? 4 : grade === 'A' ? 2 : 0;
  let score = Math.max(0, Math.min(100, discussPts + followPts + catalystPts + gradePts));

  if (!hasBoundedMilestone && input.latestActivityAt !== undefined && input.latestActivityAt !== null && input.latestActivityAt !== '') {
    const actMs = typeof input.latestActivityAt === 'number' ? input.latestActivityAt : Date.parse(String(input.latestActivityAt));
    if (Number.isFinite(actMs) && actMs > 0 && refNowMs > actMs) {
      const staleDays = (refNowMs - actMs) / DAY_MS;
      const coreMentions24h = m?.core_mention_scouts_24h ?? 0;
      if (staleDays > PLAYING_NOW_STALE_DECAY_DAYS && coreMentions24h < 2) {
        if (staleDays > PLAYING_NOW_STALE_ZERO_DAYS) return zero;
        score = Math.round(score * PLAYING_NOW_STALE_DECAY_FACTOR);
        if (score <= 0) return zero;
      }
    }
  }

  return {
    playing_now_score: score,
    playing_now_reason_zh: formatPlayingNowReasonZh(m72, f72, { mentionScouts24h: m24, followScouts24h: f24, latestActivityHours: latestHours }),
    mention_scouts_72h: m72, mention_scouts_24h: m24, follow_scouts_72h: f72, follow_scouts_24h: f24,
    latest_activity_ms: latestMs, latest_activity_hours: latestHours, qualifies: true,
  };
}

export function loadUntrackedPlayingNowTop3(
  intelDb: DatabaseSync, trackedHandles: ReadonlySet<string>, nowMs: number, limit = 3,
): PlayingNowTop3Item[] {
  const metricsMap = loadPlayingNowMetricsMapCached(intelDb, nowMs);
  if (metricsMap.size === 0) return [];
  try {
    const rows = intelDb.prepare(
      `SELECT handle, COALESCE(display_name, handle) AS display_name, COALESCE(grade, 'B') AS grade,
              COALESCE(pool_tier, 'featured') AS pool_tier, COALESCE(chain_label, chain_slug, '') AS chain_label,
              current_followers, first_seen_followers, COALESCE(sybil_status, 'unknown') AS sybil_status,
              COALESCE(opportunity_kind, '') AS opportunity_kind, COALESCE(token_status, '') AS token_status,
              COALESCE(is_old_protocol_whitelist, 0) AS is_old_protocol_whitelist,
              COALESCE(last_tweet_at, '') AS last_tweet_at, COALESCE(last_rewake_at, '') AS last_rewake_at,
              COALESCE(first_seen_at, '') AS first_seen_at, COALESCE(one_liner_zh, '') AS one_liner_zh
       FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation') AND UPPER(COALESCE(grade, '')) IN ('S', 'A', 'B')`,
    ).all() as Array<Record<string, unknown>>;

    const msByHandle = new Map<string, PlayingNowMilestoneLike[]>();
    try {
      const msRows = intelDb.prepare(`SELECT LOWER(project_handle) AS h, status, starts_at, ends_at FROM project_milestones WHERE LOWER(COALESCE(status, '')) NOT IN ('ended', 'cancelled')`).all() as Array<PlayingNowMilestoneLike & { h?: string }>;
      for (const m of msRows) { if (m.h) { const list = msByHandle.get(m.h) ?? []; list.push(m); msByHandle.set(m.h, list); } }
    } catch { /* project_milestones absent in minimal test schema */ }
    const scored: Array<PlayingNowTop3Item & { _latestMs: number }> = [];
    for (const r of rows) {
      const handle = String(r.handle || '').trim();
      const hLow = handle.toLowerCase();
      if (!hLow || trackedHandles.has(hLow)) continue;
      const metrics = metricsMap.get(hLow);
      if (!metrics) continue;
      const followersNow = Number(r.current_followers ?? r.first_seen_followers ?? 0);
      const actMs = Math.max(Date.parse(String(r.last_tweet_at || '')) || 0, Date.parse(String(r.last_rewake_at || '')) || 0, Date.parse(String(r.first_seen_at || '')) || 0);
      const ev = evaluateProjectPlayingNow({
        metrics, poolTier: String(r.pool_tier || ''), grade: String(r.grade || ''),
        currentFollowers: followersNow, sybilStatus: String(r.sybil_status || ''),
        opportunityKind: String(r.opportunity_kind || ''), tokenStatus: String(r.token_status || ''),
        isOldProtocolWhitelist: Number(r.is_old_protocol_whitelist || 0),
        latestActivityAt: actMs > 0 ? actMs : null, nowMs, milestones: msByHandle.get(hLow) ?? [],
      });
      if (!ev.qualifies || ev.playing_now_score <= 0) continue;
      scored.push({
        handle, display_name: String(r.display_name || handle), grade: String(r.grade || 'B').toUpperCase(),
        pool_tier: String(r.pool_tier || 'featured'), chain_label: String(r.chain_label || '多链'),
        playing_now_score: ev.playing_now_score, playing_now_reason_zh: ev.playing_now_reason_zh,
        mention_scouts_72h: ev.mention_scouts_72h, mention_scouts_24h: ev.mention_scouts_24h,
        follow_scouts_72h: ev.follow_scouts_72h, followers_now: followersNow,
        one_liner_zh: String(r.one_liner_zh || '').slice(0, 80), _latestMs: ev.latest_activity_ms,
      });
    }
    scored.sort((a, b) =>
      b.playing_now_score - a.playing_now_score ||
      b._latestMs - a._latestMs ||
      (b.mention_scouts_72h + b.follow_scouts_72h) - (a.mention_scouts_72h + a.follow_scouts_72h),
    );
    return scored.slice(0, Math.max(1, limit)).map(({ _latestMs: _, ...item }) => item);
  } catch { return []; }
}
