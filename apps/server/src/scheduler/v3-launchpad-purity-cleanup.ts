/**
 * Reson V3 — One-Time Idempotent Launchpad Purity & Entity Gate Cleanup (`<= 170` lines).
 * Migration key: `v3_launchpad_purity_cleanup_r1` (persisted in `v3_migration_marks`).
 * Runs STRICTLY ONCE per database (never re-runs on subsequent restarts and never bulk-overwrites `updated_at`):
 *  1. Drops confirmed dirty non-project/non-launchpad handles (`ruuted`, `nickyscanz`, `marapuggin`,
 *     `legiondotcc`, `quantum_punks`, `oddiefun`, `drinkdrive4fun`, `thisisfineesol`),
 *     non-project external URLs (`wattpad.com`, `docs.google.com/forms`, `forms.gle`),
 *     and rows whose `one_liner_zh` / `why_worth_zh` explicitly negate being a participatable project/launchpad.
 *  2. Drops unverified 0-AI launchpad placeholders (non-watchlist rows without real AI summary).
 *  3. Normalizes `pool_tier = 'dropped'`, `grade = 'REJECT'`, `pool_level = 0`, `entity_kind`, `is_independent_launchpad = 0`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  classifyProjectSector,
  hasExplicitLaunchpadNegation,
  hasRealAiSummary,
  isLaunchpadNamingHandleOrWebsite,
  isNonProjectOrNonLaunchpadUrl,
  isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount,
  isSyntheticPlaceholderHandle,
  isThirdPartyLaunchpadHostUrl,
  isWatchlistLaunchpadHandle,
  isZeroAiPlaceholderSummary,
  normalizeIndependentLaunchpadFlag,
} from '@reson/core';

export const V3_LAUNCHPAD_PURITY_CLEANUP_KEY = 'v3_launchpad_purity_cleanup_r1';

const KNOWN_DIRTY_LAUNCHPAD_HANDLES: Readonly<Record<string, string>> = Object.freeze({
  ruuted: 'personal_kol',
  nickyscanz: 'personal_kol',
  marapuggin: 'content_or_media',
  legiondotcc: 'ended_no_path',
  quantum_punks: 'ended_no_path',
  oddiefun: 'synthetic_placeholder',
  drinkdrive4fun: 'synthetic_placeholder',
  thisisfineesol: 'synthetic_placeholder',
});

export interface V3LaunchpadPurityCleanupSummary {
  key: string;
  already_applied: boolean;
  scanned: number;
  dropped_count: number;
  dropped_handles: string[];
  dropped_zero_ai_handles: string[];
}

function ensureMigrationMarksTable(intelDb: DatabaseSync): void {
  intelDb.exec(`
    CREATE TABLE IF NOT EXISTS v3_migration_marks (
      migration_key TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL
    );
  `);
}

export function runV3LaunchpadPurityCleanupOnce(
  intelDb: DatabaseSync,
  opts: { nowIso?: string; force?: boolean } = {},
): V3LaunchpadPurityCleanupSummary {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const summary: V3LaunchpadPurityCleanupSummary = {
    key: V3_LAUNCHPAD_PURITY_CLEANUP_KEY,
    already_applied: false,
    scanned: 0,
    dropped_count: 0,
    dropped_handles: [],
    dropped_zero_ai_handles: [],
  };

  try {
    ensureMigrationMarksTable(intelDb);
    if (!opts.force) {
      const done = intelDb
        .prepare(`SELECT 1 FROM v3_migration_marks WHERE migration_key = ? LIMIT 1`)
        .get(V3_LAUNCHPAD_PURITY_CLEANUP_KEY);
      if (done) {
        summary.already_applied = true;
        return summary;
      }
    }
  } catch {
    return summary;
  }

  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }
  if (cols.size === 0) return summary;

  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const rows = intelDb.prepare(`
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('pool_tier')} AS pool_tier,
           ${sel('grade')} AS grade, ${sel('sector_narrative')} AS sector_narrative,
           ${sel('mechanism_type')} AS mechanism_type, ${sel('sub_narrative')} AS sub_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('why_worth_zh')} AS why_worth_zh, ${sel('why_worth_en')} AS why_worth_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('is_independent_launchpad', 'NULL')} AS is_independent_launchpad
    FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) IN ('observation', 'featured', 'tracked')
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;

  const setParts = [`pool_tier = 'dropped'`, `grade = 'REJECT'`];
  if (cols.has('pool_level')) setParts.push(`pool_level = 0`);
  if (cols.has('entity_kind')) setParts.push(`entity_kind = ?`);
  if (cols.has('is_independent_launchpad')) setParts.push(`is_independent_launchpad = 0`);
  if (cols.has('pool_reason_zh')) setParts.push(`pool_reason_zh = ?`);
  const dropStmt = intelDb.prepare(`UPDATE projects SET ${setParts.join(', ')} WHERE LOWER(handle) = LOWER(?)`);

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean) continue;

    const website = String(r.website_url || '').trim();
    const oneZh = String(r.one_liner_zh || '');
    const oneEn = String(r.one_liner_en || '');
    const whyZh = String(r.why_worth_zh || '');
    const whyEn = String(r.why_worth_en || '');
    const riskZh = String(r.risk_note_zh || '');
    const reasonZh = String(r.pool_reason_zh || '');
    const rawSector = String(r.sector_narrative || '');
    const entityKind = r.entity_kind ? String(r.entity_kind) : null;
    const indFlag = normalizeIndependentLaunchpadFlag(r.is_independent_launchpad as number | null);

    const knownDirtyKind = KNOWN_DIRTY_LAUNCHPAD_HANDLES[clean] ?? null;
    const isWatchlist = isWatchlistLaunchpadHandle(clean);
    const hasRealAi = hasRealAiSummary(oneZh, oneEn);
    const isZeroAiStub = !isWatchlist && (isZeroAiPlaceholderSummary(oneZh) || !hasRealAi);
    const looksLikeLaunchpad =
      rawSector.trim().toLowerCase() === 'meme launchpad' ||
      rawSector.trim().toLowerCase() === 'meme_launchpad' ||
      isLaunchpadNamingHandleOrWebsite(clean, website) ||
      classifyProjectSector({
        handle: clean, display_name: String(r.display_name || ''), website_url: website,
        sector_narrative: rawSector, mechanism_type: String(r.mechanism_type || ''),
        sub_narrative: String(r.sub_narrative || ''), one_liner_zh: oneZh, one_liner_en: oneEn,
        entity_kind: entityKind, is_independent_launchpad: indFlag,
      }) === 'meme_launchpad';

    const purityInput = {
      handle: clean, display_name: String(r.display_name || ''), website_url: website,
      entity_kind: entityKind, sector_narrative: rawSector,
      one_liner_zh: oneZh, one_liner_en: oneEn, why_worth_zh: whyZh, why_worth_en: whyEn,
      risk_note_zh: riskZh, pool_reason_zh: reasonZh,
    };

    const hitNegation = hasExplicitLaunchpadNegation(purityInput);
    const hitBadUrl = isNonProjectOrNonLaunchpadUrl(website) || (isThirdPartyLaunchpadHostUrl(clean, website) && isZeroAiStub);
    const hitPersonal = isPersonalOrNonPlayableAccount(purityInput) || isNonProtocolEntityKind(entityKind) || isSyntheticPlaceholderHandle(purityInput);
    const hitZeroAiLaunchpad = isZeroAiStub && looksLikeLaunchpad;

    if (!knownDirtyKind && !hitNegation && !hitBadUrl && !hitPersonal && !hitZeroAiLaunchpad) continue;

    const nextEntityKind =
      knownDirtyKind ||
      (isNonProtocolEntityKind(entityKind) ? String(entityKind) : null) ||
      (hitZeroAiLaunchpad ? 'synthetic_placeholder' : hitPersonal ? 'personal_kol' : 'ended_no_path');
    const dropReason = hitZeroAiLaunchpad
      ? 'V3 发射台纯度清洗：0-AI 未核验占位条目已撤出发射台'
      : 'V3 实体与发射台纯度清洗：非独立项目/非发射台脏存量已撤出前台';

    const args: unknown[] = [];
    if (cols.has('entity_kind')) args.push(nextEntityKind);
    if (cols.has('pool_reason_zh')) args.push(dropReason);
    args.push(handle);
    const res = dropStmt.run(...(args as Array<string>));
    if (Number(res.changes || 0) > 0) {
      summary.dropped_count += 1;
      summary.dropped_handles.push(handle);
      if (hitZeroAiLaunchpad) summary.dropped_zero_ai_handles.push(handle);
    }
  }

  intelDb
    .prepare(`INSERT OR REPLACE INTO v3_migration_marks (migration_key, applied_at) VALUES (?, ?)`)
    .run(V3_LAUNCHPAD_PURITY_CLEANUP_KEY, nowIso);
  return summary;
}
