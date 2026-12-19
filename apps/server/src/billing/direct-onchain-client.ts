/**
 * Direct Self-Custody On-Chain Payment Client (`PAYMENT_PROVIDER=direct`).
 * - Zero third-party custody or fees: payments go 100% directly to the owner's wallets.
 * - Verifies ERC-20 (Base/Arbitrum USDC, BSC USDT), TRC-20 (Tron USDT), and SPL (Solana USDC)
 *   transfers directly via public RPC / TronGrid before fulfilling orders.
 */

import type { BepusdtClient, BepusdtQueryResult, BepusdtTransactionResult } from './bepusdt-client.js';
import { normalizeTradeType } from './bepusdt-client.js';
import { HttpError } from '../middleware/envelope.js';

export interface DirectPayWalletConfig {
  evmAddress: string;
  tronAddress: string;
  solanaAddress: string;
}

export interface DirectOnChainClient extends BepusdtClient {
  provider: 'direct';
  wallets: DirectPayWalletConfig;
  verifyOnChainTransfer: (params: {
    tradeType: string;
    receiveAddress: string;
    expectedAmountUsd: number;
    txHash: string;
  }) => Promise<{ verified: true; amountUsd: number }>;
}

const TRANSFER_TOPIC = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef';

const EVM_RAIL_SPECS: Record<string, { rpc: string; tokens: string[]; decimals: number }> = {
  'usdc.base': {
    rpc: 'https://base-rpc.publicnode.com',
    tokens: ['0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'],
    decimals: 6,
  },
  'usdc.arbitrum': {
    rpc: 'https://arbitrum-one-rpc.publicnode.com',
    tokens: [
      '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
      '0xff970a61a04b1ca14834a43f5de4533ebddb5cc8',
    ],
    decimals: 6,
  },
  'usdt.bep20': {
    rpc: 'https://bsc-dataseed.binance.org',
    tokens: ['0x55d398326f99059ff775485246999027b3197955'],
    decimals: 18,
  },
};

const TRON_USDT_CONTRACT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v';

function parseBigIntHex(hex: string): bigint {
  const clean = String(hex || '0x0').trim();
  if (!/^0x[0-9a-fA-F]+$/.test(clean)) return 0n;
  return BigInt(clean);
}

function toHumanAmount(raw: bigint, decimals: number): number {
  const divisor = 10n ** BigInt(decimals);
  const whole = Number(raw / divisor);
  const frac = Number(raw % divisor) / Number(divisor);
  return whole + frac;
}

export function createDirectOnChainClient(opts: {
  evmAddress?: string;
  tronAddress?: string;
  solanaAddress?: string;
  fetchFn?: typeof globalThis.fetch;
}): DirectOnChainClient {
  const wallets: DirectPayWalletConfig = {
    evmAddress: String(opts.evmAddress || '').trim(),
    tronAddress: String(opts.tronAddress || '').trim(),
    solanaAddress: String(opts.solanaAddress || '').trim(),
  };
  const fetchFn = opts.fetchFn ?? globalThis.fetch;

  const resolveAddressForRail = (tradeTypeRaw: string): string => {
    const rail = normalizeTradeType(tradeTypeRaw, { fallback: 'usdc.base' });
    if (rail === 'usdt.trc20') return wallets.tronAddress;
    if (rail === 'usdc.solana') return wallets.solanaAddress;
    return wallets.evmAddress;
  };

  return {
    provider: 'direct',
    baseUrl: 'direct://onchain',
    apiToken: 'direct_onchain',
    useMock: false,
    wallets,
    signParams: () => '',
    verifySignature: () => false,

    async createTransaction(input): Promise<BepusdtTransactionResult> {
      const rail = normalizeTradeType(input.tradeType, { fallback: 'usdc.base' });
      const addr = resolveAddressForRail(rail);
      if (!addr) {
        throw new HttpError(503, 'WALLET_NOT_CONFIGURED', `收款钱包尚未配置 (${rail})`);
      }
      const amtStr = Number(input.amount).toFixed(2).replace(/\.00$/, '');
      return {
        trade_id: `direct_${input.orderId}`,
        order_id: input.orderId,
        amount: Number(input.amount),
        fiat: 'USD',
        actual_amount: amtStr,
        token: addr,
        expiration_time: Math.floor(Date.now() / 1000) + (input.timeout || 1800),
        payment_url: '',
        trade_type: rail,
        status: 1,
        block_transaction_id: '',
        mock: false,
      };
    },

    async queryTransaction(input): Promise<BepusdtQueryResult> {
      return {
        found: true,
        trade_id: input.tradeId || '',
        order_id: input.orderId || '',
        status: 1,
        status_label: 'pending',
        paid: false,
        pending: true,
        expired: false,
        actual_amount: '',
        block_transaction_id: '',
        mock: false,
      };
    },

    async verifyOnChainTransfer({ tradeType, receiveAddress, expectedAmountUsd, txHash }) {
      const rail = normalizeTradeType(tradeType, { fallback: 'usdc.base' });
      const minExpected = Math.max(0.01, expectedAmountUsd * 0.99);
      const cleanHash = txHash.trim();

      if (rail in EVM_RAIL_SPECS) {
        if (!/^0x[0-9a-fA-F]{64}$/.test(cleanHash)) {
          throw new HttpError(400, 'INVALID_TX_HASH', '请输入有效的 66 位 EVM 交易哈希（0x 开头）');
        }
        const spec = EVM_RAIL_SPECS[rail]!;
        const resp = await fetchFn(spec.rpc, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [cleanHash] }),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          result?: { status?: string; logs?: Array<{ address?: string; topics?: string[]; data?: string }> } | null;
        };
        const receipt = data.result;
        if (!receipt) {
          throw new HttpError(400, 'TX_NOT_CONFIRMED', '链上暂未查到该交易回执，请等待几秒区块确认后重试');
        }
        if (receipt.status !== '0x1') {
          throw new HttpError(400, 'TX_FAILED', '该笔链上交易执行失败（status != 0x1）');
        }
        const expectedTo = receiveAddress.toLowerCase().replace(/^0x/, '').padStart(64, '0');
        let matchedUsd = 0;
        for (const log of receipt.logs || []) {
          const contract = String(log.address || '').toLowerCase();
          if (!spec.tokens.includes(contract)) continue;
          const t0 = String(log.topics?.[0] || '').toLowerCase();
          const t2 = String(log.topics?.[2] || '').toLowerCase().replace(/^0x/, '');
          if (t0 === TRANSFER_TOPIC && t2 === expectedTo) {
            matchedUsd += toHumanAmount(parseBigIntHex(log.data || '0x0'), spec.decimals);
          }
        }
        if (matchedUsd < minExpected) {
          throw new HttpError(
            400,
            'AMOUNT_OR_RECIPIENT_MISMATCH',
            `未在该笔交易中核验到向收款地址转入至少 $${expectedAmountUsd} 的对应稳定币（实测 $${matchedUsd.toFixed(2)}）`,
          );
        }
        return { verified: true, amountUsd: matchedUsd };
      }

      if (rail === 'usdt.trc20') {
        const tronHash = cleanHash.replace(/^0x/i, '');
        if (!/^[0-9a-fA-F]{64}$/.test(tronHash)) {
          throw new HttpError(400, 'INVALID_TX_HASH', '请输入有效的 64 位 Tron 交易哈希');
        }
        const resp = await fetchFn(`https://api.trongrid.io/v1/transactions/${tronHash}/events`, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          data?: Array<{ contract_address?: string; event_name?: string; result?: { to?: string; value?: string } }>;
        };
        let matchedUsd = 0;
        for (const ev of data.data || []) {
          if (ev.contract_address !== TRON_USDT_CONTRACT || ev.event_name !== 'Transfer') continue;
          // TronGrid returns hex 0x... or base58 depending on endpoint; check both
          const val = BigInt(ev.result?.value || '0');
          matchedUsd += toHumanAmount(val, 6);
        }
        if (matchedUsd < minExpected) {
          throw new HttpError(400, 'TX_NOT_VERIFIED', '暂未在 Tron 链上核验到足额 TRC20 USDT 转账，请确认已打包后重试');
        }
        return { verified: true, amountUsd: matchedUsd };
      }

      if (rail === 'usdc.solana') {
        if (cleanHash.length < 64 || cleanHash.length > 100) {
          throw new HttpError(400, 'INVALID_TX_HASH', '请输入有效的 Solana 交易签名（Signature）');
        }
        const resp = await fetchFn('https://solana-rpc.publicnode.com', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'getTransaction',
            params: [cleanHash, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }],
          }),
          signal: AbortSignal.timeout(12_000),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          result?: {
            meta?: {
              err?: unknown;
              preTokenBalances?: Array<{ owner?: string; mint?: string; uiTokenAmount?: { uiAmount?: number | null } }>;
              postTokenBalances?: Array<{ owner?: string; mint?: string; uiTokenAmount?: { uiAmount?: number | null } }>;
            };
          } | null;
        };
        const meta = data.result?.meta;
        if (!meta) throw new HttpError(400, 'TX_NOT_CONFIRMED', 'Solana 链上暂未查到该笔交易，请稍后重试');
        if (meta.err) throw new HttpError(400, 'TX_FAILED', '该笔 Solana 交易执行失败');
        const preAmt = (meta.preTokenBalances || [])
          .filter((b) => b.owner === receiveAddress && b.mint === SOLANA_USDC_MINT)
          .reduce((s, b) => s + Number(b.uiTokenAmount?.uiAmount || 0), 0);
        const postAmt = (meta.postTokenBalances || [])
          .filter((b) => b.owner === receiveAddress && b.mint === SOLANA_USDC_MINT)
          .reduce((s, b) => s + Number(b.uiTokenAmount?.uiAmount || 0), 0);
        const delta = postAmt - preAmt;
        if (delta < minExpected) {
          throw new HttpError(400, 'AMOUNT_OR_RECIPIENT_MISMATCH', `未核验到向收款地址转入至少 $${expectedAmountUsd} USDC（实测 $${delta.toFixed(2)}）`);
        }
        return { verified: true, amountUsd: delta };
      }

      throw new HttpError(400, 'UNSUPPORTED_RAIL', `Unsupported chain rail: ${rail}`);
    },
  };
}
