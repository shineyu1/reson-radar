/**
 * Reson V2.1 Launchpad Rescue R3 (`v21_launchpad_rescue_r3`, `<= 200L`).
 * Idempotent hot-deploy rescue closing two production misses after R2:
 *  1. Watchlist non-giant launchpads (e.g. `@Fateondotfun`, `@VoltaFamily`, `@curveballdotfun`,
 *     `@qubytfun`, `@STARKPad_STRK`) & `<50k` `dotfun`/`.fun`/`pad` launchpads missed by R2
 *     (e.g. due to `HARD_SCAM_DROP_RE` / `detectCanonicalHandleMismatch` false-positive on `risk_note_zh`
 *     or `mature_or_b2b` / `Pre-TGE` archive): rescued to `observation` + `Meme Launchpad`.
 *  2. Normalizes stale blocking fields (`opportunity_kind='old_protocol_play'` -> `'new_project'`,
 *     `grade='REJECT'` -> `'B'`, `zombie_flagged_at=''`, `health_status='healthy'`, `signal_score >= 64`).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  LAUNCHPAD_WATCHLIST,
  MATURE_PROTOCOL_FOLLOWER_FLOOR,
  classifyProjectSector,
  detectCanonicalHandleMismatch,
  hasRealAiSummary,
  isLaunchpadNamingHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isThirdPartyLaunchpadHostUrl,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { SATIRICAL_OR_RETAIL_BIO_RE, classifyWeb3Purity, isPureNonCryptoNgoEntity } from '@reson/tools';
import { isPersonalWalletOrTraderUrl } from '../agent-loop/follow-delta-funnel.js';

export const V21_LAUNCHPAD_RESCUE_R3_ACTOR = 'v21_launchpad_rescue_r3';

const MATURE_GIANT_LAUNCHPAD_HANDLES = new Set([
  'pumpdotfun', 'pumpfun', 'four_meme_', 'fourdotmemezh', 'flapdotsh',
  'bonk_fun', 'bagsapp', 'believeapp', 'clankeronbase', 'clanker_world',
  'virtuals_io', 'raydiumprotocol', 'meteoraag', 'pancakefi', 'pinkecosystem',
]);

const WATCHLIST_NEW_LAUNCHPAD_HANDLES = new Set(
  LAUNCHPAD_WATCHLIST
    .map((entry) => String(entry.x_handle || '').trim().replace(/^@+/, '').toLowerCase())
    .filter((h) => Boolean(h) && !MATURE_GIANT_LAUNCHPAD_HANDLES.has(h)),
);

const HARD_SCAM_DROP_REASON_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam/i;
const STALE_BLOCK_REASON_RE = /主代币已完成\s*TGE|mature_or_b2b|纯\s*Pre-TGE\s*红线归档|成熟公链|空号|parked|dropped|archived/i;

export interface LaunchpadRescueR3Summary {
  actor: string;
  scanned: number;
  rescued_count: number;
  rescued_handles: string[];
  normalized_handles: string[];
  pending_tasks_enqueued: string[];
}

export function rescueMisdroppedLaunchpadsR3Once(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): LaunchpadRescueR3Summary {
  const summary: LaunchpadRescueR3Summary = {
    actor: V21_LAUNCHPAD_RESCUE_R3_ACTOR,
    scanned: 0,
    rescued_count: 0,
    rescued_handles: [],
    normalized_handles: [],
    pending_tasks_enqueued: [],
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
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('pool_tier')} AS pool_tier,
           ${sel('grade')} AS grade, ${sel('opportunity_kind')} AS opportunity_kind,
           ${sel('sector_narrative')} AS sector_narrative,
           ${sel('mechanism_type')} AS mechanism_type, ${sel('sub_narrative')} AS sub_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url, ${sel('health_status', `'healthy'`)} AS health_status,
           ${sel('zombie_flagged_at')} AS zombie_flagged_at, ${sel('signal_score', '0')} AS signal_score,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('affiliated_project_handle')} AS affiliated_project_handle,
           ${sel('is_independent_launchpad', 'NULL')} AS is_independent_launchpad
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) IN ('parked', 'archived', 'dropped', 'observation')
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;
  const transRepo = new ProjectTransitionRepository(intelDb);

  const setParts = [
    `pool_tier = 'observation'`,
    `grade = CASE WHEN UPPER(COALESCE(grade, '')) = 'REJECT' THEN 'B' ELSE grade END`,
    `sector_narrative = 'Meme Launchpad'`,
    `signal_score = MAX(COALESCE(signal_score, 0), 64)`,
    `updated_at = ?`,
  ];
  if (cols.has('pool_level')) setParts.push(`pool_level = 1`);
  if (cols.has('opportunity_kind')) setParts.push(`opportunity_kind = CASE WHEN LOWER(COALESCE(opportunity_kind, '')) = 'old_protocol_play' THEN 'new_project' ELSE opportunity_kind END`);
  if (cols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
  if (cols.has('health_status')) setParts.push(`health_status = CASE WHEN health_status = 'confirmed_gone' THEN health_status ELSE 'healthy' END`);
  if (cols.has('pool_reason_zh')) setParts.push(`pool_reason_zh = 'Wave1 R3 新发射台豁免自动回捞并校准发现页展示字段'`);
  if (cols.has('pool_reason_en')) setParts.push(`pool_reason_en = 'Rescued & normalized to observation via V2.1 R3 launchpad pass'`);
  const updStmt = intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE LOWER(handle) = LOWER(?)`);

  const hasPendingTaskStmt = intelDb.prepare(`
    SELECT id, priority FROM agent_tasks
    WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
    LIMIT 1
  `);
  const insertTaskStmt = intelDb.prepare(`
    INSERT INTO agent_tasks (
      id, task_type, assigned_role, target_handle, chain_slug, priority, status,
      max_steps, timeout_ms, payload_json, created_by, created_at
    ) VALUES (?, 'launchpad_rescue_pending_eval', 'analyst', ?, '', 94, 'queued', ?, ?, ?, ?, ?)
  `);

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean || MATURE_GIANT_LAUNCHPAD_HANDLES.has(clean) || isMajorInfraOrChainHandle(clean)) continue;

    const followers = Math.max(Number(r.current_followers || 0) || 0, Number(r.first_seen_followers || 0) || 0);
    if (followers >= MATURE_PROTOCOL_FOLLOWER_FLOOR) continue;

    const website = String(r.website_url || '').trim();
    if (isPersonalWalletOrTraderUrl(website, clean) || isThirdPartyLaunchpadHostUrl(clean, website)) continue;
    if (isNonProtocolEntityKind(r.entity_kind as string | null) || String(r.affiliated_project_handle || '').trim()) continue;
    if (isSyntheticPlaceholderHandle({ handle: clean, display_name: String(r.display_name || ''), website_url: website, entity_kind: r.entity_kind as string | null, sector_narrative: String(r.sector_narrative || ''), one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''), current_followers: Number(r.current_followers || 0), first_seen_followers: Number(r.first_seen_followers || 0) })) continue;
    if (normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null) === 0) continue;

    const oneZh = String(r.one_liner_zh || '');
    const oneEn = String(r.one_liner_en || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const disp = String(r.display_name || '');
    const rawSector = String(r.sector_narrative || '');
    const fromTier = String(r.pool_tier || '').toLowerCase();

    if (isPersonalOrNonPlayableAccount({ handle: clean, display_name: disp, website_url: website, sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn, pool_reason_zh: reasonZh })) continue;
    if (HARD_SCAM_DROP_REASON_RE.test(reasonZh)) continue;
    if (fromTier === 'dropped' && /官方账号实为\s*@|空号个人账号/i.test(reasonZh)) continue;

    const isWatchlistNewLaunchpad = WATCHLIST_NEW_LAUNCHPAD_HANDLES.has(clean);
    if (!isWatchlistNewLaunchpad) {
      if (SATIRICAL_OR_RETAIL_BIO_RE.test(`${oneZh} ${oneEn}`)) continue;
      if (classifyWeb3Purity({ handle: clean, displayName: disp, recentText: `${oneZh} ${oneEn} ${website}` }).web3Purity === 0) continue;
      if (isPureNonCryptoNgoEntity({ handle: clean, displayName: disp, oneLinerZh: oneZh, oneLinerEn: oneEn, websiteUrl: website }).isPureNgo) continue;
      if (detectCanonicalHandleMismatch(clean, `${disp}\n${oneZh}\n${oneEn}`).mismatched) continue;

      const sector = classifyProjectSector({
        handle: clean, display_name: disp, website_url: website,
        sector_narrative: rawSector, mechanism_type: String(r.mechanism_type || ''),
        sub_narrative: String(r.sub_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn,
        entity_kind: r.entity_kind as string | null, is_independent_launchpad: r.is_independent_launchpad as number | null,
      });
      const hasAi = hasRealAiSummary(oneZh, oneEn);
      const isLaunchpad =
        sector === 'meme_launchpad' ||
        (!hasAi && isLaunchpadNamingHandleOrWebsite(clean, website)) ||
        isMemeLaunchpadCandidate({ handle: clean, displayName: disp, website, sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn, entity_kind: r.entity_kind as string | null, is_independent_launchpad: r.is_independent_launchpad as number | null });
      if (!isLaunchpad) continue;
    }

    const gradeUpper = String(r.grade || '').toUpperCase();
    const oppKind = String(r.opportunity_kind || '').trim().toLowerCase();
    const needsTierRescue = fromTier !== 'observation';
    const needsNormalize =
      (rawSector.trim().toLowerCase() !== 'meme launchpad' && rawSector.trim().toLowerCase() !== 'meme_launchpad') ||
      Boolean(String(r.zombie_flagged_at || '').trim()) ||
      String(r.health_status || '').toLowerCase() === 'degraded' ||
      gradeUpper === 'REJECT' ||
      oppKind === 'old_protocol_play' ||
      Number(r.signal_score || 0) < 64 ||
      STALE_BLOCK_REASON_RE.test(reasonZh);

    if (needsTierRescue || needsNormalize) {
      const res = updStmt.run(nowIso, handle);
      if (Number(res.changes || 0) > 0) {
        if (needsTierRescue) {
          summary.rescued_count += 1;
          summary.rescued_handles.push(handle);
          try {
            transRepo.record({
              projectHandle: handle,
              transitionType: 'pool_promotion',
              fromValue: fromTier,
              toValue: 'observation',
              reasonZh: 'Wave1 R3 新发射台豁免自动回捞（含 Watchlist/dotfun 精确回捞）',
              reasonEn: 'Rescued to observation under V2.1 R3 launchpad exemption',
              actor: V21_LAUNCHPAD_RESCUE_R3_ACTOR,
              createdAt: nowIso,
            });
          } catch { /* minimal schema */ }
        } else {
          summary.normalized_handles.push(handle);
        }
      }
    }

    if (gradeUpper === 'PENDING') {
      try {
        const existingTask = hasPendingTaskStmt.get(handle) as { id?: string; priority?: number } | undefined;
        if (!existingTask?.id) {
          const taskId = `task_r3_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
          insertTaskStmt.run(
            taskId,
            handle,
            Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
            AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
            JSON.stringify({ source_type: V21_LAUNCHPAD_RESCUE_R3_ACTOR, launchpad_fast_lane: true, reason: 'pending_rescued_launchpad' }),
            V21_LAUNCHPAD_RESCUE_R3_ACTOR,
            nowIso,
          );
          summary.pending_tasks_enqueued.push(handle);
        } else if (Number(existingTask.priority || 0) < 94) {
          intelDb.prepare(`UPDATE agent_tasks SET priority = 94 WHERE id = ? AND status = 'queued'`).run(existingTask.id);
        }
      } catch { /* minimal schema without agent_tasks */ }
    }
  }

  return summary;
}
