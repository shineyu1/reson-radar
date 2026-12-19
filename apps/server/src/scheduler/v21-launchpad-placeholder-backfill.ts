/**
 * Reson V2.1 — Idempotent 0-AI Placeholder Launchpad Deep-Research Backfill (`<= 160L`).
 * Actor / idempotency key: `v21_launchpad_placeholder_ai_backfill_r1`.
 * Scans `projects` where `pool_tier = 'observation'` and classified as a genuine `meme_launchpad`
 * (strictly excluding personal streamer/commentary/referral/garbage accounts). When `one_liner_zh`
 * still holds 0-AI placeholder copy (e.g. `erafun_`, `viralfunio`, `qpadstarknet`), enqueues a
 * deduplicated standard `analyst` task at `priority = 90`, capped at `maxPerBoot = 40` per boot
 * ordered by latest capture & follower count.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  classifyProjectSector,
  isLaunchpadNamingHandleOrWebsite,
  isMajorInfraOrChainHandle,
  isMemeLaunchpadCandidate,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isThirdPartyLaunchpadHostUrl,
  isZeroAiPlaceholderSummary,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';
import { SATIRICAL_OR_RETAIL_BIO_RE, classifyWeb3Purity, isPureNonCryptoNgoEntity } from '@reson/tools';
import { isPersonalWalletOrTraderUrl } from '../agent-loop/follow-delta-funnel.js';

export const V21_LAUNCHPAD_PLACEHOLDER_BACKFILL_KEY = 'v21_launchpad_placeholder_ai_backfill_r1';
export const DEFAULT_PLACEHOLDER_BACKFILL_MAX_PER_BOOT = 40;
export const PLACEHOLDER_BACKFILL_PRIORITY = 90;

export const LAUNCHPAD_PLACEHOLDER_ONE_LINER_RE =
  /(?:保留第\s*1\s*层停放观察[（(]0\s*AI[）)]|聪明钱共振不足|被核心信源实时新关注，待深度核验|单点关注留档潜伏种子库)/i;

const HARD_GARBAGE_RE = /买号换皮诈骗|高仿钓鱼|诈骗高危|rug\s*pull|phishing|scam|空号个人账号/i;

export interface LaunchpadPlaceholderBackfillOptions {
  nowIso?: string;
  maxPerBoot?: number;
}

export interface LaunchpadPlaceholderBackfillSummary {
  key: string;
  scanned: number;
  eligible: number;
  enqueued_count: number;
  enqueued_handles: string[];
  skipped_personal_or_garbage: number;
  skipped_dedup: number;
  capped_remaining: number;
}

export function backfillPlaceholderLaunchpadsOnce(
  intelDb: DatabaseSync,
  opts: LaunchpadPlaceholderBackfillOptions = {},
): LaunchpadPlaceholderBackfillSummary {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const maxPerBoot = Math.max(1, Math.min(200, Math.floor(opts.maxPerBoot ?? DEFAULT_PLACEHOLDER_BACKFILL_MAX_PER_BOOT)));
  const summary: LaunchpadPlaceholderBackfillSummary = {
    key: V21_LAUNCHPAD_PLACEHOLDER_BACKFILL_KEY,
    scanned: 0,
    eligible: 0,
    enqueued_count: 0,
    enqueued_handles: [],
    skipped_personal_or_garbage: 0,
    skipped_dedup: 0,
    capped_remaining: 0,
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
           ${sel('grade')} AS grade, ${sel('sector_narrative')} AS sector_narrative,
           ${sel('mechanism_type')} AS mechanism_type, ${sel('sub_narrative')} AS sub_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('risk_note_en')} AS risk_note_en,
           ${sel('pool_reason_zh')} AS pool_reason_zh, ${sel('website_url')} AS website_url,
           ${sel('sybil_status')} AS sybil_status,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('first_seen_at')} AS first_seen_at, ${sel('created_at')} AS created_at
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) = 'observation'
      AND UPPER(COALESCE(grade, '')) != 'REJECT'
    ORDER BY COALESCE(NULLIF(first_seen_at, ''), created_at) DESC,
             MAX(COALESCE(current_followers, 0), COALESCE(first_seen_followers, 0)) DESC
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;

  let hasExistingTaskStmt: ReturnType<DatabaseSync['prepare']>;
  let insertTaskStmt: ReturnType<DatabaseSync['prepare']>;
  try {
    hasExistingTaskStmt = intelDb.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = LOWER(?)
        AND assigned_role = 'analyst'
        AND (status IN ('queued', 'running') OR created_by = ?)
      LIMIT 1
    `);
    insertTaskStmt = intelDb.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, 'launchpad_placeholder_ai_backfill', 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)
    `);
  } catch {
    return summary;
  }

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean || isMajorInfraOrChainHandle(clean)) continue;

    const oneZh = String(r.one_liner_zh || '');
    if (!LAUNCHPAD_PLACEHOLDER_ONE_LINER_RE.test(oneZh) && !isZeroAiPlaceholderSummary(oneZh)) continue;

    const oneEn = String(r.one_liner_en || '');
    const riskZh = String(r.risk_note_zh || '');
    const riskEn = String(r.risk_note_en || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const disp = String(r.display_name || '');
    const rawSector = String(r.sector_narrative || '');
    const website = String(r.website_url || '').trim();
    const sybil = String(r.sybil_status || '').trim().toLowerCase();

    if (
      sybil === 'suspected_farm' ||
      HARD_GARBAGE_RE.test(`${reasonZh} ${riskZh}`) ||
      isNonProtocolEntityKind(r.entity_kind as string | null) ||
      normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null) === 0 ||
      isPersonalWalletOrTraderUrl(website, clean) ||
      isThirdPartyLaunchpadHostUrl(clean, website) ||
      isPersonalOrNonPlayableAccount({
        handle: clean, display_name: disp, sector_narrative: rawSector,
        one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh, risk_note_en: riskEn,
      }) ||
      SATIRICAL_OR_RETAIL_BIO_RE.test(`${oneZh} ${oneEn}`) ||
      classifyWeb3Purity({ handle: clean, displayName: disp, recentText: `${oneZh} ${oneEn} ${website}` }).web3Purity === 0 ||
      isPureNonCryptoNgoEntity({ handle: clean, displayName: disp, oneLinerZh: oneZh, oneLinerEn: oneEn, websiteUrl: website }).isPureNgo
    ) {
      summary.skipped_personal_or_garbage += 1;
      continue;
    }

    const sector = classifyProjectSector({
      handle: clean, display_name: disp, website_url: website,
      sector_narrative: rawSector, mechanism_type: String(r.mechanism_type || ''),
      sub_narrative: String(r.sub_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn,
      risk_note_zh: riskZh, risk_note_en: riskEn,
    });
    const isLaunchpad =
      sector === 'meme_launchpad' ||
      isMemeLaunchpadCandidate({ handle: clean, displayName: disp, website, sector_narrative: rawSector, one_liner_zh: oneZh, one_liner_en: oneEn, risk_note_zh: riskZh }) ||
      isLaunchpadNamingHandleOrWebsite(clean, website);
    if (!isLaunchpad) continue;

    summary.eligible += 1;

    const dup = hasExistingTaskStmt.get(handle, V21_LAUNCHPAD_PLACEHOLDER_BACKFILL_KEY) as { id?: string } | undefined;
    if (dup?.id) {
      summary.skipped_dedup += 1;
      continue;
    }

    if (summary.enqueued_count >= maxPerBoot) {
      summary.capped_remaining += 1;
      continue;
    }

    const taskId = `task_pb_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    insertTaskStmt.run(
      taskId,
      handle,
      String(r.chain_slug || '').trim().toLowerCase(),
      PLACEHOLDER_BACKFILL_PRIORITY,
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({
        source_type: V21_LAUNCHPAD_PLACEHOLDER_BACKFILL_KEY,
        launchpad_fast_lane: true,
        reason: 'placeholder_0ai_backfill',
      }),
      V21_LAUNCHPAD_PLACEHOLDER_BACKFILL_KEY,
      nowIso,
    );
    summary.enqueued_count += 1;
    summary.enqueued_handles.push(handle);
  }

  return summary;
}
