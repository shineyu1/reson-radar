/**
 * Reson V2.2 — Idempotent Launchpad Purity & Entity Guard Cleanup (`<= 210L`).
 * Actor / idempotency key: `v22_launchpad_purity_cleanup_r1`.
 * Runs once on server boot (safe to re-run idempotently):
 *  1. Drops active (`observation`/`featured`/`tracked`) rows hitting:
 *     - non-protocol `entity_kind`, OR
 *     - `isThirdPartyLaunchpadHostUrl` + (`isPersonalOrNonPlayableAccount` or `isZeroAiPlaceholderSummary`), OR
 *     - `isPersonalOrNonPlayableAccount` -> `pool_tier = 'dropped', grade = 'REJECT'`.
 *  2. Preserves genuine NFT / GameFi / DeFi / infra / node projects (never dropped; new SSOT
 *     automatically moves them out of `meme_launchpad` into their true sector).
 *  3. Enqueues deduplicated `priority = 92` analyst tasks (cap 50) for surviving `0 AI` placeholder
 *     candidates carrying an independent non-host website so genuine new launchpads surface rapidly.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  classifyProjectSector,
  isLaunchpadNamingHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isThirdPartyLaunchpadHostUrl,
  isZeroAiPlaceholderSummary,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { hasIndependentProjectWebsite } from '../agent-loop/follow-delta-funnel.js';

export const V22_LAUNCHPAD_PURITY_CLEANUP_KEY = 'v22_launchpad_purity_cleanup_r1';
export const V22_PURITY_BACKFILL_PRIORITY = 92;
export const V22_PURITY_BACKFILL_CAP = 50;

export interface V22LaunchpadPurityCleanupOptions {
  nowIso?: string;
  maxBackfillEnqueues?: number;
}

export interface V22LaunchpadPurityCleanupSummary {
  key: string;
  scanned: number;
  dropped_count: number;
  dropped_handles: string[];
  dropped_third_party_host: string[];
  dropped_personal_non_playable: string[];
  backfill_enqueued_count: number;
  backfill_enqueued_handles: string[];
  skipped_dedup: number;
}

export function runV22LaunchpadPurityCleanupOnce(
  intelDb: DatabaseSync,
  opts: V22LaunchpadPurityCleanupOptions = {},
): V22LaunchpadPurityCleanupSummary {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const maxBackfill = Math.max(1, Math.min(200, Math.floor(opts.maxBackfillEnqueues ?? V22_PURITY_BACKFILL_CAP)));
  const summary: V22LaunchpadPurityCleanupSummary = {
    key: V22_LAUNCHPAD_PURITY_CLEANUP_KEY,
    scanned: 0,
    dropped_count: 0,
    dropped_handles: [],
    dropped_third_party_host: [],
    dropped_personal_non_playable: [],
    backfill_enqueued_count: 0,
    backfill_enqueued_handles: [],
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
           ${sel('sector_narrative')} AS sector_narrative, ${sel('mechanism_type')} AS mechanism_type,
           ${sel('sub_narrative')} AS sub_narrative, ${sel('one_liner_zh')} AS one_liner_zh,
           ${sel('one_liner_en')} AS one_liner_en, ${sel('risk_note_zh')} AS risk_note_zh,
           ${sel('risk_note_en')} AS risk_note_en, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('is_independent_launchpad', 'NULL')} AS is_independent_launchpad,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('first_seen_at')} AS first_seen_at, ${sel('created_at')} AS created_at
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) IN ('observation', 'featured', 'tracked')
      AND UPPER(COALESCE(grade, '')) != 'REJECT'
    ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) DESC,
             MAX(COALESCE(current_followers, 0), COALESCE(first_seen_followers, 0)) DESC
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;

  const dropSetParts = [`pool_tier = 'dropped'`, `grade = 'REJECT'`, `updated_at = ?`];
  if (cols.has('pool_level')) dropSetParts.push(`pool_level = 0`);
  if (cols.has('pool_reason_zh')) dropSetParts.push(`pool_reason_zh = ?`);
  if (cols.has('pool_reason_en')) dropSetParts.push(`pool_reason_en = ?`);
  const dropStmt = intelDb.prepare(`UPDATE projects SET ${dropSetParts.join(', ')} WHERE LOWER(handle) = LOWER(?)`);
  const transRepo = new ProjectTransitionRepository(intelDb);

  let hasTaskStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  let insertTaskStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    hasTaskStmt = intelDb.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst'
        AND (status IN ('queued', 'running') OR created_by = ?)
      LIMIT 1
    `);
    insertTaskStmt = intelDb.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, 'v22_launchpad_purity_backfill', 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `);
  } catch { /* minimal schema without agent_tasks */ }

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean) continue;

    const website = String(r.website_url || '').trim();
    const oneZh = String(r.one_liner_zh || '');
    const oneEn = String(r.one_liner_en || '');
    const riskZh = String(r.risk_note_zh || '');
    const riskEn = String(r.risk_note_en || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const disp = String(r.display_name || '');
    const rawSector = String(r.sector_narrative || '');
    const fromTier = String(r.pool_tier || '').toLowerCase();
    const entityKind = r.entity_kind ? String(r.entity_kind) : null;
    const indFlag = normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null);

    const isThirdPartyHost = isThirdPartyLaunchpadHostUrl(clean, website);
    const isZeroAi = isZeroAiPlaceholderSummary(oneZh);
    const isPersonal = isPersonalOrNonPlayableAccount({
      handle: clean, display_name: disp, website_url: website, entity_kind: entityKind,
      sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn,
      risk_note_zh: riskZh, risk_note_en: riskEn, pool_reason_zh: reasonZh,
    });

    const dropViaThirdPartyHost = isThirdPartyHost && (isPersonal || isZeroAi);
    const dropViaSynthetic = isSyntheticPlaceholderHandle({ handle: clean, display_name: disp, website_url: website, entity_kind: entityKind, sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh, pool_reason_zh: reasonZh, current_followers: Number(r.current_followers || 0), first_seen_followers: Number(r.first_seen_followers || 0) });
    const dropViaPersonalOrEntity = isNonProtocolEntityKind(entityKind) || isPersonal || dropViaSynthetic;

    if (dropViaThirdPartyHost || dropViaPersonalOrEntity) {
      const dropReasonZh = dropViaThirdPartyHost
        ? 'V2.2 发射台纯度清洗：挂靠第三方大台宿主链接且为个人/未核验占位账号，自动淘汰'
        : 'V2.2 实体纯度清洗：命中个人交易/KOL/内容号或无参与路径门禁，自动淘汰';
      const dropReasonEn = dropViaThirdPartyHost
        ? 'V2.2 launchpad purity cleanup: third-party launchpad host URL on personal/unverified stub; dropped'
        : 'V2.2 entity purity cleanup: matched personal/KOL/content or non-playable guard; dropped';
      const args: Array<string> = [nowIso];
      if (cols.has('pool_reason_zh')) args.push(dropReasonZh);
      if (cols.has('pool_reason_en')) args.push(dropReasonEn);
      args.push(handle);
      const res = dropStmt.run(...args);
      if (Number(res.changes || 0) > 0) {
        summary.dropped_count += 1;
        summary.dropped_handles.push(handle);
        if (dropViaThirdPartyHost) summary.dropped_third_party_host.push(handle);
        else summary.dropped_personal_non_playable.push(handle);
        try {
          transRepo.record({
            projectHandle: handle,
            transitionType: 'pool_demotion',
            fromValue: fromTier,
            toValue: 'dropped',
            reasonZh: dropReasonZh,
            reasonEn: dropReasonEn,
            actor: V22_LAUNCHPAD_PURITY_CLEANUP_KEY,
            createdAt: nowIso,
          });
        } catch { /* minimal schema */ }
      }
      continue;
    }

    // Backfill surviving 0-AI launchpad candidates with independent non-host websites
    if (
      !isZeroAi ||
      isThirdPartyHost ||
      indFlag === 0 ||
      isMajorInfraOrChainHandle(clean) ||
      !hasIndependentProjectWebsite(website, clean)
    ) {
      continue;
    }

    const sector = classifyProjectSector({
      handle: clean, display_name: disp, website_url: website,
      sector_narrative: rawSector, mechanism_type: String(r.mechanism_type || ''),
      sub_narrative: String(r.sub_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn,
      risk_note_zh: riskZh, risk_note_en: riskEn, entity_kind: entityKind, is_independent_launchpad: indFlag,
    });
    if (sector !== 'meme_launchpad' && !isLaunchpadNamingHandleOrWebsite(clean, website)) continue;

    if (!hasTaskStmt || !insertTaskStmt) continue;
    const dup = hasTaskStmt.get(handle, V22_LAUNCHPAD_PURITY_CLEANUP_KEY) as { id?: string } | undefined;
    if (dup?.id) {
      summary.skipped_dedup += 1;
      continue;
    }
    if (summary.backfill_enqueued_count >= maxBackfill) continue;

    const taskId = `task_v22p_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    insertTaskStmt.run(
      taskId,
      handle,
      String(r.chain_slug || '').trim().toLowerCase(),
      V22_PURITY_BACKFILL_PRIORITY,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({ source_type: V22_LAUNCHPAD_PURITY_CLEANUP_KEY, launchpad_fast_lane: true, reason: 'independent_0ai_launchpad_backfill' }),
      V22_LAUNCHPAD_PURITY_CLEANUP_KEY,
      nowIso,
    );
    summary.backfill_enqueued_count += 1;
    summary.backfill_enqueued_handles.push(handle);
  }

  return summary;
}
