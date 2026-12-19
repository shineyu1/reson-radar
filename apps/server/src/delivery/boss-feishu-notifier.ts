/**
 * Internal Boss Governance Notifier — PRIVATE FEISHU ONLY (NEVER sent to Telegram).
 * Handles:
 * 1. agent_issues operational alerts
 * 2. skills/*.md patch / whitelist change before/after Diff cards with 1-click rollback URL
 * 3. Smart-account demotion alerts (14-day review window; pinned_immune accounts are never auto-demoted)
 * 4. Persists every change in app.db `boss_change_logs` and captures dry-run cards for automated tests.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets } from '@reson/core';
import {
  buildFeishuInteractiveCard,
  isDeliveryDryRunEnv,
  sendFeishuWebhook,
  type FeishuCardPayload,
  type FeishuSendResult,
} from './feishu-webhook.js';
import { resolveOwnerFeishuTarget } from './owner-feishu-target.js';

export type BossChangeType =
  | 'skill_patch'
  | 'skill_rollback'
  | 'whitelist_update'
  | 'chain_roster_update'
  | 'smart_account_demotion'
  | 'agent_issue_alert';

export interface BossCapturedMessage {
  id: string;
  change_type: BossChangeType;
  channel: 'feishu_boss_private';
  title: string;
  diff_before?: string;
  diff_after?: string;
  rollback_token?: string;
  card: FeishuCardPayload;
  result: FeishuSendResult;
  created_at: string;
}

export interface BossFeishuNotifierOptions {
  appDb?: DatabaseSync | null;
  webhookUrl?: string;
  secret?: string;
  publicAppUrl?: string;
  dryRun?: boolean;
  fetchFn?: typeof globalThis.fetch;
  env?: Record<string, string | undefined>;
}

function buildUnifiedDiffPreview(before: string, after: string): string {
  const bLines = String(before || '').split('\n');
  const aLines = String(after || '').split('\n');
  const removed = bLines.filter((l) => !aLines.includes(l)).slice(0, 12).map((l) => `- ${l}`);
  const added = aLines.filter((l) => !bLines.includes(l)).slice(0, 12).map((l) => `+ ${l}`);
  const lines = [...removed, ...added];
  if (lines.length === 0) return '(no line changes)';
  return lines.join('\n').slice(0, 1500);
}

export interface BossFeishuNotifier {
  readonly channel: 'feishu_boss_private';
  notifyAgentIssue(input: {
    issueId: string | number;
    agentRole: string;
    severity: string;
    summary: string;
    detail?: string;
    nowMs?: number;
  }): Promise<BossCapturedMessage>;
  notifySkillPatchDiff(input: {
    skillName: string;
    versionId: string;
    previousVersionId?: string;
    rationale: string;
    beforeContent: string;
    afterContent: string;
    actor?: string;
    nowMs?: number;
  }): Promise<BossCapturedMessage>;
  notifyWhitelistChange(input: {
    targetKind: 'chain_roster' | 'old_protocol_whitelist';
    targetKey: string;
    action: 'add' | 'update' | 'remove';
    beforeSummary: string;
    afterSummary: string;
    actor?: string;
    nowMs?: number;
  }): Promise<BossCapturedMessage>;
  notifySmartAccountDemotion(input: {
    handle: string;
    reason: string;
    wilsonScore: number;
    spamRatio: number;
    graceDays?: number;
    nowMs?: number;
  }): Promise<BossCapturedMessage>;
  getCaptured(): BossCapturedMessage[];
  clearCaptured(): void;
}

export function createBossFeishuNotifier(options: BossFeishuNotifierOptions = {}): BossFeishuNotifier {
  const env = options.env ?? process.env;
  const captured: BossCapturedMessage[] = [];

  function resolveConfig() {
    const explicitUrl = String(options.webhookUrl ?? env.FEISHU_BOSS_WEBHOOK_URL ?? '').trim();
    const explicitSecret = String(options.secret ?? env.FEISHU_BOSS_SIGNING_SECRET ?? env.FEISHU_BOSS_WEBHOOK_SECRET ?? '').trim();
    const ownerTarget = !explicitUrl ? resolveOwnerFeishuTarget(options.appDb, env) : null;
    const webhookUrl = explicitUrl || ownerTarget?.webhookUrl || '';
    const secret = explicitSecret || ownerTarget?.secret || '';
    const publicAppUrl = String(options.publicAppUrl ?? env.PUBLIC_APP_URL ?? 'http://127.0.0.1:3480').replace(/\/+$/, '');
    const bossDryRun = ['1', 'true', 'yes', 'on'].includes(String(env.FEISHU_BOSS_DRY_RUN || '').trim().toLowerCase());
    const defaultDryRun =
      options.dryRun !== undefined
        ? options.dryRun
        : (bossDryRun || isDeliveryDryRunEnv(env) || !webhookUrl || String(env.NODE_ENV || '').toLowerCase() === 'test');
    return { webhookUrl, secret, publicAppUrl, dryRun: defaultDryRun };
  }

  function persistBossChangeLog(entry: {
    id: string;
    changeType: BossChangeType;
    targetRef: string;
    actor: string;
    summaryZh: string;
    summaryEn: string;
    diffText: string;
    beforeText: string;
    afterText: string;
    versionId: string;
    feishuNotifiedAt: string;
    nowIso: string;
  }): void {
    const db = options.appDb;
    if (!db) return;
    db.prepare(`
      INSERT INTO boss_change_logs (
        id, change_type, target_ref, actor, summary_zh, summary_en,
        diff_text, before_snapshot, after_snapshot, version_id,
        status, feishu_notified_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'applied', ?, ?)
    `).run(
      entry.id,
      entry.changeType,
      entry.targetRef,
      entry.actor,
      entry.summaryZh,
      entry.summaryEn,
      entry.diffText,
      entry.beforeText,
      entry.afterText,
      entry.versionId,
      entry.feishuNotifiedAt,
      entry.nowIso
    );
  }

  async function dispatchBossCard(params: {
    changeType: BossChangeType;
    targetRef: string;
    actor?: string;
    title: string;
    headerTemplate: string;
    summary: string;
    summaryEn?: string;
    diffText?: string;
    versionId?: string;
    fields: Array<{ label: string; value: string; is_short?: boolean }>;
    markdownBlocks?: string[];
    beforeText?: string;
    afterText?: string;
    rollbackUrl?: string;
    rollbackText?: string;
    rollbackToken?: string;
    auditOnly?: boolean;
    nowMs?: number;
  }): Promise<BossCapturedMessage> {
    const cfg = resolveConfig();
    const nowMs = params.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const id = `boss_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const rollbackToken = params.rollbackToken || `rb_${crypto.randomBytes(8).toString('hex')}`;

    const safeTitle = redactSecrets(params.title);
    const safeSummary = redactSecrets(params.summary);
    const safeSummaryEn = redactSecrets(params.summaryEn || params.summary);
    const safeFields = params.fields.map((f) => ({ ...f, value: redactSecrets(f.value) }));
    const safeMarkdownBlocks = params.markdownBlocks?.map((b) => redactSecrets(b));
    const safeBefore = redactSecrets(params.beforeText || '');
    const safeAfter = redactSecrets(params.afterText || '');
    const safeDiff = redactSecrets(params.diffText || buildUnifiedDiffPreview(safeBefore, safeAfter));

    const card = buildFeishuInteractiveCard({
      title: safeTitle,
      headerTemplate: params.headerTemplate,
      summary: safeSummary,
      markdownBlocks: safeMarkdownBlocks,
      fields: safeFields,
      actionUrl: `${cfg.publicAppUrl}/?tab=admin`,
      actionText: '打开站长 AI 公司看板',
      secondaryAction: params.rollbackUrl
        ? { url: params.rollbackUrl, text: params.rollbackText || '一键回滚此变更', type: 'danger' }
        : null,
      footerNote: 'Reson 内部站长治理通道 · 仅限私有飞书（绝不外发 Telegram）',
    });

    const result: FeishuSendResult = params.auditOnly
      ? { ok: true, sent: false, dryRun: true, reason: 'audit_only_silent', preview: card }
      : cfg.dryRun || !cfg.webhookUrl
        ? { ok: true, sent: false, dryRun: true, reason: cfg.webhookUrl ? 'dry_run' : 'boss_webhook_unset', preview: card }
        : await sendFeishuWebhook({
            webhookUrl: cfg.webhookUrl,
            secret: cfg.secret,
            card,
            dryRun: false,
            fetchFn: options.fetchFn,
            nowMs,
            env,
          });

    persistBossChangeLog({
      id,
      changeType: params.changeType,
      targetRef: params.targetRef,
      actor: params.actor || 'chief_agent',
      summaryZh: safeSummary,
      summaryEn: safeSummaryEn,
      diffText: safeDiff,
      beforeText: safeBefore,
      afterText: safeAfter,
      versionId: params.versionId || rollbackToken,
      feishuNotifiedAt: nowIso,
      nowIso,
    });

    const record: BossCapturedMessage = {
      id,
      change_type: params.changeType,
      channel: 'feishu_boss_private',
      title: safeTitle,
      diff_before: safeBefore,
      diff_after: safeAfter,
      rollback_token: rollbackToken,
      card,
      result,
      created_at: nowIso,
    };
    captured.push(record);
    if (captured.length > 200) captured.shift();
    return record;
  }

  return {
    channel: 'feishu_boss_private',

    async notifyAgentIssue(input) {
      return dispatchBossCard({
        changeType: 'agent_issue_alert',
        targetRef: `issue:${input.issueId}`,
        actor: input.agentRole,
        title: `🚨 [AI公司报错] ${input.agentRole.toUpperCase()} · ${input.severity}`,
        headerTemplate: input.severity === 'critical' ? 'red' : 'orange',
        summary: input.summary,
        fields: [
          { label: '工单/报错 ID', value: String(input.issueId) },
          { label: '岗位', value: input.agentRole },
          { label: '级别', value: input.severity },
          ...(input.detail ? [{ label: '详情', value: input.detail.slice(0, 400), is_short: false }] : []),
        ],
        nowMs: input.nowMs,
      });
    },

    async notifySkillPatchDiff(input) {
      const cfg = resolveConfig();
      const diffBlock = buildUnifiedDiffPreview(input.beforeContent, input.afterContent);
      const rollbackToken = `rb_${crypto.randomBytes(8).toString('hex')}`;
      const rollbackUrl = input.previousVersionId
        ? `${cfg.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(input.skillName)}&version=${encodeURIComponent(input.previousVersionId)}`
        : `${cfg.publicAppUrl}/?tab=admin&rollback_skill=${encodeURIComponent(input.skillName)}`;

      return dispatchBossCard({
        changeType: 'skill_patch',
        targetRef: input.skillName,
        actor: input.actor || 'chief_agent',
        versionId: input.versionId,
        diffText: diffBlock,
        title: `📘 [兵法补丁已生效] ${input.skillName} (${input.versionId})`,
        headerTemplate: 'blue',
        summary: `原因：${input.rationale}\n快照已留存，如判断学歪可随时点击下方按钮一键回滚。`,
        summaryEn: `Skill patch applied to ${input.skillName} (${input.versionId}): ${input.rationale}`,
        markdownBlocks: [`**前后 Diff 变更对比**\n\`\`\`diff\n${diffBlock}\n\`\`\``],
        fields: [
          { label: '兵法文件', value: input.skillName },
          { label: '新版本快照', value: input.versionId },
          { label: '回滚目标版本', value: input.previousVersionId || 'baseline' },
          { label: '提交者', value: input.actor || 'chief_agent' },
        ],
        beforeText: input.beforeContent,
        afterText: input.afterContent,
        rollbackUrl,
        rollbackText: `一键回滚 ${input.skillName}`,
        rollbackToken,
        nowMs: input.nowMs,
      });
    },

    async notifyWhitelistChange(input) {
      const cfg = resolveConfig();
      const rollbackUrl = `${cfg.publicAppUrl}/?tab=admin&section=boss-changes`;
      return dispatchBossCard({
        changeType: input.targetKind === 'chain_roster' ? 'chain_roster_update' : 'whitelist_update',
        targetRef: `${input.targetKind}:${input.targetKey}`,
        actor: input.actor || 'chief_agent',
        title: `🧭 [白名单/全链动态变更] ${input.targetKind} · ${input.action} ${input.targetKey}`,
        headerTemplate: 'turquoise',
        summary: `变更对象：${input.targetKey}（动作：${input.action}）`,
        markdownBlocks: [
          `**变更前**\n${input.beforeSummary || '(empty)'}\n\n**变更后**\n${input.afterSummary || '(empty)'}`,
        ],
        fields: [
          { label: '类别', value: input.targetKind },
          { label: '目标', value: input.targetKey },
          { label: '执行者', value: input.actor || 'chief_agent' },
        ],
        beforeText: input.beforeSummary,
        afterText: input.afterSummary,
        rollbackUrl,
        rollbackText: '查看并回滚变更',
        nowMs: input.nowMs,
      });
    },

    async notifySmartAccountDemotion(input) {
      const cfg = resolveConfig();
      const graceDays = input.graceDays ?? 14;
      // Routine smart-account hygiene demotion logs silently to audit trail; never buzz Boss Feishu webhook.
      return dispatchBossCard({
        changeType: 'smart_account_demotion',
        targetRef: `smart_account:${input.handle}`,
        title: `⚠️ [聪明号自动降权] @${input.handle} 已暂停触发`,
        headerTemplate: 'orange',
        summary: `系统周检发现该账号疑似变质（${input.reason}），已自动降权暂停触发。若 ${graceDays} 天内未人工恢复，将自动归档清理（13 位核心免死金牌账号永不触发此规则）。`,
        fields: [
          { label: '账号', value: `@${input.handle}` },
          { label: 'Wilson 95% 早盘分', value: input.wilsonScore.toFixed(3) },
          { label: '垃圾盘占比', value: `${Math.round(input.spamRatio * 100)}%` },
          { label: '宽限期', value: `${graceDays} 天` },
        ],
        rollbackUrl: `${cfg.publicAppUrl}/?tab=admin&restore_account=${encodeURIComponent(input.handle)}`,
        rollbackText: `恢复 @${input.handle} 权重`,
        auditOnly: true,
        nowMs: input.nowMs,
      });
    },

    getCaptured: () => [...captured],
    clearCaptured: () => { captured.length = 0; },
  };
}
