/**
 * Track A: Launchpad, DEX New Pool & Pluggable Early-Clue Adapters.
 * Covers Four.meme/OpenFour, Flap, Robinhood Pons/LONG, Pump.fun, Bonk,
 * Clanker/B20, Uniswap/PancakeSwap new pools, GitBook/Docs Diff & 42.space RWA.
 */

import {
  extractTwitterHandleFromLinks,
  fetchWithTimeout,
  normalizeChainSlug,
  PUBLIC_ADAPTERS,
} from './adapters-public.js';
import type {
  RadarAdapterContext,
  RadarAdapterResult,
  RadarEventDraft,
  RadarSeverity,
  RadarSourceAdapter,
} from './types.js';

interface DexSearchPair {
  chainId?: string;
  dexId?: string;
  url?: string;
  pairAddress?: string;
  pairCreatedAt?: number;
  baseToken?: { address?: string; name?: string; symbol?: string };
  liquidity?: { usd?: number };
  fdv?: number;
  info?: { socials?: Array<{ type?: string; url?: string }> };
}

interface DexProfileRow {
  url?: string;
  chainId?: string;
  tokenAddress?: string;
  description?: string;
  links?: Array<{ type?: string; url?: string }>;
  totalAmount?: number;
  amount?: number;
}

function makeChainFilteredProfileAdapter(
  targetChains: string[],
  tagLabel: string,
  keywordPattern?: RegExp
): RadarSourceAdapter {
  const allowed = new Set(targetChains.map((c) => c.toLowerCase()));
  return async (ctx: RadarAdapterContext): Promise<RadarAdapterResult> => {
    try {
      const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs);
      if (!res.ok) return { ok: false, events: [], error: `HTTP ${res.status}` };
      const payload = (await res.json()) as unknown;
      const rows = Array.isArray(payload) ? (payload as DexProfileRow[]) : [];
      const nowIso = new Date(ctx.nowMs).toISOString();
      const events: RadarEventDraft[] = [];

      for (const row of rows) {
        const chain = normalizeChainSlug(row?.chainId);
        if (!allowed.has(chain)) continue;
        const ca = String(row?.tokenAddress || '').trim();
        if (!ca) continue;
        const desc = String(row?.description || '').trim();
        if (keywordPattern && !keywordPattern.test(`${desc} ${ca} ${row.url || ''}`)) continue;

        const shortCa = ca.length > 12 ? `${ca.slice(0, 6)}…${ca.slice(-4)}` : ca;
        const symbolMatch = desc.match(/\$([A-Za-z0-9]{2,12})/);
        const symbol = symbolMatch ? symbolMatch[1]!.toUpperCase() : shortCa;
        const boost = Number(row.totalAmount || row.amount || 0);
        const severity: RadarSeverity = boost >= 300 ? 'high' : 'normal';

        events.push({
          source_id: ctx.source.id,
          category: ctx.source.category,
          chain,
          symbol,
          title: `[${tagLabel}] ${symbol} 新盘线索 (${chain.toUpperCase()})`,
          summary: desc ? desc.slice(0, 220) : `${tagLabel} 公开通道检出新代币 ${shortCa}。`,
          token_ca: ca,
          project_handle: extractTwitterHandleFromLinks(row.links),
          url: String(row.url || `https://dexscreener.com/${chain}/${ca}`),
          severity,
          dedupe_key: `${ctx.source.id}:${chain}:${ca.toLowerCase()}`,
          occurred_at: nowIso,
        });
        if (events.length >= 12) break;
      }

      return { ok: true, events };
    } catch (err) {
      return { ok: false, events: [], error: String((err as Error)?.message || err || 'Launchpad fetch error') };
    }
  };
}

function makeDexSearchPairAdapter(targetChain: string, tagLabel: string): RadarSourceAdapter {
  const chainFilter = targetChain.toLowerCase();
  return async (ctx: RadarAdapterContext): Promise<RadarAdapterResult> => {
    try {
      const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs);
      if (!res.ok) return { ok: false, events: [], error: `HTTP ${res.status}` };
      const payload = (await res.json()) as { pairs?: DexSearchPair[] };
      const pairs = Array.isArray(payload?.pairs) ? payload.pairs : [];
      const events: RadarEventDraft[] = [];

      for (const pair of pairs) {
        const chain = normalizeChainSlug(pair?.chainId);
        if (chainFilter !== 'multi' && chain !== chainFilter) continue;
        const ca = String(pair?.baseToken?.address || '').trim();
        if (!ca) continue;
        const symbol = String(pair?.baseToken?.symbol || '').trim().toUpperCase() || ca.slice(0, 8);
        const liqUsd = Number(pair?.liquidity?.usd || 0);
        const fdv = Number(pair?.fdv || 0);
        const severity: RadarSeverity = liqUsd >= 50_000 ? 'high' : 'normal';
        const occurredAt =
          typeof pair.pairCreatedAt === 'number' && Number.isFinite(pair.pairCreatedAt)
            ? new Date(pair.pairCreatedAt).toISOString()
            : new Date(ctx.nowMs).toISOString();

        events.push({
          source_id: ctx.source.id,
          category: ctx.source.category,
          chain,
          symbol,
          title: `[${tagLabel}] ${symbol} 新池部署 (${pair.dexId || chain.toUpperCase()})`,
          summary: `流动性约 $${Math.round(liqUsd).toLocaleString('en-US')}${fdv > 0 ? ` · FDV $${Math.round(fdv).toLocaleString('en-US')}` : ''}。`,
          token_ca: ca,
          project_handle: extractTwitterHandleFromLinks(pair.info?.socials),
          url: String(pair.url || `https://dexscreener.com/${chain}/${ca}`),
          severity,
          dedupe_key: `${ctx.source.id}:${chain}:${ca.toLowerCase()}`,
          occurred_at: occurredAt,
        });
        if (events.length >= 10) break;
      }

      return { ok: true, events };
    } catch (err) {
      return { ok: false, events: [], error: String((err as Error)?.message || err || 'Pair search fetch error') };
    }
  };
}

/**
 * Pluggable public probe adapter for Docs/GitBook sitemap diff & 42.space RWA launch monitor.
 * Probes public HTML/XML without bypassing any auth; gracefully marks degraded on timeout or non-2xx.
 */
async function runPublicProbeAdapter(ctx: RadarAdapterContext): Promise<RadarAdapterResult> {
  try {
    const res = await fetchWithTimeout(ctx.fetchFn, ctx.source.endpoint_url, ctx.timeoutMs, {
      Accept: 'application/xml, text/xml, text/html, application/json;q=0.9',
    });
    if (!res.ok) return { ok: false, events: [], error: `HTTP ${res.status}` };
    const body = await res.text();
    const nowIso = new Date(ctx.nowMs).toISOString();
    const events: RadarEventDraft[] = [];

    if (ctx.source.id === 'protocol_docs_diff') {
      const locs = Array.from(body.matchAll(/<loc>(https?:\/\/[^<]+)<\/loc>/gi))
        .map((m) => m[1]!)
        .filter((u) => /(v4|hook|token|airdrop|governance|launch|claim|points)/i.test(u))
        .slice(0, 6);
      for (const loc of locs) {
        const slug = loc.split('/').filter(Boolean).pop() || 'docs';
        events.push({
          source_id: ctx.source.id,
          category: 'geek_early_clue',
          chain: 'multi',
          symbol: slug.toUpperCase().slice(0, 12),
          title: `协议文档关键路径更新：${slug}`,
          summary: `公开文档站点地图检测到高敏路径 ${loc}。`,
          token_ca: '',
          project_handle: '',
          url: loc,
          severity: 'normal',
          dedupe_key: `docs_diff:${loc.toLowerCase()}`,
          occurred_at: nowIso,
        });
      }
      return { ok: true, events };
    }

    // 42.space RWA public landing/feed probe
    const titleMatch = body.match(/<title[^>]*>([^<]{2,120})<\/title>/i);
    if (titleMatch?.[1]) {
      const cleanTitle = titleMatch[1].trim();
      events.push({
        source_id: ctx.source.id,
        category: ctx.source.category,
        chain: ctx.source.chain,
        symbol: '42RWA',
        title: `42.space 公开页面快照：${cleanTitle.slice(0, 90)}`,
        summary: '42.space RWA 发射台公开页面健康探测正常，持续监测新资产发行线索。',
        token_ca: '',
        project_handle: '',
        url: ctx.source.endpoint_url,
        severity: 'normal',
        dedupe_key: `rwa_42:${cleanTitle.toLowerCase().slice(0, 48)}`,
        occurred_at: nowIso,
      });
    }

    return { ok: true, events };
  } catch (err) {
    return { ok: false, events: [], error: String((err as Error)?.message || err || 'Public probe error') };
  }
}

export const LAUNCHPAD_ADAPTERS: Record<string, RadarSourceAdapter> = {
  four_meme_bsc: makeChainFilteredProfileAdapter(['bsc'], 'Four.meme'),
  flap_bsc: makeDexSearchPairAdapter('bsc', 'Flap'),
  robinhood_pons_long: makeDexSearchPairAdapter('bsc', 'Pons/LONG'),
  pump_fun_sol: makeChainFilteredProfileAdapter(['solana'], 'Pump.fun'),
  letsbonk_sol: makeDexSearchPairAdapter('solana', 'LetsBonk'),
  clanker_base: makeChainFilteredProfileAdapter(['base'], 'Clanker'),
  rwa_42_space: runPublicProbeAdapter,
  uniswap_new_pools: makeChainFilteredProfileAdapter(['ethereum', 'base', 'arbitrum'], 'Uniswap'),
  pancakeswap_new_pools: makeChainFilteredProfileAdapter(['bsc'], 'PancakeSwap'),
  protocol_docs_diff: runPublicProbeAdapter,
};

export function getAdapterForSource(sourceId: string): RadarSourceAdapter | null {
  return PUBLIC_ADAPTERS[sourceId] ?? LAUNCHPAD_ADAPTERS[sourceId] ?? null;
}
