/**
 * Owner Chief Conversational Agent — natural-language Owner <-> Chief interface.
 * Enforces L1 (auto) / L2 (approval) / L3 (forbidden) boundaries via system prompt + deterministic
 * output sanitizer, with an offline/timeout deterministic intent parser fallback.
 */

import { Agent } from '@mastra/core/agent';
import { extractHandleString } from '@reson/core';
import { ROLE_LIMITS, type ResolvedBrainRuntimeConfig } from '../config.js';
import type { MastraGatewayClient } from '../gateway.js';
import { extractJsonObject, trimToolPayload } from '../payload-trimmer.js';
import { redactSecrets } from '../redaction.js';
import {
  OWNER_WATCH_MANDATE_KINDS,
  extractFilterPattern,
  extractFirstHandle,
  extractMandateChainSlug,
  inferWatchMandateKind,
  parseCancelWatchMandateIntent,
  parseCreateWatchMandateIntent,
  type OwnerChiefWatchMandateKind,
} from './owner-chief-helpers.js';

export type { OwnerChiefWatchMandateKind };

export type OwnerChiefL1ActionType =
  | 'inspect_status' | 'inspect_errors' | 'research_project'
  | 'add_dynamic_rule' | 'demote_source' | 'rollback_action'
  | 'create_watch_mandate' | 'cancel_watch_mandate' | 'answer_only';
export type OwnerChiefL2ActionType = 'update_policy' | 'propose_skill_patch' | 'toggle_chain_patrol' | 'promote_win';
export type OwnerChiefActionType = OwnerChiefL1ActionType | OwnerChiefL2ActionType;
export type OwnerChiefActionLevel = 'L1' | 'L2';
export type OwnerChiefDynamicRuleKind = 'noise_pattern' | 'teaser_pattern' | 'actionable_pattern' | 'handle_mute';

export interface OwnerChiefSystemSnapshot {
  healthy: boolean;
  openErrorCount: number;
  recentErrors: Array<{ id: string; category: string; handle: string; title: string }>;
  recentSignals: Array<{ id: string; handle: string; certainty: string; poolStatus: string; summaryZh: string }>;
  recentFeedback: Array<{ kind: string; handle: string; note: string }>;
  activeDynamicRuleCount: number;
  scheduledGoalCount: number;
  topProjects: Array<{ handle: string; grade: string; chain: string; oneLinerZh: string }>;
}

export interface OwnerChiefChatInput {
  ownerMessage: string;
  recentMessages: Array<{ role: 'owner' | 'chief'; content: string }>;
  systemSnapshot: OwnerChiefSystemSnapshot;
}

export interface OwnerChiefAction {
  type: OwnerChiefActionType;
  level: OwnerChiefActionLevel;
  requiresApproval: boolean;
  handle?: string;
  ruleKind?: OwnerChiefDynamicRuleKind;
  pattern?: string;
  targetId?: string;
  policyKey?: string;
  policyValue?: unknown;
  chainSlug?: string;
  enabled?: boolean;
  mandateKind?: OwnerChiefWatchMandateKind;
  instructionZh?: string;
  reasonZh: string;
}

export interface OwnerChiefChatOutput {
  replyZh: string;
  actions: OwnerChiefAction[];
  blockedForbiddenCount: number;
  usedFallback: boolean;
  modelId?: string;
}

export interface OwnerChiefChatContext {
  config: ResolvedBrainRuntimeConfig;
  gateway: MastraGatewayClient;
}

const OWNER_CHAT_TIMEOUT_MS = 10_000;
const L1_TYPES = new Set<string>([
  'inspect_status', 'inspect_errors', 'research_project', 'add_dynamic_rule',
  'demote_source', 'rollback_action', 'create_watch_mandate', 'cancel_watch_mandate', 'answer_only',
]);
const L2_TYPES = new Set<string>(['update_policy', 'propose_skill_patch', 'toggle_chain_patrol', 'promote_win']);
const RULE_KINDS = new Set<string>(['noise_pattern', 'teaser_pattern', 'actionable_pattern', 'handle_mute']);
const L3_FORBIDDEN_RE =
  /soul\.md|\.env\b|改代码|修改源码|改源码|编辑代码|改表结构|修改数据库结构|drop\s+table|alter\s+table|create\s+table|edit_code|modify_code|schema_change|modify_soul|edit_env|private[_\s-]?key|seed\s*phrase|私钥|助记词|签名转账|帮我交易|下单买入|自动交易|execute[_\s-]?trade|sign[_\s-]?tx|wallet[_\s-]?transfer/i;

const SYSTEM_INSTRUCTIONS = [
  'You are AlphaRadar Owner Chief speaking directly with the Owner in concise Chinese.',
  'STRICT L1/L2/L3 PERMISSION BOUNDARY:',
  '- L1 (auto, requiresApproval=false): inspect_status, inspect_errors, research_project, add_dynamic_rule (noise_pattern|teaser_pattern|handle_mute), demote_source, rollback_action, create_watch_mandate (mandateKind: spinoff_watch|window_watch|topic_rescope, instructionZh), cancel_watch_mandate (targetId or handle), answer_only.',
  '- L2 (approval-required, requiresApproval=true): update_policy, propose_skill_patch, toggle_chain_patrol, promote_win.',
  '- L3 (HARD FORBIDDEN — NEVER emit; refuse in replyZh and return answer_only): code edits, DB schema changes, .env/SOUL.md edits, wallet trading/signing.',
  'Return ONLY JSON: {"replyZh":"简洁中文回复","actions":[{"type":"...","level":"L1|L2","requiresApproval":false,"handle":"","ruleKind":"","pattern":"","targetId":"","policyKey":"","policyValue":null,"chainSlug":"","enabled":true,"mandateKind":"","instructionZh":"","reasonZh":"中文原因"}]}',
].join('\n');

const mkFallback = (replyZh: string, action: OwnerChiefAction, blockedForbiddenCount = 0): OwnerChiefChatOutput =>
  ({ replyZh, actions: [action], blockedForbiddenCount, usedFallback: true });

export function sanitizeOwnerChiefActions(rawActions: unknown): { actions: OwnerChiefAction[]; blockedForbiddenCount: number } {
  const actions: OwnerChiefAction[] = [];
  let blockedForbiddenCount = 0;

  for (const item of Array.isArray(rawActions) ? rawActions.slice(0, 8) : []) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const type = String(obj.type || '').trim();
    const isL1 = L1_TYPES.has(type);
    const isL2 = L2_TYPES.has(type);
    if (!isL1 && !isL2) { blockedForbiddenCount += 1; continue; }

    const probe = JSON.stringify([
      type, obj.handle, obj.pattern, obj.targetId, obj.policyKey,
      obj.policyValue, obj.chainSlug, obj.mandateKind, obj.instructionZh, obj.reasonZh,
    ]);
    if (L3_FORBIDDEN_RE.test(probe)) { blockedForbiddenCount += 1; continue; }

    const level: OwnerChiefActionLevel = isL2 ? 'L2' : 'L1';
    const handle = obj.handle ? extractHandleString(obj.handle) || undefined : undefined;
    const rawKind = typeof obj.ruleKind === 'string' ? obj.ruleKind.trim() : '';
    const ruleKind = RULE_KINDS.has(rawKind) ? (rawKind as OwnerChiefDynamicRuleKind) : undefined;
    const rawMandateKind = typeof obj.mandateKind === 'string' ? obj.mandateKind.trim() : '';
    const explicitMandateKind = OWNER_WATCH_MANDATE_KINDS.has(rawMandateKind)
      ? (rawMandateKind as OwnerChiefWatchMandateKind) : undefined;
    let pattern = typeof obj.pattern === 'string' ? redactSecrets(obj.pattern).trim().slice(0, 120) : undefined;
    const targetId = typeof obj.targetId === 'string' && obj.targetId.trim() ? obj.targetId.trim().slice(0, 80) : undefined;
    const policyKey = typeof obj.policyKey === 'string' && obj.policyKey.trim() ? obj.policyKey.trim().slice(0, 80) : undefined;
    const chainSlug = typeof obj.chainSlug === 'string' && obj.chainSlug.trim() ? obj.chainSlug.trim().toLowerCase().slice(0, 40) : undefined;
    const instructionZh = typeof obj.instructionZh === 'string' && obj.instructionZh.trim()
      ? redactSecrets(obj.instructionZh.trim()).slice(0, 240) : undefined;
    const reasonZh = redactSecrets(typeof obj.reasonZh === 'string' ? obj.reasonZh.trim() : '').slice(0, 200) || `执行 ${type}`;

    if ((type === 'research_project' || type === 'demote_source') && !handle) continue;
    if (type === 'add_dynamic_rule') {
      const resolvedKind: OwnerChiefDynamicRuleKind = ruleKind || (handle && !pattern ? 'handle_mute' : 'noise_pattern');
      if (resolvedKind === 'handle_mute' && !pattern && handle) pattern = handle;
      if (!pattern) continue;
      actions.push({ type, level: 'L1', requiresApproval: false, ...(handle ? { handle } : {}), ruleKind: resolvedKind, pattern, reasonZh });
    } else if (type === 'create_watch_mandate') {
      const mandateKind = inferWatchMandateKind({
        explicitKind: explicitMandateKind,
        handle,
        text: [instructionZh, pattern, reasonZh].filter(Boolean).join(' '),
      });
      if (mandateKind === 'topic_rescope' && !chainSlug && !pattern && !instructionZh) continue;
      const finalInstructionZh = instructionZh || pattern || (handle ? `盯防 @${handle}` : chainSlug ? `重点关注 ${chainSlug}` : reasonZh);
      actions.push({
        type, level: 'L1', requiresApproval: false, mandateKind,
        ...(handle ? { handle } : {}), ...(chainSlug ? { chainSlug } : {}),
        ...(pattern ? { pattern } : {}), instructionZh: finalInstructionZh, reasonZh,
      });
    } else if (type === 'cancel_watch_mandate') {
      if (!targetId && !handle && !chainSlug && !pattern) continue;
      actions.push({
        type, level: 'L1', requiresApproval: false,
        ...(targetId ? { targetId } : {}), ...(handle ? { handle } : {}),
        ...(chainSlug ? { chainSlug } : {}), ...(pattern ? { pattern } : {}), reasonZh,
      });
    } else {
      actions.push({
        type: type as OwnerChiefActionType, level, requiresApproval: level === 'L2',
        ...(handle ? { handle } : {}), ...(ruleKind ? { ruleKind } : {}), ...(pattern ? { pattern } : {}),
        ...(targetId ? { targetId } : {}), ...(policyKey ? { policyKey, policyValue: obj.policyValue } : {}),
        ...(chainSlug ? { chainSlug } : {}), ...(typeof obj.enabled === 'boolean' ? { enabled: obj.enabled } : {}),
        reasonZh,
      });
    }
    if (actions.length >= 4) break;
  }
  return { actions, blockedForbiddenCount };
}

export function parseOwnerIntentDeterministic(input: OwnerChiefChatInput): OwnerChiefChatOutput {
  const msg = redactSecrets(String(input.ownerMessage || '')).trim();
  const snap = input.systemSnapshot;
  const handle = extractFirstHandle(msg);

  if (L3_FORBIDDEN_RE.test(msg)) {
    return mkFallback(
      '抱歉，该请求触及 L3 安全红线（禁止修改代码、数据库表结构、.env / SOUL.md 或执行交易/钱包签名），已拒绝执行。',
      { type: 'answer_only', level: 'L1', requiresApproval: false, reasonZh: '命中 L3 安全红线，仅拒绝说明。' },
      1,
    );
  }
  const cancelWatch = parseCancelWatchMandateIntent(msg);
  if (cancelWatch) return mkFallback(cancelWatch.replyZh, cancelWatch.action);
  if (/撤回|回滚|撤销|rollback|undo/i.test(msg)) {
    const m = msg.match(/\b((?:fb|rule|act|goal)_[a-zA-Z0-9_-]+)\b|#([a-zA-Z0-9_-]{2,40})/);
    const targetId = m?.[1] || m?.[2];
    return mkFallback(
      targetId ? `好的，立即撤回操作 ${targetId}。` : '好的，立即撤回最近一条可回滚规则/操作。',
      { type: 'rollback_action', level: 'L1', requiresApproval: false, ...(targetId ? { targetId } : {}), reasonZh: '按指令执行撤回操作。' },
    );
  }
  if (/静音|屏蔽账号|不再关注|\bmute\b/i.test(msg) && handle) {
    return mkFallback(`好的，已为 @${handle} 添加静音规则（handle_mute），后续将暂停该账号推送。`,
      { type: 'add_dynamic_rule', level: 'L1', requiresApproval: false, handle, ruleKind: 'handle_mute', pattern: handle, reasonZh: `静音 @${handle}` });
  }
  if (/降权|降级信源|降低权重|\bdemote\b/i.test(msg) && handle) {
    return mkFallback(`收到，立即对信源 @${handle} 执行降权核查（免死核心信源仍受保护）。`,
      { type: 'demote_source', level: 'L1', requiresApproval: false, handle, reasonZh: `按指令降权 @${handle}` });
  }
  const createWatch = parseCreateWatchMandateIntent(msg);
  if (createWatch) return mkFallback(createWatch.replyZh, createWatch.action);
  if (/深研|研究|查一下|调研|分析项目|分析\s*@|\bresearch\b|\banalyze\b/i.test(msg) && handle) {
    return mkFallback(`收到，已安排深度研判 @${handle} 并入队执行。`,
      { type: 'research_project', level: 'L1', requiresApproval: false, handle, reasonZh: `按指令深研 @${handle}` });
  }
  if (/别推|不要推|少推|过滤|屏蔽|不算确认|归入预告|归为预告|\bfilter\b/i.test(msg)) {
    const isTeaser = /预告|teaser|不算确认|未确认/i.test(msg);
    const pattern = extractFilterPattern(msg);
    const ruleKind: OwnerChiefDynamicRuleKind = !pattern && handle ? 'handle_mute' : isTeaser ? 'teaser_pattern' : 'noise_pattern';
    const finalPattern = pattern || handle || '';
    if (finalPattern) {
      const label = ruleKind === 'handle_mute' ? `静音 @${finalPattern}` : ruleKind === 'teaser_pattern' ? `归类为预告「${finalPattern}」` : `过滤关键词「${finalPattern}」`;
      return mkFallback(`好的，已新增动态规则：${label}。`, {
        type: 'add_dynamic_rule', level: 'L1', requiresApproval: false,
        ...(handle ? { handle } : {}), ruleKind, pattern: finalPattern, reasonZh: label,
      });
    }
  }
  if (/报错|错误|异常|告警|超时|\berror|\bissues|故障/i.test(msg)) {
    const topErrs = snap.recentErrors.slice(0, 3).map((e) => `[${e.category}] @${e.handle || '-'}: ${e.title}`).join('；');
    return mkFallback(
      snap.openErrorCount > 0 ? `当前有 ${snap.openErrorCount} 条未解决报错：${topErrs || '详见报错中心'}。` : '当前报错中心清零（0 条未解决报错），系统运行正常。',
      { type: 'inspect_errors', level: 'L1', requiresApproval: false, reasonZh: '查看当前报错与异常摘要。' },
    );
  }
  if (/状态|巡检|健康|概况|汇报|看板|\bstatus\b|\bhealth\b/i.test(msg)) {
    const topStr = snap.topProjects.slice(0, 3).map((p) => `@${p.handle}(${p.grade}/${p.chain})`).join('、');
    return mkFallback(
      `系统状态：${snap.healthy ? '健康' : '异常'}｜未解决报错 ${snap.openErrorCount} 条｜动态规则 ${snap.activeDynamicRuleCount} 条｜待执行目标 ${snap.scheduledGoalCount} 项${topStr ? `｜重点项目：${topStr}` : ''}。`,
      { type: 'inspect_status', level: 'L1', requiresApproval: false, reasonZh: '汇报当前系统健康与运行概况。' },
    );
  }
  if (/改技能|更新\s*skill|skill\s*patch|规则文档/i.test(msg)) {
    return mkFallback('已生成 L2 技能补丁提案，需您审批确认后才会写入 skills 文档。',
      { type: 'propose_skill_patch', level: 'L2', requiresApproval: true, pattern: msg.slice(0, 120), reasonZh: '提议增量更新技能规则（需审批）。' });
  }
  if (/(?:开启|恢复|关闭|暂停|停用).*巡逻|巡逻.*(?:开启|恢复|关闭|暂停|停用)|toggle.*patrol/i.test(msg)) {
    const enabled = /开启|恢复|启动|enable/i.test(msg);
    const chainSlug = extractMandateChainSlug(msg) || msg.match(/\b(base|megaeth|zero|monad|berachain|solana|abstract|ethereum|arbitrum)\b/i)?.[1]?.toLowerCase();
    return mkFallback(`已生成 L2 公链巡逻切换提案（${chainSlug || '指定公链'} -> ${enabled ? '开启' : '暂停'}），请审批确认。`,
      { type: 'toggle_chain_patrol', level: 'L2', requiresApproval: true, ...(chainSlug ? { chainSlug } : {}), enabled, reasonZh: '调整公链巡逻开关（需审批）。' });
  }
  if (/收录战绩|上战绩|历史战绩|promote\s*win/i.test(msg)) {
    return mkFallback(`已生成 L2 战绩收录提案${handle ? `（@${handle}）` : ''}，请审批确认。`,
      { type: 'promote_win', level: 'L2', requiresApproval: true, ...(handle ? { handle } : {}), reasonZh: '提议收录历史战绩（需审批）。' });
  }
  if (/策略|阈值|冷却|\bpolicy\b/i.test(msg)) {
    return mkFallback('已生成 L2 策略调整提案，请审批确认后再应用。',
      { type: 'update_policy', level: 'L2', requiresApproval: true, policyKey: 'owner_policy_update', policyValue: msg.slice(0, 120), reasonZh: '提议更新运行策略（需审批）。' });
  }
  return mkFallback(
    `收到。当前系统${snap.healthy ? '运行正常' : '存在异常'}（未解决报错 ${snap.openErrorCount} 条，活跃规则 ${snap.activeDynamicRuleCount} 条）。您可以发「状态」「报错」「深研 @handle」「盯紧 @handle ...」「改题重点关注 ...」「取消盯防 ...」「别推 xxx」「降权 @handle」「静音 @handle」或「撤回」。`,
    { type: 'answer_only', level: 'L1', requiresApproval: false, reasonZh: '常规对话回复。' },
  );
}

export async function runOwnerChiefChat(ctx: OwnerChiefChatContext, input: OwnerChiefChatInput): Promise<OwnerChiefChatOutput> {
  const ownerMessage = redactSecrets(String(input.ownerMessage || '')).trim();
  if (!ownerMessage) return parseOwnerIntentDeterministic({ ...input, ownerMessage: '状态' });
  if (L3_FORBIDDEN_RE.test(ownerMessage)) return parseOwnerIntentDeterministic(input);

  const history = (Array.isArray(input.recentMessages) ? input.recentMessages : [])
    .slice(-6).map((m) => `${m.role === 'owner' ? 'Owner' : 'Chief'}: ${redactSecrets(String(m.content || '')).slice(0, 240)}`).join('\n');
  const prompt = [
    `System snapshot:\n${JSON.stringify(trimToolPayload(input.systemSnapshot, 3600))}`,
    history ? `Recent conversation:\n${history}` : '',
    `Latest Owner message:\n${ownerMessage}`,
    'Respond with JSON {"replyZh":"...","actions":[...]}. Follow L1/L2/L3 boundaries strictly.',
  ].filter(Boolean).join('\n\n');

  const deadlineAt = Date.now() + OWNER_CHAT_TIMEOUT_MS;
  try {
    const llmRun = await ctx.gateway.runWithModelFallback(
      { preferredModel: ctx.config.primaryModel, priority: ROLE_LIMITS.CHIEF.priority, maxAttempts: 2, caller: 'owner-chat' },
      async ({ model }) => {
        const remainingMs = deadlineAt - Date.now();
        if (remainingMs < 1_000) throw new Error('OWNER_CHAT_TIMEOUT');
        const agent = new Agent({ id: 'owner-chief-chat', name: 'AlphaRadar Owner Chief Chat', instructions: SYSTEM_INSTRUCTIONS, model });
        return agent.generate(prompt, {
          maxSteps: 1,
          abortSignal: AbortSignal.timeout(remainingMs),
          modelSettings: { temperature: 0.1, maxOutputTokens: Math.min(1200, ctx.config.maxOutputTokens) },
        });
      },
    );
    const parsed = extractJsonObject<Record<string, unknown>>(llmRun.value.text || '');
    if (parsed && typeof parsed.replyZh === 'string' && parsed.replyZh.trim()) {
      const { actions, blockedForbiddenCount } = sanitizeOwnerChiefActions(parsed.actions);
      const cleanReply = redactSecrets(parsed.replyZh.trim()).slice(0, 1200);
      if (blockedForbiddenCount > 0 && actions.length === 0) {
        return {
          replyZh: `${cleanReply}（已拦截 ${blockedForbiddenCount} 项越权 L3 操作）`,
          actions: [{ type: 'answer_only', level: 'L1', requiresApproval: false, reasonZh: '已过滤 L3 越权动作。' }],
          blockedForbiddenCount, usedFallback: false, modelId: llmRun.modelId,
        };
      }
      return {
        replyZh: cleanReply,
        actions: actions.length > 0 ? actions : [{ type: 'answer_only', level: 'L1', requiresApproval: false, reasonZh: '纯对话答复。' }],
        blockedForbiddenCount, usedFallback: false, modelId: llmRun.modelId,
      };
    }
  } catch { /* fall through to deterministic parser */ }
  return parseOwnerIntentDeterministic(input);
}
