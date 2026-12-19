/**
 * Reson V3 — 0-AI Cleanup High-Resonance Auto-Resurrection SSOT.
 *
 * Single Source of Truth shared by real-time `smart_follow_delta_sync` and periodic
 * `pool_3tier_poll` self-healing sweeps so genuinely unanalyzed 0-AI placeholder/cleaned
 * entries (e.g. `@oftfun` dropped by V3 launchpad purity cleanup while at 1 follower)
 * automatically resurrect for AI re-evaluation once strong smart-money resonance arrives,
 * while strictly protecting:
 *   1. Real-AI REJECT verdicts (real AI summary, `last_researched_at`, or completed non-PENDING analyst task)
 *   2. `mature_entity_registry` & hard infra/major chain handles
 *   3. Confirmed non-protocol entities (`personal_kol`, `content_or_media`, `single_meme_token`, `ended_no_path`)
 *      and genuinely synthetic placeholder handles (`*_native_launchpad`, `web__*`)
 *   4. Manually banned or user-muted (`app.db.user_project_states.muted_at`) handles
 *   5. V3 Foreground AI Gate (`grade = 'PENDING'` + pending-review copy so cards never leak
 *      into foreground Discover before real AI analysis completes).
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  AGENT_STEP_BUDGETS,
  HARD_INFRA_HANDLES,
  hasRealAiSummary,
  isMajorInfraOrChainHandle,
  isNonProjectOrNonLaunchpadUrl,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isSyntheticWebDomainHandle,
  isThirdPartyLaunchpadHostUrl,
  isZeroAiPlaceholderSummary,
} from '@reson/core';
import { ProjectTransitionRepository } from '@reson/db';
import {
  classifyScoutNoiseRisk,
  classifyWeb3Purity,
  loadMatureEntityRegistryHandles,
} from '@reson/tools';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';

export const ZERO_AI_RESURRECTION_TASK_TYPE = 'zero_ai_high_resonance_resurrection';
export const ZERO_AI_RESURRECTION_ACTOR = 'zero_ai_resurrection';
export const ZERO_AI_RESURRECTION_PRIORITY = 93;
export const ZERO_AI_RESURRECTION_MIN_RESONANCE = 3;
export const ZERO_AI_RESURRECTION_MIN_S_TIER = 2;
export const ZERO_AI_RESURRECTION_DEFAULT_CAP = 20;

const EDGE_WINDOW_MS = 21 * 86_400_000;
const MENTION_WINDOW_MS = 14 * 86_400_000;
const DEDUP_WINDOW_MS = 24 * 3_600_000;

const ZERO_AI_CLEANUP_REASON_RE =
  /(?:0[\s-]*AI|未核验占位|聪明钱共振不足|保留第\s*1\s*层停放观察|单点关注留档|待深度核验|待进一步核验|待深度研判|unverified\s+0[\s-]*AI|pending\s+(?:analyst|due\s+diligence))/i;

const MANUAL_BAN_REASON_RE =
  /(?:人工封禁|手动剔除|人工拉黑|主人拉黑|人工淘汰|手动下架|manual[_\s]?ban|owner[_\s]?reject|manually[_\s]?dropped)/i;

const HARD_NON_PROTOCOL_KINDS = new Set([
  'personal_kol',
  'content_or_media',
  'single_meme_token',
  'ended_no_path',
]);

export interface ZeroAiCandidateRow {
  handle: string;
  display_name: string;
  chain_slug: string;
  pool_tier: string;
  grade: string;
  health_status: string;
  sector_narrative: string;
  one_liner_zh: string;
  one_liner_en: string;
  why_worth_zh: string;
  why_worth_en: string;
  risk_note_zh: string;
  risk_note_en: string;
  pool_reason_zh: string;
  pool_reason_en: string;
  website_url: string;
  avatar_url: string;
  profile_json: string;
  last_bio_snapshot: string;
  last_researched_at: string;
  entity_kind: string | null;
  signal_score: number;
  current_followers: number;
  first_seen_followers: number;
}

export interface ResurrectionResonanceStats {
  distinctValidScouts: number;
  sTierValidScouts: number;
  meetsThreshold: boolean;
}

export interface ZeroAiResurrectionEligibility {
  eligible: boolean;
  reason: string;
}

export interface SingleResurrectionResult {
  resurrected: boolean;
  taskEnqueued: boolean;
  taskId?: string;
  handle: string;
  fromTier: string;
  reason: string;
  distinctValidScouts: number;
  sTierValidScouts: number;
}

export interface ZeroAiResurrectionSweepSummary {
  actor: string;
  scanned: number;
  zero_ai_candidates: number;
  resurrected_count: number;
  enqueued_count: number;
  skipped_dedup: number;
  resurrected_handles: string[];
}

interface ScoutMeta {
  valid: boolean;
  isSTier: boolean;
}

function normalizeHandle(raw?: string | null): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function isZeroAiCleanupReason(reasonZh?: string | null, reasonEn?: string | null): boolean {
  const combined = `${String(reasonZh || '')} ${String(reasonEn || '')}`.trim();
  return Boolean(combined && ZERO_AI_CLEANUP_REASON_RE.test(combined));
}

function getProjectColumns(intelDb: DatabaseSync): Set<string> {
  try {
    return new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return new Set();
  }
}

function buildCandidateSelectSql(cols: Set<string>): string {
  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  return `
    SELECT handle,
           ${sel('display_name')} AS display_name,
           ${sel('chain_slug')} AS chain_slug,
           ${sel('pool_tier')} AS pool_tier,
           ${sel('grade')} AS grade,
           ${sel('health_status', `'healthy'`)} AS health_status,
           ${sel('sector_narrative')} AS sector_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh,
           ${sel('one_liner_en')} AS one_liner_en,
           ${sel('why_worth_zh')} AS why_worth_zh,
           ${sel('why_worth_en')} AS why_worth_en,
           ${sel('risk_note_zh')} AS risk_note_zh,
           ${sel('risk_note_en')} AS risk_note_en,
           ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('pool_reason_en')} AS pool_reason_en,
           ${sel('website_url')} AS website_url,
           ${sel('avatar_url')} AS avatar_url,
           ${sel('profile_json')} AS profile_json,
           ${sel('last_bio_snapshot')} AS last_bio_snapshot,
           ${sel('last_researched_at')} AS last_researched_at,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('signal_score', '0')} AS signal_score,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers
    FROM projects`;
}

function loadMutedProjectHandles(appDb?: DatabaseSync): Set<string> {
  const out = new Set<string>();
  if (!appDb) return out;
  try {
    const rows = appDb
      .prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM user_project_states WHERE COALESCE(muted_at, '') != ''`)
      .all() as Array<{ h?: string }>;
    for (const r of rows) {
      const h = normalizeHandle(r.h);
      if (h) out.add(h);
    }
  } catch { /* minimal test schema */ }
  return out;
}

const ZERO_AI_TASK_RESULT_EXTRA_RE = /(?:未达\s*>?=\s*2\s*位门槛|\b0[\s-]*AI\b)/i;

/**
 * Returns `true` iff a completed analyst `agent_tasks.result_json` represents a genuine AI verdict
 * rather than a `PENDING` fallback or a historical 0-AI parked-observation stub (e.g. `@oftfun`
 * 12-11 `follow_delta_live_discovery` completed with `"grade":"B"` + `保留第 1 层停放观察（0 AI）`).
 */
export function isCompletedRealAiTaskResult(resultJson?: string | null): boolean {
  const raw = String(resultJson || '').trim();
  if (/"grade"\s*:\s*"PENDING"/i.test(raw)) return false;

  let inspectText = raw;
  if (raw.startsWith('{')) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (String(parsed.grade || '').trim().toUpperCase() === 'PENDING') return false;
      const parts: string[] = [];
      const collect = (v: unknown) => {
        if (typeof v === 'string') parts.push(v);
        else if (Array.isArray(v)) v.forEach(collect);
        else if (v && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(collect);
      };
      collect(parsed);
      if (parts.length > 0) inspectText = `${raw} ${parts.join(' ')}`;
    } catch { /* fallback to raw string */ }
  }

  if (
    isZeroAiPlaceholderSummary(inspectText) ||
    isZeroAiCleanupReason(inspectText) ||
    ZERO_AI_TASK_RESULT_EXTRA_RE.test(inspectText)
  ) {
    return false;
  }
  return true;
}

function hasCompletedRealAiAnalystTask(intelDb: DatabaseSync, handleLower: string): boolean {
  try {
    const rows = intelDb
      .prepare(
        `SELECT COALESCE(result_json, '') AS result_json
         FROM agent_tasks
         WHERE LOWER(target_handle) = ? AND assigned_role = 'analyst' AND status = 'completed'`,
      )
      .all(handleLower) as Array<{ result_json?: string }>;
    return rows.some((r) => isCompletedRealAiTaskResult(r.result_json));
  } catch {
    return false;
  }
}

function loadCompletedRealAiHandleSet(intelDb: DatabaseSync, handlesLower: string[]): Set<string> {
  const out = new Set<string>();
  if (handlesLower.length === 0) return out;
  try {
    for (let i = 0; i < handlesLower.length; i += 100) {
      const slice = handlesLower.slice(i, i + 100);
      const ph = slice.map(() => '?').join(',');
      const rows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS h, COALESCE(result_json, '') AS result_json
           FROM agent_tasks
           WHERE LOWER(target_handle) IN (${ph}) AND assigned_role = 'analyst' AND status = 'completed'`,
        )
        .all(...slice) as Array<{ h?: string; result_json?: string }>;
      for (const r of rows) {
        if (r.h && isCompletedRealAiTaskResult(r.result_json)) out.add(r.h);
      }
    }
  } catch { /* minimal schema */ }
  return out;
}

/**
 * Pure SSOT eligibility check for 0-AI high-resonance resurrection (pre-resonance-count checks).
 */
export function evaluateZeroAiResurrectionEligibility(
  row: ZeroAiCandidateRow,
  ctx: {
    matureHandles: ReadonlySet<string>;
    mutedHandles: ReadonlySet<string>;
    hasCompletedRealAiTask: boolean;
    extraMeta?: { displayName?: string; bio?: string; website?: string; followers?: number | null };
  },
): ZeroAiResurrectionEligibility {
  const clean = normalizeHandle(row.handle);
  if (!clean) return { eligible: false, reason: 'empty_handle' };

  const tier = String(row.pool_tier || '').trim().toLowerCase();
  if (tier !== 'dropped' && tier !== 'parked') {
    return { eligible: false, reason: `tier_${tier || 'unknown'}` };
  }
  if (String(row.health_status || '').trim().toLowerCase() === 'confirmed_gone') {
    return { eligible: false, reason: 'confirmed_gone' };
  }

  // Hard exclusion: mature entity registry, major infra/chains, manual mute/ban
  if (ctx.matureHandles.has(clean) || HARD_INFRA_HANDLES.has(clean) || isMajorInfraOrChainHandle(clean, ctx.matureHandles)) {
    return { eligible: false, reason: 'mature_or_infra_entity' };
  }
  if (ctx.mutedHandles.has(clean)) {
    return { eligible: false, reason: 'user_muted' };
  }
  if (MANUAL_BAN_REASON_RE.test(`${row.pool_reason_zh} ${row.pool_reason_en}`)) {
    return { eligible: false, reason: 'manual_ban' };
  }

  // Hard exclusion: genuine AI verdict already exists
  if (ctx.hasCompletedRealAiTask) {
    return { eligible: false, reason: 'has_completed_real_ai_task' };
  }
  if (String(row.last_researched_at || '').trim()) {
    return { eligible: false, reason: 'has_last_researched_at' };
  }
  if (hasRealAiSummary(row.one_liner_zh, row.one_liner_en)) {
    return { eligible: false, reason: 'has_real_ai_summary' };
  }

  // Must carry an explicit 0-AI placeholder or 0-AI cleanup marker (never resurrect opaque/unmarked REJECTs)
  const hasZeroAiMarker =
    isZeroAiPlaceholderSummary(row.one_liner_zh) ||
    isZeroAiPlaceholderSummary(row.one_liner_en) ||
    isZeroAiCleanupReason(row.pool_reason_zh, row.pool_reason_en);
  if (!hasZeroAiMarker) {
    return { eligible: false, reason: 'missing_zero_ai_marker' };
  }

  // Entity kind check: reject confirmed non-protocol classifications;
  // allow `synthetic_placeholder` ONLY when stamped by 0-AI cleanup on a non-synthetic real handle
  const entityKind = String(row.entity_kind || '').trim().toLowerCase();
  if (entityKind && HARD_NON_PROTOCOL_KINDS.has(entityKind)) {
    return { eligible: false, reason: `non_protocol_kind:${entityKind}` };
  }
  if (isSyntheticWebDomainHandle(clean)) {
    return { eligible: false, reason: 'synthetic_web_domain' };
  }

  const website = String(ctx.extraMeta?.website || row.website_url || '').trim();
  const displayName = String(ctx.extraMeta?.displayName || row.display_name || '').trim();
  const bio = String(ctx.extraMeta?.bio || row.last_bio_snapshot || '').trim();
  const followers = Math.max(
    Number(ctx.extraMeta?.followers || 0) || 0,
    Number(row.current_followers || 0) || 0,
    Number(row.first_seen_followers || 0) || 0,
  );

  // Check genuine synthetic placeholder ignoring the cleanup-stamped `entity_kind`
  if (
    isSyntheticPlaceholderHandle({
      handle: clean,
      display_name: displayName,
      website_url: website,
      entity_kind: null,
      sector_narrative: row.sector_narrative,
      one_liner_zh: row.one_liner_zh,
      one_liner_en: row.one_liner_en,
      risk_note_zh: row.risk_note_zh,
      pool_reason_zh: isZeroAiCleanupReason(row.pool_reason_zh, row.pool_reason_en) ? '' : row.pool_reason_zh,
      current_followers: followers,
      first_seen_followers: Number(row.first_seen_followers || 0) || 0,
      avatar_url: row.avatar_url,
      profile_json: row.profile_json,
    })
  ) {
    return { eligible: false, reason: 'genuine_synthetic_placeholder' };
  }

  if (isNonProjectOrNonLaunchpadUrl(website) || isThirdPartyLaunchpadHostUrl(clean, website)) {
    return { eligible: false, reason: 'non_project_or_third_party_host_url' };
  }

  if (
    isPersonalOrNonPlayableAccount({
      handle: clean,
      display_name: displayName,
      website_url: website,
      entity_kind: null,
      bio,
      sector_narrative: row.sector_narrative,
      one_liner_zh: row.one_liner_zh,
      one_liner_en: row.one_liner_en,
      why_worth_zh: row.why_worth_zh,
      why_worth_en: row.why_worth_en,
      risk_note_zh: row.risk_note_zh,
      risk_note_en: row.risk_note_en,
      pool_reason_zh: isZeroAiCleanupReason(row.pool_reason_zh, row.pool_reason_en) ? '' : row.pool_reason_zh,
      pool_reason_en: isZeroAiCleanupReason(row.pool_reason_zh, row.pool_reason_en) ? '' : row.pool_reason_en,
    })
  ) {
    return { eligible: false, reason: 'personal_or_non_playable' };
  }

  const purity = classifyWeb3Purity({ handle: clean, displayName, bio, recentText: website });
  if (purity.web3Purity === 0) {
    return { eligible: false, reason: `non_crypto_purity_zero:${purity.reason}` };
  }

  return { eligible: true, reason: 'eligible_zero_ai_stub' };
}

function loadScoutMetaMap(intelDb: DatabaseSync, scoutHandlesLower: string[]): Map<string, ScoutMeta> {
  const out = new Map<string, ScoutMeta>();
  const unique = Array.from(new Set(scoutHandlesLower.filter(Boolean)));
  if (unique.length === 0) return out;

  const cssMap = new Map<string, { noise_ratio: number; sample_count: number }>();
  try {
    for (let i = 0; i < unique.length; i += 100) {
      const slice = unique.slice(i, i + 100);
      const ph = slice.map(() => '?').join(',');
      const rows = intelDb
        .prepare(`SELECT LOWER(handle) AS h, noise_ratio, sample_count FROM compounding_source_scores WHERE LOWER(handle) IN (${ph})`)
        .all(...slice) as Array<{ h?: string; noise_ratio?: number; sample_count?: number }>;
      for (const r of rows) {
        if (r.h) cssMap.set(r.h, { noise_ratio: Number(r.noise_ratio || 0), sample_count: Number(r.sample_count || 0) });
      }
    }
  } catch { /* minimal schema */ }

  let saCols = new Set<string>();
  try {
    saCols = new Set(
      (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch { /* minimal schema */ }

  const saMap = new Map<string, Record<string, unknown>>();
  if (saCols.size > 0) {
    const sel = (name: string, fb: string) => (saCols.has(name) ? `COALESCE(${name}, ${fb})` : fb);
    try {
      for (let i = 0; i < unique.length; i += 100) {
        const slice = unique.slice(i, i + 100);
        const ph = slice.map(() => '?').join(',');
        const rows = intelDb
          .prepare(
            `SELECT LOWER(handle) AS h,
                    ${sel('tier', `''`)} AS tier,
                    ${sel('status', `'active'`)} AS status,
                    ${sel('web3_purity', '1')} AS web3_purity,
                    ${sel('radar_tier', `''`)} AS radar_tier,
                    ${sel('signal_role', `''`)} AS signal_role,
                    ${sel('following_count', '0')} AS following_count,
                    ${sel('role_axis', `''`)} AS role_axis,
                    ${sel('entity_type', `''`)} AS entity_type,
                    ${sel('pinned_immune', '0')} AS pinned_immune,
                    ${sel('hygiene_tier', `'normal'`)} AS hygiene_tier
             FROM smart_accounts WHERE LOWER(handle) IN (${ph})`,
          )
          .all(...slice) as Array<Record<string, unknown>>;
        for (const r of rows) {
          const h = normalizeHandle(r.h as string);
          if (h) saMap.set(h, r);
        }
      }
    } catch { /* minimal schema */ }
  }

  for (const h of unique) {
    const sa = saMap.get(h);
    const css = cssMap.get(h);
    if (sa) {
      const st = String(sa.status || 'active').toLowerCase();
      if (st === 'paused' || st === 'rejected') {
        out.set(h, { valid: false, isSTier: false });
        continue;
      }
      if (Number(sa.web3_purity ?? 1) === 0 || String(sa.radar_tier || '').toLowerCase() === 'vault_only') {
        out.set(h, { valid: false, isSTier: false });
        continue;
      }
    }
    const noiseRisk = classifyScoutNoiseRisk({
      followingCount: Number(sa?.following_count ?? 0),
      roleAxis: String(sa?.role_axis ?? ''),
      entityType: String(sa?.entity_type ?? ''),
      pinnedImmune: Number(sa?.pinned_immune ?? 0),
      hygieneTier: String(sa?.hygiene_tier ?? 'normal'),
      noiseRatio: css?.noise_ratio ?? 0,
      sampleCount: css?.sample_count ?? 0,
    });
    const isSTier = Boolean(
      sa &&
        (String(sa.tier || '').toUpperCase() === 'S' ||
          Number(sa.pinned_immune || 0) === 1 ||
          String(sa.signal_role || '').toLowerCase() === 'trusted_hunter'),
    );
    out.set(h, { valid: noiseRisk.countsForResonance, isSTier });
  }
  return out;
}

function collectBatchResonanceScouts(
  intelDb: DatabaseSync,
  handlesLower: string[],
  nowMs: number,
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  if (handlesLower.length === 0) return map;
  const edgeCutoff = new Date(nowMs - EDGE_WINDOW_MS).toISOString();
  const mentionCutoff = new Date(nowMs - MENTION_WINDOW_MS).toISOString();

  for (let i = 0; i < handlesLower.length; i += 100) {
    const slice = handlesLower.slice(i, i + 100);
    const ph = slice.map(() => '?').join(',');
    try {
      const eRows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS t, LOWER(entity_handle) AS s
           FROM endorsement_edges
           WHERE LOWER(target_handle) IN (${ph})
             AND (discovery_mode = 'live_delta' OR COALESCE(first_seen_at, last_seen_at, '') >= ?)`,
        )
        .all(...slice, edgeCutoff) as Array<{ t?: string; s?: string }>;
      for (const r of eRows) {
        if (!r.t || !r.s) continue;
        let set = map.get(r.t);
        if (!set) { set = new Set<string>(); map.set(r.t, set); }
        set.add(r.s);
      }
    } catch { /* minimal schema */ }
    try {
      const mRows = intelDb
        .prepare(
          `SELECT LOWER(target_handle) AS t, LOWER(scout_handle) AS s
           FROM scout_mentions
           WHERE LOWER(target_handle) IN (${ph})
             AND COALESCE(posted_at, captured_at, '') >= ?`,
        )
        .all(...slice, mentionCutoff) as Array<{ t?: string; s?: string }>;
      for (const r of mRows) {
        if (!r.t || !r.s) continue;
        let set = map.get(r.t);
        if (!set) { set = new Set<string>(); map.set(r.t, set); }
        set.add(r.s);
      }
    } catch { /* minimal schema */ }
  }
  return map;
}

function computeResonanceStats(
  rawScouts: ReadonlySet<string> | undefined,
  scoutMetaMap: ReadonlyMap<string, ScoutMeta>,
): ResurrectionResonanceStats {
  let distinctValidScouts = 0;
  let sTierValidScouts = 0;
  if (rawScouts) {
    for (const s of rawScouts) {
      const meta = scoutMetaMap.get(s);
      if (!meta?.valid) continue;
      distinctValidScouts += 1;
      if (meta.isSTier) sTierValidScouts += 1;
    }
  }
  const meetsThreshold =
    distinctValidScouts >= ZERO_AI_RESURRECTION_MIN_RESONANCE ||
    sTierValidScouts >= ZERO_AI_RESURRECTION_MIN_S_TIER;
  return { distinctValidScouts, sTierValidScouts, meetsThreshold };
}

function resurrectAndEnqueueOne(
  intelDb: DatabaseSync,
  cols: Set<string>,
  row: ZeroAiCandidateRow,
  stats: ResurrectionResonanceStats,
  opts: { nowMs: number; actor: string; triggerScoutHandle?: string },
): { resurrected: boolean; taskEnqueued: boolean; taskId?: string; skippedDedup: boolean } {
  const nowIso = new Date(opts.nowMs).toISOString();
  const cutoff24hIso = new Date(opts.nowMs - DEDUP_WINDOW_MS).toISOString();
  const handle = row.handle;
  const clean = normalizeHandle(handle);
  const fromTier = String(row.pool_tier || '').trim().toLowerCase();

  const reasonZh = `高共振自动复活（${stats.distinctValidScouts} 位独立聪明钱 / ${stats.sTierValidScouts} 位 S 级），清除 0-AI 占位并排入 AI 重评`;
  const reasonEn = `Auto-resurrected from 0-AI cleanup (${stats.distinctValidScouts} smart accounts / ${stats.sTierValidScouts} S-tier); queued for AI review`;
  const pendingOneLinerZh = `@${handle} 检测到高聪明钱共振（${stats.distinctValidScouts} 位），已从 0-AI 清洗复活，待深度核验。`;
  const pendingOneLinerEn = `@${handle} resurrected from 0-AI cleanup on strong smart-money resonance (${stats.distinctValidScouts}); pending analyst review.`;

  const setParts: string[] = [
    `pool_tier = 'observation'`,
    `grade = 'PENDING'`,
    `one_liner_zh = ?`,
    `one_liner_en = ?`,
    `updated_at = ?`,
  ];
  const params: Array<string | number | null> = [pendingOneLinerZh, pendingOneLinerEn, nowIso];
  if (cols.has('pool_level')) setParts.push(`pool_level = 1`);
  if (cols.has('pool_sub_tag')) setParts.push(`pool_sub_tag = 'obs_step_3d'`);
  if (cols.has('entity_kind')) setParts.push(`entity_kind = NULL`);
  if (cols.has('is_independent_launchpad')) setParts.push(`is_independent_launchpad = NULL`);
  if (cols.has('cooldown_until')) setParts.push(`cooldown_until = ''`);
  if (cols.has('zombie_flagged_at')) setParts.push(`zombie_flagged_at = ''`);
  if (cols.has('released_to_wild_at')) setParts.push(`released_to_wild_at = ''`);
  if (cols.has('signal_layer')) setParts.push(`signal_layer = 'L1_resonance'`);
  if (cols.has('last_rewake_at')) { setParts.push(`last_rewake_at = ?`); params.push(nowIso); }
  if (cols.has('pool_reason_zh')) { setParts.push(`pool_reason_zh = ?`); params.push(reasonZh); }
  if (cols.has('pool_reason_en')) { setParts.push(`pool_reason_en = ?`); params.push(reasonEn); }
  params.push(handle);

  const upd = intelDb
    .prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE LOWER(handle) = LOWER(?) AND LOWER(COALESCE(pool_tier, '')) IN ('dropped', 'parked')`)
    .run(...params);
  if (Number(upd.changes || 0) === 0) {
    return { resurrected: false, taskEnqueued: false, skippedDedup: false };
  }

  try {
    new ProjectTransitionRepository(intelDb).record({
      projectHandle: handle,
      transitionType: 'rewake_triggered',
      fromValue: fromTier || 'dropped',
      toValue: 'observation',
      reasonZh,
      reasonEn,
      actor: opts.actor,
      createdAt: nowIso,
    });
  } catch { /* minimal schema */ }

  try {
    invalidateDbReadCache(intelDb, `detail:${clean}:`);
    invalidateDbReadCache(intelDb, 'discover:');
  } catch { /* ignore */ }

  // Idempotent high-priority analyst task enqueue (queue dedup + 24h anti-thrash)
  let taskEnqueued = false;
  let taskId: string | undefined;
  let skippedDedup = false;
  try {
    const existingTask = intelDb
      .prepare(
        `SELECT id, status, priority FROM agent_tasks
         WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst'
           AND (
             status IN ('queued', 'running')
             OR (created_by = ? AND created_at >= ?)
           )
         LIMIT 1`,
      )
      .get(handle, ZERO_AI_RESURRECTION_ACTOR, cutoff24hIso) as { id?: string; status?: string; priority?: number } | undefined;

    if (existingTask?.id) {
      if (existingTask.status === 'queued' && ZERO_AI_RESURRECTION_PRIORITY > Number(existingTask.priority || 0)) {
        intelDb.prepare(`UPDATE agent_tasks SET priority = ? WHERE id = ? AND status = 'queued'`).run(ZERO_AI_RESURRECTION_PRIORITY, existingTask.id);
      }
      skippedDedup = true;
    } else {
      taskId = `task_zr_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
      const payload = {
        source_type: ZERO_AI_RESURRECTION_ACTOR,
        from_tier: fromTier,
        distinct_valid_scouts: stats.distinctValidScouts,
        s_tier_valid_scouts: stats.sTierValidScouts,
        high_weight: true,
        ...(opts.triggerScoutHandle ? { scout_handle: opts.triggerScoutHandle } : {}),
      };
      intelDb
        .prepare(
          `INSERT INTO agent_tasks (
            id, task_type, assigned_role, target_handle, chain_slug, priority, status,
            max_steps, timeout_ms, payload_json, created_by, created_at
          ) VALUES (?, ?, 'analyst', ?, ?, ?, 'queued', ?, ?, ?, ?, ?)`,
        )
        .run(
          taskId,
          ZERO_AI_RESURRECTION_TASK_TYPE,
          handle,
          String(row.chain_slug || '').trim().toLowerCase(),
          ZERO_AI_RESURRECTION_PRIORITY,
          Math.min(4, AGENT_STEP_BUDGETS.analyst_deep.maxSteps),
          AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
          JSON.stringify(payload),
          ZERO_AI_RESURRECTION_ACTOR,
          nowIso,
        );
      taskEnqueued = true;
    }
  } catch { /* minimal schema without agent_tasks */ }

  return { resurrected: true, taskEnqueued, taskId, skippedDedup };
}

/**
 * Single-handle real-time resurrection entry point (called from `smart_follow_delta_sync`
 * when a new follow lands on a `dropped` or `parked` project).
 */
export function tryResurrectZeroAiProjectOnHighResonance(
  intelDb: DatabaseSync,
  rawHandle: string,
  opts: {
    appDb?: DatabaseSync;
    nowMs?: number;
    actor?: string;
    triggerScoutHandle?: string;
    matureHandles?: ReadonlySet<string>;
    mutedHandles?: ReadonlySet<string>;
    extraMeta?: { displayName?: string; bio?: string; website?: string; followers?: number | null };
  } = {},
): SingleResurrectionResult {
  const clean = normalizeHandle(rawHandle);
  const empty = (reason: string, fromTier = ''): SingleResurrectionResult => ({
    resurrected: false, taskEnqueued: false, handle: clean, fromTier, reason,
    distinctValidScouts: 0, sTierValidScouts: 0,
  });
  if (!clean) return empty('empty_handle');

  const cols = getProjectColumns(intelDb);
  if (cols.size === 0) return empty('no_projects_table');

  const row = intelDb
    .prepare(`${buildCandidateSelectSql(cols)} WHERE LOWER(handle) = ? LIMIT 1`)
    .get(clean) as unknown as ZeroAiCandidateRow | undefined;
  if (!row?.handle) return empty('not_found');

  const fromTier = String(row.pool_tier || '').trim().toLowerCase();
  const matureHandles = opts.matureHandles ?? loadMatureEntityRegistryHandles(intelDb);
  const mutedHandles = opts.mutedHandles ?? loadMutedProjectHandles(opts.appDb);
  const hasCompletedRealAiTask = hasCompletedRealAiAnalystTask(intelDb, clean);

  const elig = evaluateZeroAiResurrectionEligibility(row, {
    matureHandles,
    mutedHandles,
    hasCompletedRealAiTask,
    extraMeta: opts.extraMeta,
  });
  if (!elig.eligible) return empty(elig.reason, fromTier);

  const nowMs = opts.nowMs ?? Date.now();
  const scoutsMap = collectBatchResonanceScouts(intelDb, [clean], nowMs);
  const rawScouts = scoutsMap.get(clean);
  const scoutMetaMap = loadScoutMetaMap(intelDb, rawScouts ? Array.from(rawScouts) : []);
  const stats = computeResonanceStats(rawScouts, scoutMetaMap);
  if (!stats.meetsThreshold) {
    return {
      resurrected: false, taskEnqueued: false, handle: row.handle, fromTier,
      reason: `below_threshold_${stats.distinctValidScouts}_s${stats.sTierValidScouts}`,
      distinctValidScouts: stats.distinctValidScouts, sTierValidScouts: stats.sTierValidScouts,
    };
  }

  const exec = resurrectAndEnqueueOne(intelDb, cols, row, stats, {
    nowMs,
    actor: opts.actor || ZERO_AI_RESURRECTION_ACTOR,
    triggerScoutHandle: opts.triggerScoutHandle,
  });
  return {
    resurrected: exec.resurrected,
    taskEnqueued: exec.taskEnqueued,
    taskId: exec.taskId,
    handle: row.handle,
    fromTier,
    reason: exec.resurrected ? 'resurrected_high_resonance' : 'concurrent_update_skip',
    distinctValidScouts: stats.distinctValidScouts,
    sTierValidScouts: stats.sTierValidScouts,
  };
}

/**
 * Batch backlog self-healing sweep (sync version for `runPool3TierPollOnce`).
 * Finds existing `dropped`/`parked` 0-AI cleaned projects that already accumulated
 * high smart-money resonance (e.g. `@oftfun` with 10 smart accounts) and resurrects them.
 */
export function runZeroAiHighResonanceResurrectionSweepOnce(
  intelDb: DatabaseSync,
  opts: { appDb?: DatabaseSync; nowMs?: number; cap?: number } = {},
): ZeroAiResurrectionSweepSummary {
  const nowMs = opts.nowMs ?? Date.now();
  const cap = Math.max(1, Math.min(100, Math.floor(opts.cap ?? ZERO_AI_RESURRECTION_DEFAULT_CAP)));
  const summary: ZeroAiResurrectionSweepSummary = {
    actor: ZERO_AI_RESURRECTION_ACTOR,
    scanned: 0,
    zero_ai_candidates: 0,
    resurrected_count: 0,
    enqueued_count: 0,
    skipped_dedup: 0,
    resurrected_handles: [],
  };

  const cols = getProjectColumns(intelDb);
  if (cols.size === 0) return summary;

  const whereParts = [`LOWER(COALESCE(pool_tier, '')) IN ('dropped', 'parked')`];
  if (cols.has('health_status')) whereParts.push(`LOWER(COALESCE(health_status, 'healthy')) != 'confirmed_gone'`);
  if (cols.has('last_researched_at')) whereParts.push(`COALESCE(last_researched_at, '') = ''`);

  const rows = intelDb
    .prepare(`${buildCandidateSelectSql(cols)} WHERE ${whereParts.join(' AND ')}`)
    .all() as unknown as ZeroAiCandidateRow[];
  summary.scanned = rows.length;
  if (rows.length === 0) return summary;

  const matureHandles = loadMatureEntityRegistryHandles(intelDb);
  const mutedHandles = loadMutedProjectHandles(opts.appDb);

  // Fast pre-filter before querying agent_tasks / endorsement_edges
  const preFiltered: ZeroAiCandidateRow[] = [];
  for (const row of rows) {
    const elig = evaluateZeroAiResurrectionEligibility(row, {
      matureHandles,
      mutedHandles,
      hasCompletedRealAiTask: false,
    });
    if (elig.eligible) preFiltered.push(row);
  }
  if (preFiltered.length === 0) return summary;

  const preHandlesLower = preFiltered.map((r) => normalizeHandle(r.handle));
  const completedAiSet = loadCompletedRealAiHandleSet(intelDb, preHandlesLower);
  const candidates = preFiltered.filter((r) => !completedAiSet.has(normalizeHandle(r.handle)));
  summary.zero_ai_candidates = candidates.length;
  if (candidates.length === 0) return summary;

  const candHandlesLower = candidates.map((r) => normalizeHandle(r.handle));
  const scoutsByTarget = collectBatchResonanceScouts(intelDb, candHandlesLower, nowMs);
  const allScoutHandles = new Set<string>();
  for (const set of scoutsByTarget.values()) {
    for (const s of set) allScoutHandles.add(s);
  }
  const scoutMetaMap = loadScoutMetaMap(intelDb, Array.from(allScoutHandles));

  const qualifying: Array<{ row: ZeroAiCandidateRow; stats: ResurrectionResonanceStats }> = [];
  for (const row of candidates) {
    const stats = computeResonanceStats(scoutsByTarget.get(normalizeHandle(row.handle)), scoutMetaMap);
    if (stats.meetsThreshold) qualifying.push({ row, stats });
  }
  qualifying.sort(
    (a, b) =>
      b.stats.sTierValidScouts - a.stats.sTierValidScouts ||
      b.stats.distinctValidScouts - a.stats.distinctValidScouts ||
      Number(b.row.signal_score || 0) - Number(a.row.signal_score || 0) ||
      a.row.handle.localeCompare(b.row.handle),
  );

  for (const item of qualifying) {
    if (summary.resurrected_count >= cap) break;
    const exec = resurrectAndEnqueueOne(intelDb, cols, item.row, item.stats, {
      nowMs,
      actor: ZERO_AI_RESURRECTION_ACTOR,
    });
    if (exec.resurrected) {
      summary.resurrected_count += 1;
      summary.resurrected_handles.push(item.row.handle);
      if (exec.taskEnqueued) summary.enqueued_count += 1;
      else if (exec.skippedDedup) summary.skipped_dedup += 1;
    }
  }
  return summary;
}

/**
 * Event-loop-friendly async sweep for `runPool3TierPollOnceAsync` (yields between DB chunks).
 */
export async function runZeroAiHighResonanceResurrectionSweepOnceAsync(
  intelDb: DatabaseSync,
  opts: { appDb?: DatabaseSync; nowMs?: number; cap?: number } = {},
): Promise<ZeroAiResurrectionSweepSummary> {
  await yieldToEventLoop();
  const res = runZeroAiHighResonanceResurrectionSweepOnce(intelDb, opts);
  await yieldToEventLoop();
  return res;
}
