/**
 * BEpusdt 5-Chain Rails, Protocol Signing, Status URL Builder & In-Process Mock Ledger.
 */

import crypto from 'node:crypto';

export interface TradeRailSpec {
  trade_type: string;
  label: string;
  chain: string;
  chain_label: string;
  asset: string;
  recommended: boolean;
  eta_seconds: number;
  mock_address: string;
  listed?: boolean;
}

export const SUPPORTED_TRADE_RAILS: Readonly<Record<string, Readonly<TradeRailSpec>>> = Object.freeze({
  'usdt.bep20': Object.freeze({
    trade_type: 'usdt.bep20',
    label: 'BSC (USDT · BEP20)',
    chain: 'bsc',
    chain_label: 'BNB Chain (BEP20)',
    asset: 'USDT',
    recommended: true,
    eta_seconds: 20,
    mock_address: '0x55d398326f99059fF775485246999027B3197955',
    listed: true,
  }),
  'usdt.trc20': Object.freeze({
    trade_type: 'usdt.trc20',
    label: 'TRC20 (USDT)',
    chain: 'tron',
    chain_label: 'TRON (TRC20)',
    asset: 'USDT',
    recommended: false,
    eta_seconds: 30,
    mock_address: 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t',
    listed: true,
  }),
  'usdc.arbitrum': Object.freeze({
    trade_type: 'usdc.arbitrum',
    label: 'Arbitrum (USDC)',
    chain: 'arbitrum',
    chain_label: 'Arbitrum One',
    asset: 'USDC',
    recommended: true,
    eta_seconds: 15,
    mock_address: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831',
    listed: true,
  }),
  'usdc.base': Object.freeze({
    trade_type: 'usdc.base',
    label: 'Base (USDC)',
    chain: 'base',
    chain_label: 'Base',
    asset: 'USDC',
    recommended: true,
    eta_seconds: 15,
    mock_address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    listed: true,
  }),
  'usdc.solana': Object.freeze({
    trade_type: 'usdc.solana',
    label: 'Solana (USDC)',
    chain: 'solana',
    chain_label: 'Solana',
    asset: 'USDC',
    recommended: false,
    eta_seconds: 10,
    mock_address: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    listed: true,
  }),
  'usdt.arbitrum': Object.freeze({
    trade_type: 'usdt.arbitrum',
    label: 'Arbitrum (USDT)',
    chain: 'arbitrum',
    chain_label: 'Arbitrum One',
    asset: 'USDT',
    recommended: false,
    eta_seconds: 15,
    mock_address: '0x7a250d5630B4cF539739dF2C5dAcb4c659F2488D',
    listed: false,
  }),
  'usdt.solana': Object.freeze({
    trade_type: 'usdt.solana',
    label: 'Solana (USDT)',
    chain: 'solana',
    chain_label: 'Solana',
    asset: 'USDT',
    recommended: false,
    eta_seconds: 10,
    mock_address: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
    listed: false,
  }),
});

export const TRADE_TYPE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  'usdt.bsc': 'usdt.bep20',
  'bep20.usdt': 'usdt.bep20',
});

export const DEFAULT_BEPUSDT_STATUS_PATH = '/pay/check-status/{trade_id}';

export function normalizeTradeType(raw: unknown, options: { fallback?: string } = {}): string {
  const cleaned = String(raw ?? '').trim().toLowerCase();
  if (!cleaned) return options.fallback ? normalizeTradeType(options.fallback) : '';
  return TRADE_TYPE_ALIASES[cleaned] || cleaned;
}

export function buildBepusdtStatusUrl(
  baseUrl: string,
  tradeId: string,
  statusPath = process.env.BEPUSDT_STATUS_PATH || DEFAULT_BEPUSDT_STATUS_PATH
): string {
  const normalizedBase = String(baseUrl || '').replace(/\/+$/, '');
  const encodedTradeId = encodeURIComponent(String(tradeId || '').trim());
  let tpl = String(statusPath || '').trim() || DEFAULT_BEPUSDT_STATUS_PATH;

  if (/^https?:\/\//i.test(tpl)) {
    return tpl.includes('{trade_id}')
      ? tpl.replaceAll('{trade_id}', encodedTradeId)
      : `${tpl.replace(/\/+$/, '')}/${encodedTradeId}`;
  }

  tpl = '/' + tpl.replace(/^\/+/, '');
  const resolvedPath = tpl.includes('{trade_id}')
    ? tpl.replaceAll('{trade_id}', encodedTradeId)
    : `${tpl.replace(/\/+$/, '')}/${encodedTradeId}`;
  return `${normalizedBase}${resolvedPath}`;
}

export function signBepusdtParams(params: Record<string, unknown> = {}, apiToken = ''): string {
  const keys = Object.keys(params)
    .filter((k) => {
      if (k === 'signature') return false;
      const v = params[k];
      return v !== undefined && v !== null && String(v) !== '';
    })
    .sort();
  const query = keys.map((k) => `${k}=${params[k]}`).join('&');
  return crypto.createHash('md5').update(`${query}${String(apiToken || '').trim()}`).digest('hex').toLowerCase();
}

export function verifyBepusdtSignature(payload: Record<string, unknown> = {}, apiToken = ''): boolean {
  const token = String(apiToken || '').trim();
  if (!token) return false;
  const provided = String(payload.signature || '').trim().toLowerCase();
  if (!provided || !/^[a-f0-9]{32}$/.test(provided)) return false;
  const expected = signBepusdtParams(payload, token);
  if (provided.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(provided, 'utf8'), Buffer.from(expected, 'utf8'));
}

export function mapBepusdtStatus(rawStatus: unknown) {
  const parsed = Number(rawStatus);
  const status = [1, 2, 3].includes(parsed) ? parsed : 0;
  const status_label = status === 2 ? 'paid' : status === 1 ? 'pending' : status === 3 ? 'expired' : 'unknown';
  return { status, status_label, paid: status === 2, pending: status === 1, expired: status === 3 };
}

export interface MockBepusdtRecord {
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
  paid_at?: string;
}

const mockLedgerByTradeId = new Map<string, MockBepusdtRecord>();
const mockLedgerByOrderId = new Map<string, MockBepusdtRecord>();
let mockCounter = 100;

export function resetBepusdtMockLedger(): void {
  mockLedgerByTradeId.clear();
  mockLedgerByOrderId.clear();
  mockCounter = 100;
}

export function createMockBepusdtRecord(args: {
  orderId: string;
  amount: number;
  fiat: string;
  tradeType: string;
  mockAddress: string;
  timeout: number;
}): MockBepusdtRecord {
  mockCounter += 1;
  const tail = ((mockCounter * 37) % 8999) + 1000;
  const tailFraction = ((tail % 990) + 10) / 10000;
  const actualAmount = (Number(args.amount) + tailFraction).toFixed(4);
  const tradeId = `bep_mock_${Date.now()}_${mockCounter}`;
  const record: MockBepusdtRecord = {
    trade_id: tradeId,
    order_id: String(args.orderId),
    amount: Number(args.amount),
    fiat: args.fiat,
    actual_amount: actualAmount,
    token: args.mockAddress,
    trade_type: args.tradeType,
    expiration_time: Math.floor(Date.now() / 1000) + Number(args.timeout || 1800),
    payment_url: `https://mock.bepusdt.local/pay/${tradeId}`,
    status: 1,
    block_transaction_id: '',
  };
  mockLedgerByTradeId.set(tradeId, record);
  mockLedgerByOrderId.set(String(args.orderId), record);
  return { ...record };
}

export function markMockBepusdtOrderPaid(idOrTradeId: string, opts: { txHash?: string; blockTransactionId?: string } = {}): MockBepusdtRecord | null {
  const rec = mockLedgerByTradeId.get(idOrTradeId) || mockLedgerByOrderId.get(idOrTradeId);
  if (!rec) return null;
  rec.status = 2;
  rec.block_transaction_id = opts.blockTransactionId || opts.txHash || `0xmocktx_${crypto.randomBytes(16).toString('hex')}`;
  rec.paid_at = new Date().toISOString();
  return { ...rec };
}

export function getMockBepusdtOrder(idOrTradeId: string): MockBepusdtRecord | null {
  const rec = mockLedgerByTradeId.get(idOrTradeId) || mockLedgerByOrderId.get(idOrTradeId);
  return rec ? { ...rec } : null;
}
