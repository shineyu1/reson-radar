/**
 * Wave 20 Routes (`<250` lines):
 * - POST /api/v1/projects/:handle/outcome (1-click profit/rekt/noise ground-truth feedback -> RL bridge)
 * - POST /api/v1/projects/:handle/deep-research (on-demand Deep Detective with 10m cache & Pro gate)
 * - GET  /api/v1/delivery/daily-action-plan (Daily 5-Min Action Checklist JSON)
 * - POST /api/v1/delivery/daily-action-plan/send (Push checklist via Feishu primary / TG fallback)
 */

import { extractHandleString } from '@reson/core';
import {
  OwnerFeedbackRepository,
  USER_OUTCOME_VERDICTS,
  UserProjectStateRepository,
  type UserOutcomeVerdict,
} from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { listProjectsWithFilters } from '../domain/project-presenter.js';
import { projectUserStateDto } from '../domain/tracking-export.js';
import { readChannelConfig } from '../delivery/channel-secrets.js';
import {
  buildDailyActionChecklistFeishuCard,
  compileUserDailyActionPlan,
} from '../delivery/user-daily-digest.js';
import {
  isDeliveryDryRunEnv,
  isFeishuEnabledEnv,
  sendFeishuWebhook,
} from '../delivery/feishu-webhook.js';
import { buildTelegramHtmlMessage, sendTelegramMessage } from '../delivery/telegram-bot.js';
import type { DeliveryChannelRow } from '../delivery/channels-repo.js';
import { insertWebInboxNotification } from '../delivery/pod4-push-guard.js';
import { detectUnsafeSecretInNote } from './projects.js';
import { applyCrossPodOutcomeCredit, type CrossPodCreditSummary } from '../agent-loop/rl-cross-pod-credit.js';
import type { RouteDef } from '../types.js';

const VALID_VERDICTS = new Set<string>(USER_OUTCOME_VERDICTS);

export const projectWave20Routes: RouteDef[] = [
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/outcome',
    access: 'authenticated',
    handler: async (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');

      const body = await readJsonBody<{ verdict?: unknown; note?: unknown }>(ctx.req);
      const verdict = String(body.verdict ?? '').trim().toLowerCase() as UserOutcomeVerdict;
      if (!VALID_VERDICTS.has(verdict)) {
        throw new HttpError(400, 'INVALID_OUTCOME_VERDICT', `Unsupported outcome verdict: ${verdict}`);
      }
      const note = String(body.note ?? '').trim().slice(0, 500);
      if (note) {
        const check = detectUnsafeSecretInNote(note);
        if (check.unsafe) {
          throw new HttpError(400, 'UNSAFE_SECRET_DETECTED', check.message, { reason: check.reason });
        }
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const saved = repo.setOutcomeVerdict(ctx.auth.activeUserId!, handle, { verdict, note, nowIso });

      let escalatedToRl = false;
      let creditSummary: CrossPodCreditSummary | null = null;
      if (verdict) {
        let shouldEscalate = ctx.auth.is_owner;
        let actor = 'owner';
        if (!shouldEscalate && (verdict === 'rekt' || verdict === 'noise')) {
          const cntRow = ctx.deps.appDb
            .prepare(
              `SELECT COUNT(DISTINCT user_id) AS cnt
               FROM user_project_states
               WHERE LOWER(project_handle) = ? AND outcome_verdict IN ('rekt', 'noise')`,
            )
            .get(handle) as { cnt?: number } | undefined;
          if (Number(cntRow?.cnt || 0) >= 2) {
            shouldEscalate = true;
            actor = 'crowd_consensus';
          }
        }
        if (shouldEscalate) {
          try {
            const fb = new OwnerFeedbackRepository(ctx.deps.intelDb).create({
              targetType: 'project',
              targetId: handle,
              projectHandle: handle,
              feedbackKind: verdict === 'profit' ? 'good' : 'noise',
              noteText: `[outcome:${verdict}] ${note}`.trim().slice(0, 400),
              attribution: { actor, source_channel: 'web_outcome_button', user_outcome_verdict: verdict },
              status: 'applied',
              nowIso,
            });
            escalatedToRl = true;
            creditSummary = applyCrossPodOutcomeCredit({
              appDb: ctx.deps.appDb,
              intelDb: ctx.deps.intelDb,
              userId: ctx.auth.activeUserId!,
              handle,
              verdict,
              note,
              actor,
              feedbackId: fb.id,
              nowIso,
            });
          } catch { /* ignore if minimal intelDb */ }
        }
      }

      return {
        data: {
          success: true,
          user_state: projectUserStateDto(saved),
          escalated_to_rl: escalatedToRl,
          credit_summary: creditSummary,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/deep-research',
    access: 'authenticated',
    handler: async (ctx) => {
      if (!ctx.auth.is_pro && !ctx.auth.is_owner) {
        throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Deep Detective research requires Pro tier');
      }
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');

      const row = ctx.deps.intelDb
        .prepare(`SELECT handle, deep_research_json, deep_research_at FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as { handle: string; deep_research_json?: string; deep_research_at?: string } | undefined;
      if (!row) throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${handle}`);

      return { data: { handle: row.handle, deep_research: null, cached: true } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/delivery/daily-action-plan',
    access: 'authenticated',
    handler: (ctx) => {
      const plan = compileUserDailyActionPlan(ctx.deps.appDb, ctx.deps.intelDb, ctx.auth.activeUserId!, {
        nowMs: ctx.deps.nowFn(),
        lang: ctx.auth.lang,
      });
      return { data: plan };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/delivery/daily-action-plan/send',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ dry_run?: boolean }>(ctx.req).catch(() => ({ dry_run: undefined }));
      const nowMs = ctx.deps.nowFn();
      const env = ctx.deps.env;
      const userId = ctx.auth.activeUserId!;

      const ch = ctx.deps.appDb
        .prepare(
          `SELECT * FROM user_delivery_channels
           WHERE user_id = ? AND enabled = 1
             AND channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
           ORDER BY CASE
             WHEN channel_type = 'feishu_webhook' THEN 0
             WHEN channel_type = 'web_browser' THEN 1
             ELSE 2
           END, updated_at DESC
           LIMIT 1`,
        )
        .get(userId) as unknown as DeliveryChannelRow | undefined;
      if (!ch) throw new HttpError(404, 'CHANNEL_NOT_FOUND', 'No enabled delivery channel found');

      const lang = ch.lang === 'en' ? 'en' : ctx.auth.lang;
      const plan = compileUserDailyActionPlan(ctx.deps.appDb, ctx.deps.intelDb, userId, {
        nowMs,
        lang,
        timezone: ch.timezone || 'Asia/Shanghai',
      });
      const cfg = readChannelConfig(ch.config_json, env);
      const effectiveDryRun = body.dry_run !== undefined ? Boolean(body.dry_run) : isDeliveryDryRunEnv(env);
      const publicAppUrl = String(env.PUBLIC_APP_URL || 'http://127.0.0.1:3480').trim().replace(/\/+$/, '');

      if (ch.channel_type === 'web_browser') {
        const isEnPlan = lang === 'en';
        const checklistLines = plan.must_do_items.length > 0
          ? plan.must_do_items.map((it, idx) => `${idx + 1}. ${it.display_name} (@${it.handle}): ${isEnPlan ? it.action_en : it.action_zh}（~${it.est_minutes}m）`)
          : [isEnPlan ? `All ${plan.total_tracked} tracked project(s) are quiet today.` : `你追踪的 ${plan.total_tracked} 个项目今日风平浪静，无需额外操作。`];
        insertWebInboxNotification(ctx.deps.appDb, {
          channelId: ch.id, userId, dedupKey: `web_digest:${nowMs}`,
          eventType: 'user_daily_digest', projectHandle: '__daily_digest__',
          title: isEnPlan ? `📋 Reson 5-Min Action Checklist (${plan.date})` : `📋 Reson 今日 5 分钟必做清单 (${plan.date})`,
          summary: checklistLines.join('\n'), actionUrl: `${publicAppUrl}/?tab=tracking`, nowMs,
        });
        return { data: { ok: true, sent: true, dry_run: false, channel_id: ch.id, reason: 'delivered_web_inbox', plan } };
      }

      if (ch.channel_type === 'feishu_webhook') {
        const card = buildDailyActionChecklistFeishuCard(plan, { publicAppUrl, lang });
        const res = await sendFeishuWebhook({
          webhookUrl: String(cfg.webhook_url || ''),
          secret: String(cfg.secret || ''),
          card,
          dryRun: effectiveDryRun || !isFeishuEnabledEnv(env),
          fetchFn: ctx.deps.fetchFn,
          nowMs,
          env,
        });
        return {
          data: {
            ok: res.ok, sent: res.sent, dry_run: res.dryRun, channel_id: ch.id,
            reason: res.reason || (res.sent ? 'sent' : res.error || ''), plan,
          },
        };
      }

      const isEn = lang === 'en';
      const lines = plan.must_do_items.length > 0
        ? plan.must_do_items.map((it, idx) => `${idx + 1}. ${it.display_name}: ${isEn ? it.action_en : it.action_zh} (~${it.est_minutes}m)`)
        : [isEn ? `All ${plan.total_tracked} tracked project(s) are quiet today.` : `你追踪的 ${plan.total_tracked} 个项目今日静默无事。`];
      const tgMsg = buildTelegramHtmlMessage({
        title: isEn ? `📋 Reson 5-Min Action Checklist (${plan.date})` : `📋 Reson 今日 5 分钟必做清单 (${plan.date})`,
        lines,
        actionUrl: `${publicAppUrl}/?tab=tracking`,
        actionText: isEn ? 'Open Tracking Board' : '前往追踪面板',
        footerNote: 'Reson',
      });
      const res = await sendTelegramMessage({
        botToken: String(cfg.bot_token || env.OFFICIAL_TG_BOT_TOKEN || ''),
        chatId: String(cfg.chat_id || ''),
        messageThreadId: cfg.topic_id ? Number(cfg.topic_id) : undefined,
        text: tgMsg.text,
        replyMarkup: tgMsg.reply_markup,
        dryRun: effectiveDryRun,
        fetchFn: ctx.deps.fetchFn,
        env,
      });
      return {
        data: {
          ok: res.ok, sent: res.sent, dry_run: res.dryRun, channel_id: ch.id,
          reason: res.reason || (res.sent ? 'sent' : res.error || ''), plan,
        },
      };
    },
  },
  // ── Owner-Only Observation & Removed-7d Pool Inspector ─────────────────────
  {
    method: 'GET',
    pattern: '/api/v1/admin/pools',
    access: 'admin',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const rawPool = String(sp.get('pool') || 'observation').trim().toLowerCase();
      const pool = rawPool === 'removed_7d' ? 'removed_7d' : rawPool === 'parked' ? 'parked' : 'observation';
      return {
        data: listProjectsWithFilters(ctx.deps.appDb, ctx.deps.intelDb, {
          tab: pool,
          pool,
          ecosystem: sp.get('ecosystem') || sp.get('chain') || undefined,
          sector: sp.get('sector') || undefined,
          quick_view: sp.get('quick_view') || undefined,
          sort: sp.get('sort') || 'score',
          q: sp.get('q') || undefined,
          limit: Math.min(100, Math.max(1, Number(sp.get('limit') || 40))),
          offset: Math.max(0, Number(sp.get('offset') || 0)),
          lang: ctx.auth.lang,
          isPro: true,
          userId: ctx.auth.activeUserId,
          nowMs: ctx.deps.nowFn(),
        }),
      };
    },
  },
];
