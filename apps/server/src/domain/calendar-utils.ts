/**
 * Unique-Truth Action Calendar & 48h Urgent Window Classifier.
 * Key invariant from specs:
 * - A milestone/project with `starts_at` (in the past) and NO `ends_at` MUST be classified as `ongoing`, NEVER `ended`!
 * - `urgent_48h` strictly covers upcoming starts or deadlines within (nowMs, nowMs + 48h].
 * - Coming soon / TBA / unscheduled items NEVER leak into `this_week` or `urgent_48h`.
 */

export const TODAY_WINDOW_MS = 24 * 3600 * 1000;
export const URGENT_48H_WINDOW_MS = 48 * 3600 * 1000;
export const THIS_WEEK_WINDOW_MS = 7 * 24 * 3600 * 1000;

export const TBA_UNSCHEDULED_RE =
  /\b(?:coming\s*soon|tba|tbd|soon|to\s+be\s+announced)\b|暂无参与窗口|暂无明确打新|暂无打新|无明确打新|尚未公布时间|时间未定|暂未公布|待公布|待定|敬请期待|即将公布|窗口未定|未定时间|暂未开放|暂无活动|暂无节点|无具体时间|纯观察|观察中/i;

export const NON_ACTIONABLE_STAGE_RE =
  /^(?:观察中|纯观察|早期观察|暂无明确打新|暂无打新|已结束|停止|停运|死盘|归零|关闭|ended|inactive|dead|closed|shutdown|observing|watch(?:ing)?)$/i;

export const CONTINUOUS_OPEN_STAGE_RE =
  /测试网|领水|水龙头|积分季|积分赛|积分活动|积分计划|积分|挖矿|质押|节点|挂机|早期访问|抢先体验|持续开放|长期开放|长期进行|主网上线|主网开放|主网启动|主网|公测|内测|运行中|进行中|开放中|已开窗|\b(?:testnet|faucet|points?(?:\s*(?:season|program|campaign))?|season\s*\d+|mining|staking|farming|early\s*access|open\s*beta|public\s*beta|mainnet(?:\s*(?:live|launch|open))?|incentivized|ongoing|live(?:\s*now)?)\b/i;

export type MilestoneStatus = 'ongoing' | 'upcoming' | 'live' | 'ended' | 'tba';
export type CalendarBucket = 'today_24h' | 'this_week' | 'later' | 'ongoing' | 'expired' | 'tba';

export interface CalendarMilestoneLike {
  id?: number | string;
  stage_key?: string;
  stage_name?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  start_time_iso?: string | null;
  end_time_iso?: string | null;
  start_time_bj?: string | null;
  end_time_bj?: string | null;
  time_label?: string | null;
  status?: string | null;
  previous_time_iso?: string | null;
}

export interface CalendarProjectLike {
  handle?: string;
  pool_tier?: string;
  pool?: string;
  grade?: string;
  stage?: string;
  window_text?: string;
  starts_at?: string | null;
  ends_at?: string | null;
  event_time_bj?: string | null;
  one_liner?: string;
}

function pad2(n: number | string): string {
  return String(n).padStart(2, '0');
}

function getBjYearFromMs(nowMs: number): number {
  return new Date(nowMs + 8 * 3600 * 1000).getUTCFullYear();
}

export function parseRawTimestampMs(raw: unknown, nowMs = Date.now()): number | null {
  const s = String(raw ?? '').trim();
  if (!s || TBA_UNSCHEDULED_RE.test(s)) return null;

  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) {
    const ms = Date.parse(s);
    if (Number.isFinite(ms)) return ms;
  }

  const full = s.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})[T\s]+(\d{1,2}):(\d{2})/);
  if (full) {
    const [, y, m, d, hh, mm] = full;
    const tz = /\bUTC\b|Z$/i.test(s) ? 'Z' : '+08:00';
    const ms = Date.parse(`${y}-${pad2(m!)}-${pad2(d!)}T${pad2(hh!)}:${mm}:00${tz}`);
    if (Number.isFinite(ms)) return ms;
  }

  const dateOnly = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const ms = Date.parse(`${y}-${pad2(m!)}-${pad2(d!)}T23:59:00+08:00`);
    if (Number.isFinite(ms)) return ms;
  }

  const defaultYear = getBjYearFromMs(nowMs);
  const mdTime = s.match(/(?:(\d{1,2})\s*月\s*(\d{1,2})\s*日|(\d{1,2})-(\d{1,2}))\s*(?:UTC|BJ|北京时间)?\s*(\d{1,2}):(\d{2})/i);
  if (mdTime) {
    const m = mdTime[1] || mdTime[3]!;
    const d = mdTime[2] || mdTime[4]!;
    const tz = /\bUTC\b/i.test(s) ? 'Z' : '+08:00';
    const ms = Date.parse(`${defaultYear}-${pad2(m)}-${pad2(d)}T${pad2(mdTime[5]!)}:${mdTime[6]}:00${tz}`);
    if (Number.isFinite(ms)) return ms;
  }

  return null;
}

/**
 * Deterministic Milestone Status Derivation:
 * - Explicit 'ended' / 'cancelled' -> 'ended'
 * - If ends_at is set and ends_at <= nowMs -> 'ended'
 * - If starts_at is set and starts_at <= nowMs and NO ends_at -> STRICTLY 'ongoing' (NEVER 'ended'!)
 * - If starts_at is set and starts_at <= nowMs and ends_at > nowMs -> 'live'
 * - If starts_at is set and starts_at > nowMs -> 'upcoming'
 * - Otherwise -> 'tba'
 */
export function resolveMilestoneStatus(milestone: CalendarMilestoneLike, nowMs = Date.now()): MilestoneStatus {
  const clockMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const explicit = String(milestone.status || '').trim().toLowerCase();
  if (explicit === 'ended' || explicit === 'cancelled') return 'ended';

  const startMs = parseRawTimestampMs(milestone.starts_at ?? milestone.start_time_iso ?? milestone.start_time_bj, clockMs);
  const endMs = parseRawTimestampMs(milestone.ends_at ?? milestone.end_time_iso ?? milestone.end_time_bj, clockMs);

  if (endMs !== null && endMs <= clockMs) {
    return 'ended';
  }
  if (startMs !== null) {
    if (startMs <= clockMs) {
      return endMs === null ? 'ongoing' : 'live';
    }
    return 'upcoming';
  }
  if (endMs !== null && endMs > clockMs) {
    return 'live';
  }
  if (explicit === 'ongoing') return 'ongoing';
  return 'tba';
}

export function isUrgent48hEvent(eventMs: number | null, nowMs = Date.now()): boolean {
  return eventMs !== null && Number.isFinite(eventMs) && eventMs > nowMs && eventMs <= nowMs + URGENT_48H_WINDOW_MS;
}

export function evaluateUrgent48hProject(
  project: CalendarProjectLike,
  nowMs = Date.now(),
  milestones: CalendarMilestoneLike[] = []
): { isUrgent48h: boolean; eventMs: number | null; targetKind: 'start' | 'deadline' | null; targetIso: string | null } {
  const clockMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const pool = String(project.pool_tier ?? project.pool ?? '').trim().toLowerCase();
  const grade = String(project.grade ?? '').trim().toUpperCase();
  if (['dropped', 'rejected', 'archived', 'parked'].includes(pool) || grade === 'REJECT') {
    return { isUrgent48h: false, eventMs: null, targetKind: null, targetIso: null };
  }

  const startMs = parseRawTimestampMs(project.starts_at ?? project.event_time_bj ?? project.window_text, clockMs);
  const endMs = parseRawTimestampMs(project.ends_at, clockMs);
  const urgentCandidates: Array<{ ms: number; kind: 'start' | 'deadline' }> = [];

  if (isUrgent48hEvent(startMs, clockMs)) urgentCandidates.push({ ms: startMs!, kind: 'start' });
  if (isUrgent48hEvent(endMs, clockMs)) urgentCandidates.push({ ms: endMs!, kind: 'deadline' });

  for (const m of milestones) {
    if (String(m.status || '').toLowerCase() === 'cancelled' || String(m.status || '').toLowerCase() === 'ended') continue;
    const msStart = parseRawTimestampMs(m.starts_at ?? m.start_time_iso ?? m.start_time_bj, clockMs);
    const msEnd = parseRawTimestampMs(m.ends_at ?? m.end_time_iso ?? m.end_time_bj, clockMs);
    if (isUrgent48hEvent(msStart, clockMs)) urgentCandidates.push({ ms: msStart!, kind: 'start' });
    if (isUrgent48hEvent(msEnd, clockMs)) urgentCandidates.push({ ms: msEnd!, kind: 'deadline' });
  }

  if (urgentCandidates.length > 0) {
    urgentCandidates.sort((a, b) => a.ms - b.ms);
    const best = urgentCandidates[0]!;
    return { isUrgent48h: true, eventMs: best.ms, targetKind: best.kind, targetIso: new Date(best.ms).toISOString() };
  }

  const fallbackMs = startMs ?? endMs ?? null;
  return {
    isUrgent48h: false,
    eventMs: fallbackMs,
    targetKind: null,
    targetIso: fallbackMs !== null ? new Date(fallbackMs).toISOString() : null,
  };
}

export function classifyCalendarBucket(
  project: CalendarProjectLike,
  nowMs = Date.now(),
  milestones: CalendarMilestoneLike[] = []
): { bucket: CalendarBucket; eventMs: number | null; isUrgent48h: boolean } {
  const clockMs = Number.isFinite(nowMs) ? nowMs : Date.now();
  const urgentEval = evaluateUrgent48hProject(project, clockMs, milestones);

  // Pick the most actionable milestone if present
  let startMs = parseRawTimestampMs(project.starts_at ?? project.event_time_bj ?? project.window_text, clockMs);
  let endMs = parseRawTimestampMs(project.ends_at, clockMs);
  let hasExplicitOngoing = false;

  for (const m of milestones) {
    const st = resolveMilestoneStatus(m, clockMs);
    if (st === 'ended') continue;
    if (st === 'ongoing' || st === 'live') hasExplicitOngoing = true;
    const msStart = parseRawTimestampMs(m.starts_at ?? m.start_time_iso ?? m.start_time_bj, clockMs);
    const msEnd = parseRawTimestampMs(m.ends_at ?? m.end_time_iso ?? m.end_time_bj, clockMs);
    if (msStart !== null && (startMs === null || (msStart > clockMs && msStart < startMs))) {
      startMs = msStart;
      endMs = msEnd;
    } else if (startMs === null && msEnd !== null) {
      endMs = msEnd;
    }
  }

  if (startMs !== null) {
    if (startMs <= clockMs) {
      if (endMs !== null) {
        if (endMs <= clockMs) return { bucket: 'expired', eventMs: endMs, isUrgent48h: false };
        if (endMs <= clockMs + TODAY_WINDOW_MS) return { bucket: 'today_24h', eventMs: endMs, isUrgent48h: urgentEval.isUrgent48h };
        if (endMs <= clockMs + THIS_WEEK_WINDOW_MS) return { bucket: 'this_week', eventMs: endMs, isUrgent48h: urgentEval.isUrgent48h };
        return { bucket: 'ongoing', eventMs: endMs, isUrgent48h: false };
      }
      // Hard rule: starts_at in the past WITHOUT ends_at => strictly `ongoing`!
      return { bucket: 'ongoing', eventMs: startMs, isUrgent48h: false };
    }

    if (startMs <= clockMs + TODAY_WINDOW_MS) return { bucket: 'today_24h', eventMs: startMs, isUrgent48h: urgentEval.isUrgent48h };
    if (startMs <= clockMs + THIS_WEEK_WINDOW_MS) return { bucket: 'this_week', eventMs: startMs, isUrgent48h: urgentEval.isUrgent48h };
    return { bucket: 'later', eventMs: startMs, isUrgent48h: false };
  }

  if (endMs !== null) {
    if (endMs <= clockMs) return { bucket: 'expired', eventMs: endMs, isUrgent48h: false };
    if (endMs <= clockMs + TODAY_WINDOW_MS) return { bucket: 'today_24h', eventMs: endMs, isUrgent48h: urgentEval.isUrgent48h };
    if (endMs <= clockMs + THIS_WEEK_WINDOW_MS) return { bucket: 'this_week', eventMs: endMs, isUrgent48h: urgentEval.isUrgent48h };
    return { bucket: 'later', eventMs: endMs, isUrgent48h: false };
  }

  if (hasExplicitOngoing) {
    return { bucket: 'ongoing', eventMs: null, isUrgent48h: false };
  }

  const blob = [project.stage, project.window_text, project.one_liner].filter(Boolean).join(' ');
  if (blob && !NON_ACTIONABLE_STAGE_RE.test(String(project.stage || '').trim()) && CONTINUOUS_OPEN_STAGE_RE.test(blob)) {
    return { bucket: 'ongoing', eventMs: null, isUrgent48h: false };
  }
  return { bucket: 'tba', eventMs: null, isUrgent48h: false };
}
