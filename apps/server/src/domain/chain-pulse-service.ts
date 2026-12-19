/**
 * Wave 10 — Real-Data Full-Chain Overview & Single-Chain Pulse Aggregation Engine (<300 lines).
 * Pure read-only SQLite aggregation across `chain_rosters`, `projects`, `signal_pool`,
 * `project_milestones`, `endorsement_edges`, and `raw_events`.
 * Enforces 48h Free paywall redaction, debug-copy scrubbing, and smart-account anonymization.
 */

import type { DatabaseSync } from 'node:sqlite';
import { sanitizeUserFacingText } from '@reson/core';
import { isStaleOneShotMilestone } from './calendar-enricher.js';
import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';
import { cleanChainFeedText, cleanInspectorSignalSummary, cleanMilestoneCopy, cleanWarRoomChainName, isPlaceholderNoiseText, resolveDisplaySignalScore, stripGenericSignalTitle } from './copy-hygiene.js';
import { evaluateProjectPaywall, sanitizeLockedSectorTag } from './paywall.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';
import { FOCUS_WARZONE_SLUGS, FOCUS_WARZONE_SLUG_SET, UNANNOUNCED_CHAIN_SLUGS, applyFocusOverviewEnrichment, buildSingleChainDeepExtras, isPseudoChainSlug, stripFeedMilestoneBoilerplate, type ChainInsiderSummary, type ChainOnchainPulseSnapshot } from './chain-deep-presenter.js';
import { EXTRA_CHAIN_SLUG_ALIASES, buildEcosystemDirectoryForChain, buildEcosystemOverviewIndex, buildEcosystemPeople, type ChainOverviewPreviewApp, type EcosystemAppItem, type EcosystemPeople } from './ecosystem-directory-service.js';
import { resolveChainPassport, type ChainGroup, type ChainPassport, type ChainStage, type EcosystemCategoryId } from './ecosystem-taxonomy.js';
import { mergeChainOnchainFlow, type ChainOnchainFlow } from './onchain-flow-sync.js';
import { buildChainSmartMoneyMigration, buildOverviewSmartMoneyMap, buildSectorHeatAndHotTop5, type ChainSmartMoneyMigration, type HotProjectItem, type SectorHeatItem, type SmartMoneyScoutItem } from './smart-money-flow-service.js';
import { withDbReadCache } from './read-cache.js';
import { normalizeTimezonesToUtc8 } from '../signal-pipeline/timezone-normalizer.js';

export { FOCUS_WARZONE_SLUGS, type ChainInsiderSummary, type ChainOnchainFlow, type ChainOnchainPulseSnapshot, type ChainOverviewPreviewApp, type ChainPassport, type ChainSmartMoneyMigration, type EcosystemAppItem, type EcosystemPeople, type HotProjectItem, type SectorHeatItem, type SmartMoneyScoutItem };

export type ChainTvlMap = Record<string, { tvlUsd: number; tvlLabel: string }>;
export interface ChainPulseOptions { isPro: boolean; nowMs?: number; tvlMap?: ChainTvlMap; }

export interface ChainPulseSidebarItem {
  slug: string; name: string; heat_tier: string;
  curated_count: number; sa_count: number; surging_24h_count: number;
  live_signals_count: number; upcoming_milestones_count: number; smart_endorsements_count: number;
  tvl_usd: number | null; tvl_label: string; tvl_change_7d?: number | null;
  dex_volume_24h?: number | null; dex_change_1d?: number | null; fees_24h?: number | null;
  wallets_count?: number | null; wallets_kind?: 'daa' | 'total_wallets' | null; tx_24h?: number | null;
  smart_inflow_7d?: number; top_scouts?: SmartMoneyScoutItem[]; top_sector?: EcosystemCategoryId | null;
  tvl_sparkline?: number[]; wallets_sparkline?: number[];
  is_focus_warzone?: boolean; stage_kind?: 'launch_eve' | 'mainnet_live'; stage_label_zh?: string;
  onchain_pulse?: ChainOnchainPulseSnapshot;
  ecosystem_total_count?: number; core_infra_count?: number;
  chain_group?: ChainGroup; stage?: ChainStage; tagline_zh?: string; tagline_en?: string;
  top_apps_preview?: ChainOverviewPreviewApp[];
}
export interface ChainPulseFeedItem {
  id: string; kind: 'official_signal' | 'smart_money' | 'funding_or_dev';
  chain_slug: string; chain_name: string; project_handle: string | null; display_name: string;
  title_zh: string; summary_zh: string; source_url: string; source_tag_zh?: string; occurred_at: string; locked: boolean;
}
export interface ChainPulseMilestoneItem {
  id: number; project_handle: string | null; display_name: string; chain_slug: string;
  stage_name_zh: string; time_label_zh: string; starts_at: string | null; ends_at: string | null; status: string; entry_url: string; locked: boolean;
}
export interface ChainPulseProjectCard {
  handle: string | null; display_name: string; avatar_url: string; grade: string;
  signal_score: number; sector: string; followers_count: number; followers_24h_pct: number;
  smart_count: number; one_liner_zh: string; one_liner_en: string; gameplay_hint_zh: string; risk_note_zh: string; website_url: string; locked: boolean;
}
export interface AllChainsOverviewResponse {
  focus_chains: ChainPulseSidebarItem[]; chains: ChainPulseSidebarItem[];
  top_surging_chains: ChainPulseSidebarItem[]; top_smart_money_chains: ChainPulseSidebarItem[];
  global_hot_feed: ChainPulseFeedItem[];
}
export interface SingleChainPulseResponse {
  chain: { slug: string; name: string; heat_tier: string; tvl_usd: number | null; tvl_label: string; official_anchors: Record<string, string>; };
  metrics: { sa_count: number; curated_count: number; surging_24h_count: number; upcoming_milestones_count: number; smart_endorsements_count: number; live_signals_count: number; tvl_usd: number | null; tvl_label: string; };
  chain_passport: ChainPassport; ecosystem_directory: EcosystemAppItem[]; ecosystem_people: EcosystemPeople;
  onchain_flow: ChainOnchainFlow; sector_heat: SectorHeatItem[]; hot_projects_top5: HotProjectItem[]; smart_money_migration: ChainSmartMoneyMigration;
  onchain_pulse?: ChainOnchainPulseSnapshot; insider_summary?: ChainInsiderSummary;
  live_feed: ChainPulseFeedItem[]; upcoming_milestones: ChainPulseMilestoneItem[]; projects_matrix: ChainPulseProjectCard[];
}

const CANONICAL_CHAIN_NAMES: Readonly<Record<string, string>> = Object.freeze({
  giwa: 'GIWA', zero: 'Zero', robinhood: 'Robinhood', bsc: 'BSC', ethereum: 'Ethereum',
  solana: 'Solana', base: 'Base', arbitrum: 'Arbitrum', bitcoin: 'Bitcoin', hyperevm: 'HyperEVM',
  monad: 'Monad', canton: 'Canton', xlayer: 'X Layer', elysium: 'Elysium', aptos: 'Aptos',
  cardano: 'Cardano', aztec: 'Aztec', berachain: 'Berachain', injective: 'Injective', sei: 'Sei',
  megaeth: 'MegaETH', optimism: 'Optimism', movement: 'Movement', sui: 'Sui', starknet: 'Starknet',
  ink: 'Ink', ton: 'TON', avalanche: 'Avalanche', polygon: 'Polygon', sonic: 'Sonic',
  abstract: 'Abstract', linea: 'Linea', 'deai-chains': 'DeAI Chains', multichain: '多链',
});
const SLUG_ALIAS: Readonly<Record<string, string>> = Object.freeze({
  ...EXTRA_CHAIN_SLUG_ALIASES,
  'elysium-kinetiq': 'elysium', elysiumkinetiq: 'elysium', 'multi-chain': 'multichain', multi: 'multichain',
  'x-layer': 'xlayer', bnb: 'bsc', 'bnb-chain': 'bsc', eth: 'ethereum', sol: 'solana', btc: 'bitcoin', arb: 'arbitrum',
  'cardano-evm': 'cardano', aztecl2: 'aztec', 'aztec-l2': 'aztec', op: 'optimism', 'op-mainnet': 'optimism',
});

function mergeChainSlug(raw: unknown): string {
  const s = String(raw ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '');
  return s ? (SLUG_ALIAS[s] ?? s) : '';
}

export function canonicalChainDisplayName(slug: string, rawName?: string): string {
  const canon = mergeChainSlug(slug);
  if (CANONICAL_CHAIN_NAMES[canon]) return CANONICAL_CHAIN_NAMES[canon]!;
  const cleaned = cleanWarRoomChainName(rawName || '').replace(/生态$/g, '').trim();
  if (cleaned) return cleaned;
  return canon ? canon.replace(/(^|-)([a-z])/g, (_, sep: string, c: string) => `${sep ? ' ' : ''}${c.toUpperCase()}`) : '多链';
}

const safeJson = <T>(raw: unknown, fb: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fb; } };
function cleanAnchors(rawJson: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(safeJson<Record<string, unknown>>(rawJson, {}))) if (typeof v === 'string' && v.trim()) out[k] = v.trim();
  return out;
}

interface ProjectSnap {
  handle: string; display_name: string; avatar_url: string; chain_slug: string; grade: string;
  pool_tier: string; signal_score: number; sector: string; followers: number;
  followers_24h_delta: number; followers_24h_pct: number; one_liner_zh: string; one_liner_en: string;
  gameplay_hint_zh: string; risk_note_zh: string; website_url: string; locked: boolean;
}

function loadProjectIndex(intelDb: DatabaseSync, isPro: boolean, nowMs: number): Map<string, ProjectSnap> {
  return withDbReadCache(intelDb, `shared:proj_idx:v2:${isPro ? 1 : 0}`, 600_000, nowMs, () => {
    const rows = intelDb.prepare(`
      SELECT LOWER(handle) AS h, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier,
             signal_score, sector_narrative, current_followers, first_seen_followers, followers_24h_delta,
             followers_24h_pct, one_liner_zh, one_liner_en, how_to_play_zh, risk_note_zh, website_url, first_seen_at
      FROM projects WHERE pool_tier NOT IN ('dropped', 'archived', 'parked') AND UPPER(grade) != 'REJECT'
    `).all() as Array<Record<string, unknown>>;
    const map = new Map<string, ProjectSnap>();
    for (const r of rows) {
      const handle = String(r.h || '');
      if (!handle) continue;
      const followers = Number(r.current_followers ?? r.first_seen_followers ?? 0);
      const pw = evaluateProjectPaywall(
        { first_seen_at: String(r.first_seen_at || ''), grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''), followers, first_seen_followers: Number(r.first_seen_followers ?? 0) },
        { isPro, nowMs },
      );
      const canonicalChain = normalizeCanonicalChain(String(r.chain_slug || ''), String(r.chain_label || ''));
      const resolvedSlug = mergeChainSlug(canonicalChain?.slug || r.chain_slug || r.chain_label);
      map.set(handle, {
        handle, display_name: String(r.display_name || handle), avatar_url: String(r.avatar_url || ''),
        chain_slug: resolvedSlug, grade: String(r.grade || 'PENDING').toUpperCase(),
        pool_tier: String(r.pool_tier || 'observation'), signal_score: resolveDisplaySignalScore(r.signal_score, r.grade),
        sector: String(r.sector_narrative || ''), followers, followers_24h_delta: Number(r.followers_24h_delta || 0),
        followers_24h_pct: Number(r.followers_24h_pct || 0), one_liner_zh: String(r.one_liner_zh || ''),
        one_liner_en: String(r.one_liner_en || ''), gameplay_hint_zh: String(r.how_to_play_zh || ''),
        risk_note_zh: String(r.risk_note_zh || ''), website_url: String(r.website_url || ''), locked: pw.locked,
      });
    }
    return map;
  });
}

function loadSmartCounts(intelDb: DatabaseSync): Map<string, number> {
  return withDbReadCache(intelDb, 'shared:smart_counts', 600_000, Date.now(), () => {
    const map = new Map<string, number>();
    for (const r of intelDb.prepare(`SELECT LOWER(p.handle) AS h, COUNT(DISTINCT e.entity_handle) AS cnt FROM projects p INNER JOIN endorsement_edges e ON LOWER(e.target_handle) = LOWER(p.handle) WHERE p.pool_tier != 'parked' AND (p.pool_tier != 'dropped' OR COALESCE(p.current_followers, 0) >= 3000) GROUP BY LOWER(p.handle)`).all() as Array<{ h: string; cnt: number }>) if (r.h) map.set(r.h, Number(r.cnt || 0));
    return map;
  });
}

function cleanFeedTzCopy(raw: string): string {
  const bjParenRe = /[（(]\s*北京(?:时间)?\s*\d{1,2}:\d{2}(?:\s*UTC\+8)?\s*[）)]/gi;
  let s = normalizeTimezonesToUtc8(raw).replace(/[（(]\s*预计时间[^）)]*[）)]/gi, '').replace(/[（(]\s*UTC\+8\s*[,，]\s*原[^）)]*[）)]/gi, '');
  let seenBj = false;
  s = s.replace(bjParenRe, (m) => (seenBj ? '' : ((seenBj = true), m)));
  if (/北京(?:时间)?\s*\d{1,2}:\d{2}/.test(s.replace(bjParenRe, ''))) s = s.replace(bjParenRe, '');
  return s.replace(/[（(]\s*[）)]/g, '').replace(/\s{2,}/g, ' ').trim();
}

function buildChainFeed(intelDb: DatabaseSync, projMap: Map<string, ProjectSnap>, filterSlug: string | null, limit: number): ChainPulseFeedItem[] {
  const items: ChainPulseFeedItem[] = [];
  const seenFingerprints = new Set<string>();
  const pushUnique = (item: ChainPulseFeedItem) => {
    const fp = `${item.project_handle || item.chain_slug}:${item.summary_zh.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 44)}`;
    if (!fp || seenFingerprints.has(fp)) return;
    seenFingerprints.add(fp);
    items.push(item);
  };
  const safeFeedChain = (raw: string): { slug: string; name: string } => {
    const s = String(raw || '').trim().toLowerCase();
    return !s || UNANNOUNCED_CHAIN_SLUGS.has(s) ? { slug: '', name: '' } : { slug: s, name: canonicalChainDisplayName(s) };
  };
  const sigRows = intelDb.prepare(`SELECT id, LOWER(project_handle) AS h, title_zh, summary_zh, source_url, action_url, event_occurred_at FROM signal_pool WHERE certainty IN ('security_alert','confirmed_actionable','uncertain_teaser') AND pool_status != 'dismissed' ORDER BY event_occurred_at DESC LIMIT 100`).all() as Array<Record<string, unknown>>;
  for (const s of sigRows) {
    const h = String(s.h || '').trim().replace(/^@+/, '').toLowerCase();
    const p = projMap.get(h);
    const slug = p?.chain_slug || '';
    if (filterSlug && slug !== filterSlug) continue;
    const fc = safeFeedChain(slug);
    const locked = Boolean(p?.locked);
    const rawT = String(s.title_zh || '');
    const rawS = String(s.summary_zh || '');
    if (!locked && isPlaceholderNoiseText(rawT) && isPlaceholderNoiseText(rawS)) continue;
    const cleanTitle = cleanChainFeedText(stripGenericSignalTitle(cleanFeedTzCopy(sanitizeUserFacingText(cleanInspectorSignalSummary(rawT), { lang: 'zh' }))), h);
    const cleanSum = isPlaceholderNoiseText(rawS) ? '' : cleanChainFeedText(stripFeedMilestoneBoilerplate(cleanFeedTzCopy(sanitizeUserFacingText(cleanInspectorSignalSummary(rawS), { lang: 'zh' }))), h);
    if (!locked && !cleanTitle && !cleanSum) continue;
    const lockedLabel = fc.name ? `${fc.name}早期项目` : '早期项目';
    pushUnique({
      id: `sig:${String(s.id)}`, kind: 'official_signal', chain_slug: fc.slug, chain_name: fc.name,
      project_handle: locked ? null : (p?.handle || h || null), display_name: locked ? lockedLabel : (p?.display_name || h || fc.name),
      title_zh: locked ? `${fc.name || '生态'}最新动态（48h Pro 优先窗口）` : (cleanTitle || `${p?.display_name || h} 官方动态`),
      summary_zh: locked ? '48h Pro 优先窗口保护中，升级后可查看完整动态与入口。' : (cleanSum || cleanTitle),
      source_url: locked ? '' : String(s.action_url || s.source_url || ''), occurred_at: String(s.event_occurred_at || ''), locked,
    });
  }

  const rawRows = intelDb.prepare(`SELECT id, source_type, LOWER(project_handle) AS h, payload_json, received_at FROM raw_events WHERE source_type IN ('rootdata_raise','rootdata_raises','github_new_repo','farcaster') ORDER BY received_at DESC LIMIT 60`).all() as Array<Record<string, unknown>>;
  for (const r of rawRows) {
    const h = String(r.h || '').trim().replace(/^@+/, '').toLowerCase();
    const p = projMap.get(h);
    const payload = safeJson<Record<string, unknown>>(r.payload_json, {});
    const slug = p?.chain_slug || mergeChainSlug(payload.chain || payload.channel || '');
    if (filterSlug && slug !== filterSlug) continue;
    const fc = safeFeedChain(slug);
    const locked = Boolean(p?.locked);
    const src = String(r.source_type || '');
    const label = src.includes('rootdata') ? '融资动态' : src === 'github_new_repo' ? '开源新仓' : '开发者频道动态';
    const summary = cleanChainFeedText(stripFeedMilestoneBoilerplate(sanitizeUserFacingText(cleanInspectorSignalSummary(String(payload.summary_zh || payload.text || payload.description || payload.name || p?.one_liner_zh || '')).slice(0, 160), { lang: 'zh' })), h);
    pushUnique({
      id: `raw:${String(r.id)}`, kind: 'funding_or_dev', chain_slug: fc.slug, chain_name: fc.name,
      project_handle: locked ? null : (p?.handle || h || null), display_name: locked ? `${fc.name || ''}早期项目` : (p?.display_name || String(payload.name || h || fc.name)),
      title_zh: locked ? `${fc.name || '生态'} · ${label}（48h Pro 优先）` : `${p?.display_name || String(payload.name || h)} · ${label}`,
      summary_zh: locked ? '48h Pro 优先窗口保护中。' : (summary || `${label}已收录，待进一步验证。`),
      source_url: locked ? '' : String(payload.url || payload.html_url || payload.source_url || p?.website_url || ''), occurred_at: String(r.received_at || ''), locked,
    });
  }

  const deltaRows = intelDb.prepare(`SELECT LOWER(target_handle) AS h, COUNT(DISTINCT entity_handle) AS cnt, MAX(last_seen_at) AS seen_at FROM endorsement_edges WHERE discovery_mode = 'live_delta' GROUP BY LOWER(target_handle) HAVING COUNT(DISTINCT entity_handle) >= 2 ORDER BY seen_at DESC LIMIT 60`).all() as Array<{ h: string; cnt: number; seen_at: string }>;
  for (const d of deltaRows) {
    const p = projMap.get(d.h);
    if (!p || (filterSlug && p.chain_slug !== filterSlug)) continue;
    const fc = safeFeedChain(p.chain_slug);
    const rawOl = /(?:潜伏种子库|待(?:进一步|深度|共振)?(?:核验|研判)|自动重定向发现)/.test(p.one_liner_zh) ? '' : p.one_liner_zh;
    const cleanOneLiner = cleanChainFeedText(sanitizeUserFacingText(cleanInspectorSignalSummary(rawOl), { lang: 'zh' }), p.handle);
    pushUnique({
      id: `sm:${d.h}:${String(d.seen_at).slice(0, 10)}`, kind: 'smart_money', chain_slug: fc.slug, chain_name: fc.name,
      project_handle: p.locked ? null : p.handle, display_name: p.locked ? `${fc.name || ''}早期项目` : p.display_name,
      title_zh: p.locked ? `${fc.name || '生态'}早期项目获 ${d.cnt} 位聪明账号最新关注` : `${p.display_name} 获 ${d.cnt} 位聪明账号最新关注`,
      summary_zh: p.locked ? 'Pro 抢先看窗口保护中，已获多位聪明账号早期关注。' : (cleanOneLiner || `共 ${d.cnt} 位聪明账号新增关注，已加入重点跟踪。`),
      source_url: p.locked ? '' : p.website_url, occurred_at: String(d.seen_at || ''), locked: p.locked,
    });
  }
  return items.sort((a, b) => b.occurred_at.localeCompare(a.occurred_at)).slice(0, limit);
}

function buildChainStats(intelDb: DatabaseSync, projMap: Map<string, ProjectSnap>, smartCounts: Map<string, number>, isPro: boolean, nowMs: number, tvlMap?: ChainTvlMap): Map<string, ChainPulseSidebarItem> {
  const base = withDbReadCache(intelDb, `shared:chain_stats:${isPro ? 1 : 0}`, 600_000, nowMs, () => {
  const bySlug = new Map<string, ChainPulseSidebarItem>();
  const ensure = (rawSlug: string, rawName = '', heat = 'cold'): ChainPulseSidebarItem => {
    const slug = mergeChainSlug(rawSlug);
    let item = bySlug.get(slug);
    if (!item) {
      const tvl = tvlMap?.[slug] ?? (slug === 'robinhood' ? tvlMap?.['robinhood-chain'] : undefined);
      item = { slug, name: canonicalChainDisplayName(slug, rawName), heat_tier: heat, curated_count: 0, sa_count: 0, surging_24h_count: 0, live_signals_count: 0, upcoming_milestones_count: 0, smart_endorsements_count: 0, tvl_usd: tvl?.tvlUsd ?? null, tvl_label: tvl?.tvlLabel ?? '' };
      bySlug.set(slug, item);
    }
    return item;
  };

  const rosterSlugs = new Set<string>();
  const heatRank = (h: string) => (h === 'hot' ? 2 : h === 'warm' ? 1 : 0);
  for (const r of intelDb.prepare(`SELECT slug, display_name, display_name_zh, heat_tier FROM chain_rosters WHERE status = 'active'`).all() as Array<{ slug: string; display_name: string; display_name_zh: string; heat_tier: string }>) {
    const slug = mergeChainSlug(r.slug);
    if (!slug) continue;
    rosterSlugs.add(slug);
    const item = ensure(slug, r.display_name_zh || r.display_name, r.heat_tier || 'warm');
    if (heatRank(r.heat_tier || '') > heatRank(item.heat_tier)) item.heat_tier = r.heat_tier;
  }
  const cutoff7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const cutoff72hIso = new Date(nowMs - 72 * 3_600_000).toISOString();
  const warmingHandles = new Set<string>();
  for (const e of intelDb.prepare(`SELECT DISTINCT LOWER(p.handle) AS h FROM projects p INNER JOIN endorsement_edges e ON LOWER(e.target_handle) = LOWER(p.handle) WHERE p.pool_tier IN ('featured','tracked','observation') AND UPPER(COALESCE(p.grade, '')) IN ('S','A','B') AND COALESCE(e.first_seen_at, e.last_seen_at, '') >= ?`).all(cutoff7dIso) as Array<{ h?: string }>) if (e.h) warmingHandles.add(e.h);
  for (const s of intelDb.prepare(`SELECT DISTINCT LOWER(project_handle) AS h FROM signal_pool WHERE certainty IN ('confirmed_actionable','uncertain_teaser') AND pool_status != 'dismissed' AND event_occurred_at >= ?`).all(cutoff72hIso) as Array<{ h?: string }>) if (s.h) warmingHandles.add(s.h);
  for (const p of projMap.values()) {
    if (!p.chain_slug) continue;
    const item = ensure(p.chain_slug);
    const isCurated = (p.pool_tier === 'featured' || p.pool_tier === 'tracked') && (p.grade === 'S' || p.grade === 'A' || p.grade === 'B');
    if (isCurated) item.curated_count += 1;
    if (p.grade === 'S' || p.grade === 'A') item.sa_count += 1;
    if ((p.grade === 'S' || p.grade === 'A') && isCurated && warmingHandles.has(p.handle)) item.surging_24h_count += 1;
    item.smart_endorsements_count += smartCounts.get(p.handle) || 0;
  }
  for (const s of intelDb.prepare(`SELECT LOWER(project_handle) AS h, COUNT(*) AS cnt FROM signal_pool WHERE certainty IN ('security_alert','confirmed_actionable','uncertain_teaser') AND pool_status != 'dismissed' GROUP BY LOWER(project_handle)`).all() as Array<{ h: string; cnt: number }>) {
    const slug = projMap.get(s.h)?.chain_slug;
    if (slug && bySlug.has(slug)) bySlug.get(slug)!.live_signals_count += Number(s.cnt || 0);
  }
  const seenStatsMs = new Set<string>();
  for (const m of intelDb.prepare(`SELECT LOWER(project_handle) AS h, stage_key, stage_name_zh, stage_name_en, starts_at, ends_at, status FROM project_milestones WHERE status IN ('upcoming','ongoing','live')`).all() as Array<Record<string, unknown>>) {
    const h = String(m.h || '');
    const slug = projMap.get(h)?.chain_slug;
    if (!slug || !bySlug.has(slug)) continue;
    if (resolveMilestoneStatus(m as unknown as CalendarMilestoneLike, nowMs) === 'ended') continue;
    if (isStaleOneShotMilestone(m as Record<string, string | null>, nowMs)) continue;
    const endMs = parseRawTimestampMs(m.ends_at, nowMs);
    if (endMs !== null && endMs <= nowMs) continue;
    const dayKey = `${slug}:${h}:${String(m.starts_at || m.ends_at || m.stage_name_zh || '').slice(0, 10)}`;
    if (seenStatsMs.has(dayKey)) continue;
    seenStatsMs.add(dayKey);
    bySlug.get(slug)!.upcoming_milestones_count += 1;
  }
  for (const [slug, item] of bySlug.entries()) {
    if (!rosterSlugs.has(slug) && (/-$|--|pseudochain|zolanal/i.test(slug) || (item.curated_count === 0 && item.live_signals_count === 0))) bySlug.delete(slug);
  }
  return bySlug;
  });
  if (!tvlMap || Object.keys(tvlMap).length === 0) return base;
  const merged = new Map<string, ChainPulseSidebarItem>();
  for (const [k, item] of base.entries()) {
    const tvl = tvlMap[k] ?? (k === 'robinhood' ? tvlMap['robinhood-chain'] : undefined);
    merged.set(k, tvl ? { ...item, tvl_usd: tvl.tvlUsd, tvl_label: tvl.tvlLabel } : item);
  }
  return merged;
}

export function getAllChainsOverview(intelDb: DatabaseSync, opts: ChainPulseOptions): AllChainsOverviewResponse {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const projMap = loadProjectIndex(intelDb, opts.isPro, nowMs);
  const smartCounts = loadSmartCounts(intelDb);
  const bySlug = buildChainStats(intelDb, projMap, smartCounts, opts.isPro, nowMs, opts.tvlMap);
  const ecoStats = buildEcosystemOverviewIndex(intelDb, smartCounts, { isPro: opts.isPro, nowMs, mergeSlug: mergeChainSlug, knownSlugs: bySlug.keys() });
  const smartOverview = buildOverviewSmartMoneyMap(intelDb, opts.isPro, nowMs);
  const attachEco = (c: ChainPulseSidebarItem): ChainPulseSidebarItem => {
    const es = ecoStats.get(c.slug);
    const pp = resolveChainPassport(c.slug);
    const flow = mergeChainOnchainFlow(c.slug, c.onchain_pulse, nowMs);
    const sm = smartOverview.get(c.slug);
    return {
      ...c, ecosystem_total_count: Math.max(c.curated_count, es?.ecosystem_total_count ?? 0), core_infra_count: es?.core_infra_count ?? 0,
      chain_group: pp.group, stage: pp.stage, tagline_zh: pp.tagline_zh, tagline_en: pp.tagline_en, top_apps_preview: es?.top_apps_preview ?? [],
      tvl_change_7d: flow.tvl_change_7d, dex_volume_24h: flow.dex_volume_24h, dex_change_1d: flow.dex_change_1d, fees_24h: flow.fees_24h,
      wallets_count: flow.wallets_count, wallets_kind: flow.wallets_kind, tx_24h: flow.tx_24h,
      smart_inflow_7d: sm?.smart_inflow_7d ?? 0, top_scouts: sm?.top_scouts ?? [], top_sector: es?.top_sector ?? null,
      tvl_sparkline: flow.tvl_sparkline, wallets_sparkline: flow.wallets_sparkline,
    };
  };
  const { focus_chains, enrichedBySlug } = applyFocusOverviewEnrichment(intelDb, bySlug, Array.from(projMap.values()), { nowIso, canonicalName: (s) => canonicalChainDisplayName(s), tvlMap: opts.tvlMap });
  const score = (c: ChainPulseSidebarItem) => c.curated_count * 2 + (c.ecosystem_total_count ?? 0) * 0.6 + c.surging_24h_count * 12 + c.live_signals_count * 1.5 + Math.min(200, c.smart_endorsements_count) * 0.2;
  const chains = Array.from(enrichedBySlug.values()).filter((c) => !isPseudoChainSlug(c.slug)).map(attachEco).sort((a, b) => score(b) - score(a) || b.curated_count - a.curated_count || a.slug.localeCompare(b.slug));
  return {
    focus_chains: focus_chains.map(attachEco), chains,
    top_surging_chains: [...chains].sort((a, b) => b.surging_24h_count - a.surging_24h_count || b.curated_count - a.curated_count).slice(0, 5),
    top_smart_money_chains: [...chains].sort((a, b) => (b.smart_inflow_7d || 0) - (a.smart_inflow_7d || 0) || b.smart_endorsements_count - a.smart_endorsements_count || b.sa_count - a.sa_count).slice(0, 5),
    global_hot_feed: buildChainFeed(intelDb, projMap, null, 15),
  };
}

export function getSingleChainPulse(intelDb: DatabaseSync, rawSlug: string, opts: ChainPulseOptions): SingleChainPulseResponse {
  const nowMs = opts.nowMs ?? Date.now(), nowIso = new Date(nowMs).toISOString(), slug = mergeChainSlug(rawSlug);
  const projMap = loadProjectIndex(intelDb, opts.isPro, nowMs), smartCounts = loadSmartCounts(intelDb);
  const bySlug = buildChainStats(intelDb, projMap, smartCounts, opts.isPro, nowMs, opts.tvlMap);
  const roster = intelDb.prepare(`SELECT slug, display_name, display_name_zh, chain_id, heat_tier, official_anchors_json, l1_official_handles_json, l2_protocol_handles_json, l3_hunter_handles_json FROM chain_rosters WHERE LOWER(slug) IN (?, ?) ORDER BY CASE WHEN LOWER(slug) = ? THEN 0 ELSE 1 END LIMIT 1`).get(slug, slug.replace(/-/g, '_'), slug) as Record<string, unknown> | undefined;
  const tvlFb = opts.tvlMap?.[slug] ?? (slug === 'robinhood' ? opts.tvlMap?.['robinhood-chain'] : undefined);
  const stat = bySlug.get(slug) ?? {
    slug, name: canonicalChainDisplayName(slug, String(roster?.display_name_zh || roster?.display_name || '')),
    heat_tier: String(roster?.heat_tier || (FOCUS_WARZONE_SLUG_SET.has(slug) ? 'hot' : 'cold')), curated_count: 0, sa_count: 0, surging_24h_count: 0,
    live_signals_count: 0, upcoming_milestones_count: 0, smart_endorsements_count: 0, tvl_usd: tvlFb?.tvlUsd ?? null, tvl_label: tvlFb?.tvlLabel ?? '',
  };

  const seenMs = new Set<string>();
  const upcoming_milestones: ChainPulseMilestoneItem[] = [];
  for (const m of intelDb.prepare(`SELECT id, LOWER(project_handle) AS h, stage_key, stage_name_zh, stage_name_en, time_label_zh, starts_at, ends_at, status, entry_url FROM project_milestones WHERE status IN ('upcoming','ongoing','live') ORDER BY COALESCE(starts_at, ends_at, '9999') ASC LIMIT 120`).all() as Array<Record<string, unknown>>) {
    const p = projMap.get(String(m.h || ''));
    if (!p || p.chain_slug !== slug) continue;
    if (resolveMilestoneStatus(m as unknown as CalendarMilestoneLike, nowMs) === 'ended' || isStaleOneShotMilestone(m as Record<string, string | null>, nowMs)) continue;
    const endMs = parseRawTimestampMs(m.ends_at, nowMs);
    if (endMs !== null && endMs <= nowMs) continue;
    const dayKey = `${p.handle}:${String(m.starts_at || m.ends_at || m.stage_name_zh || '').slice(0, 10)}`;
    if (seenMs.has(dayKey)) continue;
    seenMs.add(dayKey);
    upcoming_milestones.push({
      id: Number(m.id), project_handle: p.locked ? null : p.handle, display_name: p.locked ? `${stat.name}早期项目` : p.display_name,
      chain_slug: slug, stage_name_zh: p.locked ? 'Pro 抢先看活动' : cleanMilestoneCopy(String(m.stage_name_zh || ''), nowMs),
      time_label_zh: cleanMilestoneCopy(String(m.time_label_zh || ''), nowMs), starts_at: m.starts_at ? String(m.starts_at) : null,
      ends_at: m.ends_at ? String(m.ends_at) : null, status: String(m.status || 'upcoming'), entry_url: p.locked ? '' : String(m.entry_url || ''), locked: p.locked,
    });
    if (upcoming_milestones.length >= 10) break;
  }

  const tierRank = (t: string) => (t === 'featured' ? 0 : t === 'tracked' ? 1 : 2);
  const gradeRank = (g: string) => (g === 'S' ? 0 : g === 'A' ? 1 : g === 'B' ? 2 : 3);
  const projects_matrix: ChainPulseProjectCard[] = Array.from(projMap.values())
    .filter((p) => p.chain_slug === slug && (p.pool_tier === 'featured' || p.pool_tier === 'tracked') && (p.grade === 'S' || p.grade === 'A' || p.grade === 'B'))
    .sort((a, b) => tierRank(a.pool_tier) - tierRank(b.pool_tier) || gradeRank(a.grade) - gradeRank(b.grade) || (smartCounts.get(b.handle) || 0) - (smartCounts.get(a.handle) || 0) || b.signal_score - a.signal_score)
    .slice(0, 30)
    .map((p, idx) => p.locked
      ? { handle: null, display_name: `${stat.name}早期项目 #${idx + 1}`, avatar_url: '', grade: p.grade, signal_score: p.signal_score, sector: sanitizeLockedSectorTag(p.sector), followers_count: 0, followers_24h_pct: p.followers_24h_pct, smart_count: smartCounts.get(p.handle) || 0, one_liner_zh: '48h Pro 优先窗口保护中，满 48 小时后免费开放核验。', one_liner_en: 'Locked during 48h Pro window.', gameplay_hint_zh: '', risk_note_zh: '', website_url: '', locked: true }
      : { handle: p.handle, display_name: p.display_name, avatar_url: p.avatar_url, grade: p.grade, signal_score: p.signal_score, sector: p.sector, followers_count: p.followers, followers_24h_pct: p.followers_24h_pct, smart_count: smartCounts.get(p.handle) || 0, one_liner_zh: sanitizeUserFacingText(cleanInspectorSignalSummary(p.one_liner_zh), { lang: 'zh' }), one_liner_en: sanitizeUserFacingText(cleanInspectorSignalSummary(p.one_liner_en), { lang: 'en' }), gameplay_hint_zh: sanitizeUserFacingText(cleanInspectorSignalSummary(p.gameplay_hint_zh), { lang: 'zh' }), risk_note_zh: sanitizeUserFacingText(cleanInspectorSignalSummary(p.risk_note_zh), { lang: 'zh' }), website_url: p.website_url, locked: false });

  const deepExtras = buildSingleChainDeepExtras(intelDb, slug, stat, roster, projects_matrix, upcoming_milestones.length, buildChainFeed(intelDb, projMap, slug, 24), nowIso);
  const chain_passport = resolveChainPassport(slug, { chainId: roster?.chain_id != null ? Number(roster.chain_id) : null, officialAnchors: safeJson<Record<string, unknown>>(roster?.official_anchors_json, {}) });
  const onchain_flow = mergeChainOnchainFlow(slug, deepExtras.onchain_pulse, nowMs);
  const ecosystem_directory = buildEcosystemDirectoryForChain(intelDb, slug, stat.name, smartCounts, { isPro: opts.isPro, nowMs, mergeSlug: mergeChainSlug, onchainFlow: onchain_flow });
  const { sector_heat, hot_projects_top5 } = buildSectorHeatAndHotTop5(ecosystem_directory, onchain_flow);
  const smart_money_migration = buildChainSmartMoneyMigration(intelDb, slug, opts.isPro, nowMs);
  const ecosystem_people = buildEcosystemPeople(intelDb, roster, deepExtras.insider_summary);
  return {
    chain: { slug, name: stat.name, heat_tier: stat.heat_tier, tvl_usd: stat.tvl_usd, tvl_label: stat.tvl_label, official_anchors: cleanAnchors(roster?.official_anchors_json) },
    metrics: { sa_count: stat.sa_count, curated_count: stat.curated_count, surging_24h_count: stat.surging_24h_count, upcoming_milestones_count: upcoming_milestones.length, smart_endorsements_count: stat.smart_endorsements_count, live_signals_count: stat.live_signals_count, tvl_usd: stat.tvl_usd, tvl_label: stat.tvl_label },
    chain_passport, ecosystem_directory, ecosystem_people, onchain_flow, sector_heat, hot_projects_top5, smart_money_migration,
    onchain_pulse: deepExtras.onchain_pulse, insider_summary: deepExtras.insider_summary,
    live_feed: deepExtras.live_feed, upcoming_milestones, projects_matrix,
  };
}
