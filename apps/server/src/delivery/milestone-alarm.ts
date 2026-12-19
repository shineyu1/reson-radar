/**
 * Millisecond Precision Milestone Alarm Engine (`setTimeout`).
 * - Time-injectable (`nowMs`) for deterministic testing with ZERO dependency on wall-clock dates.
 * - Strictly enforces: `starts_at` without `ends_at` => `ongoing` (NEVER `ended`!).
 * - Respects user `stop_ddl_reminders = 1` (automatically set when user clicks `claimed`).
 * - Deduplicates via `app.db` `user_milestone_reminders(UNIQUE(user_id, milestone_id, bucket))`.
 * - Fires buckets: `T-1h`, `T-15m`, `live`, `end_1h`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { SignalPoolRepository } from '@reson/db';
import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from '../domain/calendar-utils.js';
import {
  classifyMilestoneCertainty,
  formatIsoToUtc8Label,
  lookupProjectContext,
  normalizeTimezonesToUtc8,
} from '../signal-pipeline/index.js';
import { enqueueDeliveryEvent } from './outbox.js';
import { formatCleanCardTitleTag } from './pod4-push-guard.js';

const MIN_MS = 60_000;

export type AlarmBucket = 'T-1h' | 'T-15m' | 'live' | 'end_1h';

export interface MilestoneRow extends CalendarMilestoneLike {
  id: number;
  project_handle: string;
  stage_key: string;
  stage_name_zh: string;
  stage_name_en: string;
  starts_at: string | null;
  ends_at: string | null;
  time_label_zh: string;
  time_label_en: string;
  status: string;
  entry_url: string;
}

export interface ScheduledAlarmItem {
  scheduleKey: string;
  milestoneId: number;
  projectHandle: string;
  stageKey: string;
  stageNameZh: string;
  stageNameEn: string;
  bucket: AlarmBucket;
  triggerMs: number;
  delayMs: number;
}

export function evaluateMilestoneAlarmBuckets(
  milestone: CalendarMilestoneLike,
  nowMs = Date.now(),
  alreadyReminded: Set<string> = new Set()
): AlarmBucket[] {
  const clockMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const status = resolveMilestoneStatus(milestone, clockMs);
  if (status === 'ended') return [];

  const startMs = parseRawTimestampMs(milestone.starts_at ?? milestone.start_time_iso, clockMs);
  const endMs = parseRawTimestampMs(milestone.ends_at ?? milestone.end_time_iso, clockMs);
  const due: AlarmBucket[] = [];

  if (startMs !== null) {
    const diffStart = startMs - clockMs;
    if (diffStart > 17 * MIN_MS && diffStart <= 65 * MIN_MS && !alreadyReminded.has('T-1h')) {
      due.push('T-1h');
    } else if (diffStart > 2 * MIN_MS && diffStart <= 17 * MIN_MS && !alreadyReminded.has('T-15m')) {
      due.push('T-15m');
    } else if (Math.abs(clockMs - startMs) <= 2 * MIN_MS && !alreadyReminded.has('live')) {
      due.push('live');
    }
  }

  if (endMs !== null) {
    const diffEnd = endMs - clockMs;
    const hasStartedOrNoStart = startMs === null || clockMs >= startMs;
    if (hasStartedOrNoStart && diffEnd > 0 && diffEnd <= 65 * MIN_MS && !alreadyReminded.has('end_1h')) {
      due.push('end_1h');
    }
  }

  return due;
}

export function computeUpcomingAlarmSchedule(
  intelDb: DatabaseSync,
  opts: { nowMs?: number; lookaheadMs?: number } = {}
): ScheduledAlarmItem[] {
  const clockMs = opts.nowMs ?? Date.now();
  const horizonMs = clockMs + Math.max(1000, opts.lookaheadMs ?? 10 * MIN_MS);
  const rows = intelDb.prepare(`
    SELECT m.id, m.project_handle, m.stage_key, m.stage_name_zh, m.stage_name_en,
           m.starts_at, m.ends_at, m.time_label_zh, m.time_label_en, m.status, m.entry_url
    FROM project_milestones m
    INNER JOIN projects p ON p.handle = m.project_handle
    WHERE p.pool_tier IN ('featured', 'tracked', 'observation')
      AND m.status != 'ended'
  `).all() as unknown as MilestoneRow[];

  const upcoming: ScheduledAlarmItem[] = [];
  for (const row of rows) {
    if (resolveMilestoneStatus(row, clockMs) === 'ended') continue;
    // Uncertain teasers (e.g., "next piece / next stage") stay visible on the website calendar/pool, NEVER fire countdown alarms!
    const certainty = classifyMilestoneCertainty({
      stageKey: row.stage_key,
      stageNameZh: row.stage_name_zh,
      stageNameEn: row.stage_name_en,
    });
    if (certainty !== 'confirmed_actionable') continue;
    const startMs = parseRawTimestampMs(row.starts_at, clockMs);
    const endMs = parseRawTimestampMs(row.ends_at, clockMs);

    const candidates: Array<{ bucket: AlarmBucket; triggerMs: number }> = [];
    if (startMs !== null) {
      candidates.push({ bucket: 'T-1h', triggerMs: startMs - 60 * MIN_MS });
      candidates.push({ bucket: 'T-15m', triggerMs: startMs - 15 * MIN_MS });
      candidates.push({ bucket: 'live', triggerMs: startMs });
    }
    if (endMs !== null) {
      const endTrigger = endMs - 60 * MIN_MS;
      if (startMs === null || endTrigger >= startMs) {
        candidates.push({ bucket: 'end_1h', triggerMs: endTrigger });
      }
    }

    const immediate = new Set(evaluateMilestoneAlarmBuckets(row, clockMs));
    for (const c of candidates) {
      const inWindow = c.triggerMs >= clockMs - 2 * MIN_MS && c.triggerMs <= horizonMs;
      if (!immediate.has(c.bucket) && !inWindow) continue;
      if (endMs !== null && c.triggerMs > endMs) continue;

      upcoming.push({
        scheduleKey: `${row.id}:${row.project_handle}:${row.stage_key}:${c.bucket}:${c.triggerMs}`,
        milestoneId: row.id,
        projectHandle: row.project_handle,
        stageKey: row.stage_key,
        stageNameZh: row.stage_name_zh,
        stageNameEn: row.stage_name_en || row.stage_name_zh,
        bucket: c.bucket,
        triggerMs: c.triggerMs,
        delayMs: Math.max(0, c.triggerMs - clockMs),
      });
    }
  }

  upcoming.sort((a, b) => a.triggerMs - b.triggerMs || a.scheduleKey.localeCompare(b.scheduleKey));
  return upcoming;
}

export function tickMilestoneAlarms(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: {
    nowMs?: number;
    targetMilestoneId?: number;
    targetBucket?: AlarmBucket;
    recordTeaserMilestones?: boolean;
    onFire?: (fired: { milestoneId: number; projectHandle: string; bucket: AlarmBucket; targetUsers: string[] }) => void;
  } = {}
) {
  const clockMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(clockMs).toISOString();
  const rows = (opts.targetMilestoneId
    ? intelDb.prepare(`SELECT * FROM project_milestones WHERE id = ?`).all(opts.targetMilestoneId)
    : intelDb.prepare(`SELECT * FROM project_milestones WHERE status != 'ended'`).all()) as unknown as MilestoneRow[];

  const triggered: Array<{ milestone_id: number; project_handle: string; bucket: AlarmBucket; users_notified: number }> = [];

  const poolRepo = new SignalPoolRepository(intelDb);

  for (const row of rows) {
    const dueBuckets = evaluateMilestoneAlarmBuckets(row, clockMs).filter(
      (b) => !opts.targetBucket || b === opts.targetBucket
    );
    if (dueBuckets.length === 0) continue;

    const certainty = classifyMilestoneCertainty({
      stageKey: row.stage_key,
      stageNameZh: row.stage_name_zh,
      stageNameEn: row.stage_name_en,
    });
    if (certainty !== 'confirmed_actionable') {
      // Only write teaser milestones into Signal Pool when explicitly enabled (disabled by default in runtime)
      if (opts.recordTeaserMilestones !== false) {
        try {
          poolRepo.upsert({
            dedupKey: `milestone:${row.id}:teaser`,
            projectHandle: row.project_handle,
            sourceType: 'milestone',
            sourceUrl: (row as unknown as { source_url?: string }).source_url || row.entry_url || `https://x.com/${row.project_handle}`,
            certainty,
            poolStatus: 'held_in_pool',
            translationQuality: 'verified_zh',
            titleZh: `待揭晓预告 · @${row.project_handle}「${normalizeTimezonesToUtc8(row.stage_name_zh)}」`,
            titleEn: `Teaser · @${row.project_handle} (${row.stage_name_en || row.stage_name_zh})`,
            summaryZh: `时间节点：${row.time_label_zh ? normalizeTimezonesToUtc8(row.time_label_zh) : (formatIsoToUtc8Label(row.starts_at) || '待定')}。该节点属于悬念/待确认预告（非明确开打或空投申领），已暂存信号池与日历供查阅，未触发强提醒闹钟。`,
            summaryEn: `Scheduled teaser (${row.time_label_en || row.starts_at || 'TBA'}). Held in Signal Pool without countdown alarm spam.`,
            rawText: `${row.stage_name_zh}${row.stage_name_en && row.stage_name_en !== row.stage_name_zh ? ` / ${row.stage_name_en}` : ''} (${row.time_label_zh || row.starts_at || ''})`,
            pushReason: '里程碑判定为悬念预告，暂存信号池不响闹钟',
            actionUrl: row.entry_url || `https://x.com/${row.project_handle}`,
            eventOccurredAt: row.starts_at || nowIso,
            nowIso,
          });
        } catch { /* ignore */ }
      }
      continue;
    }

    // V3 Section 5 Hard Gate: ONLY users explicitly manually tracking (`tracking`/`participated`/`claimable`) AND not muted
    const eligibleUsers = appDb.prepare(`
      SELECT DISTINCT u.id
      FROM users u
      INNER JOIN user_delivery_channels c ON c.user_id = u.id AND c.enabled = 1 AND c.channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
      INNER JOIN user_project_states s ON s.user_id = u.id AND LOWER(s.project_handle) = ?
      WHERE COALESCE(s.stop_ddl_reminders, 0) = 0
        AND s.work_state IN ('tracking', 'participated', 'claimable')
        AND (s.muted_at IS NULL OR s.muted_at = '')
    `).all(row.project_handle.toLowerCase()) as Array<{ id: string }>;

    const projCtx = lookupProjectContext(intelDb, row.project_handle);
    const metaTag = formatCleanCardTitleTag(projCtx?.chainLabel, projCtx?.grade);

    for (const bucket of dueBuckets) {
      const targetUsers: string[] = [];
      for (const u of eligibleUsers) {
        const res = appDb.prepare(`
          INSERT OR IGNORE INTO user_milestone_reminders (
            user_id, milestone_id, project_handle, bucket, status, channel_id, sent_at
          ) VALUES (?, ?, ?, ?, 'sent', '', ?)
        `).run(u.id, row.id, row.project_handle.toLowerCase(), bucket, nowIso);
        if (Number(res.changes || 0) === 1) {
          targetUsers.push(u.id);
        }
      }

      if (targetUsers.length > 0) {
        const labelZh = bucket === 'live' ? '准点开打' : bucket === 'T-15m' ? '15分钟冲刺' : bucket === 'T-1h' ? '1小时倒计时' : '截止前1小时';
        const labelEn = bucket === 'live' ? 'Live Now' : bucket === 'T-15m' ? '15m Countdown' : bucket === 'T-1h' ? '1h Countdown' : '1h Before Close';
        const bjTimeLabel = row.time_label_zh
          ? normalizeTimezonesToUtc8(row.time_label_zh)
          : formatIsoToUtc8Label(row.starts_at);
        const summaryLinesZh = [
          `节点：${normalizeTimezonesToUtc8(row.stage_name_zh)}（${bjTimeLabel || '待定'}）`,
          ...(projCtx?.oneLinerZh ? [`项目定位：${normalizeTimezonesToUtc8(projCtx.oneLinerZh)}`] : []),
          ...(projCtx?.howToPlayZh ? [`操作指引：${normalizeTimezonesToUtc8(projCtx.howToPlayZh.slice(0, 140))}`] : []),
          ...(projCtx?.riskNoteZh ? [`风险提示：${normalizeTimezonesToUtc8(projCtx.riskNoteZh.slice(0, 100))}`] : []),
        ];
        const summaryLinesEn = [
          `Stage: ${row.stage_name_en || row.stage_name_zh} (${row.time_label_en || row.starts_at || ''})`,
          ...(projCtx?.oneLinerEn ? [`Project: ${projCtx.oneLinerEn}`] : []),
        ];
        enqueueDeliveryEvent(appDb, {
          dedupKey: `milestone:${row.id}:${bucket}:${row.starts_at || row.ends_at || ''}`,
          eventType: bucket === 'live' ? 'milestone_alarm_live' : 'milestone_alarm',
          projectHandle: row.project_handle,
          titleZh: `⏰ ${labelZh} · @${row.project_handle}${metaTag ? `（${metaTag}）` : ''}「${row.stage_name_zh}」`,
          titleEn: `⏰ ${labelEn} · @${row.project_handle} (${row.stage_name_en || row.stage_name_zh})`,
          summaryZh: summaryLinesZh.join('\n'),
          summaryEn: summaryLinesEn.join('\n'),
          actionUrl: row.entry_url || projCtx?.websiteUrl || `https://x.com/${row.project_handle}`,
          projectGrade: projCtx?.grade || undefined,
          isLiveStart: bucket === 'live',
          showClaimButton: true,
          bucket,
          targetUserIds: targetUsers,
          nowMs: clockMs,
        });
      }

      opts.onFire?.({ milestoneId: row.id, projectHandle: row.project_handle, bucket, targetUsers });
      triggered.push({ milestone_id: row.id, project_handle: row.project_handle, bucket, users_notified: targetUsers.length });
    }
  }

  return { triggeredCount: triggered.length, triggered };
}

/**
 * Precision millisecond `setTimeout` alarm runner (refreshes lookahead window every 30s).
 */
export function createMilestonePrecisionAlarmEngine(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: {
    nowFn?: () => number;
    lookaheadMs?: number;
    refreshIntervalMs?: number;
    recordTeaserMilestones?: boolean;
    onFire?: (fired: { milestoneId: number; projectHandle: string; bucket: AlarmBucket; targetUsers: string[] }) => void;
  } = {}
) {
  const nowFn = opts.nowFn ?? (() => Date.now());
  const lookaheadMs = opts.lookaheadMs ?? 10 * MIN_MS;
  const refreshIntervalMs = opts.refreshIntervalMs ?? 30_000;
  const armedTimers = new Map<string, ReturnType<typeof setTimeout>>();
  let refreshTimer: ReturnType<typeof setInterval> | null = null;
  let running = false;

  function refresh() {
    const nowMs = nowFn();
    const upcoming = computeUpcomingAlarmSchedule(intelDb, { nowMs, lookaheadMs });
    const nextKeys = new Set(upcoming.map((u) => u.scheduleKey));

    for (const [k, t] of armedTimers.entries()) {
      if (!nextKeys.has(k)) {
        clearTimeout(t);
        armedTimers.delete(k);
      }
    }

    for (const item of upcoming) {
      if (armedTimers.has(item.scheduleKey)) continue;
      const t = setTimeout(() => {
        armedTimers.delete(item.scheduleKey);
        tickMilestoneAlarms(appDb, intelDb, {
          nowMs: nowFn(),
          targetMilestoneId: item.milestoneId,
          targetBucket: item.bucket,
          recordTeaserMilestones: opts.recordTeaserMilestones,
          onFire: opts.onFire,
        });
      }, item.delayMs);
      t.unref?.();
      armedTimers.set(item.scheduleKey, t);
    }

    return { armedCount: armedTimers.size, scheduled: upcoming };
  }

  function start() {
    if (running) return;
    running = true;
    refresh();
    refreshTimer = setInterval(() => refresh(), refreshIntervalMs);
    refreshTimer.unref?.();
  }

  function stop() {
    running = false;
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    for (const t of armedTimers.values()) clearTimeout(t);
    armedTimers.clear();
  }

  return { start, stop, refresh, getArmedCount: () => armedTimers.size };
}
