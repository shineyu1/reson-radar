/**
 * Reson Lab · Flap.sh Mini-App & New-Mode Monitor (`GET /api/v1/lab/flap`).
 * - Syncs official Flap Mini-Apps directory (`https://bnb.taxed.fun/v1/apps`) with icons, titles, and Chinese descriptions.
 * - Watches on-chain Flap VaultModeManager (0x9049...4c06) & PoolLaunchPortal (0x00004210...0000) for new mini-apps and their Top-3 launches (龙一 / 龙二 / 龙三).
 * - Persists baseline & discoveries in `appDb` (zero SQL DELETE, clean user-facing output without raw contract noise).
 */

import type { DatabaseSync } from 'node:sqlite';
import { getLabEnabledSetting } from '../delivery/lab-feature-flag.js';
import { getLaunchpadLabOverview, runLaunchpadIntelAgentTick } from '../delivery/launchpad-agent.js';
import type { RouteDef } from '../types.js';

const FLAP_APPS_API = 'https://bnb.taxed.fun/v1/apps';
const FLAP_SITE_BASE = 'https://flap.sh/apps';
const FLAP_VAULT_MANAGER = '0x90497450f2a706f1951b5bdda52b4e5d16f34c06';
const FLAP_PRESALE_FACTORY = '0x000042108465206185a077edc3f3fd2b49060000';
const BSC_RPCS = ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.binance.org/'];
const VAULT_UI_PATH_RE = /vaultui_([a-zA-Z0-9-]+)_[a-zA-Z0-9]+\/v[a-zA-Z0-9_-]+/;
const CACHE_TTL_MS = 30_000;

export interface FlapTopLaunch {
  id: string;
  app_slug: string;
  app_title: string;
  rank_no: 1 | 2 | 3;
  token_name: string;
  token_symbol: string;
  launch_url: string;
  created_at: string;
}

export interface FlapMiniAppItem {
  slug: string;
  title_zh: string;
  title_en: string;
  desc_zh: string;
  desc_en: string;
  icon_url: string;
  cover_url: string;
  app_url: string;
  trending: boolean;
  is_new: boolean;
  first_seen_at: string;
  top_launches: FlapTopLaunch[];
}

export interface FlapLabSnapshot {
  updated_at: string;
  total_apps: number;
  new_apps_count: number;
  apps: FlapMiniAppItem[];
  newly_discovered_slugs: string[];
  newly_discovered_launches: FlapTopLaunch[];
}

const initializedDbs = new WeakSet<DatabaseSync>();
let memCache: { expiresAt: number; data: FlapLabSnapshot } | null = null;

function ensureTables(appDb: DatabaseSync): void {
  if (initializedDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS flap_miniapp_registry (
      slug TEXT PRIMARY KEY,
      title_zh TEXT NOT NULL,
      title_en TEXT NOT NULL DEFAULT '',
      desc_zh TEXT NOT NULL DEFAULT '',
      desc_en TEXT NOT NULL DEFAULT '',
      icon_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      trending INTEGER NOT NULL DEFAULT 0,
      is_new INTEGER NOT NULL DEFAULT 0,
      first_seen_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS flap_miniapp_launches (
      id TEXT PRIMARY KEY,
      app_slug TEXT NOT NULL,
      app_title TEXT NOT NULL,
      rank_no INTEGER NOT NULL,
      token_name TEXT NOT NULL,
      token_symbol TEXT NOT NULL DEFAULT '',
      launch_url TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_flap_launches_slug ON flap_miniapp_launches(app_slug, rank_no);
  `);
  initializedDbs.add(appDb);
}

function pickText(val: unknown, prefer: 'zh' | 'en'): string {
  if (!val) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    const first = typeof obj[prefer] === 'string' ? (obj[prefer] as string).trim() : '';
    const alt = typeof obj[prefer === 'zh' ? 'en' : 'zh'] === 'string' ? (obj[prefer === 'zh' ? 'en' : 'zh'] as string).trim() : '';
    return first || alt;
  }
  return '';
}

async function fetchAppsTab(tab: 'all' | 'trending'): Promise<Array<Record<string, unknown>>> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const resp = await fetch(`${FLAP_APPS_API}?tab=${tab}&limit=32`, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0',
        Accept: 'application/json',
        Origin: 'https://flap.sh',
        Referer: 'https://flap.sh/',
      },
    });
    if (!resp.ok) return [];
    const json = (await resp.json()) as Record<string, unknown> | Array<Record<string, unknown>>;
    if (Array.isArray(json)) return json;
    const arr = json.items || json.apps || json.data;
    return Array.isArray(arr) ? (arr as Array<Record<string, unknown>>) : [];
  } catch {
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function scanOnChainNewModes(
  appDb: DatabaseSync,
  knownAppsBySlug: Map<string, { title_zh: string; app_url: string }>,
  nowIso: string
): Promise<FlapTopLaunch[]> {
  const newLaunches: FlapTopLaunch[] = [];
  for (const rpc of BSC_RPCS) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    try {
      const blkResp = await fetch(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] }),
      });
      if (!blkResp.ok) continue;
      const blkJson = (await blkResp.json()) as { result?: string };
      if (!blkJson.result) continue;
      const latest = Number.parseInt(blkJson.result, 16);
      const from = Math.max(0, latest - 300);

      const logResp = await fetch(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 2,
          method: 'eth_getLogs',
          params: [{
            address: [FLAP_VAULT_MANAGER, FLAP_PRESALE_FACTORY],
            fromBlock: `0x${from.toString(16)}`,
            toBlock: `0x${latest.toString(16)}`,
          }],
        }),
      });
      if (!logResp.ok) break;
      const logJson = (await logResp.json()) as { result?: Array<{ data?: string; transactionHash?: string }> };
      const logs = Array.isArray(logJson.result) ? logJson.result : [];

      for (const l of logs) {
        const hexClean = String(l.data || '').replace(/^0x/i, '');
        if (hexClean.length < 40) continue;
        let decoded = '';
        try {
          decoded = Buffer.from(hexClean, 'hex').toString('latin1');
        } catch {
          continue;
        }
        const m = decoded.match(VAULT_UI_PATH_RE);
        if (!m?.[1]) continue;
        const slug = m[1].toLowerCase();
        const tx = String(l.transactionHash || '').toLowerCase();
        if (!tx) continue;

        const existingCount = (appDb
          .prepare(`SELECT COUNT(*) AS c FROM flap_miniapp_launches WHERE app_slug = ?`)
          .get(slug) as { c?: number })?.c ?? 0;
        if (existingCount >= 3) continue;

        const id = `${slug}:${tx}`;
        const already = appDb.prepare(`SELECT 1 AS ok FROM flap_miniapp_launches WHERE id = ?`).get(id) as { ok?: number } | undefined;
        if (already?.ok) continue;

        const rankNo = (existingCount + 1) as 1 | 2 | 3;
        const appInfo = knownAppsBySlug.get(slug);
        const appTitle = appInfo?.title_zh || slug;
        const launchUrl = `${FLAP_SITE_BASE}/${encodeURIComponent(slug)}`;
        const rankLabel = rankNo === 1 ? '龙一' : rankNo === 2 ? '龙二' : '龙三';
        const item: FlapTopLaunch = {
          id,
          app_slug: slug,
          app_title: appTitle,
          rank_no: rankNo,
          token_name: `${appTitle} · ${rankLabel}`,
          token_symbol: `${rankNo}/3`,
          launch_url: launchUrl,
          created_at: nowIso,
        };
        appDb.prepare(`
          INSERT OR IGNORE INTO flap_miniapp_launches (id, app_slug, app_title, rank_no, token_name, token_symbol, launch_url, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(item.id, item.app_slug, item.app_title, item.rank_no, item.token_name, item.token_symbol, item.launch_url, item.created_at);
        newLaunches.push(item);
      }
      break;
    } catch {
      continue;
    } finally {
      clearTimeout(timer);
    }
  }
  return newLaunches;
}

export async function syncAndGetFlapMiniApps(appDb: DatabaseSync, nowMs = Date.now(), force = false): Promise<FlapLabSnapshot> {
  ensureTables(appDb);
  if (!force && memCache && memCache.expiresAt > nowMs) {
    return { ...memCache.data, newly_discovered_slugs: [], newly_discovered_launches: [] };
  }

  const nowIso = new Date(nowMs).toISOString();
  const [allItems, trendingItems] = await Promise.all([fetchAppsTab('all'), fetchAppsTab('trending')]);
  const trendingSlugs = new Set(trendingItems.map((i) => String(i.slug || '').trim().toLowerCase()).filter(Boolean));
  const merged = new Map<string, Record<string, unknown>>();
  for (const item of [...allItems, ...trendingItems]) {
    const slug = String(item.slug || '').trim().toLowerCase();
    if (slug) merged.set(slug, item);
  }

  const existingRows = appDb
    .prepare(`SELECT slug, is_new, first_seen_at FROM flap_miniapp_registry`)
    .all() as Array<{ slug: string; is_new: number; first_seen_at: string }>;
  const isInitialSeed = existingRows.length === 0;
  const existingMap = new Map(existingRows.map((r) => [r.slug, r]));
  const newlyDiscoveredSlugs: string[] = [];

  for (const [slug, raw] of merged.entries()) {
    const titleZh = pickText(raw.displayTitle || raw.name, 'zh') || slug;
    const titleEn = pickText(raw.displayTitle || raw.name, 'en') || titleZh;
    const descZh = pickText(raw.description, 'zh');
    const descEn = pickText(raw.description, 'en') || descZh;
    const iconUrl = String(raw.iconUrl || raw.logo || '').trim();
    const coverUrl = String(raw.coverUrl || raw.backgroundUrl || '').trim();
    const isTrending = raw.trending === true || trendingSlugs.has(slug) ? 1 : 0;

    const prev = existingMap.get(slug);
    if (!prev) {
      const markNew = isInitialSeed ? 0 : 1;
      appDb.prepare(`
        INSERT OR IGNORE INTO flap_miniapp_registry
        (slug, title_zh, title_en, desc_zh, desc_en, icon_url, cover_url, trending, is_new, first_seen_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(slug, titleZh, titleEn, descZh, descEn, iconUrl, coverUrl, isTrending, markNew, nowIso, nowIso);
      if (!isInitialSeed) newlyDiscoveredSlugs.push(slug);
    } else {
      const ageMs = nowMs - (Date.parse(prev.first_seen_at) || nowMs);
      const keepNew = prev.is_new === 1 && ageMs < 48 * 3_600_000 ? 1 : 0;
      appDb.prepare(`
        UPDATE flap_miniapp_registry
        SET title_zh = ?, title_en = ?, desc_zh = ?, desc_en = ?, icon_url = ?, cover_url = ?, trending = ?, is_new = ?, updated_at = ?
        WHERE slug = ?
      `).run(titleZh, titleEn, descZh, descEn, iconUrl, coverUrl, isTrending, keepNew, nowIso, slug);
    }
  }

  const allDbApps = appDb
    .prepare(`SELECT * FROM flap_miniapp_registry ORDER BY is_new DESC, trending DESC, first_seen_at DESC`)
    .all() as Array<Record<string, unknown>>;

  const knownAppsBySlug = new Map(
    allDbApps.map((r) => [
      String(r.slug || ''),
      { title_zh: String(r.title_zh || r.slug || ''), app_url: `${FLAP_SITE_BASE}/${encodeURIComponent(String(r.slug || ''))}` },
    ])
  );

  const newlyDiscoveredLaunches = await scanOnChainNewModes(appDb, knownAppsBySlug, nowIso);

  const launchRows = appDb
    .prepare(`SELECT * FROM flap_miniapp_launches ORDER BY app_slug ASC, rank_no ASC`)
    .all() as Array<Record<string, unknown>>;
  const launchesBySlug = new Map<string, FlapTopLaunch[]>();
  for (const r of launchRows) {
    const slug = String(r.app_slug || '');
    const list = launchesBySlug.get(slug) || [];
    list.push({
      id: String(r.id || ''),
      app_slug: slug,
      app_title: String(r.app_title || slug),
      rank_no: (Number(r.rank_no) === 1 ? 1 : Number(r.rank_no) === 2 ? 2 : 3),
      token_name: String(r.token_name || ''),
      token_symbol: String(r.token_symbol || ''),
      launch_url: String(r.launch_url || `${FLAP_SITE_BASE}/${encodeURIComponent(slug)}`),
      created_at: String(r.created_at || ''),
    });
    launchesBySlug.set(slug, list);
  }

  const apps: FlapMiniAppItem[] = allDbApps.map((r) => {
    const slug = String(r.slug || '');
    return {
      slug,
      title_zh: String(r.title_zh || slug),
      title_en: String(r.title_en || r.title_zh || slug),
      desc_zh: String(r.desc_zh || ''),
      desc_en: String(r.desc_en || r.desc_zh || ''),
      icon_url: String(r.icon_url || ''),
      cover_url: String(r.cover_url || ''),
      app_url: `${FLAP_SITE_BASE}/${encodeURIComponent(slug)}`,
      trending: Number(r.trending) === 1,
      is_new: Number(r.is_new) === 1,
      first_seen_at: String(r.first_seen_at || nowIso),
      top_launches: (launchesBySlug.get(slug) || []).slice(0, 3),
    };
  });

  const data: FlapLabSnapshot = {
    updated_at: nowIso,
    total_apps: apps.length,
    new_apps_count: apps.filter((a) => a.is_new).length,
    apps,
    newly_discovered_slugs: newlyDiscoveredSlugs,
    newly_discovered_launches: newlyDiscoveredLaunches,
  };
  memCache = { expiresAt: nowMs + CACHE_TTL_MS, data };
  return data;
}

export const flapMonitorRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/lab/flap',
    access: 'public',
    handler: async ({ deps }) => {
      const { lab_enabled } = getLabEnabledSetting(deps.appDb, deps.env);
      if (!lab_enabled) {
        return {
          data: {
            lab_enabled: false,
            updated_at: new Date(deps.nowFn()).toISOString(),
            total_apps: 0,
            new_apps_count: 0,
            apps: [],
            newly_discovered_slugs: [],
            newly_discovered_launches: [],
          },
        };
      }
      const data = await syncAndGetFlapMiniApps(deps.appDb, deps.nowFn());
      return { data: { lab_enabled: true, ...data } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/lab/overview',
    access: 'public',
    handler: async ({ deps }) => {
      const { lab_enabled } = getLabEnabledSetting(deps.appDb, deps.env);
      if (!lab_enabled) {
        return { data: { lab_enabled: false } };
      }
      const data = await getLaunchpadLabOverview(deps.appDb, deps.nowFn());
      return { data: { lab_enabled: true, ...data } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/lab/scan',
    access: 'admin',
    handler: async ({ deps }) => {
      const res = await runLaunchpadIntelAgentTick(deps.appDb, deps.intelDb, deps.env, deps.nowFn());
      const overview = await getLaunchpadLabOverview(deps.appDb, deps.nowFn());
      return { data: { scan: res, overview: { lab_enabled: true, ...overview } } };
    },
  },
];
