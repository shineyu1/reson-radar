/** Pod 1 (Catcher) — Smart Money Lifecycle, Fair Polling Queue, Launchpad Fast-Lane & 404 Backoff. */

import type { DatabaseSync } from 'node:sqlite';
import { HARD_INFRA_HANDLES, PINNED_SEED_HANDLES, extractHandleString, isDisabledSmartAccountHandle } from '@reson/core';
import {
  classifyScoutNoiseRisk,
  classifyWeb3Purity,
  computeScoutPowerScore,
  inferScoutFiveAxisProfile,
  mapRoleAxisToLegacyEntityType,
  normalizeRoleAxis,
} from '@reson/tools';
import { ensureSmartAccountFiveAxisColumns } from './pod1-scout-profile-sync.js';
import { loadWinnerEarlyHuntersIndexed, loadWinnerEarlyHuntersIndexedAsync } from './pod1-scout-profile-context.js';
import {
  syncPinnedFoundersAndEcosystemStaff,
  syncPinnedFoundersAndEcosystemStaffAsync,
} from './insider-pinning-sync.js';
import { LAUNCHPAD_FAST_LANE_TOP_HUNTERS_POOL, computeLaunchpadFastLaneQuota } from './launchpad-fast-lane.js';
import { ensureV21RadarColumns, isRadarAccountDueForLane, normalizeRadarTier } from './radar-tier-allocator.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';
import { runInTx } from '../scheduler/compounding-jobs-helpers.js';
export { runPod1SelfQaAudit, type Pod1SelfQaReport } from './pod1-scout-hydration.js';

export interface SmartAccountFollowRow {
  handle: string;
  tier: string;
  weight: number;
  pinned_immune: number;
  entity_type: string;
  cluster_tag: string;
  following_count: number;
  following_head_json: string;
  last_scanned_at: string;
  radar_tier?: string;
  bio?: string;
  watcher_quality_score?: number;
  web3_purity?: number;
  role_axis?: string;
  hygiene_tier?: string;
  play_tags_json?: string;
  signal_role?: string;
  is_low_follower_early_finder?: number;
}

export interface SmartMoneyLifecycleSummary {
  founders_auto_added: number;
  probation_hunters_added: number;
  promoted_probation_to_b: number;
  promoted_b_to_a: number;
  demoted_to_probation: number;
  added_handles: string[];
}

const NOT_FOUND_RE = /not_found|404|user_not_found|suspended/i;
const FOLLOW_ENTITY_SQL = `'community_hunter', 'vc_fund', 'chain_official', 'founder_builder', 'launchpad_exchange', 'sensor'`;
const PROTECTED_ENTITIES = new Set(['vc_fund', 'chain_official', 'launchpad_exchange']);

export type SmartAccountScanCursorColumn = 'last_scanned_at' | 'last_tweet_scanned_at' | 'last_bio_scanned_at';

const ensuredPod1Dbs = new WeakSet<DatabaseSync>();

export function ensurePod1SmartAccountSchema(intelDb: DatabaseSync): void {
  if (ensuredPod1Dbs.has(intelDb)) return;
  for (const ddl of [
    `ALTER TABLE smart_accounts ADD COLUMN consecutive_404_count INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE smart_accounts ADD COLUMN last_tweet_scanned_at TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE smart_accounts ADD COLUMN last_bio_scanned_at TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE smart_accounts ADD COLUMN signal_role TEXT NOT NULL DEFAULT 'standard'`,
    `ALTER TABLE smart_accounts ADD COLUMN trusted_qualified_at TEXT`,
    `ALTER TABLE smart_accounts ADD COLUMN is_low_follower_early_finder INTEGER NOT NULL DEFAULT 0`,
  ]) {
    try {
      intelDb.exec(ddl);
    } catch {
      /* column already exists */
    }
  }
  ensureSmartAccountFiveAxisColumns(intelDb);
  ensureV21RadarColumns(intelDb);
  ensuredPod1Dbs.add(intelDb);
}

export function selectFollowDeltaAccounts(
  intelDb: DatabaseSync,
  maxAccounts: number,
  nowMs: number,
): SmartAccountFollowRow[] {
  ensurePod1SmartAccountSchema(intelDb);
  const pinnedCooldownIso = new Date(nowMs - 30 * 60_000).toISOString();
  const pinnedQuota = Math.min(3, Math.max(1, Math.floor(maxAccounts / 5)));
  const launchpadQuota = computeLaunchpadFastLaneQuota(maxAccounts);
  const out: SmartAccountFollowRow[] = [];
  const seen = new Set<string>();

  const acceptRow = (r: SmartAccountFollowRow, requireNonWatery = false): boolean => {
    const k = r.handle.toLowerCase();
    if (seen.has(k) || isDisabledSmartAccountHandle(k)) return false;
    const rt = normalizeRadarTier(r.radar_tier);
    if (rt === 'vault_only') return false;
    if (rt && !isRadarAccountDueForLane(rt, r.last_scanned_at, 'follow', nowMs, { signalRole: r.signal_role, isLowFollowerEarlyFinder: r.is_low_follower_early_finder })) return false;
    if (classifyWeb3Purity({ handle: k, bio: r.bio || '' }).web3Purity === 0) return false;
    if (requireNonWatery) {
      const nr = classifyScoutNoiseRisk({
        followingCount: r.following_count, roleAxis: r.role_axis, entityType: r.entity_type,
        pinnedImmune: Number(r.pinned_immune || 0) === 1, hygieneTier: r.hygiene_tier,
      });
      if (nr.isHighNoiseWatery) return false;
    }
    seen.add(k);
    out.push(r);
    return true;
  };

  if (launchpadQuota > 0) {
    try {
      const lpRows = intelDb
        .prepare(
          `SELECT * FROM (
             SELECT handle, tier, weight, pinned_immune, entity_type, cluster_tag,
                    COALESCE(following_count, 0) AS following_count, following_head_json, last_scanned_at,
                    COALESCE(radar_tier, '') AS radar_tier, COALESCE(bio, '') AS bio,
                    COALESCE(watcher_quality_score, 0) AS watcher_quality_score, COALESCE(web3_purity, 1) AS web3_purity,
                    COALESCE(role_axis, '') AS role_axis, COALESCE(hygiene_tier, 'normal') AS hygiene_tier,
                    COALESCE(play_tags_json, '[]') AS play_tags_json,
                    COALESCE(signal_role, 'standard') AS signal_role,
                    COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder,
                    COALESCE(watcher_quality_score, scout_power_score, weight, 0) AS q_score
             FROM smart_accounts
             WHERE status IN ('active', 'probation') AND COALESCE(web3_purity, 1) != 0
               AND COALESCE(radar_tier, '') != 'vault_only' AND entity_type IN (${FOLLOW_ENTITY_SQL})
               AND LOWER(COALESCE(play_tags_json, '')) LIKE '%launchpad_snipe%'
             ORDER BY COALESCE(pinned_immune, 0) DESC, q_score DESC, weight DESC
             LIMIT ?
           ) ORDER BY COALESCE(last_scanned_at, '') ASC, q_score DESC`,
        )
        .all(LAUNCHPAD_FAST_LANE_TOP_HUNTERS_POOL) as unknown as SmartAccountFollowRow[];
      let lpAdded = 0;
      for (const r of lpRows) {
        if (lpAdded >= launchpadQuota || out.length >= maxAccounts) break;
        if (acceptRow(r, true)) lpAdded += 1;
      }
    } catch { /* minimal schema without play_tags_json */ }
  }

  const pinnedRows = intelDb
    .prepare(
      `SELECT handle, tier, weight, pinned_immune, entity_type, cluster_tag,
              COALESCE(following_count, 0) AS following_count, following_head_json, last_scanned_at,
              COALESCE(radar_tier, '') AS radar_tier, COALESCE(bio, '') AS bio,
              COALESCE(watcher_quality_score, 0) AS watcher_quality_score, COALESCE(web3_purity, 1) AS web3_purity,
              COALESCE(role_axis, '') AS role_axis, COALESCE(hygiene_tier, 'normal') AS hygiene_tier,
              COALESCE(play_tags_json, '[]') AS play_tags_json,
              COALESCE(signal_role, 'standard') AS signal_role,
              COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder
       FROM smart_accounts
       WHERE status = 'active' AND pinned_immune = 1 AND UPPER(tier) IN ('S', 'A')
         AND COALESCE(web3_purity, 1) != 0 AND COALESCE(radar_tier, '') != 'vault_only'
         AND entity_type IN (${FOLLOW_ENTITY_SQL})
         AND (COALESCE(last_scanned_at, '') = '' OR last_scanned_at < ?)
       ORDER BY COALESCE(last_scanned_at, '') ASC, weight DESC
       LIMIT ?`,
    )
    .all(pinnedCooldownIso, pinnedQuota * 2) as unknown as SmartAccountFollowRow[];

  let pinnedAdded = 0;
  for (const r of pinnedRows) {
    if (pinnedAdded >= pinnedQuota || out.length >= maxAccounts) break;
    if (acceptRow(r)) pinnedAdded += 1;
  }

  const remaining = maxAccounts - out.length;
  if (remaining <= 0) return out;

  const generalRows = intelDb
    .prepare(
      `SELECT handle, tier, weight, pinned_immune, entity_type, cluster_tag,
              COALESCE(following_count, 0) AS following_count, following_head_json, last_scanned_at,
              COALESCE(radar_tier, '') AS radar_tier, COALESCE(bio, '') AS bio,
              COALESCE(watcher_quality_score, 0) AS watcher_quality_score, COALESCE(web3_purity, 1) AS web3_purity,
              COALESCE(role_axis, '') AS role_axis, COALESCE(hygiene_tier, 'normal') AS hygiene_tier,
              COALESCE(play_tags_json, '[]') AS play_tags_json,
              COALESCE(signal_role, 'standard') AS signal_role,
              COALESCE(is_low_follower_early_finder, 0) AS is_low_follower_early_finder
       FROM smart_accounts
       WHERE status IN ('active', 'probation') AND COALESCE(web3_purity, 1) != 0
         AND COALESCE(radar_tier, '') != 'vault_only'
         AND (UPPER(tier) IN ('S', 'A') OR COALESCE(radar_tier, '') IN ('elite_hunter', 'vc_ecosystem', 'founder_builder', 'probation_kol'))
         AND entity_type IN (${FOLLOW_ENTITY_SQL})
       ORDER BY
         CASE WHEN COALESCE(last_scanned_at, '') = '' THEN 0
              WHEN COALESCE(following_head_json, '') = '' OR following_head_json = '[]' THEN 1
              ELSE 2 END,
         COALESCE(last_scanned_at, '') ASC, CASE UPPER(tier) WHEN 'S' THEN 0 ELSE 1 END, weight DESC
       LIMIT ?`,
    )
    .all(Math.max(remaining * 3, remaining + out.length + 10)) as unknown as SmartAccountFollowRow[];

  for (const r of generalRows) {
    if (out.length >= maxAccounts) break;
    acceptRow(r);
  }
  return out;
}

export function recordSmartAccountScanOutcome(
  intelDb: DatabaseSync,
  handle: string,
  ok: boolean,
  errText: string,
  nowIso: string,
  cursorColumn: SmartAccountScanCursorColumn = 'last_scanned_at',
  opts?: { vxConfirmedNotFound?: boolean },
): { autoPaused: boolean; streak: number } {
  ensurePod1SmartAccountSchema(intelDb);
  const clean = String(handle || '').trim();
  if (!clean) return { autoPaused: false, streak: 0 };
  const safeCursorCol: SmartAccountScanCursorColumn =
    cursorColumn === 'last_tweet_scanned_at' || cursorColumn === 'last_bio_scanned_at'
      ? cursorColumn
      : 'last_scanned_at';

  if (ok || opts?.vxConfirmedNotFound === false) {
    try {
      intelDb.prepare(
        `UPDATE smart_accounts SET consecutive_404_count = 0, ${safeCursorCol} = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`,
      ).run(nowIso, nowIso, clean);
    } catch { /* ignore */ }
    return { autoPaused: false, streak: 0 };
  }

  const isNotFound = NOT_FOUND_RE.test(errText);
  const row = intelDb
    .prepare(`SELECT pinned_immune, COALESCE(consecutive_404_count, 0) AS c404 FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
    .get(clean) as { pinned_immune?: number; c404?: number } | undefined;
  const nextStreak = isNotFound ? Number(row?.c404 || 0) + 1 : Number(row?.c404 || 0);
  const isPinned = Number(row?.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(clean.toLowerCase());
  const autoPaused = isNotFound && nextStreak >= 3 && !isPinned;

  if (autoPaused) {
    intelDb.prepare(
      `UPDATE smart_accounts
       SET status = 'paused', consecutive_404_count = ?, demoted_at = ?, demote_reason = 'auto_paused_404_x3',
           ${safeCursorCol} = ?, updated_at = ?
       WHERE LOWER(handle) = LOWER(?) AND pinned_immune = 0`,
    ).run(nextStreak, nowIso, nowIso, nowIso, clean);
  } else {
    intelDb.prepare(
      `UPDATE smart_accounts SET consecutive_404_count = ?, ${safeCursorCol} = ?, updated_at = ? WHERE LOWER(handle) = LOWER(?)`,
    ).run(nextStreak, nowIso, nowIso, clean);
  }
  return { autoPaused, streak: nextStreak };
}

export function addManualSmartAccount(
  intelDb: DatabaseSync,
  input: {
    handle: string; tier?: string; entity_type?: string; display_name?: string; note?: string;
    pinned_immune?: boolean; status?: 'active' | 'probation';
    role_axis?: string; chain_tags?: string[]; play_tags?: string[]; social_circle?: string;
  },
  nowIso = new Date().toISOString(),
): {
  handle: string; tier: string; entity_type: string; status: string; created: boolean;
  scout_power_score: number; role_axis: string; chain_tags: string[]; play_tags: string[]; social_circle: string;
} {
  ensurePod1SmartAccountSchema(intelDb);
  const clean = extractHandleString(input.handle);
  if (!clean || HARD_INFRA_HANDLES.has(clean) || isDisabledSmartAccountHandle(clean)) {
    throw new Error(`Invalid or infra handle: ${input.handle}`);
  }
  const tierRaw = String(input.tier || 'A').trim().toUpperCase();
  const tier = tierRaw === 'S' || tierRaw === 'B' ? tierRaw : 'A';
  const explicitRoleAxis = normalizeRoleAxis(input.role_axis);
  const validTypes = new Set(['vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder', 'community_hunter', 'sensor']);
  const entRaw = String(input.entity_type || '').trim().toLowerCase();
  const inferred = inferScoutFiveAxisProfile({
    handle: clean, entityType: validTypes.has(entRaw) ? entRaw : undefined, backgroundNote: input.note || '',
    verifiedInstitution: entRaw === 'vc_fund', verifiedFounder: entRaw === 'founder_builder', verifiedOfficial: entRaw === 'chain_official',
  });
  const roleAxis = explicitRoleAxis ?? inferred.roleAxis;
  const entityType = validTypes.has(entRaw) ? entRaw : mapRoleAxisToLegacyEntityType(roleAxis);
  const chainTags = Array.isArray(input.chain_tags) && input.chain_tags.length > 0 ? input.chain_tags : inferred.chainTags;
  const playTags = Array.isArray(input.play_tags) && input.play_tags.length > 0 ? input.play_tags : inferred.playTags;
  const socialCircle = String(input.social_circle || '').trim() || inferred.socialCircle;
  const ownerCustomized = Boolean(explicitRoleAxis || input.chain_tags?.length || input.play_tags?.length || input.social_circle?.trim()) ? 1 : 0;
  const pinned = input.pinned_immune || PINNED_SEED_HANDLES.has(clean) ? 1 : 0;
  const status = input.status === 'probation' ? 'probation' : 'active';
  const powerScore = computeScoutPowerScore({ handle: clean, roleAxis, entityType, pinnedImmune: pinned === 1 }).score;

  const existing = intelDb.prepare(`SELECT handle FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1`).get(clean) as { handle?: string } | undefined;
  if (existing?.handle) {
    intelDb.prepare(
      `UPDATE smart_accounts
       SET status = ?, tier = ?, entity_type = ?, scout_power_score = MAX(scout_power_score, ?), weight = MAX(weight, ?),
           role_axis = ?, chain_tags_json = ?, play_tags_json = ?, social_circle = ?,
           owner_customized = MAX(owner_customized, ?), pinned_immune = MAX(pinned_immune, ?),
           consecutive_404_count = 0, demote_reason = '',
           background_note = COALESCE(NULLIF(?, ''), background_note), updated_at = ?
       WHERE LOWER(handle) = LOWER(?)`,
    ).run(status, tier, entityType, powerScore, powerScore, roleAxis, JSON.stringify(chainTags), JSON.stringify(playTags), socialCircle, ownerCustomized, pinned, String(input.note || '').slice(0, 240), nowIso, clean);
    return { handle: clean, tier, entity_type: entityType, status, created: false, scout_power_score: powerScore, role_axis: roleAxis, chain_tags: chainTags, play_tags: playTags, social_circle: socialCircle };
  }

  intelDb.prepare(
    `INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, scout_power_score, pinned_immune, entity_type,
      role_axis, chain_tags_json, play_tags_json, social_circle, hygiene_tier, owner_customized,
      background_note, following_head_json, last_scanned_at, created_at, updated_at
    ) VALUES (?, ?, ?, 'owner_added', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '', ?, ?)`,
  ).run(clean, String(input.display_name || clean).slice(0, 80), status, tier, powerScore, powerScore, pinned, entityType, roleAxis, JSON.stringify(chainTags), JSON.stringify(playTags), socialCircle, inferred.hygieneTier, ownerCustomized, String(input.note || '').slice(0, 240), nowIso, nowIso);
  return { handle: clean, tier, entity_type: entityType, status, created: true, scout_power_score: powerScore, role_axis: roleAxis, chain_tags: chainTags, play_tags: playTags, social_circle: socialCircle };
}

export interface SmartMoneyLifecycleOptions {
  skipPinningRecompute?: boolean;
  onChunkYield?: () => void;
}

function runLifecycleCoreSteps(
  intelDb: DatabaseSync,
  nowIso: string,
  hunters: ReadonlyArray<{ h: string; win_cnt: number }>,
): SmartMoneyLifecycleSummary {
  const out: SmartMoneyLifecycleSummary = {
    founders_auto_added: 0, probation_hunters_added: 0,
    promoted_probation_to_b: 0, promoted_b_to_a: 0, demoted_to_probation: 0, added_handles: [],
  };

  const insertAuto = intelDb.prepare(
    `INSERT OR IGNORE INTO smart_accounts (
      handle, display_name, status, role, tier, weight, pinned_immune, entity_type,
      background_note, following_head_json, last_scanned_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', '', ?, ?)`,
  );

  // 1. Auto-Induction #1: Bidirectionally verified S/A project founders -> active founder_builder (B, non-pinned)
  try {
    const founders = intelDb.prepare(
      `SELECT DISTINCT LOWER(m.person_handle) AS h, m.display_name, m.project_handle
       FROM project_team_members m
       INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
       WHERE m.bidirectional_verified = 1 AND m.confidence >= 80
         AND p.pool_tier IN ('featured', 'tracked') AND UPPER(p.grade) IN ('S', 'A')
         AND NOT EXISTS (SELECT 1 FROM smart_accounts s WHERE LOWER(s.handle) = LOWER(m.person_handle))
       LIMIT 10`,
    ).all() as Array<{ h: string; display_name?: string; project_handle?: string }>;
    for (const f of founders) {
      const clean = extractHandleString(f.h);
      if (!clean || HARD_INFRA_HANDLES.has(clean) || isDisabledSmartAccountHandle(clean)) continue;
      const r = insertAuto.run(clean, f.display_name || clean, 'active', 'founder_auto', 'B', 50, 0, 'founder_builder', `Verified founder from S/A project @${f.project_handle || ''}`, nowIso, nowIso);
      if (Number(r.changes || 0) > 0) { out.founders_auto_added += 1; out.added_handles.push(clean); }
    }
  } catch { /* ignore minimal test DB */ }

  // 2. Auto-Induction #2: Early winner reverse-discovery from scout_mentions -> probation (B)
  try {
    for (const hu of hunters) {
      if (out.probation_hunters_added >= 10) break;
      const clean = extractHandleString(hu.h);
      if (!clean || HARD_INFRA_HANDLES.has(clean) || isDisabledSmartAccountHandle(clean) || clean === 'farcaster_directory') continue;
      const exists = intelDb.prepare(`SELECT 1 FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1`).get(clean);
      if (exists) continue;
      const r = insertAuto.run(clean, clean, 'probation', 'auto_probation', 'B', 42, 0, 'community_hunter', `Reverse-discovered early hunter (${hu.win_cnt} S/good hits)`, nowIso, nowIso);
      if (Number(r.changes || 0) > 0) { out.probation_hunters_added += 1; out.added_handles.push(clean); }
    }
  } catch { /* ignore minimal test DB */ }

  // 3. Auto-Promotion: probation -> active B, and active B -> A
  try {
    const prob2b = intelDb.prepare(
      `UPDATE smart_accounts SET status = 'active', tier = 'B', weight = MAX(weight, 55), demote_reason = '', updated_at = ?
       WHERE status = 'probation' AND LOWER(handle) IN (
         SELECT LOWER(handle) FROM compounding_source_scores WHERE early_hits >= 1 AND noise_ratio < 0.40
       )`,
    ).run(nowIso);
    out.promoted_probation_to_b = Number(prob2b.changes || 0);

    const b2a = intelDb.prepare(
      `UPDATE smart_accounts SET tier = 'A', weight = MAX(weight, 72), updated_at = ?
       WHERE status = 'active' AND UPPER(tier) = 'B' AND LOWER(handle) IN (
         SELECT LOWER(handle) FROM compounding_source_scores WHERE sample_count >= 5 AND early_hits >= 2 AND noise_ratio <= 0.30
       )`,
    ).run(nowIso);
    out.promoted_b_to_a = Number(b2a.changes || 0);
  } catch { /* ignore */ }

  // 4. Auto-Demotion: unprotected high-noise active -> probation (weight x0.35 via watery class)
  try {
    const noisy = intelDb.prepare(
      `SELECT s.handle, s.entity_type, s.tier, s.pinned_immune
       FROM smart_accounts s
       INNER JOIN compounding_source_scores c ON LOWER(c.handle) = LOWER(s.handle)
       WHERE s.status = 'active' AND s.pinned_immune = 0 AND UPPER(s.tier) != 'S'
         AND c.sample_count >= 5 AND c.noise_ratio >= 0.55 AND c.wilson_lower_95 < 0.12`,
    ).all() as Array<{ handle: string; entity_type: string; tier: string; pinned_immune: number }>;
    const toDemote = noisy.filter(
      (n) => !PINNED_SEED_HANDLES.has(n.handle.toLowerCase()) && !PROTECTED_ENTITIES.has(String(n.entity_type || '').toLowerCase()),
    );
    if (toDemote.length > 0) {
      const demoteStmt = intelDb.prepare(
        `UPDATE smart_accounts SET status = 'probation', demoted_at = ?, demote_reason = 'auto_probation_high_noise', updated_at = ?
         WHERE handle = ? AND pinned_immune = 0`,
      );
      for (const slice of chunkArray(toDemote, 80)) {
        runInTx(intelDb, () => {
          for (const n of slice) {
            const r = demoteStmt.run(nowIso, nowIso, n.handle);
            if (Number(r.changes || 0) > 0) out.demoted_to_probation += 1;
          }
        });
      }
    }
  } catch { /* ignore */ }

  return out;
}

export function runSmartMoneyLifecycleOnce(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  opts: SmartMoneyLifecycleOptions = {},
): SmartMoneyLifecycleSummary {
  ensurePod1SmartAccountSchema(intelDb);
  const nowIso = new Date(nowMs).toISOString();
  let hunters: Array<{ h: string; win_cnt: number }> = [];
  try { hunters = loadWinnerEarlyHuntersIndexed(intelDb, 15); } catch { /* ignore */ }
  const out = runLifecycleCoreSteps(intelDb, nowIso, hunters);
  try {
    syncPinnedFoundersAndEcosystemStaff(intelDb, nowIso, { skipRecompute: Boolean(opts.skipPinningRecompute) });
  } catch { /* minimal schema */ }
  return out;
}

export async function runSmartMoneyLifecycleOnceAsync(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  opts: SmartMoneyLifecycleOptions = {},
): Promise<SmartMoneyLifecycleSummary> {
  ensurePod1SmartAccountSchema(intelDb);
  const nowIso = new Date(nowMs).toISOString();
  let hunters: Array<{ h: string; win_cnt: number }> = [];
  try {
    hunters = await loadWinnerEarlyHuntersIndexedAsync(intelDb, 15, { onChunkYield: opts.onChunkYield });
  } catch { /* ignore */ }
  await yieldToEventLoop();
  opts.onChunkYield?.();
  const out = runLifecycleCoreSteps(intelDb, nowIso, hunters);
  await yieldToEventLoop();
  opts.onChunkYield?.();
  try {
    await syncPinnedFoundersAndEcosystemStaffAsync(intelDb, nowIso, {
      skipRecompute: Boolean(opts.skipPinningRecompute),
      onChunkYield: opts.onChunkYield,
    });
  } catch { /* minimal schema */ }
  return out;
}
