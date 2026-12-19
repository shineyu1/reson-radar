/**
 * Reson V2.1 — Idempotent Startup Cleanup for Pure Non-Crypto NGO / 501(c)(3) Dirty Projects & Signals.
 * 1. Soft-demotes historical pure non-crypto NGO projects (e.g. `@speech_ngo`, `501(c)(3)`, `.ngo`
 *    with zero Web3/Crypto/on-chain evidence) out of active pools (`pool_tier='dropped'`, `grade='REJECT'`,
 *    `pool_level=0`, zero DELETE) and cancels their queued analyst tasks.
 * 2. Dismisses all `signal_pool` rows belonging to those dirty NGO projects or matching NGO handle/text.
 * 3. Downgrades historical untranslated English `observation_patrol` `routine_engagement` rows falsely
 *    marked `translation_quality='verified_zh'` to `'fallback_raw'` so they never pollute the global feed.
 * 4. Strictly idempotent: running repeatedly yields 0 mutations after the first clean pass.
 */

import type { DatabaseSync } from 'node:sqlite';
import { ProjectTransitionRepository } from '@reson/db';
import { isPureNonCryptoNgoEntity } from '@reson/tools';
import { evaluateTranslationQuality } from '../signal-pipeline/stage2-analyzer.js';

export const V21_NGO_CLEANUP_REASON = 'purged_v21_non_crypto_ngo';

export interface V21NgoDirtyCleanupSummary {
  demoted_projects: number;
  demoted_handles: string[];
  dismissed_signals: number;
  cancelled_tasks: number;
  downgraded_obs_signals: number;
}

function extractBioFromProfileJson(raw: unknown): string {
  const s = String(raw || '').trim();
  if (!s) return '';
  try {
    const parsed = JSON.parse(s) as { bio?: string; description?: string };
    return String(parsed?.bio || parsed?.description || '').trim();
  } catch {
    return '';
  }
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

export function cleanupDirtyNonCryptoNgoOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): V21NgoDirtyCleanupSummary {
  const summary: V21NgoDirtyCleanupSummary = {
    demoted_projects: 0,
    demoted_handles: [],
    dismissed_signals: 0,
    cancelled_tasks: 0,
    downgraded_obs_signals: 0,
  };

  const dirtyHandles = new Set<string>();
  const demoteCandidates: Array<{ handle: string; fromTier: string; reason: string }> = [];

  try {
    const projCols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
    const selChainLabel = projCols.has('chain_label') ? `COALESCE(chain_label, '')` : `''`;
    const selContract = projCols.has('contract_address') ? `COALESCE(contract_address, '')` : `''`;
    const selProfile = projCols.has('profile_json') ? `COALESCE(profile_json, '')` : `''`;
    const selOneEn = projCols.has('one_liner_en') ? `COALESCE(one_liner_en, '')` : `''`;

    const rows = intelDb.prepare(`
      SELECT handle, COALESCE(display_name, '') AS display_name,
             COALESCE(pool_tier, '') AS pool_tier, COALESCE(grade, '') AS grade,
             COALESCE(chain_slug, '') AS chain_slug, ${selChainLabel} AS chain_label,
             COALESCE(website_url, '') AS website_url,
             COALESCE(one_liner_zh, '') AS one_liner_zh, ${selOneEn} AS one_liner_en,
             ${selContract} AS contract_address, ${selProfile} AS profile_json
      FROM projects
    `).all() as Array<Record<string, string>>;

    for (const r of rows) {
      const handle = String(r.handle || '').trim();
      const lower = handle.toLowerCase();
      if (!lower) continue;
      const check = isPureNonCryptoNgoEntity({
        handle,
        displayName: r.display_name,
        bio: extractBioFromProfileJson(r.profile_json),
        oneLinerZh: r.one_liner_zh,
        oneLinerEn: r.one_liner_en,
        websiteUrl: r.website_url,
        chainSlug: r.chain_slug,
        chainLabel: r.chain_label,
        contractAddress: r.contract_address,
      });
      if (!check.isPureNgo) continue;
      dirtyHandles.add(lower);
      const pt = String(r.pool_tier || '').toLowerCase();
      const g = String(r.grade || '').toUpperCase();
      if (pt !== 'dropped' || g !== 'REJECT') {
        demoteCandidates.push({ handle, fromTier: pt || 'observation', reason: check.reason });
      }
    }

    if (demoteCandidates.length > 0) {
      const hasPoolLevel = projCols.has('pool_level');
      const hasPoolReason = projCols.has('pool_reason_zh');
      const reasonZh = '纯非加密非营利/政策倡导组织（NGO），无链上加密特征，启动期自愈移出活跃池';
      const updateSql = hasPoolLevel && hasPoolReason
        ? `UPDATE projects SET pool_tier = 'dropped', grade = 'REJECT', pool_level = 0, pool_reason_zh = ?, updated_at = ? WHERE LOWER(handle) = ?`
        : hasPoolReason
          ? `UPDATE projects SET pool_tier = 'dropped', grade = 'REJECT', pool_reason_zh = ?, updated_at = ? WHERE LOWER(handle) = ?`
          : `UPDATE projects SET pool_tier = 'dropped', grade = 'REJECT', updated_at = ? WHERE LOWER(handle) = ?`;
      const updStmt = intelDb.prepare(updateSql);
      const transRepo = new ProjectTransitionRepository(intelDb);

      runInTx(intelDb, () => {
        for (const item of demoteCandidates) {
          const res = hasPoolReason
            ? updStmt.run(reasonZh, nowIso, item.handle.toLowerCase())
            : updStmt.run(nowIso, item.handle.toLowerCase());
          if (Number(res.changes || 0) > 0) {
            summary.demoted_projects += 1;
            summary.demoted_handles.push(item.handle);
            try {
              transRepo.record({
                projectHandle: item.handle,
                transitionType: 'pool_demotion',
                fromValue: item.fromTier,
                toValue: 'dropped',
                reasonZh,
                reasonEn: `Pure non-crypto nonprofit/policy advocacy NGO (${item.reason}); demoted on boot`,
                actor: 'v21_ngo_dirty_cleanup',
                createdAt: nowIso,
              });
            } catch { /* optional transition table */ }
          }
        }
      });
    }
  } catch { /* minimal schema without projects */ }

  // Cancel queued tasks for dirty NGO handles
  if (dirtyHandles.size > 0) {
    try {
      const cancelStmt = intelDb.prepare(`
        UPDATE agent_tasks
        SET status = 'cancelled', error_text = ?, finished_at = ?
        WHERE LOWER(target_handle) = ? AND status = 'queued'
      `);
      runInTx(intelDb, () => {
        for (const h of dirtyHandles) {
          const r = cancelStmt.run(V21_NGO_CLEANUP_REASON, nowIso, h);
          summary.cancelled_tasks += Number(r.changes || 0);
        }
      });
    } catch { /* minimal schema without agent_tasks */ }
  }

  // Dismiss dirty NGO signals + fix falsely verified_zh untranslated observation_patrol routine signals
  try {
    const sigRows = intelDb.prepare(`
      SELECT id, LOWER(project_handle) AS h, source_type, certainty, translation_quality,
             COALESCE(title_zh, '') AS title_zh, COALESCE(summary_zh, '') AS summary_zh,
             COALESCE(raw_text, '') AS raw_text
      FROM signal_pool
      WHERE pool_status != 'dismissed'
    `).all() as Array<{
      id: string; h: string; source_type: string; certainty: string;
      translation_quality: string; title_zh: string; summary_zh: string; raw_text: string;
    }>;

    const toDismiss: string[] = [];
    const toDowngradeObs: string[] = [];
    for (const s of sigRows) {
      if (dirtyHandles.has(s.h) || isPureNonCryptoNgoEntity({ handle: s.h, extraText: `${s.title_zh} ${s.summary_zh} ${s.raw_text}` }).isPureNgo) {
        toDismiss.push(s.id);
        continue;
      }
      if (
        s.source_type === 'observation_patrol' &&
        s.certainty === 'routine_engagement' &&
        s.translation_quality === 'verified_zh' &&
        evaluateTranslationQuality(s.title_zh, s.summary_zh, s.raw_text, false) !== 'verified_zh'
      ) {
        toDowngradeObs.push(s.id);
      }
    }

    if (toDismiss.length > 0 || toDowngradeObs.length > 0) {
      const dismissStmt = intelDb.prepare(
        `UPDATE signal_pool SET pool_status = 'dismissed', push_reason = ?, updated_at = ? WHERE id = ? AND pool_status != 'dismissed'`,
      );
      const downgradeStmt = intelDb.prepare(
        `UPDATE signal_pool SET translation_quality = 'fallback_raw', updated_at = ? WHERE id = ? AND translation_quality = 'verified_zh'`,
      );
      runInTx(intelDb, () => {
        for (const id of toDismiss) {
          const r = dismissStmt.run(V21_NGO_CLEANUP_REASON, nowIso, id);
          summary.dismissed_signals += Number(r.changes || 0);
        }
        for (const id of toDowngradeObs) {
          const r = downgradeStmt.run(nowIso, id);
          summary.downgraded_obs_signals += Number(r.changes || 0);
        }
      });
    }
  } catch { /* minimal schema without signal_pool */ }

  return summary;
}
