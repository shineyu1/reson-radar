/**
 * Reson V2.3 — Idempotent Entity SSOT, Founder Binding & Signal Hygiene Cleanup (`<= 240L`).
 * Idempotency key / actor: `v23_entity_ssot_cleanup_r1`.
 * Safe to run repeatedly on boot:
 *  1. Drops synthetic placeholder handles (`isSyntheticPlaceholderHandle`) -> `entity_kind = 'synthetic_placeholder', dropped/REJECT`.
 *  2. Drops broken 0-follower static seed duplicates (e.g. `nad.fun` / `nadfun` 0-follower stub when `@naddotfun` exists or handle contains `.`).
 *  3. Scans projects for deterministic founder personal handles (AI structured, Bio explicit `@official`,
 *     shared independent root domain) and binds them to their canonical official project via `bindFounderToOfficialProject`.
 *  4. Clears historical internal-script pollution from `projects.material_update_reason_zh` / `last_material_update_at`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  LAUNCHPAD_WATCHLIST,
  isInternalSystemReason,
  isNonProtocolEntityKind,
  isSyntheticPlaceholderHandle,
} from '@reson/core';
import {
  bindFounderToOfficialProject,
  detectFounderBindingCandidate,
  extractIndependentRootDomain,
  type FounderBindingRowLike,
} from '../domain/founder-entity-binding.js';

export const V23_ENTITY_SSOT_CLEANUP_KEY = 'v23_entity_ssot_cleanup_r1';

export interface V23EntitySsotCleanupSummary {
  key: string;
  scanned: number;
  synthetic_dropped_count: number;
  synthetic_dropped_handles: string[];
  zero_seed_dropped_count: number;
  zero_seed_dropped_handles: string[];
  founders_bound_count: number;
  founders_bound: Array<{ founder: string; official: string; source: string; task_enqueued: boolean }>;
  material_pollution_cleared: number;
}

const WATCHLIST_DOMAINS_TO_HANDLE = new Map<string, string>();
for (const lp of LAUNCHPAD_WATCHLIST) {
  const h = String(lp.x_handle || '').trim().replace(/^@+/, '').toLowerCase();
  const dom = extractIndependentRootDomain(h, lp.website);
  if (h && dom) WATCHLIST_DOMAINS_TO_HANDLE.set(dom, h);
}

export function runV23EntitySsotCleanupOnce(
  intelDb: DatabaseSync,
  opts: { nowIso?: string } = {},
): V23EntitySsotCleanupSummary {
  const nowIso = opts.nowIso ?? new Date().toISOString();
  const summary: V23EntitySsotCleanupSummary = {
    key: V23_ENTITY_SSOT_CLEANUP_KEY,
    scanned: 0,
    synthetic_dropped_count: 0,
    synthetic_dropped_handles: [],
    zero_seed_dropped_count: 0,
    zero_seed_dropped_handles: [],
    founders_bound_count: 0,
    founders_bound: [],
    material_pollution_cleared: 0,
  };

  let cols: Set<string>;
  try {
    cols = new Set(
      (intelDb.prepare(`PRAGMA table_info(projects)`).all() as Array<{ name?: string }>)
        .map((c) => String(c.name || '').toLowerCase()),
    );
  } catch {
    return summary;
  }

  const sel = (name: string, fallback = `''`) => (cols.has(name) ? `COALESCE(${name}, ${fallback})` : fallback);
  const rows = intelDb.prepare(`
    SELECT handle, ${sel('display_name')} AS display_name, ${sel('chain_slug')} AS chain_slug,
           ${sel('pool_tier')} AS pool_tier, ${sel('grade')} AS grade,
           ${sel('sector_narrative')} AS sector_narrative,
           ${sel('one_liner_zh')} AS one_liner_zh, ${sel('one_liner_en')} AS one_liner_en,
           ${sel('risk_note_zh')} AS risk_note_zh, ${sel('pool_reason_zh')} AS pool_reason_zh,
           ${sel('website_url')} AS website_url, ${sel('canonical_root_domain')} AS canonical_root_domain,
           ${sel('avatar_url')} AS avatar_url, ${sel('profile_json')} AS profile_json,
           ${sel('current_followers', '0')} AS current_followers,
           ${sel('first_seen_followers', '0')} AS first_seen_followers,
           ${sel('entity_kind', 'NULL')} AS entity_kind,
           ${sel('affiliated_project_handle')} AS affiliated_project_handle,
           ${sel('last_material_update_at')} AS last_material_update_at,
           ${sel('material_update_reason_zh')} AS material_update_reason_zh
    FROM projects
  `).all() as Array<Record<string, unknown>>;

  summary.scanned = rows.length;

  const dropSyntheticParts = [`pool_tier = 'dropped'`, `grade = 'REJECT'`, `updated_at = ?`];
  if (cols.has('entity_kind')) dropSyntheticParts.push(`entity_kind = 'synthetic_placeholder'`);
  if (cols.has('pool_level')) dropSyntheticParts.push(`pool_level = 0`);
  if (cols.has('pool_reason_zh')) dropSyntheticParts.push(`pool_reason_zh = ?`);
  const dropSyntheticStmt = intelDb.prepare(`UPDATE projects SET ${dropSyntheticParts.join(', ')} WHERE LOWER(handle) = LOWER(?)`);

  const handleSet = new Set(rows.map((r) => String(r.handle || '').trim().toLowerCase()).filter(Boolean));
  const canonicalByDomain = new Map<string, FounderBindingRowLike>();

  // First pass: index canonical protocol projects by independent root domain
  for (const r of rows) {
    const h = String(r.handle || '').trim().toLowerCase();
    const tier = String(r.pool_tier || '').toLowerCase();
    const grade = String(r.grade || '').toUpperCase();
    if (!h || tier === 'dropped' || grade === 'REJECT' || isNonProtocolEntityKind(r.entity_kind as string | null)) continue;
    const dom = extractIndependentRootDomain(h, String(r.website_url || ''), String(r.canonical_root_domain || ''));
    if (!dom) continue;
    const prev = canonicalByDomain.get(dom);
    const f = Math.max(Number(r.current_followers || 0), Number(r.first_seen_followers || 0));
    const prevF = prev ? Math.max(Number(prev.current_followers || 0), Number(prev.first_seen_followers || 0)) : -1;
    const isOfficialHint = /(?:official|hq|labs|protocol|network|ai|app|pad|fun)$/i.test(h);
    const prevOfficialHint = prev ? /(?:official|hq|labs|protocol|network|ai|app|pad|fun)$/i.test(String(prev.handle || '')) : false;
    if (!prev || (isOfficialHint && !prevOfficialHint) || (isOfficialHint === prevOfficialHint && f > prevF)) {
      canonicalByDomain.set(dom, r as unknown as FounderBindingRowLike);
    }
  }

  for (const r of rows) {
    const handle = String(r.handle || '').trim();
    const clean = handle.toLowerCase();
    if (!clean) continue;
    const tier = String(r.pool_tier || '').toLowerCase();
    const grade = String(r.grade || '').toUpperCase();
    const entityKind = r.entity_kind ? String(r.entity_kind).toLowerCase() : null;
    const followers = Math.max(Number(r.current_followers || 0), Number(r.first_seen_followers || 0));
    const website = String(r.website_url || '').trim();
    const avatar = String(r.avatar_url || '').trim();

    // 1. Synthetic placeholder handles -> dropped/REJECT + entity_kind='synthetic_placeholder'
    if (
      isSyntheticPlaceholderHandle({
        handle: clean,
        display_name: String(r.display_name || ''),
        website_url: website,
        entity_kind: entityKind,
        sector_narrative: String(r.sector_narrative || ''),
        one_liner_zh: String(r.one_liner_zh || ''),
        one_liner_en: String(r.one_liner_en || ''),
        risk_note_zh: String(r.risk_note_zh || ''),
        pool_reason_zh: String(r.pool_reason_zh || ''),
        current_followers: Number(r.current_followers || 0),
        first_seen_followers: Number(r.first_seen_followers || 0),
        avatar_url: avatar,
        profile_json: String(r.profile_json || ''),
      })
    ) {
      if (tier !== 'dropped' || grade !== 'REJECT' || entityKind !== 'synthetic_placeholder') {
        const args = cols.has('pool_reason_zh') ? [nowIso, 'V2.3 实体准入清洗：合成占位符/无效空壳账号自动淘汰', handle] : [nowIso, handle];
        dropSyntheticStmt.run(...args);
        summary.synthetic_dropped_count += 1;
        summary.synthetic_dropped_handles.push(handle);
      }
      continue;
    }

    // 2. Broken 0-follower static seed duplicates (e.g. `nad.fun` or `nadfun` 0-follower stub when `@naddotfun` exists)
    if (tier !== 'dropped' && followers === 0 && !avatar) {
      const dom = extractIndependentRootDomain(clean, website, String(r.canonical_root_domain || ''));
      const wlOfficial = dom ? WATCHLIST_DOMAINS_TO_HANDLE.get(dom) : undefined;
      const isBrokenDomainHandle = clean.includes('.') || clean.includes('/') || clean.includes(' ');
      const hasCanonicalWatchlistTwin = Boolean(wlOfficial && wlOfficial !== clean && handleSet.has(wlOfficial));
      if (isBrokenDomainHandle || hasCanonicalWatchlistTwin) {
        const reason = hasCanonicalWatchlistTwin
          ? `V2.3 残废静态种子清洗：0 粉重复空壳已由官方主号 @${wlOfficial} 覆盖，自动淘汰`
          : 'V2.3 残废静态种子清洗：非法域名格式 0 粉空壳种子，自动淘汰';
        const args = cols.has('pool_reason_zh') ? [nowIso, reason, handle] : [nowIso, handle];
        dropSyntheticStmt.run(...args);
        summary.zero_seed_dropped_count += 1;
        summary.zero_seed_dropped_handles.push(handle);
        continue;
      }
    }

    // 3. Founder personal handle -> canonical official project binding
    const alreadyBound = entityKind === 'founder_personal' && Boolean(String(r.affiliated_project_handle || '').trim()) && tier === 'dropped';
    if (!alreadyBound) {
      const cand = detectFounderBindingCandidate(r as unknown as FounderBindingRowLike, canonicalByDomain);
      if (cand) {
        const res = bindFounderToOfficialProject(intelDb, {
          founderRow: r as unknown as FounderBindingRowLike,
          officialHandle: cand.officialHandle,
          role: cand.role,
          source: `${V23_ENTITY_SSOT_CLEANUP_KEY}:${cand.source}`,
          nowIso,
        });
        if (res.bound) {
          summary.founders_bound_count += 1;
          summary.founders_bound.push({
            founder: res.founder_handle,
            official: res.official_handle,
            source: cand.source,
            task_enqueued: res.task_enqueued,
          });
        }
      }
    }
  }

  // 4. Clear historical internal-script pollution from projects.material_update_reason_zh
  if (cols.has('material_update_reason_zh') && cols.has('last_material_update_at')) {
    const clearStmt = intelDb.prepare(
      `UPDATE projects SET last_material_update_at = '', material_update_reason_zh = '' WHERE LOWER(handle) = LOWER(?)`,
    );
    for (const r of rows) {
      const reason = String(r.material_update_reason_zh || '').trim();
      if (reason && isInternalSystemReason(reason)) {
        const res = clearStmt.run(String(r.handle || ''));
        if (Number(res.changes || 0) > 0) summary.material_pollution_cleared += 1;
      }
    }
  }

  return summary;
}
