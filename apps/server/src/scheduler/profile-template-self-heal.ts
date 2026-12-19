/**
 * Reson V2.3 — AI Profile Template Self-Healing Pipeline (`<= 175L`).
 * Scans active pools (`tracked` / `featured` / `observation`) for genuine projects still stuck on
 * generic/0-AI template profiles (`isGenericTemplateProfile`), excludes non-playable / synthetic /
 * third-party-host / bound-founder rows, and enqueues deduplicated high-priority `analyst` tasks.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  isGenericTemplateProfile,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isThirdPartyLaunchpadHostUrl,
} from '@reson/core';
import { safeJsonParse } from '../domain/tracking-export.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export const PROFILE_SELF_HEAL_ACTOR = 'profile_template_self_heal';
export const PROFILE_SELF_HEAL_DEFAULT_CAP = 20;

export interface ProfileSelfHealOptions {
  nowIso?: string;
  cap?: number;
  chunkSize?: number;
  onChunkYield?: () => void;
}

export interface ProfileSelfHealSummary {
  actor: string;
  scanned: number;
  template_candidates: number;
  enqueued_count: number;
  enqueued: Array<{ handle: string; pool_tier: string; smart_count: number; priority: number; task_id: string }>;
  skipped_dedup: number;
}

const TIER_RANK: Readonly<Record<string, number>> = { tracked: 0, featured: 1, observation: 2 };

export function runProfileTemplateSelfHealOnce(
  intelDb: DatabaseSync,
  opts: ProfileSelfHealOptions = {},
): ProfileSelfHealSummary {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const cutoff24hIso = new Date(nowMs - 24 * 3600_000).toISOString();
  const cap = Math.max(1, Math.min(100, Math.floor(opts.cap ?? PROFILE_SELF_HEAL_DEFAULT_CAP)));
  const summary: ProfileSelfHealSummary = {
    actor: PROFILE_SELF_HEAL_ACTOR,
    scanned: 0,
    template_candidates: 0,
    enqueued_count: 0,
    enqueued: [],
    skipped_dedup: 0,
  };

  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }

  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const rows = intelDb.prepare(`
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('chain_slug')} AS chain_slug,
           ${sel('pool_tier')} AS pool_tier, ${sel('grade')} AS grade,
           ${sel('sector_narrative')} AS sector_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url, ${sel('avatar_url')} AS avatar_url,
           ${sel('profile_json')} AS profile_json, ${sel('endorsement_summary_json', `'{}'`)} AS endorsement_summary_json,
           ${sel('signal_score', '0')} AS signal_score,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('affiliated_project_handle')} AS affiliated_project_handle
    FROM projects
    WHERE pool_tier IN ('tracked', 'featured', 'observation')
      AND UPPER(COALESCE(grade, '')) != 'REJECT'
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;

  const hasAffiliatedFounderSet = new Set<string>();
  if (cols.has('affiliated_project_handle')) {
    try {
      const fRows = intelDb
        .prepare(`SELECT DISTINCT LOWER(affiliated_project_handle) AS h FROM projects WHERE COALESCE(affiliated_project_handle, '') != ''`)
        .all() as Array<{ h?: string }>;
      for (const r of fRows) if (r.h) hasAffiliatedFounderSet.add(r.h);
    } catch { /* minimal fixture */ }
  }

  const candidates: Array<{
    handle: string; chainSlug: string; poolTier: string; tierRank: number;
    smartCount: number; signalScore: number; followers: number; hasFounder: boolean;
  }> = [];

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean) continue;

    if (isNonProtocolEntityKind(r.entity_kind as string | null)) continue;
    if (String(r.affiliated_project_handle || '').trim()) continue;
    if (isThirdPartyLaunchpadHostUrl(clean, String(r.website_url || ''))) continue;
    if (
      isSyntheticPlaceholderHandle({
        handle: clean, display_name: String(r.display_name || ''), website_url: String(r.website_url || ''),
        entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''),
        one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
        risk_note_zh: String(r.risk_note_zh || ''), pool_reason_zh: String(r.pool_reason_zh || ''),
        current_followers: Number(r.current_followers || 0), first_seen_followers: Number(r.first_seen_followers || 0),
        avatar_url: String(r.avatar_url || ''), profile_json: String(r.profile_json || ''),
      })
    ) continue;
    if (
      isPersonalOrNonPlayableAccount({
        handle: clean, display_name: String(r.display_name || ''), website_url: String(r.website_url || ''),
        entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''),
        one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
        risk_note_zh: String(r.risk_note_zh || ''), pool_reason_zh: String(r.pool_reason_zh || ''),
      })
    ) continue;

    if (
      !isGenericTemplateProfile({
        handle: clean,
        one_liner_zh: String(r.one_liner_zh || ''),
        one_liner_en: String(r.one_liner_en || ''),
        grade: String(r.grade || ''),
      })
    ) continue;

    const poolTier = String(r.pool_tier || 'observation').toLowerCase();
    const endTotal = Number(safeJsonParse<Record<string, unknown>>(String(r.endorsement_summary_json || '{}'), {}).total || 0);
    const followers = Math.max(Number(r.current_followers || 0), Number(r.first_seen_followers || 0));
    candidates.push({
      handle,
      chainSlug: String(r.chain_slug || '').trim().toLowerCase(),
      poolTier,
      tierRank: TIER_RANK[poolTier] ?? 3,
      smartCount: endTotal,
      signalScore: Number(r.signal_score || 0),
      followers,
      hasFounder: hasAffiliatedFounderSet.has(clean),
    });
  }

  // Targeted indexed smart-follower lookup ONLY for template candidates (eliminates full endorsement_edges scan!)
  if (candidates.length > 0) {
    const smartCountMap = new Map<string, number>();
    const handles = candidates.map((c) => c.handle.toLowerCase());
    try {
      for (let i = 0; i < handles.length; i += 100) {
        const slice = handles.slice(i, i + 100);
        const ph = slice.map(() => '?').join(',');
        const eRows = intelDb
          .prepare(`SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) GROUP BY LOWER(target_handle)`)
          .all(...slice) as Array<{ h?: string; cnt?: number }>;
        for (const r of eRows) if (r.h) smartCountMap.set(r.h, Number(r.cnt || 0));
      }
      for (const c of candidates) {
        const edgeCnt = smartCountMap.get(c.handle.toLowerCase()) ?? 0;
        if (edgeCnt > c.smartCount) c.smartCount = edgeCnt;
      }
    } catch { /* minimal fixture */ }
  }

  summary.template_candidates = candidates.length;
  candidates.sort(
    (a, b) =>
      a.tierRank - b.tierRank ||
      (b.hasFounder ? 1 : 0) - (a.hasFounder ? 1 : 0) ||
      b.smartCount - a.smartCount ||
      b.signalScore - a.signalScore ||
      b.followers - a.followers ||
      a.handle.localeCompare(b.handle),
  );

  let dupStmt: ReturnType<DatabaseSync['prepare']>;
  let insertStmt: ReturnType<DatabaseSync['prepare']>;
  try {
    dupStmt = intelDb.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst'
        AND (
          status IN ('queued', 'running')
          OR (created_by = ? AND created_at >= ?)
        )
      LIMIT 1
    `);
    insertStmt = intelDb.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `);
  } catch {
    return summary;
  }

  for (const c of candidates) {
    if (summary.enqueued_count >= cap) break;
    const dup = dupStmt.get(c.handle, PROFILE_SELF_HEAL_ACTOR, cutoff24hIso) as { id?: string } | undefined;
    if (dup?.id) {
      summary.skipped_dedup += 1;
      continue;
    }
    const priority = c.poolTier === 'tracked' || c.poolTier === 'featured' || c.smartCount >= 3 || c.hasFounder ? 94 : 88;
    const taskId = `task_sh_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    insertStmt.run(
      taskId,
      PROFILE_SELF_HEAL_ACTOR,
      c.handle,
      c.chainSlug,
      priority,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({
        source_type: PROFILE_SELF_HEAL_ACTOR,
        pool_tier: c.poolTier,
        smart_count: c.smartCount,
        has_affiliated_founder: c.hasFounder,
      }),
      PROFILE_SELF_HEAL_ACTOR,
      nowIso,
    );
    summary.enqueued_count += 1;
    summary.enqueued.push({ handle: c.handle, pool_tier: c.poolTier, smart_count: c.smartCount, priority, task_id: taskId });
  }

  return summary;
}

export async function runProfileTemplateSelfHealOnceAsync(
  intelDb: DatabaseSync,
  opts: ProfileSelfHealOptions = {},
): Promise<ProfileSelfHealSummary> {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const cutoff24hIso = new Date(nowMs - 24 * 3600_000).toISOString();
  const cap = Math.max(1, Math.min(100, Math.floor(opts.cap ?? PROFILE_SELF_HEAL_DEFAULT_CAP)));
  const chunkSize = Math.max(50, Math.floor(opts.chunkSize ?? 150));
  const summary: ProfileSelfHealSummary = {
    actor: PROFILE_SELF_HEAL_ACTOR,
    scanned: 0,
    template_candidates: 0,
    enqueued_count: 0,
    enqueued: [],
    skipped_dedup: 0,
  };

  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }

  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const rows = intelDb.prepare(`
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('chain_slug')} AS chain_slug,
           ${sel('pool_tier')} AS pool_tier, ${sel('grade')} AS grade,
           ${sel('sector_narrative')} AS sector_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url, ${sel('avatar_url')} AS avatar_url,
           ${sel('profile_json')} AS profile_json, ${sel('endorsement_summary_json', `'{}'`)} AS endorsement_summary_json,
           ${sel('signal_score', '0')} AS signal_score,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('affiliated_project_handle')} AS affiliated_project_handle
    FROM projects
    WHERE pool_tier IN ('tracked', 'featured', 'observation')
      AND UPPER(COALESCE(grade, '')) != 'REJECT'
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const hasAffiliatedFounderSet = new Set<string>();
  if (cols.has('affiliated_project_handle')) {
    try {
      const fRows = intelDb
        .prepare(`SELECT DISTINCT LOWER(affiliated_project_handle) AS h FROM projects WHERE COALESCE(affiliated_project_handle, '') != ''`)
        .all() as Array<{ h?: string }>;
      for (const r of fRows) if (r.h) hasAffiliatedFounderSet.add(r.h);
    } catch { /* minimal fixture */ }
  }

  const candidates: Array<{
    handle: string; chainSlug: string; poolTier: string; tierRank: number;
    smartCount: number; signalScore: number; followers: number; hasFounder: boolean;
  }> = [];

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (clean) {
      const skip =
        isNonProtocolEntityKind(r.entity_kind as string | null) ||
        Boolean(String(r.affiliated_project_handle || '').trim()) ||
        isThirdPartyLaunchpadHostUrl(clean, String(r.website_url || '')) ||
        isSyntheticPlaceholderHandle({
          handle: clean, display_name: String(r.display_name || ''), website_url: String(r.website_url || ''),
          entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''),
          one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
          risk_note_zh: String(r.risk_note_zh || ''), pool_reason_zh: String(r.pool_reason_zh || ''),
          current_followers: Number(r.current_followers || 0), first_seen_followers: Number(r.first_seen_followers || 0),
          avatar_url: String(r.avatar_url || ''), profile_json: String(r.profile_json || ''),
        }) ||
        isPersonalOrNonPlayableAccount({
          handle: clean, display_name: String(r.display_name || ''), website_url: String(r.website_url || ''),
          entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''),
          one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
          risk_note_zh: String(r.risk_note_zh || ''), pool_reason_zh: String(r.pool_reason_zh || ''),
        }) ||
        !isGenericTemplateProfile({
          handle: clean,
          one_liner_zh: String(r.one_liner_zh || ''),
          one_liner_en: String(r.one_liner_en || ''),
          grade: String(r.grade || ''),
        });
      if (!skip) {
        const poolTier = String(r.pool_tier || 'observation').toLowerCase();
        const endTotal = Number(safeJsonParse<Record<string, unknown>>(String(r.endorsement_summary_json || '{}'), {}).total || 0);
        const followers = Math.max(Number(r.current_followers || 0), Number(r.first_seen_followers || 0));
        candidates.push({
          handle,
          chainSlug: String(r.chain_slug || '').trim().toLowerCase(),
          poolTier,
          tierRank: TIER_RANK[poolTier] ?? 3,
          smartCount: endTotal,
          signalScore: Number(r.signal_score || 0),
          followers,
          hasFounder: hasAffiliatedFounderSet.has(clean),
        });
      }
    }
    if ((i + 1) % chunkSize === 0 && i + 1 < rows.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  if (candidates.length > 0) {
    const smartCountMap = new Map<string, number>();
    const handles = candidates.map((c) => c.handle.toLowerCase());
    try {
      for (let i = 0; i < handles.length; i += 80) {
        const slice = handles.slice(i, i + 80);
        const ph = slice.map(() => '?').join(',');
        const eRows = intelDb
          .prepare(`SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS cnt FROM endorsement_edges WHERE LOWER(target_handle) IN (${ph}) GROUP BY LOWER(target_handle)`)
          .all(...slice) as Array<{ h?: string; cnt?: number }>;
        for (const r of eRows) if (r.h) smartCountMap.set(r.h, Number(r.cnt || 0));
        if (i + 80 < handles.length) {
          await yieldToEventLoop();
          opts.onChunkYield?.();
        }
      }
      for (const c of candidates) {
        const edgeCnt = smartCountMap.get(c.handle.toLowerCase()) ?? 0;
        if (edgeCnt > c.smartCount) c.smartCount = edgeCnt;
      }
    } catch { /* minimal fixture */ }
  }

  summary.template_candidates = candidates.length;
  candidates.sort(
    (a, b) =>
      a.tierRank - b.tierRank ||
      (b.hasFounder ? 1 : 0) - (a.hasFounder ? 1 : 0) ||
      b.smartCount - a.smartCount ||
      b.signalScore - a.signalScore ||
      b.followers - a.followers ||
      a.handle.localeCompare(b.handle),
  );

  let dupStmt: ReturnType<DatabaseSync['prepare']>;
  let insertStmt: ReturnType<DatabaseSync['prepare']>;
  try {
    dupStmt = intelDb.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst'
        AND (
          status IN ('queued', 'running')
          OR (created_by = ? AND created_at >= ?)
        )
      LIMIT 1
    `);
    insertStmt = intelDb.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `);
  } catch {
    return summary;
  }

  for (const c of candidates) {
    if (summary.enqueued_count >= cap) break;
    const dup = dupStmt.get(c.handle, PROFILE_SELF_HEAL_ACTOR, cutoff24hIso) as { id?: string } | undefined;
    if (dup?.id) {
      summary.skipped_dedup += 1;
      continue;
    }
    const priority = c.poolTier === 'tracked' || c.poolTier === 'featured' || c.smartCount >= 3 || c.hasFounder ? 94 : 88;
    const taskId = `task_sh_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    insertStmt.run(
      taskId,
      PROFILE_SELF_HEAL_ACTOR,
      c.handle,
      c.chainSlug,
      priority,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({
        source_type: PROFILE_SELF_HEAL_ACTOR,
        pool_tier: c.poolTier,
        smart_count: c.smartCount,
        has_affiliated_founder: c.hasFounder,
      }),
      PROFILE_SELF_HEAL_ACTOR,
      nowIso,
    );
    summary.enqueued_count += 1;
    summary.enqueued.push({ handle: c.handle, pool_tier: c.poolTier, smart_count: c.smartCount, priority, task_id: taskId });
  }

  return summary;
}
