/**
 * Track A: Pure Public Compliant Adapters (DexScreener, Binance Public CMS, crt.sh CT Logs).
 * - Strictly 0-Token (zero LLM calls).
 * - Strictly public compliant endpoints (no auth bypass / anti-bot bypass).
 * - Every request capped at <= 6000ms timeout with graceful degraded fallback.
 */

import type {
  RadarAdapterContext,
  RadarAdapterResult,
  RadarEventDraft,
  RadarSeverity,
  RadarSourceAdapter,
} from './types.js';

export const DEFAULT_ADAPTER_TIMEOUT_MS = 5500;
const MAX_ADAPTER_TIMEOUT_MS = 6000;

export async function fetchWithTimeout(
  fetchFn: typeof globalThis.fetch,
  url: string,
  timeoutMs = DEFAULT_ADAPTER_TIMEOUT_MS,
  headers: Record<string, string> = {}
): Promise<Response> {
  const effectiveTimeout = Math.max(500, Math.min(MAX_ADAPTER_TIMEOUT_MS, timeoutMs));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), effectiveTimeout);
  try {
    return await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
        'User-Agent': 'Reson-Radar/1.0 (Public-Compliance-Feed)',
        ...headers,
      },
      signal: ctrl.signal,
    });
  } finally {
    clearTimeout(timer);
  }
}

export function normalizeChainSlug(raw: string | undefined): string {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return 'multi';
  if (s === 'sol' || s === 'solana') return 'solana';
  if (s === 'bsc' || s === 'bnb' || s === 'binance-smart-chain') return 'bsc';
  if (s === 'eth' || s === 'ethereum') return 'ethereum';
  if (s === 'base') return 'base';
  if (s === 'arb' || s === 'arbitrum') return 'arbitrum';
  if (s === 'sui') return 'sui';
  if (s === 'ton') return 'ton';
  return s;
}

export function extractTwitterHandleFromLinks(links: unknown): string {
  if (!Array.isArray(links)) return '';
  for (const link of links) {
    const rec = link as { type?: string; url?: string } | null;
    const url = String(rec?.url || '');
    const m = url.match(/(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,32})(?:\/|\?|$)/i);
    if (m && m[1] && !['i', 'home', 'search', 'intent', 'share'].includes(m[1].toLowerCase())) {
      return m[1].toLowerCase();
    }
  }
  return '';
}

interface DexScreenerProfileItem {
  url?: string;
  chainId?: string;
  tokenAddress?: string;
  description?: string;
  links?: Array<{ type?: string; url?: string }>;
  amount?: number;
  totalAmount?: number;
}

export async function runDexScreenerProfilesAdapter(ctx: RadarAdapterContext): Promise<RadarAdapterResult> {
  try {
    const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs);
    if (!res.ok) {
      return { ok: false, events: [], error: `HTTP ${res.status}` };
    }
    const payload = (await res.json()) as unknown;
    const rows = Array.isArray(payload) ? (payload as DexScreenerProfileItem[]) : [];
    const nowIso = new Date(ctx.nowMs).toISOString();
    const events: RadarEventDraft[] = [];

    for (const row of rows.slice(0, 20)) {
      const ca = String(row?.tokenAddress || '').trim();
      if (!ca) continue;
      const chain = normalizeChainSlug(row.chainId);
      const handle = extractTwitterHandleFromLinks(row.links);
      const boostAmount = Number(row.totalAmount || row.amount || 0);
      const desc = String(row.description || '').trim();
      const shortCa = ca.length > 12 ? `${ca.slice(0, 6)}…${ca.slice(-4)}` : ca;
      const symbolMatch = desc.match(/\$([A-Za-z0-9]{2,12})/);
      const symbol = symbolMatch ? symbolMatch[1]!.toUpperCase() : shortCa;
      const severity: RadarSeverity = boostAmount >= 500 ? 'high' : 'normal';

      events.push({
        source_id: ctx.source.id,
        category: ctx.source.category,
        chain,
        symbol,
        title: boostAmount > 0 ? `${symbol} 链上 Boost 加速 (${boostAmount})` : `${symbol} 新代币档案上线 (${chain.toUpperCase()})`,
        summary: desc ? desc.slice(0, 220) : `DexScreener 公开档案捕获 ${chain.toUpperCase()} 代币 ${shortCa}。`,
        token_ca: ca,
        project_handle: handle,
        url: String(row.url || `https://dexscreener.com/${chain}/${ca}`),
        severity,
        dedupe_key: `dexscreener:${chain}:${ca.toLowerCase()}`,
        occurred_at: nowIso,
      });
    }

    return { ok: true, events };
  } catch (err) {
    return { ok: false, events: [], error: String((err as Error)?.message || err || 'DexScreener fetch error') };
  }
}

interface BinanceArticle {
  id?: number;
  code?: string;
  title?: string;
  releaseDate?: number;
}

interface BinanceCmsResponse {
  data?: {
    catalogs?: Array<{
      articles?: BinanceArticle[];
    }>;
  };
}

function extractSymbolFromTitle(title: string): string {
  const paren = title.match(/\(([A-Z0-9]{2,12})\)/);
  if (paren?.[1]) return paren[1];
  const dollar = title.match(/\$([A-Z0-9]{2,12})/);
  if (dollar?.[1]) return dollar[1];
  return 'BINANCE';
}

export async function runBinanceAnnouncementsAdapter(ctx: RadarAdapterContext): Promise<RadarAdapterResult> {
  try {
    const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs);
    if (!res.ok) {
      return { ok: false, events: [], error: `HTTP ${res.status}` };
    }
    const payload = (await res.json()) as BinanceCmsResponse;
    const catalogs = Array.isArray(payload?.data?.catalogs) ? payload.data.catalogs : [];
    const articles = catalogs.flatMap((c) => (Array.isArray(c.articles) ? c.articles : []));
    const alphaOnly = ctx.source.id === 'binance_alpha_feed';
    const events: RadarEventDraft[] = [];

    for (const art of articles.slice(0, 18)) {
      const title = String(art?.title || '').trim();
      if (!title) continue;
      const isAlpha = /\balpha\b|launchpool|megadrop|hodler\s+airdrop/i.test(title);
      if (alphaOnly && !isAlpha) continue;

      const isCritical = /\bwill\s+list\b|\balpha\b|\blaunchpool\b|\bperpetual\b|上线|现货/i.test(title);
      const severity: RadarSeverity = isCritical ? 'critical' : 'high';
      const symbol = extractSymbolFromTitle(title);
      const code = String(art.code || art.id || title.slice(0, 32));
      const occurredAt =
        typeof art.releaseDate === 'number' && Number.isFinite(art.releaseDate)
          ? new Date(art.releaseDate).toISOString()
          : new Date(ctx.nowMs).toISOString();

      events.push({
        source_id: ctx.source.id,
        category: 'cex_announcement',
        chain: alphaOnly ? 'bsc' : 'multi',
        symbol,
        title: title.slice(0, 160),
        summary: isAlpha
          ? `Binance Alpha / 上新窗口公告：${title.slice(0, 180)}`
          : `Binance 公开公告捕获：${title.slice(0, 180)}`,
        token_ca: '',
        project_handle: '',
        url: art.code ? `https://www.binance.com/en/support/announcement/${art.code}` : 'https://www.binance.com/en/support/announcement',
        severity,
        dedupe_key: `binance_cms:${alphaOnly ? 'alpha' : 'ann'}:${code}`,
        occurred_at: occurredAt,
      });
    }

    return { ok: true, events };
  } catch (err) {
    return { ok: false, events: [], error: String((err as Error)?.message || err || 'Binance CMS fetch error') };
  }
}

interface CrtShEntry {
  id?: number;
  name_value?: string;
  common_name?: string;
  entry_timestamp?: string;
  not_before?: string;
}

export async function runCrtShAdapter(ctx: RadarAdapterContext): Promise<RadarAdapterResult> {
  try {
    const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs);
    if (!res.ok) {
      return { ok: false, events: [], error: `HTTP ${res.status}` };
    }
    const payload = (await res.json()) as unknown;
    const rows = Array.isArray(payload) ? (payload as CrtShEntry[]) : [];
    const seenDomains = new Set<string>();
    const events: RadarEventDraft[] = [];

    for (const row of rows.slice(0, 40)) {
      const rawName = String(row?.common_name || row?.name_value || '')
        .split('\n')[0]
        ?.trim()
        .toLowerCase();
      if (!rawName || rawName.startsWith('*.') || seenDomains.has(rawName)) continue;
      seenDomains.add(rawName);

      const isInteresting = /(alpha|launch|claim|airdrop|bridge|testnet|app|trade|perp|dex|vault)/i.test(rawName);
      const severity: RadarSeverity = isInteresting ? 'high' : 'normal';
      const occurredAt = row.entry_timestamp
        ? new Date(row.entry_timestamp).toISOString()
        : new Date(ctx.nowMs).toISOString();

      events.push({
        source_id: ctx.source.id,
        category: 'geek_early_clue',
        chain: 'multi',
        symbol: rawName.split('.')[0]?.toUpperCase().slice(0, 12) || 'CERT',
        title: `新 SSL 证书子域签发：${rawName}`,
        summary: `crt.sh 证书透明度日志检出新签发域名 ${rawName}${isInteresting ? '（命中关键业务词）' : ''}。`,
        token_ca: '',
        project_handle: '',
        url: `https://crt.sh/?q=${encodeURIComponent(rawName)}`,
        severity,
        dedupe_key: `crtsh:${rawName}`,
        occurred_at: Number.isNaN(Date.parse(occurredAt)) ? new Date(ctx.nowMs).toISOString() : occurredAt,
      });

      if (events.length >= 12) break;
    }

    return { ok: true, events };
  } catch (err) {
    return { ok: false, events: [], error: String((err as Error)?.message || err || 'crt.sh fetch error') };
  }
}

export const PUBLIC_ADAPTERS: Record<string, RadarSourceAdapter> = {
  dexscreener_profiles: runDexScreenerProfilesAdapter,
  binance_announcements: runBinanceAnnouncementsAdapter,
  binance_alpha_feed: runBinanceAnnouncementsAdapter,
  crtsh_ct_logs: runCrtShAdapter,
};
