import type {
  EmptyFeedReason,
  LangCode,
  MonitoringMode,
  ProjectDetail,
  ProjectMonitoringState,
  ProjectSummary,
} from '../types/api';

export type MonitoringTone =
  | 'realtime'
  | 'featured'
  | 'observation'
  | 'archived'
  | 'archived_filtered';

export interface ResolvedMonitoringPresentation {
  mode: MonitoringMode;
  tone: MonitoringTone;
  isTrulyInactive: boolean;
  pollCadenceDays: number | null;
  label: string;
  shortLabel: string;
  hint: string;
  subHint?: string;
  dotCls: string;
  textCls: string;
  badgeCls: string;
}

export interface InspectorEmptyFeedGuide {
  kind: Extract<
    EmptyFeedReason,
    'observation_low_freq_untracked' | 'archived_silent_paused' | 'archived_filtered_paused'
  >;
  tone: 'observation' | 'archived' | 'archived_filtered';
  badgeLabel: string;
  title: string;
  hint: string;
  ctaLabel: string;
  trackedLabel: string;
  isTracked: boolean;
  showTrackCta: boolean;
}

export function resolveRawMonitoringState(
  item: ProjectSummary,
  detail?: ProjectDetail | null,
): ProjectMonitoringState | null {
  const direct = detail?.monitoring_state ?? item.monitoring_state ?? null;
  if (direct) return direct;
  const mode = detail?.monitoring_mode ?? item.monitoring_mode ?? null;
  if (!mode) return null;
  return {
    mode,
    poll_cadence_days: null,
    is_truly_inactive: mode === 'archived_silent',
    empty_feed_reason: 'none',
    label_zh: '',
    label_en: null,
    hint_zh: '',
    hint_en: null,
    vitality_signals: {
      tweet_active: false,
      follower_growth_active: false,
      community_active: false,
      last_vitality_at: null,
    },
  };
}

/**
 * Single source of truth for whether a project should be treated as truly inactive.
 * When `monitoring_state` is present, ONLY `archived_silent` (`is_truly_inactive === true`)
 * is inactive; `observation_tiered` and `archived_filtered` are NEVER flagged as inactive.
 */
export function isProjectTrulyInactive(
  item: ProjectSummary,
  detail?: ProjectDetail | null,
): boolean {
  const ms = resolveRawMonitoringState(item, detail);
  if (ms) {
    if (ms.mode === 'archived_filtered') return false;
    return Boolean(ms.is_truly_inactive || ms.mode === 'archived_silent');
  }
  return Boolean(item.zombie_warning || detail?.zombie_warning);
}

export function resolveMonitoringStatePresentation(
  item: ProjectSummary,
  detail: ProjectDetail | null | undefined,
  lang: LangCode,
  pick: (zh: string, en: string) => string,
): ResolvedMonitoringPresentation | null {
  const ms = resolveRawMonitoringState(item, detail);
  if (!ms) return null;

  const isEn = lang === 'en';
  const cadence = ms.poll_cadence_days && ms.poll_cadence_days > 0 ? ms.poll_cadence_days : null;

  if (ms.mode === 'archived_filtered') {
    const fallbackHintZh = '该标的因规则过滤已归档暂停监控';
    const fallbackHintEn = 'Archived by filtering rules; monitoring is paused.';
    const hint = isEn ? ms.hint_en || fallbackHintEn : ms.hint_zh || fallbackHintZh;
    const label = isEn ? ms.label_en || 'Filtered Archive' : ms.label_zh || '规则过滤归档';
    return {
      mode: 'archived_filtered',
      tone: 'archived_filtered',
      isTrulyInactive: false,
      pollCadenceDays: null,
      label,
      shortLabel: label,
      hint,
      subHint: hint,
      dotCls: 'bg-slate-400 dark:bg-slate-500',
      textCls: 'text-slate-600 dark:text-slate-300',
      badgeCls:
        'border border-slate-300/80 bg-slate-100/85 text-slate-600 dark:border-slate-600/60 dark:bg-slate-800/70 dark:text-slate-300',
    };
  }

  if (ms.is_truly_inactive || ms.mode === 'archived_silent') {
    const subHint = pick(
      '超14天无新推/无增粉/无提及，点「+追踪」可立即解冻',
      'No tweets, follower growth, or mentions for >14d; click "+Track" to unfreeze',
    );
    return {
      mode: 'archived_silent',
      tone: 'archived',
      isTrulyInactive: true,
      pollCadenceDays: null,
      label: isEn
        ? ms.label_en || 'Archived (3-Signal Silent)'
        : ms.label_zh || '三信号停更归档',
      shortLabel: pick('三信号停更归档', 'Archived'),
      hint: isEn ? ms.hint_en || subHint : ms.hint_zh || subHint,
      subHint,
      dotCls: 'bg-[rgb(248,113,113)]',
      textCls: 'text-[var(--rose)]',
      badgeCls: 'border border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]',
    };
  }

  if (ms.mode === 'observation_tiered') {
    const fallbackLabelZh = cadence ? `低频观察（${cadence}天巡检）` : '低频观察';
    const fallbackLabelEn = cadence ? `Low-Freq Observation (${cadence}d cycle)` : 'Low-Freq Observation';
    const fallbackHintZh = cadence
      ? `当前为 B 级低频观察（每 ${cadence} 天巡检），点「+追踪」立即开启 45 秒实时动态监控`
      : '当前为 B 级低频观察，点「+追踪」立即开启 45 秒实时动态监控';
    const fallbackHintEn = cadence
      ? `Currently in Grade-B low-frequency observation (every ${cadence}d). Click "+Track" to enable 45s realtime monitoring.`
      : 'Currently in Grade-B low-frequency observation. Click "+Track" to enable 45s realtime monitoring.';
    return {
      mode: 'observation_tiered',
      tone: 'observation',
      isTrulyInactive: false,
      pollCadenceDays: cadence,
      label: isEn ? ms.label_en || fallbackLabelEn : ms.label_zh || fallbackLabelZh,
      shortLabel: cadence ? pick(`低频观察 · ${cadence}天`, `Obs · ${cadence}d`) : pick('低频观察', 'Low-Freq'),
      hint: isEn ? ms.hint_en || fallbackHintEn : ms.hint_zh || fallbackHintZh,
      dotCls: 'bg-[var(--amber)]',
      textCls: 'text-[var(--amber-ink)]',
      badgeCls: 'border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
    };
  }

  if (ms.mode === 'tracked_realtime') {
    return {
      mode: 'tracked_realtime',
      tone: 'realtime',
      isTrulyInactive: false,
      pollCadenceDays: null,
      label: isEn ? ms.label_en || 'Realtime Tracking (45s)' : ms.label_zh || '实时追踪中（45秒监控）',
      shortLabel: pick('45秒实时监控', '45s Realtime'),
      hint: isEn
        ? ms.hint_en || '45s realtime monitoring is active for official updates.'
        : ms.hint_zh || '已开启 45 秒实时监控，官推重要进展将第一时间沉淀与提醒',
      dotCls: 'bg-[var(--brand)]',
      textCls: 'text-[var(--brand)]',
      badgeCls: 'border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]',
    };
  }

  return {
    mode: 'featured_active',
    tone: 'featured',
    isTrulyInactive: false,
    pollCadenceDays: null,
    label: isEn ? ms.label_en || 'Featured Active Monitoring' : ms.label_zh || '高优精选监控中',
    shortLabel: pick('高优精选监控', 'Featured'),
    hint: isEn
      ? ms.hint_en || 'Actively monitored in Featured pool; click "+Track" for 45s realtime alerts.'
      : ms.hint_zh || '处于高优精选池持续监控中，点「+追踪」可升级至 45 秒实时提醒',
    dotCls: 'bg-[rgb(52,211,153)]',
    textCls: 'text-[var(--green)]',
    badgeCls: 'border border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]',
  };
}

export function resolveMonitoringStatusOverride(
  mon: ResolvedMonitoringPresentation | null,
): {
  code: 'inactive' | 'watching' | 'archived_filtered';
  label: string;
  dotCls: string;
  textCls: string;
  badgeCls: string;
  reason: string;
  subHint?: string;
  monitoringMode: MonitoringMode;
  isTrulyInactive: boolean;
} | null {
  if (!mon) return null;
  if (mon.mode === 'archived_filtered') {
    return {
      code: 'archived_filtered',
      label: mon.label,
      dotCls: mon.dotCls,
      textCls: mon.textCls,
      badgeCls: mon.badgeCls,
      reason: mon.hint,
      subHint: mon.subHint,
      monitoringMode: mon.mode,
      isTrulyInactive: false,
    };
  }
  if (mon.isTrulyInactive) {
    return {
      code: 'inactive',
      label: mon.label,
      dotCls: mon.dotCls,
      textCls: mon.textCls,
      badgeCls: mon.badgeCls,
      reason: mon.hint,
      subHint: mon.subHint,
      monitoringMode: mon.mode,
      isTrulyInactive: true,
    };
  }
  if (mon.mode === 'observation_tiered') {
    return {
      code: 'watching',
      label: mon.label,
      dotCls: mon.dotCls,
      textCls: mon.textCls,
      badgeCls: mon.badgeCls,
      reason: mon.hint,
      monitoringMode: mon.mode,
      isTrulyInactive: false,
    };
  }
  return null;
}

export function resolveInspectorEmptyFeedGuide(
  item: ProjectSummary,
  detail: ProjectDetail | null | undefined,
  totalFeedCount: number,
  lang: LangCode,
  pick: (zh: string, en: string) => string,
): InspectorEmptyFeedGuide | null {
  if (totalFeedCount > 0) return null;
  const ms = resolveRawMonitoringState(item, detail);
  if (!ms) return null;

  const reason = ms.empty_feed_reason;
  if (
    reason !== 'observation_low_freq_untracked' &&
    reason !== 'archived_silent_paused' &&
    reason !== 'archived_filtered_paused'
  ) {
    return null;
  }

  const pres = resolveMonitoringStatePresentation(item, detail, lang, pick);
  const isTracked = Boolean(detail?.user_state?.is_tracked ?? item.user_state?.is_tracked);

  if (reason === 'archived_filtered_paused') {
    return {
      kind: 'archived_filtered_paused',
      tone: 'archived_filtered',
      badgeLabel: pres?.label || pick('规则过滤归档', 'Filtered Archive'),
      title: pick('已按规则归档（暂停监控）', 'Archived by Rules (Monitoring Paused)'),
      hint:
        pres?.hint ||
        pick(
          '该标的因规则过滤已归档暂停监控',
          'Archived by filtering rules; monitoring is paused.',
        ),
      ctaLabel: '',
      trackedLabel: '',
      isTracked: false,
      showTrackCta: false,
    };
  }

  if (reason === 'archived_silent_paused') {
    return {
      kind: 'archived_silent_paused',
      tone: 'archived',
      badgeLabel: pres?.label || pick('三信号停更归档', 'Archived (3-Signal Silent)'),
      title: isTracked
        ? pick('已触发解冻并开启实时监控', 'Unfreeze Triggered · Live Monitoring Active')
        : pick('已暂停轮询（超 14 天全静默）', 'Polling Paused (>14d Silent)'),
      hint: isTracked
        ? pick(
            '已加入 45 秒实时追踪队列，系统正在解冻并抓取最新官推动态。',
            'Added to 45s realtime tracking; unfreezing and fetching latest official updates.',
          )
        : pres?.hint ||
          pick(
            '该标的已连续超 14 天官推/粉丝/圈内全静默而暂停轮询，点「+追踪」可立即解冻并抓取最新动态',
            'Polling paused after >14d silence across tweets, followers, and smart-money activity. Click "+Track" to unfreeze now.',
          ),
      ctaLabel: pick('+ 追踪 · 立即解冻监控', '+ Track · Unfreeze Now'),
      trackedLabel: pick('已追踪 · 解冻同步中', 'Tracked · Unfreezing'),
      isTracked,
      showTrackCta: !isTracked,
    };
  }

  return {
    kind: 'observation_low_freq_untracked',
    tone: 'observation',
    badgeLabel: pres?.label || pick('低频观察', 'Low-Freq Observation'),
    title: isTracked
      ? pick('已升级为 45 秒实时追踪', 'Upgraded to 45s Realtime Tracking')
      : pick('当前处于低频巡检状态', 'Low-Frequency Patrol Active'),
    hint: isTracked
      ? pick(
          '已开启 45 秒实时监控，正在同步最新动态，有新进展会自动沉淀。',
          '45s realtime monitoring enabled; syncing official updates automatically.',
        )
      : pres?.hint ||
        pick(
          '当前为 B 级低频观察，点「+追踪」立即开启 45 秒实时动态监控',
          'Currently in Grade-B low-frequency observation. Click "+Track" to enable 45s realtime monitoring.',
        ),
    ctaLabel: pick('+ 追踪 · 开启 45 秒实时监控', '+ Track · Enable 45s Live'),
    trackedLabel: pick('已追踪 · 45秒实时监控中', 'Tracked · 45s Live'),
    isTracked,
    showTrackCta: !isTracked,
  };
}
