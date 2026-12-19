/**
 * Unified Background Analyst AI Gate (`analyst-task-gate.ts`, <145 lines).
 * Enforces two clean rules on background AI research (zero daily cap):
 *   1. 7-day anti-reanalysis cooldown (prevents infinite re-analysis loops on B/REJECT handles)
 *      unless >= 3 brand-new smart endorsements arrived after the last completed analysis.
 *   2. Resonance >= 2 distinct smart accounts (`endorsement_edges` UNION `scout_mentions`)
 *      OR High-Weight Signal exception (FastLane confirmed event, L1/S-tier chain_official or
 *      launchpad_exchange endorsement, active WatchMandate, DeFiLlama TVL, TG alpha, manual `⌘K`).
 * Auto-bypassed in `NODE_ENV=test` / `:memory:` DBs unless `enforceInTest: true`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle, isMajorInfraOrChainHandle, isZeroAiPlaceholderSummary } from '@reson/core';
import { classifyScoutNoiseRisk, classifyWeb3Purity } from '@reson/tools';
import { evaluateFollowTargetHardRules, isStrongNewLaunchpadFastPass, lookupScoutWatcherQuality } from '../agent-loop/follow-delta-funnel.js';

const COOLDOWN_MS = 7 * 86_400_000;
const EDGE_WINDOW_MS = 21 * 86_400_000;
const MENTION_WINDOW_MS = 14 * 86_400_000;

const NON_WEB3_BIG_HANDLES = new Set([
  'huggingface', 'openai', 'anthropic', 'google', 'googleaistudio', 'apple', 'microsoft', 'stripe', 'wealthsimple',
  'buildcanada', 'jessebwatters', 'rokhanna', 'nytimes', 'wsj', 'bloomberg', 'forbes', 'techcrunch',
  'vercel', 'cloudflare', 'github', 'gitlab', 'nvidia', 'tesla', 'spacex', 'melindagates',
]);

const HIGH_WEIGHT_TASK_TYPES = new Set([
  'research_now', 'fast_event_deep_check', 'tg_signal_research',
  'defillama_new_protocol', 'official_anchor_backfill', 'roster_correction',
  'profile_template_self_heal', 'zero_ai_high_resonance_resurrection',
]);

const DISABLED_LIVE_TASK_TYPES = new Set([
  'spinoff_partner_extract', 'old_protocol_rewake', 'farcaster_dev_discovery', 'github_new_repo_discovery',
  'backfill_research', 'stakeout_reveal_wakeup', 'wake_grade_b_action',
]);

const COOLDOWN_EXEMPT_TASK_TYPES = new Set(['research_now', 'fast_event_deep_check', 'profile_template_self_heal', 'zero_ai_high_resonance_resurrection']);
const ELITE_SINGLE_FOLLOW_TASK_TYPES = new Set(['follow_delta_live_discovery', 'follow_delta_parked_wakeup']);

export interface AnalystGateDecision {
  allow: boolean;
  reason: string;
  resonanceCount: number;
  highWeight: boolean;
}

const fileBackedCache = new WeakMap<DatabaseSync, boolean>();

export function isGateActiveForDb(db: DatabaseSync, enforceInTest = false): boolean {
  if (enforceInTest) return true;
  if (String(process.env.NODE_ENV || '').trim().toLowerCase() === 'test') return false;
  const cached = fileBackedCache.get(db);
  if (cached !== undefined) return cached;
  let ok = true;
  try {
    const rows = db.prepare(`PRAGMA database_list`).all() as Array<{ name?: string; file?: string }>;
    const main = rows.find((r) => r.name === 'main');
    if (!main?.file || main.file === ':memory:') ok = false;
  } catch { ok = false; }
  fileBackedCache.set(db, ok);
  return ok;
}

function isValidResonanceScout(intelDb: DatabaseSync, rawHandle: string): boolean {
  const h = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!h || isDisabledSmartAccountHandle(h)) return false;
  let css: { noise_ratio?: number; sample_count?: number } | undefined;
  try {
    css = intelDb
      .prepare(`SELECT noise_ratio, sample_count FROM compounding_source_scores WHERE LOWER(handle) = ? LIMIT 1`)
      .get(h) as typeof css;
  } catch { /* minimal schema */ }
  let sa: {
    status?: string; web3_purity?: number; radar_tier?: string; following_count?: number;
    role_axis?: string; entity_type?: string; pinned_immune?: number; hygiene_tier?: string;
  } | undefined;
  try {
    sa = intelDb
      .prepare(
        `SELECT COALESCE(status, 'active') AS status, COALESCE(web3_purity, 1) AS web3_purity, COALESCE(radar_tier, '') AS radar_tier,
                COALESCE(following_count, 0) AS following_count, COALESCE(role_axis, '') AS role_axis,
                COALESCE(entity_type, '') AS entity_type, COALESCE(pinned_immune, 0) AS pinned_immune,
                COALESCE(hygiene_tier, 'normal') AS hygiene_tier
         FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(h) as typeof sa;
  } catch {
    try {
      sa = intelDb
        .prepare(`SELECT COALESCE(status, 'active') AS status, COALESCE(following_count, 0) AS following_count, COALESCE(pinned_immune, 0) AS pinned_immune, COALESCE(entity_type, '') AS entity_type FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`)
        .get(h) as typeof sa;
    } catch { /* minimal schema */ }
  }
  if (sa) {
    const st = String(sa.status || 'active').toLowerCase();
    if (['paused', 'rejected', 'demoted', 'inactive'].includes(st)) return false;
    if (Number(sa.web3_purity ?? 1) === 0 || String(sa.radar_tier || '').toLowerCase() === 'vault_only') return false;
  }
  const noiseRisk = classifyScoutNoiseRisk({
    followingCount: sa?.following_count ?? 0,
    roleAxis: sa?.role_axis ?? '',
    entityType: sa?.entity_type ?? '',
    pinnedImmune: sa?.pinned_immune ?? 0,
    hygieneTier: sa?.hygiene_tier ?? 'normal',
    noiseRatio: css?.noise_ratio ?? 0,
    sampleCount: css?.sample_count ?? 0,
  });
  return noiseRisk.countsForResonance;
}

function collectResonanceScouts(
  intelDb: DatabaseSync,
  handle: string,
  nowMs = Date.now(),
  mentionedDomain?: string,
): Set<string> {
  const rawCandidates = new Set<string>();
  if (NON_WEB3_BIG_HANDLES.has(handle)) return rawCandidates;
  const edgeCutoff = new Date(nowMs - EDGE_WINDOW_MS).toISOString();
  const mentionCutoff = new Date(nowMs - MENTION_WINDOW_MS).toISOString();
  try {
    for (const r of intelDb.prepare(
      `SELECT DISTINCT LOWER(entity_handle) AS s FROM endorsement_edges
       WHERE LOWER(target_handle) = ? AND (discovery_mode = 'live_delta' OR COALESCE(first_seen_at, '') >= ?)`,
    ).all(handle, edgeCutoff) as Array<{ s?: string }>) {
      if (r.s) rawCandidates.add(r.s);
    }
  } catch { /* minimal schema */ }
  try {
    for (const r of intelDb.prepare(
      `SELECT DISTINCT LOWER(scout_handle) AS s FROM scout_mentions
       WHERE LOWER(target_handle) = ? AND COALESCE(posted_at, captured_at, '') >= ?`,
    ).all(handle, mentionCutoff) as Array<{ s?: string }>) {
      if (r.s) rawCandidates.add(r.s);
    }
  } catch { /* minimal schema */ }
  const cleanDom = String(mentionedDomain || '').trim().toLowerCase().replace(/^www\./, '');
  if (cleanDom) {
    try {
      for (const r of intelDb.prepare(
        `SELECT DISTINCT LOWER(scout_handle) AS s FROM scout_mentions
         WHERE LOWER(mentioned_domain) = ? AND COALESCE(posted_at, captured_at, '') >= ?`,
      ).all(cleanDom, mentionCutoff) as Array<{ s?: string }>) {
        if (r.s) rawCandidates.add(r.s);
      }
    } catch { /* minimal schema */ }
  }
  const scouts = new Set<string>();
  for (const s of rawCandidates) {
    if (isValidResonanceScout(intelDb, s)) scouts.add(s);
  }
  return scouts;
}

export function countDistinctSmartResonance(intelDb: DatabaseSync, rawHandle: string, nowMs = Date.now()): number {
  const h = String(rawHandle || '').trim().replace(/^@+/, '').toLowerCase();
  return h ? collectResonanceScouts(intelDb, h, nowMs).size : 0;
}

export function checkPreEnqueueHardRules(
  intelDb: DatabaseSync,
  input: {
    targetHandle: string;
    taskType?: string;
    payload?: Record<string, unknown>;
    nowMs?: number;
  },
): { allow: boolean; reason: string } {
  const handle = String(input.targetHandle || '').trim().replace(/^@+/, '').toLowerCase();
  const taskType = String(input.taskType || '').trim();
  const payload = input.payload || {};
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();

  if (taskType.toLowerCase() === 'spinoff_partner_extract') {
    return { allow: false, reason: 'spinoff_permanently_disabled' };
  }
  if (!handle || COOLDOWN_EXEMPT_TASK_TYPES.has(taskType)) {
    return { allow: true, reason: 'exempt' };
  }
  if (NON_WEB3_BIG_HANDLES.has(handle)) {
    return { allow: false, reason: 'non_web3_big_handle' };
  }
  if (isMajorInfraOrChainHandle(handle)) {
    return { allow: false, reason: 'major_old_coin_blocked' };
  }

  let projMeta: { display_name?: string; one_liner_zh?: string; one_liner_en?: string; website_url?: string; first_discoverer?: string; last_bio_snapshot?: string } | undefined;
  try {
    projMeta = intelDb.prepare(`SELECT COALESCE(display_name,'') AS display_name, COALESCE(one_liner_zh,'') AS one_liner_zh, COALESCE(one_liner_en,'') AS one_liner_en, COALESCE(website_url,'') AS website_url, COALESCE(first_discoverer,'') AS first_discoverer, COALESCE(last_bio_snapshot,'') AS last_bio_snapshot FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(handle) as typeof projMeta;
  } catch {
    try {
      projMeta = intelDb.prepare(`SELECT COALESCE(display_name,'') AS display_name, COALESCE(one_liner_zh,'') AS one_liner_zh, COALESCE(one_liner_en,'') AS one_liner_en, COALESCE(website_url,'') AS website_url, COALESCE(first_discoverer,'') AS first_discoverer FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(handle) as typeof projMeta;
    } catch { /* minimal schema */ }
  }
  const isUnanalyzedStub = Boolean((projMeta?.one_liner_zh && isZeroAiPlaceholderSummary(projMeta.one_liner_zh)) || (!projMeta?.one_liner_zh && projMeta?.one_liner_en && isZeroAiPlaceholderSummary(projMeta.one_liner_en)));

  const combinedText = [
    typeof payload.text === 'string' ? payload.text : '',
    typeof payload.website_url === 'string' ? payload.website_url : '',
    typeof payload.website === 'string' ? payload.website : '',
    projMeta?.website_url || '',
    projMeta?.one_liner_zh || '',
    projMeta?.one_liner_en || '',
  ].filter(Boolean).join(' ');

  const purity = classifyWeb3Purity({
    handle,
    displayName: (typeof payload.display_name === 'string' ? payload.display_name : '') || projMeta?.display_name || '',
    bio: (typeof payload.bio === 'string' ? payload.bio : '') || projMeta?.last_bio_snapshot || '',
    recentText: combinedText,
  });
  if (purity.web3Purity === 0) {
    return { allow: false, reason: `dirty_target_${purity.reason}` };
  }

  const rawBio = (typeof payload.bio === 'string' ? payload.bio : '') || projMeta?.last_bio_snapshot || '';
  const rawWebsite = (typeof payload.website === 'string' ? payload.website : '') || (typeof payload.website_url === 'string' ? payload.website_url : '') || projMeta?.website_url || '';
  const hasProfileMeta = ('bio' in payload || 'website' in payload || 'website_url' in payload) && (taskType.startsWith('follow_delta_') || payload.source_type === 'live_delta');
  const validResonanceCount = collectResonanceScouts(intelDb, handle, nowMs).size;
  const followHard = evaluateFollowTargetHardRules(intelDb, {
    handle,
    displayName: (typeof payload.display_name === 'string' ? payload.display_name : '') || projMeta?.display_name || '',
    bio: rawBio,
    website: rawWebsite,
    followers: typeof payload.followers === 'number' ? payload.followers : null,
    hasProfileMetadata: hasProfileMeta,
    validResonanceCount,
    nowMs,
    checkProjectCooldown: false,
    checkQueueDedup: false,
  });
  if (!followHard.allow) {
    return { allow: false, reason: followHard.reason };
  }

  const seed = String(payload.discoverer || payload.scout_handle || projMeta?.first_discoverer || '').trim().replace(/^@+/, '').toLowerCase();
  if (seed) {
    try {
      const sa = intelDb
        .prepare(`SELECT COALESCE(web3_purity, 1) AS wp FROM smart_accounts WHERE LOWER(handle) = ? LIMIT 1`)
        .get(seed) as { wp?: number } | undefined;
      if (sa && Number(sa.wp ?? 1) === 0) {
        return { allow: false, reason: 'dirty_discoverer_purity_zero' };
      }
    } catch { /* minimal schema */ }
  }

  try {
    const pRow = intelDb
      .prepare(
        `SELECT COALESCE(pool_tier, '') AS pool_tier, COALESCE(last_tweet_at, '') AS last_tweet_at,
                COALESCE(website_url, '') AS website_url, COALESCE(cooldown_until, '') AS cooldown_until,
                COALESCE(updated_at, '') AS updated_at
         FROM projects WHERE LOWER(handle) = ? LIMIT 1`,
      )
      .get(handle) as { pool_tier?: string; last_tweet_at?: string; website_url?: string; cooldown_until?: string; updated_at?: string } | undefined;
    if (pRow) {
      const newSite = Boolean(payload.new_independent_website || (typeof payload.website === 'string' && payload.website.trim() && !pRow.website_url));
      const lastTweetMs = pRow.last_tweet_at ? Date.parse(pRow.last_tweet_at) : NaN;
      if (Number.isFinite(lastTweetMs) && nowMs - lastTweetMs > 14 * 86_400_000 && !newSite) {
        return { allow: false, reason: 'inactive_over_14d_no_new_site' };
      }
      if (pRow.cooldown_until && pRow.cooldown_until > nowIso && !newSite && !isUnanalyzedStub) {
        let newEliteFollows = 0;
        try {
          const cnt = intelDb
            .prepare(
              `SELECT COUNT(DISTINCT LOWER(e.entity_handle)) AS c
               FROM endorsement_edges e
               INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
               WHERE LOWER(e.target_handle) = ?
                 AND COALESCE(e.first_seen_at, '') > ?
                 AND COALESCE(s.web3_purity, 1) != 0
                 AND (s.pinned_immune = 1 OR UPPER(s.tier) = 'S')`,
            )
            .get(handle, pRow.updated_at || '') as { c?: number } | undefined;
          newEliteFollows = Number(cnt?.c || 0);
        } catch { /* minimal schema */ }
        if (newEliteFollows < 2) {
          return { allow: false, reason: 'in_cooldown_window' };
        }
      }
    }
  } catch { /* minimal schema without cooldown_until */ }

  return { allow: true, reason: 'ok' };
}

export function evaluateBackgroundAnalystGate(
  intelDb: DatabaseSync,
  input: {
    targetHandle: string;
    taskType: string;
    payload?: Record<string, unknown>;
    nowMs?: number;
    enforceInTest?: boolean;
  },
): AnalystGateDecision {
  const hard = checkPreEnqueueHardRules(intelDb, input);
  if (!hard.allow) {
    return { allow: false, reason: hard.reason, resonanceCount: 0, highWeight: false };
  }
  if (!isGateActiveForDb(intelDb, Boolean(input.enforceInTest))) {
    return { allow: true, reason: 'test_bypass', resonanceCount: 0, highWeight: true };
  }
  const handle = String(input.targetHandle || '').trim().replace(/^@+/, '').toLowerCase();
  const taskType = String(input.taskType || '').trim();
  const payload = input.payload || {};
  const nowMs = input.nowMs ?? Date.now();

  if (!handle || COOLDOWN_EXEMPT_TASK_TYPES.has(taskType)) {
    return { allow: true, reason: 'high_weight_exempt', resonanceCount: 0, highWeight: true };
  }
  if (NON_WEB3_BIG_HANDLES.has(handle)) {
    return { allow: false, reason: 'non_web3_big_handle', resonanceCount: 0, highWeight: false };
  }
  if (DISABLED_LIVE_TASK_TYPES.has(taskType) && process.env.AI_LEGACY_TASKS_ENABLED !== '1') {
    return { allow: false, reason: 'disabled_low_roi_task', resonanceCount: 0, highWeight: false };
  }

  // 1. 7-day anti-reanalysis cooldown (ignore legacy fake-completed PENDING runs AND unanalyzed 0-AI stubs;
  //    allow early wakeup if >= 3 NEW distinct smart accounts arrived via endorsement_edges OR scout_mentions)
  try {
    const stubRow = intelDb.prepare(`SELECT COALESCE(one_liner_zh,'') AS zh, COALESCE(one_liner_en,'') AS en FROM projects WHERE LOWER(handle) = ? LIMIT 1`).get(handle) as { zh?: string; en?: string } | undefined;
    const stillZeroAiStub = Boolean((stubRow?.zh && isZeroAiPlaceholderSummary(stubRow.zh)) || (!stubRow?.zh && stubRow?.en && isZeroAiPlaceholderSummary(stubRow.en)));
    const cutoffIso = new Date(nowMs - COOLDOWN_MS).toISOString();
    const prev = stillZeroAiStub ? undefined : (intelDb.prepare(`
      SELECT MAX(COALESCE(NULLIF(finished_at, ''), created_at)) AS last_at
      FROM agent_tasks
      WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst' AND status = 'completed'
        AND COALESCE(result_json, '') NOT LIKE '%"grade":"PENDING"%'
        AND COALESCE(NULLIF(finished_at, ''), created_at) >= ?
    `).get(handle, cutoffIso) as { last_at?: string | null } | undefined);
    if (prev?.last_at) {
      const freshScouts = new Set<string>();
      try {
        for (const r of intelDb.prepare(`
          SELECT DISTINCT LOWER(entity_handle) AS s FROM endorsement_edges
          WHERE LOWER(target_handle) = ? AND COALESCE(first_seen_at, last_seen_at, '') > ?
        `).all(handle, prev.last_at) as Array<{ s?: string }>) {
          if (r.s) freshScouts.add(r.s);
        }
      } catch { /* minimal schema */ }
      try {
        for (const r of intelDb.prepare(`
          SELECT DISTINCT LOWER(scout_handle) AS s FROM scout_mentions
          WHERE LOWER(target_handle) = ? AND COALESCE(posted_at, captured_at, '') > ?
        `).all(handle, prev.last_at) as Array<{ s?: string }>) {
          if (r.s) freshScouts.add(r.s);
        }
      } catch { /* minimal schema */ }
      if (freshScouts.size < 3) {
        return { allow: false, reason: 'cooldown_7d', resonanceCount: 0, highWeight: false };
      }
    }
  } catch { /* ignore minimal schema */ }

  // 2. High-weight non-social exceptions (DeFiLlama, FastLane, WatchMandate, manual research)
  const mentionedDomain = typeof payload.mentioned_domain === 'string' ? payload.mentioned_domain : '';
  const scouts = collectResonanceScouts(intelDb, handle, nowMs, mentionedDomain);
  const seed = String(payload.discoverer || payload.scout_handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (seed && isValidResonanceScout(intelDb, seed)) scouts.add(seed);
  const hasMandate = Array.isArray(payload.matched_mandates) && payload.matched_mandates.length > 0;
  const highWeight = HIGH_WEIGHT_TASK_TYPES.has(taskType)
    || payload.high_weight === true
    || payload.pinned_immune === true
    || String(payload.signal_layer || '') === 'L1_official'
    || hasMandate;
  if (highWeight) {
    return { allow: true, reason: 'high_weight_signal', resonanceCount: scouts.size, highWeight: true };
  }

  // 3. Strict resonance gate: >= 2 distinct smart accounts OR Track 2 elite single-follow OR strong new launchpad fast-pass
  if (scouts.size >= 2) {
    return { allow: true, reason: `resonance_${scouts.size}`, resonanceCount: scouts.size, highWeight: false };
  }
  if (seed) {
    const sq = lookupScoutWatcherQuality(intelDb, seed);
    if (ELITE_SINGLE_FOLLOW_TASK_TYPES.has(taskType) && sq?.isEliteSingleEligible) {
      return { allow: true, reason: 'elite_single_follow', resonanceCount: scouts.size, highWeight: false };
    }
    if (
      sq &&
      isStrongNewLaunchpadFastPass({
        scoutQuality: sq,
        handle,
        displayName: typeof payload.display_name === 'string' ? payload.display_name : '',
        bio: typeof payload.bio === 'string' ? payload.bio : '',
        website: (typeof payload.website === 'string' ? payload.website : '') || (typeof payload.website_url === 'string' ? payload.website_url : ''),
        text: typeof payload.text === 'string' ? payload.text : '',
        followers: typeof payload.followers === 'number' ? payload.followers : null,
      })
    ) {
      return { allow: true, reason: 'launchpad_fast_lane', resonanceCount: scouts.size, highWeight: true };
    }
  }
  return { allow: false, reason: `low_resonance_${scouts.size}`, resonanceCount: scouts.size, highWeight: false };
}
