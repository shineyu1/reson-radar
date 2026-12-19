/**
 * Modular Signal Pool Repository (`intel.db`: `signal_pool`).
 * Single Source of Truth for every ingested & analyzed signal — decouples
 * collection (Stage 1) and AI analysis (Stage 2) from selective push delivery (Stage 3).
 * Default state is ALWAYS `held_in_pool` (Default-Hold) unless explicitly promoted by Push Gate.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type SignalCertainty =
  | 'security_alert'
  | 'confirmed_actionable'
  | 'uncertain_teaser'
  | 'routine_engagement'
  | 'noise';

export type SignalPoolStatus =
  | 'held_in_pool'
  | 'pending_retranslate'
  | 'pushed'
  | 'suppressed'
  | 'dismissed';

export type TranslationQuality = 'verified_zh' | 'fallback_raw' | 'pending';

export interface SignalPoolRecord {
  id: string;
  dedup_key: string;
  project_handle: string;
  source_type: string;
  source_url: string;
  author_handle: string;
  certainty: SignalCertainty;
  pool_status: SignalPoolStatus;
  translation_quality: TranslationQuality;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
  raw_text: string;
  parent_context_text: string;
  rule_trace_json: string;
  push_reason: string;
  push_policy_version: string;
  action_url: string;
  event_occurred_at: string;
  pushed_at: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertSignalPoolInput {
  id?: string;
  dedupKey: string;
  projectHandle: string;
  sourceType: string;
  sourceUrl?: string;
  authorHandle?: string;
  certainty: SignalCertainty;
  poolStatus?: SignalPoolStatus;
  translationQuality?: TranslationQuality;
  titleZh: string;
  titleEn?: string;
  summaryZh: string;
  summaryEn?: string;
  rawText: string;
  parentContextText?: string;
  ruleTrace?: Array<{ ruleId: string; verdict: string; reason: string }>;
  pushReason?: string;
  pushPolicyVersion?: string;
  actionUrl?: string | null;
  eventOccurredAt?: string;
  pushedAt?: string;
  nowIso?: string;
}

export interface SignalPoolQuery {
  certainty?: SignalCertainty | 'all';
  poolStatus?: SignalPoolStatus | 'all';
  projectHandle?: string;
  includeNoise?: boolean;
  limit?: number;
  offset?: number;
}

export interface SignalPoolCounts {
  total: number;
  security_alert: number;
  confirmed_actionable: number;
  uncertain_teaser: number;
  routine_engagement: number;
  pushed: number;
  held_in_pool: number;
  pending_retranslate: number;
}

function cleanHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export interface ConvergeFallbackSignalsOptions {
  projectHandle: string;
  nowIso?: string;
  supersedingSignalId?: string;
  eventId?: string;
  signalPoolId?: string;
  windowMs?: number;
  reason?: string;
  resolveOpenIssues?: boolean;
}

export interface ConvergeFallbackSignalsResult {
  dismissedSignals: number;
  completedGoals: number;
  resolvedIssues: number;
}

const DEFAULT_FALLBACK_SUPERSEDE_WINDOW_MS = 24 * 3_600_000;

/**
 * Dismisses stale `fallback_raw` / `pending_retranslate` placeholder cards in `signal_pool`
 * once a high-quality `verified_zh` signal or deep-check summary exists for the same event/project,
 * completes obsolete `retranslate_retry` goals, and resolves open isolated `translation_fallback`
 * issues (while preserving systemic burst alerts).
 */
export function convergeSupersededFallbackSignals(
  db: DatabaseSync,
  opts: ConvergeFallbackSignalsOptions,
): ConvergeFallbackSignalsResult {
  const result: ConvergeFallbackSignalsResult = {
    dismissedSignals: 0,
    completedGoals: 0,
    resolvedIssues: 0,
  };
  const handle = cleanHandle(opts.projectHandle);
  if (!handle) return result;

  const nowIso = opts.nowIso || new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const windowMs = opts.windowMs ?? DEFAULT_FALLBACK_SUPERSEDE_WINDOW_MS;
  const windowStartIso = new Date(nowMs - windowMs).toISOString();
  const reason = opts.reason || 'superseded_by_verified_zh';
  const excludeId = String(opts.supersedingSignalId || '').trim();
  const targetSigId = String(opts.signalPoolId || '').trim();
  const targetEventDedup = opts.eventId ? `fastlane:${handle}:${String(opts.eventId).trim()}` : '';

  const dismissedIds: string[] = [];
  try {
    const candidates = db
      .prepare(
        `SELECT id, dedup_key, COALESCE(NULLIF(event_occurred_at, ''), created_at) AS ref_at
         FROM signal_pool
         WHERE LOWER(project_handle) = LOWER(?)
           AND pool_status != 'dismissed'
           AND (translation_quality = 'fallback_raw' OR pool_status = 'pending_retranslate')
           AND id != ?`,
      )
      .all(handle, excludeId) as Array<{ id: string; dedup_key: string; ref_at: string }>;

    const dismissStmt = db.prepare(
      `UPDATE signal_pool
       SET pool_status = 'dismissed',
           push_reason = ?,
           updated_at = ?
       WHERE id = ? AND pool_status != 'dismissed'`,
    );
    for (const c of candidates) {
      const exactMatch =
        (targetSigId && c.id === targetSigId) ||
        (targetEventDedup && c.dedup_key === targetEventDedup);
      const withinWindow = !c.ref_at || c.ref_at >= windowStartIso;
      if (!exactMatch && !withinWindow) continue;
      const upd = dismissStmt.run(reason, nowIso, c.id);
      if (Number(upd.changes || 0) > 0) {
        result.dismissedSignals += 1;
        dismissedIds.push(c.id);
      }
    }
  } catch {
    // Minimal schema without signal_pool
  }

  const goalRefIds = [...new Set([...dismissedIds, ...(excludeId ? [excludeId] : []), ...(targetSigId ? [targetSigId] : [])])];
  if (goalRefIds.length > 0) {
    try {
      const goalStmt = db.prepare(
        `UPDATE agent_goals
         SET status = 'completed',
             result_json = ?,
             updated_at = ?
         WHERE goal_type = 'retranslate_retry'
           AND status IN ('scheduled', 'running')
           AND target_ref_id = ?`,
      );
      const outcome = JSON.stringify({ outcome: reason });
      for (const refId of goalRefIds) {
        const gUpd = goalStmt.run(outcome, nowIso, refId);
        result.completedGoals += Number(gUpd.changes || 0);
      }
    } catch {
      // Minimal schema without agent_goals
    }
  }

  if (opts.resolveOpenIssues !== false) {
    try {
      const issUpd = db
        .prepare(
          `UPDATE agent_issues
           SET status = 'resolved', resolved_at = ?
           WHERE status = 'open'
             AND category = 'translation_fallback'
             AND LOWER(project_handle) = LOWER(?)
             AND COALESCE(detail_json, '') NOT LIKE '%systemic_translation_fallback_burst%'`,
        )
        .run(nowIso, handle);
      result.resolvedIssues += Number(issUpd.changes || 0);
    } catch {
      // Minimal schema without agent_issues
    }
  }

  return result;
}

export class SignalPoolRepository {
  constructor(private readonly db: DatabaseSync) {}

  upsert(input: UpsertSignalPoolInput): SignalPoolRecord {
    const nowIso = input.nowIso || new Date().toISOString();
    const handle = cleanHandle(input.projectHandle);
    const id = input.id || `sig_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const occurredAt = input.eventOccurredAt || nowIso;
    const poolStatus: SignalPoolStatus = input.poolStatus || 'held_in_pool';
    const translationQuality: TranslationQuality = input.translationQuality || 'pending';
    const ruleTraceJson = JSON.stringify(input.ruleTrace || []);

    this.db.prepare(`
      INSERT INTO signal_pool (
        id, dedup_key, project_handle, source_type, source_url, author_handle,
        certainty, pool_status, translation_quality,
        title_zh, title_en, summary_zh, summary_en,
        raw_text, parent_context_text, rule_trace_json,
        push_reason, push_policy_version, action_url,
        event_occurred_at, pushed_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(dedup_key) DO UPDATE SET
        certainty = excluded.certainty,
        pool_status = CASE
          WHEN signal_pool.pool_status = 'pushed' THEN 'pushed'
          ELSE excluded.pool_status
        END,
        translation_quality = CASE
          WHEN excluded.translation_quality = 'verified_zh' THEN 'verified_zh'
          ELSE signal_pool.translation_quality
        END,
        title_zh = CASE WHEN excluded.title_zh != '' THEN excluded.title_zh ELSE signal_pool.title_zh END,
        title_en = CASE WHEN excluded.title_en != '' THEN excluded.title_en ELSE signal_pool.title_en END,
        summary_zh = CASE WHEN excluded.summary_zh != '' THEN excluded.summary_zh ELSE signal_pool.summary_zh END,
        summary_en = CASE WHEN excluded.summary_en != '' THEN excluded.summary_en ELSE signal_pool.summary_en END,
        raw_text = CASE WHEN excluded.raw_text != '' THEN excluded.raw_text ELSE signal_pool.raw_text END,
        parent_context_text = CASE WHEN excluded.parent_context_text != '' THEN excluded.parent_context_text ELSE signal_pool.parent_context_text END,
        rule_trace_json = excluded.rule_trace_json,
        push_reason = CASE WHEN excluded.push_reason != '' THEN excluded.push_reason ELSE signal_pool.push_reason END,
        action_url = CASE WHEN excluded.action_url != '' THEN excluded.action_url ELSE signal_pool.action_url END,
        pushed_at = CASE WHEN signal_pool.pushed_at != '' THEN signal_pool.pushed_at ELSE excluded.pushed_at END,
        updated_at = excluded.updated_at
    `).run(
      id,
      input.dedupKey,
      handle,
      input.sourceType || 'tracked_tweet',
      input.sourceUrl || '',
      cleanHandle(input.authorHandle || handle),
      input.certainty,
      poolStatus,
      translationQuality,
      input.titleZh || '',
      input.titleEn || '',
      input.summaryZh || '',
      input.summaryEn || '',
      String(input.rawText || '').slice(0, 2000),
      String(input.parentContextText || '').slice(0, 1200),
      ruleTraceJson,
      input.pushReason || '',
      input.pushPolicyVersion || 'v1',
      input.actionUrl || '',
      occurredAt,
      input.pushedAt || '',
      nowIso,
      nowIso,
    );

    const saved = this.getByDedupKey(input.dedupKey)!;
    if (
      saved &&
      saved.translation_quality === 'verified_zh' &&
      saved.pool_status !== 'dismissed' &&
      saved.certainty !== 'noise' &&
      String(saved.summary_zh || '').trim().length > 0 &&
      !String(saved.summary_zh || '').includes('AI 翻译暂未完成')
    ) {
      try {
        convergeSupersededFallbackSignals(this.db, {
          projectHandle: saved.project_handle,
          nowIso,
          supersedingSignalId: saved.id,
          reason: 'superseded_by_verified_zh',
          resolveOpenIssues: true,
        });
      } catch {
        // Non-fatal convergence guard
      }
    }
    return saved;
  }

  getById(id: string): SignalPoolRecord | null {
    const row = this.db.prepare(`SELECT * FROM signal_pool WHERE id = ? LIMIT 1`).get(id);
    return (row as unknown as SignalPoolRecord) || null;
  }

  getByDedupKey(dedupKey: string): SignalPoolRecord | null {
    const row = this.db.prepare(`SELECT * FROM signal_pool WHERE dedup_key = ? LIMIT 1`).get(dedupKey);
    return (row as unknown as SignalPoolRecord) || null;
  }

  updateStatus(
    id: string,
    next: { poolStatus: SignalPoolStatus; pushReason?: string; pushedAt?: string; nowIso?: string }
  ): SignalPoolRecord | null {
    const nowIso = next.nowIso || new Date().toISOString();
    this.db.prepare(`
      UPDATE signal_pool
      SET pool_status = ?,
          push_reason = COALESCE(NULLIF(?, ''), push_reason),
          pushed_at = CASE WHEN ? != '' THEN ? ELSE pushed_at END,
          updated_at = ?
      WHERE id = ?
    `).run(next.poolStatus, next.pushReason || '', next.pushedAt || '', next.pushedAt || '', nowIso, id);
    return this.getById(id);
  }

  list(query: SignalPoolQuery = {}): SignalPoolRecord[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    if (!query.includeNoise && (!query.certainty || query.certainty === 'all')) {
      where.push(`certainty != 'noise'`);
    }
    if (query.certainty && query.certainty !== 'all') {
      where.push(`certainty = ?`);
      params.push(query.certainty);
    }
    if (query.poolStatus && query.poolStatus !== 'all') {
      where.push(`pool_status = ?`);
      params.push(query.poolStatus);
    }
    if (query.projectHandle) {
      where.push(`LOWER(project_handle) = LOWER(?)`);
      params.push(cleanHandle(query.projectHandle));
    }

    const limit = Math.max(1, Math.min(200, query.limit ?? 60));
    const offset = Math.max(0, query.offset ?? 0);
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const sql = `
      SELECT * FROM signal_pool
      ${clause}
      ORDER BY event_occurred_at DESC, created_at DESC
      LIMIT ? OFFSET ?
    `;
    return this.db.prepare(sql).all(...params, limit, offset) as unknown as SignalPoolRecord[];
  }

  listByProject(projectHandle: string, limit = 20): SignalPoolRecord[] {
    return this.list({ projectHandle, includeNoise: false, limit });
  }

  getCounts(projectHandle?: string): SignalPoolCounts {
    const handle = projectHandle ? cleanHandle(projectHandle) : '';
    const where = handle ? `WHERE LOWER(project_handle) = LOWER(?) AND certainty != 'noise'` : `WHERE certainty != 'noise'`;
    const row = (handle
      ? this.db.prepare(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN certainty = 'security_alert' THEN 1 ELSE 0 END) AS security_alert,
            SUM(CASE WHEN certainty = 'confirmed_actionable' THEN 1 ELSE 0 END) AS confirmed_actionable,
            SUM(CASE WHEN certainty = 'uncertain_teaser' THEN 1 ELSE 0 END) AS uncertain_teaser,
            SUM(CASE WHEN certainty = 'routine_engagement' THEN 1 ELSE 0 END) AS routine_engagement,
            SUM(CASE WHEN pool_status = 'pushed' THEN 1 ELSE 0 END) AS pushed,
            SUM(CASE WHEN pool_status = 'held_in_pool' THEN 1 ELSE 0 END) AS held_in_pool,
            SUM(CASE WHEN pool_status = 'pending_retranslate' THEN 1 ELSE 0 END) AS pending_retranslate
          FROM signal_pool ${where}
        `).get(handle)
      : this.db.prepare(`
          SELECT
            COUNT(*) AS total,
            SUM(CASE WHEN certainty = 'security_alert' THEN 1 ELSE 0 END) AS security_alert,
            SUM(CASE WHEN certainty = 'confirmed_actionable' THEN 1 ELSE 0 END) AS confirmed_actionable,
            SUM(CASE WHEN certainty = 'uncertain_teaser' THEN 1 ELSE 0 END) AS uncertain_teaser,
            SUM(CASE WHEN certainty = 'routine_engagement' THEN 1 ELSE 0 END) AS routine_engagement,
            SUM(CASE WHEN pool_status = 'pushed' THEN 1 ELSE 0 END) AS pushed,
            SUM(CASE WHEN pool_status = 'held_in_pool' THEN 1 ELSE 0 END) AS held_in_pool,
            SUM(CASE WHEN pool_status = 'pending_retranslate' THEN 1 ELSE 0 END) AS pending_retranslate
          FROM signal_pool ${where}
        `).get()) as Record<string, number | null> | undefined;

    return {
      total: Number(row?.total || 0),
      security_alert: Number(row?.security_alert || 0),
      confirmed_actionable: Number(row?.confirmed_actionable || 0),
      uncertain_teaser: Number(row?.uncertain_teaser || 0),
      routine_engagement: Number(row?.routine_engagement || 0),
      pushed: Number(row?.pushed || 0),
      held_in_pool: Number(row?.held_in_pool || 0),
      pending_retranslate: Number(row?.pending_retranslate || 0),
    };
  }
}
