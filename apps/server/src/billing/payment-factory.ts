/**
 * Pluggable Crypto Payment Gateway Factory (`PAYMENT_PROVIDER=gmpay | bepusdt`).
 * - `gmpay` (GMWalletApp/epusdt v2.1.9+): HMAC-SHA256 signing, DB-driven multi-chain + testnet support, submit-tx-hash.
 * - `bepusdt` (v03413/BEpusdt v1.24.4+): Legacy MD5 signing, 5-chain rails, 100% backward compatible.
 */

import { createBepusdtClient, type BepusdtClient } from './bepusdt-client.js';
import { createDirectOnChainClient, type DirectOnChainClient } from './direct-onchain-client.js';
import { createGmpayClient, type GmpayClient } from './gmpay-client.js';

export type PaymentProviderName = 'bepusdt' | 'gmpay' | 'direct';

export function resolvePaymentProvider(env: Record<string, string | undefined> = process.env): PaymentProviderName {
  const raw = String(env.PAYMENT_PROVIDER || '').trim().toLowerCase();
  if (raw === 'direct') return 'direct';
  if (raw === 'gmpay' || raw === 'epusdt') return 'gmpay';
  if (raw === 'bepusdt') return 'bepusdt';
  if (String(env.DIRECT_PAY_EVM_ADDRESS || '').trim()) {
    return 'direct';
  }
  if (String(env.GMPAY_BASE_URL || '').trim() && String(env.GMPAY_SECRET_KEY || '').trim()) {
    return 'gmpay';
  }
  return 'bepusdt';
}

function parseNetworkOverrides(raw?: string): Record<string, { token: string; network: string }> | undefined {
  const s = String(raw || '').trim();
  if (!s) return undefined;
  try {
    const parsed = JSON.parse(s) as Record<string, { token?: string; network?: string }>;
    const out: Record<string, { token: string; network: string }> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v && typeof v.token === 'string' && typeof v.network === 'string') {
        out[k.toLowerCase()] = { token: v.token.toLowerCase(), network: v.network.toLowerCase() };
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

export function createPaymentGatewayFromEnv(opts: {
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
} = {}): BepusdtClient {
  const env = opts.env ?? process.env;
  const provider = resolvePaymentProvider(env);
  if (provider === 'direct') {
    return createDirectOnChainClient({
      evmAddress: env.DIRECT_PAY_EVM_ADDRESS,
      tronAddress: env.DIRECT_PAY_TRON_ADDRESS,
      solanaAddress: env.DIRECT_PAY_SOLANA_ADDRESS,
      fetchFn: opts.fetchFn,
    });
  }
  if (provider === 'gmpay') {
    return createGmpayClient({
      baseUrl: env.GMPAY_BASE_URL || env.BEPUSDT_BASE_URL,
      pid: env.GMPAY_PID,
      secretKey: env.GMPAY_SECRET_KEY || env.BEPUSDT_API_TOKEN,
      mockMode: env.BEPUSDT_MOCK_MODE === '1',
      networkOverrides: parseNetworkOverrides(env.GMPAY_NETWORK_OVERRIDES_JSON),
      fetchFn: opts.fetchFn,
      nodeEnv: env.NODE_ENV,
    });
  }
  return createBepusdtClient({
    baseUrl: env.BEPUSDT_BASE_URL,
    apiToken: env.BEPUSDT_API_TOKEN,
    mockMode: env.BEPUSDT_MOCK_MODE === '1',
    fetchFn: opts.fetchFn,
    nodeEnv: env.NODE_ENV,
  });
}

export function isGmpayClient(client: BepusdtClient | undefined): client is GmpayClient {
  return Boolean(client && (client as Partial<GmpayClient>).provider === 'gmpay' && typeof (client as Partial<GmpayClient>).submitTxHash === 'function');
}

export function isDirectOnChainClient(client: BepusdtClient | undefined): client is DirectOnChainClient {
  return Boolean(client && (client as Partial<DirectOnChainClient>).provider === 'direct' && typeof (client as Partial<DirectOnChainClient>).verifyOnChainTransfer === 'function');
}
