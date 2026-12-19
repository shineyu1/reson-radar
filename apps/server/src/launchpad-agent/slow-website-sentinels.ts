/**
 * Official Websites, Config APIs, llms.txt & JS Bundle Sentinels for Launchpad Agent 2.0.
 */

import { type LaunchpadPlatformId } from './manifests.js';
import { shaShort } from './case-store.js';
import { checkFourTemplatesSentinel } from './four-templates-sentinel.js';
import { ADDR_RE, fetchText } from './slow-helpers.js';
import type { SentinelClue } from './slow-sentinels.js';

export type CheckSnapFn = (
  snapKey: string,
  platform: LaunchpadPlatformId,
  sourceType: SentinelClue['source'],
  fingerprint: string,
  summary: Record<string, unknown>,
  buildClue: (prev: Record<string, unknown> | null) => SentinelClue | null
) => void;

export const FLAP_APPS_ALL_URL = 'https://bnb.taxed.fun/v1/apps?tab=all&limit=32';
export const FLAP_APPS_TRENDING_URL = 'https://bnb.taxed.fun/v1/apps?tab=trending&limit=32';
const FLAP_APPS_HEADERS = { Origin: 'https://flap.sh', Referer: 'https://flap.sh/' };

export interface FlapAppItem {
  id?: string | number;
  slug?: string;
}

export function mergeFlapAppSlugs(allItems: FlapAppItem[], trendingItems: FlapAppItem[]): string[] {
  const seenSlugs = new Set<string>();
  const seenIds = new Set<string>();
  const merged: string[] = [];
  for (const item of [...allItems, ...trendingItems]) {
    if (!item || typeof item !== 'object') continue;
    const slug = String(item.slug ?? '').trim();
    const id = item.id !== undefined && item.id !== null ? String(item.id).trim() : '';
    const slugKey = slug.toLowerCase();
    const idKey = id.toLowerCase();
    if (!slugKey && !idKey) continue;
    if ((slugKey && seenSlugs.has(slugKey)) || (idKey && seenIds.has(idKey))) continue;
    if (slugKey) seenSlugs.add(slugKey);
    if (idKey) seenIds.add(idKey);
    merged.push(slug || id);
  }
  return merged.sort();
}

function parseFlapAppsItems(raw: string | null): FlapAppItem[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { items?: unknown };
    return Array.isArray(parsed?.items) ? (parsed.items as FlapAppItem[]) : null;
  } catch {
    return null;
  }
}

export async function checkFlapAppsSentinel(
  checkSnap: CheckSnapFn,
  fetchFn: typeof fetchText = fetchText
): Promise<string[] | null> {
  const [allTxt, trendingTxt] = await Promise.all([
    fetchFn(FLAP_APPS_ALL_URL, FLAP_APPS_HEADERS),
    fetchFn(FLAP_APPS_TRENDING_URL, FLAP_APPS_HEADERS),
  ]);
  const allItems = parseFlapAppsItems(allTxt);
  const trendingItems = parseFlapAppsItems(trendingTxt);
  // Require both endpoints to return valid payloads so partial network errors never shrink snapshots.
  if (!allItems || !trendingItems) return null;

  const slugs = mergeFlapAppSlugs(allItems, trendingItems);
  if (slugs.length === 0) return null;

  checkSnap(
    'website:flap:apps',
    'flap',
    'website',
    shaShort(slugs.join(',')),
    { slugs, count: slugs.length, mergedTabs: true },
    (prev) => {
      if (prev === null) {
        return {
          caseKey: 'flap:miniapps:catalog',
          platform: 'flap',
          source: 'website',
          title: `Flap 官方小程序目录（${slugs.length} 个）`,
          detail: `当前合并活跃小程序（共 ${slugs.length} 个）: ${slugs.join(', ')}`,
          actionUrl: 'https://flap.sh/apps',
        };
      }
      // Silently upgrade legacy single-tab (all-only) snapshots without emitting a false new-app alert.
      if (prev.mergedTabs !== true) return null;

      const oldSet = new Set(Array.isArray(prev.slugs) ? (prev.slugs as string[]) : []);
      const added = slugs.filter((s) => !oldSet.has(s));
      // Pure delisting updates the local snapshot silently with zero Feishu noise.
      if (added.length === 0) return null;

      return {
        caseKey: `flap:miniapp:${added.slice(0, 3).join('+')}`,
        platform: 'flap',
        source: 'website',
        title: `Flap 上架新小程序：${added.join(', ')}（当前共 ${slugs.length} 个）`,
        detail: `新增官方小程序 slug: ${added.join(', ')}；当前合并活跃总数: ${slugs.length} 个（all+trending 去重，完整目录: ${slugs.join(', ')}）`,
        actionUrl: `https://flap.sh/apps/${added[0]}`,
      };
    }
  );
  return slugs;
}

type PadSummaryRow = {
  v: unknown;
  pad?: unknown;
  router?: unknown;
  migrator?: unknown;
  floor?: unknown;
  capped?: unknown;
  combo?: unknown;
  vaultPad?: unknown;
};

const PAD_ADDR_KEYS: Array<keyof Omit<PadSummaryRow, 'v' | 'vaultPad'>> = [
  'pad',
  'router',
  'migrator',
  'floor',
  'capped',
  'combo',
];

function normOptAddr(val: unknown): string {
  return typeof val === 'string' ? val.trim().toLowerCase() : '';
}

function hasAddedOrUpgradedPad(prevPadsRaw: unknown, nextPads: PadSummaryRow[]): boolean {
  const prevPads = Array.isArray(prevPadsRaw) ? (prevPadsRaw as PadSummaryRow[]) : [];
  const prevByKey = new Map(prevPads.map((p) => [`${String(p.v ?? '')}:${String(p.vaultPad ?? '')}`, p]));
  for (const cur of nextPads) {
    const old = prevByKey.get(`${String(cur.v ?? '')}:${String(cur.vaultPad ?? '')}`);
    if (!old) return true;
    for (const k of PAD_ADDR_KEYS) {
      const curAddr = normOptAddr(cur[k]);
      const oldAddr = normOptAddr(old[k]);
      if (curAddr && curAddr !== oldAddr) return true;
    }
  }
  return false;
}

export interface FourConfigEntry {
  symbol?: string;
  symbolAddress?: string;
  status?: string;
}

export function diffFourPublicConfig(
  prev: Record<string, unknown> | null,
  entries: FourConfigEntry[]
): { statusMap: Record<string, string>; syms: string[]; triggered: string[] } {
  const statusMap: Record<string, string> = {};
  for (const x of entries) {
    const key = String(x.symbol || x.symbolAddress || '').trim();
    if (!key) continue;
    statusMap[key] = String(x.status || '').trim().toUpperCase();
  }
  const syms = Object.entries(statusMap)
    .map(([k, v]) => `${k}:${v}`)
    .sort();
  if (prev === null) return { statusMap, syms, triggered: [] };

  const prevMap = new Map<string, string>();
  if (prev.statusMap && typeof prev.statusMap === 'object' && !Array.isArray(prev.statusMap)) {
    for (const [k, v] of Object.entries(prev.statusMap as Record<string, unknown>)) {
      if (k) prevMap.set(k, String(v || '').trim().toUpperCase());
    }
  } else {
    const prevSyms = Array.isArray(prev.syms) ? (prev.syms as string[]) : [];
    // Silently upgrade legacy truncated (40-item) snapshots without false new-item alerts.
    if (Number(prev.count || 0) > prevSyms.length) return { statusMap, syms, triggered: [] };
    for (const entry of prevSyms) {
      const idx = entry.lastIndexOf(':');
      if (idx > 0) prevMap.set(entry.slice(0, idx), entry.slice(idx + 1).trim().toUpperCase());
      else if (entry) prevMap.set(entry, '');
    }
  }

  const triggered: string[] = [];
  for (const [sym, curStatus] of Object.entries(statusMap)) {
    const oldStatus = prevMap.get(sym);
    if (oldStatus === undefined) {
      triggered.push(`${sym}:${curStatus}`);
    } else if (oldStatus === 'HIDE' && curStatus === 'PUBLISH') {
      triggered.push(`${sym}:HIDE->PUBLISH`);
    }
  }
  triggered.sort();
  return { statusMap, syms, triggered };
}

export async function runWebsiteSentinels(
  checkSnap: CheckSnapFn,
  opts: {
    fetchFn?: typeof fetchText;
    rawFetchFn?: typeof globalThis.fetch;
    onResult?: (snapKey: string, ok: boolean) => void;
  } = {}
): Promise<void> {
  const fetchFn = opts.fetchFn ?? fetchText;
  const rawFetchFn = opts.rawFetchFn ?? globalThis.fetch;
  const report = opts.onResult ?? (() => {});

  await Promise.allSettled([
    (async () => {
      const slugs = await checkFlapAppsSentinel(checkSnap, fetchFn);
      report('website:flap:apps', slugs !== null);
    })(),
    (async () => {
      const gangCfgTxt = await fetchFn('https://gang.fun/api/v3/config');
      if (!gangCfgTxt || !gangCfgTxt.startsWith('{')) {
        report('website:gang:v3_config', false);
        return;
      }
      try {
        const g = JSON.parse(gangCfgTxt) as { pads?: Array<Record<string, unknown>> };
        if (!Array.isArray(g.pads)) {
          report('website:gang:v3_config', false);
          return;
        }
        const padsSummary: PadSummaryRow[] = g.pads.map((p) => ({
          v: p.version, pad: p.pad, router: p.router, migrator: p.gangSwapMigrator,
          floor: p.floorFactory, capped: p.cappedFactory, combo: p.comboFactory, vaultPad: p.vaultPad,
        }));
        const contracts = [...new Set(gangCfgTxt.match(ADDR_RE) || [])].map((a) => a.toLowerCase());
        checkSnap('website:gang:v3_config', 'gang', 'website', shaShort(JSON.stringify(padsSummary)), { padsSummary }, (prev) => {
          if (prev !== null && !hasAddedOrUpgradedPad(prev.padsSummary, padsSummary)) return null;
          return {
            caseKey: 'gang:v3_config_upgrade',
            platform: 'gang',
            source: 'website',
            title: prev === null ? `Gang.fun V3 模块配置基线（${padsSummary.length} 组）` : 'Gang.fun V3 模块配置新增/升级',
            detail: `Pads 配置快照: ${JSON.stringify(padsSummary).slice(0, 500)}`,
            actionUrl: 'https://gang.fun',
            meta: { contracts: contracts.slice(0, 10) },
          };
        });
        report('website:gang:v3_config', true);
      } catch {
        report('website:gang:v3_config', false);
      }
    })(),
    (async () => {
      const gangLlms = await fetchFn('https://gang.fun/llms.txt');
      if (!gangLlms || gangLlms.length <= 500) {
        report('llms:gang:cli', false);
        return;
      }
      const cmds = [...new Set([...gangLlms.matchAll(/`gang\s+([a-z][a-z0-9-]+(?:\s+[a-z][a-z0-9-]+)?)/gi)].map((x) => `gang ${x[1].toLowerCase()}`))].sort();
      if (cmds.length === 0) {
        report('llms:gang:cli', false);
        return;
      }
      checkSnap('llms:gang:cli', 'gang', 'llms_txt', shaShort(cmds.join('|')), { cmds }, (prev) => {
        const oldSet = new Set(Array.isArray(prev?.cmds) ? (prev.cmds as string[]) : []);
        const added = cmds.filter((c) => !oldSet.has(c));
        if (prev !== null && added.length === 0) return null;
        return {
          caseKey: 'gang:llms_cli_new_cmd',
          platform: 'gang',
          source: 'llms_txt',
          title: prev !== null ? `Gang llms.txt 新增命令：${added.slice(0, 4).join(', ')}` : `Gang llms.txt 规格（${cmds.length} 条命令）`,
          detail: prev !== null ? `新增 CLI 玩法命令：${added.join(', ')}` : `当前命令集：${cmds.slice(0, 20).join(', ')}`,
          actionUrl: 'https://gang.fun/llms.txt',
        };
      });
      report('llms:gang:cli', true);
    })(),
    (async () => {
      const fourPubCfg = await fetchFn('https://four.meme/meme-api/v1/public/config');
      if (!fourPubCfg || !fourPubCfg.startsWith('{')) {
        report('website:four:public_config', false);
        return;
      }
      try {
        const f = JSON.parse(fourPubCfg) as { data?: FourConfigEntry[] };
        if (!Array.isArray(f.data)) {
          report('website:four:public_config', false);
          return;
        }
        const { statusMap, syms } = diffFourPublicConfig(null, f.data);
        checkSnap('website:four:public_config', 'four', 'website', shaShort(syms.join(',')), { count: syms.length, syms, statusMap }, (prev) => {
          if (prev === null) {
            return {
              caseKey: 'four:public_config_pair',
              platform: 'four',
              source: 'website',
              title: `Four.meme 公开配置（${syms.length} 项）`,
              detail: `前 12 项：${syms.slice(0, 12).join(', ')}`,
              actionUrl: 'https://four.meme',
            };
          }
          const { triggered } = diffFourPublicConfig(prev, f.data!);
          if (triggered.length === 0) return null;
          return {
            caseKey: `four:public_config:${triggered[0]}`,
            platform: 'four',
            source: 'website',
            title: `Four.meme 新增募资/交易对配置：${triggered.slice(0, 4).join(', ')}`,
            detail: `新增或上架项：${triggered.join(', ')}`,
            actionUrl: 'https://four.meme',
          };
        });
        report('website:four:public_config', true);
      } catch {
        report('website:four:public_config', false);
      }
    })(),
    (async () => {
      const templates = await checkFourTemplatesSentinel(checkSnap, rawFetchFn);
      report('website:four:templates', templates !== null);
    })(),
  ]);
}
