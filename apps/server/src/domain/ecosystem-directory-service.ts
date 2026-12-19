/**
 * Multi-Chain Ecosystem Browser — Unlocked Ecosystem Directory, Overview Preview Aggregator,
 * and Privacy-Safe Ecosystem People Builder (`<= 380` lines).
 */

import type { DatabaseSync } from 'node:sqlite';
import { sanitizeUserFacingText } from '@reson/core';
import type { ChainInsiderSummary } from './chain-deep-presenter.js';
import { cleanInspectorSignalSummary, resolveDisplaySignalScore } from './copy-hygiene.js';
import { getDefiLlamaProtocolsByChain, getProtocolTvlByHandle, type DefiLlamaProtocolItem } from './defillama-protocols-sync.js';
import { ECOSYSTEM_CATEGORY_MAP, classifyEcosystemRole, isNativeEcosystemProject, normalizeEcosystemCategory, type EcosystemCategoryId, type EcosystemRole } from './ecosystem-taxonomy.js';
import { getChainOnchainFlow, lookupProtocolFlow, type ChainOnchainFlow } from './onchain-flow-sync.js';
import { evaluateProjectPaywall } from './paywall.js';
import { loadLatestSignalsByHandles, normalizeCanonicalChain } from './project-detail-helpers.js';
import { loadProjectEnrichmentSignalsForHandles } from './sector-flow-enrichment.js';
import { withDbReadCache } from './read-cache.js';

export type PublicEcosystemRole = Exclude<EcosystemRole, 'exclude'>;
export interface EcosystemAppItem {
  id: string; handle: string | null; display_name: string; avatar_url: string; website_url: string;
  category: EcosystemCategoryId; role: PublicEcosystemRole; is_native: boolean; grade: string;
  signal_score: number; followers_count: number; followers_24h_pct: number; smart_count: number;
  tvl_usd: number | null; tvl_change_7d: number | null; volume_24h: number | null; fees_24h: number | null;
  sparkline_7d: number[]; fresh_change_zh: string; fresh_change_kind: 'website' | 'bio' | null; has_rename_flag: boolean;
  token_symbol: string; one_liner_zh: string; one_liner_en: string; risk_note_zh: string;
  latest_signal_zh: string; latest_signal_at: string; source: 'intel' | 'defillama' | 'merged'; locked: boolean;
}
export interface ChainOverviewPreviewApp { display_name: string; avatar_url: string; handle: string | null; }
export interface ChainEcosystemOverviewStats {
  ecosystem_total_count: number; core_infra_count: number; top_sector: EcosystemCategoryId | null; top_apps_preview: ChainOverviewPreviewApp[];
}
export interface EcosystemPersonItem {
  handle: string; display_name: string; avatar_url: string; role_label_zh: string; project_handle?: string;
}
export interface EcosystemPeople {
  l1: string[]; l2: string[]; l3: string[]; l3_count: number;
  l1_items: EcosystemPersonItem[]; l2_items: EcosystemPersonItem[]; l3_items: EcosystemPersonItem[];
}
export const EXTRA_CHAIN_SLUG_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'robinhood-chain': 'robinhood', hyperliquid: 'hyperevm',
  'deai-chains': 'deai-chains', deaichains: 'deai-chains', deai_chains: 'deai-chains',
});

const safeJson = <T>(raw: unknown, fb: T): T => { try { return JSON.parse(String(raw ?? '')) as T; } catch { return fb; } };
const normName = (s: string) => String(s || '').toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '');
const cleanText = (raw: unknown, lang: 'zh' | 'en') => {
  const s = String(raw || '').trim()
    .replace(/[，,·]?\s*待(?:进一步|深度|共振)?(?:核验|研判)[^。.]*[。.]?/g, '。')
    .replace(/potentials?;?\s*pending\s+(?:deep\s+)?(?:analyst\s+|verification\s+)?review\.?/gi, '')
    .replace(/pending\s+(?:deep\s+)?(?:analyst\s+)?(?:verification|review)\.?/gi, '')
    .replace(/。{2,}/g, '。');
  if (/潜伏种子库|自动重定向发现/.test(s)) return '';
  return s ? sanitizeUserFacingText(cleanInspectorSignalSummary(s), { lang }).replace(/战区/g, '生态').trim() : '';
};

function extractDomain(rawUrl?: string | null): string {
  const s = String(rawUrl || '').trim();
  if (!s) return '';
  try { return new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`).hostname.replace(/^(?:www|app)\./i, '').toLowerCase(); } catch { return ''; }
}

const ECO_PROJECTS_SQL = `
  SELECT LOWER(handle) AS h, display_name, avatar_url, chain_slug, chain_label, grade, pool_tier,
         COALESCE(token_status, '') AS token_status, COALESCE(pool_reason_zh, '') AS pool_reason_zh,
         COALESCE(bought_account_score, 0) AS bought_account_score,
         signal_score, sector_narrative, current_followers, first_seen_followers, followers_24h_pct,
         one_liner_zh, one_liner_en, risk_note_zh, website_url, first_seen_at
  FROM projects WHERE COALESCE(pool_tier, '') != 'parked'
    AND (COALESCE(pool_tier, '') != 'dropped' OR COALESCE(current_followers, 0) >= 3000)
    AND (COALESCE(chain_slug, '') != '' OR COALESCE(chain_label, '') != '')
`;

function loadEcoProjectRows(intelDb: DatabaseSync, nowMs: number): Array<Record<string, unknown>> {
  return withDbReadCache(intelDb, 'shared:eco_proj_rows:v3', 600_000, nowMs, () =>
    intelDb.prepare(ECO_PROJECTS_SQL).all() as Array<Record<string, unknown>>
  );
}

const SKIP_RAW_SLUGS = new Set(['', 'unannounced', 'unknown', 'unknown_chain', 'tba', 'tbd', 'chain_agnostic', 'chain-agnostic', 'agnostic', 'multichain', 'multi', 'multi-chain', 'offchain']);
const DIRECT_CANONICAL_SLUGS = new Set([
  'giwa', 'zero', 'robinhood', 'bsc', 'ethereum', 'solana', 'base', 'arbitrum', 'bitcoin', 'hyperevm',
  'monad', 'canton', 'xlayer', 'elysium', 'aptos', 'cardano', 'aztec', 'berachain', 'injective', 'sei',
  'megaeth', 'optimism', 'movement', 'sui', 'starknet', 'ink', 'ton', 'avalanche', 'polygon', 'sonic',
  'abstract', 'linea', 'scroll', 'near', 'cosmos', 'tron', 'bittensor', 'zksync', 'deai-chains',
]);

function fastResolveSlug(rawSlug: unknown, rawLabel: unknown, mergeSlug: (raw: unknown) => string): string {
  const s = String(rawSlug || '').trim().toLowerCase();
  const l = String(rawLabel || '').trim();
  if (s && !l) {
    if (SKIP_RAW_SLUGS.has(s)) return '';
    const m = mergeSlug(s);
    if (DIRECT_CANONICAL_SLUGS.has(m)) return m;
  }
  if (s && DIRECT_CANONICAL_SLUGS.has(mergeSlug(s)) && (!l || l.toLowerCase().includes(s))) {
    return mergeSlug(s);
  }
  if (!l && SKIP_RAW_SLUGS.has(s)) return '';
  const canon = normalizeCanonicalChain(s, l);
  const resolved = mergeSlug(canon?.slug || s || l);
  return SKIP_RAW_SLUGS.has(resolved) ? '' : resolved;
}

function classifyRow(r: Record<string, unknown>, mergeSlug: (raw: unknown) => string, smartCount: number, nowMs = Date.now()) {
  const slug = fastResolveSlug(r.chain_slug, r.chain_label, mergeSlug);
  const handle = String(r.h || '').trim().toLowerCase();
  const followers = Math.max(0, Number(r.current_followers ?? r.first_seen_followers ?? 0) || 0);
  const tvlUsd = slug && handle ? (getProtocolTvlByHandle(handle, nowMs)?.tvl_usd ?? null) : null;
  const role = slug
    ? classifyEcosystemRole({
        handle, display_name: String(r.display_name || handle), pool_tier: String(r.pool_tier || ''),
        grade: String(r.grade || ''), token_status: String(r.token_status || ''), chain_slug: slug,
        chain_label: String(r.chain_label || ''), sector_narrative: String(r.sector_narrative || ''),
        one_liner_zh: String(r.one_liner_zh || ''), one_liner_en: String(r.one_liner_en || ''),
        risk_note_zh: String(r.risk_note_zh || ''), pool_reason_zh: String(r.pool_reason_zh || ''),
        website_url: String(r.website_url || ''), followers, bought_account_score: Number(r.bought_account_score || 0), smart_count: smartCount, tvl_usd: tvlUsd,
      })
    : 'exclude';
  return { slug, handle, followers, role };
}

function ecosystemWeight(item: EcosystemAppItem): number {
  const roleBoost = item.role === 'pre_tge_gem' ? 120 : item.role === 'core_infra' ? 95 : item.role === 'live_token' ? 85 : 35;
  const gradeBoost = item.grade === 'S' ? 45 : item.grade === 'A' ? 28 : item.grade === 'B' ? 10 : 0;
  const tvlBoost = item.tvl_usd && item.tvl_usd > 0 ? Math.min(80, Math.log10(item.tvl_usd) * 9) : 0;
  const folBoost = item.followers_count > 0 ? Math.min(45, Math.log10(item.followers_count + 1) * 8) : 0;
  return roleBoost + gradeBoost + tvlBoost + folBoost + Math.min(40, item.smart_count * 4) + (item.latest_signal_zh ? 10 : 0) + (item.signal_score || 0) * 0.3;
}

function buildLlamaItem(slug: string, chainName: string, p: DefiLlamaProtocolItem, flow: ChainOnchainFlow): EcosystemAppItem {
  const category = normalizeEcosystemCategory(p.category, '', p.name);
  const catMeta = ECOSYSTEM_CATEGORY_MAP[category];
  const pf = lookupProtocolFlow(flow.protocol_flows, p.name, p.handle);
  const role: PublicEcosystemRole = p.symbol ? 'live_token' : p.tvl_usd >= 500_000 ? 'core_infra' : 'observation_newcomer';
  return {
    id: `llama:${slug}:${p.handle || normName(p.name) || 'proto'}`, handle: p.handle || null, display_name: p.name,
    avatar_url: p.logo_url, website_url: p.website_url, category, role,
    is_native: p.chains_count <= 1, grade: '', signal_score: 0, followers_count: 0, followers_24h_pct: 0, smart_count: 0,
    tvl_usd: p.tvl_usd, tvl_change_7d: p.tvl_change_7d,
    volume_24h: pf && pf.volume_24h > 0 ? pf.volume_24h : null, fees_24h: pf && pf.fees_24h > 0 ? pf.fees_24h : null,
    sparkline_7d: [], fresh_change_zh: '', fresh_change_kind: null, has_rename_flag: false, token_symbol: p.symbol,
    one_liner_zh: `${chainName} 生态${catMeta.label_zh}协议（DefiLlama 链上收录）`,
    one_liner_en: `${p.category || catMeta.label_en} protocol on ${chainName} (DefiLlama)`,
    risk_note_zh: '', latest_signal_zh: '', latest_signal_at: '', source: 'defillama', locked: false,
  };
}

export function buildEcosystemDirectoryForChain(
  intelDb: DatabaseSync,
  slug: string,
  chainName: string,
  smartCounts: Map<string, number>,
  opts: { isPro: boolean; nowMs: number; mergeSlug: (raw: unknown) => string; onchainFlow?: ChainOnchainFlow },
): EcosystemAppItem[] {
  const rows = loadEcoProjectRows(intelDb, opts.nowMs);
  const flow = opts.onchainFlow ?? getChainOnchainFlow(slug, opts.nowMs);
  const intelItems: EcosystemAppItem[] = [];
  const unlockedHandles: string[] = [];
  const byHandle = new Map<string, EcosystemAppItem>();
  const byName = new Map<string, EcosystemAppItem>();
  const byDomain = new Map<string, EcosystemAppItem>();
  let lockedSeq = 0;

  for (const r of rows) {
    if (fastResolveSlug(r.chain_slug, r.chain_label, opts.mergeSlug) !== slug) continue;
    const h = String(r.h || '').trim().toLowerCase();
    const smartCount = smartCounts.get(h) || 0;
    const { slug: resolvedSlug, handle, followers, role } = classifyRow(r, opts.mergeSlug, smartCount);
    if (resolvedSlug !== slug || role === 'exclude') continue;

    const category = normalizeEcosystemCategory(String(r.sector_narrative || ''), String(r.one_liner_zh || ''), String(r.display_name || ''));
    const isNative = isNativeEcosystemProject({ chain_slug: resolvedSlug, chain_label: String(r.chain_label || ''), sector_narrative: String(r.sector_narrative || ''), one_liner_zh: String(r.one_liner_zh || '') });
    const grade = String(r.grade || '').toUpperCase();
    const signalScore = resolveDisplaySignalScore(r.signal_score, r.grade);
    const pwLocked = role === 'pre_tge_gem' && evaluateProjectPaywall(
      { first_seen_at: String(r.first_seen_at || ''), grade, pool_tier: String(r.pool_tier || ''), followers, first_seen_followers: Number(r.first_seen_followers ?? 0) },
      { isPro: opts.isPro, nowMs: opts.nowMs },
    ).locked;

    if (pwLocked) {
      lockedSeq += 1;
      intelItems.push({
        id: `locked:${slug}:${lockedSeq}`, handle: null, display_name: `${chainName}早期项目 #${lockedSeq}`,
        avatar_url: '', website_url: '', category, role, is_native: isNative, grade, signal_score: signalScore,
        followers_count: 0, followers_24h_pct: Number(r.followers_24h_pct || 0), smart_count: smartCount,
        tvl_usd: null, tvl_change_7d: null, volume_24h: null, fees_24h: null,
        sparkline_7d: [], fresh_change_zh: '', fresh_change_kind: null, has_rename_flag: false, token_symbol: '',
        one_liner_zh: '48h Pro 优先窗口保护中，满 48 小时后免费开放核验。', one_liner_en: 'Locked during 48h Pro window.',
        risk_note_zh: '', latest_signal_zh: '', latest_signal_at: '', source: 'intel', locked: true,
      });
      continue;
    }

    const llamaMatch = getProtocolTvlByHandle(handle, opts.nowMs);
    const dispName = String(r.display_name || handle);
    const pf = lookupProtocolFlow(flow.protocol_flows, dispName, handle);
    const item: EcosystemAppItem = {
      id: `intel:${handle}`, handle, display_name: dispName,
      avatar_url: String(r.avatar_url || '') || llamaMatch?.logo_url || '', website_url: String(r.website_url || '').trim(),
      category, role, is_native: isNative, grade: grade === 'REJECT' || grade === 'PENDING' ? '' : grade,
      signal_score: signalScore, followers_count: followers, followers_24h_pct: Number(r.followers_24h_pct || 0),
      smart_count: smartCount, tvl_usd: llamaMatch?.tvl_usd ?? null, tvl_change_7d: llamaMatch?.tvl_change_7d ?? null,
      volume_24h: pf && pf.volume_24h > 0 ? pf.volume_24h : null, fees_24h: pf && pf.fees_24h > 0 ? pf.fees_24h : null,
      sparkline_7d: [], fresh_change_zh: '', fresh_change_kind: null, has_rename_flag: false,
      token_symbol: llamaMatch?.symbol ?? '', one_liner_zh: cleanText(r.one_liner_zh, 'zh'),
      one_liner_en: cleanText(r.one_liner_en, 'en'), risk_note_zh: cleanText(r.risk_note_zh, 'zh'),
      latest_signal_zh: '', latest_signal_at: '', source: llamaMatch ? 'merged' : 'intel', locked: false,
    };
    intelItems.push(item);
    unlockedHandles.push(handle);
    byHandle.set(handle, item);
    const nk = normName(item.display_name);
    if (nk) byName.set(nk, item);
    const dk = extractDomain(item.website_url);
    if (dk) byDomain.set(dk, item);
  }

  const latestSignals = loadLatestSignalsByHandles(intelDb, unlockedHandles);
  const enrichMap = loadProjectEnrichmentSignalsForHandles(intelDb, unlockedHandles, opts.nowMs);
  for (const item of intelItems) {
    if (!item.handle || item.locked) continue;
    const sig = latestSignals.get(item.handle);
    if (sig) {
      item.latest_signal_zh = (sig.title_zh || sig.summary_zh || '').replace(/战区/g, '生态');
      item.latest_signal_at = sig.occurred_at;
    }
    const en = enrichMap.get(item.handle);
    if (en) {
      item.sparkline_7d = en.sparkline_7d;
      item.fresh_change_zh = en.fresh_change_zh;
      item.fresh_change_kind = en.fresh_change_kind;
      item.has_rename_flag = en.has_rename_flag;
    }
  }

  for (const lp of getDefiLlamaProtocolsByChain(slug, opts.nowMs)) {
    const hit = (lp.handle && byHandle.get(lp.handle)) || byName.get(normName(lp.name)) || byDomain.get(extractDomain(lp.website_url));
    if (hit) {
      if (!hit.tvl_usd || lp.tvl_usd > hit.tvl_usd) { hit.tvl_usd = lp.tvl_usd; hit.tvl_change_7d = lp.tvl_change_7d; }
      const pf = lookupProtocolFlow(flow.protocol_flows, lp.name, lp.handle);
      if (pf && pf.volume_24h > (hit.volume_24h || 0)) hit.volume_24h = pf.volume_24h;
      if (pf && pf.fees_24h > (hit.fees_24h || 0)) hit.fees_24h = pf.fees_24h;
      if (!hit.token_symbol && lp.symbol) hit.token_symbol = lp.symbol;
      if (!hit.avatar_url && lp.logo_url) hit.avatar_url = lp.logo_url;
      hit.source = 'merged';
      continue;
    }
    const created = buildLlamaItem(slug, chainName, lp, flow);
    intelItems.push(created);
    if (lp.handle) byHandle.set(lp.handle, created);
    const nk = normName(lp.name);
    if (nk) byName.set(nk, created);
    const dk = extractDomain(lp.website_url);
    if (dk) byDomain.set(dk, created);
  }

  return intelItems.sort((a, b) => ecosystemWeight(b) - ecosystemWeight(a) || b.followers_count - a.followers_count).slice(0, 150);
}

export function buildEcosystemOverviewIndex(
  intelDb: DatabaseSync,
  smartCounts: Map<string, number>,
  opts: { isPro: boolean; nowMs: number; mergeSlug: (raw: unknown) => string; knownSlugs: Iterable<string> },
): Map<string, ChainEcosystemOverviewStats> {
  return withDbReadCache(intelDb, `shared:eco_ov_idx:v3:${opts.isPro ? 1 : 0}`, 600_000, opts.nowMs, () => {
  const rows = loadEcoProjectRows(intelDb, opts.nowMs);
  type Bucket = { total: number; core: number; handles: Set<string>; names: Set<string>; cats: Map<EcosystemCategoryId, number>; previews: Array<{ score: number; app: ChainOverviewPreviewApp }> };
  const buckets = new Map<string, Bucket>();
  const getBucket = (s: string): Bucket => {
    let b = buckets.get(s);
    if (!b) { b = { total: 0, core: 0, handles: new Set(), names: new Set(), cats: new Map(), previews: [] }; buckets.set(s, b); }
    return b;
  };
  const bumpCat = (b: Bucket, cat: EcosystemCategoryId, w: number) => { b.cats.set(cat, (b.cats.get(cat) || 0) + w); };

  for (const r of rows) {
    const h = String(r.h || '').trim().toLowerCase();
    const { slug, handle, followers, role } = classifyRow(r, opts.mergeSlug, smartCounts.get(h) || 0);
    if (!slug || role === 'exclude') continue;
    const b = getBucket(slug);
    b.total += 1;
    if (role === 'core_infra' || role === 'live_token') b.core += 1;
    b.handles.add(handle);
    const nk = normName(String(r.display_name || handle));
    if (nk) b.names.add(nk);
    const cat = normalizeEcosystemCategory(String(r.sector_narrative || ''), String(r.one_liner_zh || ''), String(r.display_name || ''));
    bumpCat(b, cat, 1 + (smartCounts.get(handle) || 0) * 0.25 + (role === 'pre_tge_gem' ? 1.5 : 0));

    const locked = role === 'pre_tge_gem' && evaluateProjectPaywall(
      { first_seen_at: String(r.first_seen_at || ''), grade: String(r.grade || ''), pool_tier: String(r.pool_tier || ''), followers, first_seen_followers: Number(r.first_seen_followers ?? 0) },
      { isPro: opts.isPro, nowMs: opts.nowMs },
    ).locked;
    if (!locked) {
      const llama = getProtocolTvlByHandle(handle, opts.nowMs);
      const score = (role === 'pre_tge_gem' ? 80 : role === 'core_infra' ? 60 : 40) + Math.log10(followers + 10) * 10 + (smartCounts.get(handle) || 0) * 3 + (llama ? Math.log10(llama.tvl_usd + 10) * 8 : 0);
      b.previews.push({ score, app: { display_name: String(r.display_name || handle), avatar_url: String(r.avatar_url || '') || llama?.logo_url || '', handle } });
    }
  }

  for (const slug of new Set([...opts.knownSlugs, ...buckets.keys()])) {
    const llamaList = getDefiLlamaProtocolsByChain(slug, opts.nowMs);
    if (llamaList.length === 0) continue;
    const b = getBucket(slug);
    for (const lp of llamaList) {
      const cat = normalizeEcosystemCategory(lp.category, '', lp.name);
      bumpCat(b, cat, 1 + (lp.tvl_usd > 0 ? Math.min(4, Math.log10(lp.tvl_usd) * 0.4) : 0));
      if ((lp.handle && b.handles.has(lp.handle)) || b.names.has(normName(lp.name))) continue;
      b.total += 1; b.core += 1;
      if (lp.handle) b.handles.add(lp.handle);
      b.names.add(normName(lp.name));
      b.previews.push({ score: 55 + Math.log10(lp.tvl_usd + 10) * 8, app: { display_name: lp.name, avatar_url: lp.logo_url, handle: lp.handle || null } });
    }
  }

  const out = new Map<string, ChainEcosystemOverviewStats>();
  for (const [slug, b] of buckets.entries()) {
    const topSector = Array.from(b.cats.entries()).sort((a, b2) => b2[1] - a[1])[0]?.[0] ?? null;
    out.set(slug, { ecosystem_total_count: b.total, core_infra_count: b.core, top_sector: topSector, top_apps_preview: b.previews.sort((a, b2) => b2.score - a.score).slice(0, 4).map((x) => x.app) });
  }
  return out;
  });
}

export function buildEcosystemPeople(
  intelDb: DatabaseSync,
  roster: Record<string, unknown> | undefined,
  insiderSummary: ChainInsiderSummary | undefined,
): EcosystemPeople {
  const cleanHandle = (h: unknown) => String(h || '').trim().replace(/^@+/, '').toLowerCase();
  const l1Raw = safeJson<string[]>(roster?.l1_official_handles_json, []).map(cleanHandle).filter((h) => h && !h.startsWith('xn--'));
  const l2Raw = safeJson<string[]>(roster?.l2_protocol_handles_json, []).map(cleanHandle).filter((h) => h && !h.startsWith('xn--'));
  const privateL3 = new Set(safeJson<string[]>(roster?.l3_hunter_handles_json, []).map(cleanHandle).filter(Boolean));

  // Privacy invariant: NEVER expose private `l3_hunter_handles_json` handles in public HTTP output!
  const l1 = Array.from(new Set(l1Raw.filter((h) => !privateL3.has(h))));
  const l1Set = new Set(l1);
  const l2 = Array.from(new Set(l2Raw.filter((h) => !l1Set.has(h) && !privateL3.has(h))));
  const l2Set = new Set(l2);
  const pubFounders = (insiderSummary?.public_official_and_founders ?? [])
    .filter((p) => p.handle && !p.handle.startsWith('xn--') && !l1Set.has(p.handle) && !l2Set.has(p.handle) && !privateL3.has(p.handle));
  const l3 = Array.from(new Set(pubFounders.map((p) => p.handle)));

  const allPublic = Array.from(new Set([...l1, ...l2, ...l3]));
  const metaMap = new Map<string, { display_name: string; avatar_url: string }>();
  if (allPublic.length > 0) {
    try {
      const pRows = intelDb.prepare(`SELECT LOWER(handle) AS h, display_name, avatar_url FROM projects WHERE LOWER(handle) IN (${allPublic.map(() => '?').join(',')})`).all(...allPublic) as Array<{ h: string; display_name: string; avatar_url: string }>;
      for (const r of pRows) metaMap.set(r.h, { display_name: r.display_name || `@${r.h}`, avatar_url: r.avatar_url || '' });
    } catch { /* ignore */ }
  }
  const toItem = (h: string, roleLabel: string, fallbackName?: string, projectHandle?: string): EcosystemPersonItem => {
    const m = metaMap.get(h);
    return { handle: h, display_name: m?.display_name || fallbackName || `@${h}`, avatar_url: m?.avatar_url || '', role_label_zh: roleLabel, ...(projectHandle ? { project_handle: projectHandle } : {}) };
  };
  return {
    l1, l2, l3, l3_count: Math.max(privateL3.size, insiderSummary?.l3_hunter_count ?? 0),
    l1_items: l1.map((h) => toItem(h, 'L1 官方核心')),
    l2_items: l2.map((h) => toItem(h, 'L2 生态协议方')),
    l3_items: pubFounders.map((p) => toItem(p.handle, p.role_label_zh || '生态建设者', p.display_name, p.project_handle)),
  };
}
