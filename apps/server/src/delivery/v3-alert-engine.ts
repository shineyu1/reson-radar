/**
 * Reson V3 Wave 2A — 6-Scenario Alert Persistence & Dispatch Engine (`<= 320` lines).
 * Bridges `evaluateV3AlertTransition` (`@reson/core`) with `app.db` (`v3_alert_events` + `v3_scheduled_alerts`)
 * and enforces the Constitution V3 Section 5 manual-track push guard:
 * - Only `work_state = 'tracking'` AND `muted_at IS NULL` can ever schedule/emit `browser_push = 1` or `telegram_push = 1`.
 * - Untracked projects emit at most 1 `in_app` alert (`browser_push = 0, telegram_push = 0`) and NEVER auto-authorize outbound push.
 * - Cross-source dedup merges `sources_json` into the same `v3_alert_events` row and deduplicates by `(user_id, dedup_key)`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateV3AlertTransition,
  type V3AlertAction,
  type V3AlertEventStatus,
  type V3AlertKind,
  type V3AlertScenario,
} from '@reson/core';
import { resolveTrackedAlertFourLineSummary } from '../domain/v3-participation-profile.js';
import { enqueueDeliveryEvent } from './outbox.js';
import { isExplicitlyTrackedByUserForPush } from './pod4-push-guard.js';

export interface V3AlertEventRow {
  id: string;
  user_id: string;
  project_handle: string;
  campaign_id: string | null;
  event_dedup_key: string;
  scenario: V3AlertScenario;
  event_status: V3AlertEventStatus;
  title_zh: string;
  summary_zh: string;
  announced_at: string | null;
  received_at: string;
  expected_open_at: string | null;
  confirmed_open_at: string | null;
  entry_url: string;
  original_post_url: string;
  sources_json: string;
  is_backfill: number;
  calendar_visible: number;
  in_app_ack_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface V3ScheduledAlertRow {
  id: string;
  event_id: string;
  user_id: string;
  project_handle: string;
  alert_kind: V3AlertKind;
  channel: string;
  browser_push: number;
  telegram_push: number;
  scheduled_for: string;
  status: 'scheduled' | 'sent' | 'revoked' | 'skipped_missed';
  message_zh: string;
  dedup_key: string;
  sent_at: string | null;
  revoked_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ProcessV3AlertInput {
  userId: string;
  projectHandle: string;
  campaignId?: string | null;
  eventDedupKey: string;
  action: V3AlertAction;
  titleZh: string;
  source?: string;
  isBackfill?: boolean;
  announcedAt?: string | null;
  receivedAt?: string | null;
  expectedOpenAt?: string | null;
  endsAt?: string | null;
  confirmedOpenAt?: string | null;
  entryUrl?: string | null;
  originalPostUrl?: string | null;
  nowMs?: number;
}

export interface ProcessV3AlertResult {
  event: V3AlertEventRow;
  createdAlerts: V3ScheduledAlertRow[];
  emittedAlerts: V3ScheduledAlertRow[];
  revokedCount: number;
  skippedMissedKinds: V3AlertKind[];
  deduplicated: boolean;
}

function normHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

function parseSourcesJson(raw?: string | null): string[] {
  try {
    const arr = JSON.parse(String(raw || '[]'));
    return Array.isArray(arr) ? arr.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

export function processV3AlertSignal(
  appDb: DatabaseSync,
  intelDb: DatabaseSync | null | undefined,
  input: ProcessV3AlertInput,
): ProcessV3AlertResult {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const handle = normHandle(input.projectHandle);
  const userId = String(input.userId || '').trim();
  const dedupKey = String(input.eventDedupKey || '').trim();
  if (!userId || !handle || !dedupKey) {
    throw new Error('userId, projectHandle, and eventDedupKey are required');
  }

  const trackGate = isExplicitlyTrackedByUserForPush(appDb, intelDb, userId, handle);
  const isMuted = trackGate.reason === 'project_muted';
  const isTracked = trackGate.allowed;

  const existing = appDb
    .prepare(`SELECT * FROM v3_alert_events WHERE user_id = ? AND event_dedup_key = ? LIMIT 1`)
    .get(userId, dedupKey) as unknown as V3AlertEventRow | undefined;

  const existingSentKinds = existing
    ? (appDb
        .prepare(`SELECT alert_kind FROM v3_scheduled_alerts WHERE event_id = ? AND status = 'sent'`)
        .all(existing.id) as Array<{ alert_kind?: string }>)
        .map((r) => String(r.alert_kind || ''))
        .filter(Boolean)
    : [];

  const decision = evaluateV3AlertTransition({
    projectHandle: handle,
    eventDedupKey: dedupKey,
    action: input.action,
    titleZh: input.titleZh,
    source: input.source || 'x',
    isTracked,
    isMuted,
    isBackfill: Boolean(input.isBackfill),
    announcedAt: input.announcedAt ?? existing?.announced_at ?? null,
    receivedAt: input.receivedAt ?? nowIso,
    expectedOpenAt: input.expectedOpenAt !== undefined ? input.expectedOpenAt : (existing?.expected_open_at ?? null),
    endsAt: input.endsAt ?? null,
    confirmedOpenAt: input.confirmedOpenAt ?? (input.action === 'live_confirmed' ? nowIso : existing?.confirmed_open_at ?? null),
    entryUrl: input.entryUrl ?? existing?.entry_url ?? '',
    originalPostUrl: input.originalPostUrl ?? existing?.original_post_url ?? '',
    nowMs,
    existingEvent: existing
      ? {
          eventStatus: existing.event_status,
          expectedOpenAt: existing.expected_open_at,
          sources: parseSourcesJson(existing.sources_json),
          sentKinds: existingSentKinds,
        }
      : null,
  });

  const eventId = existing?.id || `v3ev_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const mergedAnnouncedAt = input.announcedAt ?? existing?.announced_at ?? null;
  const mergedReceivedAt = existing?.received_at || input.receivedAt || nowIso;
  const mergedExpectedOpenAt = input.expectedOpenAt !== undefined ? input.expectedOpenAt : (existing?.expected_open_at ?? null);
  const mergedConfirmedOpenAt = input.action === 'live_confirmed'
    ? (input.confirmedOpenAt || nowIso)
    : (existing?.confirmed_open_at ?? null);
  const mergedEntryUrl = String(input.entryUrl || existing?.entry_url || '').trim();
  const mergedPostUrl = String(input.originalPostUrl || existing?.original_post_url || '').trim();

  appDb.prepare(`
    INSERT INTO v3_alert_events (
      id, user_id, project_handle, campaign_id, event_dedup_key, scenario, event_status,
      title_zh, summary_zh, announced_at, received_at, expected_open_at, confirmed_open_at,
      entry_url, original_post_url, sources_json, is_backfill, calendar_visible,
      in_app_ack_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT(user_id, event_dedup_key) DO UPDATE SET
      scenario = excluded.scenario,
      event_status = excluded.event_status,
      title_zh = CASE WHEN excluded.title_zh != '' THEN excluded.title_zh ELSE v3_alert_events.title_zh END,
      summary_zh = excluded.summary_zh,
      announced_at = COALESCE(excluded.announced_at, v3_alert_events.announced_at),
      expected_open_at = excluded.expected_open_at,
      confirmed_open_at = COALESCE(excluded.confirmed_open_at, v3_alert_events.confirmed_open_at),
      entry_url = CASE WHEN excluded.entry_url != '' THEN excluded.entry_url ELSE v3_alert_events.entry_url END,
      original_post_url = CASE WHEN excluded.original_post_url != '' THEN excluded.original_post_url ELSE v3_alert_events.original_post_url END,
      sources_json = excluded.sources_json,
      calendar_visible = excluded.calendar_visible,
      updated_at = excluded.updated_at
  `).run(
    eventId, userId, handle, input.campaignId ?? existing?.campaign_id ?? null, dedupKey,
    decision.scenario, decision.nextStatus, input.titleZh, decision.summaryZh,
    mergedAnnouncedAt, mergedReceivedAt, mergedExpectedOpenAt, mergedConfirmedOpenAt,
    mergedEntryUrl, mergedPostUrl, JSON.stringify(decision.mergedSources),
    input.isBackfill ? 1 : (existing?.is_backfill ?? 0), decision.calendarVisible ? 1 : 0,
    existing?.created_at || nowIso, nowIso,
  );

  let revokedCount = 0;
  if (decision.revokePendingAlerts) {
    const rev = appDb.prepare(`
      UPDATE v3_scheduled_alerts
      SET status = 'revoked', revoked_at = ?, updated_at = ?
      WHERE event_id = ? AND status = 'scheduled'
    `).run(nowIso, nowIso, eventId);
    revokedCount = Number(rev.changes || 0);
  }

  const createdAlerts: V3ScheduledAlertRow[] = [];
  const emittedAlerts: V3ScheduledAlertRow[] = [];
  let hadExistingAlertHit = false;

  for (const planned of decision.alertsToCreate) {
    const dup = appDb
      .prepare(`SELECT id FROM v3_scheduled_alerts WHERE user_id = ? AND dedup_key = ? LIMIT 1`)
      .get(userId, planned.dedupKey) as { id?: string } | undefined;
    if (dup?.id) {
      hadExistingAlertHit = true;
      continue;
    }
    const alertId = `v3al_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const status = planned.immediate ? 'sent' : 'scheduled';
    const sentAt = planned.immediate ? nowIso : null;
    // Double-enforce V3 Section 5 manual-track push guard at DB write boundary
    const allowBrowser = isTracked && !isMuted && planned.browserPush ? 1 : 0;
    const allowTelegram = isTracked && !isMuted && planned.telegramPush ? 1 : 0;
    const channel = planned.channel === 'in_app' ? 'in_app' : (allowBrowser || allowTelegram ? 'browser_push' : 'in_app');

    appDb.prepare(`
      INSERT INTO v3_scheduled_alerts (
        id, event_id, user_id, project_handle, alert_kind, channel,
        browser_push, telegram_push, scheduled_for, status, message_zh,
        dedup_key, sent_at, revoked_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    `).run(
      alertId, eventId, userId, handle, planned.alertKind, channel,
      allowBrowser, allowTelegram, planned.scheduledForIso, status, planned.messageZh,
      planned.dedupKey, sentAt, nowIso, nowIso,
    );
    const row = appDb
      .prepare(`SELECT * FROM v3_scheduled_alerts WHERE id = ? LIMIT 1`)
      .get(alertId) as unknown as V3ScheduledAlertRow;
    createdAlerts.push(row);
    if (status === 'sent') emittedAlerts.push(row);
  }

  const eventRow = appDb
    .prepare(`SELECT * FROM v3_alert_events WHERE id = ? LIMIT 1`)
    .get(eventId) as unknown as V3AlertEventRow;

  return {
    event: eventRow,
    createdAlerts,
    emittedAlerts,
    revokedCount,
    skippedMissedKinds: decision.skippedMissedKinds,
    deduplicated: Boolean(existing && createdAlerts.length === 0 && hadExistingAlertHit),
  };
}

export function evaluatePendingConfirmTicks(appDb: DatabaseSync, nowMs = Date.now()): number {
  const nowIso = new Date(nowMs).toISOString();
  const res = appDb.prepare(`
    UPDATE v3_alert_events
    SET event_status = 'pending_confirm',
        summary_zh = '已到预计开放时间但尚未证实，状态置为待确认，不发虚假开放提醒',
        updated_at = ?
    WHERE event_status = 'upcoming'
      AND expected_open_at IS NOT NULL AND expected_open_at != ''
      AND expected_open_at <= ?
      AND confirmed_open_at IS NULL
  `).run(nowIso, nowIso);
  return Number(res.changes || 0);
}

export function listInAppAlerts(
  appDb: DatabaseSync,
  userId: string,
  opts: { includeAcked?: boolean; limit?: number } = {},
) {
  const limit = Math.max(1, Math.min(100, Math.floor(opts.limit ?? 30)));
  const ackClause = opts.includeAcked ? '' : 'AND e.in_app_ack_at IS NULL';
  const rows = appDb.prepare(`
    SELECT a.id, a.event_id, a.project_handle, a.alert_kind, a.channel,
           a.browser_push, a.telegram_push, a.status, a.message_zh, a.sent_at, a.created_at,
           e.event_status, e.title_zh, e.announced_at, e.received_at, e.expected_open_at,
           e.entry_url, e.original_post_url, e.calendar_visible, e.in_app_ack_at
    FROM v3_scheduled_alerts a
    JOIN v3_alert_events e ON e.id = a.event_id
    WHERE a.user_id = ? AND a.channel = 'in_app' AND a.status != 'revoked' ${ackClause}
    ORDER BY a.created_at DESC
    LIMIT ?
  `).all(userId, limit) as Array<Record<string, unknown>>;
  return rows.map((r) => ({
    id: String(r.id),
    event_id: String(r.event_id),
    project_handle: String(r.project_handle),
    alert_kind: String(r.alert_kind),
    channel: String(r.channel),
    browser_push: Number(r.browser_push || 0) === 1,
    telegram_push: Number(r.telegram_push || 0) === 1,
    event_status: String(r.event_status || ''),
    title_zh: String(r.title_zh || ''),
    message_zh: String(r.message_zh || ''),
    announced_at: r.announced_at ? String(r.announced_at) : null,
    received_at: r.received_at ? String(r.received_at) : null,
    expected_open_at: r.expected_open_at ? String(r.expected_open_at) : null,
    entry_url: String(r.entry_url || ''),
    original_post_url: String(r.original_post_url || ''),
    calendar_visible: Number(r.calendar_visible || 0) === 1,
    acked_at: r.in_app_ack_at ? String(r.in_app_ack_at) : null,
    created_at: String(r.created_at || ''),
  }));
}

export function ackInAppAlert(
  appDb: DatabaseSync,
  userId: string,
  alertOrEventId: string,
  nowMs = Date.now(),
): { acked: boolean; event_id: string | null; acked_at: string | null } {
  const nowIso = new Date(nowMs).toISOString();
  const byAlert = appDb
    .prepare(`SELECT event_id FROM v3_scheduled_alerts WHERE id = ? AND user_id = ? LIMIT 1`)
    .get(alertOrEventId, userId) as { event_id?: string } | undefined;
  const eventId = byAlert?.event_id || alertOrEventId;
  const res = appDb.prepare(`
    UPDATE v3_alert_events
    SET in_app_ack_at = COALESCE(in_app_ack_at, ?), updated_at = ?
    WHERE id = ? AND user_id = ?
  `).run(nowIso, nowIso, eventId, userId);
  const changed = Number(res.changes || 0) > 0;
  return { acked: changed, event_id: changed ? eventId : null, acked_at: changed ? nowIso : null };
}

export interface V3AlertTickSummary {
  pending_confirm_updated: number; scheduled_checked: number; dispatched: number; revoked_untracked: number;
}

export function runV3AlertEngineTickOnce(
  appDb: DatabaseSync, intelDb: DatabaseSync | null | undefined, nowMs = Date.now(),
): V3AlertTickSummary {
  const nowIso = new Date(nowMs).toISOString();
  const pendingConfirmUpdated = evaluatePendingConfirmTicks(appDb, nowMs);
  let dueRows: Array<{
    id: string; event_id: string; user_id: string; project_handle: string; alert_kind: string; channel: string;
    browser_push: number; telegram_push: number; message_zh: string; dedup_key: string; title_zh: string; entry_url: string;
  }> = [];
  try {
    dueRows = appDb.prepare(`
      SELECT a.id, a.event_id, a.user_id, a.project_handle, a.alert_kind, a.channel, a.browser_push, a.telegram_push,
             a.message_zh, a.dedup_key, COALESCE(e.title_zh, '') AS title_zh, COALESCE(e.entry_url, '') AS entry_url
      FROM v3_scheduled_alerts a LEFT JOIN v3_alert_events e ON e.id = a.event_id
      WHERE a.status = 'scheduled' AND a.scheduled_for <= ? ORDER BY a.scheduled_for ASC LIMIT 50
    `).all(nowIso) as typeof dueRows;
  } catch {
    return { pending_confirm_updated: pendingConfirmUpdated, scheduled_checked: 0, dispatched: 0, revoked_untracked: 0 };
  }
  let dispatched = 0;
  let revokedUntracked = 0;
  const markSent = appDb.prepare(`UPDATE v3_scheduled_alerts SET status = 'sent', sent_at = ?, updated_at = ? WHERE id = ?`);
  const markRevoked = appDb.prepare(`UPDATE v3_scheduled_alerts SET status = 'revoked', revoked_at = ?, updated_at = ? WHERE id = ?`);
  for (const row of dueRows) {
    const trackGate = isExplicitlyTrackedByUserForPush(appDb, intelDb, row.user_id, row.project_handle);
    if (!trackGate.allowed) { markRevoked.run(nowIso, nowIso, row.id); revokedUntracked += 1; continue; }
    if (Number(row.browser_push || 0) === 1 || Number(row.telegram_push || 0) === 1) {
      const summaryZh = resolveTrackedAlertFourLineSummary(intelDb, {
        handle: row.project_handle, alertKind: row.alert_kind,
        changeSummaryZh: row.message_zh || row.title_zh, entryUrl: row.entry_url, nowMs,
      });
      enqueueDeliveryEvent(appDb, {
        dedupKey: `v3_alert:${row.dedup_key}`, eventType: row.alert_kind === 'live_confirmed' ? 'milestone_alarm_live' : 'milestone_alarm',
        projectHandle: row.project_handle, titleZh: row.title_zh || `⏰ @${row.project_handle} 追踪提醒`, titleEn: '',
        summaryZh, summaryEn: '', actionUrl: row.entry_url || `https://x.com/${row.project_handle}`,
        intelDb, isLiveStart: row.alert_kind === 'live_confirmed', targetUserIds: [row.user_id], nowMs,
      });
    }
    markSent.run(nowIso, nowIso, row.id);
    dispatched += 1;
  }
  return { pending_confirm_updated: pendingConfirmUpdated, scheduled_checked: dueRows.length, dispatched, revoked_untracked: revokedUntracked };
}
