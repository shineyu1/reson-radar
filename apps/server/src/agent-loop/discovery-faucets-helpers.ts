/**
 * Wave 8+V2.1 Route 2 Helpers (`discovery-faucets-helpers.ts`, `<= 330L`).
 * Extracted from `discovery-faucets.ts` so every server module stays strictly `<= 400` lines.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, isDisabledSmartAccountHandle } from '@reson/core';
import { classifyScoutNoiseRisk, classifyWeb3Purity, sanitizeProjectWebsiteUrl } from '@reson/tools';
import { evaluateBackgroundAnalystGate, isGateActiveForDb } from '../scheduler/analyst-task-gate.js';
import { lookupScoutWatcherQuality } from './follow-delta-funnel.js';
import {
  LAUNCHPAD_FAST_LANE_PRIORITY,
  LAUNCHPAD_FAST_LANE_TOP_HUNTERS_POOL,
  SCOUT_PINNED_TWEET_COOLDOWN_MS,
  computeLaunchpadFastLaneQuota,
  isStrongNewLaunchpadFastPass,
} from './launchpad-fast-lane.js';
import { isRadarAccountDueForLane, normalizeRadarTier } from './radar-tier-allocator.js';
import { ensurePod1SmartAccountSchema } from './smart-money-lifecycle.js';

export { SCOUT_PINNED_TWEET_COOLDOWN_MS };

export const SCOUT_DISCOVERY_DEFAULTS = Object.freeze({
  maxEnqueuesPerTick: 8,
  maxEnqueuesPerHour: 48,
  maxLowPriorityPerTick: 3,
  backpressureHighWatermark: 400,
  backpressureCriticalWatermark: 1500,
});

export const HIGH_SIGNAL_ACTION_TYPES = new Set(['direct_reply', 'quote_endorse', 'pure_retweet']);

export interface PendingScoutCandidate {
  handle: string; discoverer: string; tier: string; pinnedImmune: boolean;
  websiteUrl: string; tweetUrl: string; priority: number; isFastLane: boolean;
  isPinnedFastLane: boolean; resonanceCount: number; qualityScore: number;
  taskPayload: Record<string, unknown>;
}

export interface EvaluateScoutCandidateResult { candidate?: PendingScoutCandidate; bumped: boolean; gated: boolean; }

export function extractDomain(rawUrl: string): string {
  try {
    const u = new URL(rawUrl.trim());
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.hostname.toLowerCase().replace(/^www\./, '') : '';
  } catch {
    return '';
  }
}

export function parseIsoOrFallback(raw: string | undefined, fallbackIso: string): string {
  if (!raw) return fallbackIso;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallbackIso;
}

export function computeScoutDiscoveryPriority(p: {
  tier: string;
  pinnedImmune?: boolean;
  actionType?: string;
}): number {
  const isSTier = String(p.tier || '').toUpperCase() === 'S';
  const basePriority = p.pinnedImmune ? (isSTier ? 82 : 76) : (isSTier ? 76 : 66);
  const actionBoost = p.actionType && HIGH_SIGNAL_ACTION_TYPES.has(p.actionType) ? 8 : 0;
  return Math.min(95, basePriority + actionBoost);
}

export function bumpQueuedAnalystTaskPriority(
  intelDb: DatabaseSync,
  handle: string,
  newPriority: number,
): boolean {
  const existingTask = intelDb
    .prepare(
      `SELECT id, status, priority FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, priority DESC
       LIMIT 1`,
    )
    .get(handle) as { id: string; status: string; priority: number } | undefined;
  if (!existingTask) return false;
  if (existingTask.status === 'queued' && newPriority > Number(existingTask.priority || 0)) {
    const res = intelDb
      .prepare(`UPDATE agent_tasks SET priority = ? WHERE id = ? AND status = 'queued' AND priority < ?`)
      .run(newPriority, existingTask.id, newPriority);
    return Number(res.changes || 0) > 0;
  }
  return false;
}

export function resolveIntConfig(
  explicit: number | undefined,
  envVal: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof explicit === 'number' && Number.isFinite(explicit)) {
    return Math.max(min, Math.min(max, Math.floor(explicit)));
  }
  if (envVal !== undefined && String(envVal).trim() !== '') {
    const parsed = Number(envVal);
    if (Number.isFinite(parsed)) {
      return Math.max(min, Math.min(max, Math.floor(parsed)));
    }
  }
  return fallback;
}

export function evaluateScoutCandidate(
  intelDb: DatabaseSync,
  p: {
    handle: string; discoverer: string; tier: string; pinnedImmune: boolean; websiteUrl: string; tweetUrl: string;
    tweetText?: string; promoScore: number; actionType?: string; relevanceScore?: number; hasProjectContext: boolean;
    nowMs: number; enforceGateInTest?: boolean;
  },
): EvaluateScoutCandidateResult {
  const scoutQuality = lookupScoutWatcherQuality(intelDb, p.discoverer);
  const isLaunchpadFastLane = isStrongNewLaunchpadFastPass({
    scoutQuality, handle: p.handle, website: p.websiteUrl, text: p.tweetText, intelDb, nowMs: p.nowMs,
  });
  const basePriority = computeScoutDiscoveryPriority({
    tier: p.tier, pinnedImmune: p.pinnedImmune, actionType: p.actionType,
  });
  const priority = isLaunchpadFastLane ? Math.max(basePriority, LAUNCHPAD_FAST_LANE_PRIORITY) : basePriority;

  const dup = intelDb
    .prepare(
      `SELECT id, status, priority FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       ORDER BY CASE status WHEN 'running' THEN 0 ELSE 1 END, priority DESC
       LIMIT 1`,
    )
    .get(p.handle) as { id: string; status: string; priority: number } | undefined;
  if (dup) {
    if (dup.status === 'queued' && priority > Number(dup.priority || 0)) {
      const res = intelDb
        .prepare(`UPDATE agent_tasks SET priority = ? WHERE id = ? AND status = 'queued' AND priority < ?`)
        .run(priority, dup.id, priority);
      return { bumped: Number(res.changes || 0) > 0, gated: false };
    }
    return { bumped: false, gated: false };
  }

  const mentionedDomain = p.websiteUrl ? extractDomain(p.websiteUrl) : '';
  const isTrustedHunter = Boolean(scoutQuality?.isTrustedHunter);
  const isHighSignalAction = Boolean(p.actionType && HIGH_SIGNAL_ACTION_TYPES.has(p.actionType));
  // V3 Constitution: `pinned_immune=1` NEVER grants solo fast-lane; strictly requires `signal_role='trusted_hunter'`
  const isPinnedFastLane = isLaunchpadFastLane || (isTrustedHunter && (p.hasProjectContext || isHighSignalAction || Boolean(mentionedDomain)));
  const taskPayload: Record<string, unknown> = {
    discoverer: p.discoverer, scout_tier: p.tier, pinned_immune: p.pinnedImmune, trusted_hunter: isTrustedHunter,
    tweet_url: p.tweetUrl, website_url: p.websiteUrl,
    ...(p.tweetText ? { text: p.tweetText.slice(0, 280) } : {}),
    ...(mentionedDomain ? { mentioned_domain: mentionedDomain } : {}),
    promo_score: p.promoScore, action_type: p.actionType || 'body_mention',
    relevance_score: p.relevanceScore ?? 60,
    ...(isPinnedFastLane ? { high_weight: true } : {}),
    ...(isLaunchpadFastLane ? { launchpad_fast_lane: true } : {}),
  };

  const gateActive = isGateActiveForDb(intelDb, Boolean(p.enforceGateInTest));
  const gate = evaluateBackgroundAnalystGate(intelDb, {
    targetHandle: p.handle, taskType: 'scout_tweet_discovery',
    payload: taskPayload, nowMs: p.nowMs, enforceInTest: p.enforceGateInTest,
  });
  if (!gate.allow) return { bumped: false, gated: true };

  const isFastLane = isTrustedHunter || priority >= 75 || gate.highWeight;
  if (gateActive && !isFastLane) {
    if (p.promoScore >= 70) return { bumped: false, gated: true };
    if ((p.relevanceScore ?? 60) < 55 && !isHighSignalAction && !mentionedDomain) {
      return { bumped: false, gated: true };
    }
  }

  const qualityScore =
    priority * 10 + Math.min(5, gate.resonanceCount) * 40 + (isPinnedFastLane ? 80 : 0) +
    (mentionedDomain ? 25 : 0) + Math.round((p.relevanceScore ?? 60) * 0.5) - Math.round(p.promoScore * 0.6);

  return {
    bumped: false,
    gated: false,
    candidate: {
      handle: p.handle, discoverer: p.discoverer, tier: p.tier, pinnedImmune: p.pinnedImmune,
      websiteUrl: p.websiteUrl, tweetUrl: p.tweetUrl, priority, isFastLane, isPinnedFastLane,
      resonanceCount: gate.resonanceCount, qualityScore, taskPayload,
    },
  };
}

export function persistAndEnqueueScoutCandidate(
  intelDb: DatabaseSync,
  existing: Set<string>,
  cand: PendingScoutCandidate,
  nowIso: string,
): void {
  intelDb
    .prepare(`UPDATE projects SET pool_tier = 'observation', updated_at = ? WHERE LOWER(handle) = LOWER(?) AND pool_tier = 'parked'`)
    .run(nowIso, cand.handle);
  intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, one_liner_zh, one_liner_en,
        website_url, best_tweet_url, signal_score, first_seen_at, first_discoverer, version, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(
      cand.handle, cand.handle,
      `@${cand.handle} 近期被活跃生态信源提及，待进一步核验。`,
      `@${cand.handle} surfaced in active ecosystem feed; pending verification.`,
      sanitizeProjectWebsiteUrl(cand.websiteUrl), cand.tweetUrl,
      cand.tier === 'S' || cand.pinnedImmune ? 68 : 55, nowIso, cand.discoverer, nowIso, nowIso,
    );
  existing.add(cand.handle);

  const id = `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, 'scout_tweet_discovery', 'analyst', ?, '', ?, 'queued', 4, ?, ?, 'discovery_faucets', ?)`,
    )
    .run(id, cand.handle, cand.priority, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(cand.taskPayload), nowIso);
}

export function selectScoutAccountsForScan(
  intelDb: DatabaseSync,
  maxAccounts: number,
  nowMs: number,
): Array<{ handle: string; tier: string; pinned_immune: number }> {
  ensurePod1SmartAccountSchema(intelDb);
  const pinnedTweetCooldownIso = new Date(nowMs - SCOUT_PINNED_TWEET_COOLDOWN_MS).toISOString();
  const pinnedQuota = maxAccounts <= 1 ? 1 : Math.min(5, Math.max(2, Math.floor(maxAccounts / 4)));
  const launchpadQuota = computeLaunchpadFastLaneQuota(maxAccounts);
  type ScoutSelectRow = {
    handle: string; tier: string; pinned_immune: number; radar_tier: string; last_tweet_scanned_at: string; bio: string;
    following_count?: number; role_axis?: string; entity_type?: string; hygiene_tier?: string;
    signal_role?: string; is_low_follower_early_finder?: number;
  };
  const accounts: Array<{ handle: string; tier: string; pinned_immune: number }> = [];
  const selectedHandles = new Set<string>();
  const acceptScout = (r: ScoutSelectRow, requireNonWatery = false): boolean => {
    if (selectedHandles.has(r.handle) || isDisabledSmartAccountHandle(r.handle)) return false;
    const rt = normalizeRadarTier(r.radar_tier);
    if (rt === 'vault_only') return false;
    if (rt && !isRadarAccountDueForLane(rt, r.last_tweet_scanned_at, 'tweet', nowMs, { signalRole: r.signal_role, isLowFollowerEarlyFinder: r.is_low_follower_early_finder })) return false;
    if (classifyWeb3Purity({ handle: r.handle, bio: r.bio }).web3Purity === 0) return false;
    if (requireNonWatery) {
      const nr = classifyScoutNoiseRisk({
        followingCount: r.following_count, roleAxis: r.role_axis, entityType: r.entity_type,
        pinnedImmune: Number(r.pinned_immune || 0) === 1, hygieneTier: r.hygiene_tier,
      });
      if (nr.isHighNoiseWatery) return false;
    }
    selectedHandles.add(r.handle);
    accounts.push({ handle: r.handle, tier: r.tier, pinned_immune: r.pinned_immune });
    return true;
  };

  if (launchpadQuota > 0) {
    try {
      const lpRows = intelDb
        .prepare(
          `SELECT * FROM (
             SELECT LOWER(handle) AS handle, tier, COALESCE(pinned_immune, 0) AS pinned_immune,
                    COALESCE(radar_tier, '') AS radar_tier, COALESCE(last_tweet_scanned_at, '') AS last_tweet_scanned_at,
                    COALESCE(bio, '') AS bio, COALESCE(following_count, 0) AS following_count,
                    COALESCE(role_axis, '') AS role_axis, COALESCE(entity_type, '') AS entity_type,
                    COALESCE(hygiene_tier, 'normal') AS hygiene_tier,
                    COALESCE(signal_role, 'standard') AS signal_role,
                    COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder,
                    COALESCE(watcher_quality_score, scout_power_score, weight, 0) AS q_score
             FROM smart_accounts
             WHERE (status = 'active' OR (status = 'probation' AND COALESCE(radar_tier, '') = 'elite_hunter'))
               AND COALESCE(web3_purity, 1) != 0 AND COALESCE(radar_tier, '') != 'vault_only'
               AND LOWER(COALESCE(play_tags_json, '')) LIKE '%launchpad_snipe%'
             ORDER BY COALESCE(pinned_immune, 0) DESC, q_score DESC, weight DESC
             LIMIT ?
           ) ORDER BY COALESCE(last_tweet_scanned_at, '') ASC, q_score DESC`,
        )
        .all(LAUNCHPAD_FAST_LANE_TOP_HUNTERS_POOL) as ScoutSelectRow[];
      let lpAdded = 0;
      for (const r of lpRows) {
        if (lpAdded >= launchpadQuota || accounts.length >= maxAccounts) break;
        if (acceptScout(r, true)) lpAdded += 1;
      }
    } catch { /* minimal schema without play_tags_json */ }
  }

  const pinnedAccounts = intelDb
    .prepare(
      `SELECT LOWER(handle) AS handle, tier, COALESCE(pinned_immune, 0) AS pinned_immune,
              COALESCE(radar_tier, '') AS radar_tier, COALESCE(last_tweet_scanned_at, '') AS last_tweet_scanned_at,
              COALESCE(bio, '') AS bio, COALESCE(signal_role, 'standard') AS signal_role,
              COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder
       FROM smart_accounts
       WHERE status = 'active' AND pinned_immune = 1 AND UPPER(tier) IN ('S', 'A')
         AND COALESCE(web3_purity, 1) != 0 AND COALESCE(radar_tier, '') != 'vault_only'
         AND entity_type IN ('community_hunter', 'launchpad_exchange', 'chain_official', 'sensor')
         AND (COALESCE(last_tweet_scanned_at, '') = '' OR last_tweet_scanned_at < ?)
       ORDER BY COALESCE(last_tweet_scanned_at, '') ASC, CASE UPPER(tier) WHEN 'S' THEN 0 ELSE 1 END, weight DESC
       LIMIT ?`,
    )
    .all(pinnedTweetCooldownIso, pinnedQuota * 2) as ScoutSelectRow[];

  let pinnedAdded = 0;
  for (const r of pinnedAccounts) {
    if (pinnedAdded >= pinnedQuota || accounts.length >= maxAccounts) break;
    if (acceptScout(r)) pinnedAdded += 1;
  }
  const remainingSlots = maxAccounts - accounts.length;
  if (remainingSlots > 0) {
    const generalAccounts = intelDb
      .prepare(
        `SELECT LOWER(handle) AS handle, tier, COALESCE(pinned_immune, 0) AS pinned_immune,
                COALESCE(radar_tier, '') AS radar_tier, COALESCE(last_tweet_scanned_at, '') AS last_tweet_scanned_at,
                COALESCE(bio, '') AS bio, COALESCE(signal_role, 'standard') AS signal_role,
                COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder
         FROM smart_accounts
         WHERE (status = 'active' OR (status = 'probation' AND COALESCE(radar_tier, '') = 'elite_hunter'))
           AND COALESCE(web3_purity, 1) != 0 AND COALESCE(radar_tier, '') != 'vault_only'
           AND (UPPER(tier) IN ('S', 'A') OR COALESCE(radar_tier, '') IN ('elite_hunter', 'vc_ecosystem', 'founder_builder', 'probation_kol'))
           AND entity_type IN ('community_hunter', 'launchpad_exchange', 'chain_official', 'sensor')
         ORDER BY COALESCE(last_tweet_scanned_at, '') ASC, CASE UPPER(tier) WHEN 'S' THEN 0 ELSE 1 END, weight DESC
         LIMIT ?`,
      )
      .all(Math.max(remainingSlots * 3, remainingSlots + accounts.length + 10)) as ScoutSelectRow[];
    for (const r of generalAccounts) {
      if (accounts.length >= maxAccounts) break;
      acceptScout(r);
    }
  }
  return accounts;
}

export function flushRankedScoutCandidates(
  intelDb: DatabaseSync,
  pendingByHandle: Map<string, PendingScoutCandidate>,
  existing: Set<string>,
  cfg: {
    nowMs: number; nowIso: string; enforceGateInTest?: boolean;
    maxLowPriorityPerTick: number; maxEnqueuesPerTick: number; maxEnqueuesPerHour: number;
    backpressureHighWatermark: number; backpressureCriticalWatermark: number; hasExplicitBackpressure: boolean;
  },
  summary: {
    backpressureLevel: 'none' | 'high' | 'critical';
    tasksGatedSkipped: number; tasksCapSkipped: number; tasksEnqueued: number; discovered: string[];
  },
): void {
  if (pendingByHandle.size === 0) return;
  const gateActive = isGateActiveForDb(intelDb, Boolean(cfg.enforceGateInTest));
  const backpressureActive = gateActive || cfg.hasExplicitBackpressure;
  const queuedScoutCount = Number(
    (intelDb.prepare(`SELECT COUNT(*) AS c FROM agent_tasks WHERE task_type = 'scout_tweet_discovery' AND assigned_role = 'analyst' AND status = 'queued'`).get() as { c?: number } | undefined)?.c || 0,
  );
  const hourAgoIso = new Date(cfg.nowMs - 3_600_000).toISOString();
  const enqueuedLastHour = Number(
    (intelDb.prepare(`SELECT COUNT(*) AS c FROM agent_tasks WHERE task_type = 'scout_tweet_discovery' AND created_by = 'discovery_faucets' AND julianday(created_at) >= julianday(?)`).get(hourAgoIso) as { c?: number } | undefined)?.c || 0,
  );

  const bp: 'none' | 'high' | 'critical' = !backpressureActive
    ? 'none'
    : queuedScoutCount >= cfg.backpressureCriticalWatermark
      ? 'critical'
      : queuedScoutCount >= cfg.backpressureHighWatermark ? 'high' : 'none';
  summary.backpressureLevel = bp;

  const effectiveHourlyCap = bp === 'critical' ? Math.max(4, Math.floor(cfg.maxEnqueuesPerHour * 0.25))
    : bp === 'high' ? Math.max(6, Math.floor(cfg.maxEnqueuesPerHour * 0.5)) : cfg.maxEnqueuesPerHour;
  const effectiveTickCap = bp === 'critical' ? Math.min(cfg.maxEnqueuesPerTick, 2)
    : bp === 'high' ? Math.min(cfg.maxEnqueuesPerTick, 4) : cfg.maxEnqueuesPerTick;

  let totalBudgetLeft = Math.min(effectiveTickCap, Math.max(0, effectiveHourlyCap - enqueuedLastHour));
  let lowPriorityBudgetLeft = bp === 'none' ? cfg.maxLowPriorityPerTick : 0;

  const rankedCandidates = Array.from(pendingByHandle.values()).sort(
    (a, b) => b.qualityScore - a.qualityScore || b.priority - a.priority || b.resonanceCount - a.resonanceCount,
  );

  for (const cand of rankedCandidates) {
    if (bp === 'critical' && !cand.isPinnedFastLane && cand.resonanceCount < 3) { summary.tasksGatedSkipped += 1; summary.tasksCapSkipped += 1; continue; }
    if (bp === 'high' && !cand.isPinnedFastLane && cand.priority < 82 && cand.resonanceCount < 3) { summary.tasksGatedSkipped += 1; summary.tasksCapSkipped += 1; continue; }
    if (totalBudgetLeft <= 0) { summary.tasksGatedSkipped += 1; summary.tasksCapSkipped += 1; continue; }
    if (gateActive && !cand.isFastLane && lowPriorityBudgetLeft <= 0) { summary.tasksGatedSkipped += 1; summary.tasksCapSkipped += 1; continue; }
    persistAndEnqueueScoutCandidate(intelDb, existing, cand, cfg.nowIso);
    summary.tasksEnqueued += 1;
    summary.discovered.push(cand.handle);
    totalBudgetLeft -= 1;
    if (!cand.isFastLane) lowPriorityBudgetLeft = Math.max(0, lowPriorityBudgetLeft - 1);
  }
}
