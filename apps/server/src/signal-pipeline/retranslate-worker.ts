/**
 * Pod 2 (Analyst) — Periodic Signal Retranslate Worker (`retranslate-worker.ts`, <130 lines).
 * Heals `pending_retranslate` and `fallback_raw` rows in `signal_pool` into `verified_zh`
 * via BrainAdapter Stage-2 triage (or deterministic fallback when `useLlm === false`).
 */

import type { DatabaseSync } from 'node:sqlite';
import type { BrainAdapter, FastEventInput } from '@reson/brain-contract';
import { sanitizeUserFacingText } from '@reson/core';
import { convergeSupersededFallbackSignals } from '@reson/db';
import { cleanInspectorSignalSummary } from '../domain/copy-hygiene.js';
import { evaluateTranslationQuality, lookupProjectContext } from './stage2-analyzer.js';
import { isEarlyTeaserPipelineEnabled } from './types.js';

export interface RetranslateWorkerOptions {
  intelDb: DatabaseSync;
  brain?: Pick<BrainAdapter, 'triageFastEvent'> | null;
  env?: Record<string, string | undefined>;
  nowFn?: () => number;
  limit?: number;
  useLlm?: boolean;
}

export interface RetranslateWorkerSummary {
  scanned: number;
  healed: number;
  skipped: number;
  failed: number;
  healed_ids: string[];
  last_error?: string;
}

interface PendingSignalRow {
  id: string; project_handle: string; source_type: string; source_url: string;
  certainty: string; pool_status: string; title_zh: string; summary_zh: string;
  raw_text: string; parent_context_text: string; event_occurred_at: string;
}

const VALID_SOURCES = new Set<FastEventInput['sourceType']>([
  'bell_push', 'tracked_tweet', 'web_diff', 'docs_diff', 'contract_flip', 'tg_public',
]);

function buildDeterministicZh(row: PendingSignalRow, displayName: string): { titleZh: string; summaryZh: string } {
  const cleanRaw = cleanInspectorSignalSummary(row.raw_text || row.summary_zh || '').slice(0, 180);
  const titleZh = sanitizeUserFacingText(`${displayName} 关键动态进展`, { lang: 'zh' });
  const summaryZh = sanitizeUserFacingText(
    cleanRaw ? `${displayName} 发布最新官方进展：${cleanRaw}` : `${displayName} 发布最新官方动态，建议查看项目详情原文。`,
    { lang: 'zh' },
  );
  return { titleZh, summaryZh };
}

export async function runSignalRetranslateWorkerOnce(opts: RetranslateWorkerOptions): Promise<RetranslateWorkerSummary> {
  const nowIso = new Date((opts.nowFn ?? Date.now)()).toISOString();
  const limit = Math.max(1, Math.min(20, opts.limit ?? 6));
  const summary: RetranslateWorkerSummary = { scanned: 0, healed: 0, skipped: 0, failed: 0, healed_ids: [] };

  const includeTeasers = isEarlyTeaserPipelineEnabled(opts.env);
  let rows: PendingSignalRow[] = [];
  try {
    const sql = includeTeasers
      ? `SELECT id, project_handle, source_type, source_url, certainty, pool_status,
                title_zh, summary_zh, raw_text, parent_context_text, event_occurred_at
         FROM signal_pool
         WHERE pool_status != 'dismissed'
           AND (
             pool_status = 'pending_retranslate'
             OR (translation_quality = 'fallback_raw' AND certainty IN ('confirmed_actionable', 'uncertain_teaser'))
           )
         ORDER BY created_at DESC LIMIT ?`
      : `SELECT id, project_handle, source_type, source_url, certainty, pool_status,
                title_zh, summary_zh, raw_text, parent_context_text, event_occurred_at
         FROM signal_pool
         WHERE pool_status != 'dismissed'
           AND certainty != 'uncertain_teaser'
           AND (
             pool_status = 'pending_retranslate'
             OR (translation_quality = 'fallback_raw' AND certainty = 'confirmed_actionable')
           )
         ORDER BY created_at DESC LIMIT ?`;
    rows = opts.intelDb.prepare(sql).all(limit) as unknown as PendingSignalRow[];
  } catch { return summary; }

  const updateStmt = opts.intelDb.prepare(`
    UPDATE signal_pool
    SET title_zh = ?, summary_zh = ?, translation_quality = 'verified_zh',
        pool_status = CASE WHEN pool_status = 'pending_retranslate' THEN 'held_in_pool' ELSE pool_status END,
        updated_at = ?
    WHERE id = ?
  `);

  for (const row of rows) {
    summary.scanned += 1;
    try {
      const ctx = lookupProjectContext(opts.intelDb, row.project_handle);
      const displayName = ctx?.displayName || `@${row.project_handle}`;
      let titleZh = '', summaryZh = '';
      if (opts.useLlm !== false && opts.brain && typeof opts.brain.triageFastEvent === 'function') {
        const src = VALID_SOURCES.has(row.source_type as FastEventInput['sourceType'])
          ? (row.source_type as FastEventInput['sourceType']) : 'tracked_tweet';
        const contextHead = ctx ? `[项目档案] ${displayName}: ${ctx.oneLinerZh || ctx.oneLinerEn || ''}\n` : '';
        const parentHead = row.parent_context_text ? `[前情] ${row.parent_context_text.slice(0, 240)}\n` : '';
        const out = await opts.brain.triageFastEvent({
          eventId: row.id, projectHandle: row.project_handle, sourceType: src,
          text: `${contextHead}${parentHead}${row.raw_text || row.summary_zh || ''}`.slice(0, 1400),
          ...(row.source_url ? { sourceUrl: row.source_url } : {}),
          externalDomains: [], repliesLocked: false, photoUrls: [], capturedAt: row.event_occurred_at || nowIso,
        });
        titleZh = sanitizeUserFacingText(cleanInspectorSignalSummary(out.title?.zh || ''), { lang: 'zh' });
        summaryZh = sanitizeUserFacingText(cleanInspectorSignalSummary(out.summary?.zh || ''), { lang: 'zh' });
      } else {
        ({ titleZh, summaryZh } = buildDeterministicZh(row, displayName));
      }
      if (evaluateTranslationQuality(titleZh, summaryZh, row.raw_text || '', row.certainty === 'security_alert') === 'verified_zh' && summaryZh) {
        updateStmt.run(titleZh || `${displayName} 动态更新`, summaryZh, nowIso, row.id);
        convergeSupersededFallbackSignals(opts.intelDb, {
          projectHandle: row.project_handle,
          nowIso,
          supersedingSignalId: row.id,
          reason: 'healed_by_retranslate_worker',
          resolveOpenIssues: true,
        });
        summary.healed += 1;
        summary.healed_ids.push(row.id);
      } else {
        summary.skipped += 1;
      }
    } catch (err) {
      summary.failed += 1;
      summary.last_error = err instanceof Error ? err.message : String(err);
    }
  }
  return summary;
}
