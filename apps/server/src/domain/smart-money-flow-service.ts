/**
 * Smart Money Migration Engine & Global Smart Money Radar (`<= 360` lines).
 * Strict Privacy Invariant: when `isPro === false`, private hunters & L3 handles are NEVER exposed.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDisabledSmartAccountHandle, sanitizeUserFacingText } from '@reson/core';
import { isPseudoChainSlug } from './chain-deep-presenter.js';
import { cleanInspectorSignalSummary, resolveDisplaySignalScore } from './copy-hygiene.js';
import { normalizeEcosystemCategory, type EcosystemCategoryId } from './ecosystem-taxonomy.js';
import { evaluateProjectPaywall } from './paywall.js';
import { normalizeCanonicalChain } from './project-detail-helpers.js';
import {
  buildSectorHeatAndHotTop5, loadProjectEnrichmentSignals, loadProjectEnrichmentSignalsForHandles,
  type HotProjectItem, type ProjectEnrichmentSignal, type SectorAppLike, type SectorHeatItem,
} from './sector-flow-enrichment.js';
import { withDbReadCache } from './read-cache.js';

export { buildSectorHeatAndHotTop5, loadProjectEnrichmentSignals, loadProjectEnrichmentSignalsForHandles, type HotProjectItem, type ProjectEnrichmentSignal, type SectorAppLike, type SectorHeatItem };
export type SmartMoneyCircleKind = 'vc_institution' | 'protocol_core' | 'top_hunter';

export interface SmartMoneyFollowedProject {
  handle: string | null; display_name: string; avatar_url: string;
  chain_slug: string; grade: string; followers_count: number; first_seen_at: string; locked?: boolean;
}
export interface SmartMoneyScoutItem {
  handle: string | null; display_name: string; avatar_url: string; tier: string;
  scout_power_score: number; scout_style: string; org_or_title: string;
  hit_count: number; precision_rate: number; circle_kind: SmartMoneyCircleKind;
  followed_count: number; followed_projects: SmartMoneyFollowedProject[];
  active_chains?: string[]; locked: boolean;
}
export interface ChainSmartMoneyMigration { smart_inflow_7d: number; active_scouts_count: number; scouts: SmartMoneyScoutItem[]; }
export interface OverviewSmartMoneyEntry { smart_inflow_7d: number; top_scouts: SmartMoneyScoutItem[]; }
export interface GlobalSmartMoneyRadarResponse {
  top_migration_chains: Array<{ slug: string; name: string; smart_inflow_7d: number; top_scouts: SmartMoneyScoutItem[] }>;
  hot_resonant_projects: Array<{
    handle: string | null; display_name: string; avatar_url: string; chain_slug: string; chain_name: string;
    grade: string; sector_category: EcosystemCategoryId; followers_count: number; followers_24h_pct: number;
    one_liner_zh: string; one_liner_en: string; sparkline_7d: number[]; smart_count: number;
    recent_7d_count: number; circle_counts: { vc: number; core: number; hunter: number };
    scouts: SmartMoneyScoutItem[]; website_url: string; locked: boolean;
  }>;
  top_scouts_feed: Array<SmartMoneyScoutItem & { active_chains: string[] }>;
}

const SLUG_NORM: Readonly<Record<string, string>> = Object.freeze({
  'robinhood-chain': 'robinhood', hyperliquid: 'hyperevm', 'hyperliquid-l1': 'hyperevm',
  'elysium-kinetiq': 'elysium', 'x-layer': 'xlayer', bnb: 'bsc', 'bnb-chain': 'bsc',
  eth: 'ethereum', sol: 'solana', btc: 'bitcoin', arb: 'arbitrum', op: 'optimism', 'op-mainnet': 'optimism',
});
const DISPLAY_NAMES: Readonly<Record<string, string>> = Object.freeze({
  giwa: 'GIWA', zero: 'Zero', robinhood: 'Robinhood', bsc: 'BSC', ethereum: 'Ethereum',
  solana: 'Solana', base: 'Base', arbitrum: 'Arbitrum', bitcoin: 'Bitcoin', hyperevm: 'HyperEVM',
  monad: 'Monad', canton: 'Canton', xlayer: 'X Layer', elysium: 'Elysium', aptos: 'Aptos',
  sui: 'Sui', starknet: 'Starknet', ink: 'Ink', ton: 'TON', avalanche: 'Avalanche',
  polygon: 'Polygon', sonic: 'Sonic', abstract: 'Abstract', linea: 'Linea', optimism: 'Optimism',
  berachain: 'Berachain', megaeth: 'MegaETH', movement: 'Movement', sei: 'Sei',
});

const safeJson = <T>(raw: unknown, fb: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fb; } };
const cleanH = (raw: unknown) => String(raw || '').trim().replace(/^@+/, '').toLowerCase();
const cleanCopy = (raw: unknown, lang: 'zh' | 'en') => {
  const s = String(raw || '').trim();
  if (!s) return '';
  const c = sanitizeUserFacingText(cleanInspectorSignalSummary(s), { lang });
  return (lang === 'zh' ? c.replace(/战区/g, '生态') : c).trim();
};
function normSlug(rawSlug: unknown, rawLabel?: unknown): string {
  const c = normalizeCanonicalChain(String(rawSlug || ''), String(rawLabel || ''));
  const s = String(c?.slug || rawSlug || '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/[^a-z0-9-]/g, '');
  return s ? (SLUG_NORM[s] ?? s) : '';
}
const chainNameOf = (slug: string) =>
  DISPLAY_NAMES[slug] ?? (slug ? slug.replace(/(^|-)([a-z])/g, (_, sep: string, ch: string) => `${sep ? ' ' : ''}${ch.toUpperCase()}`) : '多链');

interface ScoutMeta {
  handle: string; display_name: string; avatar_url: string; tier: string;
  scout_power_score: number; scout_style: string; org_or_title: string;
  hit_count: number; precision_rate: number; circle_kind: SmartMoneyCircleKind; is_public_figure: boolean;
}
interface ProjMeta {
  handle: string; display_name: string; avatar_url: string; chain_slug: string; grade: string; pool_tier: string;
  sector: string; followers: number; followers_24h_pct: number; signal_score: number;
  one_liner_zh: string; one_liner_en: string; website_url: string; first_seen_at: string; locked: boolean;
}
function cleanBriefWho(orgRaw: unknown, noteRaw: unknown, bioRaw: unknown): string {
  const cleanLine = (s: string) =>
    s.replace(/^\[[^\]]*\]\s*/g, '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/(?:商务(?:合作|联系)?|付费群|微信|TG|dc)[:：]?\s*\S+/gi, '')
      .replace(/战区/g, '生态')
      .replace(/高胜率|一线|王牌|钦定/g, '')
      .replace(/\s*\|\s*/g, ' / ')
      .replace(/\s{2,}/g, ' ')
      .replace(/^[\/·｜|\-\s]+|[\/·｜|\-\s]+$/g, '')
      .trim();
  const isInternalSlug = (s: string) => !s || /auto-inducted|_[a-z]{3,}/i.test(s) || /^@[A-Za-z0-9_]+$/.test(s);
  const org = cleanLine(String(orgRaw || ''));
  if (!isInternalSlug(org)) return org.slice(0, 36);
  const noteFirst = cleanLine(String(noteRaw || '').split(/[｜|，,。；;\r\n]/)[0] || '');
  if (!isInternalSlug(noteFirst) && noteFirst.length >= 4 && !/回测|命中/.test(noteFirst)) return noteFirst.slice(0, 36);
  const bioLine = String(bioRaw || '').split(/[\r\n]+/).map(cleanLine).find((l) => l.length >= 5 && !isInternalSlug(l) && !/盈亏自负|不构成投资建议|个人账号（/.test(l));
  return bioLine ? bioLine.slice(0, 36) : 'Web3 早期项目观察者';
}
interface EdgeRow { scout: string; proj: string; seen_at: string; is_7d: boolean; }

function loadPrivacySets(intelDb: DatabaseSync): { l3Private: Set<string>; publicL1L2: Set<string> } {
  const l3Private = new Set<string>(), publicL1L2 = new Set<string>();
  try {
    for (const r of intelDb.prepare(`SELECT l1_official_handles_json, l2_protocol_handles_json, l3_hunter_handles_json FROM chain_rosters`).all() as Array<Record<string, unknown>>) {
      for (const h of safeJson<string[]>(r.l3_hunter_handles_json, [])) if (cleanH(h)) l3Private.add(cleanH(h));
      for (const h of safeJson<string[]>(r.l1_official_handles_json, [])) if (cleanH(h)) publicL1L2.add(cleanH(h));
      for (const h of safeJson<string[]>(r.l2_protocol_handles_json, [])) if (cleanH(h)) publicL1L2.add(cleanH(h));
    }
    for (const r of intelDb.prepare(`
      SELECT LOWER(m.person_handle) AS h FROM project_team_members m
      INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
      WHERE p.pool_tier IN ('featured', 'tracked', 'observation')
        AND UPPER(COALESCE(p.grade, '')) IN ('S', 'A', 'B')
    `).all() as Array<{ h?: string }>) if (cleanH(r.h)) publicL1L2.add(cleanH(r.h));
  } catch { /* minimal schema */ }
  for (const priv of l3Private) publicL1L2.delete(priv);
  return { l3Private, publicL1L2 };
}

function loadSmartMoneyGraph(intelDb: DatabaseSync, isPro: boolean, nowMs: number) {
  return withDbReadCache(intelDb, `shared:sm_graph_v4:${isPro ? 1 : 0}`, 600_000, nowMs, () => loadSmartMoneyGraphUncached(intelDb, isPro, nowMs));
}

function loadSmartMoneyGraphUncached(intelDb: DatabaseSync, isPro: boolean, nowMs: number) {
  const cutoff7dIso = new Date(nowMs - 7 * 86_400_000).toISOString();
  const { l3Private, publicL1L2 } = loadPrivacySets(intelDb);
  const scouts = new Map<string, ScoutMeta>(), projects = new Map<string, ProjMeta>();
  const edges: EdgeRow[] = [];

  try {
    for (const r of intelDb.prepare(`
      SELECT LOWER(handle) AS h, display_name, avatar_url, tier, role, role_axis, entity_type, social_circle,
             scout_power_score, scout_style, org_or_title, background_note, bio, hit_count, precision_rate
      FROM smart_accounts WHERE status IN ('active', 'probation')
    `).all() as Array<Record<string, unknown>>) {
      const h = cleanH(r.h);
      if (!h || h.startsWith('xn--') || isDisabledSmartAccountHandle(h)) continue;
      const role = String(r.role || '').toLowerCase(), axis = String(r.role_axis || '').toLowerCase();
      const etype = String(r.entity_type || '').toLowerCase(), sc = String(r.social_circle || '').toLowerCase();
      const isL3 = l3Private.has(h);
      const circle_kind: SmartMoneyCircleKind = isL3 ? 'top_hunter'
        : (axis === 'vc_angel' || etype === 'vc_fund' || sc === 'tier1_vc_circle') ? 'vc_institution'
        : (axis === 'eco_official' || etype === 'chain_official' || axis === 'founder_builder' || etype === 'founder_builder' || axis === 'launchpad_scout' || publicL1L2.has(h)) ? 'protocol_core'
        : 'top_hunter';
      const is_public_figure = !isL3 && (publicL1L2.has(h) || ((circle_kind === 'vc_institution' || circle_kind === 'protocol_core') && role === 'official'));
      scouts.set(h, {
        handle: h, display_name: String(r.display_name || `@${h}`).replace(/战区/g, '生态'),
        avatar_url: String(r.avatar_url || ''), tier: String(r.tier || 'A').toUpperCase(),
        scout_power_score: Math.round(Number(r.scout_power_score || 0)),
        scout_style: '',
        org_or_title: cleanBriefWho(r.org_or_title, r.background_note, r.bio),
        hit_count: Math.max(0, Math.round(Number(r.hit_count || 0))),
        precision_rate: Number(Number(r.precision_rate || 0).toFixed(4)), circle_kind, is_public_figure,
      });
    }

    for (const r of intelDb.prepare(`
      SELECT LOWER(handle) AS h, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier,
             sector_narrative, signal_score, current_followers, first_seen_followers, followers_24h_pct,
             one_liner_zh, one_liner_en, website_url, first_seen_at
      FROM projects WHERE pool_tier IN ('featured', 'tracked', 'observation')
        AND UPPER(COALESCE(grade, '')) IN ('S', 'A', 'B')
    `).all() as Array<Record<string, unknown>>) {
      const h = cleanH(r.h);
      if (!h) continue;
      const followers = Math.max(0, Number(r.current_followers ?? r.first_seen_followers ?? 0) || 0);
      const locked = evaluateProjectPaywall(
        { first_seen_at: String(r.first_seen_at || ''), grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''), followers, first_seen_followers: Number(r.first_seen_followers ?? 0) },
        { isPro, nowMs },
      ).locked;
      projects.set(h, {
        handle: h, display_name: String(r.display_name || h), avatar_url: String(r.avatar_url || ''),
        chain_slug: normSlug(r.chain_slug, r.chain_label), grade: String(r.grade || 'PENDING').toUpperCase(),
        pool_tier: String(r.pool_tier || '').toLowerCase(),
        sector: String(r.sector_narrative || ''), followers, followers_24h_pct: Number(r.followers_24h_pct || 0),
        signal_score: resolveDisplaySignalScore(r.signal_score, r.grade),
        one_liner_zh: cleanCopy(r.one_liner_zh, 'zh'), one_liner_en: cleanCopy(r.one_liner_en, 'en'),
        website_url: String(r.website_url || '').trim(), first_seen_at: String(r.first_seen_at || ''), locked,
      });
    }

    for (const r of intelDb.prepare(`
      SELECT LOWER(e.entity_handle) AS sh, LOWER(e.target_handle) AS th, COALESCE(e.first_seen_at, e.last_seen_at, '') AS seen_at
      FROM projects p INNER JOIN endorsement_edges e ON LOWER(e.target_handle) = LOWER(p.handle)
      WHERE p.pool_tier IN ('featured', 'tracked', 'observation')
        AND UPPER(COALESCE(p.grade, '')) IN ('S', 'A', 'B')
    `).all() as Array<{ sh?: string; th?: string; seen_at?: string }>) {
      const sh = cleanH(r.sh), th = cleanH(r.th);
      if (!sh || !th || !scouts.has(sh) || !projects.has(th)) continue;
      const seenAt = String(r.seen_at || '');
      edges.push({ scout: sh, proj: th, seen_at: seenAt, is_7d: Boolean(seenAt && seenAt >= cutoff7dIso) });
    }
  } catch { /* minimal schema */ }

  return { scouts, projects, edges };
}

function projectToFollowed(p: ProjMeta, seenAt: string): SmartMoneyFollowedProject {
  return p.locked
    ? { handle: null, display_name: `${chainNameOf(p.chain_slug)}早期项目`, avatar_url: '', chain_slug: p.chain_slug, grade: p.grade, followers_count: 0, first_seen_at: seenAt || p.first_seen_at, locked: true }
    : { handle: p.handle, display_name: p.display_name, avatar_url: p.avatar_url, chain_slug: p.chain_slug, grade: p.grade, followers_count: p.followers, first_seen_at: seenAt || p.first_seen_at, locked: false };
}

function rankScoutsForEdges(
  scouts: Map<string, ScoutMeta>, projects: Map<string, ProjMeta>,
  scopedEdges: EdgeRow[], isPro: boolean, limit: number, includeChains = false,
): { inflow7d: number; activeScouts: number; items: SmartMoneyScoutItem[] } {
  const perScout = new Map<string, { recent: Set<string>; all: Map<string, string>; chains: Set<string> }>();
  let inflow7d = 0;
  for (const e of scopedEdges) {
    if (e.is_7d) inflow7d += 1;
    let b = perScout.get(e.scout);
    if (!b) { b = { recent: new Set(), all: new Map(), chains: new Set() }; perScout.set(e.scout, b); }
    if (e.is_7d) b.recent.add(e.proj);
    const prev = b.all.get(e.proj);
    if (!prev || e.seen_at > prev) b.all.set(e.proj, e.seen_at);
    const cs = projects.get(e.proj)?.chain_slug;
    if (cs && !isPseudoChainSlug(cs)) b.chains.add(cs);
  }
  const ranked = Array.from(perScout.entries())
    .map(([sh, b]) => {
      const m = scouts.get(sh)!;
      const recentCnt = b.recent.size > 0 ? b.recent.size : b.all.size;
      return { meta: m, b, score: recentCnt * 15 + m.scout_power_score + m.hit_count };
    })
    .sort((a, b) => b.score - a.score || b.meta.scout_power_score - a.meta.scout_power_score || a.meta.handle.localeCompare(b.meta.handle));

  let maskSeq = 0;
  const items = ranked.slice(0, limit).map(({ meta, b }): SmartMoneyScoutItem => {
    const locked = !isPro && !meta.is_public_figure;
    if (locked) maskSeq += 1;
    const followed = Array.from(b.all.entries()).sort((x, y) => y[1].localeCompare(x[1])).slice(0, 5)
      .map(([ph, seenAt]) => projectToFollowed(projects.get(ph)!, seenAt));
    return {
      handle: locked ? null : meta.handle, display_name: locked ? `聪明钱账号 #${maskSeq}` : meta.display_name,
      avatar_url: locked ? '' : meta.avatar_url, tier: meta.tier, scout_power_score: meta.scout_power_score,
      scout_style: '', org_or_title: locked ? '早期项目观察者 · 升级 Pro 解锁身份' : meta.org_or_title,
      hit_count: meta.hit_count, precision_rate: meta.precision_rate, circle_kind: meta.circle_kind,
      followed_count: b.all.size, followed_projects: followed,
      ...(includeChains ? { active_chains: Array.from(b.chains).slice(0, 5) } : {}), locked,
    };
  });
  return { inflow7d, activeScouts: perScout.size, items };
}

export function buildChainSmartMoneyMigration(intelDb: DatabaseSync, rawSlug: string, isPro: boolean, nowMs = Date.now()): ChainSmartMoneyMigration {
  const slug = normSlug(rawSlug);
  const { scouts, projects, edges } = loadSmartMoneyGraph(intelDb, isPro, nowMs);
  const { inflow7d, activeScouts, items } = rankScoutsForEdges(scouts, projects, edges.filter((e) => projects.get(e.proj)?.chain_slug === slug), isPro, 12);
  return { smart_inflow_7d: inflow7d, active_scouts_count: activeScouts, scouts: items };
}

export function buildOverviewSmartMoneyMap(intelDb: DatabaseSync, isPro: boolean, nowMs = Date.now()): Map<string, OverviewSmartMoneyEntry> {
  return withDbReadCache(intelDb, `shared:sm_ov_map:${isPro ? 1 : 0}`, 600_000, nowMs, () => {
    const { scouts, projects, edges } = loadSmartMoneyGraph(intelDb, isPro, nowMs);
    const byChain = new Map<string, EdgeRow[]>();
    for (const e of edges) {
      const slug = projects.get(e.proj)?.chain_slug || '';
      if (!slug || isPseudoChainSlug(slug)) continue;
      const arr = byChain.get(slug);
      if (arr) arr.push(e); else byChain.set(slug, [e]);
    }
    const out = new Map<string, OverviewSmartMoneyEntry>();
    for (const [slug, list] of byChain.entries()) {
      const { inflow7d, items } = rankScoutsForEdges(scouts, projects, list, isPro, 5);
      out.set(slug, { smart_inflow_7d: inflow7d, top_scouts: items });
    }
    return out;
  });
}

export function buildGlobalSmartMoneyRadar(intelDb: DatabaseSync, isPro: boolean, nowMs = Date.now()): GlobalSmartMoneyRadarResponse {
  return withDbReadCache(intelDb, `shared:sm_global_radar_v4:${isPro ? 1 : 0}`, 600_000, nowMs, () => {
    const { scouts, projects, edges } = loadSmartMoneyGraph(intelDb, isPro, nowMs);
    const isCuratedProj = (p?: ProjMeta) =>
      Boolean(p && (p.pool_tier === 'featured' || p.pool_tier === 'tracked') && ['S', 'A', 'B'].includes(p.grade));
    const curatedEdges = edges.filter((e) => isCuratedProj(projects.get(e.proj)));
    const byChain = new Map<string, EdgeRow[]>();
    const byProj = new Map<string, { recentScouts: Set<string>; allScouts: Set<string>; edges: EdgeRow[] }>();
    for (const e of curatedEdges) {
      const p = projects.get(e.proj);
      if (!p) continue;
      if (p.chain_slug && !isPseudoChainSlug(p.chain_slug)) {
        const arr = byChain.get(p.chain_slug);
        if (arr) arr.push(e); else byChain.set(p.chain_slug, [e]);
      }
      let pb = byProj.get(e.proj);
      if (!pb) { pb = { recentScouts: new Set(), allScouts: new Set(), edges: [] }; byProj.set(e.proj, pb); }
      pb.allScouts.add(e.scout);
      if (e.is_7d) pb.recentScouts.add(e.scout);
      pb.edges.push(e);
    }

    const top_migration_chains = Array.from(byChain.entries())
      .map(([slug, list]) => {
        const { inflow7d, items } = rankScoutsForEdges(scouts, projects, list, isPro, 5);
        return { slug, name: chainNameOf(slug), smart_inflow_7d: inflow7d, top_scouts: items };
      })
      .sort((a, b) => b.smart_inflow_7d - a.smart_inflow_7d || b.top_scouts.length - a.top_scouts.length)
      .slice(0, 6);

    const hotEntries = Array.from(byProj.entries())
      .map(([ph, pb]) => ({ p: projects.get(ph)!, pb }))
      .filter(({ p }) => Boolean(p))
      .sort((a, b) => (b.pb.recentScouts.size * 10 + b.pb.allScouts.size * 2) - (a.pb.recentScouts.size * 10 + a.pb.allScouts.size * 2) || b.p.signal_score - a.p.signal_score)
      .slice(0, 24);
    const enrichMap = loadProjectEnrichmentSignalsForHandles(intelDb, hotEntries.map(({ p }) => p.handle), nowMs);
    const hot_resonant_projects = hotEntries
      .map(({ p, pb }, idx) => {
        const cn = chainNameOf(p.chain_slug);
        let vc = 0, core = 0, hunter = 0;
        for (const sh of pb.allScouts) {
          const ck = scouts.get(sh)?.circle_kind;
          if (ck === 'vc_institution') vc += 1;
          else if (ck === 'protocol_core') core += 1;
          else hunter += 1;
        }
        return {
          handle: p.locked ? null : p.handle, display_name: p.locked ? `${cn}早期项目 #${idx + 1}` : p.display_name,
          avatar_url: p.locked ? '' : p.avatar_url, chain_slug: p.chain_slug, chain_name: cn, grade: p.grade,
          sector_category: normalizeEcosystemCategory(p.sector, p.one_liner_zh, p.display_name),
          followers_count: p.locked ? 0 : p.followers, followers_24h_pct: p.followers_24h_pct,
          one_liner_zh: p.locked ? '48h Pro 优先窗口保护中，满 48 小时后免费开放核验。' : p.one_liner_zh,
          one_liner_en: p.locked ? 'Locked during 48h Pro window.' : p.one_liner_en,
          sparkline_7d: p.locked ? [] : (enrichMap.get(p.handle)?.sparkline_7d ?? []),
          smart_count: pb.allScouts.size, recent_7d_count: pb.recentScouts.size,
          circle_counts: { vc, core, hunter },
          scouts: rankScoutsForEdges(scouts, projects, pb.edges, isPro, 7).items,
          website_url: p.locked ? '' : p.website_url, locked: p.locked,
        };
      });

    const top_scouts_feed = rankScoutsForEdges(scouts, projects, curatedEdges, isPro, 24, true).items.map((s) => ({ ...s, active_chains: s.active_chains ?? [] }));
    return { top_migration_chains, hot_resonant_projects, top_scouts_feed };
  });
}
