/**
 * Special-Pool Query SQL / Column Helpers (`parked` / `removed_7d`, `<= 180` lines).
 * Explicit column lists (never `SELECT *`) + SQL 7d-window filtering + bounded shared queries.
 */

import type { DatabaseSync } from 'node:sqlite';
import { normalizeCanonicalChain, type ChainFacetItem } from './chain-ecosystem-ssot.js';
import { normalizeV3Category, parseCsvValues } from './v3-project-filters.js';
import type { DiscoverPoolMode } from './project-discover-wave13.js';
import type { ProjectFilterQuery, ProjectRow } from './project-types.js';

export const SPECIAL_POOL_FULL_ENRICH_LIMIT = 800;
export const SPECIAL_LIGHT_SCAN_LIMIT = 50_000;
const DAY_MS = 86_400_000;

export const SPECIAL_FULL_COLUMNS = `handle, display_name, avatar_url, pool_tier, grade, opportunity_kind, is_old_protocol_whitelist,
  chain_slug, chain_label, sector_narrative, mechanism_type, sub_narrative, stage, one_liner_zh, one_liner_en,
  why_worth_zh, why_worth_en, how_to_play_zh, how_to_play_en, risk_note_zh, risk_note_en, window_text_zh, window_text_en,
  website_url, canonical_root_domain, domain_verification_json, docs_url, github_url, contract_address, contract_chain,
  tg_channel_url, farcaster_handle, best_tweet_url, health_status, confidence, signal_score, first_seen_at,
  first_seen_followers, current_followers, followers_24h_delta, followers_24h_pct, first_discoverer, account_created_at,
  bought_account_score, veto_badges_json, cost_breakdown_json, security_alert_json, funding_verification_status,
  funding_amount_usd, funding_label_zh, lead_investors_json, entry_play_tag_zh, endorsement_summary_json, bot_grade,
  bot_ratio, bot_evidence_json, rename_history_json, profile_json, last_tweet_at, signal_layer, pool_reason_zh,
  pool_reason_en, last_rewake_at, zombie_flagged_at, campaign_phase_zh, campaign_phase_en, campaign_summary_zh,
  campaign_summary_en, token_status, campaign_gen, is_official_icm, inbound_elites_json, x_rest_id, cashtag,
  sybil_status, sybil_confidence, sybil_reason_zh, smart_delta_24h, momentum_quadrant, last_material_update_at,
  material_update_reason_zh, entity_kind, affiliated_project_handle, is_independent_launchpad, launch_timing_status,
  has_funding_badge, v3_featured_status, v3_evidence_summary_json, is_backfill, surfaced_at, version, created_at, updated_at`;

export const SPECIAL_LIGHT_COLUMNS = `handle, display_name, avatar_url, pool_tier, grade, opportunity_kind, is_old_protocol_whitelist,
  chain_slug, chain_label, sector_narrative, mechanism_type, sub_narrative, stage, one_liner_zh, one_liner_en,
  why_worth_zh, why_worth_en, how_to_play_zh, how_to_play_en, risk_note_zh, risk_note_en, window_text_zh, window_text_en,
  website_url, canonical_root_domain, signal_score, first_seen_at, first_seen_followers,
  current_followers, followers_24h_delta, followers_24h_pct, first_discoverer, bought_account_score, veto_badges_json, cost_breakdown_json,
  funding_amount_usd, funding_label_zh, entry_play_tag_zh, endorsement_summary_json, bot_evidence_json, last_tweet_at, signal_layer,
  pool_reason_zh, pool_reason_en, last_rewake_at, zombie_flagged_at, campaign_phase_zh, campaign_summary_zh,
  token_status, campaign_gen, sybil_status, sybil_confidence, sybil_reason_zh, bot_ratio, smart_delta_24h, momentum_quadrant,
  last_material_update_at, material_update_reason_zh, entity_kind, is_independent_launchpad, launch_timing_status,
  has_funding_badge, v3_featured_status, v3_evidence_summary_json, surfaced_at, created_at, updated_at`;

export function buildSpecialBaseWhere(
  poolMode: DiscoverPoolMode,
  query: ProjectFilterQuery,
  nowMs: number,
  excludeSkippedHandles: ReadonlyArray<string> = [],
): { sql: string; params: Array<string | number> } {
  const clauses: string[] = [];
  const params: Array<string | number> = [];
  if (poolMode === 'parked') {
    clauses.push(`pool_tier = 'parked'`);
  } else {
    const cutoff = new Date(nowMs - 7 * DAY_MS).toISOString();
    clauses.push(`pool_tier IN ('archived', 'dropped', 'parked', 'wild') AND (updated_at >= ? OR COALESCE(zombie_flagged_at, '') >= ?)`);
    params.push(cutoff, cutoff);
  }
  // Mirror preEcosystemFiltered's unconditional isNonProtocolEntityKind(row.entity_kind) exclusion.
  // `entity_kind` is written as canonical lowercase values, so plain equality keeps SQLite sargable.
  clauses.push(`(entity_kind IS NULL OR entity_kind = '' OR LOWER(entity_kind) = 'protocol_or_product')`);
  const skipHandles = Array.from(new Set(excludeSkippedHandles.map((h) => String(h || '').trim().toLowerCase()).filter(Boolean)));
  if (skipHandles.length > 0 && skipHandles.length <= 900) {
    clauses.push(`LOWER(handle) NOT IN (${skipHandles.map(() => '?').join(',')})`);
    params.push(...skipHandles);
  }
  const ratings = parseCsvValues(query.rating).map((r) => r.toUpperCase());
  if (ratings.length > 0) {
    clauses.push(`UPPER(COALESCE(grade, '')) IN (${ratings.map(() => '?').join(',')})`);
    params.push(...ratings);
  }
  if (query.opportunity_type) {
    clauses.push(`LOWER(COALESCE(opportunity_kind, '')) = ?`);
    params.push(String(query.opportunity_type).trim().toLowerCase());
  }
  return { sql: `WHERE ${clauses.join(' AND ')}`, params };
}

export function hasSpecialComplexFilters(query: ProjectFilterQuery): boolean {
  const s = (v: unknown) => String(v ?? '').trim();
  return Boolean(
    s(query.q) || s(query.ecosystem) || s(query.chains) || s(query.sector) || s(query.category) || s(query.quick_view) ||
    query.mechanism || query.early_meme || s(query.signal_source) || s(query.risk) || s(query.stage) || s(query.access) ||
    query.include_unknown || query.first_observed_days || query.exclude_sybil || s(query.digest) || s(query.timeframe) ||
    s(query.cost_tier) || s(query.endorsement) || query.min_smart || query.urgent_48h || query.early_1k || query.skipped ||
    query.unread_only || s(query.inbox_mode) || query.pre_launch_only || query.has_funding ||
    s(query.sort).toLowerCase() === 'upcoming',
  );
}

export function buildSpecialOrderBySql(query: ProjectFilterQuery, poolMode: DiscoverPoolMode, tab: string): string {
  const raw = String(query.sort || '').trim().toLowerCase();
  const cat = normalizeV3Category(query.category || query.sector || query.quick_view);
  const sortMode = raw || (tab === 'all' || cat === 'meme_launchpad' ? 'first_observed' : '');
  if (sortMode === 'first_observed' || sortMode === 'latest' || sortMode === 'newest') {
    return `ORDER BY (CASE WHEN COALESCE(first_seen_at, '') != '' AND COALESCE(created_at, '') != '' THEN MIN(first_seen_at, created_at)
      ELSE COALESCE(NULLIF(first_seen_at, ''), NULLIF(created_at, ''), '') END) DESC, handle ASC`;
  }
  if (sortMode === 'surfaced') return `ORDER BY COALESCE(NULLIF(surfaced_at, ''), NULLIF(first_seen_at, ''), NULLIF(created_at, ''), '') DESC, handle ASC`;
  if (sortMode === 'recent_update') {
    return `ORDER BY (CASE WHEN COALESCE(last_material_update_at, '') > COALESCE(updated_at, '') THEN last_material_update_at ELSE COALESCE(updated_at, '') END) DESC, handle ASC`;
  }
  if (sortMode === 'hunters_24h') return `ORDER BY handle ASC`;
  const cmpSort = sortMode === 'score' ? 'recommend' : (raw || '');
  if (!raw && poolMode === 'parked') return `ORDER BY signal_score DESC, updated_at DESC, handle ASC`;
  if (!raw && poolMode === 'removed_7d') return `ORDER BY updated_at DESC, handle ASC`;
  if (cmpSort === 'growth' || cmpSort === 'hot') return `ORDER BY followers_24h_pct DESC, followers_24h_delta DESC, updated_at DESC, signal_score DESC, handle ASC`;
  return `ORDER BY CASE UPPER(COALESCE(grade, '')) WHEN 'S' THEN 3 WHEN 'A' THEN 2 WHEN 'B' THEN 1 ELSE 0 END DESC, signal_score DESC, COALESCE(first_seen_at, '') DESC, handle ASC`;
}

export function loadSqlChainFacets(intelDb: DatabaseSync, whereSql: string, params: Array<string | number>): ChainFacetItem[] {
  const rows = intelDb.prepare(`
    SELECT COALESCE(NULLIF(LOWER(chain_slug), ''), '') AS slug, COALESCE(chain_label, '') AS label, COUNT(*) AS cnt
    FROM projects ${whereSql} GROUP BY 1, 2
  `).all(...params) as Array<{ slug?: string; label?: string; cnt?: number }>;
  const map = new Map<string, ChainFacetItem>();
  for (const r of rows) {
    const info = normalizeCanonicalChain(String(r.slug || ''), String(r.label || ''));
    const slug = info?.slug || String(r.slug || '').trim().toLowerCase();
    if (!slug) continue;
    const name = info?.name || String(r.label || slug);
    const cnt = Number(r.cnt || 0);
    const prev = map.get(slug);
    if (prev) prev.count += cnt;
    else map.set(slug, { slug, name, count: cnt });
  }
  return Array.from(map.values()).filter((c) => c.count > 0).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export function loadSpecialFullRowsByHandles(intelDb: DatabaseSync, handles: string[]): ProjectRow[] {
  const clean = Array.from(new Set(handles.map((h) => h.toLowerCase()).filter(Boolean)));
  if (clean.length === 0) return [];
  const ph = clean.map(() => '?').join(',');
  const rows = intelDb.prepare(`SELECT ${SPECIAL_FULL_COLUMNS} FROM projects WHERE LOWER(handle) IN (${ph})`).all(...clean) as unknown as ProjectRow[];
  const by = new Map(rows.map((r) => [String(r.handle || '').toLowerCase(), r]));
  return handles.map((h) => by.get(h.toLowerCase())).filter(Boolean) as ProjectRow[];
}
