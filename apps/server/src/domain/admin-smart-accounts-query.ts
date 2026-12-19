/**
 * Indexed SQL Query & Aggregate Loader for Admin Smart Accounts (`<= 230` lines).
 * Eliminates full-table 12k+ row JS scans & N+1 joins on `GET /api/v1/admin/smart-accounts`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { normalizeUserSearchQuery } from '@reson/core';
import { computeWatcherQualityScore, inferScoutFiveAxisProfile } from '@reson/tools';
import { withDbReadCache } from './read-cache.js';

interface JoinedSmartAccountRow {
  handle: string;
  display_name: string;
  status: string;
  role: string;
  tier: string;
  weight: number;
  scout_power_score: number;
  watcher_quality_score: number;
  web3_purity: number;
  radar_tier: string;
  radar_manual_override: number;
  pinned_immune: number;
  entity_type: string;
  role_axis: string;
  chain_tags_json: string;
  play_tags_json: string;
  social_circle: string;
  hygiene_tier: string;
  owner_customized: number;
  bio: string;
  background_note: string;
  avatar_url: string;
  followers: number | null;
  following_count: number | null;
  last_scanned_at: string;
  demote_reason: string;
  created_at: string;
  updated_at: string;
  early_hits: number | null;
  sample_count: number | null;
  wilson_lower_95: number | null;
  noise_ratio: number | null;
  hit_count: number | null;
  delta_hit_count: number | null;
  signal_role: string;
  trusted_qualified_at: string | null;
  is_low_follower_early_finder: number;
}

export function parseJsonStrArr(raw?: string): string[] {
  try {
    const a = JSON.parse(raw || '[]') as unknown;
    return Array.isArray(a) ? a.map((x) => String(x || '').trim()).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function loadSmartAccountAggregates(intelDb: DatabaseSync) {
  const rows = intelDb
    .prepare(
      `SELECT status, COALESCE(web3_purity, 1) AS wp, COALESCE(scout_power_score, 0) AS sp,
              COALESCE(last_scanned_at, '') AS ls, COALESCE(NULLIF(role_axis, ''), 'roaming_hunter') AS ra,
              COALESCE(social_circle, '') AS sc, COALESCE(NULLIF(radar_tier, ''), 'vault_only') AS rt,
              COALESCE(chain_tags_json, '[]') AS cj, COALESCE(play_tags_json, '[]') AS pj
       FROM smart_accounts`,
    )
    .all() as Array<{
    status: string; wp: number; sp: number; ls: string; ra: string; sc: string; rt: string; cj: string; pj: string;
  }>;

  let activeCount = 0;
  let probationCount = 0;
  let elite75Count = 0;
  let neverScannedCount = 0;
  const roleMap = new Map<string, number>();
  const circleMap = new Map<string, number>();
  const statusMap = new Map<string, number>();
  const chainJsonCounts = new Map<string, number>();
  const playJsonCounts = new Map<string, number>();
  const rtCounts = { elite_hunter: 0, vc_ecosystem: 0, founder_builder: 0, probation_kol: 0, vault_only: 0 };

  for (const r of rows) {
    const st = r.status || '';
    if (st === 'active') {
      activeCount += 1;
      if (r.wp !== 0 && r.sp >= 75) elite75Count += 1;
      if (!r.ls) neverScannedCount += 1;
    } else if (st === 'probation') {
      probationCount += 1;
    }
    if (st) statusMap.set(st, (statusMap.get(st) || 0) + 1);
    if (r.ra) roleMap.set(r.ra, (roleMap.get(r.ra) || 0) + 1);
    if (r.sc) circleMap.set(r.sc, (circleMap.get(r.sc) || 0) + 1);
    if (r.cj && r.cj !== '[]') chainJsonCounts.set(r.cj, (chainJsonCounts.get(r.cj) || 0) + 1);
    if (r.pj && r.pj !== '[]') playJsonCounts.set(r.pj, (playJsonCounts.get(r.pj) || 0) + 1);
    const rt = r.rt.toLowerCase();
    if (rt === 'elite_hunter') rtCounts.elite_hunter += 1;
    else if (rt === 'vc_ecosystem') rtCounts.vc_ecosystem += 1;
    else if (rt === 'founder_builder') rtCounts.founder_builder += 1;
    else if (rt === 'probation_kol') rtCounts.probation_kol += 1;
    else rtCounts.vault_only += 1;
  }

  const expandJsonMap = (src: Map<string, number>) => {
    const out = new Map<string, number>();
    for (const [j, cnt] of src) {
      for (const tag of parseJsonStrArr(j)) out.set(tag, (out.get(tag) || 0) + cnt);
    }
    return Array.from(out.entries()).map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  };
  const toSorted = (m: Map<string, number>) =>
    Array.from(m.entries()).map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);

  return {
    total_count: rows.length,
    kpis: {
      active_count: activeCount,
      probation_auto_count: probationCount,
      elite_75_count: elite75Count,
      never_scanned_count: neverScannedCount,
    },
    facets: {
      role_axes: toSorted(roleMap),
      chains: expandJsonMap(chainJsonCounts),
      play_tags: expandJsonMap(playJsonCounts),
      social_circles: toSorted(circleMap),
      statuses: toSorted(statusMap),
    },
    radar_summary: {
      active_radar_total: rtCounts.elite_hunter + rtCounts.vc_ecosystem + rtCounts.founder_builder + rtCounts.probation_kol,
      elite_hunter: rtCounts.elite_hunter,
      vc_ecosystem: rtCounts.vc_ecosystem,
      founder_builder: rtCounts.founder_builder,
      probation_kol: rtCounts.probation_kol,
      vault_only_total: rtCounts.vault_only,
      by_tier: rtCounts,
    },
  };
}

export function queryAdminSmartAccounts(
  intelDb: DatabaseSync,
  sp: URLSearchParams,
  nowMs: number,
) {
  const parsedQ = normalizeUserSearchQuery(sp.get('q'));
  const statusFilter = String(sp.get('status') || 'all').trim().toLowerCase();
  const roleFilter = String(sp.get('role_axis') || '').trim().toLowerCase();
  const chainFilter = String(sp.get('chain') || '').trim().toLowerCase();
  const playFilter = String(sp.get('play_tag') || '').trim().toLowerCase();
  const circleFilter = String(sp.get('social_circle') || '').trim().toLowerCase();
  const radarTierFilter = String(sp.get('radar_tier') || '').trim().toLowerCase();
  const hygieneTierFilter = String(sp.get('hygiene_tier') || '').trim().toLowerCase();
  const signalRoleFilter = String(sp.get('signal_role') || '').trim().toLowerCase();
  const lowFinderFilter = String(sp.get('is_low_follower_early_finder') || '').trim().toLowerCase();
  const sort = String(sp.get('sort') || 'power').trim().toLowerCase();
  const limit = Math.min(200, Math.max(1, Number(sp.get('limit') || 50)));
  const offset = Math.max(0, Number(sp.get('offset') || 0));

  const whereClauses: string[] = [];
  const whereParams: Array<string | number> = [];
  if (statusFilter && statusFilter !== 'all') { whereClauses.push(`LOWER(s.status) = ?`); whereParams.push(statusFilter); }
  if (roleFilter && roleFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.role_axis, '')) = ?`); whereParams.push(roleFilter); }
  if (chainFilter && chainFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.chain_tags_json, '[]')) LIKE ?`); whereParams.push(`%"${chainFilter}"%`); }
  if (playFilter && playFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.play_tags_json, '[]')) LIKE ?`); whereParams.push(`%"${playFilter}"%`); }
  if (circleFilter && circleFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.social_circle, '')) = ?`); whereParams.push(circleFilter); }
  if (radarTierFilter && radarTierFilter !== 'all') {
    if (radarTierFilter === 'active_radar') {
      whereClauses.push(`COALESCE(NULLIF(s.radar_tier, ''), 'vault_only') != 'vault_only'`);
    } else {
      whereClauses.push(`COALESCE(NULLIF(s.radar_tier, ''), 'vault_only') = ?`);
      whereParams.push(radarTierFilter);
    }
  }
  if (hygieneTierFilter && hygieneTierFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.hygiene_tier, 'normal')) = ?`); whereParams.push(hygieneTierFilter); }
  if (signalRoleFilter && signalRoleFilter !== 'all') { whereClauses.push(`LOWER(COALESCE(s.signal_role, 'standard')) = ?`); whereParams.push(signalRoleFilter); }
  if (lowFinderFilter === '1' || lowFinderFilter === 'true') { whereClauses.push(`COALESCE(s.is_low_follower_early_finder, 0) = 1`); }
  else if (lowFinderFilter === '0' || lowFinderFilter === 'false') { whereClauses.push(`COALESCE(s.is_low_follower_early_finder, 0) = 0`); }
  if (parsedQ.normalizedQuery || parsedQ.extractedHandle) {
    const searchTerms = parsedQ.tokens.length > 0 ? parsedQ.tokens.slice(0, 4) : (parsedQ.normalizedQuery ? [parsedQ.normalizedQuery] : []);
    const subParts: string[] = [];
    for (const tok of searchTerms) {
      const like = `%${tok}%`;
      subParts.push(`(LOWER(s.handle) LIKE ? OR LOWER(COALESCE(s.display_name, '')) LIKE ? OR LOWER(COALESCE(s.bio, '')) LIKE ? OR LOWER(COALESCE(s.background_note, '')) LIKE ? OR LOWER(COALESCE(s.social_circle, '')) LIKE ? OR LOWER(COALESCE(s.chain_tags_json, '')) LIKE ? OR LOWER(COALESCE(s.play_tags_json, '')) LIKE ?)`);
      whereParams.push(like, like, like, like, like, like, like);
    }
    const tokenExpr = subParts.length > 0 ? `(${subParts.join(' AND ')})` : '';
    if (parsedQ.extractedHandle) {
      whereClauses.push(tokenExpr ? `(LOWER(s.handle) LIKE ? OR ${tokenExpr})` : `LOWER(s.handle) LIKE ?`);
      whereParams.push(`%${parsedQ.extractedHandle}%`);
    } else if (tokenExpr) {
      whereClauses.push(tokenExpr);
    }
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
  const agg = withDbReadCache(intelDb, 'admin_sa_agg', 30_000, nowMs, () => loadSmartAccountAggregates(intelDb));
  const total =
    whereClauses.length === 0
      ? agg.total_count
      : Number(
          (intelDb.prepare(`SELECT COUNT(*) AS cnt FROM smart_accounts s ${whereSql}`).get(...whereParams) as { cnt?: number } | undefined)?.cnt || 0,
        );

  const needsScoreJoinForSort = sort === 'hits' || sort === 'noise';
  const orderSql =
    sort === 'hits'
      ? `ORDER BY MAX(COALESCE(c.early_hits, 0), COALESCE(s.hit_count, 0) + COALESCE(s.delta_hit_count, 0)) DESC, s.scout_power_score DESC`
      : sort === 'noise'
        ? `ORDER BY COALESCE(c.noise_ratio, 0) DESC, COALESCE(c.sample_count, 0) DESC`
        : sort === 'recent'
          ? `ORDER BY s.updated_at DESC`
          : `ORDER BY s.scout_power_score DESC, s.watcher_quality_score DESC`;

  const selectCols = `s.handle, COALESCE(s.display_name, s.handle) AS display_name, s.status, s.role, s.tier,
              COALESCE(s.weight, 0) AS weight, COALESCE(s.scout_power_score, 0) AS scout_power_score,
              COALESCE(s.watcher_quality_score, 0) AS watcher_quality_score, COALESCE(s.web3_purity, 1) AS web3_purity,
              COALESCE(NULLIF(s.radar_tier, ''), 'vault_only') AS radar_tier, COALESCE(s.radar_manual_override, 0) AS radar_manual_override,
              COALESCE(s.pinned_immune, 0) AS pinned_immune, COALESCE(s.entity_type, 'community_hunter') AS entity_type,
              COALESCE(s.role_axis, '') AS role_axis, COALESCE(s.chain_tags_json, '[]') AS chain_tags_json,
              COALESCE(s.play_tags_json, '[]') AS play_tags_json, COALESCE(s.social_circle, '') AS social_circle,
              COALESCE(s.hygiene_tier, 'normal') AS hygiene_tier, COALESCE(s.owner_customized, 0) AS owner_customized,
              COALESCE(s.bio, '') AS bio, COALESCE(s.background_note, '') AS background_note, COALESCE(s.avatar_url, '') AS avatar_url,
              s.followers, s.following_count, COALESCE(s.last_scanned_at, '') AS last_scanned_at,
              COALESCE(s.demote_reason, '') AS demote_reason, s.created_at, s.updated_at, s.hit_count, s.delta_hit_count,
              COALESCE(s.signal_role, 'standard') AS signal_role, s.trusted_qualified_at,
              COALESCE(s.is_low_follower_early_finder, 0) AS is_low_follower_early_finder`;

  const pageRows = needsScoreJoinForSort
    ? (intelDb.prepare(`SELECT ${selectCols}, c.early_hits, c.sample_count, c.wilson_lower_95, c.noise_ratio FROM smart_accounts s LEFT JOIN compounding_source_scores c ON LOWER(c.handle) = LOWER(s.handle) ${whereSql} ${orderSql} LIMIT ? OFFSET ?`).all(...whereParams, limit, offset) as unknown as JoinedSmartAccountRow[])
    : (intelDb.prepare(`SELECT ${selectCols}, NULL AS early_hits, NULL AS sample_count, NULL AS wilson_lower_95, NULL AS noise_ratio FROM smart_accounts s ${whereSql} ${orderSql} LIMIT ? OFFSET ?`).all(...whereParams, limit, offset) as unknown as JoinedSmartAccountRow[]);

  if (!needsScoreJoinForSort && pageRows.length > 0) {
    const lowers = pageRows.map((r) => r.handle.toLowerCase());
    const ph = lowers.map(() => '?').join(',');
    try {
      const cssRows = intelDb
        .prepare(`SELECT LOWER(handle) AS h, early_hits, sample_count, wilson_lower_95, noise_ratio FROM compounding_source_scores WHERE LOWER(handle) IN (${ph})`)
        .all(...lowers) as Array<{ h: string; early_hits: number | null; sample_count: number | null; wilson_lower_95: number | null; noise_ratio: number | null }>;
      const cssMap = new Map(cssRows.map((c) => [c.h, c]));
      for (const r of pageRows) {
        const c = cssMap.get(r.handle.toLowerCase());
        if (c) { r.early_hits = c.early_hits; r.sample_count = c.sample_count; r.wilson_lower_95 = c.wilson_lower_95; r.noise_ratio = c.noise_ratio; }
      }
    } catch { /* minimal schema */ }
  }

  const items = pageRows.map((r) => {
    const chainTags = parseJsonStrArr(r.chain_tags_json);
    const playTags = parseJsonStrArr(r.play_tags_json);
    const inferred = !r.role_axis || !r.social_circle
      ? inferScoutFiveAxisProfile({ handle: r.handle, bio: r.bio, entityType: r.entity_type, role: r.role, followingCount: r.following_count, sampleCount: r.sample_count, noiseRatio: r.noise_ratio })
      : null;
    const roleAxis = r.role_axis || inferred?.roleAxis || 'roaming_hunter';
    const socialCircle = r.social_circle || inferred?.socialCircle || '';
    const earlyHits = Math.max(Number(r.early_hits || 0), Number(r.hit_count || 0) + Number(r.delta_hit_count || 0));
    const sampleCount = Math.max(Number(r.sample_count || 0), earlyHits);
    const wq = computeWatcherQualityScore({
      handle: r.handle, displayName: r.display_name, bio: r.bio, backgroundNote: r.background_note,
      roleAxis, entityType: r.entity_type, role: r.role, pinnedImmune: Number(r.pinned_immune || 0) === 1,
      earlyHits, sampleCount, wilsonLower95: r.wilson_lower_95, noiseRatio: r.noise_ratio,
      deltaHitCount: r.delta_hit_count, followingCount: r.following_count, explicitWeb3Purity: Number(r.web3_purity ?? 1),
    });
    const watcherScore = Number(r.web3_purity ?? 1) === 0 ? 0 : (Number(r.watcher_quality_score || 0) > 0 ? Number(r.watcher_quality_score) : wq.score);
    const powerScore = Number(r.web3_purity ?? 1) === 0 ? 0 : (Number(r.scout_power_score || 0) > 0 ? Number(r.scout_power_score) : wq.score);
    return {
      handle: r.handle, display_name: r.display_name || r.handle, status: r.status, role: r.role, tier: r.tier,
      scout_power_score: powerScore, watcher_quality_score: watcherScore, web3_purity: Number(r.web3_purity ?? 1) === 0 ? 0 : 1,
      radar_tier: r.radar_tier || 'vault_only', radar_manual_override: Number(r.radar_manual_override || 0) === 1,
      signal_role: r.signal_role || 'standard', trusted_qualified_at: r.trusted_qualified_at ?? null,
      is_low_follower_early_finder: Number(r.is_low_follower_early_finder || 0) === 1,
      score_breakdown: wq.breakdown, weight: Number(r.weight || powerScore), pinned_immune: Number(r.pinned_immune || 0) === 1,
      entity_type: r.entity_type, role_axis: roleAxis,
      chain_tags: chainTags.length ? chainTags : (inferred?.chainTags ?? []),
      play_tags: playTags.length ? playTags : (inferred?.playTags ?? []),
      social_circle: socialCircle, hygiene_tier: r.hygiene_tier || wq.hygieneTier,
      bio: r.bio, note: r.background_note, avatar_url: r.avatar_url,
      followers: r.followers ?? 0, following_count: r.following_count ?? 0,
      early_hits: earlyHits, sample_count: sampleCount,
      wilson_lower_95: Number(r.wilson_lower_95 || 0), noise_ratio: Number(r.noise_ratio || 0),
      last_scanned_at: r.last_scanned_at, demote_reason: r.demote_reason, updated_at: r.updated_at,
    };
  });

  return { items, total, offset, limit, kpis: agg.kpis, facets: agg.facets, radar_summary: agg.radar_summary };
}
