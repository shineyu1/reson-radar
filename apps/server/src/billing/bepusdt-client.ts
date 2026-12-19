/**
 * Real v03413/BEpusdt Native Client (Zero External Dependencies).
 * Preserves all QA-approved 6c76e59 protocol fixes:
 * - Mandatory fiat: 'USD' on create-transaction
 * - Real status polling path: GET /pay/check-status/{trade_id}
 * - 5-chain rails including usdt.bep20 (+ usdt.bsc alias)
 */

import { HttpError } from '../middleware/envelope.js';
import {
  DEFAULT_BEPUSDT_STATUS_PATH,
  SUPPORTED_TRADE_RAILS,
  buildBepusdtStatusUrl,
  createMockBepusdtRecord,
  getMockBepusdtOrder,
  mapBepusdtStatus,
  normalizeTradeType,
  signBepusdtParams,
  verifyBepusdtSignature,
} from './bepusdt-rails.js';

export * from './bepusdt-rails.js';

export interface BepusdtTransactionResult {
  trade_id: string;
  order_id: string;
  amount: number;
  fiat: string;
  actual_amount: string;
  token: string;
  trade_type: string;
  expiration_time: number;
  payment_url: string;
  status: number;
  block_transaction_id: string;
  mock: boolean;
}

export interface BepusdtQueryResult {
  found: boolean;
  status: number;
  status_label: string;
  paid: boolean;
  pending: boolean;
  expired: boolean;
  trade_id: string;
  order_id: string;
  actual_amount: string;
  block_transaction_id: string;
  return_url?: string;
  mock: boolean;
}

export interface BepusdtClient {
  useMock: boolean;
  apiToken: string;
  baseUrl: string;
  createTransaction(args: {
    orderId: string;
    amount: number;
    tradeType?: string;
    fiat?: string;
    notifyUrl?: string;
    redirectUrl?: string;
    timeout?: number;
  }): Promise<BepusdtTransactionResult>;
  queryTransaction(args: { tradeId?: string; orderId?: string }): Promise<BepusdtQueryResult>;
  signParams(p: Record<string, unknown>): string;
  verifySignature(p: Record<string, unknown>): boolean;
}

export function createBepusdtClient(options: {
  baseUrl?: string;
  apiToken?: string;
  mockMode?: boolean;
  statusPath?: string;
  fetchFn?: typeof globalThis.fetch;
  timeoutMs?: number;
  nodeEnv?: string;
} = {}): BepusdtClient {
  const normalizedBase = String(options.baseUrl ?? process.env.BEPUSDT_BASE_URL ?? '').replace(/\/+$/, '');
  const apiToken = String(options.apiToken ?? process.env.BEPUSDT_API_TOKEN ?? '');
  const isProd = String(options.nodeEnv ?? process.env.NODE_ENV ?? '').trim().toLowerCase() === 'production';
  const requestedMock = options.mockMode !== undefined ? Boolean(options.mockMode) : process.env.BEPUSDT_MOCK_MODE === '1';

  if (isProd && requestedMock) {
    throw new HttpError(500, 'INVALID_PRODUCTION_CONFIG', 'BEPUSDT_MOCK_MODE=1 is forbidden when NODE_ENV=production');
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

    if (!normalizedBase) {
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'BEpusdt payment gateway is not configured (BEPUSDT_BASE_URL is unset)');
    }

    const params: Record<string, unknown> = {
      order_id: String(args.orderId),
      amount: Number(args.amount),
      fiat: resolvedFiat,
      trade_type: normalizedTradeType,
      notify_url: String(args.notifyUrl || ''),
      redirect_url: String(args.redirectUrl || ''),
      timeout: Number(args.timeout || 1800),
    };
    params.signature = signBepusdtParams(params, apiToken);

    try {
      const resp = await fetchFn(`${normalizedBase}/api/v1/order/create-transaction`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `BEpusdt create-transaction HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as { status_code?: number; message?: string; data?: Record<string, unknown> };
      if (Number(json?.status_code) !== 200 || !json?.data) {
        throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', json?.message || 'BEpusdt rejected create-transaction');
      }
      const d = json.data;
      return {
        trade_id: String(d.trade_id || ''),
        order_id: String(d.order_id || args.orderId),
        amount: Number(d.amount || args.amount),
        fiat: resolvedFiat,
        actual_amount: String(d.actual_amount || args.amount),
        token: String(d.token || ''),
        trade_type: normalizedTradeType,
        expiration_time: Number(d.expiration_time || 0),
        payment_url: String(d.payment_url || ''),
        status: 1,
        block_transaction_id: '',
        mock: false,
      };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `BEpusdt gateway unreachable: ${(e as Error)?.message || e}`);
    }
  }

  async function queryTransaction(args: { tradeId?: string; orderId?: string } = {}): Promise<BepusdtQueryResult> {
    const tradeId = String(args.tradeId || '').trim();
    const orderId = String(args.orderId || '').trim();

    if (useMock) {
      const rec = getMockBepusdtOrder(tradeId || orderId);
      if (!rec) {
        return { found: false, ...mapBepusdtStatus(0), trade_id: tradeId, order_id: orderId, actual_amount: '', block_transaction_id: '', mock: true };
      }
      return {
        found: true,
        ...mapBepusdtStatus(rec.status || 1),
        trade_id: rec.trade_id,
        order_id: rec.order_id,
        actual_amount: rec.actual_amount,
        block_transaction_id: rec.block_transaction_id || '',
        mock: true,
      };
    }

    if (!normalizedBase) {
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', 'BEpusdt payment gateway is not configured');
    }

    const targetTradeId = tradeId || orderId;
    if (!targetTradeId) {
      return { found: false, ...mapBepusdtStatus(0), trade_id: '', order_id: orderId, actual_amount: '', block_transaction_id: '', mock: false };
    }

    const effectivePath = options.statusPath ?? (process.env.BEPUSDT_STATUS_PATH || DEFAULT_BEPUSDT_STATUS_PATH);
    const requestUrl = buildBepusdtStatusUrl(normalizedBase, targetTradeId, effectivePath);

    try {
      const resp = await fetchFn(requestUrl, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!resp.ok) {
        throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `BEpusdt check-status HTTP ${resp.status}`);
      }
      const json = (await resp.json()) as Record<string, unknown>;
      const hasDataObj = Boolean(json && typeof json.data === 'object' && json.data !== null);
      const d = (hasDataObj ? json.data : json) as Record<string, unknown>;
      const rawStatus = d.status !== undefined && d.status !== null ? d.status : (hasDataObj ? undefined : json.status);
      const mapped = mapBepusdtStatus(rawStatus);
      return {
        found: Boolean(d.trade_id || d.order_id || mapped.status !== 0),
        ...mapped,
        trade_id: String(d.trade_id || tradeId || targetTradeId),
        order_id: String(d.order_id || orderId || ''),
        actual_amount: String(d.actual_amount || ''),
        block_transaction_id: String(d.block_transaction_id || d.tx_hash || ''),
        return_url: String(d.return_url || ''),
        mock: false,
      };
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(503, 'PAYMENT_GATEWAY_UNAVAILABLE', `BEpusdt query unreachable: ${(e as Error)?.message || e}`);
    }
  }

  return {
    useMock,
    apiToken,
    baseUrl: normalizedBase,
    createTransaction,
    queryTransaction,
    signParams: (p) => signBepusdtParams(p, apiToken),
    verifySignature: (p) => verifyBepusdtSignature(p, apiToken),
  };
}
