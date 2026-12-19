/**
 * Day-27 Monthly Avoidance Receipt Generator.
 * Drives transparent one-time monthly renewal (zero dark-pattern auto-renew) by summarizing:
 * - Projects tracked & milestones reminded this billing cycle
 * - High-risk / scam / domain-hijack / PUA projects avoided
 * - Estimated research hours saved
 */

import type { DatabaseSync } from 'node:sqlite';
import { DELIVERY_LIMITS } from '@reson/core';
import { enqueueDeliveryEvent } from './outbox.js';

export interface MonthlyAvoidanceReceipt {
  user_id: string;
  billing_day: number;
  period_start: string;
  period_end: string;
  tracked_projects: number;
  claimed_projects: number;
  ddl_reminders_sent: number;
  risks_avoided_count: number;
  estimated_hours_saved: number;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
}

export function buildUserMonthlyAvoidanceReceipt(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  userId: string,
  opts: { nowMs?: number; periodStartIso?: string; billingDay?: number } = {}
): MonthlyAvoidanceReceipt {
  const nowMs = opts.nowMs ?? Date.now();
  const periodEnd = new Date(nowMs).toISOString();
  const periodStart = opts.periodStartIso || new Date(nowMs - 27 * 86400 * 1000).toISOString();

  const trackedRow = appDb.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN progress_capsule = 'claimed' THEN 1 ELSE 0 END) AS claimed
    FROM user_project_states
    WHERE user_id = ? AND work_state IN ('tracking', 'participated', 'claimable', 'claimed')
  `).get(userId) as { total?: number; claimed?: number };

  const remindersRow = appDb.prepare(`
    SELECT COUNT(*) AS cnt FROM user_milestone_reminders
    WHERE user_id = ? AND sent_at >= ?
  `).get(userId, periodStart) as { cnt?: number };

  const avoidedRow = intelDb.prepare(`
    SELECT COUNT(*) AS cnt FROM projects
    WHERE (grade = 'REJECT' OR security_alert_json LIKE '%"active":true%' OR bot_grade IN ('high', 'critical'))
      AND updated_at >= ?
  `).get(periodStart) as { cnt?: number };

  const tracked = Number(trackedRow?.total || 0);
  const claimed = Number(trackedRow?.claimed || 0);
  const reminders = Number(remindersRow?.cnt || 0);
  const avoided = Number(avoidedRow?.cnt || 0);
  const hoursSaved = Number((tracked * 0.75 + avoided * 0.5 + reminders * 0.25).toFixed(1));

  return {
    user_id: userId,
    billing_day: opts.billingDay ?? DELIVERY_LIMITS.day27ReceiptDay,
    period_start: periodStart,
    period_end: periodEnd,
    tracked_projects: tracked,
    claimed_projects: claimed,
    ddl_reminders_sent: reminders,
    risks_avoided_count: avoided,
    estimated_hours_saved: hoursSaved,
    title_zh: `📊 Reson 第 ${opts.billingDay ?? 27} 天月度跟进与省时回执`,
    title_en: `📊 Reson Day-${opts.billingDay ?? 27} Monthly Summary Receipt`,
    summary_zh: `本周期共追踪 ${tracked} 个早期项目（已领取 ${claimed} 个），准点触达 ${reminders} 次关键窗口提醒，累计节省约 ${hoursSaved} 小时投研时间。Reson 绝不自动扣费，如需下月续费可随时单月买断。`,
    summary_en: `This cycle: ${tracked} early projects tracked (${claimed} claimed) and ${reminders} precision deadline alerts delivered (~${hoursSaved}h research saved). Zero auto-renew — renew manually anytime.`,
  };
}

export function dispatchDueDay27Receipts(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { nowMs?: number } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const activeSubs = appDb.prepare(`
    SELECT id, user_id, starts_at, expires_at, receipt_day27_sent_at
    FROM subscriptions
    WHERE status = 'active' AND receipt_day27_sent_at = '' AND expires_at > ?
  `).all(nowIso) as Array<{ id: string; user_id: string; starts_at: string; expires_at: string }>;

  let dispatched = 0;
  for (const sub of activeSubs) {
    const startMs = Date.parse(sub.starts_at);
    if (!Number.isFinite(startMs)) continue;
    const elapsedDays = Math.floor((nowMs - startMs) / (86400 * 1000));
    if (elapsedDays < DELIVERY_LIMITS.day27ReceiptDay) continue;

    const receipt = buildUserMonthlyAvoidanceReceipt(appDb, intelDb, sub.user_id, {
      nowMs,
      periodStartIso: sub.starts_at,
      billingDay: elapsedDays,
    });

    enqueueDeliveryEvent(appDb, {
      dedupKey: `day27_receipt:${sub.id}`,
      eventType: 'monthly_receipt',
      projectHandle: 'global',
      titleZh: receipt.title_zh,
      titleEn: receipt.title_en,
      summaryZh: receipt.summary_zh,
      summaryEn: receipt.summary_en,
      targetUserIds: [sub.user_id],
      nowMs,
    });

    appDb.prepare(`UPDATE subscriptions SET receipt_day27_sent_at = ?, updated_at = ? WHERE id = ?`)
      .run(nowIso, nowIso, sub.id);
    dispatched += 1;
  }

  return { scanned: activeSubs.length, dispatched };
}
