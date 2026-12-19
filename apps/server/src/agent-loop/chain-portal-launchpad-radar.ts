/**
 * Reson V2.1 Wave 2 Source 3 — $0 Free Official Chain Ecosystem Portal Launchpad Diff Radar.
 * Directly monitors declarative official chain ecosystem portals (RISE, Starknet, extensible to
 * Elysium / Arc / X Layer / Robinhood), extracts launchpad listings via 0-Token JSON/HTML parsing,
 * diffs against `projects` + `LAUNCHPAD_WATCHLIST`, and inserts newly listed launchpads directly
 * into `observation` + `meme_launchpad` with strict per-source fault isolation.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  LAUNCHPAD_WATCHLIST,
  extractHandleString,
  redactSecrets,
} from '@reson/core';
import { sanitizeProjectWebsiteUrl } from '@reson/tools';
import {
  buildWatchlistExclusionSets,
  derivePlaceholderHandleFromDomain,
  extractOfficialXHandle,
  insertDiscoveredLaunchpadProject,
  isIgnoredOrInfraDomain,
  isWave2RadarEnvEnabled,
  loadExistingProjectSets,
  normalizeDomainFromRaw,
  type WatchlistRef,
} from './free-launchpad-discovery-shared.js';

export const CHAIN_PORTAL_RADAR_INTERVAL_MS = 60 * 60 * 1000;
const DEFAULT_PORTAL_TIMEOUT_MS = 12_000;
const MAX_PORTAL_BYTES = 512 * 1024;

export interface ChainPortalSource {
  id: string;
  chainSlug: string;
  chainLabel: string;
  url: string;
  enabled?: boolean;
}

export const CHAIN_PORTAL_SOURCES: ReadonlyArray<ChainPortalSource> = Object.freeze([
  { id: 'rise_portal', chainSlug: 'rise', chainLabel: 'RISE', url: 'https://portal.risechain.com/apps', enabled: true },
  { id: 'starknet_ecosystem', chainSlug: 'starknet', chainLabel: 'Starknet', url: 'https://www.starknet-ecosystem.com', enabled: true },
]);

export interface PortalAppEntry {
  name: string; description: string; category: string; tags: string[]; website: string; xHandle: string;
}

export interface ChainPortalLaunchpadRadarOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  sources?: ReadonlyArray<ChainPortalSource>;
  watchlist?: ReadonlyArray<WatchlistRef>;
  maxEnqueuesPerTick?: number;
  timeoutMs?: number;
}

export interface ChainPortalSourceResult {
  sourceId: string; chainSlug: string; ok: boolean;
  appsScanned: number; launchpadsMatched: number; discoveredProjects: string[]; error?: string;
}

export interface ChainPortalLaunchpadRadarSummary {
  skipped: boolean; skipReason: string; sourcesChecked: number; sourcesFailed: number;
  appsScanned: number; discoveredProjects: string[]; tasksEnqueued: number; filteredOut: number;
  sourceResults: ChainPortalSourceResult[]; errors: string[];
}

const PORTAL_LAUNCHPAD_INCLUDE_RE =
  /\b(?:launchpad|launch\s*pad|memepad|memecoin\s*launch(?:pad|er)?|meme\s*launch(?:pad|er)?|fair\s*launch|bonding\s*curve|token\s*launch(?:pad)?|launch\s*token|launch\s*meme)\b|发射台|发币|联合曲线|公平发射/i;

const PORTAL_NON_LAUNCHPAD_ONLY_RE =
  /\b(?:amm\s*dex|spot\s*dex|perp(?:etual)?\s*dex|bridge|wallet|lending|borrowing|block\s*explorer|rpc\s*provider|indexer|oracle|faucet|nft\s*marketplace|liquid\s*staking)\b/i;

let chainPortalInFlight = false;

export function resetChainPortalRadarStateForTest(): void {
  chainPortalInFlight = false;
}

export function isChainPortalLaunchpadRadarEnabled(
  env: Record<string, string | undefined>,
  sensorsEnabled: boolean,
): boolean {
  return isWave2RadarEnvEnabled(env, 'CHAIN_PORTAL_RADAR_ENABLED', sensorsEnabled);
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function asStringArray(val: unknown): string[] {
  if (Array.isArray(val)) return val.map((x) => asString(x)).filter(Boolean);
  if (typeof val === 'string' && val.trim()) {
    return val.split(/[,|]/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

function normalizeRawAppObject(obj: Record<string, unknown>): PortalAppEntry | null {
  const name = asString(obj.name || obj.title || obj.appName || obj.projectName);
  if (!name || name.length < 2) return null;
  const description = asString(obj.description || obj.shortDescription || obj.summary || obj.tagline || obj.bio);
  const category = asString(obj.category || obj.type || obj.sector || obj.primaryCategory);
  const tags = [
    ...asStringArray(obj.tags),
    ...asStringArray(obj.categories),
    ...asStringArray(obj.labels),
  ];

  const linksObj = (obj.links && typeof obj.links === 'object' ? obj.links : {}) as Record<string, unknown>;
  const socialsObj = (obj.socials && typeof obj.socials === 'object' ? obj.socials : {}) as Record<string, unknown>;
  const rawWebsite = asString(
    obj.website || obj.website_url || obj.websiteUrl || obj.url || obj.appUrl || obj.homepage || linksObj.website || linksObj.app,
  );
  const rawTwitter = asString(
    obj.twitter || obj.x || obj.x_handle || obj.xHandle || obj.twitterUrl || obj.xUrl || linksObj.twitter || linksObj.x || socialsObj.twitter || socialsObj.x,
  );

  const xHandle =
    extractOfficialXHandle(rawTwitter) ||
    extractOfficialXHandle(description) ||
    (rawTwitter && !rawTwitter.includes('://') ? (extractHandleString(rawTwitter) || '').toLowerCase() : '');

  return { name, description, category, tags, website: rawWebsite, xHandle };
}

function extractAppsFromJsonPayload(payload: unknown): PortalAppEntry[] {
  const results: PortalAppEntry[] = [];
  const visited = new Set<unknown>();

  const walk = (node: unknown, depth: number): void => {
    if (!node || typeof node !== 'object' || depth > 7 || visited.has(node)) return;
    visited.add(node);

    if (Array.isArray(node)) {
      for (const item of node) {
        if (item && typeof item === 'object' && !Array.isArray(item)) {
          const rec = item as Record<string, unknown>;
          const hasAppShape = Boolean(
            (rec.name || rec.title || rec.appName) &&
            (rec.website || rec.url || rec.homepage || rec.description || rec.category || rec.tags || rec.links || rec.twitter || rec.x),
          );
          if (hasAppShape) {
            const parsed = normalizeRawAppObject(rec);
            if (parsed) results.push(parsed);
          }
        }
        walk(item, depth + 1);
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    const priorityKeys = ['apps', 'projects', 'items', 'data', 'ecosystem', 'dapps', 'pageProps', 'props'];
    for (const k of priorityKeys) {
      if (k in rec) walk(rec[k], depth + 1);
    }
    for (const [k, v] of Object.entries(rec)) {
      if (!priorityKeys.includes(k) && v && typeof v === 'object') walk(v, depth + 1);
    }
  };

  walk(payload, 0);
  return results;
}

function stripTags(s: string): string {
  return s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function extractPortalAppsFromResponse(rawText: string, contentType = ''): PortalAppEntry[] {
  const trimmed = String(rawText || '').slice(0, MAX_PORTAL_BYTES).trim();
  if (!trimmed) return [];

  if (contentType.includes('application/json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      return extractAppsFromJsonPayload(JSON.parse(trimmed));
    } catch {
      return [];
    }
  }

  // Try Next.js __NEXT_DATA__ embedded JSON first
  const nextDataMatch = trimmed.match(/<script[^>]+id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i);
  if (nextDataMatch?.[1]) {
    try {
      const fromNext = extractAppsFromJsonPayload(JSON.parse(nextDataMatch[1]));
      if (fromNext.length > 0) return fromNext;
    } catch { /* fall through to HTML card extraction */ }
  }

  // Lightweight HTML card / article / section extraction
  const apps: PortalAppEntry[] = [];
  const blockRe = /<(?:article|li|div)[^>]*>([\s\S]{30,1500}?)<\/(?:article|li|div)>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(trimmed)) !== null) {
    const block = m[1] || '';
    const heading = block.match(/<h[1-4][^>]*>([\s\S]{2,120}?)<\/h[1-4]>/i);
    if (!heading?.[1]) continue;
    const name = stripTags(heading[1]);
    if (!name || name.length < 2 || name.length > 60) continue;

    const text = stripTags(block);
    const xHandle = extractOfficialXHandle(block);
    const hrefs = Array.from(block.matchAll(/href=["'](https?:\/\/[^"']+)["']/gi)).map((x) => x[1] || '');
    const website = hrefs.find((u) => {
      const d = normalizeDomainFromRaw(u);
      return Boolean(d && !isIgnoredOrInfraDomain(d));
    }) || '';

    apps.push({ name, description: text.slice(0, 260), category: '', tags: [], website, xHandle });
  }
  return apps;
}

export function isPortalEntryLaunchpad(entry: PortalAppEntry): boolean {
  const catAndTags = [entry.category, ...entry.tags].filter(Boolean).join(' ');
  const full = [entry.name, catAndTags, entry.description].filter(Boolean).join(' ');
  if (!PORTAL_LAUNCHPAD_INCLUDE_RE.test(full)) return false;
  if (PORTAL_NON_LAUNCHPAD_ONLY_RE.test(catAndTags) && !PORTAL_LAUNCHPAD_INCLUDE_RE.test(catAndTags)) {
    return false;
  }
  return true;
}

export async function runChainPortalLaunchpadRadarOnce(
  opts: ChainPortalLaunchpadRadarOptions,
): Promise<ChainPortalLaunchpadRadarSummary> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();

  const summary: ChainPortalLaunchpadRadarSummary = {
    skipped: false, skipReason: '', sourcesChecked: 0, sourcesFailed: 0,
    appsScanned: 0, discoveredProjects: [], tasksEnqueued: 0, filteredOut: 0,
    sourceResults: [], errors: [],
  };

  if (String(env.CHAIN_PORTAL_RADAR_ENABLED ?? '').trim() === '0') {
    summary.skipped = true;
    summary.skipReason = 'disabled_by_env';
    return summary;
  }
  if (chainPortalInFlight) {
    summary.skipped = true;
    summary.skipReason = 'reentry_locked';
    return summary;
  }

  chainPortalInFlight = true;
  try {
    const sources = (opts.sources ?? CHAIN_PORTAL_SOURCES).filter((s) => s.enabled !== false);
    const timeoutMs = Math.max(2_000, Math.min(20_000, opts.timeoutMs ?? DEFAULT_PORTAL_TIMEOUT_MS));
    const maxEnqueues = Math.max(1, Math.min(10, opts.maxEnqueuesPerTick ?? 4));
    const existing = loadExistingProjectSets(opts.intelDb);
    const watchlistSets = buildWatchlistExclusionSets(opts.watchlist ?? LAUNCHPAD_WATCHLIST);

    for (const source of sources) {
      summary.sourcesChecked += 1;
      const srcRes: ChainPortalSourceResult = {
        sourceId: source.id, chainSlug: source.chainSlug, ok: true,
        appsScanned: 0, launchpadsMatched: 0, discoveredProjects: [],
      };

      try {
        const res = await fetchFn(source.url, {
          method: 'GET',
          headers: {
            Accept: 'application/json, text/html;q=0.9, */*;q=0.5',
            'User-Agent': 'Reson-Portal-Radar/2.1',
          },
          signal: AbortSignal.timeout(timeoutMs),
        });
        if (!res.ok) {
          throw new Error(`HTTP_${res.status}`);
        }
        const contentType = String(res.headers?.get?.('content-type') || '').toLowerCase();
        const bodyText = await res.text();
        const apps = extractPortalAppsFromResponse(bodyText, contentType);
        srcRes.appsScanned = apps.length;
        summary.appsScanned += apps.length;

        const seenInSource = new Set<string>();
        for (const app of apps) {
          if (!isPortalEntryLaunchpad(app)) {
            summary.filteredOut += 1;
            continue;
          }
          srcRes.launchpadsMatched += 1;

          const cleanSite = sanitizeProjectWebsiteUrl(app.website);
          const rootDomain = normalizeDomainFromRaw(cleanSite);
          const nameKey = app.name.toLowerCase().replace(/[^a-z0-9]/g, '');
          const handle =
            app.xHandle ||
            (rootDomain ? derivePlaceholderHandleFromDomain(rootDomain) : '') ||
            (nameKey.length >= 3 ? nameKey.slice(0, 24) : '');

          if (!handle || seenInSource.has(handle)) {
            summary.filteredOut += 1;
            continue;
          }
          seenInSource.add(handle);

          if (
            existing.handles.has(handle) ||
            watchlistSets.handles.has(handle) ||
            (rootDomain && (existing.domains.has(rootDomain) || watchlistSets.domains.has(rootDomain))) ||
            (nameKey.length >= 3 && watchlistSets.names.has(nameKey))
          ) {
            summary.filteredOut += 1;
            continue;
          }

          const write = insertDiscoveredLaunchpadProject(opts.intelDb, {
            handle,
            displayName: app.name,
            websiteUrl: cleanSite,
            canonicalRootDomain: rootDomain,
            chainSlug: source.chainSlug,
            chainLabel: source.chainLabel,
            oneLinerZh: `${app.name} 经 ${source.chainLabel} 官方生态目录（${source.id}）差集发现为新 Meme/代币发射台${app.description ? `：${app.description.slice(0, 160)}` : ''}。`,
            oneLinerEn: `${app.name} discovered on ${source.chainLabel} official ecosystem portal as a new launchpad.${app.description ? ` ${app.description.slice(0, 160)}` : ''}`,
            firstDiscoverer: 'chain_portal_radar',
            rawSourceType: 'chain_portal_radar',
            rawExternalId: `portal:${source.id}:${handle}`,
            rawPayload: {
              source_id: source.id,
              source_url: source.url,
              chain_slug: source.chainSlug,
              name: app.name,
              category: app.category,
              tags: app.tags,
              website: cleanSite,
              x_handle: handle,
            },
            taskType: 'chain_portal_launchpad_discovery',
            taskPriority: 76,
            enqueueAnalystTask: summary.tasksEnqueued < maxEnqueues,
            nowIso,
          });

          if (write.projectInserted) {
            existing.handles.add(handle);
            if (rootDomain) existing.domains.add(rootDomain);
            srcRes.discoveredProjects.push(handle);
            summary.discoveredProjects.push(handle);
            if (write.taskEnqueued) summary.tasksEnqueued += 1;
          } else {
            summary.filteredOut += 1;
          }
        }
      } catch (err) {
        srcRes.ok = false;
        const msg = redactSecrets(`${source.id}:${String((err as Error)?.message || err)}`).slice(0, 120);
        srcRes.error = msg;
        summary.sourcesFailed += 1;
        summary.errors.push(msg);
      }

      summary.sourceResults.push(srcRes);
    }
  } finally {
    chainPortalInFlight = false;
  }

  return summary;
}
