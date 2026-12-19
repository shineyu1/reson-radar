/**
 * Idempotent Curated Smart Accounts Sync (`curated-smart-accounts-sync.ts`).
 * Safely applies `CURATED_EARLY_BIRD_HUNTERS` (Round 1 ETH Free-Mint & BTC Ordinals)
 * onto both fresh and existing live `intel.db` files:
 * - Inserts missing curated hunters with full 5-axis taxonomy + `owner_customized = 1`
 * - Upgrades/repairs existing rows (never downgrades tier/weight, never overwrites
 *   historical stats/cursors/bios/avatars/followers, and never revives `rejected` rows)
 * - Strictly zero-write idempotent when re-run on an already-synced DB.
 */

import type { DatabaseSync } from 'node:sqlite';
import { CURATED_EARLY_BIRD_HUNTERS, isDisabledSmartAccountHandle, type CuratedSmartAccountSeed } from '@reson/core';
import { ensurePod1SmartAccountSchema } from './smart-money-lifecycle.js';

export interface SyncCuratedSmartAccountsResult {
  totalSeeds: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skippedRejected: number;
  insertedHandles: string[];
  updatedHandles: string[];
  skippedRejectedHandles: string[];
}

interface ExistingSmartAccountRow {
  handle: string;
  display_name: string;
  status: string;
  role: string;
  tier: string;
  weight: number;
  scout_power_score: number;
  pinned_immune: number;
  entity_type: string;
  role_axis: string;
  social_circle: string;
  ecosystem_slug: string;
  cluster_tag: string;
  chain_tags_json: string;
  play_tags_json: string;
  background_note: string;
  owner_customized: number;
  consecutive_404_count: number;
}

const TIER_RANK: Readonly<Record<string, number>> = { S: 3, A: 2, B: 1 };

function pickHigherTier(existingTier: string, targetTier: 'S' | 'A'): string {
  const cur = String(existingTier || '').trim().toUpperCase();
  return (TIER_RANK[cur] ?? 0) >= (TIER_RANK[targetTier] ?? 0) ? cur : targetTier;
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(parsed) ? parsed.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function mergeTags(primary: readonly string[], existing: readonly string[], cap: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of [...primary, ...existing]) {
    const clean = String(t || '').trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= cap) break;
  }
  return out;
}

function ensureCompoundingScoreRow(
  intelDb: DatabaseSync,
  handle: string,
  pinnedImmune: number,
  nowIso: string,
): void {
  try {
    const row = intelDb
      .prepare(`SELECT pinned_immune, status FROM compounding_source_scores WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
      .get(handle) as { pinned_immune?: number; status?: string } | undefined;
    if (!row) {
      intelDb
        .prepare(
          `INSERT OR IGNORE INTO compounding_source_scores (
             handle, pinned_immune, sample_count, early_hits, wilson_lower_95,
             noise_ratio, avg_lead_hours, status, computed_at
           ) VALUES (?, ?, 0, 0, 0, 0, 0, 'active', ?)`,
        )
        .run(handle, pinnedImmune, nowIso);
      return;
    }
    const nextPinned = Math.max(Number(row.pinned_immune || 0), pinnedImmune);
    if (nextPinned !== Number(row.pinned_immune || 0) || String(row.status || '') !== 'active') {
      intelDb
        .prepare(
          `UPDATE compounding_source_scores
           SET pinned_immune = ?, status = 'active', computed_at = ?
           WHERE LOWER(handle) = LOWER(?)`,
        )
        .run(nextPinned, nowIso, handle);
    }
  } catch {
    /* minimal test schema without compounding_source_scores */
  }
}

export function syncCuratedEarlyBirdHunters(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
  seeds: readonly CuratedSmartAccountSeed[] = CURATED_EARLY_BIRD_HUNTERS,
): SyncCuratedSmartAccountsResult {
  ensurePod1SmartAccountSchema(intelDb);

  const selectExisting = intelDb.prepare(`
    SELECT handle, COALESCE(display_name, '') AS display_name, COALESCE(status, 'active') AS status,
           COALESCE(role, 'scout') AS role, COALESCE(tier, 'A') AS tier,
           COALESCE(weight, 0) AS weight, COALESCE(scout_power_score, 0) AS scout_power_score,
           COALESCE(pinned_immune, 0) AS pinned_immune,
           COALESCE(entity_type, 'community_hunter') AS entity_type,
           COALESCE(role_axis, '') AS role_axis,
           COALESCE(social_circle, '') AS social_circle,
           COALESCE(ecosystem_slug, '') AS ecosystem_slug,
           COALESCE(cluster_tag, '') AS cluster_tag,
           COALESCE(chain_tags_json, '[]') AS chain_tags_json,
           COALESCE(play_tags_json, '[]') AS play_tags_json,
           COALESCE(background_note, '') AS background_note,
           COALESCE(owner_customized, 0) AS owner_customized,
           COALESCE(consecutive_404_count, 0) AS consecutive_404_count
    FROM smart_accounts
    WHERE LOWER(handle) = LOWER(?)
    LIMIT 1
  `);

  const insertStmt = intelDb.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, scout_power_score, pinned_immune,
      entity_type, role_axis, social_circle, ecosystem_slug, cluster_tag,
      chain_tags_json, play_tags_json, background_note, owner_customized,
      created_at, updated_at
    ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);

  const updateStmt = intelDb.prepare(`
    UPDATE smart_accounts
    SET status = 'active',
        role = ?,
        tier = ?,
        weight = ?,
        scout_power_score = ?,
        pinned_immune = ?,
        entity_type = ?,
        role_axis = ?,
        social_circle = ?,
        ecosystem_slug = ?,
        cluster_tag = ?,
        chain_tags_json = ?,
        play_tags_json = ?,
        background_note = ?,
        owner_customized = 1,
        consecutive_404_count = 0,
        updated_at = ?
    WHERE handle = ?
  `);

  const result: SyncCuratedSmartAccountsResult = {
    totalSeeds: seeds.length,
    inserted: 0,
    updated: 0,
    unchanged: 0,
    skippedRejected: 0,
    insertedHandles: [],
    updatedHandles: [],
    skippedRejectedHandles: [],
  };

  for (const seed of seeds) {
    const cleanHandle = String(seed.handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!cleanHandle) continue;
    if (isDisabledSmartAccountHandle(cleanHandle)) {
      result.skippedRejected += 1;
      result.skippedRejectedHandles.push(cleanHandle);
      continue;
    }

    const existing = selectExisting.get(cleanHandle) as ExistingSmartAccountRow | undefined;
    const targetPinned = seed.pinnedImmune ? 1 : 0;

    if (!existing) {
      insertStmt.run(
        cleanHandle,
        seed.displayName || cleanHandle,
        seed.role,
        seed.tier,
        seed.minPowerScore,
        seed.minPowerScore,
        targetPinned,
        seed.entityType,
        seed.roleAxis,
        seed.socialCircle,
        seed.ecosystemSlug,
        seed.clusterTag,
        JSON.stringify([...seed.chainTags]),
        JSON.stringify([...seed.playTags]),
        seed.backgroundNote,
        nowIso,
        nowIso,
      );
      ensureCompoundingScoreRow(intelDb, cleanHandle, targetPinned, nowIso);
      result.inserted += 1;
      result.insertedHandles.push(cleanHandle);
      continue;
    }

    if (String(existing.status || '').trim().toLowerCase() === 'rejected') {
      result.skippedRejected += 1;
      result.skippedRejectedHandles.push(cleanHandle);
      continue;
    }

    const nextTier = pickHigherTier(existing.tier, seed.tier);
    const nextRole = seed.tier === 'S' ? 'core_hunter' : (existing.role || seed.role);
    const nextWeight = Math.max(Number(existing.weight || 0), seed.minPowerScore);
    const nextPower = Math.max(Number(existing.scout_power_score || 0), seed.minPowerScore);
    const nextPinned = Math.max(Number(existing.pinned_immune || 0), targetPinned);
    const nextChains = mergeTags(seed.chainTags, parseJsonStringArray(existing.chain_tags_json), 5);
    const existingPlays = parseJsonStringArray(existing.play_tags_json);
    const isGenericFallbackPlay =
      existingPlays.length === 1 &&
      existingPlays[0] === 'testnet_points' &&
      !seed.playTags.includes('testnet_points');
    const nextPlays = isGenericFallbackPlay
      ? [...seed.playTags]
      : mergeTags(seed.playTags, existingPlays, 4);
    const nextNote = existing.background_note.trim() ? existing.background_note : seed.backgroundNote;
    const nextChainsJson = JSON.stringify(nextChains);
    const nextPlaysJson = JSON.stringify(nextPlays);

    const changed =
      existing.status !== 'active' ||
      existing.role !== nextRole ||
      String(existing.tier || '').toUpperCase() !== nextTier ||
      Number(existing.weight || 0) !== nextWeight ||
      Number(existing.scout_power_score || 0) !== nextPower ||
      Number(existing.pinned_immune || 0) !== nextPinned ||
      existing.entity_type !== seed.entityType ||
      existing.role_axis !== seed.roleAxis ||
      existing.social_circle !== seed.socialCircle ||
      existing.ecosystem_slug !== seed.ecosystemSlug ||
      existing.cluster_tag !== seed.clusterTag ||
      existing.chain_tags_json !== nextChainsJson ||
      existing.play_tags_json !== nextPlaysJson ||
      existing.background_note !== nextNote ||
      Number(existing.owner_customized || 0) !== 1 ||
      Number(existing.consecutive_404_count || 0) !== 0;

    if (changed) {
      updateStmt.run(
        nextRole,
        nextTier,
        nextWeight,
        nextPower,
        nextPinned,
        seed.entityType,
        seed.roleAxis,
        seed.socialCircle,
        seed.ecosystemSlug,
        seed.clusterTag,
        nextChainsJson,
        nextPlaysJson,
        nextNote,
        nowIso,
        existing.handle,
      );
      result.updated += 1;
      result.updatedHandles.push(cleanHandle);
    } else {
      result.unchanged += 1;
    }

    ensureCompoundingScoreRow(intelDb, existing.handle, nextPinned, nowIso);
  }

  return result;
}
