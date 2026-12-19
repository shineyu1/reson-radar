/**
 * Wave 12B — Owner Proactive Chief & L4 Watch Mandates Routes (`admin-proactive-chief.ts`, <170L).
 * Strictly `access: 'admin'` (Owner session or X-Admin-Token via router RBAC).
 */

import type { BrainAdapter } from '@reson/brain-contract';
import {
  parseOwnerIntentDeterministic,
  type OwnerChiefChatInput,
  type OwnerChiefChatOutput,
} from '@reson/brain-runtime';
import { redactSecrets } from '@reson/core';
import {
  AgentGoalRepository,
  DynamicRuleRepository,
  OwnerChatRepository,
  OwnerFeedbackRepository,
  SignalPoolRepository,
  WatchMandatesRepository,
  initIntelAgentLoopSchema,
} from '@reson/db';
import { buildOwnerSystemSnapshot } from '../agent-loop/feedback-helpers.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';
import {
  buildProactiveActionCards,
  executeChiefCommandAction,
  listActiveDiscourseHypotheses,
  safeJsonParse,
  type ChiefAppliedActionDto,
} from './admin-proactive-chief-helpers.js';

const WEB_CHAT_THREAD_ID = 'owner_web';

export const adminProactiveChiefRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/proactive-inbox',
    access: 'admin',
    handler: (ctx) => {
      const db = ctx.deps.intelDb;
      const nowMs = ctx.deps.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      try { initIntelAgentLoopSchema(db); } catch { /* ignore */ }

      const mandateRepo = new WatchMandatesRepository(db);
      const ruleRepo = new DynamicRuleRepository(db);
      mandateRepo.expireStaleMandates(nowIso);

      const countOf = (sql: string): number => {
        try { return Number((db.prepare(sql).get() as { c?: number } | undefined)?.c || 0); } catch { return 0; }
      };

      const l1RawEvents = countOf(`SELECT COUNT(*) AS c FROM raw_events`);
      const l1ScoutMentions = countOf(`SELECT COUNT(*) AS c FROM scout_mentions`);
      const l2PurePretgeFeatured = countOf(
        `SELECT COUNT(*) AS c FROM projects
         WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A')
           AND LOWER(COALESCE(token_status, 'pre_tge')) IN ('pre_tge', 'new_sub_token')`,
      );
      const l2VettedScouts = countOf(`SELECT COUNT(*) AS c FROM smart_accounts WHERE status = 'active'`);
      const l3ActiveHypotheses = countOf(`SELECT COUNT(*) AS c FROM project_hypotheses WHERE status IN ('proposed', 'active')`);

      const watchMandates = mandateRepo.listMandates({ status: 'active', limit: 30 });
      const dynamicRules = ruleRepo.listActiveRules().slice(0, 30).map((r) => ({
        id: r.id, rule_kind: r.rule_kind, pattern: r.pattern,
        description: r.description, description_zh: r.description || r.pattern,
        enabled: true, hit_count: 0, created_at: r.created_at,
      }));

      let recentChat: Array<Record<string, unknown>> = [];
      try {
        const chatRows = db
          .prepare(`SELECT id, role, content, actions_json, created_at FROM owner_chat_messages ORDER BY id DESC LIMIT 12`)
          .all() as Array<{ id: number; role: string; content: string; actions_json: string; created_at: string }>;
        recentChat = chatRows.reverse().map((m) => ({
          id: String(m.id), role: m.role, content: m.content,
          actions: safeJsonParse<Array<Record<string, unknown>>>(m.actions_json, []), created_at: m.created_at,
        }));
      } catch { /* ignore */ }

      return {
        data: {
          generated_at: nowIso,
          l0_to_l4_counts: {
            l1_raw_events: l1RawEvents,
            l1_scout_mentions: l1ScoutMentions,
            l1_raw_evidence: l1RawEvents + l1ScoutMentions,
            l2_pure_pretge_featured: l2PurePretgeFeatured,
            l2_pure_pre_tge: l2PurePretgeFeatured,
            l2_vetted_scouts: l2VettedScouts,
            l2_verified_scouts: l2VettedScouts,
            l3_active_hypotheses: l3ActiveHypotheses,
            l4_active_mandates: watchMandates.length,
            l4_active_rules: dynamicRules.length,
            l4_active_controls: watchMandates.length + dynamicRules.length,
          },
          action_cards: buildProactiveActionCards(db, nowMs, nowIso),
          watch_mandates: watchMandates,
          dynamic_rules: dynamicRules,
          discourse_hypotheses: listActiveDiscourseHypotheses(db),
          recent_chat: recentChat,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/chief-command',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ message?: unknown }>(ctx.req);
      const rawMessage = redactSecrets(String(body.message || '')).trim();
      if (!rawMessage) throw new HttpError(400, 'EMPTY_MESSAGE', 'message is required');

      const db = ctx.deps.intelDb;
      const nowMs = ctx.deps.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      try { initIntelAgentLoopSchema(db); } catch { /* ignore */ }

      const chatRepo = new OwnerChatRepository(db);
      const feedbackRepo = new OwnerFeedbackRepository(db);
      const ruleRepo = new DynamicRuleRepository(db);
      const goalRepo = new AgentGoalRepository(db);
      const signalRepo = new SignalPoolRepository(db);
      const mandateRepo = new WatchMandatesRepository(db);

      chatRepo.appendMessage({ threadId: WEB_CHAT_THREAD_ID, role: 'owner', content: rawMessage, nowIso });
      const recentMessages = chatRepo.listRecentMessages(WEB_CHAT_THREAD_ID, 8).map((m) => ({ role: m.role, content: m.content }));
      const systemSnapshot = buildOwnerSystemSnapshot({ intelDb: db, signalRepo, feedbackRepo, ruleRepo, goalRepo });
      const chatInput: OwnerChiefChatInput = { ownerMessage: rawMessage, recentMessages, systemSnapshot };

      let chiefOut: OwnerChiefChatOutput;
      const brainWithChat = ctx.deps.brain as BrainAdapter & { chatWithOwnerChief?: (inp: OwnerChiefChatInput) => Promise<OwnerChiefChatOutput> };
      if (typeof brainWithChat.chatWithOwnerChief === 'function') {
        try { chiefOut = await brainWithChat.chatWithOwnerChief(chatInput); }
        catch { chiefOut = parseOwnerIntentDeterministic(chatInput); }
      } else {
        chiefOut = parseOwnerIntentDeterministic(chatInput);
      }

      const appliedActions: ChiefAppliedActionDto[] = [];
      const extraNotes: string[] = [];
      let lastFeedbackId: string | null = null;
      const actor = ctx.adminActor || 'owner';

      for (const act of chiefOut.actions) {
        const res = executeChiefCommandAction(
          { db, feedbackRepo, ruleRepo, mandateRepo, actor, rawMessage, nowMs, nowIso },
          act,
        );
        if (res.applied) appliedActions.push(res.applied);
        if (res.note) extraNotes.push(res.note);
        if (res.feedbackId) lastFeedbackId = res.feedbackId;
      }

      const replyZh = [chiefOut.replyZh, ...extraNotes].filter(Boolean).join('\n');
      chatRepo.appendMessage({
        threadId: WEB_CHAT_THREAD_ID, role: 'chief', content: replyZh,
        actions: appliedActions as unknown as Array<Record<string, unknown>>, nowIso,
      });

      return {
        data: {
          ok: true,
          reply_zh: replyZh,
          applied_actions: appliedActions,
          blocked_forbidden_count: chiefOut.blockedForbiddenCount,
          feedback_id: lastFeedbackId,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/watch-mandates/:id/cancel',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      if (!id) throw new HttpError(400, 'INVALID_MANDATE_ID', 'Mandate id is required');
      try { initIntelAgentLoopSchema(ctx.deps.intelDb); } catch { /* ignore */ }
      const cancelled = new WatchMandatesRepository(ctx.deps.intelDb).cancelMandate(id, new Date(ctx.deps.nowFn()).toISOString());
      if (!cancelled) throw new HttpError(404, 'MANDATE_NOT_FOUND', `Watch mandate not found: ${id}`);
      return { data: { cancelled: true, id } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/dynamic-rules/:id/disable',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      if (!id) throw new HttpError(400, 'INVALID_RULE_ID', 'Rule id is required');
      const disabled = new DynamicRuleRepository(ctx.deps.intelDb).disableRule(id, new Date(ctx.deps.nowFn()).toISOString());
      if (!disabled) throw new HttpError(404, 'RULE_NOT_FOUND', `Dynamic rule not found: ${id}`);
      return { data: { disabled: true, id } };
    },
  },
];
