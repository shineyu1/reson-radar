/**
 * Reson V2 — Curated S/A Deep Detective Prioritization & Analyst Post-Completion Hook (`<85` lines).
 * Automatically triggers asynchronous background verification (`runDeepDetectiveForProject`) when a
 * project is first rated `pool_tier IN ('featured', 'tracked')` and `grade IN ('S', 'A')` with no
 * valid `deep_research_json`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { runDeepDetectiveForProject } from '@reson/brain-runtime';
import { syncProjectStageTimeToMilestones } from '../domain/milestone-sync.js';

const inFlightDeepDetective = new Set<string>();

export function listMissingDeepResearchCuratedHandles(intelDb: DatabaseSync, limit = 20): string[] {
  const safeLimit = Math.max(1, Math.min(50, limit));
  try {
    const rows = intelDb
      .prepare(
        `SELECT LOWER(handle) AS h
         FROM projects
         WHERE pool_tier IN ('featured', 'tracked')
           AND UPPER(COALESCE(grade, '')) IN ('S', 'A')
           AND COALESCE(TRIM(deep_research_json), '') IN ('', '{}')
         ORDER BY CASE UPPER(COALESCE(grade, '')) WHEN 'S' THEN 0 ELSE 1 END,
                  COALESCE(first_seen_at, created_at, '') DESC
         LIMIT ?`,
      )
      .all(safeLimit) as Array<{ h?: string }>;
    return rows.map((r) => String(r.h || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function maybeTriggerDeepDetectiveAfterAnalyst(
  intelDb: DatabaseSync,
  targetHandle: string,
  nowFn: () => number = () => Date.now(),
  opts: {
    env?: Record<string, string | undefined>;
    fetchFn?: typeof globalThis.fetch;
    forceInTest?: boolean;
    useLlm?: boolean;
  } = {},
): boolean {
  const env = opts.env ?? process.env;
  const clean = String(targetHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (clean) {
    try {
      const p = intelDb
        .prepare(
          `SELECT handle, COALESCE(window_text_zh, '') AS window_text_zh, COALESCE(stage, '') AS stage,
                  COALESCE(campaign_summary_zh, '') AS campaign_summary_zh,
                  COALESCE(one_liner_zh, '') AS one_liner_zh, COALESCE(website_url, '') AS website_url
           FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
        )
        .get(clean) as {
        handle: string; window_text_zh: string; stage: string;
        campaign_summary_zh: string; one_liner_zh: string; website_url: string;
      } | undefined;
      if (p?.handle) syncProjectStageTimeToMilestones(intelDb, p, nowFn());
    } catch { /* ignore minimal test schema */ }
  }
  if (!opts.forceInTest && String(env.NODE_ENV || '').trim().toLowerCase() === 'test') {
    return false;
  }
  if (!clean || inFlightDeepDetective.has(clean)) return false;

  try {
    const row = intelDb
      .prepare(
        `SELECT handle, pool_tier, grade, deep_research_json
         FROM projects
         WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(clean) as
      | { handle?: string; pool_tier?: string; grade?: string; deep_research_json?: string }
      | undefined;
    if (!row) return false;
    const pool = String(row.pool_tier || '').trim().toLowerCase();
    const grade = String(row.grade || '').trim().toUpperCase();
    const rawJson = String(row.deep_research_json || '').trim();
    const hasValidDeep = rawJson.length > 2 && rawJson !== '{}';
    if ((pool !== 'featured' && pool !== 'tracked') || (grade !== 'S' && grade !== 'A') || hasValidDeep) {
      return false;
    }

    inFlightDeepDetective.add(clean);
    void runDeepDetectiveForProject(
      {
        intelDb,
        env,
        fetchFn: opts.fetchFn,
        nowFn,
        ...(opts.useLlm !== undefined ? { useLlm: opts.useLlm } : {}),
      },
      row.handle || clean,
    )
      .catch(() => {
        /* isolated async background check */
      })
      .finally(() => {
        inFlightDeepDetective.delete(clean);
      });
    return true;
  } catch {
    return false;
  }
}
