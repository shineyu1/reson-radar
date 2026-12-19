/**
 * Pod 4 — Track & Push Scope Routing, Daily Budget Guard, Clean Card Titles & Self-QA (`pod4-push-guard.ts`, <220L).
 */

import type { DatabaseSync } from 'node:sqlite';
import type { DeliveryChannelRow } from './channels-repo.js';
import type { DeliveryEventInput } from './outbox.js';
import { extractChainSlugFromHandle, isUserSubscribedToChainLaunch } from './chain-launch-subscription.js';

export type PushScopeMode = 'watchlist_plus_s' | 'watchlist_only' | 'all';
export const DEFAULT_DAILY_PUSH_CAP = 15;

const BJ_OFFSET_MS = 8 * 3_600_000;
const DAY_MS = 86_400_000;
const DIRTY_CHAIN_RE = /^(?:zero|unknown|unknown_chain|unannounced|tba|n\/a|-|—)$/i;
const DIRTY_TITLE_LEAK_RE = /\b(?:zero|unknown_chain|unannounced)\b|[A-Za-z]{4,}(?:\s+[A-Za-z]{3,}){5,}/i;

function parseJsonObj(raw: unknown): Record<string, unknown> {
  try {
    const v = JSON.parse(String(raw ?? ''));
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function parseJsonArr(raw: unknown): string[] {
  try {
    const v = JSON.parse(String(raw ?? ''));
    return Array.isArray(v) ? v.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function normalizePushScope(raw: unknown): PushScopeMode | null {
  const s = String(raw || '').trim().toLowerCase();
  if (s === 'watchlist_plus_s') return 'watchlist_plus_s';
  if (s === 'watchlist_only' || s === 'watchlist' || s === 'tracking_only') return 'watchlist_only';
  if (s === 'all') return 'all';
  return null;
}

export function normalizeDailyPushCap(raw: unknown, fallback = DEFAULT_DAILY_PUSH_CAP): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.floor(n);
  if (i <= 0) return 0;
  return Math.min(100, Math.max(3, i));
}

export function resolveChannelPushScope(
  ch: Pick<DeliveryChannelRow, 'topic_filter_json' | 'alert_prefs_json'>,
): PushScopeMode {
  const topics = parseJsonArr(ch.topic_filter_json);
  if (topics.includes('watchlist') || topics.includes('tracking_only') || topics.includes('watchlist_only')) {
    return 'watchlist_only';
  }
  if (topics.includes('watchlist_plus_s')) return 'watchlist_plus_s';
  if (topics.includes('all')) return 'all';
  const prefs = parseJsonObj(ch.alert_prefs_json);
  const fromPrefs = normalizePushScope(prefs.push_scope);
  return fromPrefs ?? 'all';
}

export function resolveChannelDailyPushCap(ch: Pick<DeliveryChannelRow, 'alert_prefs_json'>): number {
  const prefs = parseJsonObj(ch.alert_prefs_json);
  return normalizeDailyPushCap(prefs.daily_push_cap, DEFAULT_DAILY_PUSH_CAP);
}

export function getBeijingDayUtcBounds(nowMs: number): { startIso: string; endIso: string } {
  const bjDayStart = Math.floor((nowMs + BJ_OFFSET_MS) / DAY_MS) * DAY_MS - BJ_OFFSET_MS;
  return {
    startIso: new Date(bjDayStart).toISOString(),
    endIso: new Date(bjDayStart + DAY_MS).toISOString(),
  };
}

export function countChannelTodayPushes(appDb: DatabaseSync, channelId: string, nowMs: number): number {
  const { startIso, endIso } = getBeijingDayUtcBounds(nowMs);
  const row = appDb
    .prepare(
      `SELECT COUNT(*) AS cnt FROM delivery_outbox
       WHERE channel_id = ? AND status IN ('sent', 'pending')
         AND event_type != 'user_daily_digest'
         AND created_at >= ? AND created_at < ?`,
    )
    .get(channelId, startIso, endIso) as { cnt?: number } | undefined;
  return Number(row?.cnt || 0);
}

export function countAllChannelsTodayPushes(appDb: DatabaseSync, userId: string, nowMs: number): Map<string, number> {
  const { startIso, endIso } = getBeijingDayUtcBounds(nowMs);
  const rows = appDb
    .prepare(
      `SELECT channel_id, COUNT(*) AS cnt FROM delivery_outbox
       WHERE user_id = ? AND status IN ('sent', 'pending')
         AND event_type != 'user_daily_digest'
         AND created_at >= ? AND created_at < ?
       GROUP BY channel_id`,
    )
    .all(userId, startIso, endIso) as Array<{ channel_id: string; cnt: number }>;
  return new Map(rows.map((r) => [String(r.channel_id), Number(r.cnt || 0)]));
}

function resolveProjectGrade(
  intelDb: DatabaseSync | null | undefined,
  handle: string,
  explicitGrade?: string,
): string {
  const direct = String(explicitGrade || '').trim().toUpperCase();
  if (direct) return direct;
  if (!intelDb || !handle) return '';
  try {
    const row = intelDb
      .prepare(`SELECT grade FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
      .get(handle) as { grade?: string } | undefined;
    return String(row?.grade || '').trim().toUpperCase();
  } catch {
    return '';
  }
}

function isActiveGradeSProject(
  intelDb: DatabaseSync | null | undefined,
  handle: string,
  explicitGrade?: string,
): boolean {
  if (intelDb && handle) {
    try {
      const row = intelDb
        .prepare(`SELECT grade, pool_tier FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { grade?: string; pool_tier?: string } | undefined;
      if (!row) return false;
      const g = String(row.grade || '').trim().toUpperCase();
      const tier = String(row.pool_tier || '').trim().toLowerCase();
      return g === 'S' && (tier === 'featured' || tier === 'tracked');
    } catch {
      return resolveProjectGrade(intelDb, handle, explicitGrade) === 'S';
    }
  }
  return String(explicitGrade || '').trim().toUpperCase() === 'S';
}

/**
 * V3 Constitution Section 5 Hard Gate:
 * ONLY projects explicitly manually tracked by the user (`work_state = 'tracking'`) AND NOT muted (`muted_at IS NULL`)
 * are permitted to trigger active outbound notifications (browser push / Telegram / webhook).
 * Featured status, seen status, funding, chain activity, or heat NEVER auto-subscribe a user.
 * Narrow 2026-12-18 opt-in exception: `featured_pick` (newly featured S/A projects) is only dispatched
 * when the user explicitly enables `featured_project_alert` (default OFF) and never requires tracking.
 */
export function isExplicitlyTrackedByUserForPush(
  appDb: DatabaseSync,
  _intelDb: DatabaseSync | null | undefined,
  userId: string,
  projectHandle: string,
): { allowed: boolean; reason?: string; stopDdlReminders?: boolean } {
  const handle = String(projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle || handle.startsWith('__')) return { allowed: false, reason: 'invalid_project_handle' };
  const st = appDb
    .prepare(
      `SELECT work_state, muted_at, stop_ddl_reminders
       FROM user_project_states
       WHERE user_id = ? AND LOWER(project_handle) = ? LIMIT 1`,
    )
    .get(userId, handle) as { work_state?: string; muted_at?: string | null; stop_ddl_reminders?: number } | undefined;
  if (!st) return { allowed: false, reason: 'not_explicitly_tracked' };
  if (st.muted_at && String(st.muted_at).trim() !== '') return { allowed: false, reason: 'project_muted' };
  const ws = String(st.work_state || '').trim().toLowerCase();
  if (ws !== 'tracking' && ws !== 'participated' && ws !== 'claimable') {
    return { allowed: false, reason: 'not_explicitly_tracked' };
  }
  return { allowed: true, stopDdlReminders: Number(st.stop_ddl_reminders || 0) === 1 };
}

export function evaluatePod4ChannelGate(
  appDb: DatabaseSync,
  intelDb: DatabaseSync | null | undefined,
  ch: DeliveryChannelRow,
  event: DeliveryEventInput,
  isCritical: boolean,
  nowMs: number,
): { allowed: boolean; reason?: string } {
  if (event.eventType === 'user_daily_digest') return { allowed: true };
  // `__chain:<slug>` never bypasses subscription: mainnet alerts require explicit `user_chain_launch_alerts.subscribed = 1`.
  if (event.eventType === 'mainnet_launch_alert') {
    const slug = extractChainSlugFromHandle(event.projectHandle);
    if (!slug || !isUserSubscribedToChainLaunch(appDb, ch.user_id, slug)) return { allowed: false, reason: slug ? 'chain_launch_not_subscribed' : 'invalid_chain_handle' };
  }
  const handle = String(event.projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  const isRealHandle = Boolean(handle && !handle.startsWith('__'));
  const isFeaturedPick = event.eventType === 'featured_pick';
  if (isRealHandle && !isFeaturedPick) {
    const trackGate = isExplicitlyTrackedByUserForPush(appDb, intelDb, ch.user_id, handle);
    if (!trackGate.allowed) {
      return { allowed: false, reason: trackGate.reason || 'not_explicitly_tracked' };
    }
    if (event.eventType.startsWith('milestone_alarm') && trackGate.stopDdlReminders) {
      return { allowed: false, reason: 'ddl_reminders_stopped' };
    }
  }

  const isSec = isCritical || event.eventType === 'security_circuit_breaker';
  const cap = resolveChannelDailyPushCap(ch);
  if (cap > 0) {
    const isExempt =
      isSec ||
      event.eventType === 'milestone_alarm_live' ||
      Boolean(event.isLiveStart) ||
      event.eventType === 'campaign_stage_update' ||
      event.eventType === 'rule_change' ||
      event.eventType.startsWith('milestone_alarm');
    if (!isExempt && countChannelTodayPushes(appDb, ch.id, nowMs) >= cap) {
      return { allowed: false, reason: 'daily_push_cap_reached' };
    }
  }

  return { allowed: true };
}

export function formatCleanCardTitleTag(chainLabel?: string | null, grade?: string | null): string {
  const cleanChain = String(chainLabel || '')
    .replace(/[（(][^）)]*[）)]/g, '')
    .trim();
  const safeChain = cleanChain && !DIRTY_CHAIN_RE.test(cleanChain) && cleanChain.length <= 16 ? cleanChain : '';
  const g = String(grade || '').trim().toUpperCase();
  const safeGrade = g === 'S' || g === 'A' || g === 'B' ? `${g}级` : '';
  return [safeChain, safeGrade].filter(Boolean).join(' · ');
}

function extractTitleFromOutboxPayload(rawJson: string): string {
  const obj = parseJsonObj(rawJson);
  if (obj.web_notification === true && typeof obj.title === 'string') return obj.title;
  const card = obj.card as Record<string, unknown> | undefined;
  const header = card?.header as Record<string, unknown> | undefined;
  const titleObj = header?.title as Record<string, unknown> | undefined;
  if (typeof titleObj?.content === 'string') return titleObj.content;
  if (typeof obj.text === 'string') return obj.text.split('\n')[0] || '';
  return '';
}

export function buildWebNotificationPayload(opts: {
  title: string;
  summary: string;
  fields?: Array<{ label?: string; value?: string; short?: boolean }>;
  actionUrl?: string;
  focusUrl?: string;
  eventType: string;
  projectHandle: string;
}) {
  return {
    web_notification: true,
    title: opts.title,
    summary: opts.summary,
    fields: opts.fields ?? [],
    action_url: opts.actionUrl || '',
    focus_url: opts.focusUrl || '',
    event_type: opts.eventType,
    project_handle: opts.projectHandle,
  };
}

export function insertWebInboxNotification(
  appDb: DatabaseSync,
  opts: {
    channelId: string;
    userId: string;
    dedupKey: string;
    eventType: string;
    projectHandle: string;
    title: string;
    summary: string;
    actionUrl?: string;
    nowMs: number;
  },
) {
  const nowIso = new Date(opts.nowMs).toISOString();
  const payload = buildWebNotificationPayload({
    title: opts.title,
    summary: opts.summary,
    actionUrl: opts.actionUrl || '',
    focusUrl: opts.actionUrl || '',
    eventType: opts.eventType,
    projectHandle: opts.projectHandle,
  });
  const res = appDb
    .prepare(
      `INSERT OR IGNORE INTO delivery_outbox (
        channel_id, user_id, dedup_key, event_type, project_handle, priority,
        payload_json, deliver_after, status, attempts, last_error, created_at, sent_at
      ) VALUES (?, ?, ?, ?, ?, 60, ?, ?, 'sent', 1, '', ?, ?)`,
    )
    .run(
      opts.channelId, opts.userId, opts.dedupKey, opts.eventType, opts.projectHandle,
      JSON.stringify(payload), nowIso, nowIso, nowIso,
    );
  return { ...payload, outbox_id: Number(res.lastInsertRowid || 0) };
}

export function runPod4SelfQaAudit(appDb: DatabaseSync, intelDb: DatabaseSync, nowMs: number) {
  const since24hIso = new Date(nowMs - DAY_MS).toISOString();
  const channels = appDb
    .prepare(`SELECT * FROM user_delivery_channels WHERE enabled = 1 AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')`)
    .all() as unknown as DeliveryChannelRow[];

  let channelsWithQuiet = 0;
  let channelsWithDigest = 0;
  let channelsWithNoiseScope = 0;
  for (const ch of channels) {
    if (String(ch.quiet_hours_start || '').trim() && String(ch.quiet_hours_end || '').trim()) channelsWithQuiet += 1;
    if (String(ch.daily_digest_time || '').trim()) channelsWithDigest += 1;
    if (resolveChannelPushScope(ch) === 'all') channelsWithNoiseScope += 1;
  }

  const sentRows = appDb
    .prepare(
      `SELECT user_id, event_type, project_handle, payload_json
       FROM delivery_outbox
       WHERE status = 'sent' AND created_at >= ?`,
    )
    .all(since24hIso) as Array<{ user_id: string; event_type: string; project_handle: string; payload_json: string }>;

  const trackStmt = appDb.prepare(
    `SELECT work_state FROM user_project_states WHERE user_id = ? AND LOWER(project_handle) = ? LIMIT 1`,
  );
  const gradeCache = new Map<string, string>();
  let untrackedNonS = 0;
  let dirtyTitleLeaks = 0;

  for (const r of sentRows) {
    const title = extractTitleFromOutboxPayload(r.payload_json);
    if (title && DIRTY_TITLE_LEAK_RE.test(title)) dirtyTitleLeaks += 1;
    if (r.event_type === 'user_daily_digest' || r.event_type === 'security_circuit_breaker' || r.event_type === 'featured_pick') continue;
    const h = String(r.project_handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!h || h.startsWith('__')) continue;
    const st = trackStmt.get(r.user_id, h) as { work_state?: string } | undefined;
    const ws = String(st?.work_state || '');
    if (ws === 'tracking' || ws === 'participated' || ws === 'claimable') continue;
    let grade = gradeCache.get(h);
    if (grade === undefined) {
      grade = resolveProjectGrade(intelDb, h);
      gradeCache.set(h, grade);
    }
    if (grade !== 'S') untrackedNonS += 1;
  }

  const hasWarn =
    channelsWithNoiseScope > 0 ||
    untrackedNonS > 0 ||
    dirtyTitleLeaks > 0 ||
    (channels.length > 0 && channelsWithQuiet === 0);

  return {
    active_channels: channels.length,
    channels_with_quiet_hours: channelsWithQuiet,
    channels_with_daily_digest: channelsWithDigest,
    channels_with_noise_scope: channelsWithNoiseScope,
    sent_24h_total: sentRows.length,
    sent_24h_untracked_non_s: untrackedNonS,
    dirty_title_leaks_24h: dirtyTitleLeaks,
    overall_status: (hasWarn ? 'warn' : 'ok') as 'ok' | 'warn',
  };
}
