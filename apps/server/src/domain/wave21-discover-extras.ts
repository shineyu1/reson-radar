/**
 * Wave 21 — Project Telemetry Sync (Anti-Sybil + 24h Smart Velocity + Momentum Quadrant),
 * Canonical Sector Facets, Morning Brief & Bio Diffs Presenter (`<280L`).
 * 60s-throttled per-DB telemetry sync; ZERO `DELETE` on `projects`; read-only DB safe.
 */

import type { DatabaseSync } from 'node:sqlite';
import { DISCOVER_SECTOR_META, classifyProjectSector } from '@reson/core';
import { buildBioDiffCanonicalKey, canonicalizeUrlForDiff, evaluateSybilFollowerSurge, isCosmeticBioDiff } from '@reson/tools';
import { evaluateProjectPaywall } from './paywall.js';
import { safeJsonParse } from './tracking-export.js';
import type { PlayingNowTop3Item } from './project-playing-now.js';
import type { ProjectRow } from './project-types.js';

export type MomentumQuadrant = 'hot_now' | 'rising_early' | 'cooling' | 'steady';
export type SybilStatusDto = 'organic' | 'watch' | 'suspected_farm' | 'unknown';

export interface Wave21ProjectExtrasDto {
  sector_slug: string; sector_label_zh: string; sector_label_en: string;
  sybil_status: SybilStatusDto; sybil_confidence: number; sybil_reason_zh: string;
  smart_delta_24h: number; momentum_quadrant: MomentumQuadrant;
}
export interface ProjectBioDiffDto {
  id: number; project_handle: string; field_name: string; old_value: string;
  new_value: string; summary_zh: string; summary_en: string; detected_at: string;
}
export interface SectorFacetItem { slug: string; label_zh: string; label_en: string; count: number; }
export interface DiscoverMorningBriefDto {
  new_24h_count: number; s_grade_24h_count: number;
  top_smart_focus: { handle: string; display_name: string; grade: string; smart_delta_24h: number; followers_now: number; sector_label_zh: string } | null;
  fastest_organic_riser: { handle: string; display_name: string; grade: string; followers_24h_delta: number; followers_24h_pct: number; followers_now: number; sector_label_zh: string } | null;
  playing_now_top3: PlayingNowTop3Item[];
}

const SECTOR_META_MAP = new Map<string, { label_zh: string; label_en: string }>(
  DISCOVER_SECTOR_META.map((m) => [m.slug, { label_zh: m.label_zh, label_en: m.label_en }]),
);
const TELEMETRY_SYNC_THROTTLE_MS = 300_000;
const lastSyncByDb = new WeakMap<DatabaseSync, number>();

export function computeSurgingEffectiveMomentum(momentumScore: number, sybilStatus?: string | null): number {
  const s = String(sybilStatus || '').trim().toLowerCase();
  if (s === 'suspected_farm') return Math.round(momentumScore * 0.38 * 10) / 10;
  if (s === 'watch') return Math.round(momentumScore * 0.8 * 10) / 10;
  return momentumScore;
}

export function resolveMomentumQuadrant(input: {
  grade?: string | null; signalScore?: number | null; currentFollowers?: number | null;
  followers24hDelta?: number | null; followers24hPct?: number | null; smartDelta24h?: number | null;
  firstSeenAt?: string | null; sybilStatus?: string | null; nowMs?: number;
}): MomentumQuadrant {
  const nowMs = input.nowMs ?? Date.now();
  const grade = String(input.grade || '').trim().toUpperCase();
  const score = Number(input.signalScore || 0);
  const followers = Number(input.currentFollowers || 0);
  const delta24h = Number(input.followers24hDelta || 0);
  const pct24h = Number(input.followers24hPct || 0);
  const smart24h = Number(input.smartDelta24h || 0);
  const isFarm = String(input.sybilStatus || '').trim().toLowerCase() === 'suspected_farm';
  const firstSeenMs = input.firstSeenAt ? Date.parse(input.firstSeenAt) : NaN;
  const isNew72h = Number.isFinite(firstSeenMs) && nowMs - firstSeenMs <= 72 * 3600_000;

  if (!isFarm && (grade === 'S' || grade === 'A' || score >= 78) && (smart24h >= 1 || pct24h >= 8)) return 'hot_now';
  if (!isFarm && ((followers > 0 && followers < 5000) || isNew72h) && (smart24h >= 1 || delta24h >= 25)) return 'rising_early';
  if (delta24h < 0) return 'cooling';
  return 'steady';
}

export function syncWave21ProjectTelemetry(
  intelDb: DatabaseSync, nowMs = Date.now(), opts: { force?: boolean } = {},
): { ran: boolean; updated: number } {
  const prevMs = lastSyncByDb.get(intelDb) ?? 0;
  if (!opts.force && nowMs - prevMs < TELEMETRY_SYNC_THROTTLE_MS && nowMs >= prevMs) return { ran: false, updated: 0 };
  lastSyncByDb.set(intelDb, nowMs);

  let cols: Set<string>;
  try {
    cols = new Set((intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>).map((c) => String(c.name || '').toLowerCase()));
  } catch { return { ran: false, updated: 0 }; }
  if (!cols.has('sybil_status') || !cols.has('smart_delta_24h') || !cols.has('momentum_quadrant')) return { ran: false, updated: 0 };

  const cutoff24hIso = new Date(nowMs - 24 * 3600_000).toISOString();
  const smart24hMap = new Map<string, number>();
  const totalSmartMap = new Map<string, number>();
  try {
    const edgeRows = intelDb.prepare(`
      SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS total_cnt,
             COUNT(DISTINCT CASE WHEN first_seen_at >= ? THEN LOWER(entity_handle) END) AS d24_cnt
      FROM endorsement_edges
      WHERE LOWER(target_handle) IN (
        SELECT LOWER(handle) FROM projects
        WHERE LOWER(COALESCE(pool_tier, '')) != 'dropped' AND UPPER(COALESCE(grade, '')) != 'REJECT'
      )
      GROUP BY LOWER(target_handle)
    `).all(cutoff24hIso) as Array<{ h?: string; total_cnt?: number; d24_cnt?: number }>;
    for (const r of edgeRows) {
      if (!r.h) continue;
      totalSmartMap.set(r.h, Number(r.total_cnt || 0));
      smart24hMap.set(r.h, Number(r.d24_cnt || 0));
    }
  } catch { /* minimal test schema */ }

  const rows = intelDb.prepare(`
    SELECT handle, grade, signal_score, first_seen_at, first_seen_followers, current_followers,
           followers_24h_delta, followers_24h_pct, bot_ratio, endorsement_summary_json,
           COALESCE(sybil_status, 'unknown') AS sybil_status, COALESCE(sybil_confidence, 0) AS sybil_confidence,
           COALESCE(sybil_reason_zh, '') AS sybil_reason_zh, COALESCE(smart_delta_24h, 0) AS smart_delta_24h,
           COALESCE(momentum_quadrant, 'steady') AS momentum_quadrant
    FROM projects WHERE LOWER(COALESCE(pool_tier, '')) != 'dropped' AND UPPER(COALESCE(grade, '')) != 'REJECT' LIMIT 2000
  `).all() as Array<Record<string, unknown>>;

  const updates: Array<[string, number, string, number, string, string]> = [];
  for (const r of rows) {
    const handle = String(r.handle || '');
    const hLow = handle.toLowerCase();
    const smart24h = smart24hMap.get(hLow) ?? 0;
    const endTotal = Number(safeJsonParse<Record<string, unknown>>(String(r.endorsement_summary_json || '{}'), {}).total || 0);
    const ev = evaluateSybilFollowerSurge({
      followersFirstSeen: Number(r.first_seen_followers ?? 0) || null, followersNow: Number(r.current_followers ?? 0) || null,
      followers24hDelta: Number(r.followers_24h_delta ?? 0), followers24hPct: Number(r.followers_24h_pct ?? 0),
      smartEndorserCount: Math.max(totalSmartMap.get(hLow) ?? 0, endTotal),
      botRatio: r.bot_ratio !== null && r.bot_ratio !== undefined ? Number(r.bot_ratio) : null,
    });
    const curStatus = String(r.sybil_status || 'unknown');
    const curConf = Number(r.sybil_confidence || 0);
    const keepFarm = curStatus === 'suspected_farm' && curConf >= ev.sybilConfidence;
    const nextStatus = keepFarm ? curStatus : ev.sybilStatus;
    const nextConf = keepFarm ? curConf : ev.sybilConfidence;
    const nextReason = keepFarm ? String(r.sybil_reason_zh || ev.sybilReasonZh) : ev.sybilReasonZh;
    const nextQuad = resolveMomentumQuadrant({
      grade: String(r.grade || ''), signalScore: Number(r.signal_score || 0), currentFollowers: Number(r.current_followers ?? 0),
      followers24hDelta: Number(r.followers_24h_delta ?? 0), followers24hPct: Number(r.followers_24h_pct ?? 0),
      smartDelta24h: smart24h, firstSeenAt: String(r.first_seen_at || ''), sybilStatus: nextStatus, nowMs,
    });
    if (
      nextStatus !== curStatus || nextConf !== curConf || nextReason !== String(r.sybil_reason_zh || '') ||
      smart24h !== Number(r.smart_delta_24h || 0) || nextQuad !== String(r.momentum_quadrant || 'steady')
    ) {
      updates.push([nextStatus, nextConf, nextReason, smart24h, nextQuad, handle]);
    }
  }
  if (updates.length === 0) return { ran: true, updated: 0 };
  try {
    intelDb.exec('BEGIN IMMEDIATE;');
    const stmt = intelDb.prepare(`
      UPDATE projects SET sybil_status = ?, sybil_confidence = ?, sybil_reason_zh = ?, smart_delta_24h = ?, momentum_quadrant = ? WHERE handle = ?
    `);
    for (const u of updates) stmt.run(...u);
    intelDb.exec('COMMIT;');
    return { ran: true, updated: updates.length };
  } catch {
    try { intelDb.exec('ROLLBACK;'); } catch { /* read-only DB */ }
    return { ran: true, updated: 0 };
  }
}

export function computeWave21ProjectExtras(row: ProjectRow, nowMs = Date.now()): Wave21ProjectExtrasDto {
  const sectorSlug = classifyProjectSector({
    handle: row.handle, display_name: row.display_name, website_url: row.website_url,
    sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
    sub_narrative: row.sub_narrative, one_liner_zh: row.one_liner_zh, one_liner_en: row.one_liner_en,
    why_worth_zh: row.why_worth_zh, why_worth_en: row.why_worth_en,
    risk_note_zh: row.risk_note_zh, risk_note_en: row.risk_note_en,
    entity_kind: row.entity_kind, is_independent_launchpad: row.is_independent_launchpad,
  });
  const meta = SECTOR_META_MAP.get(sectorSlug) ?? { label_zh: '其他赛道', label_en: 'Other' };
  const rawSybil = String(row.sybil_status || '').trim().toLowerCase();
  let sybilStatus: SybilStatusDto =
    rawSybil === 'organic' || rawSybil === 'watch' || rawSybil === 'suspected_farm' ? rawSybil : 'unknown';
  let sybilConf = Number(row.sybil_confidence || 0);
  let sybilReasonZh = String(row.sybil_reason_zh || '').trim();
  if (sybilStatus === 'unknown') {
    const endTotal = Number(safeJsonParse<Record<string, unknown>>(row.endorsement_summary_json, {}).total || 0);
    const ev = evaluateSybilFollowerSurge({
      followersFirstSeen: row.first_seen_followers, followersNow: row.current_followers,
      followers24hDelta: row.followers_24h_delta, followers24hPct: row.followers_24h_pct,
      smartEndorserCount: endTotal, botRatio: row.bot_ratio,
    });
    sybilStatus = ev.sybilStatus; sybilConf = ev.sybilConfidence; sybilReasonZh = ev.sybilReasonZh;
  }
  const smartDelta24h = Math.max(0, Number(row.smart_delta_24h || 0));
  const rawQuad = String(row.momentum_quadrant || '').trim().toLowerCase();
  const quadrant: MomentumQuadrant =
    rawQuad === 'hot_now' || rawQuad === 'rising_early' || rawQuad === 'cooling' || rawQuad === 'steady'
      ? rawQuad
      : resolveMomentumQuadrant({
          grade: row.grade, signalScore: row.signal_score, currentFollowers: row.current_followers,
          followers24hDelta: row.followers_24h_delta, followers24hPct: row.followers_24h_pct,
          smartDelta24h, firstSeenAt: row.first_seen_at, sybilStatus, nowMs,
        });
  return {
    sector_slug: sectorSlug, sector_label_zh: meta.label_zh, sector_label_en: meta.label_en,
    sybil_status: sybilStatus, sybil_confidence: sybilConf, sybil_reason_zh: sybilReasonZh,
    smart_delta_24h: smartDelta24h, momentum_quadrant: quadrant,
  };
}

function normDiffHost(rawUrl: string): string {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    return new URL(/^https?:\/\//i.test(clean) ? clean : `https://${clean}`).hostname.toLowerCase().replace(/^www\./, '');
  } catch { return ''; }
}

const URL_DIFF_FIELD_RE = /url|domain|link|website/i;

export function loadProjectBioDiffs(intelDb: DatabaseSync, handle: string, limit = 10): ProjectBioDiffDto[] {
  try {
    const fetchLimit = Math.max(50, Math.min(200, limit * 5));
    const rows = intelDb.prepare(`
      SELECT id, project_handle, field_name, old_value, new_value, summary_zh, summary_en, detected_at
      FROM project_bio_diffs WHERE LOWER(project_handle) = LOWER(?) ORDER BY detected_at DESC, id DESC LIMIT ?
    `).all(handle, fetchLimit) as unknown as ProjectBioDiffDto[];
    const seen = new Set<string>();
    const out: ProjectBioDiffDto[] = [];
    for (const r of rows) {
      const f = String(r.field_name || 'bio').trim().toLowerCase();
      if (URL_DIFF_FIELD_RE.test(f)) {
        const cOld = canonicalizeUrlForDiff(r.old_value);
        const cNew = canonicalizeUrlForDiff(r.new_value);
        if (!cNew || cOld === cNew) continue;
        const h1 = normDiffHost(r.old_value), h2 = normDiffHost(r.new_value);
        if (!h2 || h2 === 'x.com' || h2 === 'twitter.com') continue;
        if (h1 && h2 && (h1 === h2 || h1.endsWith(`.${h2}`) || h2.endsWith(`.${h1}`))) continue;
      } else if (f === 'bio' || f === 'description') {
        const o = String(r.old_value || '').trim();
        const n = String(r.new_value || '').trim();
        if ((!o && !n) || o === n || isCosmeticBioDiff(o, n)) continue;
        if (o.slice(0, 48) === n.slice(0, 48) && Math.abs(o.length - n.length) <= 6) continue;
      }
      const key = buildBioDiffCanonicalKey(f, r.old_value, r.new_value);
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  } catch { return []; }
}

export function buildWave21DiscoverFacetsAndBrief(
  entries: ReadonlyArray<{
    row: ProjectRow;
    isTodayNew: boolean;
    w21: Wave21ProjectExtrasDto;
    flags?: { playingNowScore: number; playingNowReasonZh: string; mentionScouts72h: number; mentionScouts24h: number; followScouts72h: number };
  }>,
  opts: { isPro: boolean; nowMs: number; sectorCountOverrides?: Partial<Record<string, number>> },
): { sector_facets: SectorFacetItem[]; morning_brief: DiscoverMorningBriefDto } {
  const counts = new Map<string, number>();
  let new24hCount = 0; let sGrade24hCount = 0;
  const publicSafe: Array<{
    row: ProjectRow;
    w21: Wave21ProjectExtrasDto;
    flags?: { playingNowScore: number; playingNowReasonZh: string; mentionScouts72h: number; mentionScouts24h: number; followScouts72h: number };
  }> = [];

  for (const e of entries) {
    counts.set(e.w21.sector_slug, (counts.get(e.w21.sector_slug) ?? 0) + 1);
    if (e.isTodayNew) {
      new24hCount += 1;
      if (String(e.row.grade || '').toUpperCase() === 'S') sGrade24hCount += 1;
    }
    if (e.w21.sybil_status === 'suspected_farm') continue;
    const locked = !opts.isPro && evaluateProjectPaywall(
      { first_seen_at: e.row.first_seen_at, created_at: e.row.created_at, grade: e.row.grade, pool_tier: e.row.pool_tier, followers: e.row.current_followers, first_seen_followers: e.row.first_seen_followers },
      { isPro: false, nowMs: opts.nowMs },
    ).locked;
    if (!locked) publicSafe.push({ row: e.row, w21: e.w21, flags: e.flags });
  }

  const sector_facets: SectorFacetItem[] = DISCOVER_SECTOR_META
    .filter((m) => m.slug !== 'all')
    .map((m) => ({
      slug: m.slug,
      label_zh: m.label_zh,
      label_en: m.label_en,
      count: opts.sectorCountOverrides?.[m.slug] ?? counts.get(m.slug) ?? 0,
    }));
  const topSmart = [...publicSafe].sort(
    (a, b) => b.w21.smart_delta_24h - a.w21.smart_delta_24h || Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0),
  )[0];
  const topRiser = [...publicSafe]
    .filter((x) => Number(x.row.followers_24h_delta || 0) > 0)
    .sort((a, b) => Number(b.row.followers_24h_pct || 0) - Number(a.row.followers_24h_pct || 0) || Number(b.row.followers_24h_delta || 0) - Number(a.row.followers_24h_delta || 0))[0];
  const playing_now_top3: PlayingNowTop3Item[] = [...publicSafe]
    .filter((x) => (x.flags?.playingNowScore ?? 0) > 0)
    .sort(
      (a, b) =>
        (b.flags?.playingNowScore ?? 0) - (a.flags?.playingNowScore ?? 0) ||
        (b.flags?.mentionScouts72h ?? 0) - (a.flags?.mentionScouts72h ?? 0) ||
        Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0),
    )
    .slice(0, 3)
    .map((x) => ({
      handle: x.row.handle,
      display_name: x.row.display_name || x.row.handle,
      grade: String(x.row.grade || 'B').toUpperCase(),
      pool_tier: String(x.row.pool_tier || 'featured'),
      chain_label: x.row.chain_label || x.row.chain_slug || '多链',
      playing_now_score: x.flags?.playingNowScore ?? 0,
      playing_now_reason_zh: x.flags?.playingNowReasonZh ?? '',
      mention_scouts_72h: x.flags?.mentionScouts72h ?? 0,
      mention_scouts_24h: x.flags?.mentionScouts24h ?? 0,
      follow_scouts_72h: x.flags?.followScouts72h ?? 0,
      followers_now: Number(x.row.current_followers ?? x.row.first_seen_followers ?? 0),
      one_liner_zh: String(x.row.one_liner_zh || '').slice(0, 80),
    }));

  return {
    sector_facets,
    morning_brief: {
      new_24h_count: new24hCount, s_grade_24h_count: sGrade24hCount,
      top_smart_focus: topSmart ? {
        handle: topSmart.row.handle, display_name: topSmart.row.display_name || topSmart.row.handle, grade: topSmart.row.grade,
        smart_delta_24h: topSmart.w21.smart_delta_24h, followers_now: Number(topSmart.row.current_followers ?? topSmart.row.first_seen_followers ?? 0), sector_label_zh: topSmart.w21.sector_label_zh,
      } : null,
      fastest_organic_riser: topRiser ? {
        handle: topRiser.row.handle, display_name: topRiser.row.display_name || topRiser.row.handle, grade: topRiser.row.grade,
        followers_24h_delta: Number(topRiser.row.followers_24h_delta || 0), followers_24h_pct: Number(topRiser.row.followers_24h_pct || 0),
        followers_now: Number(topRiser.row.current_followers ?? topRiser.row.first_seen_followers ?? 0), sector_label_zh: topRiser.w21.sector_label_zh,
      } : null,
      playing_now_top3,
    },
  };
}
