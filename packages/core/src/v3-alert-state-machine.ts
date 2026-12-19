/**
 * Reson V3 Wave 2A — 6-Scenario Precision Alert State Machine SSOT (`<= 310` lines).
 * Pure zero-dependency deterministic state machine aligned with `docs/PRODUCT_CONSTITUTION_V3.md` Section 5.
 */

export type V3AlertScenario =
  | 'untracked_window'
  | 'tracked_pre_1h'
  | 'tracked_sub_1h'
  | 'tracked_old_pad_entry'
  | 'tracked_delayed'
  | 'lifecycle_change';

export type V3AlertEventStatus =
  | 'upcoming'
  | 'pending_confirm'
  | 'live'
  | 'rescheduled'
  | 'ended'
  | 'full'
  | 'cancelled'
  | 'unverified_entry'
  | 'delayed_unverified';

export type V3AlertAction =
  | 'announce'
  | 'tick'
  | 'live_confirmed'
  | 'website_new_entry'
  | 'official_announcement'
  | 'delayed_announcement'
  | 'rescheduled'
  | 'cancelled'
  | 'full'
  | 'ended';

export type V3AlertKind =
  | 'in_app_once'
  | 't_minus_24h'
  | 't_minus_1h'
  | 'announcement'
  | 'live_confirmed'
  | 'new_entry_unverified'
  | 'delayed_announcement';

export interface V3PlannedAlert {
  alertKind: V3AlertKind;
  channel: 'in_app' | 'outbound';
  browserPush: boolean;
  telegramPush: boolean;
  scheduledForIso: string;
  immediate: boolean;
  messageZh: string;
  dedupKey: string;
}

export interface V3AlertStateInput {
  projectHandle: string;
  eventDedupKey: string;
  action: V3AlertAction;
  titleZh: string;
  source: string;
  isTracked: boolean;
  isMuted: boolean;
  isBackfill?: boolean;
  announcedAt?: string | null;
  receivedAt?: string | null;
  expectedOpenAt?: string | null;
  endsAt?: string | null;
  confirmedOpenAt?: string | null;
  entryUrl?: string | null;
  originalPostUrl?: string | null;
  nowMs: number;
  existingEvent?: {
    eventStatus: V3AlertEventStatus;
    expectedOpenAt: string | null;
    sources: string[];
    sentKinds: string[];
  } | null;
}

export interface V3AlertStateDecision {
  scenario: V3AlertScenario;
  nextStatus: V3AlertEventStatus;
  calendarVisible: boolean;
  revokePendingAlerts: boolean;
  alertsToCreate: V3PlannedAlert[];
  skippedMissedKinds: V3AlertKind[];
  summaryZh: string;
  mergedSources: string[];
}

const HOUR_MS = 3_600_000;

export function formatDelayDurationZh(delayMs: number): string {
  const totalMins = Math.round(Math.max(60_000, Math.round(delayMs)) / 60_000);
  if (totalMins < 60) return `${totalMins} 分钟`;
  const totalHours = Math.floor(totalMins / 60);
  const remMins = totalMins % 60;
  if (totalHours < 24) return remMins >= 15 ? `${totalHours} 小时 ${remMins} 分钟` : `${totalHours} 小时`;
  const days = Math.floor(totalHours / 24);
  const remHours = totalHours % 24;
  return remHours > 0 ? `${days} 天 ${remHours} 小时` : `${days} 天`;
}

function parseMs(iso?: string | null): number | null {
  if (!iso || !String(iso).trim()) return null;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : null;
}

function mkOutboundAlert(alertKind: V3AlertKind, scheduledForIso: string, immediate: boolean, messageZh: string, dedupKey: string): V3PlannedAlert {
  return { alertKind, channel: 'outbound', browserPush: true, telegramPush: true, scheduledForIso, immediate, messageZh, dedupKey };
}

function buildCountdownSchedules(opts: {
  eventDedupKey: string; titleZh: string; expectedOpenMs: number; nowMs: number; revSuffix?: string;
}): { planned: V3PlannedAlert[]; skipped: V3AlertKind[] } {
  const planned: V3PlannedAlert[] = [];
  const skipped: V3AlertKind[] = [];
  const suffix = opts.revSuffix ? `:${opts.revSuffix}` : '';

  const t24Ms = opts.expectedOpenMs - 24 * HOUR_MS;
  if (t24Ms > opts.nowMs) {
    planned.push(mkOutboundAlert('t_minus_24h', new Date(t24Ms).toISOString(), false, `${opts.titleZh} · 距开放还有 24 小时`, `${opts.eventDedupKey}:t_minus_24h${suffix}`));
  } else {
    skipped.push('t_minus_24h');
  }

  const t1Ms = opts.expectedOpenMs - HOUR_MS;
  if (t1Ms > opts.nowMs) {
    planned.push(mkOutboundAlert('t_minus_1h', new Date(t1Ms).toISOString(), false, `${opts.titleZh} · 距开放还有 1 小时`, `${opts.eventDedupKey}:t_minus_1h${suffix}`));
  } else {
    skipped.push('t_minus_1h');
  }
  return { planned, skipped };
}

export function evaluateV3AlertTransition(input: V3AlertStateInput): V3AlertStateDecision {
  const nowIso = new Date(input.nowMs).toISOString();
  const prevSources = input.existingEvent?.sources ?? [];
  const srcClean = String(input.source || 'x').trim().toLowerCase() || 'x';
  const mergedSources = prevSources.includes(srcClean) ? [...prevSources] : [...prevSources, srcClean];
  const expectedOpenMs = parseMs(input.expectedOpenAt ?? input.existingEvent?.expectedOpenAt);
  const endsAtMs = parseMs(input.endsAt);
  const hasExactTime = expectedOpenMs !== null;

  if (input.isMuted) {
    return {
      scenario: 'lifecycle_change', nextStatus: input.existingEvent?.eventStatus ?? 'upcoming',
      calendarVisible: false, revokePendingAlerts: true, alertsToCreate: [], skippedMissedKinds: [],
      summaryZh: '项目已忽略，静默不提醒', mergedSources,
    };
  }

  const isTerminalAction = input.action === 'cancelled' || input.action === 'full' || input.action === 'ended';
  const announcedMs = parseMs(input.announcedAt);
  const isStaleBackfillAge = Boolean(input.isBackfill) && announcedMs !== null && (input.nowMs - announcedMs > 24 * HOUR_MS);
  const isWindowAlreadyEnded = endsAtMs !== null && endsAtMs <= input.nowMs;
  const isExpiredBackfill = (Boolean(input.isBackfill) && (isTerminalAction || isWindowAlreadyEnded || isStaleBackfillAge)) || isWindowAlreadyEnded;
  if (isTerminalAction || isExpiredBackfill) {
    const termStatus: V3AlertEventStatus = input.action === 'cancelled' ? 'cancelled' : input.action === 'full' ? 'full' : 'ended';
    return {
      scenario: 'lifecycle_change', nextStatus: termStatus, calendarVisible: false, revokePendingAlerts: true,
      alertsToCreate: [], skippedMissedKinds: [],
      summaryZh: isExpiredBackfill ? '已确认结束或过期补采消息，仅存历史不推送' : `活动已${termStatus === 'cancelled' ? '取消' : termStatus === 'full' ? '满额' : '截止'}，已移出日历待办并撤销旧提醒`,
      mergedSources,
    };
  }

  if (input.action === 'rescheduled') {
    const planned: V3PlannedAlert[] = [];
    const skipped: V3AlertKind[] = [];
    if (input.isTracked && expectedOpenMs !== null && expectedOpenMs > input.nowMs) {
      const res = buildCountdownSchedules({ eventDedupKey: input.eventDedupKey, titleZh: input.titleZh, expectedOpenMs, nowMs: input.nowMs, revSuffix: String(expectedOpenMs) });
      planned.push(...res.planned);
      skipped.push(...res.skipped);
    }
    return {
      scenario: 'lifecycle_change', nextStatus: 'rescheduled', calendarVisible: hasExactTime, revokePendingAlerts: true,
      alertsToCreate: planned, skippedMissedKinds: skipped, summaryZh: '活动已改期，已更新原条目、撤销旧提醒并按新时间重排', mergedSources,
    };
  }

  if (!input.isTracked) {
    return {
      scenario: 'untracked_window', nextStatus: input.action === 'live_confirmed' ? 'live' : 'upcoming',
      calendarVisible: hasExactTime, revokePendingAlerts: false,
      alertsToCreate: [{
        alertKind: 'in_app_once', channel: 'in_app', browserPush: false, telegramPush: false,
        scheduledForIso: nowIso, immediate: true, messageZh: `${input.titleZh} · 发现新参与窗口`,
        dedupKey: `${input.eventDedupKey}:in_app_once`,
      }],
      skippedMissedKinds: [], summaryZh: '未追踪项目仅站内提示一次，严禁浏览器与 Telegram 推送', mergedSources,
    };
  }

  if (input.action === 'website_new_entry') {
    return {
      scenario: 'tracked_old_pad_entry', nextStatus: 'unverified_entry', calendarVisible: hasExactTime, revokePendingAlerts: false,
      alertsToCreate: [mkOutboundAlert('new_entry_unverified', nowIso, true, `${input.titleZh} · 发现新入口 · 尚待核实`, `${input.eventDedupKey}:new_entry_unverified`)],
      skippedMissedKinds: [], summaryZh: '老台官网发现新玩法入口，已立即提醒并等待官宣合并', mergedSources,
    };
  }

  if (input.action === 'delayed_announcement') {
    const delayLabel = formatDelayDurationZh(Math.max(60_000, (parseMs(input.receivedAt) ?? input.nowMs) - (parseMs(input.announcedAt) ?? input.nowMs)));
    const msg = `公告延迟 ${delayLabel} · 当前状态待核实`;
    return {
      scenario: 'tracked_delayed', nextStatus: 'delayed_unverified', calendarVisible: hasExactTime, revokePendingAlerts: false,
      alertsToCreate: [mkOutboundAlert('delayed_announcement', nowIso, true, `${input.titleZh} · ${msg}`, `${input.eventDedupKey}:delayed_announcement`)],
      skippedMissedKinds: [], summaryZh: msg, mergedSources,
    };
  }

  if (input.action === 'live_confirmed') {
    return {
      scenario: input.existingEvent?.eventStatus === 'unverified_entry' ? 'tracked_old_pad_entry' : 'tracked_sub_1h',
      nextStatus: 'live', calendarVisible: true, revokePendingAlerts: true,
      alertsToCreate: [mkOutboundAlert('live_confirmed', nowIso, true, `${input.titleZh} · 已确认开放`, `${input.eventDedupKey}:live_confirmed`)],
      skippedMissedKinds: [], summaryZh: '已确认实际开放，发送上线提醒', mergedSources,
    };
  }

  if (input.action === 'tick') {
    if (expectedOpenMs !== null && input.nowMs >= expectedOpenMs && input.existingEvent?.eventStatus !== 'live') {
      return {
        scenario: 'tracked_sub_1h', nextStatus: 'pending_confirm', calendarVisible: true, revokePendingAlerts: false,
        alertsToCreate: [], skippedMissedKinds: [], summaryZh: '已到预计开放时间但尚未证实，状态置为待确认，不发虚假开放提醒', mergedSources,
      };
    }
    return {
      scenario: 'tracked_sub_1h', nextStatus: input.existingEvent?.eventStatus ?? 'upcoming',
      calendarVisible: hasExactTime, revokePendingAlerts: false, alertsToCreate: [], skippedMissedKinds: [],
      summaryZh: '尚在等待窗口内，无新动作', mergedSources,
    };
  }

  if (expectedOpenMs !== null) {
    const leadMs = expectedOpenMs - input.nowMs;
    const sc: V3AlertScenario = input.existingEvent?.eventStatus === 'unverified_entry'
      ? 'tracked_old_pad_entry' : leadMs > HOUR_MS ? 'tracked_pre_1h' : 'tracked_sub_1h';
    if (leadMs > HOUR_MS) {
      const { planned, skipped } = buildCountdownSchedules({ eventDedupKey: input.eventDedupKey, titleZh: input.titleZh, expectedOpenMs, nowMs: input.nowMs });
      return {
        scenario: sc, nextStatus: 'upcoming', calendarVisible: true, revokePendingAlerts: false,
        alertsToCreate: planned, skippedMissedKinds: skipped, summaryZh: '已追踪项目提前获知准确时间，按计划排布倒计时提醒（跳过已错过节点）', mergedSources,
      };
    }
    return {
      scenario: sc, nextStatus: leadMs > 0 ? 'upcoming' : 'pending_confirm', calendarVisible: true, revokePendingAlerts: false,
      alertsToCreate: [mkOutboundAlert('announcement', nowIso, true, `${input.titleZh} · 临近开放官宣`, `${input.eventDedupKey}:announcement`)],
      skippedMissedKinds: ['t_minus_24h', 't_minus_1h'], summaryZh: '距开放不足 1 小时官宣，立即提醒一次，待确认实际开放后再提醒一次', mergedSources,
    };
  }

  return {
    scenario: input.existingEvent?.eventStatus === 'unverified_entry' ? 'tracked_old_pad_entry' : 'tracked_pre_1h',
    nextStatus: input.existingEvent?.eventStatus ?? 'upcoming', calendarVisible: false, revokePendingAlerts: false,
    alertsToCreate: [], skippedMissedKinds: [], summaryZh: '已合并官方动态，尚无确切时间暂不入日历', mergedSources,
  };
}
