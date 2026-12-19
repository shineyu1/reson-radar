/**
 * Extracted helpers for `analyst-task-worker.ts` so both files stay strictly `<= 400` lines.
 * - `healFallbackSignalsAfterFastDeepCheck`: heals fallback/pending_retranslate signals after `fast_event_deep_check`.
 * - `handleAnalystTaskFailureOrPending`: retry backoff, isolated PENDING conservative settlement, and systemic burst alerts.
 */

import type { DatabaseSync } from 'node:sqlite';
import type { AnalystDecisionOutput } from '@reson/brain-contract';
import { redactSecrets, sanitizeUserFacingText } from '@reson/core';
import { convergeSupersededFallbackSignals } from '@reson/db';
import type { BossFeishuNotifier } from '../delivery/boss-feishu-notifier.js';

export interface QueuedAnalystTaskRow {
  id: string;
  task_type: string;
  assigned_role: string;
  target_handle: string;
  chain_slug: string;
  priority: number;
  max_steps: number;
  timeout_ms: number;
  payload_json: string;
  created_at: string;
}

const DEEP_CHECK_CJK_RE = /[\u4e00-\u9fff]/g;
const DEEP_CHECK_BOILERPLATE_RE = /结构化研报建档|保守降级|触发研报输出降级|AI\s*翻译暂未完成/;
const SYSTEMIC_UNRESOLVED_PENDING_BURST_THRESHOLD = 3;
const SYSTEMIC_UNRESOLVED_PENDING_WINDOW_MS = 60 * 60_000;
const UPSTREAM_LIMIT_OR_TIMEOUT_RE =
  /\b429\b|rate[_ -]?limit|too\s+many\s+requests|timeout|timed\s+out|ETIMEDOUT|AbortError/i;

export function safeParseObject(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function healFallbackSignalsAfterFastDeepCheck(
  intelDb: DatabaseSync,
  row: QueuedAnalystTaskRow,
  parsedPayload: Record<string, unknown>,
  decision: AnalystDecisionOutput,
  finishedAt: string,
): void {
  if (row.task_type !== 'fast_event_deep_check' || !row.target_handle) return;
  const handle = row.target_handle.trim().replace(/^@+/, '').toLowerCase();
  if (!handle) return;
  const signalPoolId = typeof parsedPayload.signal_pool_id === 'string' ? parsedPayload.signal_pool_id.trim() : '';
  const eventId = typeof parsedPayload.event_id === 'string' ? parsedPayload.event_id.trim() : '';

  try {
    const targetDedup = eventId ? `fastlane:${handle}:${eventId}` : '';
    const fallbacks = intelDb
      .prepare(
        `SELECT id, dedup_key, COALESCE(NULLIF(event_occurred_at, ''), created_at) AS ref_at
         FROM signal_pool
         WHERE LOWER(project_handle) = LOWER(?)
           AND pool_status != 'dismissed'
           AND (translation_quality = 'fallback_raw' OR pool_status = 'pending_retranslate')
         ORDER BY created_at DESC LIMIT 6`,
      )
      .all(handle) as Array<{ id: string; dedup_key: string; ref_at: string }>;

    const newerVerified = intelDb
      .prepare(
        `SELECT id FROM signal_pool
         WHERE LOWER(project_handle) = LOWER(?)
           AND pool_status != 'dismissed' AND certainty != 'noise'
           AND translation_quality = 'verified_zh'
           AND COALESCE(summary_zh, '') != ''
           AND COALESCE(summary_zh, '') NOT LIKE '%AI 翻译暂未完成%'
           AND COALESCE(NULLIF(updated_at, ''), created_at) >= ?
         ORDER BY updated_at DESC LIMIT 1`,
      )
      .get(handle, new Date((Date.parse(finishedAt) || Date.now()) - 24 * 3_600_000).toISOString()) as { id?: string } | undefined;

    if (newerVerified?.id) {
      convergeSupersededFallbackSignals(intelDb, {
        projectHandle: handle, nowIso: finishedAt, supersedingSignalId: newerVerified.id,
        signalPoolId, eventId, reason: 'superseded_by_fast_event_deep_check', resolveOpenIssues: true,
      });
      return;
    }

    const memZh = sanitizeUserFacingText(String(decision.memorySummary?.zh || '').trim(), { lang: 'zh' });
    const oneLinerZh = sanitizeUserFacingText(String(decision.oneLiner?.zh || '').trim(), { lang: 'zh' });
    const isUsableZh = (txt: string) =>
      txt.length > 0 && !DEEP_CHECK_BOILERPLATE_RE.test(txt) && (txt.match(DEEP_CHECK_CJK_RE) || []).length >= 6;
    const healedSummaryZh = isUsableZh(memZh) ? memZh : isUsableZh(oneLinerZh) ? oneLinerZh : '';

    if (fallbacks.length > 0 && healedSummaryZh) {
      const primary =
        fallbacks.find((f) => (signalPoolId && f.id === signalPoolId) || (targetDedup && f.dedup_key === targetDedup)) ||
        fallbacks[0]!;
      const titleSource = isUsableZh(oneLinerZh) ? oneLinerZh : healedSummaryZh;
      const healedTitleZh = `@${handle} ${titleSource}`.slice(0, 64);
      intelDb
        .prepare(
          `UPDATE signal_pool
           SET title_zh = ?, summary_zh = ?, translation_quality = 'verified_zh',
               pool_status = CASE WHEN pool_status = 'pending_retranslate' THEN 'held_in_pool' ELSE pool_status END,
               push_reason = '已由深度研判任务自动补全中文摘要', updated_at = ?
           WHERE id = ?`,
        )
        .run(healedTitleZh, healedSummaryZh, finishedAt, primary.id);
      convergeSupersededFallbackSignals(intelDb, {
        projectHandle: handle, nowIso: finishedAt, supersedingSignalId: primary.id,
        signalPoolId, eventId, reason: 'healed_by_fast_event_deep_check', resolveOpenIssues: true,
      });
    } else {
      convergeSupersededFallbackSignals(intelDb, {
        projectHandle: handle, nowIso: finishedAt, signalPoolId, eventId,
        reason: 'healed_by_fast_event_deep_check', resolveOpenIssues: true,
      });
    }
  } catch { /* Non-fatal minimal schema guard */ }
}

export async function handleAnalystTaskFailureOrPending(args: {
  intelDb: DatabaseSync;
  bossNotifier: BossFeishuNotifier;
  row: QueuedAnalystTaskRow;
  parsedPayload: Record<string, unknown>;
  rawErr: unknown;
  nowFn: () => number;
  isUnresolvedPending?: boolean;
}): Promise<{ outcome: 'requeued' | 'failed'; hitRateLimitOrTimeout: boolean }> {
  const { intelDb, bossNotifier, row, parsedPayload, rawErr, nowFn, isUnresolvedPending } = args;
  const failNowMs = nowFn();
  const finishedAt = new Date(failNowMs).toISOString();
  const safeErr = redactSecrets(String((rawErr as Error)?.message || rawErr)).slice(0, 400);
  const hitRateLimitOrTimeout = UPSTREAM_LIMIT_OR_TIMEOUT_RE.test(safeErr);
  const retryCount = Math.max(0, Math.floor(Number(parsedPayload.retry_count || 0) || 0));
  const MAX_ANALYST_RETRIES = 3;

  if (retryCount < MAX_ANALYST_RETRIES) {
    const nextRetry = retryCount + 1;
    const backoffMs = 5 * 60_000 * Math.pow(3, retryCount);
    const retryAfterIso = new Date(failNowMs + backoffMs).toISOString();
    const nextPayload = { ...parsedPayload, retry_count: nextRetry, retry_after: retryAfterIso, last_error: safeErr };
    intelDb
      .prepare(`UPDATE agent_tasks SET status = 'queued', started_at = '', error_text = ?, payload_json = ? WHERE id = ?`)
      .run(safeErr, JSON.stringify(nextPayload), row.id);
    return { outcome: 'requeued', hitRateLimitOrTimeout };
  }

  intelDb
    .prepare(`UPDATE agent_tasks SET status = 'failed', error_text = ?, finished_at = ? WHERE id = ?`)
    .run(safeErr, finishedAt, row.id);

  let issueErrorText = safeErr;
  if (isUnresolvedPending) {
    let distinctPendingFails = 1;
    try {
      const burstCutoffIso = new Date(failNowMs - SYSTEMIC_UNRESOLVED_PENDING_WINDOW_MS).toISOString();
      const burstRow = intelDb
        .prepare(
          `SELECT COUNT(DISTINCT LOWER(target_handle)) AS c
           FROM agent_tasks
           WHERE assigned_role = 'analyst' AND status = 'failed'
             AND error_text LIKE 'analyst_unresolved_pending:%'
             AND COALESCE(NULLIF(finished_at, ''), created_at) >= ?`,
        )
        .get(burstCutoffIso) as { c?: number } | undefined;
      distinctPendingFails = Math.max(1, Number(burstRow?.c || 0));
    } catch { /* minimal schema */ }

    if (distinctPendingFails < SYSTEMIC_UNRESOLVED_PENDING_BURST_THRESHOLD) {
      if (row.target_handle) {
        try {
          intelDb
            .prepare(
              `UPDATE projects
               SET grade = 'B',
                   confidence = CASE WHEN COALESCE(confidence, 0) <= 0 THEN 35 ELSE MIN(confidence, 40) END,
                   updated_at = ?
               WHERE LOWER(handle) = LOWER(?) AND pool_tier = 'observation' AND UPPER(grade) = 'PENDING'`,
            )
            .run(finishedAt, row.target_handle);
        } catch { /* ignore minimal schema */ }
      }
      console.warn(
        `[analyst-worker] isolated unresolved PENDING settled conservatively for @${row.target_handle || 'unknown'} ` +
          `after ${retryCount} retries (distinct_60m=${distinctPendingFails}); skipping error-center escalation`,
      );
      return { outcome: 'failed', hitRateLimitOrTimeout };
    }
    issueErrorText = `systemic_unresolved_pending_burst:${distinctPendingFails}:${safeErr}`.slice(0, 400);
  }

  const issueId = `iss_tsk_${Date.now().toString(36)}_${row.id.slice(-4)}`;
  try {
    intelDb
      .prepare(
        `INSERT OR IGNORE INTO agent_issues (
          id, severity, source_role, category, project_handle, chain_slug,
          title, detail_json, status, boss_notified_at, created_at
        ) VALUES (?, 'error', 'analyst', 'analyst_task_failed', ?, ?, ?, ?, 'open', ?, ?)`,
      )
      .run(
        issueId, row.target_handle || '', row.chain_slug || '',
        `研究员任务失败 (${row.task_type} @${row.target_handle || 'unknown'})`,
        JSON.stringify({ task_id: row.id, retry_count: retryCount, error: issueErrorText }),
        finishedAt, finishedAt,
      );
  } catch { /* ignore secondary issue insert errors */ }
  await bossNotifier.notifyAgentIssue({
    issueId, agentRole: 'analyst', severity: 'error',
    summary: `研究员后台任务失败: ${row.task_type} (@${row.target_handle || 'unknown'})`,
    detail: issueErrorText, nowMs: nowFn(),
  });
  return { outcome: 'failed', hitRateLimitOrTimeout };
}
