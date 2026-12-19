/**
 * 0-Token HTTP / JSON-RPC / Certificate Transparency / Chainlist Probes.
 * Strictly read-only, bounded timeouts, injectable `fetchFn` for deterministic tests.
 */

export interface RpcProbeResult {
  url: string;
  state: 'live_rpc' | 'restricted' | 'offline';
  httpStatus: number;
  chainId: number | null;
  blockNumber: number | null;
}

export interface HttpProbeResult {
  url: string;
  ok: boolean;
  httpStatus: number;
  matchedKeyword: boolean;
}

export interface CrtMatch {
  host: string;
  issuedAt: string;
}

export interface CrtProbeResult {
  domain: string;
  ok: boolean;
  matchedHosts: CrtMatch[];
}

export interface ChainlistEntry {
  chainId: number;
  name: string;
  publicRpcs: string[];
}

const UA = 'Reson-Mainnet-Monitor/1.0 (+https://reson.app)';
const RESTRICTED_STATUSES = new Set([401, 403, 405, 429, 502]);
const TESTNET_HOST_RE = /\b(testnet|sepolia|goerli|holesky|devnet|sandbox|staging|qa)\b/i;

async function fetchWithTimeout(
  fetchFn: typeof globalThis.fetch,
  url: string,
  init: RequestInit = {},
  timeoutMs = 5500,
): Promise<Response | null> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  try {
    return await fetchFn(url, {
      ...init,
      signal: ac.signal,
      headers: { 'user-agent': UA, ...(init.headers || {}) },
    });
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function parseHexInt(val: unknown): number | null {
  if (typeof val !== 'string' || !/^0x[0-9a-f]+$/i.test(val.trim())) return null;
  const n = Number.parseInt(val.trim(), 16);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

export async function probeJsonRpc(
  url: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs = 5000,
): Promise<RpcProbeResult> {
  const res = await fetchWithTimeout(
    fetchFn,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_chainId', params: [] }),
    },
    timeoutMs,
  );
  if (!res) return { url, state: 'offline', httpStatus: 0, chainId: null, blockNumber: null };

  if (RESTRICTED_STATUSES.has(res.status)) {
    return { url, state: 'restricted', httpStatus: res.status, chainId: null, blockNumber: null };
  }
  if (!res.ok) {
    return { url, state: 'offline', httpStatus: res.status, chainId: null, blockNumber: null };
  }

  let chainId: number | null = null;
  try {
    const json = (await res.json()) as { result?: unknown };
    chainId = parseHexInt(json?.result);
  } catch {
    return { url, state: 'offline', httpStatus: res.status, chainId: null, blockNumber: null };
  }
  if (!chainId || chainId <= 0) {
    return { url, state: 'offline', httpStatus: res.status, chainId: null, blockNumber: null };
  }

  let blockNumber: number | null = null;
  const blkRes = await fetchWithTimeout(
    fetchFn,
    url,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'eth_blockNumber', params: [] }),
    },
    Math.min(timeoutMs, 4000),
  );
  if (blkRes?.ok) {
    try {
      const bj = (await blkRes.json()) as { result?: unknown };
      blockNumber = parseHexInt(bj?.result);
    } catch { /* non-fatal */ }
  }
  return { url, state: 'live_rpc', httpStatus: res.status, chainId, blockNumber };
}

async function readTextBounded(res: Response, maxBytes: number): Promise<string | null> {
  const cl = Number(res.headers.get('content-length') || '0');
  if (Number.isFinite(cl) && cl > maxBytes) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return null;
  }
  const reader = res.body?.getReader();
  if (!reader) {
    try {
      const txt = await res.text();
      return txt.length > maxBytes ? txt.slice(0, maxBytes) : txt;
    } catch { return null; }
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return null;
        }
        chunks.push(value);
      }
    }
  } catch {
    return null;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { merged.set(c, offset); offset += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: false }).decode(merged);
}

export async function probeHttpEndpoint(
  url: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  opts: { keyword?: string; requireBridgeHtml?: boolean; timeoutMs?: number } = {},
): Promise<HttpProbeResult> {
  const res = await fetchWithTimeout(fetchFn, url, { method: 'GET', redirect: 'follow' }, opts.timeoutMs ?? 5500);
  if (!res) return { url, ok: false, httpStatus: 0, matchedKeyword: false };
  const ok = res.status >= 200 && res.status < 300;
  if (!ok) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return { url, ok: false, httpStatus: res.status, matchedKeyword: false };
  }
  if (!opts.keyword && !opts.requireBridgeHtml) {
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return { url, ok: true, httpStatus: res.status, matchedKeyword: true };
  }
  const body = await readTextBounded(res, 64_000);
  if (!body) return { url, ok: false, httpStatus: res.status, matchedKeyword: false };
  const low = body.toLowerCase();
  if (opts.requireBridgeHtml) {
    const hasAppMarkup = /<title[^>]*>[^<]{2,}<\/title>|bridge|staking|deposit|connect\s*wallet/i.test(body);
    if (!hasAppMarkup) return { url, ok: false, httpStatus: res.status, matchedKeyword: false };
  }
  const matched = opts.keyword ? low.includes(opts.keyword.toLowerCase()) : true;
  return { url, ok: true, httpStatus: res.status, matchedKeyword: matched };
}

export async function probeCrtSh(
  domain: string,
  keywords: string[],
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs = 6500,
): Promise<CrtProbeResult> {
  const url = `https://crt.sh/?q=${encodeURIComponent(`%.${domain}`)}&exclude=expired&output=json`;
  const res = await fetchWithTimeout(fetchFn, url, { method: 'GET', headers: { accept: 'application/json' } }, timeoutMs);
  if (!res?.ok) {
    try { await res?.body?.cancel(); } catch { /* ignore */ }
    return { domain, ok: false, matchedHosts: [] };
  }

  let rows: Array<{ name_value?: string; common_name?: string; entry_timestamp?: string; not_before?: string }> = [];
  try {
    const raw = await readTextBounded(res, 512_000);
    if (!raw) return { domain, ok: false, matchedHosts: [] };
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) rows = parsed;
  } catch {
    return { domain, ok: false, matchedHosts: [] };
  }

  const lowerKw = keywords.map((k) => k.toLowerCase()).filter(Boolean);
  const byHost = new Map<string, string>();
  for (const r of rows) {
    const names = `${r.name_value || ''}\n${r.common_name || ''}`
      .split(/[\r\n,]+/)
      .map((s) => s.trim().toLowerCase().replace(/^\*\./, ''))
      .filter(Boolean);
    const ts = String(r.entry_timestamp || r.not_before || '').trim();
    for (const host of names) {
      if (TESTNET_HOST_RE.test(host)) continue;
      if (!host.endsWith(domain.toLowerCase())) continue;
      if (lowerKw.length > 0 && !lowerKw.some((k) => host.includes(k))) continue;
      const prev = byHost.get(host);
      if (!prev || ts > prev) byHost.set(host, ts);
    }
  }

  const matchedHosts: CrtMatch[] = Array.from(byHost.entries())
    .map(([host, issuedAt]) => ({ host, issuedAt }))
    .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt))
    .slice(0, 8);
  return { domain, ok: true, matchedHosts };
}

let cachedChainlist: { fetchedAt: number; map: Map<number, ChainlistEntry> } | null = null;

export async function fetchChainlistIndex(
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  nowMs = Date.now(),
  timeoutMs = 6500,
): Promise<Map<number, ChainlistEntry>> {
  if (cachedChainlist && fetchFn === globalThis.fetch && nowMs - cachedChainlist.fetchedAt < 30 * 60_000) {
    return cachedChainlist.map;
  }
  const map = new Map<number, ChainlistEntry>();
  const res = await fetchWithTimeout(fetchFn, 'https://chainid.network/chains_mini.json', { method: 'GET' }, timeoutMs);
  if (!res?.ok) return map;
  try {
    const raw = await readTextBounded(res, 1_500_000);
    const arr = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(arr)) return map;
    for (const item of arr as Array<{ chainId?: unknown; name?: unknown; rpc?: unknown }>) {
      const id = Number(item?.chainId);
      if (!Number.isSafeInteger(id) || id <= 0) continue;
      const rpcs = Array.isArray(item.rpc)
        ? item.rpc
            .filter((u): u is string => typeof u === 'string' && /^https:\/\//i.test(u) && !u.includes('${'))
            .slice(0, 3)
        : [];
      map.set(id, { chainId: id, name: String(item.name || ''), publicRpcs: rpcs });
    }
  } catch { /* non-fatal */ }
  if (fetchFn === globalThis.fetch && map.size > 0) {
    cachedChainlist = { fetchedAt: nowMs, map };
  }
  return map;
}
