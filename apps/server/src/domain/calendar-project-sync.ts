/**
 * Calendar <-> Project Discover Synchronization Helpers.
 * Guarantees 100% parity between "项目精选" (`48h急件` / `进行中`) and `/api/v1/calendar`:
 * 1. Case-insensitive JOIN on `LOWER(p.handle) = LOWER(m.project_handle)`
 * 2. Excludes `ended`/`cancelled` milestones & orders dated milestones before TBA so active windows are never truncated
 * 3. Synthesizes calendar rows for in-pool curated/tracked projects whose active 48h urgent or ongoing window
 *    lives on `projects` (`window_text_zh`, `stage`, `campaign_summary_zh`, `pool_level=3`) without a `project_milestones` row
 */

import type { DatabaseSync } from 'node:sqlite';
import { extractTextDeadlines } from '@reson/tools';
import {
  CONTINUOUS_OPEN_STAGE_RE,
  NON_ACTIONABLE_STAGE_RE,
  TBA_UNSCHEDULED_RE,
  evaluateUrgent48hProject,
} from './calendar-utils.js';
import { extractDeterministicDateWindows } from './milestone-sync.js';

export interface MilestoneWithProject {
  id: number | string;
  project_handle: string;
  stage_key: string;
  stage_name_zh: string;
  stage_name_en: string;
  starts_at: string | null;
  ends_at: string | null;
  previous_starts_at: string | null;
  time_label_zh: string;
  time_label_en: string;
  status: string;
  entry_url: string;
  display_name: string;
  chain_slug: string;
  chain_label: string;
  grade: string;
  pool_tier: string;
  first_seen_at: string;
  first_seen_followers: number | null;
  current_followers: number | null;
  avatar_url: string | null;
  website_url: string | null;
  cost_breakdown_json: string | null;
  how_to_play_zh: string | null;
  one_liner_zh: string | null;
  window_text_zh?: string | null;
  window_text_en?: string | null;
  project_stage?: string | null;
  campaign_summary_zh?: string | null;
}

interface ProjectFallbackRow {
  handle: string;
  display_name: string;
  chain_slug: string;
  chain_label: string;
  grade: string;
  pool_tier: string;
  pool_level: number;
  first_seen_at: string;
  first_seen_followers: number | null;
  current_followers: number | null;
  avatar_url: string | null;
  website_url: string | null;
  cost_breakdown_json: string | null;
  how_to_play_zh: string | null;
  one_liner_zh: string | null;
  one_liner_en: string | null;
  stage: string | null;
  window_text_zh: string | null;
  window_text_en: string | null;
  campaign_summary_zh: string | null;
}

function getProjectColumns(intelDb: DatabaseSync): Set<string> {
  try {
    const cols = intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>;
    return new Set(cols.map((c) => String(c.name || '').toLowerCase()));
  } catch {
    return new Set();
  }
}

export function loadActiveCalendarMilestoneRows(intelDb: DatabaseSync): MilestoneWithProject[] {
  const cols = getProjectColumns(intelDb);
  const optWinZh = cols.has('window_text_zh') ? 'p.window_text_zh' : `'' AS window_text_zh`;
  const optWinEn = cols.has('window_text_en') ? 'p.window_text_en' : `'' AS window_text_en`;
  const optStage = cols.has('stage') ? 'p.stage AS project_stage' : `'' AS project_stage`;
  const optCamp = cols.has('campaign_summary_zh') ? 'p.campaign_summary_zh' : `'' AS campaign_summary_zh`;

  return intelDb
    .prepare(`
      SELECT m.*, p.display_name, p.chain_slug, p.chain_label, p.grade, p.pool_tier,
             p.first_seen_at, p.first_seen_followers, p.current_followers,
             p.avatar_url, p.website_url, p.cost_breakdown_json, p.how_to_play_zh, p.one_liner_zh,
             ${optWinZh}, ${optWinEn}, ${optStage}, ${optCamp}
      FROM project_milestones m
      INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
      WHERE p.pool_tier IN ('observation', 'featured', 'tracked')
        AND LOWER(COALESCE(m.status, '')) NOT IN ('ended', 'cancelled')
      ORDER BY CASE WHEN COALESCE(m.starts_at, m.ends_at, '') = '' THEN 1 ELSE 0 END ASC,
               COALESCE(m.starts_at, m.ends_at) ASC,
               m.id ASC
      LIMIT 2000
    `)
    .all() as unknown as MilestoneWithProject[];
}

export function loadSynthesizedProjectCalendarRows(
  intelDb: DatabaseSync,
  nowMs: number,
  coveredHandles: ReadonlySet<string>,
): MilestoneWithProject[] {
  const cols = getProjectColumns(intelDb);
  const optPoolLevel = cols.has('pool_level') ? 'COALESCE(pool_level, 0) AS pool_level' : '0 AS pool_level';
  const optStage = cols.has('stage') ? `COALESCE(stage, '') AS stage` : `'' AS stage`;
  const optWinZh = cols.has('window_text_zh') ? `COALESCE(window_text_zh, '') AS window_text_zh` : `'' AS window_text_zh`;
  const optWinEn = cols.has('window_text_en') ? `COALESCE(window_text_en, '') AS window_text_en` : `'' AS window_text_en`;
  const optCamp = cols.has('campaign_summary_zh') ? `COALESCE(campaign_summary_zh, '') AS campaign_summary_zh` : `'' AS campaign_summary_zh`;
  const optOneEn = cols.has('one_liner_en') ? `COALESCE(one_liner_en, '') AS one_liner_en` : `'' AS one_liner_en`;

  const projects = intelDb
    .prepare(`
      SELECT handle, display_name, chain_slug, chain_label, grade, pool_tier, ${optPoolLevel},
             first_seen_at, first_seen_followers, current_followers,
             avatar_url, website_url, cost_breakdown_json, how_to_play_zh, one_liner_zh, ${optOneEn},
             ${optStage}, ${optWinZh}, ${optWinEn}, ${optCamp}
      FROM projects
      WHERE pool_tier IN ('featured', 'tracked')
        AND UPPER(grade) IN ('S', 'A', 'B')
      LIMIT 2000
    `)
    .all() as unknown as ProjectFallbackRow[];

  const out: MilestoneWithProject[] = [];

  for (const p of projects) {
    const hLower = String(p.handle || '').trim().toLowerCase();
    if (!hLower || coveredHandles.has(hLower)) continue;

    const stage = String(p.stage || '').trim();
    const winZh = String(p.window_text_zh || '').trim();
    const winEn = String(p.window_text_en || '').trim();
    const campZh = String(p.campaign_summary_zh || '').trim();
    const oneZh = String(p.one_liner_zh || '').trim();

    // 1. Check explicit dated windows (including <=48h urgent countdowns)
    const extracted = extractDeterministicDateWindows(
      { windowText: winZh, stage, campaignSummary: campZh, oneLiner: oneZh },
      nowMs,
    ).filter((w) => w.status !== 'ended');

    if (extracted.length > 0) {
      const w = extracted[0]!;
      out.push({
        id: `proj_sync_${hLower}_${w.stageKey}`,
        project_handle: p.handle,
        stage_key: w.stageKey,
        stage_name_zh: w.stageNameZh,
        stage_name_en: winEn || w.stageNameEn,
        starts_at: w.startsAt,
        ends_at: w.endsAt,
        previous_starts_at: null,
        time_label_zh: w.timeLabelZh,
        time_label_en: w.timeLabelEn,
        status: w.status,
        entry_url: p.website_url || '',
        display_name: p.display_name || p.handle,
        chain_slug: p.chain_slug,
        chain_label: p.chain_label,
        grade: p.grade,
        pool_tier: p.pool_tier,
        first_seen_at: p.first_seen_at,
        first_seen_followers: p.first_seen_followers,
        current_followers: p.current_followers,
        avatar_url: p.avatar_url,
        website_url: p.website_url,
        cost_breakdown_json: p.cost_breakdown_json,
        how_to_play_zh: p.how_to_play_zh,
        one_liner_zh: p.one_liner_zh,
        window_text_zh: winZh,
        window_text_en: winEn,
        project_stage: stage,
        campaign_summary_zh: campZh,
      });
      continue;
    }

    const urgentEval = evaluateUrgent48hProject(
      { handle: p.handle, pool_tier: p.pool_tier, grade: p.grade, stage, window_text: winZh, one_liner: oneZh },
      nowMs,
      [],
    );
    if (urgentEval.isUrgent48h && urgentEval.targetIso) {
      const isDeadline = urgentEval.targetKind === 'deadline';
      out.push({
        id: `proj_urgent_${hLower}`,
        project_handle: p.handle,
        stage_key: 'project_urgent_window',
        stage_name_zh: (winZh || stage || '48h 关键窗口').slice(0, 64),
        stage_name_en: (winEn || winZh || stage || '48h Urgent Window').slice(0, 64),
        starts_at: isDeadline ? null : urgentEval.targetIso,
        ends_at: isDeadline ? urgentEval.targetIso : null,
        previous_starts_at: null,
        time_label_zh: winZh || '48h 急件窗口',
        time_label_en: winEn || '48h Urgent Window',
        status: isDeadline ? 'live' : 'upcoming',
        entry_url: p.website_url || '',
        display_name: p.display_name || p.handle,
        chain_slug: p.chain_slug,
        chain_label: p.chain_label,
        grade: p.grade,
        pool_tier: p.pool_tier,
        first_seen_at: p.first_seen_at,
        first_seen_followers: p.first_seen_followers,
        current_followers: p.current_followers,
        avatar_url: p.avatar_url,
        website_url: p.website_url,
        cost_breakdown_json: p.cost_breakdown_json,
        how_to_play_zh: p.how_to_play_zh,
        one_liner_zh: p.one_liner_zh,
        window_text_zh: winZh,
        window_text_en: winEn,
        project_stage: stage,
        campaign_summary_zh: campZh,
      });
      continue;
    }

    // 2. Check explicit ongoing active participation window (pool_level=3 or continuous-open cue)
    const corpus = [stage, winZh, campZh].filter(Boolean).join(' ');
    const fullBlob = [corpus, oneZh].filter(Boolean).join(' ');
    if (stage && NON_ACTIONABLE_STAGE_RE.test(stage)) continue;
    const textDeadlines = extractTextDeadlines(fullBlob, nowMs);
    if (textDeadlines.length > 0 && textDeadlines.every((d) => d.expired)) continue;
    const isTbaOnly = Boolean(winZh && TBA_UNSCHEDULED_RE.test(winZh) && !CONTINUOUS_OPEN_STAGE_RE.test(corpus));
    if (isTbaOnly) continue;

    const hasExplicitOngoingWindow =
      Number(p.pool_level || 0) === 3 ||
      (Boolean(corpus) && CONTINUOUS_OPEN_STAGE_RE.test(corpus));
    if (!hasExplicitOngoingWindow) continue;

    const stageHeadlineZh = (winZh || stage || campZh || oneZh || '活动进行中').slice(0, 64);
    const stageHeadlineEn = (winEn || stageHeadlineZh).slice(0, 64);
    out.push({
      id: `proj_ongoing_${hLower}`,
      project_handle: p.handle,
      stage_key: 'project_ongoing_window',
      stage_name_zh: stageHeadlineZh,
      stage_name_en: stageHeadlineEn,
      starts_at: null,
      ends_at: null,
      previous_starts_at: null,
      time_label_zh: winZh || '进行中',
      time_label_en: winEn || 'Ongoing',
      status: 'ongoing',
      entry_url: p.website_url || '',
      display_name: p.display_name || p.handle,
      chain_slug: p.chain_slug,
      chain_label: p.chain_label,
      grade: p.grade,
      pool_tier: p.pool_tier,
      first_seen_at: p.first_seen_at,
      first_seen_followers: p.first_seen_followers,
      current_followers: p.current_followers,
      avatar_url: p.avatar_url,
      website_url: p.website_url,
      cost_breakdown_json: p.cost_breakdown_json,
      how_to_play_zh: p.how_to_play_zh,
      one_liner_zh: p.one_liner_zh,
      window_text_zh: winZh,
      window_text_en: winEn,
      project_stage: stage,
      campaign_summary_zh: campZh,
    });
  }

  return out;
}
