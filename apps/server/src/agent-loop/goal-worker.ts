/**
 * Wave 7 Phase B — Autonomous Goal Wakeup Worker (HTTP-free).
 * Claims due goals from `intel.db: agent_goals` and executes:
 * `retranslate_retry`, `teaser_followup`, `grade_b_wake`, and `outcome_review`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS } from '@reson/core';
import {
  AgentGoalRepository,
  SignalPoolRepository,
  convergeSupersededFallbackSignals,
  type AgentGoalRecord,
  type SignalPoolRecord,
} from '@reson/db';
import { XFetcher } from '@reson/tools';
import type { FastLaneDecision, IncomingFastEvent } from '../domain/fast-lane.js';
import { isEarlyTeaserPipelineEnabled } from '../signal-pipeline/index.js';

export interface GoalWorkerFastLane {
  processEvent(event: IncomingFastEvent): Promise<FastLaneDecision>;
}

export interface GoalWakeupWorkerOptions {
  appDb?: DatabaseSync | null;
  intelDb: DatabaseSync;
  fastLane?: GoalWorkerFastLane | null;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  enableLiveX?: boolean;
  earlyTeaserEnabled?: boolean;
  maxPerTick?: number;
}

export interface GoalWakeupWorkerSummary {
  claimed: number;
  completed: number;
  rescheduled: number;
  failed: number;
  outcomes: Array<{ id: string; goalType: string; targetHandle: string; status: string; detail: string }>;
}

const VALID_SOURCES = new Set<IncomingFastEvent['sourceType']>([
  'bell_push', 'tracked_tweet', 'web_diff', 'docs_diff', 'contract_flip', 'tg_public',
]);

function toSourceType(raw: string): IncomingFastEvent['sourceType'] {
  return VALID_SOURCES.has(raw as IncomingFastEvent['sourceType'])
    ? (raw as IncomingFastEvent['sourceType'])
    : 'tracked_tweet';
}

function enqueueDedupAnalystTask(
  intelDb: DatabaseSync,
  handle: string,
  taskType: string,
  priority: number,
  payload: Record<string, unknown>,
  nowIso: string,
): string {
  const existing = intelDb
    .prepare(`SELECT id FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND task_type = ? AND status IN ('queued', 'running') LIMIT 1`)
    .get(handle, taskType) as { id?: string } | undefined;
  if (existing?.id) return existing.id;

  const id = `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, ?, 'analyst', ?, '', ?, 'queued', 8, ?, ?, 'goal_worker', ?)`,
    )
    .run(id, taskType, handle.toLowerCase(), priority, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(payload), nowIso);
  return id;
}

function parseRawEvent(payloadJson: string): { text: string; url: string } {
  try {
    const obj = JSON.parse(payloadJson || '{}') as Record<string, unknown>;
    return {
      text: String(obj.text ?? obj.tweet_text ?? obj.summary ?? obj.body ?? '').trim(),
      url: String(obj.source_url ?? obj.url ?? obj.tweet_url ?? '').trim(),
    };
  } catch {
    return { text: '', url: '' };
  }
}

async function handleRetranslateRetry(
  goal: AgentGoalRecord,
  goalRepo: AgentGoalRepository,
  intelDb: DatabaseSync,
  fastLane: GoalWorkerFastLane | null | undefined,
  earlyTeaserEnabled: boolean,
  nowMs: number,
  nowIso: string,
): Promise<{ status: string; detail: string }> {
  if (!fastLane) {
    goalRepo.rescheduleGoal(goal.id, new Date(nowMs + 3 * 60_000).toISOString(), 'fast_lane_unavailable', { nowIso });
    return { status: 'rescheduled', detail: 'fast_lane_unavailable' };
  }

  const poolRepo = new SignalPoolRepository(intelDb);
  let sig: SignalPoolRecord | null = goal.target_ref_id ? poolRepo.getById(goal.target_ref_id) : null;
  if (!sig && goal.target_handle) {
    sig = poolRepo.list({ projectHandle: goal.target_handle, poolStatus: 'pending_retranslate', limit: 1 })[0] ?? null;
  }
  if (!sig) {
    goalRepo.failGoal(goal.id, 'signal_not_found', nowIso);
    return { status: 'failed', detail: 'signal_not_found' };
  }
  if (sig.pool_status === 'dismissed' || sig.translation_quality === 'verified_zh') {
    const conv = convergeSupersededFallbackSignals(intelDb, {
      projectHandle: sig.project_handle,
      nowIso,
      supersedingSignalId: sig.translation_quality === 'verified_zh' ? sig.id : '',
      reason: 'already_healed_or_dismissed',
      resolveOpenIssues: true,
    });
    goalRepo.completeGoal(
      goal.id,
      { outcome: 'already_healed', signal_id: sig.id, pool_status: sig.pool_status, issues_resolved: conv.resolvedIssues },
      nowIso,
    );
    return { status: 'completed', detail: `already_healed:${sig.pool_status}` };
  }
  if (!earlyTeaserEnabled && sig.certainty === 'uncertain_teaser') {
    goalRepo.completeGoal(goal.id, { outcome: 'skipped_uncertain_teaser', signal_id: sig.id }, nowIso);
    return { status: 'completed', detail: 'skipped_uncertain_teaser' };
  }

  // Zero-LLM shortcut: if a newer verified_zh signal for this project already superseded this placeholder, converge cleanly
  const newerVerified = intelDb
    .prepare(
      `SELECT id FROM signal_pool
       WHERE LOWER(project_handle) = LOWER(?)
         AND id != ?
         AND pool_status != 'dismissed'
         AND certainty != 'noise'
         AND translation_quality = 'verified_zh'
         AND COALESCE(summary_zh, '') != ''
         AND COALESCE(summary_zh, '') NOT LIKE '%AI 翻译暂未完成%'
         AND COALESCE(NULLIF(event_occurred_at, ''), created_at) >= COALESCE(NULLIF(?, ''), ?)
       LIMIT 1`,
    )
    .get(sig.project_handle, sig.id, sig.event_occurred_at || '', sig.created_at || '') as { id?: string } | undefined;
  if (newerVerified?.id) {
    const conv = convergeSupersededFallbackSignals(intelDb, {
      projectHandle: sig.project_handle,
      nowIso,
      supersedingSignalId: newerVerified.id,
      signalPoolId: sig.id,
      reason: 'superseded_by_verified_zh',
      resolveOpenIssues: true,
    });
    goalRepo.completeGoal(
      goal.id,
      {
        outcome: 'superseded_by_verified_zh',
        signal_id: sig.id,
        superseding_signal_id: newerVerified.id,
        dismissed_signals: conv.dismissedSignals,
        issues_resolved: conv.resolvedIssues,
      },
      nowIso,
    );
    return { status: 'completed', detail: `superseded:${newerVerified.id}` };
  }

  const fastlanePrefix = `fastlane:${sig.project_handle.toLowerCase()}:`;
  const normalizedEventId = sig.dedup_key.toLowerCase().startsWith(fastlanePrefix)
    ? sig.dedup_key.slice(fastlanePrefix.length)
    : sig.dedup_key || sig.id;

  const decision = await fastLane.processEvent({
    eventId: normalizedEventId || sig.id,
    projectHandle: sig.project_handle,
    sourceType: toSourceType(sig.source_type),
    text: sig.raw_text,
    parentContextText: sig.parent_context_text || undefined,
    sourceUrl: sig.source_url || undefined,
    capturedAt: sig.event_occurred_at || nowIso,
  });

  if (decision.pool_status !== 'pending_retranslate') {
    if (decision.signal_pool_id && decision.signal_pool_id !== sig.id) {
      convergeSupersededFallbackSignals(intelDb, {
        projectHandle: sig.project_handle,
        nowIso,
        supersedingSignalId: decision.signal_pool_id,
        signalPoolId: sig.id,
        reason: 'healed_by_retranslate_retry',
        resolveOpenIssues: false,
      });
    }
    const res = intelDb
      .prepare(
        `UPDATE agent_issues SET status = 'resolved', resolved_at = ?
         WHERE status = 'open' AND LOWER(project_handle) = LOWER(?)
           AND category IN ('translation_fallback', 'gateway_timeout')
           AND COALESCE(detail_json, '') NOT LIKE '%systemic_translation_fallback_burst%'`,
      )
      .run(nowIso, sig.project_handle);
    goalRepo.completeGoal(
      goal.id,
      { signal_id: sig.id, pool_status: decision.pool_status, certainty: decision.certainty, issues_resolved: Number(res.changes || 0) },
      nowIso,
    );
    return { status: 'completed', detail: `healed:${decision.pool_status}` };
  }

  if (goal.attempts < goal.max_attempts) {
    const nextIso = new Date(nowMs + 3 * 60_000).toISOString();
    goalRepo.rescheduleGoal(goal.id, nextIso, 'still_pending_retranslate', { nowIso });
    return { status: 'rescheduled', detail: `retry_at:${nextIso}` };
  }
  goalRepo.failGoal(goal.id, 'retranslate_exhausted', nowIso);
  return { status: 'failed', detail: 'retranslate_exhausted' };
}

async function handleTeaserFollowup(
  goal: AgentGoalRecord,
  goalRepo: AgentGoalRepository,
  intelDb: DatabaseSync,
  fastLane: GoalWorkerFastLane | null | undefined,
  opts: GoalWakeupWorkerOptions,
  nowMs: number,
  nowIso: string,
): Promise<{ status: string; detail: string }> {
  const handle = goal.target_handle.toLowerCase();
  const sinceMs = Date.parse(goal.created_at) || 0;
  let novel: { eventId: string; text: string; sourceUrl?: string; capturedAt: string } | null = null;

  if (opts.enableLiveX && handle) {
    const fetcher = new XFetcher({
      fxBase: opts.env?.FX_API_BASE || undefined,
      twitterApiIoKey: opts.env?.TWITTERAPI_IO_KEY || '',
      fetchFn: opts.fetchFn,
      nowFn: opts.nowFn,
      minGapMs: 0,
    });
    const res = await fetcher.fetchUserTweets(handle, 8);
    if (res.ok && res.data?.tweets) {
      for (const tw of res.data.tweets) {
        const createdMs = Date.parse(tw.createdAt || '');
        if (!tw.isOwn || !tw.text.trim() || (tw.id && tw.id === goal.target_ref_id)) continue;
        if (Number.isFinite(createdMs) && createdMs > sinceMs) {
          novel = {
            eventId: tw.id || `teaser_live_${nowMs}`,
            text: tw.text,
            sourceUrl: tw.id ? `https://x.com/${handle}/status/${tw.id}` : undefined,
            capturedAt: new Date(createdMs).toISOString(),
          };
          break;
        }
      }
    }
  }

  if (!novel && handle) {
    const rows = intelDb
      .prepare(`SELECT external_id, payload_json, received_at FROM raw_events WHERE LOWER(project_handle) = LOWER(?) AND received_at > ? AND external_id != ? ORDER BY received_at DESC LIMIT 3`)
      .all(handle, goal.created_at, goal.target_ref_id) as Array<{ external_id: string; payload_json: string; received_at: string }>;
    for (const r of rows) {
      const parsed = parseRawEvent(r.payload_json);
      if (parsed.text) {
        novel = { eventId: r.external_id, text: parsed.text, sourceUrl: parsed.url || undefined, capturedAt: r.received_at || nowIso };
        break;
      }
    }
  }

  if (novel && fastLane) {
    const decision = await fastLane.processEvent({
      eventId: novel.eventId,
      projectHandle: handle,
      sourceType: 'tracked_tweet',
      text: novel.text,
      sourceUrl: novel.sourceUrl,
      capturedAt: novel.capturedAt,
    });
    goalRepo.completeGoal(
      goal.id,
      { outcome: 'novel_post_processed', event_id: novel.eventId, action: decision.action, pool_status: decision.pool_status, signal_pool_id: decision.signal_pool_id },
      nowIso,
    );
    return { status: 'completed', detail: `followup:${decision.pool_status}` };
  }

  if (goal.attempts < goal.max_attempts) {
    const nextIso = new Date(nowMs + 15 * 60_000).toISOString();
    goalRepo.rescheduleGoal(goal.id, nextIso, 'no_novel_post_yet', { nowIso });
    return { status: 'rescheduled', detail: `retry_at:${nextIso}` };
  }
  goalRepo.completeGoal(goal.id, { outcome: 'no_update_after_retries' }, nowIso);
  return { status: 'completed', detail: 'no_update_after_retries' };
}

function handleOutcomeReview(
  goal: AgentGoalRecord,
  goalRepo: AgentGoalRepository,
  intelDb: DatabaseSync,
  appDb: DatabaseSync | null | undefined,
  nowMs: number,
  nowIso: string,
): { status: string; detail: string } {
  const cutoffIso = new Date(nowMs - 45 * 86_400_000).toISOString();
  const archived = intelDb
    .prepare(
      `UPDATE projects SET pool_tier = 'archived', updated_at = ?
       WHERE pool_tier = 'featured' AND health_status IN ('degraded', 'confirmed_gone')
         AND degraded_since != '' AND degraded_since <= ? AND COALESCE(NULLIF(last_tweet_at, ''), updated_at) <= ?`,
    )
    .run(nowIso, cutoffIso, cutoffIso);

  let winLeadsAdded = 0;
  if (appDb) {
    const multiEdgeHandles = new Set(
      (
        intelDb
          .prepare(`SELECT LOWER(target_handle) AS h FROM endorsement_edges GROUP BY LOWER(target_handle) HAVING COUNT(DISTINCT entity_handle) >= 3`)
          .all() as Array<{ h?: string }>
      )
        .map((r) => r.h || '')
        .filter(Boolean),
    );
    const candidates = (
      intelDb
        .prepare(
          `SELECT handle, display_name, grade, confidence, first_seen_followers, current_followers, funding_verification_status, one_liner_zh, best_tweet_url, first_discoverer
           FROM projects WHERE pool_tier IN ('featured', 'tracked')
             AND UPPER(grade) = 'S' AND confidence >= 82
           ORDER BY confidence DESC, signal_score DESC LIMIT 40`,
        )
        .all() as Array<Record<string, unknown>>
    )
      .filter(
        (c) =>
          String(c.funding_verification_status || '').toLowerCase() === 'verified' ||
          multiEdgeHandles.has(String(c.handle || '').toLowerCase()),
      )
      .slice(0, 20);

    const hasLead = appDb.prepare(`SELECT 1 FROM win_candidate_leads WHERE LOWER(project_handle) = LOWER(?) LIMIT 1`);
    const hasWin = appDb.prepare(`SELECT 1 FROM official_wins WHERE LOWER(project_handle) = LOWER(?) LIMIT 1`);
    const insertLead = appDb.prepare(
      `INSERT INTO win_candidate_leads (project_handle, lead_tweet_id, author_handle, author_tier, tweet_text, tweet_url, media_urls_json, detected_multiplier, detected_profit_usd, cost_type_inferred, lead_confidence, review_status, review_note, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, '[]', ?, NULL, 'unknown', ?, 'pending', ?, ?, ?)`,
    );

    for (const c of candidates) {
      const handle = String(c.handle || '').toLowerCase();
      if (!handle || hasLead.get(handle) || hasWin.get(handle)) continue;
      const f0 = Number(c.first_seen_followers || 0);
      const fNow = Number(c.current_followers || 0);
      const mult = f0 >= 100 && fNow >= f0 * 3 ? Number((fNow / f0).toFixed(2)) : null;
      insertLead.run(
        handle, `outcome_review:${handle}`, String(c.first_discoverer || handle), String(c.grade || 'S'),
        String(c.one_liner_zh || `${c.display_name || handle} 早期高增长候选`),
        String(c.best_tweet_url || `https://x.com/${handle}`), mult, Math.max(70, Number(c.confidence || 80)),
        mult ? `auto_outcome_review:follower_surge_${mult}x` : 'auto_outcome_review:high_confidence_s', nowIso, nowIso,
      );
      winLeadsAdded += 1;
    }
  }

  const archivedCount = Number(archived.changes || 0);
  goalRepo.completeGoal(goal.id, { archived_count: archivedCount, win_leads_added: winLeadsAdded }, nowIso);
  return { status: 'completed', detail: `archived=${archivedCount},leads=${winLeadsAdded}` };
}

export async function runGoalWakeupWorkerOnce(opts: GoalWakeupWorkerOptions): Promise<GoalWakeupWorkerSummary> {
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const earlyTeaserEnabled = opts.earlyTeaserEnabled ?? (opts.env ? isEarlyTeaserPipelineEnabled(opts.env) : true);
  const goalRepo = new AgentGoalRepository(opts.intelDb);
  const claimed = goalRepo.claimDueGoals(nowIso, opts.maxPerTick ?? 4);
  const summary: GoalWakeupWorkerSummary = { claimed: claimed.length, completed: 0, rescheduled: 0, failed: 0, outcomes: [] };

  for (const goal of claimed) {
    try {
      let res: { status: string; detail: string };
      if (goal.goal_type === 'retranslate_retry') {
        res = await handleRetranslateRetry(goal, goalRepo, opts.intelDb, opts.fastLane, earlyTeaserEnabled, nowMs, nowIso);
      } else if (goal.goal_type === 'teaser_followup') {
        if (!earlyTeaserEnabled) {
          goalRepo.completeGoal(goal.id, { outcome: 'early_teaser_pipeline_disabled' }, nowIso);
          res = { status: 'completed', detail: 'early_teaser_pipeline_disabled' };
        } else {
          res = await handleTeaserFollowup(goal, goalRepo, opts.intelDb, opts.fastLane, opts, nowMs, nowIso);
        }
      } else if (goal.goal_type === 'grade_b_wake') {
        if (String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'test' && process.env.AI_LEGACY_TASKS_ENABLED !== '1') {
          goalRepo.completeGoal(goal.id, { outcome: 'legacy_wake_disabled' }, nowIso);
          res = { status: 'completed', detail: 'legacy_wake_disabled' };
        } else {
          opts.intelDb.prepare(`UPDATE projects SET last_researched_at = '', updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(nowIso, goal.target_handle);
          const taskId = enqueueDedupAnalystTask(opts.intelDb, goal.target_handle, 'wake_grade_b_action', 85, { goal_id: goal.id, ...goal.payload }, nowIso);
          goalRepo.completeGoal(goal.id, { enqueued_task_id: taskId }, nowIso);
          res = { status: 'completed', detail: `task=${taskId}` };
        }
      } else if (goal.goal_type === 'outcome_review') {
        res = handleOutcomeReview(goal, goalRepo, opts.intelDb, opts.appDb, nowMs, nowIso);
      } else {
        goalRepo.completeGoal(goal.id, { outcome: 'acknowledged' }, nowIso);
        res = { status: 'completed', detail: 'acknowledged' };
      }

      if (res.status === 'completed') summary.completed += 1;
      else if (res.status === 'rescheduled') summary.rescheduled += 1;
      else summary.failed += 1;
      summary.outcomes.push({ id: goal.id, goalType: goal.goal_type, targetHandle: goal.target_handle, status: res.status, detail: res.detail });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      goalRepo.failGoal(goal.id, msg.slice(0, 240), nowIso);
      summary.failed += 1;
      summary.outcomes.push({ id: goal.id, goalType: goal.goal_type, targetHandle: goal.target_handle, status: 'failed', detail: msg.slice(0, 120) });
    }
  }
  return summary;
}
