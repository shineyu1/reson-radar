/**
 * Unified Extensible Head-Launchpad Structural Probes & 0-Token Structural Diff.
 * Strictly ignores dynamic counters, prices, volumes, and timestamps.
 * First baseline capture is always silent (never false-alerts on historical entries).
 */

import crypto from 'node:crypto';
import type { LaunchpadProbeConfig, LaunchpadProbeKind } from '@reson/core';
import type { LaunchpadSourceChannel } from './launchpad-db.js';

export interface ProbeStructuralItem {
  key: string;
  label: string;
  status?: string;
  url?: string;
  detail?: string;
}

export interface LaunchpadHeadProbeResult {
  ok: boolean;
  unsupported?: boolean;
  httpStatus?: number;
  probeKey: string;
  snapshotHash: string;
  items: ProbeStructuralItem[];
  error?: string;
}

export interface ProbeStructuralChange {
  changeKind: 'added' | 'unlocked';
  item: ProbeStructuralItem;
  prevStatus?: string;
  nextStatus?: string;
}

export interface ProbeDiffResult {
  isBaseline: boolean;
  changes: ProbeStructuralChange[];
}

export interface StoredProbeSnapshot {
  hash: string;
  items: ProbeStructuralItem[];
  last_checked_at: string;
  status: 'ok' | 'degraded' | 'unsupported';
  last_error: string;
}

const LOCKED_STATUSES = new Set(['PAUSED', 'DISABLED', 'INACTIVE', 'DRAFT', 'COMING_SOON', 'HIDDEN', 'PENDING']);
const UNLOCKED_STATUSES = new Set(['PUBLISHED', 'ENABLED', 'ACTIVE', 'LIVE', 'OPEN', 'ONLINE']);
const IGNORED_CONFIG_KEY_RE = /(timestamp|updated_at|created_at|time|nonce|price|count|volume|tvl|gas|fee_wei|block|height|balance|supply|rate|usd|bnb_price|sol_price)/i;
const PURE_NUMERIC_OR_SERIAL_RE = /^(?:#?\d+(?:[._-]\d+)*|(?:id|item|row|idx|index|seq|num|tpl|template)[_-]?\d+)$/i;
const PURE_HEX_OR_UUID_RE = /^(?:(?:0x)?[a-f0-9]{6,}|[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i;

export function isMeaningfulProbeModeLabel(raw: unknown): boolean {
  const s = String(raw ?? '').trim();
  if (s.length < 2 || s.length > 64) return false;
  if (PURE_NUMERIC_OR_SERIAL_RE.test(s)) return false;
  if (PURE_HEX_OR_UUID_RE.test(s)) return false;
  return /[A-Za-z\u4e00-\u9fa5]/.test(s);
}

function isTokenOrQuoteListRow(obj: Record<string, unknown>): boolean {
  const hasTokenMeta =
    obj.tokenAddress !== undefined ||
    obj.contractAddress !== undefined ||
    obj.symbol !== undefined ||
    obj.raisedAmount !== undefined ||
    obj.saleRate !== undefined ||
    obj.decimals !== undefined;
  const hasExplicitModeField =
    obj.modeName !== undefined ||
    obj.templateName !== undefined ||
    obj.templateCode !== undefined ||
    obj.featureName !== undefined ||
    obj.launchMode !== undefined;
  return hasTokenMeta && !hasExplicitModeField;
}

export function mapProbeKindToSourceChannel(kind: LaunchpadProbeKind): LaunchpadSourceChannel {
  if (kind === 'github_releases') return 'github';
  if (kind === 'sitemap_xml' || kind === 'llms_txt') return 'site_diff';
  return 'api_probe';
}

export function computeProbeSnapshotHash(items: ProbeStructuralItem[]): string {
  const canonical = [...items]
    .map((it) => `${it.key}|${(it.status || '').toUpperCase()}`)
    .sort()
    .join('\n');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

export function diffProbeSnapshot(
  prevItems: ProbeStructuralItem[] | null,
  nextItems: ProbeStructuralItem[],
): ProbeDiffResult {
  if (prevItems === null) {
    return { isBaseline: true, changes: [] };
  }

  const prevMap = new Map<string, ProbeStructuralItem>();
  for (const item of prevItems) {
    prevMap.set(item.key, item);
  }

  const changes: ProbeStructuralChange[] = [];
  for (const next of nextItems) {
    const prev = prevMap.get(next.key);
    if (!prev) {
      changes.push({ changeKind: 'added', item: next, nextStatus: next.status });
      continue;
    }
    const prevStatus = String(prev.status || '').trim().toUpperCase();
    const nextStatus = String(next.status || '').trim().toUpperCase();
    if (prevStatus && nextStatus && prevStatus !== nextStatus) {
      if (LOCKED_STATUSES.has(prevStatus) && UNLOCKED_STATUSES.has(nextStatus)) {
        changes.push({
          changeKind: 'unlocked',
          item: next,
          prevStatus,
          nextStatus,
        });
      }
    }
  }

  return { isBaseline: false, changes };
}

function normalizeStatus(raw: unknown): string | undefined {
  if (typeof raw === 'boolean') return raw ? 'ENABLED' : 'DISABLED';
  const str = String(raw ?? '').trim().toUpperCase();
  return str || undefined;
}

function dedupeItems(items: ProbeStructuralItem[]): ProbeStructuralItem[] {
  const map = new Map<string, ProbeStructuralItem>();
  for (const it of items) {
    if (!it.key) continue;
    map.set(it.key, it);
  }
  return [...map.values()].sort((a, b) => a.key.localeCompare(b.key));
}

function parseFlapAppsPayload(payload: unknown): ProbeStructuralItem[] {
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray((payload as Record<string, unknown>)?.apps)
      ? ((payload as Record<string, unknown>).apps as unknown[])
      : Array.isArray((payload as Record<string, unknown>)?.data)
        ? ((payload as Record<string, unknown>).data as unknown[])
        : [];

  const items: ProbeStructuralItem[] = [];
  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const slug = String(obj.slug ?? obj.id ?? obj.app_slug ?? obj.name ?? '').trim().toLowerCase();
    if (!slug) continue;
    const label = String(obj.title ?? obj.name ?? obj.slug ?? slug).trim();
    const status = normalizeStatus(obj.status ?? (obj.enabled !== undefined ? obj.enabled : 'PUBLISHED'));
    const url = String(obj.url ?? obj.app_url ?? `https://flap.sh/apps/${slug}`).trim();
    items.push({ key: `flap_app:${slug}`, label, status, url });
  }
  return dedupeItems(items);
}

function parseFourTemplatesPayload(payload: unknown): ProbeStructuralItem[] {
  const data = (payload as Record<string, unknown>)?.data;
  const rawList = Array.isArray(payload)
    ? payload
    : Array.isArray(data)
      ? data
      : Array.isArray((data as Record<string, unknown>)?.list)
        ? ((data as Record<string, unknown>).list as unknown[])
        : Array.isArray((data as Record<string, unknown>)?.records)
          ? ((data as Record<string, unknown>).records as unknown[])
          : [];

  const items: ProbeStructuralItem[] = [];
  for (const row of rawList) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    if (isTokenOrQuoteListRow(obj)) continue;
    const label = String(obj.templateName ?? obj.modeName ?? obj.name ?? obj.title ?? obj.code ?? obj.templateCode ?? '').trim();
    if (!isMeaningfulProbeModeLabel(label)) continue;
    const id = String(obj.code ?? obj.templateCode ?? obj.id ?? label).trim().toLowerCase();
    if (!id) continue;
    const status = normalizeStatus(obj.status ?? obj.state ?? (obj.enabled !== undefined ? obj.enabled : 'PUBLISHED'));
    items.push({ key: `four_tpl:${id}`, label, status, url: 'https://four.meme' });
  }
  return dedupeItems(items);
}

function parseConfigModesPayload(payload: unknown, prefix: string, baseUrl: string): ProbeStructuralItem[] {
  const root = (payload as Record<string, unknown>)?.data ?? payload;
  if (!root || typeof root !== 'object') return [];
  const items: ProbeStructuralItem[] = [];

  if (Array.isArray(root)) {
    for (const entry of root) {
      if (typeof entry === 'string') {
        if (!isMeaningfulProbeModeLabel(entry)) continue;
        const label = entry.trim();
        items.push({ key: `${prefix}:${label.toLowerCase()}`, label, status: 'ENABLED', url: baseUrl });
      } else if (entry && typeof entry === 'object') {
        const obj = entry as Record<string, unknown>;
        if (isTokenOrQuoteListRow(obj)) continue;
        const label = String(obj.modeName ?? obj.templateName ?? obj.featureName ?? obj.name ?? obj.label ?? obj.title ?? '').trim();
        if (!isMeaningfulProbeModeLabel(label)) continue;
        const slug = String(obj.code ?? obj.key ?? obj.id ?? label).trim().toLowerCase();
        const status = normalizeStatus(obj.status ?? (obj.enabled !== undefined ? obj.enabled : 'ENABLED'));
        items.push({ key: `${prefix}:${slug}`, label, status, url: baseUrl });
      }
    }
    return dedupeItems(items);
  }

  const rootObj = root as Record<string, unknown>;
  const modeLists = [rootObj.modes, rootObj.launchModes, rootObj.templates, rootObj.features, rootObj.types];
  for (const list of modeLists) {
    if (Array.isArray(list)) {
      for (const entry of list) {
        if (typeof entry === 'string' && isMeaningfulProbeModeLabel(entry)) {
          const slug = entry.trim().toLowerCase();
          items.push({ key: `${prefix}:${slug}`, label: entry.trim(), status: 'ENABLED', url: baseUrl });
        } else if (entry && typeof entry === 'object') {
          const obj = entry as Record<string, unknown>;
          if (isTokenOrQuoteListRow(obj)) continue;
          const label = String(obj.modeName ?? obj.templateName ?? obj.name ?? obj.label ?? obj.title ?? obj.code ?? obj.key ?? '').trim();
          if (!isMeaningfulProbeModeLabel(label)) continue;
          const slug = String(obj.code ?? obj.id ?? obj.key ?? label).trim().toLowerCase();
          const status = normalizeStatus(obj.status ?? (obj.enabled !== undefined ? obj.enabled : 'ENABLED'));
          items.push({ key: `${prefix}:${slug}`, label, status, url: baseUrl });
        }
      }
    } else if (list && typeof list === 'object' && !Array.isArray(list)) {
      for (const [k, v] of Object.entries(list as Record<string, unknown>)) {
        if (IGNORED_CONFIG_KEY_RE.test(k) || !isMeaningfulProbeModeLabel(k)) continue;
        const status = typeof v === 'boolean'
          ? (v ? 'ENABLED' : 'DISABLED')
          : typeof v === 'object' && v !== null
            ? normalizeStatus((v as Record<string, unknown>).status ?? (v as Record<string, unknown>).enabled ?? 'ENABLED')
            : 'ENABLED';
        items.push({ key: `${prefix}:${k.toLowerCase()}`, label: k, status, url: baseUrl });
      }
    }
  }

  if (items.length === 0) {
    for (const [k, v] of Object.entries(rootObj)) {
      if (IGNORED_CONFIG_KEY_RE.test(k) || !isMeaningfulProbeModeLabel(k)) continue;
      if (typeof v === 'number' || typeof v === 'string') continue;
      const status = typeof v === 'boolean' ? (v ? 'ENABLED' : 'DISABLED') : 'ENABLED';
      items.push({ key: `${prefix}:${k.toLowerCase()}`, label: k, status, url: baseUrl });
    }
  }

  return dedupeItems(items);
}

function parseLlmsTxt(text: string, baseUrl: string): ProbeStructuralItem[] {
  const items: ProbeStructuralItem[] = [];
  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const linkMatch = line.match(/\[([^\]]{2,64})\]\((https?:\/\/[^)\s]+)\)/);
    if (linkMatch) {
      const label = linkMatch[1].trim();
      const url = linkMatch[2].trim();
      const key = `llms:${label.toLowerCase().replace(/[^a-z0-9]+/g, '_')}`;
      items.push({ key, label, status: 'PUBLISHED', url });
      continue;
    }
    const headingMatch = line.match(/^#{1,3}\s+([A-Za-z0-9\u4e00-\u9fa5][A-Za-z0-9\u4e00-\u9fa5 ._-]{2,48})$/);
    if (headingMatch) {
      const label = headingMatch[1].trim();
      const key = `llms_h:${label.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '_')}`;
      items.push({ key, label, status: 'PUBLISHED', url: baseUrl });
    }
  }
  return dedupeItems(items);
}

function parseSitemapXml(xml: string): ProbeStructuralItem[] {
  const items: ProbeStructuralItem[] = [];
  const locRe = /<loc>\s*([^<\s]+)\s*<\/loc>/gi;
  let m: RegExpExecArray | null;
  while ((m = locRe.exec(xml)) !== null) {
    const rawUrl = m[1].trim();
    try {
      const u = new URL(rawUrl);
      const cleanPath = u.pathname.replace(/\/+$/, '') || '/';
      if (cleanPath === '/' || /^\/(token|coin|tx|address|profile)\//i.test(cleanPath)) continue;
      items.push({
        key: `path:${cleanPath.toLowerCase()}`,
        label: cleanPath,
        status: 'PUBLISHED',
        url: rawUrl,
      });
    } catch {
      // skip invalid url
    }
  }
  return dedupeItems(items);
}

function parseGithubItems(payload: unknown): ProbeStructuralItem[] {
  if (!Array.isArray(payload)) return [];
  const items: ProbeStructuralItem[] = [];
  for (const row of payload.slice(0, 20)) {
    if (!row || typeof row !== 'object') continue;
    const obj = row as Record<string, unknown>;
    const keyPart = String(obj.tag_name ?? obj.name ?? obj.id ?? '').trim();
    if (!keyPart) continue;
    const label = String(obj.name ?? obj.tag_name ?? keyPart).trim();
    const url = String(obj.html_url ?? '').trim();
    items.push({ key: `gh:${keyPart.toLowerCase()}`, label, status: 'PUBLISHED', url });
  }
  return dedupeItems(items);
}

export async function executeLaunchpadProbe(
  probe: LaunchpadProbeConfig,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs = 12_000,
): Promise<LaunchpadHeadProbeResult> {
  try {
    const method = probe.method || 'GET';
    const res = await fetchFn(probe.url, {
      method,
      headers: {
        'user-agent': 'Reson-LaunchpadProbe/1.0',
        accept: probe.kind === 'llms_txt' || probe.kind === 'sitemap_xml' ? 'text/plain,application/xml,*/*' : 'application/json',
        ...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
      },
      ...(method === 'POST' && probe.body ? { body: JSON.stringify(probe.body) } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const isUnsupported = res.status === 404 || res.status === 403 || res.status === 405;
      return {
        ok: false,
        unsupported: isUnsupported,
        httpStatus: res.status,
        probeKey: probe.key,
        snapshotHash: '',
        items: [],
        error: `http_${res.status}`,
      };
    }

    let items: ProbeStructuralItem[] = [];
    if (probe.kind === 'llms_txt') {
      items = parseLlmsTxt(await res.text(), probe.url);
    } else if (probe.kind === 'sitemap_xml') {
      items = parseSitemapXml(await res.text());
    } else {
      const json = (await res.json()) as unknown;
      if (probe.kind === 'flap_apps_api') items = parseFlapAppsPayload(json);
      else if (probe.kind === 'four_template_api') items = parseFourTemplatesPayload(json);
      else if (probe.kind === 'four_config_api') items = parseConfigModesPayload(json, 'four_cfg', 'https://four.meme');
      else if (probe.kind === 'gang_config_api') items = parseConfigModesPayload(json, 'gang_cfg', 'https://gang.fun');
      else if (probe.kind === 'github_releases') items = parseGithubItems(json);
      else items = parseConfigModesPayload(json, 'json_key', probe.url);
    }

    return {
      ok: true,
      probeKey: probe.key,
      snapshotHash: computeProbeSnapshotHash(items),
      items,
    };
  } catch (err) {
    return {
      ok: false,
      probeKey: probe.key,
      snapshotHash: '',
      items: [],
      error: String((err as Error)?.message || err || 'probe_error').slice(0, 160),
    };
  }
}
