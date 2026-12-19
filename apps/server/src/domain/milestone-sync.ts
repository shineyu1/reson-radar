/**
 * Reson V2.1 — Stage-Time -> `project_milestones` Mandatory Sync & Layer 5 Notification Linkage (`<= 260` lines).
 * 1. Extracts explicit deterministic dates / ranges from project `window_text_zh`, `stage`,
 *    `campaign_summary_zh`, and `one_liner_zh` and upserts them into `project_milestones`.
 * 2. Provides one-time `backfillAllCuratedMilestonesOnce` so Action Calendar is always populated.
 * 3. Dispatches Layer 5 idempotent alerts (12h / 1h countdown & Level 3/4 urgent window)
 *    while strictly NEVER back-sending expired windows.
 */

import type { DatabaseSync } from 'node:sqlite';
import { enqueueDeliveryEvent } from '../delivery/outbox.js';
import { parseRawTimestampMs, resolveMilestoneStatus } from './calendar-utils.js';
import { recordProjectMaterialUpdate } from './project-material-update.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export interface ExtractedStageWindow {
  stageKey: string;
  stageNameZh: string;
  stageNameEn: string;
  startsAt: string | null;
  endsAt: string | null;
  status: 'upcoming' | 'ongoing' | 'ended';
  timeLabelZh: string;
  timeLabelEn: string;
}

const MONTH_MAP: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

function buildIsoWithTz(
  year: number,
  month: number,
  day: number,
  hour = 12,
  minute = 0,
  tzToken?: string | null,
): string | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const tz = String(tzToken || '').trim().toUpperCase();
  if (tz === 'Z' || tz === 'UTC') {
    const ms = Date.UTC(year, month - 1, day, hour, minute, 0);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  const offsetMatch = tz.match(/^([+-])(\d{2}):?(\d{2})$/);
  if (offsetMatch) {
    const sign = offsetMatch[1] === '+' ? 1 : -1;
    const offsetMin = sign * (Number(offsetMatch[2]) * 60 + Number(offsetMatch[3]));
    const ms = Date.UTC(year, month - 1, day, hour, minute, 0) - offsetMin * 60_000;
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
  }
  // Default: convert UTC+8 wall clock to UTC ISO
  const ms = Date.UTC(year, month - 1, day, hour - 8, minute, 0);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function inferYearForMonthDay(month: number, day: number, refMs: number): number {
  const ref = new Date(refMs);
  const y = ref.getUTCFullYear();
  const cand = Date.UTC(y, month - 1, day);
  if (cand < refMs - 120 * DAY_MS) return y + 1;
  return y;
}

function extractIsoDatesFromText(text: string, refMs: number): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  const push = (iso: string | null) => {
    if (!iso) return;
    const dayKey = iso.slice(0, 16);
    if (!seen.has(dayKey)) { seen.add(dayKey); found.push(iso); }
  };

  // 1. YYYY-MM-DD or YYYY/MM/DD (with optional HH:MM and optional Z / UTC / ±HH:MM)
  for (const m of text.matchAll(/\b(202[4-9])[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s]+(\d{1,2}):(\d{2})(?::\d{2})?(?:\.\d+)?(?:\s*(Z|UTC|[+-]\d{2}:?\d{2}))?)?/gi)) {
    push(buildIsoWithTz(Number(m[1]), Number(m[2]), Number(m[3]), m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0, m[6]));
  }

  // 2. Chinese dates: 2026年12月10日 or 12月10日 (optional 20:00 + optional UTC)
  for (const m of text.matchAll(/(?:(202[4-9])\s*年\s*)?(\d{1,2})\s*月\s*(\d{1,2})\s*[日号](?:\s*(?:UTC|BJ|北京时间)?\s*(\d{1,2}):(\d{2})(?:\s*(UTC|Z))?)?/gi)) {
    const mon = Number(m[2]);
    const day = Number(m[3]);
    const yr = m[1] ? Number(m[1]) : inferYearForMonthDay(mon, day, refMs);
    const hasUtc = Boolean(m[6] || /\bUTC\b/i.test(m[0]));
    push(buildIsoWithTz(yr, mon, day, m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0, hasUtc ? 'UTC' : null));
  }

  // 3. English dates: Dec 10, 2026 / December 10
  for (const m of text.matchAll(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(202[4-9]))?(?:\s+(\d{1,2}):(\d{2})(?:\s*(UTC|Z))?)?/gi)) {
    const mon = MONTH_MAP[m[1]!.toLowerCase()];
    const day = Number(m[2]);
    if (!mon) continue;
    const yr = m[3] ? Number(m[3]) : inferYearForMonthDay(mon, day, refMs);
    push(buildIsoWithTz(yr, mon, day, m[4] ? Number(m[4]) : 12, m[5] ? Number(m[5]) : 0, m[6]));
  }

  return found.sort();
}

export function extractDeterministicDateWindows(
  input: { windowText?: string | null; stage?: string | null; campaignSummary?: string | null; oneLiner?: string | null },
  nowMs = Date.now(),
): ExtractedStageWindow[] {
  const combined = [input.windowText || '', input.stage || '', input.campaignSummary || '', input.oneLiner || '']
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' | ');
  if (!combined) return [];

  const dates = extractIsoDatesFromText(combined, nowMs);
  if (dates.length === 0) return [];

  const isDeadlineCue = /截止|结束|快照|deadline|ends?\b|closes?\b|snapshot|最后/i.test(combined);
  const stageLabel =
    String(input.windowText || input.stage || '').trim().slice(0, 64) || '关键活动窗口';

  let startsAt: string | null = null;
  let endsAt: string | null = null;
  if (dates.length >= 2) {
    startsAt = dates[0]!;
    endsAt = dates[dates.length - 1]!;
  } else if (isDeadlineCue) {
    endsAt = dates[0]!;
  } else {
    startsAt = dates[0]!;
  }

  const startMs = startsAt ? Date.parse(startsAt) : NaN;
  const endMs = endsAt ? Date.parse(endsAt) : NaN;
  let status: 'upcoming' | 'ongoing' | 'ended' = 'upcoming';
  if (Number.isFinite(endMs) && endMs < nowMs) status = 'ended';
  else if (Number.isFinite(startMs) && startMs <= nowMs) status = 'ongoing';

  const anchorDate = (startsAt || endsAt || '').slice(0, 10);
  const stageKey = `stage_sync_${anchorDate.replace(/-/g, '')}`;
  const timeLabelZh =
    startsAt && endsAt
      ? `${startsAt.slice(5, 10)} ~ ${endsAt.slice(5, 10)}`
      : endsAt
        ? `截止 ${endsAt.slice(5, 10)}`
        : `${startsAt!.slice(5, 10)} 开启`;

  return [
    {
      stageKey,
      stageNameZh: stageLabel,
      stageNameEn: stageLabel,
      startsAt,
      endsAt,
      status,
      timeLabelZh,
      timeLabelEn: timeLabelZh,
    },
  ];
}

export function syncProjectStageTimeToMilestones(
  intelDb: DatabaseSync,
  proj: {
    handle: string;
    window_text_zh?: string | null;
    stage?: string | null;
    campaign_summary_zh?: string | null;
    one_liner_zh?: string | null;
    website_url?: string | null;
  },
  nowMs = Date.now(),
): { upserted: number } {
  const handle = String(proj.handle || '').trim();
  if (!handle) return { upserted: 0 };
  const windows = extractDeterministicDateWindows(
    {
      windowText: proj.window_text_zh,
      stage: proj.stage,
      campaignSummary: proj.campaign_summary_zh,
      oneLiner: proj.one_liner_zh,
    },
    nowMs,
  );
  if (windows.length === 0) return { upserted: 0 };

  const nowIso = new Date(nowMs).toISOString();
  let upserted = 0;
  for (const w of windows) {
    if (w.status === 'ended') continue;
    const anchorDay = (w.startsAt || w.endsAt || '').slice(0, 10);
    const existing = intelDb
      .prepare(
        `SELECT id FROM project_milestones
         WHERE LOWER(project_handle) = LOWER(?)
           AND (stage_key = ? OR SUBSTR(COALESCE(starts_at, ''), 1, 10) = ? OR SUBSTR(COALESCE(ends_at, ''), 1, 10) = ?)
         LIMIT 1`,
      )
      .get(handle, w.stageKey, anchorDay, anchorDay) as { id?: number } | undefined;

    if (existing?.id) {
      intelDb
        .prepare(
          `UPDATE project_milestones
           SET stage_name_zh = COALESCE(NULLIF(?, ''), stage_name_zh),
               starts_at = COALESCE(?, starts_at),
               ends_at = COALESCE(?, ends_at),
               status = ?, time_label_zh = ?, updated_at = ?
           WHERE id = ?`,
        )
        .run(w.stageNameZh, w.startsAt, w.endsAt, w.status, w.timeLabelZh, nowIso, existing.id);
    } else {
      intelDb
        .prepare(
          `INSERT INTO project_milestones (
             project_handle, stage_key, stage_name_zh, stage_name_en,
             starts_at, ends_at, time_label_zh, time_label_en,
             status, entry_url, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          handle, w.stageKey, w.stageNameZh, w.stageNameEn,
          w.startsAt, w.endsAt, w.timeLabelZh, w.timeLabelEn,
          w.status, String(proj.website_url || ''), nowIso, nowIso,
        );
      recordProjectMaterialUpdate(intelDb, handle, {
        kind: 'milestone_window',
        reasonZh: `新增参与窗口：${w.stageNameZh}`.slice(0, 24),
        occurredAtIso: nowIso,
      });
    }
    upserted += 1;
  }
  return { upserted };
}

export function backfillAllCuratedMilestonesOnce(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): { scanned: number; upserted: number } {
  const rows = intelDb
    .prepare(
      `SELECT handle, COALESCE(window_text_zh, '') AS window_text_zh, COALESCE(stage, '') AS stage,
              COALESCE(campaign_summary_zh, '') AS campaign_summary_zh,
              COALESCE(one_liner_zh, '') AS one_liner_zh, COALESCE(website_url, '') AS website_url
       FROM projects
       WHERE pool_tier IN ('featured', 'tracked', 'observation')
         AND UPPER(grade) IN ('S', 'A', 'B')`,
    )
    .all() as Array<{
    handle: string; window_text_zh: string; stage: string;
    campaign_summary_zh: string; one_liner_zh: string; website_url: string;
  }>;
  let upserted = 0;
  for (const r of rows) {
    upserted += syncProjectStageTimeToMilestones(intelDb, r, nowMs).upserted;
  }
  return { scanned: rows.length, upserted };
}

/**
 * Layer 5 Notification Pool Linkage:
 * Dispatches idempotent 12h / 1h countdown & urgent window alerts for Level 3 / Level 4 projects.
 * Strictly NEVER back-sends expired events (`targetMs < nowMs - 30m`).
 */
export function dispatchLevel3And4MilestoneAlerts(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): { scanned: number; enqueued: number; skipped_expired: number } {
  const rows = intelDb
    .prepare(
      `SELECT m.id, m.project_handle, m.stage_key, m.stage_name_zh, m.stage_name_en,
              m.starts_at, m.ends_at, m.status, m.entry_url,
              p.display_name, p.pool_tier, p.grade, p.website_url
       FROM project_milestones m
       INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
       WHERE p.pool_tier IN ('featured', 'tracked')
         AND LOWER(COALESCE(m.status, '')) != 'ended'`,
    )
    .all() as Array<{
    id: number; project_handle: string; stage_key: string; stage_name_zh: string; stage_name_en: string;
    starts_at: string | null; ends_at: string | null; status: string; entry_url: string;
    display_name: string; pool_tier: string; grade: string; website_url: string;
  }>;

  let enqueued = 0;
  let skippedExpired = 0;

  for (const r of rows) {
    if (resolveMilestoneStatus(r, nowMs) === 'ended') {
      skippedExpired += 1;
      continue;
    }
    const startMs = parseRawTimestampMs(r.starts_at, nowMs);
    const endMs = parseRawTimestampMs(r.ends_at, nowMs);
    const targetMs = startMs ?? endMs;
    if (targetMs === null) continue;

    // Never back-send expired windows (>30m in the past)
    if (targetMs < nowMs - 30 * 60_000) {
      skippedExpired += 1;
      continue;
    }

    const diffMs = targetMs - nowMs;
    let bucket: '1h' | '12h' | null = null;
    if (diffMs <= 90 * 60_000 && diffMs >= -30 * 60_000) bucket = '1h';
    else if (diffMs <= 12.5 * HOUR_MS && diffMs > 90 * 60_000) bucket = '12h';
    if (!bucket) continue;

    const dedupKey = `l5_milestone:${r.project_handle.toLowerCase()}:${r.stage_key}:${bucket}:${new Date(targetMs).toISOString().slice(0, 13)}`;
    const name = r.display_name || r.project_handle;
    const prefix = bucket === '1h' ? '⏰ 1小时倒计时急报' : '📅 12小时窗口预警';
    const res = enqueueDeliveryEvent(appDb, {
      dedupKey,
      eventType: 'fast_alert',
      projectHandle: r.project_handle,
      titleZh: `${prefix}：${name} — ${r.stage_name_zh || '关键窗口'}`,
      titleEn: `${bucket === '1h' ? '1h Alert' : '12h Reminder'}: ${name} — ${r.stage_name_en || r.stage_name_zh || 'Milestone'}`,
      summaryZh: `${r.pool_tier === 'tracked' ? '[4级钦定追踪] ' : '[3级临战窗口] '}${r.stage_name_zh || '关键窗口'} 即将触发，请及时确认官方入口。`,
      summaryEn: `${r.stage_name_en || r.stage_name_zh || 'Window'} is approaching; verify official entry.`,
      actionUrl: r.entry_url || r.website_url || `https://x.com/${r.project_handle}`,
      showClaimButton: false,
      nowMs,
    });
    enqueued += res.enqueued;
  }

  return { scanned: rows.length, enqueued, skipped_expired: skippedExpired };
}
