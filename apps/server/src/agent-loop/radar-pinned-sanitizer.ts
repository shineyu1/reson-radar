/**
 * Reson V2.1 — Radar Column Migration & Pinned-Immune Sanitizer (`radar-pinned-sanitizer.ts`).
 * Extracted from `radar-tier-allocator.ts` so every server module stays strictly <= 400 lines.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  CURATED_EARLY_BIRD_MAP,
  DISABLED_SMART_ACCOUNT_HANDLES,
  OWNER_DISABLED_SIGNAL_SOURCE_REASON,
  PINNED_SEED_HANDLES,
  isDisabledSmartAccountHandle,
} from '@reson/core';
import { classifyWeb3Purity, OFFICIAL_EXCHANGE_OR_VC_HANDLES } from '@reson/tools';
import { chunkArray, yieldToEventLoop } from '../domain/event-loop-yield.js';

const ensuredRadarDbs = new WeakSet<DatabaseSync>();

export function runRadarTx<T>(db: DatabaseSync, fn: () => T): T {
  let began = false;
  try {
    db.exec('BEGIN IMMEDIATE');
    began = true;
  } catch {
    /* already in a transaction */
  }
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

export function ensureV21RadarColumns(intelDb: DatabaseSync): void {
  if (ensuredRadarDbs.has(intelDb)) return;
  const ddls = [
    `ALTER TABLE smart_accounts ADD COLUMN role_axis TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE smart_accounts ADD COLUMN owner_customized INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE smart_accounts ADD COLUMN web3_purity INTEGER NOT NULL DEFAULT 1`,
    `ALTER TABLE smart_accounts ADD COLUMN watcher_quality_score INTEGER NOT NULL DEFAULT 0`,
    `ALTER TABLE smart_accounts ADD COLUMN radar_tier TEXT NOT NULL DEFAULT ''`,
    `ALTER TABLE smart_accounts ADD COLUMN radar_manual_override INTEGER NOT NULL DEFAULT 0`,
  ];
  for (const sql of ddls) {
    try { intelDb.exec(sql); } catch { /* already exists */ }
  }
  ensuredRadarDbs.add(intelDb);
}

/**
 * Revokes misassigned `pinned_immune = 1` on non-core / misc / low-purity accounts
 * (e.g. `@tetheredtoed1`, `@amirrahatiarts`), retaining ONLY:
 * - 13 `PINNED_SEED_HANDLES`
 * - Curated early-bird S-tier hunters with `pinnedImmune: true`
 * - Verified chain officials / Tier-1 VCs / verified core founders (`web3_purity = 1`)
 */
interface PinnedCandidateRow {
  handle: string; role: string; tier: string; entity_type: string; role_axis: string;
  display_name: string; bio: string; org_or_title: string; background_note: string;
  web3_purity: number; owner_customized: number; stored_hits: number;
}

interface PinnedSanitizerMeta {
  verifiedFounders: Set<string>;
  verifiedOfficials: Set<string>;
  hitMap: Map<string, { earlyHits: number; sampleCount: number }>;
  pinnedRows: PinnedCandidateRow[];
}

function loadPinnedSanitizerMeta(intelDb: DatabaseSync): PinnedSanitizerMeta {
  ensureV21RadarColumns(intelDb);
  const verifiedFounders = new Set<string>();
  const verifiedOfficials = new Set<string>();
  const hitMap = new Map<string, { earlyHits: number; sampleCount: number }>();
  try {
    try {
      for (const m of intelDb
        .prepare(
          `SELECT DISTINCT LOWER(m.person_handle) AS h
           FROM project_team_members m
           INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
           WHERE m.bidirectional_verified = 1 AND m.confidence >= 80
             AND p.pool_tier IN ('featured', 'tracked')
             AND UPPER(COALESCE(p.grade, '')) IN ('S', 'A')`,
        )
        .all() as Array<{ h?: string }>) {
        if (m.h) verifiedFounders.add(m.h);
      }
    } catch {
      for (const m of intelDb.prepare(`SELECT DISTINCT LOWER(person_handle) AS h FROM project_team_members WHERE bidirectional_verified = 1 AND confidence >= 80`).all() as Array<{ h?: string }>) {
        if (m.h) verifiedFounders.add(m.h);
      }
    }
    for (const cr of intelDb.prepare(`SELECT l1_official_handles_json FROM chain_rosters WHERE status = 'active'`).all() as Array<{ l1_official_handles_json?: string }>) {
      try {
        const arr = JSON.parse(String(cr.l1_official_handles_json || '[]')) as unknown;
        if (Array.isArray(arr)) {
          for (const h of arr) {
            const c = String(h || '').trim().replace(/^@+/, '').toLowerCase();
            if (c) verifiedOfficials.add(c);
          }
        }
      } catch { /* ignore */ }
    }
    for (const c of intelDb.prepare(`SELECT LOWER(handle) AS h, early_hits, sample_count FROM compounding_source_scores`).all() as Array<{ h?: string; early_hits?: number; sample_count?: number }>) {
      if (c.h) hitMap.set(c.h, { earlyHits: Number(c.early_hits || 0), sampleCount: Number(c.sample_count || 0) });
    }
  } catch { /* minimal schema */ }

  const pinnedRows = intelDb
    .prepare(
      `SELECT handle, role, tier, entity_type, COALESCE(role_axis, '') AS role_axis,
              COALESCE(display_name, '') AS display_name, COALESCE(bio, '') AS bio,
              COALESCE(org_or_title, '') AS org_or_title, COALESCE(background_note, '') AS background_note,
              COALESCE(web3_purity, 1) AS web3_purity, COALESCE(owner_customized, 0) AS owner_customized,
              COALESCE(hit_count, 0) + COALESCE(delta_hit_count, 0) AS stored_hits
       FROM smart_accounts
       WHERE pinned_immune = 1`,
    )
    .all() as unknown as PinnedCandidateRow[];

  return { verifiedFounders, verifiedOfficials, hitMap, pinnedRows };
}

export interface EnforceDisabledSmartAccountsSummary {
  checked: number;
  disabledCount: number;
  disabledHandles: string[];
  scoreRowsUpdated: number;
}

/**
 * Idempotently soft-disables all `DISABLED_SMART_ACCOUNT_HANDLES` (e.g. `@defillama`) on boot
 * and during radar maintenance. Strictly zero DELETE: marks `status = 'rejected'`, revokes
 * `pinned_immune = 0`, demotes `radar_tier = 'vault_only'` and `radar_manual_override = 0`,
 * and syncs `compounding_source_scores`. Re-running yields 0 mutations once applied.
 */
export function enforceDisabledSmartAccountsOnce(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): EnforceDisabledSmartAccountsSummary {
  ensureV21RadarColumns(intelDb);
  const handles = Array.from(DISABLED_SMART_ACCOUNT_HANDLES);
  const summary: EnforceDisabledSmartAccountsSummary = {
    checked: handles.length,
    disabledCount: 0,
    disabledHandles: [],
    scoreRowsUpdated: 0,
  };
  if (handles.length === 0) return summary;

  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(smart_accounts)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }
  if (cols.size === 0) return summary;

  const hasRadarTier = cols.has('radar_tier');
  const hasRadarManual = cols.has('radar_manual_override');
  const hasDemotedAt = cols.has('demoted_at');
  const hasDemoteReason = cols.has('demote_reason');

  const selectStmt = intelDb.prepare(`
    SELECT handle, COALESCE(status, 'active') AS status, COALESCE(pinned_immune, 0) AS pinned_immune,
           ${hasRadarTier ? `COALESCE(radar_tier, '')` : `''`} AS radar_tier,
           ${hasRadarManual ? `COALESCE(radar_manual_override, 0)` : `0`} AS radar_manual_override,
           ${hasDemoteReason ? `COALESCE(demote_reason, '')` : `''`} AS demote_reason
    FROM smart_accounts
    WHERE LOWER(handle) = ?
    LIMIT 1
  `);

  const setClauses = [`status = 'rejected'`, `pinned_immune = 0`];
  if (hasRadarTier) setClauses.push(`radar_tier = 'vault_only'`);
  if (hasRadarManual) setClauses.push(`radar_manual_override = 0`);
  if (hasDemotedAt) setClauses.push(`demoted_at = COALESCE(NULLIF(demoted_at, ''), ?)`);
  if (hasDemoteReason) setClauses.push(`demote_reason = ?`);
  setClauses.push(`updated_at = ?`);
  const updateStmt = intelDb.prepare(`UPDATE smart_accounts SET ${setClauses.join(', ')} WHERE handle = ?`);

  const toDisable: string[] = [];
  for (const h of handles) {
    const row = selectStmt.get(h) as {
      handle?: string; status?: string; pinned_immune?: number;
      radar_tier?: string; radar_manual_override?: number; demote_reason?: string;
    } | undefined;
    if (!row?.handle) continue;
    const alreadyDisabled =
      String(row.status || '').toLowerCase() === 'rejected' &&
      Number(row.pinned_immune || 0) === 0 &&
      (!hasRadarTier || String(row.radar_tier || '').toLowerCase() === 'vault_only') &&
      (!hasRadarManual || Number(row.radar_manual_override || 0) === 0) &&
      (!hasDemoteReason || String(row.demote_reason || '') === OWNER_DISABLED_SIGNAL_SOURCE_REASON);
    if (!alreadyDisabled) toDisable.push(row.handle);
  }

  let cssToUpdate: string[] = [];
  try {
    const cssSel = intelDb.prepare(
      `SELECT handle, COALESCE(status, 'active') AS status, COALESCE(pinned_immune, 0) AS pinned_immune
       FROM compounding_source_scores WHERE LOWER(handle) = ? LIMIT 1`,
    );
    for (const h of handles) {
      const row = cssSel.get(h) as { handle?: string; status?: string; pinned_immune?: number } | undefined;
      if (!row?.handle) continue;
      if (String(row.status || '').toLowerCase() !== 'rejected' || Number(row.pinned_immune || 0) !== 0) {
        cssToUpdate.push(row.handle);
      }
    }
  } catch {
    cssToUpdate = [];
  }

  if (toDisable.length === 0 && cssToUpdate.length === 0) return summary;

  runRadarTx(intelDb, () => {
    for (const handle of toDisable) {
      const params: Array<string | number> = [];
      if (hasDemotedAt) params.push(nowIso);
      if (hasDemoteReason) params.push(OWNER_DISABLED_SIGNAL_SOURCE_REASON);
      params.push(nowIso, handle);
      const res = updateStmt.run(...params);
      if (Number(res.changes || 0) > 0) {
        summary.disabledCount += 1;
        summary.disabledHandles.push(handle.toLowerCase());
      }
    }
    if (cssToUpdate.length > 0) {
      try {
        const cssUpd = intelDb.prepare(
          `UPDATE compounding_source_scores SET status = 'rejected', pinned_immune = 0, computed_at = ? WHERE handle = ?`,
        );
        for (const handle of cssToUpdate) {
          const res = cssUpd.run(nowIso, handle);
          summary.scoreRowsUpdated += Number(res.changes || 0);
        }
      } catch { /* minimal schema */ }
    }
  });

  return summary;
}

function evaluateOnePinnedRow(
  r: PinnedCandidateRow,
  meta: PinnedSanitizerMeta,
  toRevoke: string[],
  toPurgeDirty: string[],
): void {
  const h = r.handle.toLowerCase();
  if (isDisabledSmartAccountHandle(h)) {
    toRevoke.push(r.handle);
    return;
  }
  if (PINNED_SEED_HANDLES.has(h)) return;
  const curated = CURATED_EARLY_BIRD_MAP.get(h);
  if (curated?.pinnedImmune) return;

  const css = meta.hitMap.get(h);
  const earlyHits = Math.max(css?.earlyHits ?? 0, Number(r.stored_hits || 0));
  const sampleCount = Math.max(css?.sampleCount ?? 0, earlyHits);
  const roleLower = String(r.role || '').trim().toLowerCase();
  const isOwner = roleLower === 'owner_added' || Number(r.owner_customized || 0) === 1;
  const isUnverifiedScout = roleLower === 'scout' || roleLower === 'explore_scout' || roleLower === 'probation' || roleLower === '';

  const purity = Number(r.web3_purity) === 0
    ? { web3Purity: 0 as const }
    : classifyWeb3Purity({
        handle: h, displayName: r.display_name, bio: r.bio,
        orgOrTitle: r.org_or_title, backgroundNote: r.background_note,
        role: roleLower, earlyHits, sampleCount, ownerCustomized: isOwner,
        verifiedFounder: !isUnverifiedScout && meta.verifiedFounders.has(h),
        verifiedOfficial: meta.verifiedOfficials.has(h),
        requireWeb3Evidence: true,
      });
  if (purity.web3Purity === 0) {
    toRevoke.push(r.handle);
    toPurgeDirty.push(r.handle);
    return;
  }

  const isVerifiedCoreAuthority =
    isOwner ||
    meta.verifiedOfficials.has(h) ||
    OFFICIAL_EXCHANGE_OR_VC_HANDLES.has(h) ||
    meta.verifiedFounders.has(h);

  if (!isVerifiedCoreAuthority) {
    toRevoke.push(r.handle);
  }
}

export function cleanMisassignedPinnedImmune(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
): number {
  const disabledSummary = enforceDisabledSmartAccountsOnce(intelDb, nowIso);
  const meta = loadPinnedSanitizerMeta(intelDb);
  const toRevoke: string[] = [];
  const toPurgeDirty: string[] = [];

  for (const r of meta.pinnedRows) {
    evaluateOnePinnedRow(r, meta, toRevoke, toPurgeDirty);
  }
  if (toRevoke.length > 0) {
    const revokeStmt = intelDb.prepare(`UPDATE smart_accounts SET pinned_immune = 0, updated_at = ? WHERE handle = ?`);
    const purgeDirtyStmt = intelDb.prepare(
      `UPDATE smart_accounts
       SET pinned_immune = 0, web3_purity = 0, watcher_quality_score = 0, scout_power_score = 0,
           updated_at = ?
       WHERE handle = ?`,
    );
    const dirtySet = new Set(toPurgeDirty);
    for (const slice of chunkArray(toRevoke, 80)) {
      runRadarTx(intelDb, () => {
        for (const h of slice) {
          if (dirtySet.has(h)) purgeDirtyStmt.run(nowIso, h);
          else revokeStmt.run(nowIso, h);
        }
        try {
          const cssRevoke = intelDb.prepare(`UPDATE compounding_source_scores SET pinned_immune = 0 WHERE LOWER(handle) = LOWER(?)`);
          for (const h of slice) cssRevoke.run(h);
        } catch { /* minimal schema */ }
      });
    }
  }
  return toRevoke.length + disabledSummary.disabledCount;
}

export async function cleanMisassignedPinnedImmuneAsync(
  intelDb: DatabaseSync,
  nowIso = new Date().toISOString(),
  opts: { chunkSize?: number; onChunkYield?: () => void } = {},
): Promise<number> {
  const disabledSummary = enforceDisabledSmartAccountsOnce(intelDb, nowIso);
  const meta = loadPinnedSanitizerMeta(intelDb);
  await yieldToEventLoop();
  opts.onChunkYield?.();

  const toRevoke: string[] = [];
  const toPurgeDirty: string[] = [];
  const evalChunk = Math.max(40, Math.floor(opts.chunkSize ?? 120));
  for (let i = 0; i < meta.pinnedRows.length; i += 1) {
    evaluateOnePinnedRow(meta.pinnedRows[i]!, meta, toRevoke, toPurgeDirty);
    if ((i + 1) % evalChunk === 0 && i + 1 < meta.pinnedRows.length) {
      await yieldToEventLoop();
      opts.onChunkYield?.();
    }
  }

  if (toRevoke.length > 0) {
    const revokeStmt = intelDb.prepare(`UPDATE smart_accounts SET pinned_immune = 0, updated_at = ? WHERE handle = ?`);
    const purgeDirtyStmt = intelDb.prepare(
      `UPDATE smart_accounts
       SET pinned_immune = 0, web3_purity = 0, watcher_quality_score = 0, scout_power_score = 0,
           updated_at = ?
       WHERE handle = ?`,
    );
    const dirtySet = new Set(toPurgeDirty);
    const batches = chunkArray(toRevoke, 80);
    for (let i = 0; i < batches.length; i += 1) {
      const slice = batches[i]!;
      runRadarTx(intelDb, () => {
        for (const h of slice) {
          if (dirtySet.has(h)) purgeDirtyStmt.run(nowIso, h);
          else revokeStmt.run(nowIso, h);
        }
        try {
          const cssRevoke = intelDb.prepare(`UPDATE compounding_source_scores SET pinned_immune = 0 WHERE LOWER(handle) = LOWER(?)`);
          for (const h of slice) cssRevoke.run(h);
        } catch { /* minimal schema */ }
      });
      if (i + 1 < batches.length) {
        await yieldToEventLoop();
        opts.onChunkYield?.();
      }
    }
  }
  return toRevoke.length + disabledSummary.disabledCount;
}
