/**
 * GMWalletApp/epusdt (GMPay v2.1.9+) Native Client (Zero External Dependencies).
 * Wire protocol verified directly against GMWalletApp/epusdt Go source:
 * - Sign: lowercase hex HMAC-SHA256(sorted non-empty k=v joined with '&', secret_key)
 * - Create: POST /payments/gmpay/v1/order/create-transaction (requires pid, order_id <= 32, currency, token, network, amount, signature)
 * - Status: GET /pay/check-status/{trade_id}
 * - Fast Confirm: POST /pay/submit-tx-hash/{trade_id}
 */

import crypto from 'node:crypto';
import { HttpError } from '../middleware/envelope.js';
import {
  DEFAULT_BEPUSDT_STATUS_PATH,
  buildBepusdtStatusUrl,
  createMockBepusdtRecord,
  getMockBepusdtOrder,
  mapBepusdtStatus,
  normalizeTradeType,
  SUPPORTED_TRADE_RAILS,
} from './bepusdt-rails.js';
import type { BepusdtClient, BepusdtQueryResult, BepusdtTransactionResult } from './bepusdt-client.js';

export interface GmpayClient extends BepusdtClient {
  provider: 'gmpay';
  pid: string;
  submitTxHash(tradeId: string, blockTransactionId: string): Promise<{ ok: boolean; status: number; message?: string }>;
}

const RAIL_TO_GMPAY: Readonly<Record<string, { token: string; network: string }>> = Object.freeze({
  'usdt.bep20': { token: 'USDT', network: 'binance' },
  'usdt.trc20': { token: 'USDT', network: 'tron' },
  'usdc.arbitrum': { token: 'USDC', network: 'arbitrum' },
  'usdc.base': { token: 'USDC', network: 'base' },
  'usdc.solana': { token: 'USDC', network: 'solana' },
  'usdt.arbitrum': { token: 'USDT', network: 'arbitrum' },
  'usdt.solana': { token: 'USDT', network: 'solana' },
  'usdt.ethereum': { token: 'USDT', network: 'ethereum' },
  'usdc.ethereum': { token: 'USDC', network: 'ethereum' },
  'usdt.polygon': { token: 'USDT', network: 'polygon' },
  'usdc.polygon': { token: 'USDC', network: 'polygon' },
  'usdt.plasma': { token: 'USDT', network: 'plasma' },
  'usdc.hyperevm': { token: 'USDC', network: 'hyperevm' },
  'usdc.monad': { token: 'USDC', network: 'monad' },
});

export function resolveGmpayTokenNetwork(tradeType: string): { token: string; network: string } {
  const norm = normalizeTradeType(tradeType, { fallback: 'usdt.bep20' });
  const mapped = RAIL_TO_GMPAY[norm];
  if (mapped) return mapped;
  const parts = norm.split('.');
  if (parts.length === 2 && parts[0] && parts[1]) {
    const net =
      parts[1] === 'bep20' || parts[1] === 'bsc' ? 'binance'
        : parts[1] === 'trc20' ? 'tron'
        : parts[1] === 'erc20' ? 'ethereum'
        : parts[1];
    return { token: parts[0].toUpperCase(), network: net };
  }
  return { token: 'USDT', network: 'binance' };
}

export function canonicalizeGmpayParams(params: Record<string, unknown> = {}): string {
  const entries: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (k === 'signature' || v === undefined || v === null) continue;
    let formatted = '';
    if (typeof v === 'number') {
      if (!Number.isFinite(v)) continue;
      formatted = String(v);
    } else if (typeof v === 'string') {
      formatted = v;
    } else {
      formatted = String(v);
    }
    if (formatted === '') continue;
    entries.push(`${k}=${formatted}`);
  }
  entries.sort();
  return entries.join('&');
}

export function signGmpayParams(params: Record<string, unknown> = {}, secretKey = ''): string {
  const canonical = canonicalizeGmpayParams(params);
  return crypto.createHmac('sha256', String(secretKey || '').trim()).update(canonical).digest('hex').toLowerCase();
}

export function verifyGmpaySignature(payload: Record<string, unknown> = {}, secretKey = ''): boolean {
  const key = String(secretKey || '').trim();
  if (!key) return false;
  const provided = String(payload.signature || '').trim().toLowerCase();
  if (!provided || !/^[a-f0-9]{64}$/.test(provided)) return false;
  const expected = signGmpayParams(payload, key);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

export function createGmpayClient(options: {
  baseUrl?: string;
  pid?: string;
  secretKey?: string;
  mockMode?: boolean;
  statusPath?: string;
  networkOverrides?: Record<string, { token: string; network: string }>;
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
  nodeEnv?: string;
} = {}): GmpayClient {
  const normalizedBase = String(options.baseUrl ?? process.env.GMPAY_BASE_URL ?? process.env.BEPUSDT_BASE_URL ?? '').replace(/\/+$/, '');
  const pid = String(options.pid ?? process.env.GMPAY_PID ?? '1000').trim() || '1000';
  const secretKey = String(options.secretKey ?? process.env.GMPAY_SECRET_KEY ?? process.env.BEPUSDT_API_TOKEN ?? '').trim();
  const isProd = String(options.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const requestedMock = options.mockMode !== undefined ? Boolean(options.mockMode) : process.env.BEPUSDT_MOCK_MODE === '1';

  if (isProd && requestedMock) {
    throw new HttpError(500, 'INVALID_PRODUCTION_CONFIG', 'Mock payment mode is forbidden when NODE_ENV=production');
  }

  const useMock = !isProd && requestedMock;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 8000;

  async function createTransaction(args: {
    orderId: string;
    amount: number;
    tradeType?: string;
    fiat?: string;
    notifyUrl?: string;
    redirectUrl?: string;
    timeout?: number;
  }): Promise<BepusdtTransactionResult> {
    const normalizedTradeType = normalizeTradeType(args.tradeType, { fallback: 'usdt.bep20' });
    const rail = SUPPORTED_TRADE_RAILS[normalizedTradeType];
    if (!rail) {
      throw new HttpError(400, 'UNSUPPORTED_TRADE_TYPE', `Unsupported payment rail: ${normalizedTradeType}`);
    }
    const resolvedFiat = String(args.fiat || 'USD').trim().toUpperCase() || 'USD';

    if (useMock) {
      const rec = createMockBepusdtRecord({
        orderId: args.orderId,
        amount: args.amount,
        fiat: resolvedFiat,
        tradeType: normalizedTradeType,
        mockAddress: rail.mock_address,
        timeout: Number(args.timeout || 1800),
      });
      return { ...rec, mock: true };
    }

    if (!normalizedBase || !secretKey) {
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'GMPay gateway is not configured (GMPAY_BASE_URL / GMPAY_SECRET_KEY required)');
    }

    const mapped = options.networkOverrides?.[normalizedTradeType] ?? resolveGmpayTokenNetwork(normalizedTradeType);
    const params: Record<string, unknown> = {
      pid,
      order_id: String(args.orderId).slice(0, 32),
      currency: resolvedFiat.toLowerCase(),
      token: mapped.token,
      network: mapped.network,
      amount: Number(args.amount),
      notify_url: String(args.notifyUrl || ''),
      redirect_url: String(args.redirectUrl || ''),
      callback_version: 2,
    };
    params.signature = signGmpayParams(params, secretKey);

    try {
      const resp = await fetchFn(`${normalizedBase}/payments/gmpay/v1/order/create-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const json = (await resp.json().catch(() => ({}))) as { status_code?: number; message?: string; data?: Record<string, unknown> };
      if (!resp.ok || Number(json?.status_code) !== 200 || !json?.data) {
        const detail = json?.message ? `${json.message} (code ${json.status_code ?? resp.status})` : `GMPay create-transaction HTTP ${resp.status}`;
        throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', detail);
      }
      const d = json.data;
      return {
        trade_id: String(d.trade_id || ''),
        order_id: String(d.order_id || args.orderId),
        amount: Number(d.amount || args.amount),
        fiat: resolvedFiat,
        actual_amount: String(d.actual_amount ?? args.amount),
        token: String(d.receive_address || d.token || ''),
        trade_type: normalizedTradeType,
        expiration_time: Number(d.expiration_time || 0),
        payment_url: String(d.payment_url || ''),
        status: Number(d.status || 1),
        block_transaction_id: '',
        mock: false,
      };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `GMPay gateway unreachable: ${(e as Error)?.message || e}`);
    }
  }

  async function queryTransaction(args: { tradeId?: string; orderId?: string } = {}): Promise<BepusdtQueryResult> {
    const tradeId = String(args.tradeId || '').trim();
    const orderId = String(args.orderId || '').trim();

    if (useMock) {
      const rec = getMockBepusdtOrder(tradeId || orderId);
      if (!rec) return { found: false, ...mapBepusdtStatus(0), trade_id: tradeId, order_id: orderId, actual_amount: '', block_transaction_id: '', mock: true };
      return { found: true, ...mapBepusdtStatus(rec.status || 1), trade_id: rec.trade_id, order_id: rec.order_id, actual_amount: rec.actual_amount, block_transaction_id: rec.block_transaction_id || '', mock: true };
    }

    if (!normalizedBase) throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'GMPay gateway is not configured');
    const targetTradeId = tradeId || orderId;
    if (!targetTradeId) return { found: false, ...mapBepusdtStatus(0), trade_id: '', order_id: orderId, actual_amount: '', block_transaction_id: '', mock: false };

    const effectivePath = options.statusPath ?? DEFAULT_BEPUSDT_STATUS_PATH;
    const requestUrl = buildBepusdtStatusUrl(normalizedBase, targetTradeId, effectivePath);
    try {
      const resp = await fetchFn(requestUrl, { method: 'GET', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      if (!resp.ok) throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `GMPay check-status HTTP ${resp.status}`);
      const json = (await resp.json()) as Record<string, unknown>;
      const d = (json && typeof json.data === 'object' && json.data !== null ? json.data : json) as Record<string, unknown>;
      const rawStatus = Number(d.status ?? 0);
      // GMPay status 5 = on-chain confirming (still pending until confirmed as 2)
      const mapped = mapBepusdtStatus(rawStatus === 5 ? 1 : rawStatus);
      return {
        found: Boolean(d.trade_id || d.order_id || rawStatus !== 0),
        ...mapped,
        trade_id: String(d.trade_id || tradeId || targetTradeId),
        order_id: String(d.order_id || orderId || ''),
        actual_amount: String(d.actual_amount ?? ''),
        block_transaction_id: String(d.block_transaction_id || d.tx_hash || ''),
        return_url: String(d.return_url || ''),
        mock: false,
      };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `GMPay query unreachable: ${(e as Error)?.message || e}`);
    }
  }

  async function submitTxHash(tradeId: string, blockTransactionId: string): Promise<{ ok: boolean; status: number; message?: string }> {
    const tid = String(tradeId || '').trim();
    const txHash = String(blockTransactionId || '').trim();
    if (!tid || !txHash) throw new HttpError(400, 'INVALID_TX_HASH', 'trade_id and block_transaction_id are required');
    if (useMock) return { ok: true, status: 2, message: 'mock submitted' };
    if (!normalizedBase) throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'GMPay gateway is not configured');

    const resp = await fetchFn(`${normalizedBase}/pay/submit-tx-hash/${encodeURIComponent(tid)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ block_transaction_id: txHash }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = (await resp.json().catch(() => ({}))) as { status_code?: number; message?: string; data?: { status?: number } };
    if (!resp.ok || Number(json?.status_code) !== 200) {
      throw new HttpError(400, 'TX_HASH_VERIFY_FAILED', json?.message || `Tx hash verification failed (HTTP ${resp.status})`);
    }
    return { ok: true, status: Number(json.data?.status ?? 2), message: json.message };
  }

  return {
    provider: 'gmpay',
    pid,
    useMock,
    apiToken: secretKey,
    baseUrl: normalizedBase,
    createTransaction,
    queryTransaction,
    submitTxHash,
    signParams: (p) => signGmpayParams(p, secretKey),
    verifySignature: (p) => verifyGmpaySignature(p, secretKey),
  };
}
