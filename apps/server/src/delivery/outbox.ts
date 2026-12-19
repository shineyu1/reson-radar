/**
 * Delivery Outbox Enqueue, 15s Retry Loop & Real End-to-End Test Push.
 * Integrates 30m global per-project cooldown + 1m hard burst lock + quiet hours.
 */

import type { DatabaseSync } from 'node:sqlite';
import { DELIVERY_LIMITS, sanitizeUserFacingText } from '@reson/core';
import { HttpError } from '../middleware/envelope.js';
import { buildFeishuInteractiveCard, isDeliveryDryRunEnv, isFeishuEnabledEnv, sanitizeWebhookError, sendFeishuWebhook, type FeishuCardField } from './feishu-webhook.js';
import { buildTelegramHtmlMessage, sendTelegramMessage, type TelegramInlineButton } from './telegram-bot.js';
import { computeNextQuietEndIso, isWithinQuietHours } from './official-tg-bot.js';
import { acquireProjectPushCooldownSlot, isEmergencySecurityBreaker, recordProjectPushDelivered, recordProjectPushSuppressed } from './push-cooldown.js';
import { parseAlertPrefs, safeJsonParse, type DeliveryChannelRow, type UserChannelType } from './channels-repo.js';
import { readChannelConfig } from './channel-secrets.js';
import { buildWebNotificationPayload, evaluatePod4ChannelGate, insertWebInboxNotification } from './pod4-push-guard.js';

export * from './channels-repo.js';

export const MAX_OUTBOX_ATTEMPTS = 3;

export interface DeliveryEventInput {
  dedupKey: string;
  eventType: string;
  projectHandle: string;
  signalPoolId?: string;
  titleZh: string;
  titleEn: string;
  summaryZh: string;
  summaryEn: string;
  actionUrl?: string | null;
  extraFields?: FeishuCardField[];
  priority?: number;
  projectGrade?: string;
  intelDb?: DatabaseSync | null;
  securityBreaker?: boolean;
  isLiveStart?: boolean;
  showClaimButton?: boolean;
  bucket?: string;
  endsAt?: string | null;
  isBackfill?: boolean;
  targetUserIds?: string[];
  nowMs?: number;
  env?: Record<string, string | undefined>;
}

function buildOwnerFeedbackKeyboardRow(event: DeliveryEventInput): TelegramInlineButton[] {
  const rawSigId = String(event.signalPoolId || '').trim();
  const cleanHandle = String(event.projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
  let shortRef = '';
  if (rawSigId && Buffer.byteLength(`cb:fb:teaser:${rawSigId}`, 'utf8') <= 64) {
    shortRef = rawSigId;
  } else if (cleanHandle) {
    shortRef = `h:${cleanHandle.slice(0, 40)}`;
  }
  if (!shortRef) return [];
  return [
    { text: '👍 准', callback_data: `cb:fb:good:${shortRef}` },
    { text: '👎 噪音', callback_data: `cb:fb:noise:${shortRef}` },
    { text: '🟡 仅预告', callback_data: `cb:fb:teaser:${shortRef}` },
  ];
}

function isQuietHoursCriticalAllowed(event: DeliveryEventInput, isSecurityCritical: boolean): boolean {
  if (isSecurityCritical || event.eventType === 'security_circuit_breaker') return true;
  if (event.eventType === 'milestone_alarm_live' || event.isLiveStart) return true;
  const bucket = String(event.bucket || '').trim().toLowerCase();
  if (bucket === 'end_1h' || bucket === 't-1h' || bucket === 'deadline_1h') return true;
  return /end_1h|t-1h/i.test(event.eventType);
}

function resolveFeishuCardStyle(event: DeliveryEventInput, isCritical: boolean, isEn: boolean) {
  const et = String(event.eventType || '');
  if (isCritical || et === 'security_circuit_breaker') return { headerTemplate: 'red', typeLabel: isEn ? 'Security Alert' : '安全预警' };
  if (et === 'mainnet_launch_alert') return { headerTemplate: 'green', typeLabel: isEn ? 'Mainnet Launch' : '新链主网进展' };
  if (et === 'milestone_alarm_live' || event.isLiveStart || et.startsWith('milestone_alarm')) return { headerTemplate: 'orange', typeLabel: isEn ? 'Deadline Alarm' : 'DDL 临门闹钟' };
  if (et === 'campaign_stage_update' || et === 'rule_change' || et === 'rewake_triggered') return { headerTemplate: 'turquoise', typeLabel: isEn ? 'Tracked Update' : '追踪项目变动' };
  if (et === 'featured_pick') return { headerTemplate: 'violet', typeLabel: isEn ? 'Featured Pick' : '项目精选' };
  if (et === 'user_daily_digest') return { headerTemplate: 'indigo', typeLabel: isEn ? 'Daily Digest' : '每日精选速递' };
  return { headerTemplate: 'blue', typeLabel: isEn ? 'Alpha Alert' : '实时情报' };
}

function isAllowedByAlertPrefs(ch: DeliveryChannelRow, event: DeliveryEventInput, isSecurityCritical: boolean): boolean {
  if (event.eventType === 'user_daily_digest') return true;
  const prefs = parseAlertPrefs(ch.alert_prefs_json);
  if (isSecurityCritical || event.eventType === 'security_circuit_breaker') return prefs.scam_alert !== false;
  if (event.eventType === 'mainnet_launch_alert') return prefs.mainnet_launch_alert !== false;
  if (event.eventType.startsWith('milestone_alarm')) return prefs.tracked_ddl_1h !== false;
  if (event.eventType === 'campaign_stage_update' || event.eventType === 'rewake_triggered') return prefs.tracked_new_stage !== false;
  if (event.eventType === 'rule_change') return prefs.tracked_rule_change !== false;
  if (event.eventType === 'featured_pick') return prefs.featured_project_alert === true;
  return true;
}

export function enqueueDeliveryEvent(appDb: DatabaseSync, event: DeliveryEventInput) {
  const nowMs = event.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  // 2026-12-17 product simplification: mainnet_launch_alert ("新链开闸提醒") is retired and never dispatched.
  if (event.eventType === 'mainnet_launch_alert') {
    return { enqueued: 0, suppressed: true, reason: 'event_type_retired' };
  }
  const endsMs = event.endsAt ? Date.parse(String(event.endsAt)) : NaN;
  if (event.isBackfill || (Number.isFinite(endsMs) && endsMs <= nowMs)) {
    return { enqueued: 0, suppressed: true, reason: 'expired_or_backfill' };
  }

  const slot = acquireProjectPushCooldownSlot(appDb, {
    projectHandle: event.projectHandle,
    eventType: event.eventType,
    securityBreaker: event.securityBreaker,
    isLiveStart: event.isLiveStart,
    bucket: event.bucket,
    nowMs,
  });

  if (!slot.allowed) {
    recordProjectPushSuppressed(appDb, {
      projectHandle: event.projectHandle,
      eventType: event.eventType,
      title: event.titleZh,
      reason: slot.reason,
      nowMs,
    });
    return { enqueued: 0, suppressed: true, reason: slot.reason };
  }

  try {
    const channels = (event.targetUserIds?.length
      ? appDb.prepare(`
          SELECT * FROM user_delivery_channels
          WHERE enabled = 1 AND user_id IN (${event.targetUserIds.map(() => '?').join(',')})
        `).all(...event.targetUserIds)
      : appDb.prepare(`SELECT * FROM user_delivery_channels WHERE enabled = 1`).all()) as unknown as DeliveryChannelRow[];

    const stmt = appDb.prepare(`
      INSERT OR IGNORE INTO delivery_outbox (
        channel_id, user_id, dedup_key, event_type, project_handle, priority,
        payload_json, deliver_after, status, attempts, last_error, created_at, sent_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, '', ?, '')
    `);

    const isCritical = isEmergencySecurityBreaker({ eventType: event.eventType, securityBreaker: event.securityBreaker });
    const allowOwnerFeedbackRow =
      event.eventType === 'fast_alert' || event.eventType.startsWith('milestone_alarm');
    const ownerFeedbackRow = allowOwnerFeedbackRow ? buildOwnerFeedbackKeyboardRow(event) : [];
    const roleCache = new Map<string, string>();
    const roleStmt = appDb.prepare(`SELECT role FROM users WHERE id = ? LIMIT 1`);
    const normalizedHandle = String(event.projectHandle || '').trim().replace(/^@+/, '').toLowerCase();
    const isRealHandle = Boolean(normalizedHandle && !normalizedHandle.startsWith('__'));
    const seenFeishuWebhooks = new Set<string>();
    let enqueued = 0;

    for (const ch of channels) {
      if (!isAllowedByAlertPrefs(ch, event, isCritical)) continue;
      if (!evaluatePod4ChannelGate(appDb, event.intelDb, ch, event, isCritical, nowMs).allowed) continue;
      if (ch.channel_type === 'feishu_webhook') {
        const wUrl = String(readChannelConfig(ch.config_json, event.env ?? process.env).webhook_url || '').trim().toLowerCase();
        if (wUrl && seenFeishuWebhooks.has(wUrl)) continue;
        if (wUrl) seenFeishuWebhooks.add(wUrl);
      }
      const deferForQuietHours =
        event.eventType !== 'user_daily_digest' &&
        isWithinQuietHours(ch, nowMs) &&
        !(Number(ch.bypass_quiet_for_critical) === 1 && isQuietHoursCriticalAllowed(event, isCritical));
      const isEn = ch.lang === 'en';
      const title = sanitizeUserFacingText(isEn ? event.titleEn : event.titleZh, { lang: ch.lang });
      const summary = sanitizeUserFacingText(isEn ? event.summaryEn : event.summaryZh, { lang: ch.lang });
      let userRole = roleCache.get(ch.user_id);
      if (userRole === undefined) {
        const uRow = roleStmt.get(ch.user_id) as { role?: string } | undefined;
        userRole = String(uRow?.role || '');
        roleCache.set(ch.user_id, userRole);
      }
      const extraKeyboardRows =
        ch.channel_type !== 'feishu_webhook' && userRole === 'owner' && ownerFeedbackRow.length > 0
          ? [ownerFeedbackRow]
          : undefined;
      const publicAppUrl = String(process.env.PUBLIC_APP_URL || '').trim().replace(/\/+$/, '');
      const focusUrl = publicAppUrl && isRealHandle ? `${publicAppUrl}/?focus=${encodeURIComponent(normalizedHandle)}` : '';
      const feishuStyle = resolveFeishuCardStyle(event, isCritical, isEn);
      const feishuFields: FeishuCardField[] = [
        { label: isEn ? 'Event Type' : '事件类型', value: feishuStyle.typeLabel },
        ...(isRealHandle ? [{ label: isEn ? 'Project' : '关联项目', value: `@${normalizedHandle}` }] : []),
        ...(event.extraFields ?? []).slice(0, 2),
      ];
      const rawActionUrl = String(event.actionUrl || '').trim();
      const feishuActionUrl = rawActionUrl || focusUrl || undefined;
      const isSocialSource = /https?:\/\/(?:www\.)?(?:x\.com|twitter\.com|t\.me)\//i.test(feishuActionUrl || '');
      const feishuActionText = !feishuActionUrl || feishuActionUrl === focusUrl
        ? (isEn ? 'Open Project Dossier' : '打开项目档案')
        : isSocialSource
          ? (isEn ? 'View Source Post' : '查看原推来源')
          : (isEn ? 'Open Official App' : '打开官方入口');
      const feishuSecondary = focusUrl && rawActionUrl && rawActionUrl !== focusUrl
        ? { url: focusUrl, text: isEn ? 'Open Project Dossier' : '打开项目档案', type: 'default' as const }
        : null;
      const feishuFooter = event.eventType.startsWith('milestone_alarm')
        ? (isEn ? 'Reson Feishu Primary · Mark claimed in app to stop reminders' : 'Reson 飞书主通道 · 已领取可在 Reson 标记停催')
        : (isEn ? 'Reson Feishu Primary' : 'Reson 飞书主通道');
      const payload = ch.channel_type === 'web_browser'
        ? buildWebNotificationPayload({ title, summary, fields: feishuFields, actionUrl: feishuActionUrl || '', focusUrl, eventType: event.eventType, projectHandle: normalizedHandle })
        : ch.channel_type === 'feishu_webhook'
        ? buildFeishuInteractiveCard({ title, headerTemplate: feishuStyle.headerTemplate, summary, fields: feishuFields, actionUrl: feishuActionUrl, actionText: feishuActionText, secondaryAction: feishuSecondary, footerNote: feishuFooter })
        : buildTelegramHtmlMessage({
            title, lines: [summary], actionUrl: event.actionUrl || undefined, actionText: isEn ? 'Inspect Project' : '查看详情',
            callbackButton: event.projectHandle && (event.showClaimButton !== undefined ? event.showClaimButton : event.eventType.startsWith('milestone_alarm'))
              ? { text: isEn ? '🔕 Stop Project Alerts' : '🔕 停止该项目提醒', callback_data: `cb:claimed:${event.projectHandle}` }
              : null,
            extraKeyboardRows, footerNote: 'Reson',
          });

      const baseDeliverMs = nowMs + Math.max(0, Number(ch.delay_seconds || 0)) * 1000;
      const quietEndMs = deferForQuietHours ? Date.parse(computeNextQuietEndIso(ch, nowMs)) : NaN;
      const deliverAfter = new Date(Number.isFinite(quietEndMs) ? Math.max(baseDeliverMs, quietEndMs) : baseDeliverMs).toISOString();
      const res = stmt.run(ch.id, ch.user_id, event.dedupKey, event.eventType, event.projectHandle, event.priority ?? (isCritical ? 100 : 50), JSON.stringify(payload), deliverAfter, nowIso);
      if (Number(res.changes || 0) > 0) enqueued += 1;
    }

    if (enqueued > 0) {
      recordProjectPushDelivered(appDb, { projectHandle: event.projectHandle, eventType: event.eventType, title: event.titleZh, nowMs });
    }
    return { enqueued, suppressed: false, bypassReason: slot.bypassReason || null };
  } finally {
    slot.release();
  }
}

export async function deliverPendingOutbox(
  appDb: DatabaseSync,
  opts: {
    limit?: number;
    dryRun?: boolean;
    nowMs?: number;
    fetchFn?: typeof globalThis.fetch;
    env?: Record<string, string | undefined>;
  } = {}
) {
  const env = opts.env ?? process.env;
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const limit = Math.min(200, Math.max(1, opts.limit ?? DELIVERY_LIMITS.outboxBatchLimit));
  const effectiveDryRun = opts.dryRun !== undefined ? opts.dryRun : isDeliveryDryRunEnv(env);

  const rows = appDb.prepare(`
    SELECT o.id, o.channel_id, o.user_id, o.payload_json, o.attempts,
           c.channel_type, c.config_json, c.enabled
    FROM delivery_outbox o
    INNER JOIN user_delivery_channels c ON c.id = o.channel_id AND c.user_id = o.user_id
    WHERE o.status = 'pending' AND o.deliver_after <= ? AND c.enabled = 1
      AND c.channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
      AND o.event_type != 'mainnet_launch_alert'
    ORDER BY o.priority DESC, o.id ASC
    LIMIT ?
  `).all(nowIso, limit) as Array<{
    id: number;
    channel_id: string;
    user_id: string;
    payload_json: string;
    attempts: number;
    channel_type: UserChannelType;
    config_json: string;
  }>;

  let sent = 0;
  let retried = 0;
  let failed = 0;
  let skippedDryRun = 0;

  for (const row of rows) {
    if (row.channel_type === 'web_browser') {
      appDb.prepare(`UPDATE delivery_outbox SET status = 'sent', attempts = 1, last_error = '', sent_at = ? WHERE id = ?`).run(nowIso, row.id);
      sent += 1;
      continue;
    }
    if (effectiveDryRun) {
      appDb.prepare(`UPDATE delivery_outbox SET status = 'skipped_dry_run', sent_at = ? WHERE id = ?`).run(nowIso, row.id);
      skippedDryRun += 1;
      continue;
    }

    const cfg = readChannelConfig(row.config_json, env);
    const payload = safeJsonParse<Record<string, unknown>>(row.payload_json, {});
    let res: { ok: boolean; sent: boolean; error?: string; retryAfterSeconds?: number | null };

    if (row.channel_type === 'feishu_webhook') {
      res = await sendFeishuWebhook({
        webhookUrl: String(cfg.webhook_url || ''), secret: String(cfg.secret || ''),
        card: payload as never, dryRun: false, fetchFn: opts.fetchFn, nowMs, env,
      });
    } else {
      res = await sendTelegramMessage({
        botToken: String(cfg.bot_token || env.OFFICIAL_TG_BOT_TOKEN || ''),
        chatId: String(cfg.chat_id || ''),
        messageThreadId: cfg.topic_id ? Number(cfg.topic_id) : undefined,
        text: String(payload.text || ''), replyMarkup: (payload.reply_markup as Record<string, unknown> | undefined) ?? null,
        dryRun: false, fetchFn: opts.fetchFn, env,
      });
    }

    if (res.ok && res.sent) {
      appDb.prepare(`UPDATE delivery_outbox SET status = 'sent', attempts = attempts + 1, last_error = '', sent_at = ? WHERE id = ?`)
        .run(nowIso, row.id);
      sent += 1;
    } else {
      const nextAttempts = Number(row.attempts || 0) + 1;
      const nextStatus = nextAttempts >= MAX_OUTBOX_ATTEMPTS ? 'failed' : 'pending';
      const backoffSec = res.retryAfterSeconds || 15;
      const nextAfter = new Date(nowMs + backoffSec * 1000).toISOString();
      appDb.prepare(`UPDATE delivery_outbox SET status = ?, attempts = ?, last_error = ?, deliver_after = ? WHERE id = ?`)
        .run(nextStatus, nextAttempts, sanitizeWebhookError(res.error || 'delivery_failed').slice(0, 300), nextAfter, row.id);
      if (nextStatus === 'failed') failed += 1;
      else retried += 1;
    }
  }

  return { scanned: rows.length, sent, retried, failed, skipped_dry_run: skippedDryRun };
}

export async function sendTestDeliveryPush(
  appDb: DatabaseSync,
  userId: string,
  opts: {
    channelId?: string;
    dryRun?: boolean;
    lang?: 'zh' | 'en';
    fetchFn?: typeof globalThis.fetch;
    env?: Record<string, string | undefined>;
    nowMs?: number;
  } = {}
) {
  const env = opts.env ?? process.env;
  const nowMs = opts.nowMs ?? Date.now();
  const row = (opts.channelId
    ? appDb.prepare(`SELECT * FROM user_delivery_channels WHERE id = ? AND user_id = ?`).get(opts.channelId, userId)
    : appDb.prepare(`SELECT * FROM user_delivery_channels WHERE user_id = ? AND enabled = 1 AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official') ORDER BY created_at DESC LIMIT 1`).get(userId)) as unknown as DeliveryChannelRow | undefined;

  if (!row) throw new HttpError(404, 'CHANNEL_NOT_FOUND', 'No enabled delivery channel found');

  const isEn = (opts.lang ?? row.lang) === 'en';
  const cfg = readChannelConfig(row.config_json, env);
  const effectiveDryRun = opts.dryRun !== undefined ? Boolean(opts.dryRun) : isDeliveryDryRunEnv(env);
  const title = isEn ? 'Reson · Live Delivery Test' : 'Reson · 推送通道实测';
  const summary = isEn
    ? `Channel "${row.name}" is connected and ready for real-time project alerts.`
    : `通道「${row.name}」已连通，跟踪项目的关键时间窗口与新进展将第一时间送达。`;

  if (row.channel_type === 'web_browser') {
    const preview = insertWebInboxNotification(appDb, {
      channelId: row.id, userId: row.user_id, dedupKey: `web_test:${nowMs}`,
      eventType: 'fast_alert', projectHandle: '__web_test__', nowMs,
      title: isEn ? 'Reson · Desktop Notification Test' : 'Reson · 浏览器桌面通知测试',
      summary: isEn
        ? 'Desktop notifications are connected. Keep Reson open to receive real-time alerts.'
        : '浏览器桌面通知已开启，保持网页打开即可实时收到系统弹窗提醒。',
    });
    return {
      ok: true, sent: true, dry_run: false, channel_id: row.id,
      channel_type: row.channel_type, outbox_id: preview.outbox_id,
      reason: 'delivered_web_inbox', preview,
    };
  }

  if (row.channel_type === 'feishu_webhook') {
    const card = buildFeishuInteractiveCard({ title, summary, headerTemplate: 'green', footerNote: 'Reson Delivery Test' });
    const res = await sendFeishuWebhook({
      webhookUrl: String(cfg.webhook_url || ''),
      secret: String(cfg.secret || ''),
      card,
      dryRun: effectiveDryRun || !isFeishuEnabledEnv(env),
      fetchFn: opts.fetchFn,
      nowMs,
      env,
    });
    return {
      ok: res.ok, sent: res.sent, dry_run: res.dryRun, channel_id: row.id,
      channel_type: row.channel_type, reason: res.reason || (res.sent ? 'sent' : res.error), preview: res.preview ?? card,
    };
  }

  const tgMsg = buildTelegramHtmlMessage({ title, lines: [summary], footerNote: 'Reson Delivery Test' });
  const res = await sendTelegramMessage({
    botToken: String(cfg.bot_token || env.OFFICIAL_TG_BOT_TOKEN || ''),
    chatId: String(cfg.chat_id || ''),
    messageThreadId: cfg.topic_id ? Number(cfg.topic_id) : undefined,
    text: tgMsg.text, dryRun: effectiveDryRun, fetchFn: opts.fetchFn, env,
  });
  return {
    ok: res.ok, sent: res.sent, dry_run: res.dryRun, channel_id: row.id,
    channel_type: row.channel_type, reason: res.reason || (res.sent ? 'sent' : res.error), preview: res.preview ?? tgMsg,
  };
}
