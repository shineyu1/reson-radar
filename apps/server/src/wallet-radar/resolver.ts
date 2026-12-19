/**
 * Track B: 0-Token Public Wallet Extractor, Stablecoin Filter & DexScreener Token Lookup.
 * - Filters out meme token mints (e.g. ...pump / ...bonk / CA:-prefixed strings) during bio discovery.
 * - Pure public DexScreener lookup (<= 6s timeout, graceful fallback).
 */

import type { DatabaseSync } from 'node:sqlite';
import type { UpsertWalletInput } from './types.js';

const EVM_ADDRESS_RE = /\b0x[a-fA-F0-9]{40}\b/g;
const SOLANA_CANDIDATE_RE = /\b[1-9A-HJ-NP-Za-km-z]{32,44}\b/g;
const MEME_MINT_SUFFIX_RE = /(?:pump|bonk|moon|four|boop|meme)$/i;
const TOKEN_CONTEXT_BEFORE_RE =
  /(?:\b(?:ca|contract|token|pump|mint|ticker|pair|coin|launch|deployed|deploy)\b|\$[a-z0-9_]{1,16})\s*[:=：\-\s]*$/i;
const MAX_FETCH_TIMEOUT_MS = 6000;

const STABLE_OR_QUOTE_SYMBOLS = new Set([
  'USDT', 'USDC', 'USDC.E', 'USDBC', 'DAI', 'USDE', 'FDUSD', 'BUSD', 'TUSD',
  'PYUSD', 'FRAX', 'LUSD', 'CRVUSD', 'USDD', 'GHO', 'USD0', 'USDS',
  'WETH', 'ETH', 'STETH', 'WSTETH', 'CBETH', 'RETH',
  'WBNB', 'BNB', 'WSOL', 'SOL', 'WBTC', 'CBBTC', 'WMATIC', 'WPOL', 'WAVAX',
]);

const STABLE_OR_QUOTE_ADDRESSES = new Set([
  'so11111111111111111111111111111111111111112', // WSOL
  'epjfwdd5aufqssqem2qn1xzybapc8g4weggkzwytdt1v', // SOL USDC
  'es9vmfrzacermjfrf4h2fyd4kconky11mcce8benwnyb', // SOL USDT
  '0xdac17f958d2ee523a2206206994597c13d831ec7', // ETH USDT
  '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', // ETH USDC
  '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2', // ETH WETH
  '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913', // Base USDC
  '0x4200000000000000000000000000000000000006', // Base/OP WETH
  '0x55d398326f99059ff775485246999027b3197955', // BSC USDT
  '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d', // BSC USDC
  '0xbb4cdb9cbd36b01bd1cbaebf2de08d9173bc095c', // BSC WBNB
]);

export function isStableOrWrappedToken(symbol?: string, address?: string): boolean {
  const sym = String(symbol || '').trim().toUpperCase();
  if (sym && STABLE_OR_QUOTE_SYMBOLS.has(sym)) return true;
  const addr = String(address || '').trim().toLowerCase();
  if (addr && STABLE_OR_QUOTE_ADDRESSES.has(addr)) return true;
  return false;
}

export interface ExtractedWalletCandidate {
  chain: 'evm' | 'solana';
  wallet_address: string;
}

function isLikelySolanaWallet(token: string): boolean {
  if (token.length < 32 || token.length > 44) return false;
  if (token.startsWith('0x') || token.startsWith('0X')) return false;
  if (MEME_MINT_SUFFIX_RE.test(token)) return false;
  const hasDigit = /[1-9]/.test(token);
  const hasUpper = /[A-HJ-NP-Z]/.test(token);
  const hasLower = /[a-km-z]/.test(token);
  return hasDigit && hasUpper && hasLower;
}

function hasTokenContextBefore(text: string, idx: number): boolean {
  const before = text.slice(Math.max(0, idx - 28), idx);
  return TOKEN_CONTEXT_BEFORE_RE.test(before);
}

export function extractPublicWalletsFromText(rawText: string): ExtractedWalletCandidate[] {
  const text = String(rawText || '');
  if (!text) return [];

  const sanitized = text.replace(/https?:\/\/\S+/gi, ' ');
  const seen = new Set<string>();
  const out: ExtractedWalletCandidate[] = [];

  for (const match of sanitized.matchAll(EVM_ADDRESS_RE)) {
    const addr = match[0];
    const idx = match.index ?? 0;
    if (hasTokenContextBefore(sanitized, idx)) continue;
    const key = `evm:${addr.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ chain: 'evm', wallet_address: addr });
    }
  }

  for (const match of sanitized.matchAll(SOLANA_CANDIDATE_RE)) {
    const addr = match[0];
    if (!isLikelySolanaWallet(addr)) continue;
    const idx = match.index ?? 0;
    if (hasTokenContextBefore(sanitized, idx)) continue;
    const key = `solana:${addr}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push({ chain: 'solana', wallet_address: addr });
    }
  }

  return out;
}

function hasTable(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

export function scanSmartAccountsForPublicWallets(
  intelDb: DatabaseSync
): { scannedAccounts: number; scannedHandles: Set<string>; candidates: UpsertWalletInput[] } {
  if (!hasTable(intelDb, 'smart_accounts')) {
    return { scannedAccounts: 0, scannedHandles: new Set(), candidates: [] };
  }

  let rows: Array<{ handle?: string; background_note?: string; bio?: string; display_name?: string }> = [];
  try {
    rows = intelDb
      .prepare(`
        SELECT handle, COALESCE(background_note, '') AS background_note,
               COALESCE(bio, '') AS bio, COALESCE(display_name, '') AS display_name
        FROM smart_accounts
        WHERE status IN ('active', 'probation')
      `)
      .all() as Array<{ handle?: string; background_note?: string; bio?: string; display_name?: string }>;
  } catch {
    try {
      rows = intelDb
        .prepare(`SELECT handle, COALESCE(background_note, '') AS background_note FROM smart_accounts`)
        .all() as Array<{ handle?: string; background_note?: string }>;
    } catch {
      return { scannedAccounts: 0, scannedHandles: new Set(), candidates: [] };
    }
  }

  const scannedHandles = new Set<string>();
  const candidates: UpsertWalletInput[] = [];
  for (const row of rows) {
    const handle = String(row.handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!handle) continue;
    scannedHandles.add(handle);
    const combined = `${row.bio || ''} ${row.background_note || ''}`;
    const extracted = extractPublicWalletsFromText(combined);
    for (const item of extracted) {
      candidates.push({
        account_handle: handle,
        chain: item.chain,
        wallet_address: item.wallet_address,
        label: row.display_name ? `${row.display_name} 公开地址` : '公开简介地址',
        source_type: 'bio_public',
        confidence: 75,
        evidence_url: `https://x.com/${handle}`,
      });
    }
  }

  return { scannedAccounts: rows.length, scannedHandles, candidates };
}

export interface DexTokenBasicInfo {
  ok: boolean;
  symbol?: string;
  chain?: string;
  priceUsd?: number;
  liquidityUsd?: number;
  error?: string;
}

export async function fetchDexScreenerTokenBasics(
  tokenCa: string,
  fetchFn: typeof globalThis.fetch = globalThis.fetch,
  timeoutMs = 5500
): Promise<DexTokenBasicInfo> {
  const cleanCa = String(tokenCa || '').trim();
  if (!cleanCa) return { ok: false, error: 'Empty token_ca' };

  const effectiveTimeout = Math.max(500, Math.min(MAX_FETCH_TIMEOUT_MS, timeoutMs));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), effectiveTimeout);
  try {
    const url = `https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(cleanCa)}`;
    const res = await fetchFn(url, {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'Reson-WalletRadar/1.0 (Public-Compliance-Feed)',
      },
      signal: ctrl.signal,
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    const payload = (await res.json()) as {
      pairs?: Array<{
        chainId?: string;
        priceUsd?: string | number;
        baseToken?: { symbol?: string };
        liquidity?: { usd?: number };
      }>;
    };
    const top = Array.isArray(payload?.pairs) ? payload.pairs[0] : undefined;
    if (!top) return { ok: true };
    const parsedPrice = Number(top.priceUsd || 0);
    return {
      ok: true,
      symbol: String(top.baseToken?.symbol || '').toUpperCase(),
      chain: String(top.chainId || '').toLowerCase(),
      priceUsd: Number.isFinite(parsedPrice) && parsedPrice > 0 ? parsedPrice : undefined,
      liquidityUsd: Number(top.liquidity?.usd || 0),
    };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message || err || 'DexScreener token error') };
  } finally {
    clearTimeout(timer);
  }
}
