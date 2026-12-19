/**
 * Reson V2.1 Wave 1 Tail-Fix Rescue R2 (`v21_launchpad_wave1_rescue_r2`, `<= 200L`).
 * Idempotent hot-deploy rescue closing 3 production edge cases:
 *  1. `@Fateondotfun` & similar `<50k` new launchpads archived as `mature_or_b2b` / `post_tge`:
 *     rescued to `observation`, `sector_narrative = 'Meme Launchpad'`, clearing `zombie_flagged_at`
 *     and stale drop/TGE block reasons.
 *  2. `@VoltaFamily` & rescued `observation` launchpads hidden in Discover:
 *     normalizes `sector_narrative`, clears stale `zombie_flagged_at`/`health_status`/`pool_reason_zh`,
 *     and ensures `signal_score >= 64`.
 *  3. `@leptonpad` & rescued `grade = 'PENDING'` launchpads:
 *     enqueues a deduplicated `priority = 94` standard analyst task so pre-launch eval runs immediately.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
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

export const V21_LAUNCHPAD_WAVE1_RESCUE_R2_ACTOR = 'v21_launchpad_wave1_rescue_r2';

const MATURE_GIANT_LAUNCHPAD_HANDLES = new Set([
  'pumpdotfun', 'pumpfun', 'four_meme_', 'fourdotmemezh', 'flapdotsh',
  'bonk_fun', 'bagsapp', 'believeapp', 'clankeronbase', 'clanker_world',
  'virtuals_io', 'raydiumprotocol', 'meteoraag', 'pancakefi', 'pinkecosystem',
]);

const HARD_SCAM_DROP_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam/i;
const STALE_BLOCK_REASON_RE = /主代币已完成\s*TGE|mature_or_b2b|纯\s*Pre-TGE\s*红线归档|成熟公链|空号|parked|dropped|archived/i;

export interface Wave1LaunchpadRescueR2Summary {
  actor: string;
  scanned: number;
  rescued_count: number;
  rescued_handles: string[];
  normalized_handles: string[];
  pending_tasks_enqueued: string[];
}

export function rescueMisdroppedLaunchpadsWave1R2Once(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): Wave1LaunchpadRescueR2Summary {
  const summary: Wave1LaunchpadRescueR2Summary = {
    actor: V21_LAUNCHPAD_WAVE1_RESCUE_R2_ACTOR,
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
           ${sel('grade')} AS grade, ${sel('sector_narrative')} AS sector_narrative,
           ${sel('mechanism_type')} AS mechanism_type, ${sel('sub_narrative')} AS sub_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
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
  if (cols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
  if (cols.has('health_status')) setParts.push(`health_status = CASE WHEN health_status = 'confirmed_gone' THEN health_status ELSE 'healthy' END`);
  if (cols.has('pool_reason_zh')) setParts.push(`pool_reason_zh = 'Wave1 R2 新发射台豁免自动回捞并校准发现页展示字段'`);
  if (cols.has('pool_reason_en')) setParts.push(`pool_reason_en = 'Rescued & normalized to observation via Wave 1 R2 launchpad pass'`);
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
    const riskZh = String(r.risk_note_zh || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const disp = String(r.display_name || '');
    const rawSector = String(r.sector_narrative || '');

    if (isPersonalOrNonPlayableAccount({ handle: clean, display_name: disp, website_url: website, sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh, pool_reason_zh: reasonZh })) continue;
    if (HARD_SCAM_DROP_RE.test(`${reasonZh} ${riskZh}`)) continue;
    if (SATIRICAL_OR_RETAIL_BIO_RE.test(`${oneZh} ${oneEn}`)) continue;
    if (classifyWeb3Purity({ handle: clean, displayName: disp, recentText: `${oneZh} ${oneEn} ${website}` }).web3Purity === 0) continue;
    if (isPureNonCryptoNgoEntity({ handle: clean, displayName: disp, oneLinerZh: oneZh, oneLinerEn: oneEn, websiteUrl: website }).isPureNgo) continue;
    if (detectCanonicalHandleMismatch(clean, `${disp}\n${oneZh}\n${oneEn}\n${riskZh}`).mismatched) continue;

    const fromTier = String(r.pool_tier || '').toLowerCase();
    if (fromTier === 'dropped' && /官方账号实为\s*@|空号个人账号/i.test(reasonZh)) continue;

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

    const gradeUpper = String(r.grade || '').toUpperCase();
    const needsTierRescue = fromTier !== 'observation';
    const needsNormalize =
      rawSector.trim().toLowerCase() !== 'meme launchpad' && rawSector.trim().toLowerCase() !== 'meme_launchpad' ||
      Boolean(String(r.zombie_flagged_at || '').trim()) ||
      String(r.health_status || '').toLowerCase() === 'degraded' ||
      gradeUpper === 'REJECT' ||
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
              reasonZh: 'Wave1 R2 新发射台豁免自动回捞（清理 mature_or_b2b/TGE 误标）',
              reasonEn: 'Rescued to observation under Wave 1 R2 launchpad exemption',
              actor: V21_LAUNCHPAD_WAVE1_RESCUE_R2_ACTOR,
              createdAt: nowIso,
            });
          } catch { /* minimal schema */ }
        } else {
          summary.normalized_handles.push(handle);
        }
      }
    }

    // Issue 3: Auto-enqueue priority=94 analyst task for PENDING rescued/observation launchpads
    if (gradeUpper === 'PENDING') {
      try {
        const existingTask = hasPendingTaskStmt.get(handle) as { id?: string; priority?: number } | undefined;
        if (!existingTask?.id) {
          const taskId = `task_r2_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
          insertTaskStmt.run(
            taskId,
            handle,
            Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
            AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
            JSON.stringify({ source_type: V21_LAUNCHPAD_WAVE1_RESCUE_R2_ACTOR, launchpad_fast_lane: true, reason: 'pending_rescued_launchpad' }),
            V21_LAUNCHPAD_WAVE1_RESCUE_R2_ACTOR,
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
