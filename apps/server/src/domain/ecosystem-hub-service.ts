/**
 * Hot Ecosystem Spotlights & Emerging Sub-Ecosystem Auto-Discovery Service (`<= 350L`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { sanitizeUserFacingText } from '@reson/core';
import { resolveDisplaySignalScore } from './copy-hygiene.js';
import {
  DEFAULT_SUBSECTORS, PROTOCOL_PATTERNS, SEED_SPOTLIGHTS,
  type EmergingCandidateDto, type SpotlightKind, type SpotlightProjectItemDto,
  type SpotlightRow, type SpotlightSummaryDto, type SubsectorDef,
} from './ecosystem-hub-seeds.js';
import {
  addSeedHandleToSpotlight, classifySpotlightSubsector, compileSpotlightKwRegexes,
  isCleanSpotlightProject, loadSpotlightCorePeople, loadSpotlightLiveFeed,
  loadSpotlightMilestones, matchesSpotlightRow,
} from './ecosystem-spotlight-extras.js';
import { isExclusiveFundedProject } from './heavyweights-presenter.js';
import { evaluateProjectPaywall, formatFollowersBand } from './paywall.js';
import type { ProjectRow } from './project-types.js';
import { invalidateDbReadCache, withDbReadCache } from './read-cache.js';
import { loadLiveEndorsementsByHandles, safeJsonParse } from './tracking-export.js';
import { evaluateHeatStatus } from './tracking-telemetry-service.js';

export type { EmergingCandidateDto, SpotlightKind, SpotlightProjectItemDto, SpotlightRow, SpotlightSummaryDto, SubsectorDef };

const ensuredDbs = new WeakSet<DatabaseSync>();

export function ensureEcosystemSpotlightsTable(intelDb: DatabaseSync, nowMs = Date.now()): void {
  if (ensuredDbs.has(intelDb)) return;
  try {
    intelDb.exec(`
      CREATE TABLE IF NOT EXISTS ecosystem_spotlights (
        slug TEXT PRIMARY KEY,
        kind TEXT NOT NULL DEFAULT 'protocol_eco',
        display_name_zh TEXT NOT NULL,
        display_name_en TEXT NOT NULL,
        tagline_zh TEXT NOT NULL DEFAULT '',
        tagline_en TEXT NOT NULL DEFAULT '',
        parent_chain_slug TEXT NOT NULL DEFAULT '',
        seed_handles_json TEXT NOT NULL DEFAULT '[]',
        keywords_json TEXT NOT NULL DEFAULT '[]',
        subsectors_json TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'active',
        pinned_order INTEGER NOT NULL DEFAULT 0,
        auto_discovered INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    const nowIso = new Date(nowMs).toISOString();
    const ins = intelDb.prepare(`
      INSERT OR IGNORE INTO ecosystem_spotlights (
        slug, kind, display_name_zh, display_name_en, tagline_zh, tagline_en, parent_chain_slug,
        seed_handles_json, keywords_json, subsectors_json, status, pinned_order, auto_discovered, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const s of SEED_SPOTLIGHTS) {
      ins.run(
        s.slug, s.kind, s.display_name_zh, s.display_name_en, s.tagline_zh, s.tagline_en, s.parent_chain_slug,
        s.seed_handles_json, s.keywords_json, s.subsectors_json, s.status, s.pinned_order, s.auto_discovered, nowIso, nowIso,
      );
    }
    ensuredDbs.add(intelDb);
  } catch { /* read-only DB fallback */ }
}

function normSlug(raw: string): string {
  return String(raw || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || `eco-${Date.now().toString(36)}`;
}

function loadActiveProjectsForEco(intelDb: DatabaseSync): ProjectRow[] {
  return intelDb.prepare(`
    SELECT * FROM projects
    WHERE LOWER(COALESCE(pool_tier, '')) NOT IN ('dropped', 'archived') AND UPPER(COALESCE(grade, '')) != 'REJECT'
    ORDER BY signal_score DESC, first_seen_at DESC LIMIT 2000
  `).all() as unknown as ProjectRow[];
}

function loadSmartStatsMap(intelDb: DatabaseSync, nowMs: number): Map<string, { total: number; d7: number }> {
  const map = new Map<string, { total: number; d7: number }>();
  const c7 = new Date(nowMs - 7 * 24 * 3600_000).toISOString();
  try {
    const rows = intelDb.prepare(`
      SELECT LOWER(target_handle) AS h, COUNT(DISTINCT LOWER(entity_handle)) AS total,
             COUNT(DISTINCT CASE WHEN first_seen_at >= ? THEN LOWER(entity_handle) END) AS d7
      FROM endorsement_edges
      WHERE LOWER(target_handle) IN (
        SELECT LOWER(handle) FROM projects
        WHERE LOWER(COALESCE(pool_tier, '')) NOT IN ('dropped', 'archived') AND UPPER(COALESCE(grade, '')) != 'REJECT'
      )
      GROUP BY LOWER(target_handle)
    `).all(c7) as Array<{ h?: string; total?: number; d7?: number }>;
    for (const r of rows) if (r.h) map.set(r.h, { total: Number(r.total || 0), d7: Number(r.d7 || 0) });
  } catch { /* minimal schema */ }
  return map;
}

export function detectEmergingEcosystemCandidates(
  projects: ProjectRow[],
  smartMap: Map<string, { total: number; d7: number }>,
  activeSlugs: Set<string>,
  nowMs: number,
): EmergingCandidateDto[] {
  const cutoff7d = nowMs - 7 * 24 * 3600_000;
  const candidates: EmergingCandidateDto[] = [];

  for (const p of PROTOCOL_PATTERNS) {
    if (activeSlugs.has(p.slug)) continue;
    const hits = projects.filter((r) => p.re.test(`${r.handle} ${r.display_name} ${r.one_liner_zh} ${r.sector_narrative} ${r.sub_narrative}`));
    if (hits.length < 3) continue;
    const new7d = hits.filter((r) => (Date.parse(r.first_seen_at || r.created_at) || 0) >= cutoff7d).length;
    const smartTotal = hits.reduce((s, r) => s + (smartMap.get(r.handle.toLowerCase())?.total ?? 0), 0);
    candidates.push({
      slug: p.slug, kind: 'protocol_eco', display_name_zh: p.display_name_zh, display_name_en: p.display_name_en,
      parent_chain_slug: p.parent, project_count: hits.length, new_7d_count: new7d, smart_total: smartTotal,
      seed_handles: p.seeds, keywords: p.keywords,
      reason_zh: `检测到 ${hits.length} 个关联项目${new7d > 0 ? `（近 7 天新冒出 ${new7d} 个）` : ''}，累计 ${smartTotal} 次聪明钱关注`,
      reason_en: `${hits.length} linked projects${new7d > 0 ? ` (${new7d} new in 7d)` : ''}, ${smartTotal} smart signals`,
      sample_projects: hits.slice(0, 4).map((r) => r.display_name || r.handle),
    });
  }

  const byChain = new Map<string, ProjectRow[]>();
  const skipChains = new Set(['', 'unannounced', 'multichain', 'chain_agnostic', 'other', ...activeSlugs]);
  for (const r of projects) {
    const cs = String(r.chain_slug || '').trim().toLowerCase();
    if (!cs || skipChains.has(cs)) continue;
    const arr = byChain.get(cs) ?? [];
    arr.push(r);
    byChain.set(cs, arr);
  }
  for (const [slug, arr] of byChain.entries()) {
    const new7d = arr.filter((r) => (Date.parse(r.first_seen_at || r.created_at) || 0) >= cutoff7d).length;
    if (arr.length < 6 && new7d < 3) continue;
    const smartTotal = arr.reduce((s, r) => s + (smartMap.get(r.handle.toLowerCase())?.total ?? 0), 0);
    const label = arr[0]?.chain_label || slug.toUpperCase();
    candidates.push({
      slug, kind: 'chain', display_name_zh: `${label} 生态`, display_name_en: `${label} Ecosystem`,
      parent_chain_slug: slug, project_count: arr.length, new_7d_count: new7d, smart_total: smartTotal,
      seed_handles: [], keywords: [slug, label.toLowerCase()],
      reason_zh: `库内已聚集 ${arr.length} 个有效项目${new7d > 0 ? ` · 近 7 天新增 ${new7d} 个` : ''}`,
      reason_en: `${arr.length} active projects${new7d > 0 ? ` · ${new7d} new in 7d` : ''}`,
      sample_projects: arr.slice(0, 4).map((r) => r.display_name || r.handle),
    });
  }

  return candidates.sort((a, b) => (b.new_7d_count * 10 + b.project_count) - (a.new_7d_count * 10 + a.project_count)).slice(0, 8);
}

export function listSpotlightEcosystems(
  intelDb: DatabaseSync,
  opts: { isPro: boolean; lang: 'zh' | 'en'; nowMs?: number },
): { spotlights: SpotlightSummaryDto[]; emerging_candidates: EmergingCandidateDto[] } {
  const nowMs = opts.nowMs ?? Date.now();
  ensureEcosystemSpotlightsTable(intelDb, nowMs);
  return withDbReadCache(intelDb, `eco_spotlights:list:${opts.isPro ? 1 : 0}:${opts.lang}`, 120_000, nowMs, () => {
    const rows = intelDb.prepare(`SELECT * FROM ecosystem_spotlights WHERE status = 'active' ORDER BY pinned_order DESC, created_at ASC`).all() as unknown as SpotlightRow[];
    const projects = loadActiveProjectsForEco(intelDb);
    const smartMap = loadSmartStatsMap(intelDb, nowMs);
    const cutoff7d = nowMs - 7 * 24 * 3600_000;
    const activeSlugs = new Set(rows.map((r) => r.slug.toLowerCase()));

    const spotlights: SpotlightSummaryDto[] = rows.map((sp) => {
      const seeds = safeJsonParse<string[]>(sp.seed_handles_json, []).map((s) => s.replace(/^@+/, '').toLowerCase()).filter(Boolean);
      const seedSet = new Set(seeds);
      const keywords = safeJsonParse<string[]>(sp.keywords_json, []);
      const matched = projects.filter((p) => matchesSpotlightRow(p, sp, seedSet, compileSpotlightKwRegexes(keywords)) && isCleanSpotlightProject(p, sp, seedSet));
      let fundedCount = 0; let new7d = 0; let smartTotal = 0;
      for (const p of matched) {
        if (isExclusiveFundedProject(p)) fundedCount += 1;
        if ((Date.parse(p.first_seen_at || p.created_at) || 0) >= cutoff7d) new7d += 1;
        smartTotal += smartMap.get(p.handle.toLowerCase())?.total ?? 0;
      }
      const preview = matched.slice(0, 3).map((p) => {
        const locked = !opts.isPro && evaluateProjectPaywall(
          { first_seen_at: p.first_seen_at, created_at: p.created_at, grade: p.grade, pool_tier: p.pool_tier, followers: p.current_followers, first_seen_followers: p.first_seen_followers },
          { isPro: false, nowMs },
        ).locked;
        return { handle: locked ? null : p.handle, display_name: locked ? 'Early' : (p.display_name || p.handle), avatar_url: locked ? '' : (p.avatar_url || '') };
      });
      return {
        slug: sp.slug, kind: sp.kind, display_name_zh: sp.display_name_zh, display_name_en: sp.display_name_en,
        tagline_zh: sp.tagline_zh, tagline_en: sp.tagline_en, parent_chain_slug: sp.parent_chain_slug,
        seed_handles: seeds, keywords, status: sp.status, pinned_order: sp.pinned_order,
        project_count: matched.length, new_7d_count: new7d, early_bird_count: matched.length - fundedCount,
        funded_count: fundedCount, smart_total: smartTotal, top_apps_preview: preview,
      };
    });

    return { spotlights, emerging_candidates: detectEmergingEcosystemCandidates(projects, smartMap, activeSlugs, nowMs) };
  });
}

export function getSpotlightEcosystemDetail(
  intelDb: DatabaseSync,
  slugRaw: string,
  opts: { isPro: boolean; isOwner?: boolean; lang: 'zh' | 'en'; nowMs?: number },
) {
  const slug = String(slugRaw || '').trim().toLowerCase();
  const nowMs = opts.nowMs ?? Date.now();
  const isOwner = Boolean(opts.isOwner);
  ensureEcosystemSpotlightsTable(intelDb, nowMs);
  return withDbReadCache(intelDb, `eco_spotlights:detail:${slug}:${opts.isPro ? 1 : 0}:${isOwner ? 1 : 0}:${opts.lang}`, 120_000, nowMs, () => {
    const sp = intelDb.prepare(`SELECT * FROM ecosystem_spotlights WHERE LOWER(slug) = ? LIMIT 1`).get(slug) as unknown as SpotlightRow | undefined;
    if (!sp) return null;
    const seeds = safeJsonParse<string[]>(sp.seed_handles_json, []).map((s) => s.replace(/^@+/, '').toLowerCase()).filter(Boolean);
    const seedSet = new Set(seeds);
    const keywords = safeJsonParse<string[]>(sp.keywords_json, []);
    const subDefs = safeJsonParse<SubsectorDef[]>(sp.subsectors_json, DEFAULT_SUBSECTORS);
    const projects = loadActiveProjectsForEco(intelDb);
    const smartMap = loadSmartStatsMap(intelDb, nowMs);
    const cutoff7d = nowMs - 7 * 24 * 3600_000;

    const matched = projects.filter((p) => matchesSpotlightRow(p, sp, seedSet, compileSpotlightKwRegexes(keywords)) && isCleanSpotlightProject(p, sp, seedSet));
    const liveEndMap = loadLiveEndorsementsByHandles(intelDb, matched, { isOwner });
    const subStats = new Map<string, { count: number; smart: number; new7d: number }>();
    const lockedHandles = new Set<string>();
    let fundedCount = 0; let new7d = 0; let smartTotal = 0;

    const items: SpotlightProjectItemDto[] = matched.map((p, idx) => {
      const sub = classifySpotlightSubsector(p, subDefs);
      const isFunded = isExclusiveFundedProject(p);
      const isNew7d = (Date.parse(p.first_seen_at || p.created_at) || 0) >= cutoff7d;
      if (isFunded) fundedCount += 1;
      if (isNew7d) new7d += 1;
      const sm = smartMap.get(p.handle.toLowerCase()) ?? { total: 0, d7: 0 };
      smartTotal += sm.total;
      const curSub = subStats.get(sub.id) ?? { count: 0, smart: 0, new7d: 0 };
      curSub.count += 1; curSub.smart += sm.total; if (isNew7d) curSub.new7d += 1;
      subStats.set(sub.id, curSub);

      const folNow = Number(p.current_followers ?? p.first_seen_followers ?? 0);
      const heat = evaluateHeatStatus(
        Number(p.followers_24h_delta || 0), Number(p.followers_24h_pct || 0), Number(p.followers_24h_pct || 0),
        Number(p.smart_delta_24h || 0), sm.d7,
        { isZombie: Boolean(p.zombie_flagged_at), followersNow: folNow },
      );

      const paywall = evaluateProjectPaywall(
        { first_seen_at: p.first_seen_at, created_at: p.created_at, grade: p.grade, pool_tier: p.pool_tier, followers: p.current_followers, first_seen_followers: p.first_seen_followers },
        { isPro: opts.isPro, nowMs },
      );
      if (paywall.locked) {
        lockedHandles.add(p.handle.toLowerCase());
        return {
          handle: null, display_name: `${sp.display_name_zh}早鸟 #${idx + 1}`, avatar_url: '',
          grade: p.grade, pool_tier: p.pool_tier, heat_status: heat.status,
          signal_score: resolveDisplaySignalScore(p.signal_score, p.grade), chain_slug: p.chain_slug,
          subsector_id: sub.id, subsector_label_zh: sub.label_zh, subsector_label_en: sub.label_en,
          is_funded: isFunded, funding_label_zh: '', followers_now: 0, followers_24h_delta: 0,
          smart_count: sm.total, smart_delta_7d: sm.d7, smart_circle: null,
          first_seen_at: p.first_seen_at || p.created_at,
          one_liner_zh: '48h Pro 优先窗口保护中', one_liner_en: 'Locked during 48h Pro window',
          website_url: '', locked: true, locked_band: formatFollowersBand(Number(p.first_seen_followers ?? p.current_followers ?? 0)),
        };
      }
      const endDto = liveEndMap.get(p.handle.toLowerCase());
      return {
        handle: p.handle, display_name: p.display_name || p.handle, avatar_url: p.avatar_url || '',
        grade: p.grade, pool_tier: p.pool_tier, heat_status: heat.status,
        signal_score: resolveDisplaySignalScore(p.signal_score, p.grade), chain_slug: p.chain_slug,
        subsector_id: sub.id, subsector_label_zh: sub.label_zh, subsector_label_en: sub.label_en,
        is_funded: isFunded, funding_label_zh: String(p.funding_label_zh || ''),
        followers_now: folNow, followers_24h_delta: Number(p.followers_24h_delta || 0),
        smart_count: sm.total, smart_delta_7d: sm.d7,
        smart_circle: endDto ? {
          total_count: Math.max(sm.total, endDto.total),
          top_tier_count: endDto.institutional_count,
          avatar_urls: endDto.avatar_stack.map((a) => a.avatar_url).filter(Boolean),
          members: endDto.avatar_stack,
        } : null,
        first_seen_at: p.first_seen_at || p.created_at,
        one_liner_zh: sanitizeUserFacingText(p.one_liner_zh || '', { lang: 'zh' }),
        one_liner_en: sanitizeUserFacingText(p.one_liner_en || p.one_liner_zh || '', { lang: 'en' }),
        website_url: p.website_url || '', locked: false,
      };
    });

    items.sort((a, b) => {
      const aTier = a.pool_tier === 'featured' || a.pool_tier === 'tracked' ? 1 : 0;
      const bTier = b.pool_tier === 'featured' || b.pool_tier === 'tracked' ? 1 : 0;
      return bTier - aTier || b.smart_count - a.smart_count || b.signal_score - a.signal_score;
    });

    const smartFocus = [...items]
      .filter((it) => !it.locked && (it.smart_delta_7d > 0 || it.smart_count > 0))
      .sort((a, b) => b.smart_delta_7d - a.smart_delta_7d || b.smart_count - a.smart_count || b.signal_score - a.signal_score)
      .slice(0, 6);

    const defs = subDefs.length > 0 ? subDefs : DEFAULT_SUBSECTORS;
    const rawWeights = defs.map((d) => {
      const st = subStats.get(d.id) ?? { count: 0, smart: 0, new7d: 0 };
      return { d, st, w: st.count > 0 ? st.smart * 2 + st.new7d * 3 + st.count : 0 };
    });
    const totalW = rawWeights.reduce((s, x) => s + x.w, 0) || 1;
    const subsectors = rawWeights.map(({ d, st, w }) => ({
      id: d.id, label_zh: d.label_zh, label_en: d.label_en, count: st.count,
      smart_total: st.smart, new_7d_count: st.new7d,
      heat_share_pct: st.count > 0 ? Math.round((w / totalW) * 1000) / 10 : 0,
    }));

    return {
      spotlight: {
        slug: sp.slug, kind: sp.kind, display_name_zh: sp.display_name_zh, display_name_en: sp.display_name_en,
        tagline_zh: sp.tagline_zh, tagline_en: sp.tagline_en, parent_chain_slug: sp.parent_chain_slug,
        seed_handles: seeds, keywords, status: sp.status, pinned_order: sp.pinned_order,
      },
      metrics: {
        total_projects: items.length, new_7d_count: new7d, early_bird_count: items.length - fundedCount,
        funded_count: fundedCount, smart_total: smartTotal,
      },
      subsectors,
      smart_focus: smartFocus,
      projects: items,
      live_feed: loadSpotlightLiveFeed(intelDb, matched, lockedHandles, nowMs),
      milestones: loadSpotlightMilestones(intelDb, matched, lockedHandles, nowMs),
      core_people: loadSpotlightCorePeople(intelDb, matched, seedSet, lockedHandles, isOwner),
    };
  });
}

export function upsertSpotlightEcosystem(
  intelDb: DatabaseSync,
  input: {
    slug?: string; kind?: SpotlightKind; display_name_zh: string; display_name_en?: string;
    tagline_zh?: string; tagline_en?: string; parent_chain_slug?: string;
    seed_handles?: string[]; keywords?: string[]; subsectors?: SubsectorDef[]; pinned_order?: number;
  },
  nowMs = Date.now(),
): { slug: string; seeds_registered: number } {
  ensureEcosystemSpotlightsTable(intelDb, nowMs);
  const nowIso = new Date(nowMs).toISOString();
  const slug = normSlug(input.slug || input.display_name_en || input.display_name_zh);
  const kind: SpotlightKind = input.kind === 'chain' ? 'chain' : 'protocol_eco';
  const seeds = Array.from(new Set((input.seed_handles || []).map((s) => String(s || '').replace(/^@+/, '').trim().toLowerCase()).filter(Boolean)));
  const keywords = Array.from(new Set((input.keywords || []).map((k) => String(k || '').trim()).filter(Boolean)));
  const subsectors = input.subsectors && input.subsectors.length > 0 ? input.subsectors : DEFAULT_SUBSECTORS;

  intelDb.prepare(`
    INSERT INTO ecosystem_spotlights (
      slug, kind, display_name_zh, display_name_en, tagline_zh, tagline_en, parent_chain_slug,
      seed_handles_json, keywords_json, subsectors_json, status, pinned_order, auto_discovered, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, 0, ?, ?)
    ON CONFLICT(slug) DO UPDATE SET
      kind = excluded.kind, display_name_zh = excluded.display_name_zh, display_name_en = excluded.display_name_en,
      tagline_zh = excluded.tagline_zh, tagline_en = excluded.tagline_en, parent_chain_slug = excluded.parent_chain_slug,
      seed_handles_json = excluded.seed_handles_json, keywords_json = excluded.keywords_json,
      subsectors_json = excluded.subsectors_json, status = 'active', pinned_order = excluded.pinned_order, updated_at = excluded.updated_at
  `).run(
    slug, kind, input.display_name_zh.trim(), (input.display_name_en || input.display_name_zh).trim(),
    (input.tagline_zh || '').trim(), (input.tagline_en || input.tagline_zh || '').trim(),
    (input.parent_chain_slug || '').trim().toLowerCase(),
    JSON.stringify(seeds), JSON.stringify(keywords), JSON.stringify(subsectors),
    Number(input.pinned_order ?? 60), nowIso, nowIso,
  );

  let registered = 0;
  try {
    const insSmart = intelDb.prepare(`
      INSERT OR IGNORE INTO smart_accounts (handle, display_name, tier, entity_type, ecosystem_slug, weight, status, created_at, updated_at)
      VALUES (?, ?, 'A', 'founder_builder', ?, 18, 'active', ?, ?)
    `);
    for (const h of seeds) if (Number(insSmart.run(h, h, slug, nowIso, nowIso).changes || 0) > 0) registered += 1;
  } catch { /* minimal test schema */ }

  invalidateDbReadCache(intelDb, 'eco_spotlights:');
  return { slug, seeds_registered: registered };
}

export function updateSpotlightStatus(intelDb: DatabaseSync, slugRaw: string, status: 'active' | 'archived', nowMs = Date.now()): boolean {
  ensureEcosystemSpotlightsTable(intelDb, nowMs);
  const info = intelDb.prepare(`UPDATE ecosystem_spotlights SET status = ?, updated_at = ? WHERE LOWER(slug) = ?`)
    .run(status, new Date(nowMs).toISOString(), String(slugRaw || '').trim().toLowerCase());
  invalidateDbReadCache(intelDb, 'eco_spotlights:');
  return Number(info.changes || 0) > 0;
}

export function addSpotlightSeed(intelDb: DatabaseSync, slugRaw: string, handleRaw: string, nowMs = Date.now()) {
  ensureEcosystemSpotlightsTable(intelDb, nowMs);
  const res = addSeedHandleToSpotlight(intelDb, slugRaw, handleRaw, nowMs);
  if (res) invalidateDbReadCache(intelDb, 'eco_spotlights:');
  return res;
}
