/**
 * Reson V2.1 — Active Radar Tier Allocator & Cadence Selector (`<= 300` lines).
 * Divides `smart_accounts` into 4 role-based active radar tiers plus `'vault_only'`,
 * with a dedicated high-frequency Launchpad Hunter quota inside `elite_hunter` (2m follow / 90s tweet)
 * gated strictly by `web3_purity = 1`, non-institutional role, and non-watery/non-noisy SSOT checks.
 */

import type { DatabaseSync } from 'node:sqlite';
import { PINNED_SEED_HANDLES, isDisabledSmartAccountHandle, resolveV3AccountPollPolicy } from '@reson/core';
import {
  ACTIVE_RADAR_TIERS,
  RADAR_TIER_POLL_INTERVALS_MS,
  classifyScoutNoiseRisk,
  classifyWeb3Purity,
  type RadarTier,
} from '@reson/tools';
import {
  cleanMisassignedPinnedImmune,
  cleanMisassignedPinnedImmuneAsync,
  enforceDisabledSmartAccountsOnce,
  ensureV21RadarColumns,
  runRadarTx,
  type EnforceDisabledSmartAccountsSummary,
} from './radar-pinned-sanitizer.js';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

export {
  cleanMisassignedPinnedImmune,
  enforceDisabledSmartAccountsOnce,
  ensureV21RadarColumns,
  type EnforceDisabledSmartAccountsSummary,
};

export const VALID_RADAR_TIERS = new Set<string>([...ACTIVE_RADAR_TIERS, 'vault_only']);

export const LAUNCHPAD_HUNTER_PLAY_TAGS = new Set(['launchpad_snipe', 'ai_agent_meme']);
export const LAUNCHPAD_HUNTER_ELITE_QUOTA = 60;

export const RADAR_TIER_QUOTAS: Readonly<Record<Exclude<RadarTier, 'vault_only'>, number>> = Object.freeze({
  elite_hunter: 220,
  vc_ecosystem: 70,
  founder_builder: 100,
  probation_kol: 80,
});

const INSTITUTIONAL_OR_SENSOR_ENTITY_TYPES = new Set([
  'vc_fund', 'chain_official', 'launchpad_exchange', 'sensor',
]);
const INSTITUTIONAL_OR_SENSOR_ROLE_AXES = new Set([
  'vc_angel', 'eco_official', 'wire_sensor',
]);

export interface RadarTierSummaryDto {
  active_radar_total: number;
  elite_hunter: number;
  vc_ecosystem: number;
  founder_builder: number;
  probation_kol: number;
  vault_only_total: number;
  by_tier: {
    elite_hunter: number;
    vc_ecosystem: number;
    founder_builder: number;
    probation_kol: number;
    vault_only: number;
  };
}

export interface RadarTierAssignmentSummary {
  cleaned_pinned_immune: number;
  active_radar_total: number;
  vault_only_total: number;
  demoted_to_vault: number;
  launchpad_hunter_quota_used?: number;
  by_tier: Record<RadarTier, number>;
}

interface RadarSmartAccountRow {
  handle: string; status: string; tier: string; role: string; pinned_immune: number;
  entity_type: string; role_axis: string; display_name: string; bio: string;
  org_or_title: string; background_note: string; owner_customized: number;
  web3_purity: number; quality_score: number;
  radar_tier: string; radar_manual_override: number; stored_hits: number;
  play_tags_json: string; following_count: number; hygiene_tier: string;
  signal_role: string; trusted_qualified_at: string | null; is_low_follower_early_finder: number;
}

export function normalizeRadarTier(raw: unknown): RadarTier | null {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_RADAR_TIERS.has(s) ? (s as RadarTier) : null;
}

function parsePlayTags(rawJson: string | null | undefined): string[] {
  try {
    const arr = JSON.parse(String(rawJson || '[]')) as unknown;
    return Array.isArray(arr) ? arr.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

/**
 * Pure SSOT eligibility check for the Launchpad Hunter dedicated high-frequency quota (`elite_hunter`: 2m / 90s).
 * Strictly blocks institutional official accounts, media/wire sensors, dirty accounts, and "多/水" noisy accounts.
 */
export function isEligibleForLaunchpadHunterHighFreqQuota(input: {
  web3Purity: 0 | 1;
  entityType?: string | null;
  roleAxis?: string | null;
  playTags?: ReadonlyArray<string>;
  isHighNoiseWatery: boolean;
}): boolean {
  if (input.web3Purity !== 1 || input.isHighNoiseWatery) return false;
  const et = String(input.entityType || '').trim().toLowerCase();
  const axis = String(input.roleAxis || '').trim().toLowerCase();
  if (INSTITUTIONAL_OR_SENSOR_ENTITY_TYPES.has(et)) return false;
  if (INSTITUTIONAL_OR_SENSOR_ROLE_AXES.has(axis)) return false;
  const tags = input.playTags ?? [];
  return tags.some((t) => LAUNCHPAD_HUNTER_PLAY_TAGS.has(String(t || '').trim().toLowerCase()));
}

function loadRadarSmartAccounts(intelDb: DatabaseSync): RadarSmartAccountRow[] {
  const cols = new Set(
    (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>).map((c) =>
      String(c.name || '').toLowerCase(),
    ),
  );
  const playTagsSql = cols.has('play_tags_json') ? `COALESCE(play_tags_json, '[]')` : `'[]'`;
  const followingSql = cols.has('following_count') ? `COALESCE(following_count, 0)` : `0`;
  const hygieneSql = cols.has('hygiene_tier') ? `COALESCE(hygiene_tier, 'normal')` : `'normal'`;
  const sigRoleSql = cols.has('signal_role') ? `COALESCE(signal_role, 'standard')` : `'standard'`;
  const qualSql = cols.has('trusted_qualified_at') ? `trusted_qualified_at` : `NULL`;
  const lowFinderSql = cols.has('is_low_follower_early_finder') ? `COALESCE(is_low_follower_early_finder, 0)` : `0`;
  return intelDb
    .prepare(
      `SELECT handle, status, tier, role, COALESCE(pinned_immune, 0) AS pinned_immune,
              COALESCE(entity_type, 'community_hunter') AS entity_type,
              COALESCE(role_axis, '') AS role_axis,
              COALESCE(display_name, '') AS display_name,
              COALESCE(bio, '') AS bio,
              COALESCE(org_or_title, '') AS org_or_title,
              COALESCE(background_note, '') AS background_note,
              COALESCE(owner_customized, 0) AS owner_customized,
              COALESCE(web3_purity, 1) AS web3_purity,
              COALESCE(watcher_quality_score, scout_power_score, weight, 0) AS quality_score,
              COALESCE(radar_tier, 'vault_only') AS radar_tier,
              COALESCE(radar_manual_override, 0) AS radar_manual_override,
              COALESCE(hit_count, 0) + COALESCE(delta_hit_count, 0) AS stored_hits,
              ${playTagsSql} AS play_tags_json,
              ${followingSql} AS following_count,
              ${hygieneSql} AS hygiene_tier,
              ${sigRoleSql} AS signal_role,
              ${qualSql} AS trusted_qualified_at,
              ${lowFinderSql} AS is_low_follower_early_finder
       FROM smart_accounts`,
    )
    .all() as unknown as RadarSmartAccountRow[];
}

type RadarNoiseMap = Map<string, { earlyHits: number; noiseRatio: number; sampleCount: number }>;

function loadRadarNoiseMap(intelDb: DatabaseSync): RadarNoiseMap {
  const noiseMap: RadarNoiseMap = new Map();
  try {
    for (const r of intelDb
      .prepare(`SELECT LOWER(handle) AS h, early_hits, noise_ratio, sample_count FROM compounding_source_scores`)
      .all() as Array<{ h?: string; early_hits?: number; noise_ratio?: number; sample_count?: number }>) {
      if (r.h) {
        noiseMap.set(r.h, {
          earlyHits: Number(r.early_hits || 0),
          noiseRatio: Number(r.noise_ratio || 0),
          sampleCount: Number(r.sample_count || 0),
        });
      }
    }
  } catch { /* minimal schema */ }
  return noiseMap;
}

interface RadarAllocationState {
  demotedToVault: number;
  launchpadHunterCandidates: RadarSmartAccountRow[];
  buckets: Record<Exclude<RadarTier, 'vault_only'>, RadarSmartAccountRow[]>;
  finalTierByHandle: Map<string, RadarTier>;
  newlyMarkedDirty: Set<string>;
}

function pushToStandardRadarBucket(
  buckets: Record<Exclude<RadarTier, 'vault_only'>, RadarSmartAccountRow[]>,
  r: RadarSmartAccountRow,
): void {
  const axis = String(r.role_axis || '').toLowerCase();
  const rawEt = String(r.entity_type || '').toLowerCase();
  const et = rawEt === 'founder' ? 'founder_builder' : rawEt;
  const isInstOrOfficial =
    axis === 'vc_angel' || axis === 'eco_official' || axis === 'launchpad_scout' ||
    ['vc_fund', 'chain_official', 'launchpad_exchange'].includes(et);
  const isFounder = axis === 'founder_builder' || et === 'founder_builder';
  const isSensorOrKol = r.status === 'probation' || axis === 'alpha_kol' || axis === 'wire_sensor' || et === 'sensor';

  const v3Policy = resolveV3AccountPollPolicy({
    handle: r.handle, signalRole: r.signal_role, trustedQualifiedAt: r.trusted_qualified_at,
    isLowFollowerEarlyFinder: r.is_low_follower_early_finder, entityType: et, roleAxis: axis,
  });
  if (v3Policy.signalRole === 'vc_institution' || isInstOrOfficial) { buckets.vc_ecosystem.push(r); return; }
  if (isFounder) { buckets.founder_builder.push(r); return; }
  if (v3Policy.signalRole === 'catchup_scout' || isSensorOrKol) { buckets.probation_kol.push(r); return; }
  if (v3Policy.prioritizeFollowDelta) { buckets.elite_hunter.push(r); return; }
  buckets.elite_hunter.push(r);
}

function classifyOneRadarRow(r: RadarSmartAccountRow, noiseMap: RadarNoiseMap, state: RadarAllocationState): void {
  const h = r.handle.toLowerCase();
  const isPinned = Number(r.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(h);
  const isManual = Number(r.radar_manual_override || 0) === 1;
  const css = noiseMap.get(h);
  const earlyHits = Math.max(css?.earlyHits ?? 0, Number(r.stored_hits || 0));
  const noiseRatio = css?.noiseRatio ?? 0;
  const sampleCount = Math.max(css?.sampleCount ?? 0, earlyHits);
  const isOwner = String(r.role || '').toLowerCase() === 'owner_added' || Number(r.owner_customized || 0) === 1;
  const storedPurity = Number(r.web3_purity ?? 1);
  const livePurity: 0 | 1 = storedPurity === 0
    ? 0
    : classifyWeb3Purity({
        handle: h, displayName: r.display_name, bio: r.bio, orgOrTitle: r.org_or_title,
        backgroundNote: r.background_note, role: r.role, earlyHits, sampleCount, ownerCustomized: isOwner,
        verifiedOfficial: String(r.entity_type || '').toLowerCase() === 'chain_official',
        requireWeb3Evidence: true,
      }).web3Purity;
  if (livePurity === 0 && storedPurity !== 0) state.newlyMarkedDirty.add(r.handle);
  const activeEligible = r.status === 'active' || r.status === 'probation';

  if (isDisabledSmartAccountHandle(h) || livePurity === 0 || !activeEligible) {
    state.finalTierByHandle.set(r.handle, 'vault_only');
    if (r.radar_tier !== 'vault_only') state.demotedToVault += 1;
    return;
  }

  if (isManual) {
    state.finalTierByHandle.set(r.handle, normalizeRadarTier(r.radar_tier) ?? 'vault_only');
    return;
  }

  const noiseRisk = classifyScoutNoiseRisk({
    followingCount: r.following_count,
    roleAxis: r.role_axis,
    entityType: r.entity_type,
    pinnedImmune: isPinned,
    noiseRatio,
    sampleCount,
    hygieneTier: r.hygiene_tier,
  });
  const playTags = parsePlayTags(r.play_tags_json);
  const qualifiesLaunchpadQuota = isEligibleForLaunchpadHunterHighFreqQuota({
    web3Purity: livePurity,
    entityType: r.entity_type,
    roleAxis: r.role_axis,
    playTags,
    isHighNoiseWatery: noiseRisk.isHighNoiseWatery,
  });

  if (qualifiesLaunchpadQuota) {
    state.launchpadHunterCandidates.push(r);
    return;
  }

  const score = Number(r.quality_score || 0);
  if (!isPinned && ((score < 35 && r.status !== 'probation') || (sampleCount >= 8 && noiseRatio >= 0.65 && earlyHits === 0))) {
    state.finalTierByHandle.set(r.handle, 'vault_only');
    if (r.radar_tier !== 'vault_only') state.demotedToVault += 1;
    return;
  }

  pushToStandardRadarBucket(state.buckets, r);
}

function finalizeRadarAllocations(
  rows: ReadonlyArray<RadarSmartAccountRow>,
  state: RadarAllocationState,
): { counts: Record<RadarTier, number>; launchpadQuotaUsed: number; updates: Array<[RadarTier, string]> } {
  // Dedicated Launchpad Hunter High-Frequency Quota inside `elite_hunter` (2m follow / 90s tweet)
  state.launchpadHunterCandidates.sort(
    (a, b) => Number(b.pinned_immune || 0) - Number(a.pinned_immune || 0) || Number(b.quality_score || 0) - Number(a.quality_score || 0),
  );
  let launchpadQuotaUsed = 0;
  for (const r of state.launchpadHunterCandidates) {
    const isPinned = Number(r.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(r.handle.toLowerCase());
    if (launchpadQuotaUsed < LAUNCHPAD_HUNTER_ELITE_QUOTA || isPinned) {
      state.finalTierByHandle.set(r.handle, 'elite_hunter');
      launchpadQuotaUsed += 1;
    } else {
      pushToStandardRadarBucket(state.buckets, r);
    }
  }

  for (const tierName of ACTIVE_RADAR_TIERS) {
    const list = state.buckets[tierName as Exclude<RadarTier, 'vault_only'>];
    // Meritocratic ranking: proven quality_score & hits win slots; pinned seeds/owner locks do not crowd out winners
    list.sort((a, b) =>
      Number(b.quality_score || 0) - Number(a.quality_score || 0) ||
      Number(b.stored_hits || 0) - Number(a.stored_hits || 0) ||
      Number(b.pinned_immune || 0) - Number(a.pinned_immune || 0),
    );
    const quota = RADAR_TIER_QUOTAS[tierName as Exclude<RadarTier, 'vault_only'>];
    for (let i = 0; i < list.length; i += 1) {
      const r = list[i]!;
      const hLow = r.handle.toLowerCase();
      const isHardCoreBypass = PINNED_SEED_HANDLES.has(hLow) || Number(r.owner_customized || 0) === 1;
      const assigned: RadarTier = i < quota || isHardCoreBypass ? tierName : 'vault_only';
      state.finalTierByHandle.set(r.handle, assigned);
      if (assigned === 'vault_only' && r.radar_tier !== 'vault_only') state.demotedToVault += 1;
    }
  }

  const counts: Record<RadarTier, number> = {
    elite_hunter: 0, vc_ecosystem: 0, founder_builder: 0, probation_kol: 0, vault_only: 0,
  };
  const updates: Array<[RadarTier, string]> = [];
  for (const r of rows) {
    const nextTier = state.finalTierByHandle.get(r.handle) ?? 'vault_only';
    counts[nextTier] += 1;
    if (nextTier !== r.radar_tier || state.newlyMarkedDirty.has(r.handle)) {
      updates.push([nextTier, r.handle]);
    }
  }
  return { counts, launchpadQuotaUsed, updates };
}

export function assignActiveRadarTiers(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): RadarTierAssignmentSummary {
  ensureV21RadarColumns(intelDb);
  const nowIso = new Date(nowMs).toISOString();
  const cleanedPinned = cleanMisassignedPinnedImmune(intelDb, nowIso);
  const noiseMap = loadRadarNoiseMap(intelDb);
  const rows = loadRadarSmartAccounts(intelDb);
  const state: RadarAllocationState = {
    demotedToVault: 0,
    launchpadHunterCandidates: [],
    buckets: { elite_hunter: [], vc_ecosystem: [], founder_builder: [], probation_kol: [] },
    finalTierByHandle: new Map(),
    newlyMarkedDirty: new Set(),
  };

  for (const r of rows) classifyOneRadarRow(r, noiseMap, state);
  const { counts, launchpadQuotaUsed, updates } = finalizeRadarAllocations(rows, state);

  if (updates.length > 0) {
    const updStmt = intelDb.prepare(`UPDATE smart_accounts SET radar_tier = ?, updated_at = ? WHERE handle = ?`);
    const updDirtyStmt = intelDb.prepare(
      `UPDATE smart_accounts
       SET radar_tier = 'vault_only', web3_purity = 0, watcher_quality_score = 0, scout_power_score = 0, updated_at = ?
       WHERE handle = ?`,
    );
    for (const slice of chunkArray(updates, 80)) {
      runRadarTx(intelDb, () => {
        for (const [nextTier, handle] of slice) {
          if (state.newlyMarkedDirty.has(handle)) updDirtyStmt.run(nowIso, handle);
          else updStmt.run(nextTier, nowIso, handle);
        }
      });
    }
  }

  const activeTotal = counts.elite_hunter + counts.vc_ecosystem + counts.founder_builder + counts.probation_kol;
  return {
    cleaned_pinned_immune: cleanedPinned,
    active_radar_total: activeTotal,
    vault_only_total: counts.vault_only,
    demoted_to_vault: state.demotedToVault,
    launchpad_hunter_quota_used: launchpadQuotaUsed,
    by_tier: counts,
  };
}

export async function assignActiveRadarTiersAsync(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  chunkSize = 120,
  opts: { onChunkYield?: () => void } = {},
): Promise<RadarTierAssignmentSummary> {
  await yieldToEventLoop();
  ensureV21RadarColumns(intelDb);
  const nowIso = new Date(nowMs).toISOString();
  const cleanedPinned = await cleanMisassignedPinnedImmuneAsync(intelDb, nowIso, {
    chunkSize,
    onChunkYield: opts.onChunkYield,
  });
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const noiseMap = loadRadarNoiseMap(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const rows = loadRadarSmartAccounts(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const state: RadarAllocationState = {
    demotedToVault: 0,
    launchpadHunterCandidates: [],
    buckets: { elite_hunter: [], vc_ecosystem: [], founder_builder: [], probation_kol: [] },
    finalTierByHandle: new Map(),
    newlyMarkedDirty: new Set(),
  };

  const safeChunk = Math.max(40, Math.floor(chunkSize));
  for (let i = 0; i < rows.length; i += 1) {
    classifyOneRadarRow(rows[i]!, noiseMap, state);
    if ((i + 1) % safeChunk === 0 && i + 1 < rows.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  const { counts, launchpadQuotaUsed, updates } = finalizeRadarAllocations(rows, state);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  if (updates.length > 0) {
    const updStmt = intelDb.prepare(`UPDATE smart_accounts SET radar_tier = ?, updated_at = ? WHERE handle = ?`);
    const updDirtyStmt = intelDb.prepare(
      `UPDATE smart_accounts
       SET radar_tier = 'vault_only', web3_purity = 0, watcher_quality_score = 0, scout_power_score = 0, updated_at = ?
       WHERE handle = ?`,
    );
    const batches = chunkArray(updates, 80);
    for (let i = 0; i < batches.length; i += 1) {
      const slice = batches[i]!;
      runRadarTx(intelDb, () => {
        for (const [nextTier, handle] of slice) {
          if (state.newlyMarkedDirty.has(handle)) updDirtyStmt.run(nowIso, handle);
          else updStmt.run(nextTier, nowIso, handle);
        }
      });
      if (i + 1 < batches.length) {
        await yieldToEventLoop();
        opts.onChunkYield?.();
      }
    }
  }

  const activeTotal = counts.elite_hunter + counts.vc_ecosystem + counts.founder_builder + counts.probation_kol;
  return {
    cleaned_pinned_immune: cleanedPinned,
    active_radar_total: activeTotal,
    vault_only_total: counts.vault_only,
    demoted_to_vault: state.demotedToVault,
    launchpad_hunter_quota_used: launchpadQuotaUsed,
    by_tier: counts,
  };
}

export function getRadarTierSummary(intelDb: DatabaseSync): RadarTierSummaryDto {
  ensureV21RadarColumns(intelDb);
  const rows = intelDb
    .prepare(`SELECT COALESCE(NULLIF(radar_tier, ''), 'vault_only') AS rt, COUNT(*) AS cnt FROM smart_accounts GROUP BY COALESCE(NULLIF(radar_tier, ''), 'vault_only')`)
    .all() as Array<{ rt?: string; cnt?: number }>;
  const map = new Map<string, number>();
  for (const r of rows) map.set(String(r.rt || 'vault_only').toLowerCase(), Number(r.cnt || 0));
  const elite_hunter = map.get('elite_hunter') ?? 0;
  const vc_ecosystem = map.get('vc_ecosystem') ?? 0;
  const founder_builder = map.get('founder_builder') ?? 0;
  const probation_kol = map.get('probation_kol') ?? 0;
  const vault_only_total = map.get('vault_only') ?? 0;
  return {
    active_radar_total: elite_hunter + vc_ecosystem + founder_builder + probation_kol,
    elite_hunter, vc_ecosystem, founder_builder, probation_kol, vault_only_total,
    by_tier: { elite_hunter, vc_ecosystem, founder_builder, probation_kol, vault_only: vault_only_total },
  };
}

export function isRadarAccountDueForLane(
  radarTierRaw: string | null | undefined,
  lastScannedIso: string | null | undefined,
  lane: 'follow' | 'tweet' | 'bio',
  nowMs: number,
  v3RoleOpts?: { signalRole?: string | null; isLowFollowerEarlyFinder?: number | boolean | null },
): boolean {
  const tier = normalizeRadarTier(radarTierRaw) ?? 'vault_only';
  if (tier === 'vault_only') return false;
  if (!lastScannedIso || !lastScannedIso.trim()) return true;
  const lastMs = Date.parse(lastScannedIso);
  if (!Number.isFinite(lastMs)) return true;
  const cfg = RADAR_TIER_POLL_INTERVALS_MS[tier];
  let intervalMs = lane === 'tweet' ? cfg.tweetMs : lane === 'bio' ? cfg.bioMs : cfg.followMs;
  if ((lane === 'follow' || lane === 'tweet') && v3RoleOpts) {
    const p = resolveV3AccountPollPolicy({ handle: '', signalRole: v3RoleOpts.signalRole, isLowFollowerEarlyFinder: v3RoleOpts.isLowFollowerEarlyFinder });
    if (p.reducedMonitoringFrequency) intervalMs = Math.max(intervalMs, p.followPollIntervalMs);
    else if (p.prioritizeFollowDelta) intervalMs = Math.min(intervalMs, p.followPollIntervalMs);
  }
  return nowMs - lastMs >= intervalMs;
}
