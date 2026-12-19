/**
 * Pod 1 Smart Account 5-Axis Schema Sync, Unified 0–100 Power Score Recomputation,
 * Background X Auto-Profiling & Social Website Leak Cleaner (`<220 lines`).
 * NEVER demotes stealth pre-website projects when clearing social URLs from `website_url`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { PINNED_SEED_HANDLES } from '@reson/core';
import {
  computeScoutPowerScore,
  computeWatcherQualityScore,
  inferScoutFiveAxisProfile,
  mapRoleAxisToLegacyEntityType,
  normalizeRoleAxis,
  sanitizeScoutOrgTitle,
} from '@reson/tools';
import { ensureV21RadarColumns } from './radar-tier-allocator.js';
import {
  loadRecomputeContext,
  loadRecomputeContextAsync,
  parseNonEmptyJsonArray,
  type RawSmartAccountRow,
  type RecomputeContext,
} from './pod1-scout-profile-context.js';
import { yieldToEventLoop } from '../domain/event-loop-yield.js';
export { cleanSocialWebsiteLeaks, hydrateNewSmartAccountsOnce } from './pod1-scout-hydration.js';

const FIVE_AXIS_DDL = [
  `ALTER TABLE smart_accounts ADD COLUMN scout_power_score REAL NOT NULL DEFAULT 0`,
  `ALTER TABLE smart_accounts ADD COLUMN role_axis TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE smart_accounts ADD COLUMN chain_tags_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE smart_accounts ADD COLUMN play_tags_json TEXT NOT NULL DEFAULT '[]'`,
  `ALTER TABLE smart_accounts ADD COLUMN social_circle TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE smart_accounts ADD COLUMN hygiene_tier TEXT NOT NULL DEFAULT 'normal'`,
  `ALTER TABLE smart_accounts ADD COLUMN owner_customized INTEGER NOT NULL DEFAULT 0`,
];

const ensuredFiveAxisDbs = new WeakSet<DatabaseSync>();

function runInTx<T>(db: DatabaseSync, fn: () => T): T {
  let began = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    began = true;
  } catch { /* already in tx */ }
  try {
    const res = fn();
    if (began) db.exec('COMMIT');
    return res;
  } catch (err) {
    if (began) {
      try { db.exec('ROLLBACK'); } catch { /* ignore */ }
    }
    throw err;
  }
}

export function ensureSmartAccountFiveAxisColumns(intelDb: DatabaseSync): void {
  if (ensuredFiveAxisDbs.has(intelDb)) return;
  for (const ddl of FIVE_AXIS_DDL) {
    try { intelDb.exec(ddl); } catch { /* column already exists */ }
  }
  ensureV21RadarColumns(intelDb);
  ensuredFiveAxisDbs.add(intelDb);
}

export interface RecomputeSmartAccountsSummary {
  updated: number;
  distribution: {
    elite_75_plus: number;
    strong_50_74: number;
    mid_25_49: number;
    low_under_25: number;
  };
  topScored: Array<{
    handle: string;
    score: number;
    roleAxis: string;
    socialCircle: string;
    earlyHits: number;
    sampleCount: number;
  }>;
}

const KNOWN_INSIDER_TITLES: Readonly<Record<string, string>> = Object.freeze({
  yezhang1998: 'Ye Zhang · Scroll 联合创始人',
  betty_okx: 'Betty.W. · OKX Web3 生态团队',
  owen_okx: 'Owen · OKX Web3 生态负责人',
});

type PendingWriteRow = [number, number, number, number, string, string, string, string, string, string, string, string, string];

function evaluateOneSmartAccountRow(
  r: RawSmartAccountRow,
  ctx: RecomputeContext,
  nowIso: string,
  dist: RecomputeSmartAccountsSummary['distribution'],
  ranked: RecomputeSmartAccountsSummary['topScored'],
  pendingWrites: PendingWriteRow[],
): void {
  const hLower = r.handle.toLowerCase();
  const css = ctx.scoreMap.get(hLower);
  const earlyHits = Math.max(css?.earlyHits ?? 0, Number(r.hit_count || 0) + Number(r.delta_hit_count || 0));
  const sampleCount = Math.max(css?.sampleCount ?? 0, Number(r.total_followed || 0), earlyHits);
  const wilsonLower95 = css?.wilson ?? 0;
  const noiseRatio = css?.noiseRatio ?? 0;
  const preserveOwner = Number(r.owner_customized || 0) === 1 || r.role === 'owner_added';
  const rawEt = String(r.entity_type || '').toLowerCase();
  const trustedEntityType = preserveOwner || !['vc_fund', 'founder_builder'].includes(rawEt) ? rawEt : '';
  const slotType = String(r.slot_type || 'core').trim().toLowerCase();
  const isPreMainnetWatch = slotType === 'pre_mainnet_watch';
  const isPreMainnetIncubated = slotType === 'pre_mainnet_incubated';
  const isChainL1 = !isPreMainnetWatch && !isPreMainnetIncubated && ctx.verifiedOfficials.has(hLower);
  const isPinned = Number(r.pinned_immune || 0) === 1 || PINNED_SEED_HANDLES.has(hLower);
  const effectiveOrgTitle = String(r.org_or_title || '').trim() || KNOWN_INSIDER_TITLES[hLower] || '';
  const inferred = inferScoutFiveAxisProfile({
    handle: r.handle, displayName: r.display_name, bio: r.bio, entityType: trustedEntityType, role: r.role,
    staffRole: r.staff_role, pinnedImmune: isPinned,
    slotType, isUnvettedPreMainnetProject: isPreMainnetWatch,
    clusterTag: r.cluster_tag, ecosystemSlug: r.ecosystem_slug, ecosystemsJson: r.ecosystems_json,
    scoutStyle: r.scout_style, orgOrTitle: effectiveOrgTitle, backgroundNote: r.background_note,
    followingCount: r.following_count, sampleCount, noiseRatio,
    observedChains: ctx.observedChainsMap.get(hLower) ?? [],
    verifiedFounder: !isPreMainnetWatch && (ctx.verifiedFounders.has(hLower) || isChainL1),
    verifiedOfficial: !isPreMainnetWatch && (isChainL1 || rawEt === 'chain_official'),
  });

  const existingChains = parseNonEmptyJsonArray(r.chain_tags_json);
  const existingPlays = parseNonEmptyJsonArray(r.play_tags_json);
  const roleAxis = isPreMainnetWatch
    ? inferred.roleAxis
    : ((preserveOwner && normalizeRoleAxis(r.role_axis)) || inferred.roleAxis);
  const nextEntityType = !isPreMainnetWatch && preserveOwner ? r.entity_type : mapRoleAxisToLegacyEntityType(roleAxis);
  const cleanOrgTitle = preserveOwner ? effectiveOrgTitle : sanitizeScoutOrgTitle(effectiveOrgTitle, nextEntityType);
  const chainTags = preserveOwner && existingChains.length > 0 ? existingChains : inferred.chainTags;
  const playTags = preserveOwner && existingPlays.length > 0 ? existingPlays : inferred.playTags;
  const socialCircle = !isPreMainnetWatch && preserveOwner && r.social_circle.trim() ? r.social_circle.trim() : inferred.socialCircle;

  const isSTierAuthority =
    String(r.tier || '').trim().toUpperCase() === 'S' &&
    ['vc_angel', 'founder_builder', 'eco_official', 'launchpad_scout'].includes(roleAxis);
  const isVerifiedAuthority =
    !isPreMainnetWatch &&
    !isPreMainnetIncubated &&
    r.status !== 'rejected' &&
    r.status !== 'demoted' &&
    (isChainL1 || isSTierAuthority);
  const legacyScored = computeScoutPowerScore({
    handle: r.handle, roleAxis, entityType: nextEntityType, pinnedImmune: isPinned,
    isVerifiedAuthority, slotType, isUnvettedPreMainnetProject: isPreMainnetWatch,
    earlyHits: isPreMainnetIncubated ? 0 : earlyHits,
    sampleCount: isPreMainnetIncubated ? 0 : sampleCount,
    wilsonLower95: isPreMainnetIncubated ? 0 : wilsonLower95,
    noiseRatio: isPreMainnetIncubated ? 0 : noiseRatio,
    deltaHitCount: isPreMainnetIncubated ? 0 : r.delta_hit_count,
    avgLeadHours: isPreMainnetIncubated ? 0 : (css?.avgLeadHours ?? 0),
    followingCount: r.following_count,
  });
  const wq = computeWatcherQualityScore({
    handle: r.handle, displayName: r.display_name, bio: r.bio, orgOrTitle: cleanOrgTitle,
    backgroundNote: r.background_note, roleAxis, entityType: nextEntityType, role: r.role,
    pinnedImmune: isPinned, ownerCustomized: preserveOwner,
    verifiedFounder: !isPreMainnetWatch && ctx.verifiedFounders.has(hLower),
    verifiedOfficial: !isPreMainnetWatch && (isChainL1 || rawEt === 'chain_official'),
    wilsonLower95: isPreMainnetIncubated ? 0 : wilsonLower95,
    earlyHits: isPreMainnetIncubated ? 0 : earlyHits,
    earlySub3kHits: isPreMainnetIncubated ? 0 : (ctx.sub3kHitsMap.get(hLower) ?? 0),
    deltaHitCount: isPreMainnetIncubated ? 0 : r.delta_hit_count,
    avgLeadHours: isPreMainnetIncubated ? 0 : (css?.avgLeadHours ?? 0),
    followingCount: r.following_count, sampleCount, noiseRatio,
    avgPromoScore: ctx.promoAvgMap.get(hLower) ?? 0,
    shillClusterCount: ctx.shillCntMap.get(hLower) ?? 0,
  });
  const finalScore = wq.web3Purity === 0
    ? 0
    : (isVerifiedAuthority && (isChainL1 || earlyHits > 0) ? Math.max(wq.score, legacyScored.score) : wq.score);
  const scored = { score: finalScore };
  const nextChainsJson = JSON.stringify(chainTags);
  const nextPlaysJson = JSON.stringify(playTags);

  const changed =
    Number(r.scout_power_score) !== scored.score ||
    Number(r.watcher_quality_score) !== wq.score ||
    Number(r.web3_purity) !== wq.web3Purity ||
    r.role_axis !== roleAxis ||
    r.entity_type !== nextEntityType ||
    r.org_or_title !== cleanOrgTitle ||
    r.chain_tags_json !== nextChainsJson ||
    r.play_tags_json !== nextPlaysJson ||
    r.social_circle !== socialCircle ||
    r.hygiene_tier !== wq.hygieneTier;
  if (changed) {
    pendingWrites.push([
      scored.score, wq.score, wq.web3Purity, scored.score, roleAxis, nextEntityType, cleanOrgTitle,
      nextChainsJson, nextPlaysJson, socialCircle, wq.hygieneTier, nowIso, r.handle,
    ]);
  }

  if (scored.score >= 75) dist.elite_75_plus += 1;
  else if (scored.score >= 50) dist.strong_50_74 += 1;
  else if (scored.score >= 25) dist.mid_25_49 += 1;
  else dist.low_under_25 += 1;

  if (r.status === 'active' || r.status === 'probation') {
    ranked.push({ handle: r.handle, score: scored.score, roleAxis, socialCircle, earlyHits, sampleCount });
  }
}

export function recomputeAllSmartAccountProfilesAndScores(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): RecomputeSmartAccountsSummary {
  ensureSmartAccountFiveAxisColumns(intelDb);
  const ctx = loadRecomputeContext(intelDb);
  const upd = intelDb.prepare(
    `UPDATE smart_accounts
     SET scout_power_score = ?, watcher_quality_score = ?, web3_purity = ?, weight = ?,
         role_axis = ?, entity_type = ?, org_or_title = ?,
         chain_tags_json = ?, play_tags_json = ?, social_circle = ?, hygiene_tier = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const dist = { elite_75_plus: 0, strong_50_74: 0, mid_25_49: 0, low_under_25: 0 };
  const ranked: RecomputeSmartAccountsSummary['topScored'] = [];
  const pendingWrites: PendingWriteRow[] = [];

  for (const r of ctx.rows) {
    evaluateOneSmartAccountRow(r, ctx, nowIso, dist, ranked, pendingWrites);
  }
  if (pendingWrites.length > 0) {
    runInTx(intelDb, () => {
      for (const params of pendingWrites) upd.run(...params);
    });
  }
  ranked.sort((a, b) => b.score - a.score || b.earlyHits - a.earlyHits);
  return { updated: ctx.rows.length, distribution: dist, topScored: ranked.slice(0, 10) };
}

export async function recomputeAllSmartAccountProfilesAndScoresAsync(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
  chunkSize = 80,
  opts: { batchSize?: number; onChunkYield?: () => void } = {},
): Promise<RecomputeSmartAccountsSummary> {
  await yieldToEventLoop();
  ensureSmartAccountFiveAxisColumns(intelDb);
  const ctx = await loadRecomputeContextAsync(intelDb, opts);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const upd = intelDb.prepare(
    `UPDATE smart_accounts
     SET scout_power_score = ?, watcher_quality_score = ?, web3_purity = ?, weight = ?,
         role_axis = ?, entity_type = ?, org_or_title = ?,
         chain_tags_json = ?, play_tags_json = ?, social_circle = ?, hygiene_tier = ?, updated_at = ?
     WHERE handle = ?`,
  );
  const dist = { elite_75_plus: 0, strong_50_74: 0, mid_25_49: 0, low_under_25: 0 };
  const ranked: RecomputeSmartAccountsSummary['topScored'] = [];
  const pendingWrites: PendingWriteRow[] = [];
  const safeChunk = Math.max(40, Math.floor(chunkSize));

  for (let i = 0; i < ctx.rows.length; i += 1) {
    evaluateOneSmartAccountRow(ctx.rows[i]!, ctx, nowIso, dist, ranked, pendingWrites);
    if ((i + 1) % safeChunk === 0) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  for (let i = 0; i < pendingWrites.length; i += 80) {
    const slice = pendingWrites.slice(i, i + 80);
    runInTx(intelDb, () => {
      for (const params of slice) upd.run(...params);
    });
    if (i + 80 < pendingWrites.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  ranked.sort((a, b) => b.score - a.score || b.earlyHits - a.earlyHits);
  await yieldToEventLoop();
  return { updated: ctx.rows.length, distribution: dist, topScored: ranked.slice(0, 10) };
}
