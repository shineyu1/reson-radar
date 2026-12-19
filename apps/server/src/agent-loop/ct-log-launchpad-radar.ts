/**
 * Reson V2.1 Wave 2 Source 1 — $0 Free SSL Certificate Transparency (CT Log) Launchpad Radar.
 * Queries public `crt.sh` JSON feeds for freshly issued `.fun` / `*pad.*` / `*launch*.fun` certs,
 * performs 0-Token root-domain dedup + lightweight homepage HTML semantic purification (<=32KB),
 * extracts official X handles, and inserts verified new launchpads directly into `observation` + `meme_launchpad`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { LAUNCHPAD_WATCHLIST, redactSecrets } from '@reson/core';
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

export const CT_LOG_LAUNCHPAD_RADAR_INTERVAL_MS = 30 * 60 * 1000;
export const DEFAULT_CT_LOG_PATTERNS: readonly string[] = Object.freeze([
  '%pad.fun', '%launch%.fun', '%meme%.fun', '%pad.app', '%pad.xyz', '%launch%.xyz',
]);

const MAX_HTML_BYTES = 32 * 1024;
const DEFAULT_CRT_TIMEOUT_MS = 12_000;
const DEFAULT_PROBE_TIMEOUT_MS = 4_500;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;

const LAUNCHPAD_HTML_SEMANTIC_RE =
  /\b(?:launchpad|launch\s*pad|bonding\s*curve|custom\s+bonding\s+curve|programmable\s+liquidity|token\s+launch(?:es)?|deploy\s+(?:a\s+)?token|fair\s*launch|meme(?:coin)?\s*launch(?:pad|er)?|create\s+(?:a\s+|your\s+)?token|launch\s+(?:a\s+|your\s+)?token|memepad|ekubo|uniswap\s*v4)\b|发射台|发币|联合曲线|公平发射/i;
const HIGH_SIGNAL_DOMAIN_RE = /(?:pad|launch|meme|pump|mint)/i;

const PARKED_OR_BAD_HTML_RE =
  /\b(?:domain\s+(?:is\s+)?(?:for\s+sale|parked|expired|available)|buy\s+this\s+domain|parked\s+domain|this\s+domain\s+may\s+be\s+for\s+sale|sedoparking|hugedomains|afternic|dan\.com|godaddy\s+parking|cloudflare\s+error|error\s+52[0-6]|502\s+bad\s+gateway|503\s+service\s+unavailable|404\s+not\s+found|online\s+casino|sportsbook|slot\s+machine|gambling|betting\s+site|porn(?:ography)?|xxx\s+videos?|adult\s+only|escort\s+service)\b/i;

const NON_LAUNCHPAD_VERTICAL_RE =
  /\b(?:ico\s+launchpad|ido\s+launchpad|ieo\s+launchpad|nft\s+launchpad|presale\s+crowdfunding|casino|gambling)\b/i;

export interface CrtShEntry {
  common_name?: string;
  name_value?: string;
  entry_timestamp?: string;
  not_before?: string;
}

export interface CtLogLaunchpadRadarOptions {
  intelDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  patterns?: readonly string[];
  maxCertAgeHours?: number;
  maxProbesPerTick?: number;
  maxEnqueuesPerTick?: number;
  crtTimeoutMs?: number;
  probeTimeoutMs?: number;
  watchlist?: ReadonlyArray<WatchlistRef>;
}

export interface CtLogLaunchpadRadarSummary {
  skipped: boolean;
  skipReason: string;
  patternsQueried: number;
  certsScanned: number;
  candidateDomains: number;
  domainsProbed: number;
  discoveredProjects: string[];
  tasksEnqueued: number;
  filteredOut: number;
  rateLimited: boolean;
  errors: string[];
}

interface HomepageProbeResult {
  ok: boolean;
  title: string;
  description: string;
  xHandle: string;
  matchedLaunchpad: boolean;
  rejectReason: string;
}

let ctLogInFlight = false;
let ctLogCooldownUntilMs = 0;

export function resetCtLogRadarStateForTest(): void {
  ctLogInFlight = false;
  ctLogCooldownUntilMs = 0;
}

export function isCtLogLaunchpadRadarEnabled(
  env: Record<string, string | undefined>,
  sensorsEnabled: boolean,
): boolean {
  return isWave2RadarEnvEnabled(env, 'CT_LOG_LAUNCHPAD_RADAR_ENABLED', sensorsEnabled);
}

function resolvePatterns(
  explicit: readonly string[] | undefined,
  env: Record<string, string | undefined>,
): string[] {
  if (Array.isArray(explicit) && explicit.length > 0) {
    return explicit.map((p) => String(p || '').trim()).filter(Boolean);
  }
  const raw = String(env.CT_LOG_LAUNCHPAD_PATTERNS || '').trim();
  if (raw) {
    const parsed = raw.split(',').map((s) => s.trim()).filter(Boolean);
    if (parsed.length > 0) return parsed;
  }
  return [...DEFAULT_CT_LOG_PATTERNS];
}

function parseCertTimestampMs(entry: CrtShEntry): number {
  const candidates = [entry.entry_timestamp, entry.not_before];
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const normalized = s.includes('T') ? (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : `${s}Z`) : `${s.replace(' ', 'T')}Z`;
    const ts = Date.parse(normalized);
    if (Number.isFinite(ts)) return ts;
  }
  return NaN;
}

function extractDomainsFromCertEntry(entry: CrtShEntry): string[] {
  const rawList: string[] = [];
  if (entry.common_name) rawList.push(String(entry.common_name));
  if (entry.name_value) rawList.push(...String(entry.name_value).split(/[\r\n,\s]+/));
  const out = new Set<string>();
  for (const raw of rawList) {
    const root = normalizeDomainFromRaw(raw);
    if (root && !isIgnoredOrInfraDomain(root)) out.add(root);
  }
  return Array.from(out);
}

async function readBoundedText(res: Response, maxBytes: number): Promise<string> {
  if (!res.body || typeof res.body.getReader !== 'function') {
    return (await res.text()).slice(0, maxBytes);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < maxBytes) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      const remaining = maxBytes - total;
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
      total += Math.min(value.byteLength, remaining);
      if (total >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder('utf-8', { fatal: false }).decode(Buffer.concat(chunks));
}

function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractMetaContent(html: string, attrName: 'name' | 'property', key: string): string {
  const re1 = new RegExp(`<meta[^>]+${attrName}=["']${key}["'][^>]+content=["']([^"']{1,400})["']`, 'i');
  const re2 = new RegExp(`<meta[^>]+content=["']([^"']{1,400})["'][^>]+${attrName}=["']${key}["']`, 'i');
  const m = html.match(re1) || html.match(re2);
  return m?.[1] ? decodeHtmlEntities(m[1]) : '';
}

export function analyzeLaunchpadHtml(html: string, domain: string): HomepageProbeResult {
  const rawHtml = String(html || '').slice(0, MAX_HTML_BYTES);
  if (!rawHtml.trim()) {
    return { ok: false, title: '', description: '', xHandle: '', matchedLaunchpad: false, rejectReason: 'empty_html' };
  }
  const titleMatch = rawHtml.match(/<title[^>]*>([\s\S]{1,240}?)<\/title>/i);
  const title = titleMatch?.[1] ? decodeHtmlEntities(titleMatch[1]) : '';
  const metaDesc = extractMetaContent(rawHtml, 'name', 'description');
  const ogTitle = extractMetaContent(rawHtml, 'property', 'og:title');
  const ogDesc = extractMetaContent(rawHtml, 'property', 'og:description');
  const visibleBody = decodeHtmlEntities(
    rawHtml
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  ).slice(0, 2000);

  const semanticBlob = [title, ogTitle, metaDesc, ogDesc, visibleBody].filter(Boolean).join(' | ');
  if (PARKED_OR_BAD_HTML_RE.test(semanticBlob)) {
    return { ok: true, title: title || ogTitle, description: metaDesc || ogDesc, xHandle: '', matchedLaunchpad: false, rejectReason: 'parked_or_bad_page' };
  }
  if (NON_LAUNCHPAD_VERTICAL_RE.test(semanticBlob) && !/\b(?:bonding\s*curve|meme(?:coin)?\s*launch(?:pad)?|fair\s*launch)\b/i.test(semanticBlob)) {
    return { ok: true, title: title || ogTitle, description: metaDesc || ogDesc, xHandle: '', matchedLaunchpad: false, rejectReason: 'non_meme_vertical' };
  }
  if (!LAUNCHPAD_HTML_SEMANTIC_RE.test(semanticBlob)) {
    return { ok: true, title: title || ogTitle, description: metaDesc || ogDesc, xHandle: '', matchedLaunchpad: false, rejectReason: 'no_launchpad_semantics' };
  }

  const xHandle = extractOfficialXHandle(rawHtml) || derivePlaceholderHandleFromDomain(domain);
  return {
    ok: true,
    title: title || ogTitle || domain,
    description: (metaDesc || ogDesc || visibleBody.slice(0, 220)).trim(),
    xHandle,
    matchedLaunchpad: true,
    rejectReason: '',
  };
}

async function probeHomepageForLaunchpad(
  domain: string,
  fetchFn: typeof globalThis.fetch,
  timeoutMs: number,
): Promise<HomepageProbeResult> {
  try {
    const res = await fetchFn(`https://${domain}`, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5',
        'User-Agent': 'Reson-CTLog-Radar/1.0',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      return { ok: false, title: '', description: '', xHandle: '', matchedLaunchpad: false, rejectReason: `HTTP_${res.status}` };
    }
    const html = await readBoundedText(res, MAX_HTML_BYTES);
    return analyzeLaunchpadHtml(html, domain);
  } catch (err) {
    return {
      ok: false,
      title: '',
      description: '',
      xHandle: '',
      matchedLaunchpad: false,
      rejectReason: redactSecrets(String((err as Error)?.message || err)).slice(0, 80),
    };
  }
}

export async function runCtLogLaunchpadRadarOnce(
  opts: CtLogLaunchpadRadarOptions,
): Promise<CtLogLaunchpadRadarSummary> {
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? (() => Date.now()))();
  const nowIso = new Date(nowMs).toISOString();

  const summary: CtLogLaunchpadRadarSummary = {
    skipped: false, skipReason: '', patternsQueried: 0, certsScanned: 0,
    candidateDomains: 0, domainsProbed: 0, discoveredProjects: [],
    tasksEnqueued: 0, filteredOut: 0, rateLimited: false, errors: [],
  };

  if (String(env.CT_LOG_LAUNCHPAD_RADAR_ENABLED ?? '').trim() === '0') {
    summary.skipped = true;
    summary.skipReason = 'disabled_by_env';
    return summary;
  }
  if (ctLogInFlight) {
    summary.skipped = true;
    summary.skipReason = 'reentry_locked';
    return summary;
  }
  if (nowMs < ctLogCooldownUntilMs) {
    summary.skipped = true;
    summary.skipReason = 'rate_limit_cooldown';
    summary.rateLimited = true;
    return summary;
  }

  ctLogInFlight = true;
  try {
    const maxCertAgeMs = Math.max(12, Math.min(168, opts.maxCertAgeHours ?? 72)) * 3_600_000;
    const maxProbes = Math.max(1, Math.min(20, opts.maxProbesPerTick ?? 8));
    const maxEnqueues = Math.max(1, Math.min(10, opts.maxEnqueuesPerTick ?? 3));
    const crtTimeoutMs = Math.max(2_000, Math.min(20_000, opts.crtTimeoutMs ?? DEFAULT_CRT_TIMEOUT_MS));
    const probeTimeoutMs = Math.max(1_000, Math.min(10_000, opts.probeTimeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS));
    const patterns = resolvePatterns(opts.patterns, env);

    const existing = loadExistingProjectSets(opts.intelDb);
    const watchlistSets = buildWatchlistExclusionSets(opts.watchlist ?? LAUNCHPAD_WATCHLIST);
    const candidateDomains = new Set<string>();
    let serverErrors = 0;

    for (const pattern of patterns) {
      summary.patternsQueried += 1;
      const url = `https://crt.sh/?q=${encodeURIComponent(pattern)}&output=json`;
      try {
        const res = await fetchFn(url, {
          method: 'GET',
          headers: { Accept: 'application/json', 'User-Agent': 'Reson-CTLog-Radar/1.0' },
          signal: AbortSignal.timeout(crtTimeoutMs),
        });
        if (res.status === 429) {
          summary.rateLimited = true;
          summary.errors.push(`crt:429:${pattern}`);
          ctLogCooldownUntilMs = nowMs + DEFAULT_COOLDOWN_MS;
          break;
        }
        if (res.status >= 500) {
          serverErrors += 1;
          summary.errors.push(`crt:${res.status}:${pattern}`);
          continue;
        }
        if (!res.ok) continue;

        const payload = (await res.json().catch(() => [])) as unknown;
        if (!Array.isArray(payload)) continue;

        for (const rawEntry of payload) {
          if (!rawEntry || typeof rawEntry !== 'object') continue;
          const entry = rawEntry as CrtShEntry;
          summary.certsScanned += 1;
          const certTs = parseCertTimestampMs(entry);
          if (Number.isFinite(certTs) && nowMs - certTs > maxCertAgeMs) { summary.filteredOut += 1; continue; }
          for (const dom of extractDomainsFromCertEntry(entry)) {
            if (existing.domains.has(dom) || watchlistSets.domains.has(dom)) { summary.filteredOut += 1; continue; }
            candidateDomains.add(dom);
          }
        }
      } catch (err) {
        summary.errors.push(redactSecrets(`crt:${pattern}:${String((err as Error)?.message || err)}`).slice(0, 120));
      }
    }
    if (summary.patternsQueried > 0 && serverErrors === summary.patternsQueried) {
      summary.rateLimited = true;
      ctLogCooldownUntilMs = nowMs + DEFAULT_COOLDOWN_MS;
    }

    const toProbe = Array.from(candidateDomains)
      .sort((a, b) => (HIGH_SIGNAL_DOMAIN_RE.test(b) ? 1 : 0) - (HIGH_SIGNAL_DOMAIN_RE.test(a) ? 1 : 0))
      .slice(0, maxProbes);
    summary.candidateDomains = candidateDomains.size;

    for (const domain of toProbe) {
      summary.domainsProbed += 1;
      const probe = await probeHomepageForLaunchpad(domain, fetchFn, probeTimeoutMs);
      if (!probe.matchedLaunchpad || !probe.xHandle) {
        summary.filteredOut += 1;
        continue;
      }
      if (existing.handles.has(probe.xHandle) || watchlistSets.handles.has(probe.xHandle)) {
        summary.filteredOut += 1;
        continue;
      }

      const displayName = (probe.title || domain).replace(/\s*[-|–—].*$/, '').trim().slice(0, 60) || domain;
      const descSnippet = probe.description.slice(0, 180);
      const write = insertDiscoveredLaunchpadProject(opts.intelDb, {
        handle: probe.xHandle,
        displayName,
        websiteUrl: `https://${domain}`,
        canonicalRootDomain: domain,
        oneLinerZh: `${displayName}（${domain}）经 SSL 证书透明日志抢跑发现，首页命中 Meme 发射台/联合曲线语义${descSnippet ? `：${descSnippet}` : ''}。`,
        oneLinerEn: `${displayName} (${domain}) discovered via SSL CT Log radar as a nascent meme/token launchpad.${descSnippet ? ` ${descSnippet}` : ''}`,
        firstDiscoverer: 'ct_log_radar',
        rawSourceType: 'ct_log_radar',
        rawExternalId: `ct:${domain}`,
        rawPayload: { domain, title: probe.title, description: descSnippet, x_handle: probe.xHandle },
        taskType: 'ct_log_launchpad_discovery',
        taskPriority: 74,
        enqueueAnalystTask: summary.tasksEnqueued < maxEnqueues,
        nowIso,
      });

      if (write.projectInserted) {
        existing.domains.add(domain);
        existing.handles.add(probe.xHandle);
        summary.discoveredProjects.push(probe.xHandle);
        if (write.taskEnqueued) summary.tasksEnqueued += 1;
      } else {
        summary.filteredOut += 1;
      }
    }
  } finally {
    ctLogInFlight = false;
  }

  return summary;
}
