/**
 * Wave 7 Phase A: Owner Feedback Self-Evolution & TG Conversational Control Engine.
 * Strictly HTTP/router-free so it can run inside the TG poller, CLI, or unit tests.
 * - Handles `cb:fb:good|noise|teaser|undo|approve|reject:<ref>` callbacks
 * - Handles private Owner <-> Chief chat with strict L1/L2/L3 boundary enforcement
 * - Auto-mutes handles after >=2 noise feedbacks with 1-click `[↩️ 一键撤回]`
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter } from '@reson/brain-contract';
import {
  parseOwnerIntentDeterministic,
  type OwnerChiefAction,
  type OwnerChiefChatInput,
  type OwnerChiefChatOutput,
} from '@reson/brain-runtime';
import { redactSecrets } from '@reson/core';
import {
  AgentGoalRepository,
  AgentPolicyRepository,
  DynamicRuleRepository,
  OwnerChatRepository,
  OwnerFeedbackRepository,
  SignalPoolRepository,
} from '@reson/db';
import {
  applySourceGoodBoost,
  applySourceNoisePenalty,
  buildOwnerSystemSnapshot,
  cleanFeedbackHandle,
  collectAssociatedSources,
  enqueueOwnerResearchTask,
  executeApprovedL2Proposal,
  resolveSignalOrHandle,
} from './feedback-helpers.js';

export interface OwnerFeedbackButton {
  text: string;
  callback_data: string;
}

export interface OwnerFeedbackEngineResult {
  ok: boolean;
  replyText: string;
  callbackToast?: string;
  buttons?: OwnerFeedbackButton[][];
  feedbackId?: string;
  actionsExecuted?: string[];
}

export interface OwnerFeedbackEngineDeps {
  appDb: DatabaseSync;
  intelDb: DatabaseSync;
  brain: BrainAdapter;
  nowFn?: () => number;
  earlyTeaserEnabled?: boolean;
  sendOwnerReply?: (chatId: string, text: string, buttons?: OwnerFeedbackButton[][]) => Promise<unknown> | unknown;
}

const OWNER_CHAT_THREAD_ID = 'owner_tg';

export function createOwnerFeedbackEngine(deps: OwnerFeedbackEngineDeps) {
  const nowFn = deps.nowFn ?? (() => Date.now());
  const earlyTeaserEnabled = deps.earlyTeaserEnabled ?? true;
  const feedbackRepo = new OwnerFeedbackRepository(deps.intelDb);
  const ruleRepo = new DynamicRuleRepository(deps.intelDb);
  const policyRepo = new AgentPolicyRepository(deps.intelDb);
  const chatRepo = new OwnerChatRepository(deps.intelDb);
  const goalRepo = new AgentGoalRepository(deps.intelDb);
  const signalRepo = new SignalPoolRepository(deps.intelDb);

  const maybeNotify = async (chatId: string, text: string, buttons?: OwnerFeedbackButton[][]) => {
    if (deps.sendOwnerReply && chatId && text) {
      await deps.sendOwnerReply(chatId, text, buttons);
    }
  };

  function executeUndoById(targetId: string, nowIso: string): OwnerFeedbackEngineResult {
    const fb = feedbackRepo.getById(targetId);
    if (!fb) {
      const rule = ruleRepo.getById(targetId);
      if (rule) {
        ruleRepo.disableRule(rule.id, nowIso);
        return { ok: true, callbackToast: '规则已撤回', replyText: `↩️ 已停用动态规则 ${rule.id}（${rule.rule_kind}: ${rule.pattern}）。` };
      }
      return { ok: false, callbackToast: '未找到记录', replyText: `未找到可撤回的操作记录：${targetId}` };
    }
    if (fb.status === 'rolled_back') {
      return { ok: true, callbackToast: '已撤回过', replyText: `操作 ${fb.id} 此前已撤回，无需重复执行。`, feedbackId: fb.id };
    }
    let disabled = ruleRepo.disableBySourceFeedbackId(fb.id, nowIso);
    if (fb.rollback_ref && fb.rollback_ref.startsWith('rule_')) {
      if (ruleRepo.disableRule(fb.rollback_ref, nowIso)) disabled = Math.max(disabled, 1);
    }
    const demotedHandle = cleanFeedbackHandle(String(fb.applied_action?.demoted_handle || ''));
    let restoredAccount = false;
    if (demotedHandle) {
      const r = deps.intelDb
        .prepare(`UPDATE smart_accounts SET status = 'active', demote_reason = '', updated_at = ? WHERE LOWER(handle) = ? AND status = 'probation'`)
        .run(nowIso, demotedHandle);
      deps.intelDb
        .prepare(`UPDATE compounding_source_scores SET status = 'active', computed_at = ? WHERE LOWER(handle) = ? AND status = 'demoted'`)
        .run(nowIso, demotedHandle);
      restoredAccount = Number(r.changes || 0) > 0;
    }
    feedbackRepo.markRolledBack(fb.id, fb.rollback_ref || 'undone', nowIso);
    const details = [disabled > 0 ? `停用 ${disabled} 条动态规则` : '', restoredAccount ? `恢复信源 @${demotedHandle}` : ''].filter(Boolean).join('，');
    return {
      ok: true,
      callbackToast: '已撤回',
      replyText: `↩️ 已撤回操作 ${fb.id}${details ? `（${details}）` : ''}。`,
      feedbackId: fb.id,
    };
  }

  async function handleFeedbackCallback(input: {
    ownerUserId: string;
    chatId: string;
    callbackData: string;
  }): Promise<OwnerFeedbackEngineResult> {
    const nowMs = nowFn();
    const nowIso = new Date(nowMs).toISOString();
    const parts = String(input.callbackData || '').trim().split(':');
    if (parts.length < 4 || parts[0] !== 'cb' || parts[1] !== 'fb') {
      return { ok: false, callbackToast: '无效回调', replyText: '' };
    }
    const verb = parts[2]!;
    const ref = parts.slice(3).join(':');
    let result: OwnerFeedbackEngineResult;

    if (verb === 'undo') {
      result = executeUndoById(ref, nowIso);
    } else if (verb === 'approve') {
      const fb = feedbackRepo.getById(ref);
      if (!fb) result = { ok: false, callbackToast: '提案不存在', replyText: `未找到提案 ${ref}。` };
      else if (fb.status !== 'pending_approval') {
        result = { ok: true, callbackToast: '已处理', replyText: `提案 ${fb.id} 当前状态为 ${fb.status}，无需重复审批。`, feedbackId: fb.id };
      } else {
        const summary = executeApprovedL2Proposal({ appDb: deps.appDb, intelDb: deps.intelDb, policyRepo, feedbackRepo }, fb, nowIso);
        result = { ok: true, callbackToast: '已批准执行', replyText: `✅ ${summary}（${fb.id}）。`, feedbackId: fb.id };
      }
    } else if (verb === 'reject') {
      const fb = feedbackRepo.getById(ref);
      if (!fb) result = { ok: false, callbackToast: '提案不存在', replyText: `未找到提案 ${ref}。` };
      else {
        feedbackRepo.updateStatus(fb.id, 'rejected', { nowIso });
        result = { ok: true, callbackToast: '已拒绝', replyText: `❌ 已拒绝提案 ${fb.id}，未作任何变更。`, feedbackId: fb.id };
      }
    } else if (verb === 'good') {
      const { signal, handle } = resolveSignalOrHandle(deps.intelDb, signalRepo, ref);
      const sources = collectAssociatedSources(deps.intelDb, handle, signal?.author_handle);
      const boosted = applySourceGoodBoost(deps.intelDb, sources, nowIso);
      const fb = feedbackRepo.create({
        targetType: signal ? 'signal' : 'project', targetId: signal?.id || handle, projectHandle: handle,
        feedbackKind: 'good', noteText: 'Owner 点赞确认高价值信号',
        attribution: { sources, boosted_sources: boosted }, appliedAction: { early_hits_boosted: boosted }, status: 'applied', nowIso,
      });
      result = {
        ok: true, callbackToast: '👍 已记录高价值反馈', feedbackId: fb.id,
        replyText: `👍 已记录正向反馈（@${handle || ref}），${boosted} 个关联信源命中样本 +1。`,
      };
    } else if (verb === 'noise') {
      const { signal, handle } = resolveSignalOrHandle(deps.intelDb, signalRepo, ref);
      if (signal) signalRepo.updateStatus(signal.id, { poolStatus: 'dismissed', pushReason: 'Owner 标记为噪音', nowIso });
      const sources = collectAssociatedSources(deps.intelDb, handle, signal?.author_handle);
      const penalized = applySourceNoisePenalty(deps.intelDb, sources, nowIso);
      const prevNoise = handle
        ? feedbackRepo.listRecent(100, { projectHandle: handle }).filter((f) => f.feedback_kind === 'noise' && f.status === 'applied').length
        : 0;
      const noiseCount = prevNoise + 1;
      const fb = feedbackRepo.create({
        targetType: signal ? 'signal' : 'project', targetId: signal?.id || handle, projectHandle: handle,
        feedbackKind: 'noise', noteText: 'Owner 标记为噪音',
        attribution: { sources, penalized_sources: penalized, noise_count: noiseCount }, status: 'applied', nowIso,
      });
      const alreadyMuted = handle ? ruleRepo.listActiveRules('handle_mute').some((r) => r.pattern === handle) : true;
      if (handle && noiseCount >= 2 && !alreadyMuted) {
        const rule = ruleRepo.createRule({
          ruleKind: 'handle_mute', pattern: handle, description: `累计 ${noiseCount} 次噪音反馈自动静音`,
          sourceFeedbackId: fb.id, createdBy: 'feedback_engine', nowIso,
        });
        feedbackRepo.updateStatus(fb.id, 'applied', {
          appliedAction: { auto_rule_id: rule.id, rule_kind: 'handle_mute', pattern: handle }, rollbackRef: rule.id, nowIso,
        });
        result = {
          ok: true, callbackToast: '👎 已标记噪音并自动静音', feedbackId: fb.id,
          replyText: `👎 已将 @${handle} 标记为噪音（累计 ${noiseCount} 次），已自动创建 L1 静音规则 ${rule.id}（安全警报仍放行）。`,
          buttons: [[{ text: '↩️ 一键撤回', callback_data: `cb:fb:undo:${fb.id}` }]],
        };
      } else {
        result = {
          ok: true, callbackToast: '👎 已标记噪音', feedbackId: fb.id,
          replyText: `👎 已标记 @${handle || ref} 为噪音${signal ? '并移出信号池' : ''}，${penalized} 个非免死信源已记噪音罚分（累计 ${noiseCount}/2 次）。`,
        };
      }
    } else if (verb === 'teaser') {
      const { signal, handle } = resolveSignalOrHandle(deps.intelDb, signalRepo, ref);
      const fb = feedbackRepo.create({
        targetType: signal ? 'signal' : 'project', targetId: signal?.id || handle, projectHandle: handle,
        feedbackKind: 'teaser', noteText: 'Owner 归类为仅预告', status: 'applied', nowIso,
      });
      if (signal) {
        deps.intelDb
          .prepare(`UPDATE signal_pool SET certainty = 'uncertain_teaser', pool_status = 'held_in_pool', push_reason = 'Owner 归类为仅预告', updated_at = ? WHERE id = ?`)
          .run(nowIso, signal.id);
      }
      if (earlyTeaserEnabled) {
        const { goal } = goalRepo.scheduleGoal({
          dedupKey: `followup:${signal?.id || `${handle}:${fb.id}`}`,
          goalType: 'teaser_followup', targetHandle: handle, targetRefId: signal?.id || '',
          priority: 60, maxAttempts: 3, scheduledFor: new Date(nowMs + 2 * 3600 * 1000).toISOString(),
          payload: { feedback_id: fb.id }, createdBy: 'owner_feedback', rescheduleIfTerminal: true, nowIso,
        });
        result = {
          ok: true, callbackToast: '🟡 已归类仅预告', feedbackId: fb.id,
          replyText: `🟡 已将 @${handle || ref} 归类为「仅预告」并回退信号池，已排期自动跟进目标（${goal.id}）。`,
        };
      } else {
        result = {
          ok: true, callbackToast: '🟡 已归类仅预告', feedbackId: fb.id,
          replyText: `🟡 已将 @${handle || ref} 归类为「仅预告」并静音，不触发自动跟进。`,
        };
      }
    } else {
      result = { ok: false, callbackToast: '未知操作', replyText: `未知反馈指令：${verb}` };
    }

    await maybeNotify(input.chatId, result.replyText, result.buttons);
    return result;
  }

  function applyChiefAction(
    act: OwnerChiefAction,
    ownerText: string,
    nowIso: string
  ): { note?: string; buttonRow?: OwnerFeedbackButton[]; feedbackId?: string } {
    if (act.level === 'L2' || act.requiresApproval) {
      const fb = feedbackRepo.create({
        targetType: 'proposal', targetId: act.handle || act.chainSlug || act.policyKey || act.type,
        projectHandle: act.handle || '', feedbackKind: 'instruction', noteText: ownerText.slice(0, 200),
        appliedAction: { ...act }, status: 'pending_approval', nowIso,
      });
      return {
        feedbackId: fb.id,
        note: `📋 L2 提案 ${fb.id} 等待审批：${act.reasonZh}`,
        buttonRow: [
          { text: '✅ 批准', callback_data: `cb:fb:approve:${fb.id}` },
          { text: '❌ 拒绝', callback_data: `cb:fb:reject:${fb.id}` },
        ],
      };
    }
    if (act.type === 'research_project' && act.handle) {
      const taskId = enqueueOwnerResearchTask(deps.intelDb, cleanFeedbackHandle(act.handle), act.reasonZh, nowIso);
      return { note: `🔎 已入队深研任务 ${taskId}（@${cleanFeedbackHandle(act.handle)}）。` };
    }
    if (act.type === 'add_dynamic_rule' && act.pattern && act.ruleKind) {
      const fb = feedbackRepo.create({
        targetType: 'chat', targetId: act.handle || act.pattern, projectHandle: act.handle || '',
        feedbackKind: 'instruction', noteText: ownerText.slice(0, 200), status: 'applied', nowIso,
      });
      const rule = ruleRepo.createRule({
        ruleKind: act.ruleKind, pattern: act.pattern, description: act.reasonZh,
        sourceFeedbackId: fb.id, createdBy: 'owner_chat', nowIso,
      });
      feedbackRepo.updateStatus(fb.id, 'applied', {
        appliedAction: { rule_id: rule.id, rule_kind: rule.rule_kind, pattern: rule.pattern }, rollbackRef: rule.id, nowIso,
      });
      return {
        feedbackId: fb.id,
        note: `⚡ 规则已即时生效：${rule.id}（${rule.rule_kind}: ${rule.pattern}）`,
        buttonRow: [{ text: '↩️ 一键撤回', callback_data: `cb:fb:undo:${fb.id}` }],
      };
    }
    if (act.type === 'demote_source' && act.handle) {
      const h = cleanFeedbackHandle(act.handle);
      const acct = deps.intelDb.prepare(`SELECT pinned_immune FROM smart_accounts WHERE LOWER(handle) = ?`).get(h) as { pinned_immune?: number } | undefined;
      if (Number(acct?.pinned_immune || 0) === 1) return { note: `🛡️ @${h} 为核心免死信源，受保护不可降权。` };
      deps.intelDb.prepare(`UPDATE smart_accounts SET status = 'probation', demoted_at = ?, demote_reason = ?, updated_at = ? WHERE LOWER(handle) = ? AND pinned_immune = 0`).run(nowIso, act.reasonZh, nowIso, h);
      deps.intelDb.prepare(`UPDATE compounding_source_scores SET status = 'demoted', computed_at = ? WHERE LOWER(handle) = ? AND pinned_immune = 0`).run(nowIso, h);
      const fb = feedbackRepo.create({
        targetType: 'source', targetId: h, projectHandle: h, feedbackKind: 'instruction',
        noteText: ownerText.slice(0, 200), appliedAction: { demoted_handle: h }, rollbackRef: `demote:${h}`, status: 'applied', nowIso,
      });
      return {
        feedbackId: fb.id,
        note: `⬇️ 信源 @${h} 已降权观察。`,
        buttonRow: [{ text: '↩️ 一键撤回', callback_data: `cb:fb:undo:${fb.id}` }],
      };
    }
    if (act.type === 'rollback_action') {
      const targetId = act.targetId || feedbackRepo.listRecent(20, { status: 'applied' }).find((f) => Boolean(f.rollback_ref))?.id || '';
      if (!targetId) return { note: '当前没有找到可撤回的最近操作。' };
      const undone = executeUndoById(targetId, nowIso);
      return { note: undone.replyText, feedbackId: undone.feedbackId };
    }
    return {};
  }

  async function handleOwnerChatMessage(input: {
    ownerUserId: string;
    chatId: string;
    text: string;
    replyToText?: string;
  }): Promise<OwnerFeedbackEngineResult> {
    const nowIso = new Date(nowFn()).toISOString();
    const cleanText = redactSecrets(String(input.text || '')).trim();
    if (!cleanText) return { ok: false, replyText: '' };

    chatRepo.appendMessage({ threadId: OWNER_CHAT_THREAD_ID, role: 'owner', content: cleanText, nowIso });
    const recentMessages = chatRepo.listRecentMessages(OWNER_CHAT_THREAD_ID, 8).map((m) => ({ role: m.role, content: m.content }));
    const systemSnapshot = buildOwnerSystemSnapshot({ intelDb: deps.intelDb, signalRepo, feedbackRepo, ruleRepo, goalRepo });
    const ownerMessage = input.replyToText?.trim()
      ? `[回复消息: ${redactSecrets(input.replyToText).slice(0, 140)}]\n${cleanText}`
      : cleanText;
    const chatInput: OwnerChiefChatInput = { ownerMessage, recentMessages, systemSnapshot };

    let chiefOut: OwnerChiefChatOutput;
    const brainWithChat = deps.brain as BrainAdapter & { chatWithOwnerChief?: (inp: OwnerChiefChatInput) => Promise<OwnerChiefChatOutput> };
    if (typeof brainWithChat.chatWithOwnerChief === 'function') {
      try { chiefOut = await brainWithChat.chatWithOwnerChief(chatInput); }
      catch { chiefOut = parseOwnerIntentDeterministic(chatInput); }
    } else {
      chiefOut = parseOwnerIntentDeterministic(chatInput);
    }

    const notes: string[] = [];
    const buttons: OwnerFeedbackButton[][] = [];
    const actionsExecuted: string[] = [];
    let lastFeedbackId: string | undefined;

    for (const act of chiefOut.actions) {
      const outcome = applyChiefAction(act, cleanText, nowIso);
      if (outcome.note) notes.push(outcome.note);
      if (outcome.buttonRow?.length) buttons.push(outcome.buttonRow);
      if (outcome.feedbackId) lastFeedbackId = outcome.feedbackId;
      actionsExecuted.push(act.type);
    }

    const replyText = [chiefOut.replyZh, ...notes].filter(Boolean).join('\n');
    chatRepo.appendMessage({
      threadId: OWNER_CHAT_THREAD_ID, role: 'chief', content: replyText,
      actions: chiefOut.actions as unknown as Array<Record<string, unknown>>, nowIso,
    });
    await maybeNotify(input.chatId, replyText, buttons.length ? buttons : undefined);
    return { ok: true, replyText, buttons: buttons.length ? buttons : undefined, feedbackId: lastFeedbackId, actionsExecuted };
  }

  return {
    handleFeedbackCallback,
    handleOwnerChatMessage,
    buildSystemSnapshot: () => buildOwnerSystemSnapshot({ intelDb: deps.intelDb, signalRepo, feedbackRepo, ruleRepo, goalRepo }),
  };
}
