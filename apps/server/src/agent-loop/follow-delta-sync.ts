/**
 * Wave 8/13 Route 1 — Zero-Key Smart Account Follow-Delta Sync + M1 Signal Stratification.
 * - Integrates `classifyScoutQuality` + `computeDiscoverySignalTier` (`L1_resonance`/`L2_watch_seed`/`L3_low_signal`)
 * - Escalates existing `observation` projects to priority 92 analyst task + `project_state_transitions` when reaching `L1_resonance`
 * - Immediately aborts tick on 429/rate-limit without advancing remaining accounts' `last_scanned_at`
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString, redactSecrets } from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import { recordSmartAccountScanOutcome, selectFollowDeltaAccounts } from './smart-money-lifecycle.js';
import { checkCatcherNoiseGate, loadCatcherNoiseGateContext } from './catcher-noise-gate.js';
import { countDistinctSmartResonance, evaluateBackgroundAnalystGate } from '../scheduler/analyst-task-gate.js';
import { isFxNotFoundError, recordFxOutageOrHeal } from '../scheduler/fx-outage-alert.js';
import { reviveArchivedOnCommunitySignal } from '../scheduler/lifecycle-revive.js';
import { tryResurrectZeroAiProjectOnHighResonance } from '../scheduler/zero-ai-resurrection.js';
import { evaluateTargetCrossCircleResonance } from './follow-delta-resonance.js';
import { evaluateFollowDeltaAdmission, evaluateFollowTargetHardRules, isStrongNewLaunchpadFastPass, resolveScoutWatcherQualityFromRow } from './follow-delta-funnel.js';
import { getSharedXFetcher, fetchProfileViaVxTwitter, classifyScoutQuality, sanitizeProjectWebsiteUrl, type XUserProfile } from '@reson/tools';
import { recordDiscoveryCorroboration, recordDiscoveryObservation } from '../domain/v3-audit-ledger.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface FollowDeltaSyncOptions {
  intelDb: DatabaseSync;
  appDb?: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxAccounts?: number;
  minGapMs?: number;
  followLimit?: number;
}

export interface FollowDeltaSyncSummary {
  accountsPolled: number;
  baselinedAccounts: number;
  liveDeltasRecorded: number;
  discoveredProjects: string[];
  escalatedProjects: string[];
  tasksEnqueued: number;
  gatedSkipped: number;
  rateLimited: boolean;
  errors: string[];
}

interface SourceNoiseEntry {
  noiseRatio: number;
  sampleCount: number;
}

function parseFollowingHead(rawJson: string): string[] {
  try {
    const arr = JSON.parse(rawJson || '[]') as unknown;
    if (!Array.isArray(arr)) return [];
    return arr.map((item) => extractHandleString(item)).filter((h): h is string => Boolean(h));
  } catch {
    return [];
  }
}

function loadSourceNoiseMap(intelDb: DatabaseSync, scopedHandles: string[]): Map<string, SourceNoiseEntry> {
  const map = new Map<string, SourceNoiseEntry>();
  const handles = Array.from(new Set(scopedHandles.map((h) => h.trim().toLowerCase()).filter(Boolean)));
  if (handles.length === 0) return map;
  try {
    const placeholders = handles.map(() => '?').join(',');
    const rows = intelDb
      .prepare(`SELECT LOWER(handle) AS h, noise_ratio, sample_count FROM compounding_source_scores WHERE LOWER(handle) IN (${placeholders})`)
      .all(...handles) as Array<{ h?: string; noise_ratio?: number; sample_count?: number }>;
    for (const r of rows) {
      if (!r.h) continue;
      map.set(r.h, { noiseRatio: Number(r.noise_ratio || 0), sampleCount: Number(r.sample_count || 0) });
    }
  } catch {
    /* minimal test schema without compounding_source_scores */
  }
  return map;
}

function enqueueFollowDeltaTask(
  intelDb: DatabaseSync,
  handle: string,
  scoutHandle: string,
  user: XUserProfile,
  nowIso: string,
  priorityOverride: number,
  taskType = 'follow_delta_live_discovery',
  signalLayer = 'L2_watch_seed',
  admissionMeta?: { track: string; scoutQualityScore: number },
): boolean {
  const existing = intelDb
    .prepare(
      `SELECT id, priority FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       LIMIT 1`,
    )
    .get(handle) as { id?: string; priority?: number } | undefined;
  const priority = priorityOverride;
  if (existing?.id) {
    if (priority > Number(existing.priority || 0)) {
      intelDb.prepare(`UPDATE agent_tasks SET priority = ? WHERE id = ? AND status = 'queued'`).run(priority, existing.id);
    }
    return false;
  }

  const payload = {
    source_type: 'live_delta', scout_handle: scoutHandle, signal_layer: signalLayer,
    admission_track: admissionMeta?.track || 'multi_resonance',
    scout_quality_score: admissionMeta?.scoutQualityScore ?? 0,
    elite_single_follow: admissionMeta?.track === 'elite_single',
    launchpad_fast_lane: admissionMeta?.track === 'launchpad_fast_lane',
    display_name: user.name || '', followers: user.followers, bio: user.bio.slice(0, 260), website: user.website,
  };
  if (!evaluateBackgroundAnalystGate(intelDb, { targetHandle: handle, taskType, payload }).allow) {
    return false;
  }

  const taskId = `task_fd_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, status, priority,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, ?, 'analyst', ?, 'queued', ?, ?, ?, ?, 'follow_delta_sync', ?)`,
    )
    .run(taskId, taskType, handle, priority, Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps), AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(payload), nowIso);
  return true;
}

export async function runSmartFollowDeltaSyncOnce(
  opts: FollowDeltaSyncOptions,
): Promise<FollowDeltaSyncSummary> {
  const env = opts.env ?? process.env;
  const nowFn = opts.nowFn ?? (() => Date.now());
  const nowMs = nowFn();
  const nowIso = new Date(nowMs).toISOString();
  const maxAccounts = Math.max(1, Math.min(50, opts.maxAccounts ?? 20));
  const minGapMs = Math.max(0, opts.minGapMs ?? 800);
  const followLimit = Math.max(10, Math.min(100, opts.followLimit ?? 50));

  const summary: FollowDeltaSyncSummary = {
    accountsPolled: 0, baselinedAccounts: 0, liveDeltasRecorded: 0,
    discoveredProjects: [], escalatedProjects: [], tasksEnqueued: 0,
    gatedSkipped: 0, rateLimited: false, errors: [],
  };

  const accounts = selectFollowDeltaAccounts(opts.intelDb, maxAccounts, nowMs);
  if (accounts.length === 0) return summary;

  const scopedAccountHandles = accounts.map((a) => extractHandleString(a.handle)).filter((h): h is string => Boolean(h));
  const noiseMap = loadSourceNoiseMap(opts.intelDb, scopedAccountHandles);
  const noiseGate = loadCatcherNoiseGateContext(opts.intelDb);
  const transitionRepo = new ProjectTransitionRepository(opts.intelDb);
  const xFetcher = getSharedXFetcher({
    env,
    twitterApiIoKey: '',
    minGapMs,
    timeoutMs: 10_000,
    fetchFn: opts.fetchFn,
    nowFn,
  });

  const upsertEdgeStmt = opts.intelDb.prepare(
    `INSERT INTO endorsement_edges (
      entity_handle, target_handle, discovery_mode, source, source_type,
      cluster_tag, target_followers_at_seen, endorse_weight, first_seen_at, last_seen_at
    ) VALUES (?, ?, ?, 'following_sync', 'twitter_follow', ?, ?, ?, ?, ?)
    ON CONFLICT(entity_handle, target_handle) DO UPDATE SET
      last_seen_at = excluded.last_seen_at,
      endorse_weight = MAX(endorsement_edges.endorse_weight, excluded.endorse_weight)`,
  );
  const existsProjStmt = opts.intelDb.prepare(
    `SELECT handle, pool_tier, COALESCE(signal_layer, '') AS signal_layer, first_seen_followers, current_followers, COALESCE(first_seen_at, '') AS first_seen_at FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`,
  );
  const updateFollowerPulseStmt = opts.intelDb.prepare(
    `UPDATE projects
     SET current_followers = MAX(COALESCE(current_followers, 0), ?),
         first_seen_followers = CASE WHEN COALESCE(first_seen_followers, 0) <= 0 THEN ? ELSE first_seen_followers END,
         followers_24h_delta = CASE WHEN ? = 1 THEN ? ELSE followers_24h_delta END,
         followers_24h_pct = CASE WHEN ? = 1 THEN ? ELSE followers_24h_pct END,
         updated_at = ?
     WHERE LOWER(handle) = LOWER(?)`,
  );
  const insertProjStmt = opts.intelDb.prepare(
    `INSERT OR IGNORE INTO projects (
      handle, display_name, avatar_url, pool_tier, grade, opportunity_kind, signal_layer, signal_score,
      one_liner_zh, one_liner_en, website_url, first_seen_followers, current_followers, first_discoverer,
      first_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const updateAcctHeadStmt = opts.intelDb.prepare(
    `UPDATE smart_accounts SET following_head_json = ?, last_scanned_at = ?, updated_at = ? WHERE handle = ?`,
  );
  let insertSnapshotStmt: ReturnType<DatabaseSync['prepare']> | null = null;
  try {
    insertSnapshotStmt = opts.intelDb.prepare(
      `INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
  } catch { /* minimal test schema without follower_snapshots */ }

  let fxAttempted = 0, fxSucceeded = 0, fxNotFoundCount = 0, lastFxError = '';
  for (const account of accounts) {
    const scoutHandle = extractHandleString(account.handle);
    if (!scoutHandle) continue;

    const scoutNoise = noiseMap.get(scoutHandle);
    const scoutQuality = classifyScoutQuality({
      tier: account.tier,
      entityType: account.entity_type,
      pinnedImmune: Number(account.pinned_immune || 0) === 1,
      noiseRatio: scoutNoise?.noiseRatio ?? 0,
      sampleCount: scoutNoise?.sampleCount ?? 0,
      followingCount: Number(account.following_count || 0),
    });
    const weightedEndorse = Math.round(Number(account.weight || 1) * scoutQuality.weightMultiplier * 100) / 100;

    const res = await xFetcher.fetchFollowing(scoutHandle, followLimit);
    fxAttempted += 1;
    if (!res.ok) {
      const errText = `${res.error_code || ''} ${res.error || ''}`;
      const isFx404 = isFxNotFoundError(res.error_code, res.error);
      if (isFx404) fxNotFoundCount += 1;
      lastFxError = errText.slice(0, 160);
      if (/429|rate_limit/i.test(errText)) { summary.rateLimited = true; break; }
      summary.errors.push(redactSecrets(`follow_delta:${scoutHandle}:${errText}`).slice(0, 160));
      let vxConfirmedNotFound = false;
      if (isFx404) {
        const vx = await fetchProfileViaVxTwitter(scoutHandle, opts.fetchFn, 8_000);
        vxConfirmedNotFound = !vx.ok && vx.notFound;
      }
      recordSmartAccountScanOutcome(opts.intelDb, account.handle, false, isFx404 && !vxConfirmedNotFound ? 'vx_alive_fx_false_404' : errText, nowIso, 'last_scanned_at', { vxConfirmedNotFound: isFx404 ? vxConfirmedNotFound : undefined });
      continue;
    }

    fxSucceeded += 1;
    summary.accountsPolled += 1;
    const users = res.data.users || [];
    const prevList = parseFollowingHead(account.following_head_json);
    const prevSet = new Set(prevList);

    if (prevSet.size === 0) {
      for (let bIdx = 0; bIdx < users.length; bIdx += 1) {
        const u = users[bIdx]!;
        if (!u.handle || u.handle === scoutHandle) continue;
        upsertEdgeStmt.run(
          scoutHandle, u.handle, 'baseline_sync', account.cluster_tag || '',
          u.followers || 0, weightedEndorse, nowIso, nowIso,
        );
        if ((bIdx + 1) % 15 === 0) await yieldToEventLoop();
      }
      const nextHead = users.map((u) => u.handle).filter(Boolean).slice(0, 60);
      updateAcctHeadStmt.run(JSON.stringify(nextHead), nowIso, nowIso, account.handle);
      recordSmartAccountScanOutcome(opts.intelDb, account.handle, true, '', nowIso);
      summary.baselinedAccounts += 1;
      await yieldToEventLoop();
      continue;
    }

    const scoutWatcherQuality = resolveScoutWatcherQualityFromRow({ ...account, noise_ratio: scoutNoise?.noiseRatio ?? 0, sample_count: scoutNoise?.sampleCount ?? 0 });

    let processedDeltaIdx = 0;
    for (const u of users) {
      if (!u.handle || u.handle === scoutHandle || prevSet.has(u.handle)) continue;
      processedDeltaIdx += 1;
      if (processedDeltaIdx % 8 === 0) await yieldToEventLoop();

      // Step 1: 100% baseline persistence (0-Token) — endorsement_edges + follower_snapshots
      upsertEdgeStmt.run(
        scoutHandle, u.handle, 'live_delta', account.cluster_tag || '',
        u.followers || 0, weightedEndorse, nowIso, nowIso,
      );
      if (insertSnapshotStmt && Number(u.followers || 0) > 0) {
        try {
          insertSnapshotStmt.run(u.handle, Math.floor(Number(u.followers)), Math.floor(Number(u.following || 0)), Math.floor(Number(u.tweetsCount || 0)), nowIso);
        } catch { /* ignore snapshot insert error */ }
      }
      summary.liveDeltasRecorded += 1;
      try { recordDiscoveryObservation(opts.intelDb, { projectHandle: u.handle, hunterHandle: scoutHandle, observedAt: nowIso, nowMs }); } catch { /* minimal schema */ }

      if (HARD_INFRA_HANDLES.has(u.handle)) {
        summary.gatedSkipped += 1;
        continue;
      }
      if (checkCatcherNoiseGate(noiseGate, { handle: u.handle, text: u.bio || '', followers: u.followers }).suppress) {
        summary.gatedSkipped += 1;
        continue;
      }

      const existing = existsProjStmt.get(u.handle) as {
        handle?: string; pool_tier?: string; signal_layer?: string;
        first_seen_followers?: number | null; current_followers?: number | null; first_seen_at?: string;
      } | undefined;
      if (existing?.handle && Number(u.followers || 0) > 0) {
        const liveFol = Math.floor(Number(u.followers));
        const prevFirst = Number(existing.first_seen_followers || 0);
        const prevCurr = Number(existing.current_followers || 0);
        const baseFol = prevFirst > 0 ? prevFirst : liveFol;
        const firstSeenMs = existing.first_seen_at ? Date.parse(existing.first_seen_at) : NaN;
        const within48h = Number.isFinite(firstSeenMs) && nowMs - firstSeenMs <= 48 * 3_600_000;
        const delta24h = Math.max(0, liveFol - baseFol);
        const pct24h = baseFol > 0 ? Math.round((delta24h / baseFol) * 1000) / 10 : 0;
        if (liveFol > prevCurr || prevFirst <= 0 || within48h) {
          updateFollowerPulseStmt.run(liveFol, liveFol, within48h ? 1 : 0, delta24h, within48h ? 1 : 0, pct24h, nowIso, existing.handle);
        }
      }
      // Channel B (0-Token): Smart-money follow revives archived/wild project back to observation
      if (existing?.handle && ['archived', 'wild'].includes(String(existing.pool_tier || '').toLowerCase()) && scoutWatcherQuality.web3Purity > 0) {
        const rev = reviveArchivedOnCommunitySignal(opts.intelDb, existing.handle, { source: 'smart_follow', actorHandle: scoutHandle, nowMs });
        if (rev.revived) existing.pool_tier = 'observation';
      }
      // 0-AI Cleanup High-Resonance Resurrection: revive unanalyzed 0-AI dropped stubs once strong resonance arrives
      if (existing?.handle && String(existing.pool_tier || '').toLowerCase() === 'dropped' && scoutWatcherQuality.web3Purity > 0) {
        const zr = tryResurrectZeroAiProjectOnHighResonance(opts.intelDb, existing.handle, {
          appDb: opts.appDb,
          nowMs,
          actor: 'follow_delta_sync',
          triggerScoutHandle: scoutHandle,
          extraMeta: { displayName: u.name, bio: u.bio, website: u.website, followers: u.followers },
        });
        if (zr.resurrected) {
          existing.pool_tier = 'observation';
          summary.escalatedProjects.push(u.handle);
          if (zr.taskEnqueued) summary.tasksEnqueued += 1;
          continue;
        }
      }

      const cleanWebsite = sanitizeProjectWebsiteUrl(u.website || '');
      const resEval = evaluateTargetCrossCircleResonance(opts.intelDb, u.handle, { followers: u.followers, bio: u.bio, website: cleanWebsite }, noiseMap, nowMs);
      const resonanceCnt = countDistinctSmartResonance(opts.intelDb, u.handle, nowMs);
      if (resonanceCnt >= 2) { try { recordDiscoveryCorroboration(opts.intelDb, u.handle, scoutHandle, nowIso, nowMs); } catch { /* minimal schema */ } }
      // Step 2: Mandatory 0-Token Hard-Rule Filter + Dual-Track / Launchpad Fast-Lane Admission
      const hardRule = evaluateFollowTargetHardRules(opts.intelDb, {
        handle: u.handle, displayName: u.name, bio: u.bio, website: u.website,
        followers: u.followers, hasProfileMetadata: true, validResonanceCount: resonanceCnt,
        nowMs, checkProjectCooldown: true, checkQueueDedup: false,
      });
      if (!hardRule.allow) { summary.gatedSkipped += 1; continue; }
      const launchpadFastPass = isStrongNewLaunchpadFastPass({
        scoutQuality: scoutWatcherQuality, handle: u.handle, displayName: u.name,
        bio: u.bio, website: u.website, followers: u.followers, accountCreatedAt: u.createdAt, nowMs,
      });
      const admission = evaluateFollowDeltaAdmission({
        resonanceCount: resonanceCnt, scoutQuality: scoutWatcherQuality,
        rawResonancePriority: resEval.effectivePriority,
        isL1Resonance: resEval.effectiveSignalLayer === 'L1_resonance', launchpadFastPass,
      });

      const admissionMeta = { track: admission.track, scoutQualityScore: scoutWatcherQuality.qualityScore };
      if (!existing?.handle) {
        const effectivePoolTier = admission.admitted ? 'observation' : 'parked';
        const effectiveLayer = admission.admitted ? resEval.effectiveSignalLayer : 'L3_low_signal';
        const ins = insertProjStmt.run(
          u.handle, u.name || u.handle, u.avatarUrl || '', effectivePoolTier, effectiveLayer, resEval.crossCircle.resonanceScore,
          effectivePoolTier === 'parked'
            ? `@${u.handle} 单点关注留档潜伏种子库，等待跨圈共振唤醒。`
            : `@${u.handle} 被核心信源实时新关注，待深度核验。`,
          effectivePoolTier === 'parked'
            ? `@${u.handle} retained in parked seed vault awaiting cross-circle resonance.`
            : `@${u.handle} newly followed by vetted smart accounts; pending analyst review.`,
          cleanWebsite, u.followers || 0, u.followers || 0, scoutHandle, nowIso, nowIso, nowIso,
        );
        if (Number(ins.changes || 0) > 0) {
          summary.discoveredProjects.push(u.handle);
          if (admission.admitted && enqueueFollowDeltaTask(opts.intelDb, u.handle, scoutHandle, u, nowIso, admission.priority, 'follow_delta_live_discovery', effectiveLayer, admissionMeta)) {
            summary.tasksEnqueued += 1;
          }
        }
      } else if (String(existing.pool_tier || '').toLowerCase() === 'parked') {
        if (admission.admitted) {
          opts.intelDb.prepare(`UPDATE projects SET pool_tier = 'observation', signal_layer = ?, signal_score = MAX(COALESCE(signal_score,0), ?), updated_at = ? WHERE LOWER(handle) = LOWER(?)`)
            .run(resEval.effectiveSignalLayer, resEval.crossCircle.resonanceScore, nowIso, u.handle);
          if (enqueueFollowDeltaTask(opts.intelDb, u.handle, scoutHandle, u, nowIso, admission.priority, 'follow_delta_parked_wakeup', resEval.effectiveSignalLayer, admissionMeta)) {
            summary.tasksEnqueued += 1;
          }
          summary.escalatedProjects.push(u.handle);
          try {
            transitionRepo.record({
              projectHandle: u.handle, transitionType: 'pool_promotion', fromValue: 'parked', toValue: 'observation',
              reasonZh: resEval.summaryZh, reasonEn: resEval.summaryEn, actor: 'follow_delta_sync', createdAt: nowIso,
            });
          } catch { /* minimal legacy schema */ }
        }
      } else if (String(existing.pool_tier || '').toLowerCase() === 'observation') {
        const prevLayer = String(existing.signal_layer || '');
        if (admission.admitted && (resEval.effectiveSignalLayer === 'L1_resonance' || admission.track === 'launchpad_fast_lane')) {
          if (enqueueFollowDeltaTask(opts.intelDb, u.handle, scoutHandle, u, nowIso, admission.priority, 'follow_delta_l1_escalation', resEval.effectiveSignalLayer, admissionMeta)) {
            summary.tasksEnqueued += 1;
          }
          if (prevLayer !== 'L1_resonance') {
            summary.escalatedProjects.push(u.handle);
            try {
              transitionRepo.record({
                projectHandle: u.handle, transitionType: 'verdict_change', fromValue: prevLayer || 'L2_watch_seed', toValue: 'L1_resonance',
                reasonZh: resEval.summaryZh, reasonEn: resEval.summaryEn, actor: 'follow_delta_sync', createdAt: nowIso,
              });
            } catch { /* ignore minimal legacy schema */ }
          }
        }
      }
    }

    const mergedHead: string[] = [];
    const seenHead = new Set<string>();
    for (const h of [...users.map((u) => u.handle), ...prevList]) {
      if (!h || seenHead.has(h)) continue;
      seenHead.add(h);
      mergedHead.push(h);
      if (mergedHead.length >= 80) break;
    }
    updateAcctHeadStmt.run(JSON.stringify(mergedHead), nowIso, nowIso, account.handle);
    recordSmartAccountScanOutcome(opts.intelDb, account.handle, true, '', nowIso);
  }

  if (fxAttempted > 0) {
    try {
      recordFxOutageOrHeal(opts.intelDb, { sourceJob: 'smart_follow_delta_sync', attempted: fxAttempted, succeeded: fxSucceeded, fxNotFoundCount, sampleError: lastFxError, nowIso });
    } catch { /* ignore minimal test schema */ }
  }
  return summary;
}
