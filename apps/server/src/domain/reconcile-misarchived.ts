/**
 * Reson V2.1 — One-shot Safe Reconciler for Misarchived & Stale-Zombie Projects (`<= 400L`).
 * 1. Clears stale `zombie_flagged_at` on active pools (`observation`, `featured`, `tracked`).
 * 2. Rescues misarchived crypto/prediction/perp projects back to `observation` + idempotent analyst task,
 *    using ONLY objective raw fields (bio/description, website_url, display_name, handle) + strict scout gates,
 *    capped by `maxRescue` (default 100).
 * 3. Purges pure Web2 personal/celebrity accounts from `archived` to `dropped` + `REJECT`.
 * Defaults to `apply: false` (dry-run, zero DB writes).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { WEB3_EVIDENCE_RE } from '@reson/brain-runtime';
import { AGENT_STEP_BUDGETS } from '@reson/core';

const MISARCHIVED_NON_CRYPTO_REASON_RE =
  /泛科技|个人账号|个人号|非加密|纯\s*Web2|无\s*Web3|误归档|non[-_\s]?crypto|personal\s+account/i;
const LIVE_TOKEN_STATUSES = new Set(['live', 'launched', 'post_tge', 'tge_done']);

const DEFAULT_MAX_RESCUE = 100;
const TOP_RESCUES_LIMIT = 15;
const MAX_RESCUE_FOLLOWERS = 50_000;
const NON_PROJECT_WEBSITE_DOMAINS = new Set([
  'x.com', 'twitter.com', 't.me', 'telegram.me', 'discord.gg', 'discord.com', 'linkedin.com',
  'github.com', 'substack.com', 'youtube.com', 'youtu.be', 'medium.com', 'linktr.ee',
  'instagram.com', 'tiktok.com', 'facebook.com', 'threads.net', 'ycombinator.com', 'apple.com',
  'meta.com', 'openai.com', 'anthropic.com', 'google.com', 'microsoft.com', 'amazon.com',
  'nvidia.com', 'wikipedia.org', 'notion.site', 'beehiiv.com', 'cal.com', 'calendly.com',
  'warpcast.com', 'farcaster.xyz', 't.co', 'bit.ly',
]);

export interface ReconcileActiveZombieItem {
  handle: string; pool_tier: string; previous_zombie_flagged_at: string;
}

export interface ReconcileRescuedItem {
  handle: string; reason: string; pure_web3_scouts: number; backing_score: number;
  current_followers: number; website_url: string; web3_text_hit: boolean; enqueued_task_id: string | null;
}

export interface ReconcileTopRescueItem {
  handle: string; pure_web3_scouts: number; website_url: string; reason: string;
}

export interface ReconcileDroppedItem {
  handle: string; previous_reason_zh: string; pure_web3_scouts: number; backing_score: number;
}

export interface ReconcileMisarchivedResult {
  dryRun: boolean; applied: boolean; maxRescue: number;
  activeZombieCleared: ReconcileActiveZombieItem[];
  rescuedToObservation: ReconcileRescuedItem[];
  top_rescues: ReconcileTopRescueItem[];
  droppedWeb2Personal: ReconcileDroppedItem[];
  counts: {
    active_zombie_cleared: number; rescued_to_observation: number; rescue_candidates_total: number;
    rescue_applied_count: number; rescue_capped_skipped_count: number;
    dropped_web2_personal: number; enqueued_analyst_tasks: number;
  };
}

interface ArchivedCandidateRow {
  handle: string; display_name: string; chain_slug: string; health_status: string;
  token_status: string; sector_narrative: string; pool_reason_zh: string; pool_reason_en: string;
  website_url: string; profile_json: string; endorsement_summary_json: string; current_followers: number;
}

interface RankedRescueCandidate {
  row: ArchivedCandidateRow; reason: string; pureWeb3Scouts: number; backingScore: number;
  currentFollowers: number; rawWeb3TextHit: boolean; websiteUrl: string;
}

function getTableColumns(db: DatabaseSync, table: string): Set<string> {
  try {
    return new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return new Set();
  }
}

function extractProfileFields(raw: string): { bio: string; website: string } {
  if (!raw) return { bio: '', website: '' };
  try {
    const p = JSON.parse(raw) as { bio?: string; description?: string; website?: string; website_url?: string };
    return {
      bio: [p.bio, p.description].filter(Boolean).join(' '),
      website: String(p.website || p.website_url || '').trim(),
    };
  } catch {
    return { bio: '', website: '' };
  }
}

function isExcludedWebsite(host: string, pathname: string): boolean {
  if ((host === 'pump.fun' || host.endsWith('.pump.fun')) && /^\/u(?:\/|$)/i.test(pathname)) return true;
  for (const domain of NON_PROJECT_WEBSITE_DOMAINS) {
    if (host === domain || host.endsWith(`.${domain}`)) return true;
  }
  return false;
}

function extractIndependentProjectWebsite(...rawUrls: string[]): string | null {
  for (const raw of rawUrls) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) continue;
    try {
      const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host) || isExcludedWebsite(host, parsed.pathname)) continue;
      return trimmed;
    } catch { /* ignore malformed URL */ }
  }
  return null;
}

function extractBackingScore(raw: string): number {
  if (!raw) return 0;
  try {
    const parsed = JSON.parse(raw) as { backing_score?: number; backing_quality?: { backing_score?: number } };
    const direct = Number(parsed.backing_score ?? parsed.backing_quality?.backing_score ?? 0);
    return Number.isFinite(direct) ? direct : 0;
  } catch {
    return 0;
  }
}

function countPureWeb3Endorsements(db: DatabaseSync, handle: string, smartCols: Set<string>): number {
  try {
    const purityWhere = smartCols.has('web3_purity') ? `AND COALESCE(s.web3_purity, 1) != 0` : '';
    const hygieneWhere = smartCols.has('hygiene_tier') ? `AND LOWER(COALESCE(s.hygiene_tier, '')) != 'watery'` : '';
    const row = db.prepare(`
      SELECT COUNT(DISTINCT LOWER(e.entity_handle)) AS cnt
      FROM endorsement_edges e
      LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
      WHERE LOWER(e.target_handle) = LOWER(?)
        AND LOWER(e.entity_handle) != LOWER(?)
        ${purityWhere}
        ${hygieneWhere}
    `).get(handle, handle) as { cnt?: number } | undefined;
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

function enqueueAnalystReconcileTaskIdempotent(
  db: DatabaseSync,
  handle: string,
  chainSlug: string,
  reason: string,
  nowIso: string,
): string | null {
  try {
    const existing = db.prepare(`
      SELECT id FROM agent_tasks
      WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
      LIMIT 1
    `).get(handle) as { id?: string } | undefined;
    if (existing?.id) return existing.id;

    const taskId = `task_rec_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
    db.prepare(`
      INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, chain_slug, priority, status,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, 'reconcile_misarchived_research', 'analyst', ?, ?, 75, 'queued', ?, ?, ?, 'reconcile_misarchived', ?)
    `).run(
      taskId,
      handle,
      chainSlug || 'unannounced',
      Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify({ handle, reason, high_weight: true }),
      nowIso,
    );
    return taskId;
  } catch {
    return null;
  }
}

export function reconcileMisarchivedProjects(
  intelDb: DatabaseSync,
  opts: { apply?: boolean; nowMs?: number; maxRescue?: number } = {},
): ReconcileMisarchivedResult {
  const apply = opts.apply === true;
  const maxRescue =
    typeof opts.maxRescue === 'number' && Number.isFinite(opts.maxRescue)
      ? Math.max(0, Math.floor(opts.maxRescue))
      : DEFAULT_MAX_RESCUE;
  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString();
  const projCols = getTableColumns(intelDb, 'projects');
  const smartCols = getTableColumns(intelDb, 'smart_accounts');

  // 1. Active pools with stale zombie_flagged_at
  const activeZombieCleared: ReconcileActiveZombieItem[] = [];
  if (projCols.has('zombie_flagged_at')) {
    const rows = intelDb.prepare(`
      SELECT handle, COALESCE(pool_tier, '') AS pool_tier, COALESCE(zombie_flagged_at, '') AS zombie_flagged_at
      FROM projects
      WHERE LOWER(COALESCE(pool_tier, '')) IN ('observation', 'featured', 'tracked')
        AND TRIM(COALESCE(zombie_flagged_at, '')) != ''
      ORDER BY LOWER(handle) ASC
    `).all() as Array<{ handle: string; pool_tier: string; zombie_flagged_at: string }>;
    for (const r of rows) {
      activeZombieCleared.push({
        handle: r.handle,
        pool_tier: r.pool_tier,
        previous_zombie_flagged_at: r.zombie_flagged_at,
      });
    }
    if (apply && activeZombieCleared.length > 0) {
      intelDb.prepare(`
        UPDATE projects
        SET zombie_flagged_at = '', updated_at = ?
        WHERE LOWER(COALESCE(pool_tier, '')) IN ('observation', 'featured', 'tracked')
          AND TRIM(COALESCE(zombie_flagged_at, '')) != ''
      `).run(nowIso);
    }
  }

  // 2 & 3. Archived rows with generic-tech / personal / non-crypto / misarchived reasons
  const col = (name: string, fallback = "''") => (projCols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const archivedRows = intelDb.prepare(`
    SELECT handle,
           ${col('display_name')} AS display_name,
           ${col('chain_slug', "'unannounced'")} AS chain_slug,
           ${col('health_status', "'healthy'")} AS health_status,
           ${col('token_status')} AS token_status,
           ${col('sector_narrative')} AS sector_narrative,
           ${col('pool_reason_zh')} AS pool_reason_zh,
           ${col('pool_reason_en')} AS pool_reason_en,
           ${col('website_url')} AS website_url,
           ${col('profile_json')} AS profile_json,
           ${col('endorsement_summary_json')} AS endorsement_summary_json,
           ${col('current_followers', '0')} AS current_followers
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) = 'archived'
    ORDER BY LOWER(handle) ASC
  `).all() as unknown as ArchivedCandidateRow[];

  const rescueCandidates: RankedRescueCandidate[] = [];
  const droppedWeb2Personal: ReconcileDroppedItem[] = [];

  for (const row of archivedRows) {
    const health = String(row.health_status || 'healthy').trim().toLowerCase();
    const tokenStatus = String(row.token_status || '').trim().toLowerCase();
    if (health === 'confirmed_gone' || LIVE_TOKEN_STATUSES.has(tokenStatus)) continue;

    const reasonText = `${row.pool_reason_zh || ''} ${row.pool_reason_en || ''}`.trim();
    const isTargetReason =
      row.sector_narrative === 'non_crypto_or_personal' || MISARCHIVED_NON_CRYPTO_REASON_RE.test(reasonText);
    if (!isTargetReason) continue;

    // Strictly objective raw fields only: never inspect AI/template fields (one_liner_*, why_worth_*, sector_narrative)
    const profileFields = extractProfileFields(row.profile_json);
    const effectiveWebsite = String(row.website_url || profileFields.website || '').trim();
    const rawCorpus = [profileFields.bio, row.website_url, profileFields.website, row.display_name, row.handle]
      .filter(Boolean)
      .join('\n');
    const rawWeb3TextHit = WEB3_EVIDENCE_RE.test(rawCorpus);
    const pureWeb3Scouts = countPureWeb3Endorsements(intelDb, row.handle, smartCols);
    const backingScore = extractBackingScore(row.endorsement_summary_json);
    const currentFollowers = Number(row.current_followers || 0);
    const independentWebsite = extractIndependentProjectWebsite(row.website_url, profileFields.website);
    const underFollowerCap = currentFollowers < MAX_RESCUE_FOLLOWERS;
    const hitCondA = underFollowerCap && rawWeb3TextHit && pureWeb3Scouts >= 2;
    const hitCondB = underFollowerCap && Boolean(independentWebsite) && pureWeb3Scouts >= 10;

    if (hitCondA || hitCondB) {
      const reason = hitCondA
        ? `raw_web3_text+scouts(${pureWeb3Scouts})`
        : `project_website+scouts(${pureWeb3Scouts})`;
      rescueCandidates.push({
        row, reason, pureWeb3Scouts, backingScore, currentFollowers, rawWeb3TextHit,
        websiteUrl: independentWebsite || effectiveWebsite,
      });
    } else {
      if (apply) {
        const setParts = [`pool_tier = 'dropped'`, `grade = 'REJECT'`, `updated_at = ?`];
        const params: Array<string | number> = [nowIso];
        if (projCols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
        if (projCols.has('pool_reason_zh')) {
          setParts.push(`pool_reason_zh = ?`);
          params.push('存量出清：纯 Web2 个人/名人或非加密账号，移出归档并淘汰');
        }
        if (projCols.has('pool_reason_en')) {
          setParts.push(`pool_reason_en = ?`);
          params.push('Purged non-crypto Web2 personal/celebrity account to dropped/REJECT');
        }
        params.push(row.handle);
        intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE handle = ?`).run(...params);
      }
      droppedWeb2Personal.push({
        handle: row.handle,
        previous_reason_zh: row.pool_reason_zh || '',
        pure_web3_scouts: pureWeb3Scouts,
        backing_score: backingScore,
      });
    }
  }

  rescueCandidates.sort((a, b) =>
    (Number(b.rawWeb3TextHit) - Number(a.rawWeb3TextHit)) ||
    (b.pureWeb3Scouts - a.pureWeb3Scouts) ||
    (a.currentFollowers - b.currentFollowers) ||
    a.row.handle.toLowerCase().localeCompare(b.row.handle.toLowerCase()),
  );

  const selectedRescues = rescueCandidates.slice(0, maxRescue);
  const rescueCappedSkippedCount = rescueCandidates.length - selectedRescues.length;
  const rescuedToObservation: ReconcileRescuedItem[] = [];
  let enqueuedCount = 0;

  for (const cand of selectedRescues) {
    let taskId: string | null = null;
    if (apply) {
      const setParts = [`pool_tier = 'observation'`, `updated_at = ?`];
      const params: Array<string | number> = [nowIso];
      if (projCols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
      if (projCols.has('cooldown_until')) setParts.push(`cooldown_until = ''`);
      if (projCols.has('pool_level')) setParts.push(`pool_level = 1`);
      if (projCols.has('pool_sub_tag')) setParts.push(`pool_sub_tag = 'obs_step_3d'`);
      if (projCols.has('last_x_polled_at')) setParts.push(`last_x_polled_at = ''`);
      if (projCols.has('pool_reason_zh')) {
        setParts.push(`pool_reason_zh = ?`);
        params.push('存量误归档纠偏：命中客观原始加密证据与聪明钱背书，重回观察池待首抓重研');
      }
      if (projCols.has('pool_reason_en')) {
        setParts.push(`pool_reason_en = ?`);
        params.push('Reconciled misarchived crypto project back to observation for re-research');
      }
      params.push(cand.row.handle);
      intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE handle = ?`).run(...params);
      taskId = enqueueAnalystReconcileTaskIdempotent(intelDb, cand.row.handle, cand.row.chain_slug, cand.reason, nowIso);
      if (taskId) enqueuedCount += 1;
    }
    rescuedToObservation.push({
      handle: cand.row.handle,
      reason: cand.reason,
      pure_web3_scouts: cand.pureWeb3Scouts,
      backing_score: cand.backingScore,
      current_followers: cand.currentFollowers,
      website_url: cand.websiteUrl,
      web3_text_hit: cand.rawWeb3TextHit,
      enqueued_task_id: taskId,
    });
  }

  const topRescues: ReconcileTopRescueItem[] = rescuedToObservation
    .slice(0, TOP_RESCUES_LIMIT)
    .map(({ handle, pure_web3_scouts, website_url, reason }) => ({ handle, pure_web3_scouts, website_url, reason }));

  return {
    dryRun: !apply,
    applied: apply,
    maxRescue,
    activeZombieCleared,
    rescuedToObservation,
    top_rescues: topRescues,
    droppedWeb2Personal,
    counts: {
      active_zombie_cleared: activeZombieCleared.length,
      rescued_to_observation: rescuedToObservation.length,
      rescue_candidates_total: rescueCandidates.length,
      rescue_applied_count: apply ? rescuedToObservation.length : 0,
      rescue_capped_skipped_count: rescueCappedSkippedCount,
      dropped_web2_personal: droppedWeb2Personal.length,
      enqueued_analyst_tasks: enqueuedCount,
    },
  };
}
