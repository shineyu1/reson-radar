/**
 * Reson V2.1 — Idempotent Dirty Queue, Orphan Resonance & Vault-Only Purge (`v21_purge_r2`, `<= 190` lines).
 * 1. Cancels all queued `spinoff_partner_extract` tasks and queued tasks whose target or discoverer
 *    fails `classifyWeb3Purity` / has `web3_purity = 0` (`error_text = 'purged_v21_dirty_or_spinoff'`).
 * 2. Round-2 (`v21_purge_r2`): cancels queued tasks whose `payload_json` contains `"pod3_orphan_resonance"`
 *    or low-priority discovery tasks whose discoverer/scout is now in `radar_tier = 'vault_only'`
 *    (and `pinned_immune = 0`) with `error_text = 'purged_v21_vault_or_orphan'`, while preserving
 *    high-value tasks from active-radar scouts and manual/high-weight task types.
 * 3. Dismisses dirty non-crypto handles (`stayouteu`, `energy`, `jaaavis`, `web3_purity = 0`)
 *    from `signal_pool` so they never leak onto the Resonance Signal wall.
 */

import type { DatabaseSync } from 'node:sqlite';
import { classifyWeb3Purity } from '@reson/tools';
import { countDistinctSmartResonance } from './analyst-task-gate.js';
import { evaluateFollowTargetHardRules, lookupScoutWatcherQuality } from '../agent-loop/follow-delta-funnel.js';

export const V21_PURGE_VERSION = 'v21_purge_r4';
export const V21_PURGE_REASON = 'purged_v21_dirty_or_spinoff';
export const V21_VAULT_OR_ORPHAN_PURGE_REASON = 'purged_v21_vault_or_orphan';
export const V21_FOLLOW_FUNNEL_PURGE_REASON = 'purged_v21_follow_funnel_r4';

const FOLLOW_DELTA_RESCREEN_TASK_TYPES = new Set([
  'follow_delta_live_discovery', 'follow_delta_l1_escalation', 'follow_delta_parked_wakeup',
  'proactive_follow_delta_research', 'follow_delta_discovery',
]);

const DIRTY_RESONANCE_HANDLES = new Set([
  'stayouteu', 'energy', 'jaaavis', 'cbsnews', 'usatoday', 'manutd', 'speech_ngo',
]);

const HIGH_WEIGHT_PROTECTED_TASK_TYPES = new Set([
  'research_now', 'fast_event_deep_check', 'tg_signal_research',
  'defillama_new_protocol', 'official_anchor_backfill', 'roster_correction',
]);

const VAULT_PURGEABLE_DISCOVERY_TASK_TYPES = new Set([
  'scout_tweet_discovery', 'follow_delta_live_discovery',
  'follow_delta_l1_escalation', 'follow_delta_parked_wakeup', 'founder_bio_ai_cascade',
  'proactive_follow_delta_research', 'scout_discovery', 'follow_delta_discovery',
]);

export interface V21QueuePurgeSummary {
  purge_version: string;
  cancelled_spinoff: number;
  cancelled_dirty_target: number;
  cancelled_dirty_discoverer: number;
  cancelled_orphan_resonance: number;
  cancelled_vault_scout: number;
  cancelled_follow_funnel: number;
  dismissed_dirty_signals: number;
  dismissed_superseded_fallback_signals: number;
  resolved_orphan_llm_json_issues: number;
  resolved_orphan_unresolved_pending_issues: number;
  resolved_orphan_translation_fallback_issues: number;
  total_cancelled: number;
}

const SYSTEMIC_ISSUE_DETAIL_RE =
  /systemic_empty_json_burst|systemic_unresolved_pending_burst|systemic_translation_fallback_burst|\b(?:401|403|429|500|502|503|504)\b|unauthorized|forbidden|api[_ -]?key|quota|rate[_ -]?limit|timeout|timed?\s*out|AbortError|ECONNREFUSED|ECONNRESET|ENOTFOUND|fetch\s+failed/i;

function reconcileIsolatedAnalystIssuesByPattern(
  intelDb: DatabaseSync,
  detailLikePattern: string,
  nowIso: string,
): number {
  const nowMs = Date.parse(nowIso) || Date.now();
  const burstCutoffIso = new Date(nowMs - 60 * 60_000).toISOString();

  let openRows: Array<{
    id: string;
    project_handle: string;
    detail_json: string;
    created_at: string;
  }> = [];
  try {
    openRows = intelDb
      .prepare(
        `SELECT id, COALESCE(project_handle, '') AS project_handle,
                COALESCE(detail_json, '') AS detail_json,
                COALESCE(created_at, '') AS created_at
         FROM agent_issues
         WHERE status = 'open'
           AND category = 'analyst_task_failed'
           AND detail_json LIKE ?`,
      )
      .all(detailLikePattern) as typeof openRows;
  } catch {
    return 0;
  }
  if (openRows.length === 0) return 0;

  // Exclude any row whose detail also references systemic transport/auth/burst failure
  const candidates = openRows.filter((r) => !SYSTEMIC_ISSUE_DETAIL_RE.test(r.detail_json));
  if (candidates.length === 0) return 0;

  // Active burst guard: if >= 3 distinct handles hit the pattern within 60m,
  // treat as an active systemic outage and ONLY resolve handles that have since completed a non-PENDING task.
  const recentHandles = new Set<string>();
  for (const r of candidates) {
    if (r.created_at && r.created_at >= burstCutoffIso) {
      const h = r.project_handle.trim().toLowerCase();
      if (h) recentHandles.add(h);
    }
  }
  const activeBurst = recentHandles.size >= 3;

  const toResolve: string[] = [];
  for (const r of candidates) {
    const h = r.project_handle.trim().toLowerCase();
    let hasCompletedSince = false;
    if (h) {
      try {
        const done = intelDb
          .prepare(
            `SELECT id FROM agent_tasks
             WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst'
               AND status = 'completed'
               AND COALESCE(result_json, '') NOT LIKE '%"grade":"PENDING"%'
               AND COALESCE(finished_at, created_at) >= ?
             LIMIT 1`,
          )
          .get(h, r.created_at || '') as { id?: string } | undefined;
        hasCompletedSince = Boolean(done?.id);
      } catch { /* minimal schema */ }
    }
    if (!activeBurst || hasCompletedSince) {
      toResolve.push(r.id);
    }
  }
  if (toResolve.length === 0) return 0;

  let resolved = 0;
  try {
    const stmt = intelDb.prepare(
      `UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'`,
    );
    runInTx(intelDb, () => {
      for (const id of toResolve) {
        const res = stmt.run(nowIso, id);
        if (Number(res.changes || 0) > 0) resolved += 1;
      }
    });
  } catch {
    return 0;
  }
  return resolved;
}

/**
 * Safely & idempotently reconciles isolated historical `analyst_task_failed` open issues
 * caused solely by single-account `llm_invalid_or_empty_json` (prior to JSON parser &
 * sanitized-retry hardening). Never closes real systemic outages (auth/quota/network/5xx)
 * or active multi-account bursts (>= 3 distinct handles within 60m).
 */
export function reconcileOrphanLlmJsonIssuesOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): number {
  return reconcileIsolatedAnalystIssuesByPattern(intelDb, '%llm_invalid_or_empty_json%', nowIso);
}

/**
 * Safely & idempotently reconciles isolated historical `analyst_task_failed` open issues
 * caused solely by single-account `analyst_unresolved_pending:*` (prior to non-PENDING
 * grade normalization & conservative settlement). Never closes real systemic outages
 * (auth/quota/network/5xx) or active multi-account bursts (>= 3 distinct handles within 60m).
 */
export function reconcileOrphanUnresolvedPendingIssuesOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): number {
  return reconcileIsolatedAnalystIssuesByPattern(intelDb, '%analyst_unresolved_pending:%', nowIso);
}

/**
 * Safely & idempotently reconciles historical `translation_fallback` artifacts on boot:
 * 1. Dismisses redundant `fallback_raw` / `pending_retranslate` placeholder cards in `signal_pool`
 *    when the same project already has a newer (or concurrent) high-quality `verified_zh` card,
 *    and marks obsolete `retranslate_retry` goals completed.
 * 2. Resolves isolated historical `open` `translation_fallback` issues in `agent_issues`,
 *    while strictly preserving systemic burst alarms (`systemic_translation_fallback_burst`),
 *    real transport/auth/timeout faults, and unhealed active bursts (>= 3 within 60m).
 */
export function reconcileOrphanTranslationFallbackOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): { dismissedSignals: number; resolvedIssues: number } {
  const out = { dismissedSignals: 0, resolvedIssues: 0 };
  const nowMs = Date.parse(nowIso) || Date.now();
  const burstCutoffIso = new Date(nowMs - 60 * 60_000).toISOString();

  // 1. Dismiss superseded fallback_raw / pending_retranslate placeholder cards in signal_pool
  try {
    const placeholders = intelDb
      .prepare(
        `SELECT id, LOWER(project_handle) AS h,
                COALESCE(NULLIF(event_occurred_at, ''), created_at) AS ref_at,
                COALESCE(created_at, '') AS created_at
         FROM signal_pool
         WHERE pool_status != 'dismissed'
           AND certainty != 'noise'
           AND (translation_quality = 'fallback_raw' OR pool_status = 'pending_retranslate')`,
      )
      .all() as Array<{ id: string; h: string; ref_at: string; created_at: string }>;

    if (placeholders.length > 0) {
      const hasSupersedingStmt = intelDb.prepare(
        `SELECT id FROM signal_pool
         WHERE LOWER(project_handle) = ?
           AND id != ?
           AND pool_status != 'dismissed'
           AND certainty != 'noise'
           AND translation_quality = 'verified_zh'
           AND COALESCE(summary_zh, '') != ''
           AND COALESCE(summary_zh, '') NOT LIKE '%AI 翻译暂未完成%'
           AND (
             COALESCE(NULLIF(event_occurred_at, ''), created_at) >= ?
             OR COALESCE(created_at, '') >= ?
           )
         LIMIT 1`,
      );
      const toDismissIds: string[] = [];
      for (const p of placeholders) {
        if (!p.h) continue;
        const newer = hasSupersedingStmt.get(p.h, p.id, p.ref_at || '', p.created_at || '') as
          | { id?: string }
          | undefined;
        if (newer?.id) {
          toDismissIds.push(p.id);
        }
      }
      if (toDismissIds.length > 0) {
        const dismissStmt = intelDb.prepare(
          `UPDATE signal_pool
           SET pool_status = 'dismissed',
               push_reason = 'superseded_by_verified_zh',
               updated_at = ?
           WHERE id = ? AND pool_status != 'dismissed'`,
        );
        runInTx(intelDb, () => {
          for (const id of toDismissIds) {
            const res = dismissStmt.run(nowIso, id);
            if (Number(res.changes || 0) > 0) out.dismissedSignals += 1;
          }
        });
        try {
          const completeGoalStmt = intelDb.prepare(
            `UPDATE agent_goals
             SET status = 'completed',
                 result_json = '{"outcome":"superseded_by_verified_zh"}',
                 updated_at = ?
             WHERE goal_type = 'retranslate_retry'
               AND status IN ('scheduled', 'running')
               AND target_ref_id = ?`,
          );
          for (const id of toDismissIds) completeGoalStmt.run(nowIso, id);
        } catch { /* minimal schema without agent_goals */ }
      }
    }
  } catch { /* minimal schema without signal_pool */ }

  // 2. Resolve isolated historical open translation_fallback issues (preserving active bursts & systemic faults)
  let openRows: Array<{
    id: string;
    project_handle: string;
    detail_json: string;
    created_at: string;
  }> = [];
  try {
    openRows = intelDb
      .prepare(
        `SELECT id, COALESCE(project_handle, '') AS project_handle,
                COALESCE(detail_json, '') AS detail_json,
                COALESCE(created_at, '') AS created_at
         FROM agent_issues
         WHERE status = 'open'
           AND category = 'translation_fallback'`,
      )
      .all() as typeof openRows;
  } catch {
    return out;
  }
  if (openRows.length === 0) return out;

  const candidates = openRows.filter((r) => !SYSTEMIC_ISSUE_DETAIL_RE.test(r.detail_json));
  if (candidates.length === 0) return out;

  let recentCount = 0;
  for (const r of candidates) {
    if (r.created_at && r.created_at >= burstCutoffIso) recentCount += 1;
  }
  const activeBurst = recentCount >= 3;

  const toResolveIds: string[] = [];
  for (const r of candidates) {
    const h = r.project_handle.trim().toLowerCase();
    let healedOrSuperseded = false;
    try {
      let detailDedup = '';
      try {
        const parsed = JSON.parse(r.detail_json || '{}') as Record<string, unknown>;
        if (typeof parsed.dedup_key === 'string') detailDedup = parsed.dedup_key.trim();
      } catch { /* ignore */ }

      if (detailDedup) {
        const sigRow = intelDb
          .prepare(`SELECT pool_status, translation_quality FROM signal_pool WHERE dedup_key = ? LIMIT 1`)
          .get(detailDedup) as { pool_status?: string; translation_quality?: string } | undefined;
        if (sigRow && (sigRow.pool_status === 'dismissed' || sigRow.translation_quality === 'verified_zh')) {
          healedOrSuperseded = true;
        }
      }
      if (!healedOrSuperseded && h) {
        const newerZh = intelDb
          .prepare(
            `SELECT id FROM signal_pool
             WHERE LOWER(project_handle) = ?
               AND pool_status != 'dismissed'
               AND certainty != 'noise'
               AND translation_quality = 'verified_zh'
               AND COALESCE(summary_zh, '') != ''
               AND COALESCE(summary_zh, '') NOT LIKE '%AI 翻译暂未完成%'
               AND (
                 COALESCE(NULLIF(updated_at, ''), created_at) >= ?
                 OR COALESCE(NULLIF(event_occurred_at, ''), created_at) >= ?
               )
             LIMIT 1`,
          )
          .get(h, r.created_at || '', r.created_at || '') as { id?: string } | undefined;
        if (newerZh?.id) healedOrSuperseded = true;
      }
    } catch { /* minimal schema */ }

    if (!activeBurst || healedOrSuperseded) {
      toResolveIds.push(r.id);
    }
  }

  if (toResolveIds.length > 0) {
    try {
      const resolveStmt = intelDb.prepare(
        `UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE id = ? AND status = 'open'`,
      );
      runInTx(intelDb, () => {
        for (const id of toResolveIds) {
          const res = resolveStmt.run(nowIso, id);
          if (Number(res.changes || 0) > 0) out.resolvedIssues += 1;
        }
      });
    } catch { /* ignore */ }
  }

  return out;
}

export function isDirtyResonanceOrSignalHandle(handleRaw: string, text = ''): boolean {
  const h = String(handleRaw || '').trim().replace(/^@+/, '').toLowerCase();
  if (!h) return true;
  if (DIRTY_RESONANCE_HANDLES.has(h)) return true;
  return classifyWeb3Purity({ handle: h, recentText: text }).web3Purity === 0;
}

function runInTx<T>(db: DatabaseSync, fn: () => T): T {
  let began = false;
  try { db.exec('BEGIN IMMEDIATE'); began = true; } catch { /* already in tx */ }
  try {
    const res = fn();
    if (began) db.exec('COMMIT');
    return res;
  } catch (err) {
    if (began) { try { db.exec('ROLLBACK'); } catch { /* ignore */ } }
    throw err;
  }
}

export function purgeDirtyQueuedTasksOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): V21QueuePurgeSummary {
  const summary: V21QueuePurgeSummary = {
    purge_version: V21_PURGE_VERSION,
    cancelled_spinoff: 0,
    cancelled_dirty_target: 0,
    cancelled_dirty_discoverer: 0,
    cancelled_orphan_resonance: 0,
    cancelled_vault_scout: 0,
    cancelled_follow_funnel: 0,
    dismissed_dirty_signals: 0,
    dismissed_superseded_fallback_signals: 0,
    resolved_orphan_llm_json_issues: 0,
    resolved_orphan_unresolved_pending_issues: 0,
    resolved_orphan_translation_fallback_issues: 0,
    total_cancelled: 0,
  };
  const nowMs = Date.parse(nowIso) || Date.now();

  // Load dirty smart accounts (web3_purity = 0) and demoted vault_only non-pinned accounts
  const dirtyScouts = new Set<string>();
  const vaultOnlyScouts = new Set<string>();
  try {
    const rows = intelDb
      .prepare(
        `SELECT LOWER(handle) AS h, COALESCE(web3_purity, 1) AS wp,
                COALESCE(NULLIF(radar_tier, ''), '') AS rt, COALESCE(pinned_immune, 0) AS pi
         FROM smart_accounts`,
      )
      .all() as Array<{ h?: string; wp?: number; rt?: string; pi?: number }>;
    for (const r of rows) {
      if (!r.h) continue;
      if (Number(r.wp ?? 1) === 0) dirtyScouts.add(r.h);
      if (String(r.rt || '').toLowerCase() === 'vault_only' && Number(r.pi || 0) !== 1) {
        vaultOnlyScouts.add(r.h);
      }
    }
  } catch { /* minimal schema without v21 columns */ }

  let queuedTasks: Array<{ id: string; task_type: string; target_handle: string; payload_json: string }> = [];
  try {
    queuedTasks = intelDb
      .prepare(
        `SELECT id, COALESCE(task_type, '') AS task_type, COALESCE(target_handle, '') AS target_handle,
                COALESCE(payload_json, '{}') AS payload_json
         FROM agent_tasks
         WHERE status = 'queued'`,
      )
      .all() as typeof queuedTasks;
  } catch {
    return summary;
  }

  const cancelBatch: Array<{ id: string; reason: string; bucket: keyof V21QueuePurgeSummary }> = [];

  for (const t of queuedTasks) {
    const taskType = String(t.task_type || '').trim().toLowerCase();
    const target = String(t.target_handle || '').trim().replace(/^@+/, '').toLowerCase();
    const rawPayload = String(t.payload_json || '{}');

    if (taskType === 'spinoff_partner_extract') {
      cancelBatch.push({ id: t.id, reason: V21_PURGE_REASON, bucket: 'cancelled_spinoff' });
      continue;
    }

    if (rawPayload.includes('pod3_orphan_resonance')) {
      cancelBatch.push({ id: t.id, reason: V21_VAULT_OR_ORPHAN_PURGE_REASON, bucket: 'cancelled_orphan_resonance' });
      continue;
    }

    let payload: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(rawPayload) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        payload = parsed as Record<string, unknown>;
      }
    } catch { /* ignore */ }

    const discoverer = String(payload.discoverer || payload.scout_handle || payload.founder_handle || '').trim().replace(/^@+/, '').toLowerCase();
    const targetDirty =
      Boolean(target) &&
      (dirtyScouts.has(target) ||
        isDirtyResonanceOrSignalHandle(target, String(payload.bio || payload.text || '')));

    if (targetDirty) {
      cancelBatch.push({ id: t.id, reason: V21_PURGE_REASON, bucket: 'cancelled_dirty_target' });
      continue;
    }

    const discovererDirty =
      Boolean(discoverer) &&
      (dirtyScouts.has(discoverer) || isDirtyResonanceOrSignalHandle(discoverer));

    if (discovererDirty) {
      cancelBatch.push({ id: t.id, reason: V21_PURGE_REASON, bucket: 'cancelled_dirty_discoverer' });
      continue;
    }

    const isProtectedHighWeight =
      HIGH_WEIGHT_PROTECTED_TASK_TYPES.has(taskType) ||
      payload.high_weight === true ||
      payload.pinned_immune === true;
    const isVaultDiscovery =
      !isProtectedHighWeight &&
      Boolean(discoverer) &&
      vaultOnlyScouts.has(discoverer) &&
      (VAULT_PURGEABLE_DISCOVERY_TASK_TYPES.has(taskType) || taskType.includes('discovery'));

    if (isVaultDiscovery) {
      cancelBatch.push({ id: t.id, reason: V21_VAULT_OR_ORPHAN_PURGE_REASON, bucket: 'cancelled_vault_scout' });
      continue;
    }

    // Round-4 (`v21_purge_r4`): Re-screen queued follow_delta_* tasks with unified Step 3 + Step 2 rules
    if (!isProtectedHighWeight && FOLLOW_DELTA_RESCREEN_TASK_TYPES.has(taskType) && target) {
      const hasProfileMeta = 'bio' in payload || 'website' in payload || 'website_url' in payload;
      const hardRule = evaluateFollowTargetHardRules(intelDb, {
        handle: target,
        displayName: typeof payload.display_name === 'string' ? payload.display_name : '',
        bio: typeof payload.bio === 'string' ? payload.bio : '',
        website: (typeof payload.website === 'string' ? payload.website : '') || (typeof payload.website_url === 'string' ? payload.website_url : ''),
        followers: typeof payload.followers === 'number' ? payload.followers : null,
        hasProfileMetadata: hasProfileMeta,
        nowMs,
        checkProjectCooldown: true,
        checkQueueDedup: false,
      });
      if (!hardRule.allow) {
        cancelBatch.push({
          id: t.id,
          reason: `${V21_FOLLOW_FUNNEL_PURGE_REASON}:${hardRule.reason}`,
          bucket: 'cancelled_follow_funnel',
        });
        continue;
      }

      if (discoverer) {
        const resonanceCnt = countDistinctSmartResonance(intelDb, target, nowMs);
        if (resonanceCnt < 2) {
          const scoutQ = lookupScoutWatcherQuality(intelDb, discoverer);
          if (scoutQ && !scoutQ.isEliteSingleEligible && !scoutQ.isPinnedActive) {
            cancelBatch.push({
              id: t.id,
              reason: `${V21_FOLLOW_FUNNEL_PURGE_REASON}:single_below_elite_q${scoutQ.qualityScore}`,
              bucket: 'cancelled_follow_funnel',
            });
          }
        }
      }
    }
  }

  if (cancelBatch.length > 0) {
    const cancelStmt = intelDb.prepare(
      `UPDATE agent_tasks SET status = 'cancelled', error_text = ?, finished_at = ? WHERE id = ? AND status = 'queued'`,
    );
    runInTx(intelDb, () => {
      for (const item of cancelBatch) {
        const r = cancelStmt.run(item.reason, nowIso, item.id);
        if (Number(r.changes || 0) > 0) {
          (summary[item.bucket] as number) += 1;
          summary.total_cancelled += 1;
        }
      }
    });
  }

  // Dismiss dirty non-crypto signals in signal_pool
  try {
    const sigRows = intelDb
      .prepare(
        `SELECT id, project_handle, COALESCE(title_zh, '') AS title_zh, COALESCE(raw_text, '') AS raw_text
         FROM signal_pool
         WHERE pool_status != 'dismissed'`,
      )
      .all() as Array<{ id: string; project_handle: string; title_zh: string; raw_text: string }>;
    const toDismiss = sigRows.filter((s) => isDirtyResonanceOrSignalHandle(s.project_handle, `${s.title_zh} ${s.raw_text}`));
    if (toDismiss.length > 0) {
      const dismissStmt = intelDb.prepare(
        `UPDATE signal_pool SET pool_status = 'dismissed', push_reason = ?, updated_at = ? WHERE id = ?`,
      );
      runInTx(intelDb, () => {
        for (const s of toDismiss) {
          const r = dismissStmt.run(V21_PURGE_REASON, nowIso, s.id);
          if (Number(r.changes || 0) > 0) summary.dismissed_dirty_signals += 1;
        }
      });
    }
  } catch { /* minimal schema */ }

  summary.resolved_orphan_llm_json_issues = reconcileOrphanLlmJsonIssuesOnce(intelDb, nowIso);
  summary.resolved_orphan_unresolved_pending_issues = reconcileOrphanUnresolvedPendingIssuesOnce(intelDb, nowIso);
  const tfHealed = reconcileOrphanTranslationFallbackOnce(intelDb, nowIso);
  summary.dismissed_superseded_fallback_signals = tfHealed.dismissedSignals;
  summary.resolved_orphan_translation_fallback_issues = tfHealed.resolvedIssues;
  return summary;
}
