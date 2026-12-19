/**
 * Paywall-Safe Project Detail Projection Helpers (`entity_links` & `team_members`).
 * Guarantees ZERO 48h Pro-locked peer/sibling project handles leak into Free user responses.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isEligibleForLatestTab, sanitizeUserFacingText } from '@reson/core';
import { ProjectTeamRepository, type SignalPoolRecord } from '@reson/db';
import { isMilestoneExpiredByTextOrDate } from '@reson/tools';
import { resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';
import { cleanInspectorSignalSummary, cleanMilestoneCopy, cleanSignalDebugText, isPlaceholderNoiseText, stripGenericSignalTitle } from './copy-hygiene.js';
import { evaluateProjectPaywall } from './paywall.js';
import type { ProjectRow } from './project-types.js';

const PUBLIC_DISCOVER_TIERS = new Set(['featured', 'tracked']);
const PUBLIC_DISCOVER_GRADES = new Set(['S', 'A', 'B']);
const DISCOVER_GRADE_RANK: Record<string, number> = { S: 3, A: 2, B: 1 };

export {
  buildDiscoverChainFacets,
  isBitcoinEcosystemProject,
  matchesStrictBtcEcosystemText,
  normalizeCanonicalChain,
  resolveProjectCanonicalChain,
  type CanonicalChainInfo,
  type ChainFacetItem,
  type ChainFallbackContext,
  type ProjectChainLike,
} from './chain-ecosystem-ssot.js';

function getDiscoverGradeRank(grade: string | null | undefined): number {
  return DISCOVER_GRADE_RANK[String(grade || '').trim().toUpperCase()] ?? 0;
}

export function buildDiscoverWhereSql(tab: string): string {
  if (tab === 'tracking') return `WHERE pool_tier NOT IN ('dropped', 'parked')`;
  return `WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')`;
}

export function buildDiscoverOrderBySql(tab: string): string {
  if (tab === 'latest') return 'ORDER BY first_seen_at DESC, created_at DESC';
  return `ORDER BY CASE UPPER(grade) WHEN 'S' THEN 3 WHEN 'A' THEN 2 WHEN 'B' THEN 1 ELSE 0 END DESC, signal_score DESC, updated_at DESC, first_seen_at DESC`;
}

export function matchesDiscoverSubtab(row: ProjectRow, tab: string, _nowMs: number): boolean {
  const tier = String(row.pool_tier || '').trim().toLowerCase();
  const grade = String(row.grade || '').trim().toUpperCase();
  if (!PUBLIC_DISCOVER_TIERS.has(tier) || !PUBLIC_DISCOVER_GRADES.has(grade)) {
    return false;
  }
  // Keep public Discover curated to S & A grades across Top / Surging / Latest
  if (grade !== 'S' && grade !== 'A') {
    return false;
  }
  if (tab === 'latest') {
    return isEligibleForLatestTab(row);
  }
  if (tab === 'hot' || tab === 'surging') {
    const followers = Number(row.current_followers ?? row.first_seen_followers ?? 0);
    const pct = Number(row.followers_24h_pct || 0);
    const delta = Number(row.followers_24h_delta || 0);
    return (pct >= 5 && followers >= 50) || delta >= 30;
  }
  return true;
}

export function compareDiscoverProjects(a: ProjectRow, b: ProjectRow, tab: string, rawSort?: string): number {
  const defaultSort = tab === 'latest' ? 'latest' : (tab === 'hot' || tab === 'surging') ? 'growth' : 'score';
  const sort = String(rawSort || defaultSort).trim().toLowerCase();

  if (sort === 'latest' || sort === 'newest') {
    const fsDiff = (Date.parse(b.first_seen_at || b.created_at || '') || 0) - (Date.parse(a.first_seen_at || a.created_at || '') || 0);
    if (fsDiff !== 0) return fsDiff;
    const crDiff = (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0);
    return crDiff !== 0 ? crDiff : Number(b.signal_score || 0) - Number(a.signal_score || 0);
  }
  if (sort === 'growth' || sort === 'hot') {
    const pctDiff = Number(b.followers_24h_pct || 0) - Number(a.followers_24h_pct || 0);
    if (pctDiff !== 0) return pctDiff;
    const deltaDiff = Number(b.followers_24h_delta || 0) - Number(a.followers_24h_delta || 0);
    if (deltaDiff !== 0) return deltaDiff;
    const updDiff = (Date.parse(b.updated_at || '') || 0) - (Date.parse(a.updated_at || '') || 0);
    return updDiff !== 0 ? updDiff : Number(b.signal_score || 0) - Number(a.signal_score || 0);
  }
  const gradeDiff = getDiscoverGradeRank(b.grade) - getDiscoverGradeRank(a.grade);
  if (gradeDiff !== 0) return gradeDiff;
  const scoreDiff = Number(b.signal_score || 0) - Number(a.signal_score || 0);
  return scoreDiff !== 0 ? scoreDiff : (Date.parse(b.first_seen_at || '') || 0) - (Date.parse(a.first_seen_at || '') || 0);
}

export interface EntityLinkRow {
  source_handle: string;
  target_handle: string;
  link_type: string;
  confidence: number;
  evidence_json: string;
  discovered_by_agent: string;
  updated_at: string;
}

/**
 * Loads `entity_links` for an unlocked project and, when `!opts.isPro`, drops any link
 * whose peer project is currently within the 48h Pro-exclusive paywall window.
 */
export function loadPaywallSafeEntityLinks(
  intelDb: DatabaseSync,
  projectHandle: string,
  opts: { isPro: boolean; nowMs: number }
): EntityLinkRow[] {
  const rawLinks = intelDb
    .prepare(
      `SELECT source_handle, target_handle, link_type, confidence, evidence_json, discovered_by_agent, updated_at
       FROM entity_links
       WHERE source_handle = ? OR target_handle = ?
       ORDER BY confidence DESC
       LIMIT 30`
    )
    .all(projectHandle, projectHandle) as unknown as EntityLinkRow[];

  if (opts.isPro || rawLinks.length === 0) {
    return rawLinks;
  }

  const selfLower = projectHandle.toLowerCase();
  const peerStmt = intelDb.prepare(
    `SELECT first_seen_at, created_at, grade, pool_tier, first_seen_followers, current_followers
     FROM projects
     WHERE LOWER(handle) = LOWER(?)
     LIMIT 1`
  );
  const lockCache = new Map<string, boolean>();

  return rawLinks.filter((link) => {
    const src = String(link.source_handle || '');
    const dst = String(link.target_handle || '');
    const peer = src.toLowerCase() === selfLower ? dst : src;
    const peerLower = peer.toLowerCase();
    if (!peerLower || peerLower === selfLower) return true;

    let locked = lockCache.get(peerLower);
    if (locked === undefined) {
      const peerRow = peerStmt.get(peer) as
        | {
            first_seen_at?: string;
            created_at?: string;
            grade?: string;
            pool_tier?: string;
            first_seen_followers?: number | null;
            current_followers?: number | null;
          }
        | undefined;
      locked = peerRow
        ? evaluateProjectPaywall(
            {
              first_seen_at: peerRow.first_seen_at,
              created_at: peerRow.created_at,
              grade: peerRow.grade,
              pool_tier: peerRow.pool_tier,
              first_seen_followers: peerRow.first_seen_followers,
              followers: peerRow.current_followers,
            },
            { isPro: false, nowMs: opts.nowMs }
          ).locked
        : false;
      lockCache.set(peerLower, locked);
    }
    return !locked;
  });
}

/**
 * Loads `project_team_members` and filters `other_projects` through Free/Pro paywall rules.
 */
export function loadPaywallSafeTeamMembers(
  intelDb: DatabaseSync,
  projectHandle: string,
  opts: { lang: 'zh' | 'en'; isPro: boolean; nowMs: number }
) {
  const isEn = opts.lang === 'en';
  try {
    const teamRepo = new ProjectTeamRepository(intelDb);
    return teamRepo.listByProject(projectHandle).map((m) => ({
      person_handle: m.person_handle, display_name: m.display_name || m.person_handle, role: m.role,
      role_label: isEn ? m.role_label_en : m.role_label_zh, role_label_zh: m.role_label_zh, role_label_en: m.role_label_en,
      bio: sanitizeUserFacingText(m.bio, { lang: opts.lang }), followers: m.followers, confidence: m.confidence,
      bidirectional_verified: m.bidirectional_verified, source: m.source, evidence_url: m.evidence_url,
      other_projects: teamRepo
        .listOtherProjectsByPerson(m.person_handle, projectHandle)
        .filter((p) => !evaluateProjectPaywall(
          { first_seen_at: p.first_seen_at, grade: p.grade, pool_tier: p.pool_tier, first_seen_followers: p.first_seen_followers, followers: p.current_followers },
          { isPro: opts.isPro, nowMs: opts.nowMs },
        ).locked)
        .map((p) => ({ handle: p.handle, display_name: p.display_name, grade: p.grade, pool_tier: p.pool_tier })),
    }));
  } catch { return []; }
}

export function loadProjectSignalTimeline(intelDb: DatabaseSync, projectHandle: string, limit = 12) {
  const cleanHandle = String(projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!cleanHandle) return [];
  try {
    const fetchLimit = Math.min(48, Math.max(limit * 3, 24));
    const rows = intelDb.prepare(
      `SELECT * FROM signal_pool
       WHERE LOWER(project_handle) = LOWER(?)
         AND certainty != 'noise'
         AND COALESCE(pool_status, '') != 'dismissed'
       ORDER BY event_occurred_at DESC, created_at DESC
       LIMIT ?`,
    ).all(cleanHandle, fetchLimit) as unknown as SignalPoolRecord[];
    const seen = new Set<string>();
    const out: Array<Record<string, unknown>> = [];
    for (const s of rows) {
      const hasZh = Boolean(String(s.summary_zh || '').trim() || String(s.title_zh || '').trim());
      if (hasZh ? (isPlaceholderNoiseText(s.summary_zh) && isPlaceholderNoiseText(s.title_zh)) : isPlaceholderNoiseText(s.summary_en)) continue;
      if (isPlaceholderNoiseText(s.summary_zh) && /\[项目档案\]/.test(String(s.summary_zh || ''))) continue;
      const titleZh = stripGenericSignalTitle(sanitizeUserFacingText(cleanInspectorSignalSummary(s.title_zh), { lang: 'zh' }));
      const titleEn = stripGenericSignalTitle(sanitizeUserFacingText(cleanInspectorSignalSummary(s.title_en), { lang: 'en' }));
      const summaryZh = isPlaceholderNoiseText(s.summary_zh) ? '' : sanitizeUserFacingText(cleanInspectorSignalSummary(s.summary_zh), { lang: 'zh' });
      const summaryEn = isPlaceholderNoiseText(s.summary_en) ? '' : sanitizeUserFacingText(cleanInspectorSignalSummary(s.summary_en), { lang: 'en' });
      const fp = (summaryZh || titleZh || summaryEn || titleEn).toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 48);
      if (!fp || seen.has(fp)) continue;
      seen.add(fp);
      const isAlert = s.certainty === 'security_alert', isConf = s.certainty === 'confirmed_actionable', isTease = s.certainty === 'uncertain_teaser';
      out.push({
        id: s.id, occurred_at: s.event_occurred_at, sequence_no: out.length + 1,
        certainty: s.certainty, pool_status: s.pool_status, translation_quality: s.translation_quality,
        signal_type_zh: isAlert ? '安全预警' : isConf ? '确定动态' : isTease ? '不确定预告' : '日常互动',
        signal_type_en: isAlert ? 'Security Alert' : isConf ? 'Confirmed' : isTease ? 'Uncertain Teaser' : 'Routine',
        title_zh: titleZh, title_en: titleEn, summary_zh: summaryZh, summary_en: summaryEn,
        raw_text: cleanSignalDebugText(s.raw_text), parent_context_text: cleanSignalDebugText(s.parent_context_text),
        push_reason: cleanInspectorSignalSummary(s.push_reason), evidence_url: s.source_url || s.action_url,
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch { return []; }
}

export interface ProjectLatestSignalSummary {
  id: string; title_zh: string; title_en: string; summary_zh: string; summary_en: string;
  occurred_at: string; source_url: string; certainty: string;
}

export function loadLatestSignalsByHandles(intelDb: DatabaseSync, handles: string[]): Map<string, ProjectLatestSignalSummary> {
  const out = new Map<string, ProjectLatestSignalSummary>();
  const unique = Array.from(new Set(handles.map((h) => h.trim().toLowerCase()).filter(Boolean)));
  if (unique.length === 0) return out;
  try {
    const placeholders = unique.map(() => '?').join(',');
    const rows = intelDb.prepare(
      `SELECT id, LOWER(project_handle) AS h, certainty, title_zh, title_en, summary_zh, summary_en, event_occurred_at, source_url, action_url
       FROM signal_pool
       WHERE LOWER(project_handle) IN (${placeholders}) AND certainty != 'noise' AND COALESCE(pool_status, '') != 'dismissed'
       ORDER BY event_occurred_at DESC, created_at DESC`,
    ).all(...unique) as Array<Record<string, unknown>>;
    for (const r of rows) {
      const h = String(r.h || '');
      if (!h || out.has(h)) continue;
      const rawTz = String(r.title_zh || ''), rawSz = String(r.summary_zh || ''), rawSe = String(r.summary_en || '');
      const hasZh = Boolean(rawSz.trim() || rawTz.trim());
      if (hasZh ? (isPlaceholderNoiseText(rawTz) && isPlaceholderNoiseText(rawSz)) : isPlaceholderNoiseText(rawSe)) continue;
      out.set(h, {
        id: String(r.id || ''),
        title_zh: stripGenericSignalTitle(sanitizeUserFacingText(cleanInspectorSignalSummary(rawTz), { lang: 'zh' })),
        title_en: stripGenericSignalTitle(sanitizeUserFacingText(cleanInspectorSignalSummary(String(r.title_en || '')), { lang: 'en' })),
        summary_zh: isPlaceholderNoiseText(rawSz) ? '' : sanitizeUserFacingText(cleanInspectorSignalSummary(rawSz), { lang: 'zh' }),
        summary_en: isPlaceholderNoiseText(rawSe) ? '' : sanitizeUserFacingText(cleanInspectorSignalSummary(rawSe), { lang: 'en' }),
        occurred_at: String(r.event_occurred_at || ''),
        source_url: String(r.source_url || r.action_url || ''),
        certainty: String(r.certainty || 'uncertain_teaser'),
      });
    }
  } catch { /* ignore */ }
  return out;
}

export function selectNextMilestoneForProject(
  milestones: Array<CalendarMilestoneLike & Record<string, unknown>>,
  nowMs: number,
) {
  let best: { id: unknown; stage_name_zh: string; stage_name_en: string; starts_at: string | null; ends_at: string | null; status: string; rankMs: number } | null = null;
  for (const m of milestones) {
    const status = resolveMilestoneStatus(m, nowMs);
    if (status === 'ended') continue;
    if (
      isMilestoneExpiredByTextOrDate(
        {
          status,
          starts_at: m.starts_at ? String(m.starts_at) : null,
          ends_at: m.ends_at ? String(m.ends_at) : null,
          stage_name: String(m.stage_name_zh || m.stage_name || ''),
          time_label: String(m.time_label_zh || m.time_label || ''),
        },
        nowMs,
      )
    ) {
      continue;
    }
    const targetMs = Date.parse(String(m.starts_at || m.ends_at || '')) || Number.MAX_SAFE_INTEGER;
    const rankMs = status === 'live' ? 0 : status === 'ongoing' ? 1 : targetMs;
    if (!best || rankMs < best.rankMs) {
      best = {
        id: m.id ?? null,
        stage_name_zh: cleanMilestoneCopy(String(m.stage_name_zh || ''), nowMs),
        stage_name_en: cleanMilestoneCopy(String(m.stage_name_en || m.stage_name_zh || ''), nowMs),
        starts_at: m.starts_at ? String(m.starts_at) : null,
        ends_at: m.ends_at ? String(m.ends_at) : null,
        status,
        rankMs,
      };
    }
  }
  if (!best) return null;
  return {
    id: best.id,
    stage_name_zh: best.stage_name_zh,
    stage_name_en: best.stage_name_en,
    starts_at: best.starts_at,
    ends_at: best.ends_at,
    status: best.status,
  };
}
