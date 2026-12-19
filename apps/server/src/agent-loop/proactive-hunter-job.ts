/**
 * Wave 7 Phase B — Proactive Hunter Job (HTTP-free, 0 paid API calls).
 * 1. Follow-Delta Hunter (`endorsement_edges` live_delta + `scoreFollowDeltaCandidate`)
 * 2. Founder Bio 1-Hop Cascade (`smart_accounts` + `project_team_members` bios)
 * 3. Grade-B / Observation Action-Window Wakeup (`raw_events` -> `agent_goals: grade_b_wake`)
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, HARD_INFRA_HANDLES, extractHandleString } from '@reson/core';
import { AgentGoalRepository, ProjectTransitionRepository, WatchMandatesRepository, initIntelAgentLoopSchema } from '@reson/db';
import {
  detectGradeBWakeupTrigger,
  extractFounderCascadeHandles,
  isHighProfileMajorEventBypass,
  scoreFollowDeltaCandidate,
  type FollowDeltaEndorser,
} from '@reson/tools';
import { checkCatcherNoiseGate, loadCatcherNoiseGateContext } from './catcher-noise-gate.js';
import { checkPreEnqueueHardRules, countDistinctSmartResonance, isGateActiveForDb } from '../scheduler/analyst-task-gate.js';
import { runDomainResonanceHunterOnce, runScoutDiscourseHunterOnce } from './scout-discourse-hunter.js';
import { scanStakeoutAutoRevealWakeups } from './stakeout-hypothesis-seeder.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export interface ProactiveHunterOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  maxNewTasks?: number;
}

export interface ProactiveHunterSummary {
  followDeltaDiscovered: string[];
  founderCascadeDiscovered: string[];
  gradeBWakeScheduled: string[];
  discourseResonanceDiscovered: string[];
  discourseHypothesesUpserted: number;
  mandateTriggers: number;
  tasksEnqueued: number;
  goalsScheduled: number;
}

function parseRawText(payloadJson: string): string {
  try {
    const obj = JSON.parse(payloadJson || '{}') as Record<string, unknown>;
    const direct = String(obj.text ?? obj.tweet_text ?? obj.summary ?? obj.body ?? '').trim();
    if (direct) return direct;
    const wrapped = String(obj.wrapped_text ?? '').trim();
    return wrapped ? wrapped.replace(/<\/?untrusted_external_data[^>]*>/gi, ' ').replace(/\s+/g, ' ').trim() : '';
  } catch {
    return '';
  }
}

function insertObservationProject(
  intelDb: DatabaseSync,
  handle: string,
  score: number,
  followers: number | null,
  firstDiscoverer: string,
  zh: string,
  en: string,
  nowIso: string,
): void {
  intelDb
    .prepare(
      `INSERT OR IGNORE INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind,
        one_liner_zh, one_liner_en, signal_score, first_seen_at,
        first_seen_followers, current_followers, first_discoverer,
        version, created_at, updated_at
      ) VALUES (?, ?, 'observation', 'PENDING', 'new_project', ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    )
    .run(handle, handle, zh, en, score, nowIso, followers, followers, firstDiscoverer, nowIso, nowIso);
}

function enqueueDedupAnalystTask(
  intelDb: DatabaseSync,
  handle: string,
  taskType: string,
  priority: number,
  payload: Record<string, unknown>,
  nowIso: string,
): boolean {
  const nowMs = Date.parse(nowIso) || Date.now();
  if (!checkPreEnqueueHardRules(intelDb, { targetHandle: handle, taskType, payload, nowMs }).allow) {
    return false;
  }
  const existing = intelDb
    .prepare(`SELECT 1 FROM agent_tasks WHERE LOWER(target_handle) = LOWER(?) AND task_type = ? AND status IN ('queued', 'running') LIMIT 1`)
    .get(handle, taskType);
  if (existing) return false;

  const id = `task_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, chain_slug, priority, status, max_steps, timeout_ms, payload_json, created_by, created_at)
       VALUES (?, ?, 'analyst', ?, '', ?, 'queued', 8, ?, ?, 'proactive_hunter', ?)`,
    )
    .run(id, taskType, handle, priority, AGENT_STEP_BUDGETS.analyst_deep.timeoutMs, JSON.stringify(payload), nowIso);
  return true;
}

export async function runProactiveHunterOnce(opts: ProactiveHunterOptions): Promise<ProactiveHunterSummary> {
  const nowMs = opts.nowFn ? opts.nowFn() : Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const maxNewTasks = Math.max(1, Math.min(50, opts.maxNewTasks ?? 12));
  const { intelDb } = opts;

  const summary: ProactiveHunterSummary = {
    followDeltaDiscovered: [],
    founderCascadeDiscovered: [],
    gradeBWakeScheduled: [],
    discourseResonanceDiscovered: [],
    discourseHypothesesUpserted: 0,
    mandateTriggers: 0,
    tasksEnqueued: 0,
    goalsScheduled: 0,
  };

  try { initIntelAgentLoopSchema(intelDb); } catch { /* ignore minimal fixture */ }
  const mandateRepo = new WatchMandatesRepository(intelDb);
  const matchAndTriggerMandates = (candidate: { handle: string; parentHandle?: string; text?: string }): string[] => {
    try {
      const hits = mandateRepo.matchActiveMandatesForCandidate({ ...candidate, nowIso });
      for (const h of hits) {
        mandateRepo.recordTrigger(h.id, nowIso);
        summary.mandateTriggers += 1;
      }
      return hits.map((h) => h.id);
    } catch {
      return [];
    }
  };

  const existingRows = intelDb.prepare('SELECT LOWER(handle) AS h, COALESCE(pool_tier, \'observation\') AS pool_tier FROM projects').all() as Array<{ h: string; pool_tier: string }>;
  const existingProjects = new Set<string>(existingRows.map((r) => r.h));
  const parkedProjects = new Set<string>(existingRows.filter((r) => r.pool_tier.toLowerCase() === 'parked').map((r) => r.h));
  const transitionRepo = new ProjectTransitionRepository(intelDb);
  const noiseGate = loadCatcherNoiseGateContext(intelDb);

  const since48h = new Date(nowMs - 48 * 3600_000).toISOString();
  const recentRawMap = new Map<string, string>();
  const rawRows = intelDb
    .prepare(`SELECT LOWER(project_handle) AS h, payload_json FROM raw_events WHERE received_at >= ? AND project_handle != '' ORDER BY received_at DESC LIMIT 400`)
    .all(since48h) as Array<{ h: string; payload_json: string }>;
  for (const r of rawRows) {
    if (!recentRawMap.has(r.h)) {
      const txt = parseRawText(r.payload_json);
      if (txt) recentRawMap.set(r.h, txt);
    }
  }

  // 1. Follow-Delta Hunter
  const since7d = new Date(nowMs - 7 * 86_400_000).toISOString();
  const edgeRows = intelDb
    .prepare(
      `SELECT LOWER(e.target_handle) AS target_handle, LOWER(e.entity_handle) AS entity_handle,
              e.target_followers_at_seen, COALESCE(s.tier, 'B') AS tier,
              COALESCE(s.entity_type, 'community_hunter') AS entity_type, COALESCE(s.role, 'scout') AS role
       FROM endorsement_edges e
       LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
       WHERE e.discovery_mode = 'live_delta' AND e.last_seen_at >= ?
         AND (s.status IS NULL OR s.status IN ('active', 'probation'))
       ORDER BY e.last_seen_at DESC LIMIT 1500`,
    )
    .all(since7d) as Array<{
    target_handle: string;
    entity_handle: string;
    target_followers_at_seen: number | null;
    tier: string;
    entity_type: string;
    role: string;
  }>;

  const grouped = new Map<string, { followers?: number; endorsers: FollowDeltaEndorser[]; firstDiscoverer: string }>();
  for (const r of edgeRows) {
    const target = extractHandleString(r.target_handle);
    if (!target || HARD_INFRA_HANDLES.has(target)) continue;
    const entry = grouped.get(target) ?? { endorsers: [], firstDiscoverer: r.entity_handle };
    if (r.target_followers_at_seen !== null && r.target_followers_at_seen !== undefined) {
      entry.followers = entry.followers === undefined ? Number(r.target_followers_at_seen) : Math.min(entry.followers, Number(r.target_followers_at_seen));
    }
    entry.endorsers.push({ handle: r.entity_handle, tier: r.tier, entityType: r.entity_type, isPioneer: r.role === 'core_hunter' || r.entity_type === 'pioneer' });
    grouped.set(target, entry);
  }

  const liveGate = isGateActiveForDb(intelDb);
  const scoredCandidates = [];
  for (const [handle, info] of grouped.entries()) {
    const recentText = recentRawMap.get(handle) || '';
    if (checkCatcherNoiseGate(noiseGate, { handle, text: recentText, followers: info.followers }).suppress) continue;
    if (liveGate && info.endorsers.length < 2 && countDistinctSmartResonance(intelDb, handle) < 2) continue;
    const isParkedSeed = parkedProjects.has(handle);
    if (existingProjects.has(handle) && !isParkedSeed && !isHighProfileMajorEventBypass(recentText, info.followers ?? 0, { handle })) continue;
    const scored = scoreFollowDeltaCandidate({ handle, followers: info.followers, recentTweetText: recentText, endorsers: info.endorsers, newFollowCount: info.endorsers.length });
    if (scored.shouldInvestigate) scoredCandidates.push({ handle, info, scored, isParkedSeed });
  }
  scoredCandidates.sort((a, b) => b.scored.score - a.scored.score);

  for (const { handle, info, scored, isParkedSeed } of scoredCandidates) {
    if (summary.tasksEnqueued >= maxNewTasks) break;
    if (isParkedSeed) {
      intelDb.prepare(`UPDATE projects SET pool_tier = 'observation', signal_score = MAX(COALESCE(signal_score,0), ?), updated_at = ? WHERE LOWER(handle) = LOWER(?)`).run(scored.score, nowIso, handle);
      parkedProjects.delete(handle);
      try {
        transitionRepo.record({
          projectHandle: handle, transitionType: 'pool_promotion', fromValue: 'parked', toValue: 'observation',
          reasonZh: '潜伏种子获得新增跨圈关注共振，自动唤醒进入观察池', reasonEn: 'Parked seed woke to observation on fresh multi-circle follow resonance.',
          actor: 'proactive_hunter', createdAt: nowIso,
        });
      } catch { /* minimal legacy schema */ }
    } else if (!existingProjects.has(handle)) {
      insertObservationProject(
        intelDb, handle, scored.score, info.followers ?? null, info.firstDiscoverer,
        `@${handle} 早期多圈层关注信号，待深度研判。`,
        `Early multi-circle attention detected for @${handle}; pending analyst review.`, nowIso,
      );
      existingProjects.add(handle);
    }
    const mandateIds = matchAndTriggerMandates({ handle, text: recentRawMap.get(handle) || '' });
    const priority = mandateIds.length > 0 ? 95 : Math.min(90, 45 + Math.round(scored.score / 2));
    if (enqueueDedupAnalystTask(intelDb, handle, 'proactive_follow_delta_research', priority, { score: scored.score, reasons: scored.reasons, endorser_count: info.endorsers.length, matched_mandates: mandateIds }, nowIso)) {
      summary.tasksEnqueued += 1;
      summary.followDeltaDiscovered.push(handle);
    }
  }

  // 2. Founder Bio 1-Hop Cascade (disabled in live mode unless AI_BIO_CASCADE_ENABLED=1)
  await yieldToEventLoop();
  if (summary.tasksEnqueued < maxNewTasks && (!liveGate || opts.env?.AI_BIO_CASCADE_ENABLED === '1')) {
    const rejectedHandles = new Set<string>(
      (intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE status = 'rejected'`).all() as Array<{ h: string }>).map((r) => r.h),
    );
    const personalKolHandles = new Set<string>([
      ...(intelDb.prepare(`SELECT LOWER(handle) AS h FROM smart_accounts WHERE entity_type IN ('community_hunter','founder_builder','vc_fund')`).all() as Array<{ h: string }>).map((r) => r.h),
      ...(intelDb.prepare(`SELECT LOWER(person_handle) AS h FROM project_team_members`).all() as Array<{ h: string }>).map((r) => r.h),
    ]);
    const bioSources: Array<{ selfHandle: string; bio: string }> = [
      ...(intelDb.prepare(`SELECT handle AS selfHandle, bio FROM smart_accounts WHERE status = 'active' AND bio LIKE '%@%' LIMIT 400`).all() as Array<{ selfHandle: string; bio: string }>),
      ...(intelDb.prepare(`SELECT person_handle AS selfHandle, bio FROM project_team_members WHERE bio LIKE '%@%' LIMIT 300`).all() as Array<{ selfHandle: string; bio: string }>),
    ];

    for (const src of bioSources) {
      if (summary.tasksEnqueued >= maxNewTasks) break;
      for (const candidate of extractFounderCascadeHandles(src.bio, src.selfHandle)) {
        if (summary.tasksEnqueued >= maxNewTasks) break;
        const clean = extractHandleString(candidate);
        if (!clean || HARD_INFRA_HANDLES.has(clean) || existingProjects.has(clean) || rejectedHandles.has(clean) || personalKolHandles.has(clean) || checkCatcherNoiseGate(noiseGate, { handle: clean, text: src.bio }).suppress) continue;
        insertObservationProject(
          intelDb, clean, 55, null, src.selfHandle,
          `@${clean} 关联核心建设者简介提及，待深度核验。`,
          `Protocol @${clean} surfaced via builder bio cascade; pending verification.`, nowIso,
        );
        existingProjects.add(clean);
        const mandateIds = matchAndTriggerMandates({ handle: clean, parentHandle: src.selfHandle, text: src.bio });
        const priority = mandateIds.length > 0 ? 95 : 70;
        if (enqueueDedupAnalystTask(intelDb, clean, 'founder_cascade_research', priority, { source_builder: src.selfHandle, matched_mandates: mandateIds }, nowIso)) {
          summary.tasksEnqueued += 1;
          summary.founderCascadeDiscovered.push(clean);
        }
      }
    }
  }

  // 3. Grade-B / Observation Action-Window Wakeup (disabled in live mode unless AI_GRADE_B_WAKE_ENABLED=1)
  await yieldToEventLoop();
  if (!liveGate || opts.env?.AI_GRADE_B_WAKE_ENABLED === '1') {
    const since24h = new Date(nowMs - 24 * 3600_000).toISOString();
    const dayKey = nowIso.slice(0, 10);
    const goalRepo = new AgentGoalRepository(intelDb);
    const wakeRows = intelDb
      .prepare(
        `SELECT LOWER(r.project_handle) AS handle, r.external_id, r.payload_json
         FROM raw_events r INNER JOIN projects p ON LOWER(p.handle) = LOWER(r.project_handle)
         WHERE r.received_at >= ? AND p.grade IN ('B', 'PENDING') AND p.pool_tier IN ('observation', 'parked', 'featured', 'tracked')
         ORDER BY r.received_at DESC LIMIT 300`,
      )
      .all(since24h) as Array<{ handle: string; external_id: string; payload_json: string }>;

    const seenWake = new Set<string>();
    for (const row of wakeRows) {
      if (seenWake.has(row.handle)) continue;
      const text = parseRawText(row.payload_json);
      const trigger = detectGradeBWakeupTrigger(text);
      if (!trigger.wake) continue;
      seenWake.add(row.handle);

      const { created } = goalRepo.scheduleGoal({
        dedupKey: `grade_b_wake:${row.handle}:${dayKey}`,
        goalType: 'grade_b_wake',
        targetHandle: row.handle,
        targetRefId: row.external_id,
        priority: 85,
        scheduledFor: nowIso,
        payload: { matchedReason: trigger.matchedReason, excerpt: text.slice(0, 200) },
        createdBy: 'proactive_hunter',
        nowIso,
      });
      if (created) {
        summary.goalsScheduled += 1;
        summary.gradeBWakeScheduled.push(row.handle);
      }
    }
  }

  // 4. L3 Scout Discourse Resonance Hunter (+ Domain-Only Resonance for projects without @handle)
  await yieldToEventLoop();
  const remainingSlots = Math.max(0, maxNewTasks - summary.tasksEnqueued);
  const discourse = runScoutDiscourseHunterOnce({
    intelDb,
    nowMs,
    maxNewTasks: Math.max(1, remainingSlots || 5),
  });
  summary.discourseHypothesesUpserted = discourse.hypothesesUpserted;
  summary.discourseResonanceDiscovered = discourse.discoveredHandles;
  summary.mandateTriggers += discourse.mandateTriggers;
  summary.tasksEnqueued += discourse.tasksEnqueued;

  const domainSlots = Math.max(1, Math.min(6, maxNewTasks - summary.tasksEnqueued || 3));
  try {
    const domainRes = await runDomainResonanceHunterOnce({
      intelDb,
      fetchFn: opts.fetchFn,
      nowMs,
      maxNewTasks: domainSlots,
      enableWebsiteProbe: Boolean(opts.fetchFn) || String(process.env.NODE_ENV || '').trim().toLowerCase() !== 'test',
    });
    summary.tasksEnqueued += domainRes.tasksEnqueued;
    for (const h of domainRes.discoveredHandles) {
      if (!summary.discourseResonanceDiscovered.includes(h)) {
        summary.discourseResonanceDiscovered.push(h);
      }
    }
  } catch { /* isolate domain resonance errors from proactive hunter */ }

  // 5. Wave 13 Underwater Stakeout Auto-Reveal Wakeup (disabled in live mode unless AI_STAKEOUT_WAKE_ENABLED=1)
  await yieldToEventLoop();
  if (!liveGate || opts.env?.AI_STAKEOUT_WAKE_ENABLED === '1') {
    const stakeoutWake = scanStakeoutAutoRevealWakeups(intelDb, nowMs, 8);
    summary.tasksEnqueued += stakeoutWake.tasksEnqueued;
    for (const h of stakeoutWake.wokenHandles) {
      if (!summary.gradeBWakeScheduled.includes(h)) summary.gradeBWakeScheduled.push(h);
    }
  }

  return summary;
}
