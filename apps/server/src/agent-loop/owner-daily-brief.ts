/**
 * Wave 7 Phase C — Owner Daily Brief Builder & Dispatcher (HTTP-free).
 * Generates a concise 5-line, 30-second Chinese daily brief and sends it once
 * per Beijing day (UTC+8) at policy `daily_report_hour_utc8` ONLY to Owner's personal TG channel.
 */

import type { DatabaseSync } from 'node:sqlite';
import { AgentPolicyRepository } from '@reson/db';
import {
  buildFeishuInteractiveCard,
  isFeishuEnabledEnv,
  sendFeishuWebhook,
  type FeishuSendResult,
} from '../delivery/feishu-webhook.js';
import { resolveOwnerFeishuTarget } from '../delivery/owner-feishu-target.js';
import { sendTelegramMessage, type TelegramSendResult } from '../delivery/telegram-bot.js';

export interface OwnerDailyBriefData {
  beijingDate: string;
  beijingHour: number;
  newProjects24h: number;
  saHighlights: string[];
  pushesSent24h: number;
  feedbackGood24h: number;
  feedbackNoise24h: number;
  goalsCompleted24h: number;
  retranslateHealed24h: number;
  activeDynamicRules: number;
  openErrorCount: number;
  topOpenErrorTitle: string;
  pendingApprovals: number;
  lines: string[];
  textHtml: string;
}

export interface DispatchOwnerDailyBriefOptions {
  nowMs?: number;
  fetchFn?: typeof globalThis.fetch;
  env?: Record<string, string | undefined>;
  force?: boolean;
  dryRun?: boolean;
}

export interface DispatchOwnerDailyBriefResult {
  dispatched: boolean;
  skippedReason?: string;
  dedupKey: string;
  brief: OwnerDailyBriefData;
  feishuResult?: FeishuSendResult;
  telegramResult?: TelegramSendResult;
}

function getBeijingParts(nowMs: number): { date: string; hour: number } {
  const bj = new Date(nowMs + 8 * 3600_000);
  const yyyy = bj.getUTCFullYear();
  const mm = String(bj.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(bj.getUTCDate()).padStart(2, '0');
  return { date: `${yyyy}-${mm}-${dd}`, hour: bj.getUTCHours() };
}

function safeCount(db: DatabaseSync | null | undefined, sql: string, ...params: Array<string | number>): number {
  if (!db) return 0;
  try {
    const row = db.prepare(sql).get(...params) as { cnt?: number } | undefined;
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

function escapeHtml(s: string): string {
  return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function buildOwnerDailyBrief(
  appDb: DatabaseSync | null | undefined,
  intelDb: DatabaseSync,
  nowMs: number = Date.now(),
): OwnerDailyBriefData {
  const { date: beijingDate, hour: beijingHour } = getBeijingParts(nowMs);
  const since24h = new Date(nowMs - 24 * 3600_000).toISOString();

  const newProjects24h = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM projects WHERE first_seen_at >= ?`, since24h);
  let saHighlights: string[] = [];
  try {
    const rows = intelDb
      .prepare(`SELECT handle, grade FROM projects WHERE first_seen_at >= ? AND grade IN ('S', 'A') ORDER BY CASE grade WHEN 'S' THEN 0 ELSE 1 END, signal_score DESC LIMIT 3`)
      .all(since24h) as Array<{ handle: string; grade: string }>;
    saHighlights = rows.map((r) => `@${r.handle}(${r.grade})`);
  } catch {
    saHighlights = [];
  }

  const outboxSent = safeCount(appDb, `SELECT COUNT(*) AS cnt FROM delivery_outbox WHERE status = 'sent' AND created_at >= ?`, since24h);
  const signalPushed = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM signal_pool WHERE pool_status = 'pushed' AND pushed_at >= ?`, since24h);
  const pushesSent24h = Math.max(outboxSent, signalPushed);
  const feedbackGood24h = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM owner_feedback WHERE feedback_kind = 'good' AND created_at >= ?`, since24h);
  const feedbackNoise24h = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM owner_feedback WHERE feedback_kind IN ('noise', 'teaser') AND created_at >= ?`, since24h);

  const goalsCompleted24h = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM agent_goals WHERE status = 'completed' AND updated_at >= ?`, since24h);
  const retranslateHealed24h = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM agent_goals WHERE goal_type = 'retranslate_retry' AND status = 'completed' AND updated_at >= ?`, since24h);
  const activeDynamicRules = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM dynamic_signal_rules WHERE enabled = 1`);

  const openErrorCount = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM agent_issues WHERE status = 'open'`);
  let topOpenErrorTitle = '';
  if (openErrorCount > 0) {
    try {
      const topErr = intelDb.prepare(`SELECT title FROM agent_issues WHERE status = 'open' ORDER BY created_at DESC LIMIT 1`).get() as { title?: string } | undefined;
      topOpenErrorTitle = String(topErr?.title || '').slice(0, 60);
    } catch {
      topOpenErrorTitle = '';
    }
  }
  const pendingApprovals = safeCount(intelDb, `SELECT COUNT(*) AS cnt FROM owner_feedback WHERE status = 'pending_approval'`);

  const highlightText = saHighlights.length > 0 ? `｜S/A 亮点：${saHighlights.join('、')}` : '';
  const lines = [
    `1. 发现：过去 24h 新入库 ${newProjects24h} 个项目${highlightText}`,
    `2. 触达与反馈：推送 ${pushesSent24h} 条｜反馈 👍 ${feedbackGood24h} / 👎 ${feedbackNoise24h}`,
    `3. 自主运行：完成目标 ${goalsCompleted24h} 项（补译自愈 ${retranslateHealed24h}）｜生效规则 ${activeDynamicRules} 条`,
    openErrorCount === 0
      ? '4. 异常中心：✅ 过去 24h 运行全绿（0 未解报错）'
      : `4. 异常中心：⚠️ 当前 ${openErrorCount} 条未解报错${topOpenErrorTitle ? `（最近：${topOpenErrorTitle}）` : ''}`,
    pendingApprovals > 0
      ? `5. 待审批 L2 提案：${pendingApprovals} 条（回复「查看提案」或前往后台审批）`
      : '5. 待审批 L2 提案：0 条（当前无需人工审批）',
  ];
  const header = `<b>📊 Reson 站长晨报 · ${escapeHtml(beijingDate)} (UTC+8)</b>`;
  const textHtml = [header, ...lines.map(escapeHtml)].join('\n');

  return {
    beijingDate, beijingHour, newProjects24h, saHighlights, pushesSent24h,
    feedbackGood24h, feedbackNoise24h, goalsCompleted24h, retranslateHealed24h,
    activeDynamicRules, openErrorCount, topOpenErrorTitle, pendingApprovals, lines, textHtml,
  };
}

function findOwnerPersonalTelegramChatId(appDb: DatabaseSync): string {
  const rows = appDb
    .prepare(
      `SELECT c.config_json FROM user_delivery_channels c
       INNER JOIN users u ON u.id = c.user_id
       WHERE u.role = 'owner' AND c.channel_type = 'telegram_official' AND c.enabled = 1
       ORDER BY c.updated_at DESC LIMIT 5`,
    )
    .all() as Array<{ config_json?: string }>;
  for (const r of rows) {
    try {
      const cfg = JSON.parse(String(r.config_json || '{}')) as Record<string, unknown>;
      const chatId = String(cfg.chat_id ?? cfg.telegram_chat_id ?? '').trim();
      if (chatId) return chatId;
    } catch {
      // skip malformed channel config
    }
  }
  return '';
}

export async function dispatchOwnerDailyBriefIfDue(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: DispatchOwnerDailyBriefOptions = {},
): Promise<DispatchOwnerDailyBriefResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const brief = buildOwnerDailyBrief(appDb, intelDb, nowMs);
  const policyRepo = new AgentPolicyRepository(intelDb);
  const dedupKey = `daily_brief:${brief.beijingDate}`;
  const targetHour = Number(policyRepo.getPolicy<number>('daily_report_hour_utc8', 9));

  if (!opts.force) {
    if (brief.beijingHour < targetHour) return { dispatched: false, skippedReason: 'not_due_yet', dedupKey, brief };
    if (policyRepo.getPolicyRecord(dedupKey)) return { dispatched: false, skippedReason: 'already_sent_today', dedupKey, brief };
  }

  const env = opts.env ?? process.env;
  const feishuTarget = isFeishuEnabledEnv(env) ? resolveOwnerFeishuTarget(appDb, env) : null;
  const botToken = String(env.OFFICIAL_TG_BOT_TOKEN || '').trim();
  const chatId = findOwnerPersonalTelegramChatId(appDb);
  const canSendTg = Boolean(botToken && chatId);

  if (!feishuTarget && !canSendTg) {
    const skippedReason = chatId && !botToken
      ? 'missing_tg_bot_token'
      : !chatId && botToken
        ? 'no_owner_tg_channel'
        : 'no_owner_delivery_channel';
    return { dispatched: false, skippedReason, dedupKey, brief };
  }

  let feishuResult: FeishuSendResult | undefined;
  if (feishuTarget) {
    const publicAppUrl = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');
    const card = buildFeishuInteractiveCard({
      title: `📊 Reson 站长晨报 · ${brief.beijingDate} (UTC+8)`,
      headerTemplate: brief.openErrorCount > 0 ? 'orange' : 'turquoise',
      summary: brief.lines.join('\n'),
      fields: [
        { label: '24h 新发现', value: `${brief.newProjects24h} 项${brief.saHighlights.length ? `（${brief.saHighlights.join('、')}）` : ''}` },
        { label: '触达与反馈', value: `${brief.pushesSent24h} 推送 · 👍${brief.feedbackGood24h} / 👎${brief.feedbackNoise24h}` },
        { label: '异常中心', value: brief.openErrorCount === 0 ? '✅ 全绿 (0)' : `⚠️ ${brief.openErrorCount} 未解` },
        { label: '待审批 L2', value: `${brief.pendingApprovals} 条` },
      ],
      actionUrl: `${publicAppUrl}/?tab=admin`,
      actionText: '打开站长看板',
      footerNote: 'Reson 飞书主通道 · 站长每日 30s 晨报',
    });
    feishuResult = await sendFeishuWebhook({
      webhookUrl: feishuTarget.webhookUrl,
      secret: feishuTarget.secret,
      card,
      fetchFn: opts.fetchFn,
      dryRun: opts.dryRun,
      nowMs,
      env,
    });
  }

  let telegramResult: TelegramSendResult | undefined;
  if (canSendTg) {
    telegramResult = await sendTelegramMessage({
      botToken, chatId, text: brief.textHtml, fetchFn: opts.fetchFn, dryRun: opts.dryRun, env,
    });
  }

  const dispatched = Boolean(feishuResult?.ok || telegramResult?.ok);
  if (dispatched) {
    policyRepo.setPolicy(
      dedupKey,
      {
        sentAt: nowIso,
        dryRun: Boolean(feishuResult?.dryRun ?? telegramResult?.dryRun),
        sent: Boolean(feishuResult?.sent || telegramResult?.sent),
        beijingDate: brief.beijingDate,
        channels: [feishuResult?.ok ? 'feishu' : '', telegramResult?.ok ? 'telegram' : ''].filter(Boolean),
      },
      'owner_daily_brief',
      nowIso,
    );
  }
  return {
    dispatched,
    ...(dispatched ? {} : { skippedReason: feishuResult?.error || telegramResult?.error || 'delivery_send_failed' }),
    dedupKey,
    brief,
    ...(feishuResult ? { feishuResult } : {}),
    ...(telegramResult ? { telegramResult } : {}),
  };
}
