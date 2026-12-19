/**
 * Dual-Speed BEpusdt Order Reconciler, Active Poll (1s singleflight), Mock Pay & Webhook Verification.
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError } from '../middleware/envelope.js';
import { computeUserPlanAndQuotas, type UserRow } from '../middleware/auth-context.js';
import {
  createBepusdtClient,
  markMockBepusdtOrderPaid,
  verifyBepusdtSignature,
  type BepusdtClient,
} from './bepusdt-client.js';
import { verifyGmpaySignature } from './gmpay-client.js';
import { isDirectOnChainClient, isGmpayClient } from './payment-factory.js';
import {
  fulfillBillingOrderOnce,
  isMockBillingOrder,
  writeBillingAudit,
  type BillingOrderRow,
} from './orders-service.js';

const MAX_POLL_THROTTLE_ENTRIES = 2000;
const activePollThrottleMap = new Map<string, { inFlight: Promise<void> | null; lastCheckedAtMs: number }>();

function setPollThrottleEntry(oid: string, entry: { inFlight: Promise<void> | null; lastCheckedAtMs: number }) {
  if (activePollThrottleMap.has(oid)) activePollThrottleMap.delete(oid);
  else if (activePollThrottleMap.size >= MAX_POLL_THROTTLE_ENTRIES) {
    const oldest = activePollThrottleMap.keys().next().value;
    if (oldest !== undefined) activePollThrottleMap.delete(oldest);
  }
  activePollThrottleMap.set(oid, entry);
}

export async function getOrderStatus(
  appDb: DatabaseSync,
  user: UserRow,
  orderId: string,
  opts: { client?: BepusdtClient; nowMs?: number; throttleMs?: number } = {}
) {
  const oid = String(orderId || '').trim();
  const order = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow | undefined;
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (!user || (user.role !== 'owner' && order.user_id !== user.id)) {
    throw new HttpError(403, 'FORBIDDEN', 'Forbidden');
  }

  const nowMs = opts.nowMs ?? Date.now();
  const throttleMs = opts.throttleMs ?? 1000;
  const client = opts.client ?? createBepusdtClient();
  let fulfilledNow = false;

  if (order.status === 'pending_order') {
    const entry = activePollThrottleMap.get(oid);
    const shouldQuery = !entry || (!entry.inFlight && nowMs - entry.lastCheckedAtMs >= throttleMs);
    if (entry?.inFlight) {
      await entry.inFlight.catch(() => {});
    } else if (shouldQuery) {
      const checkPromise = (async () => {
        try {
          const q = await client.queryTransaction({ tradeId: order.provider_trade_id, orderId: order.order_id });
          if (q.paid || q.status === 2) {
            const res = fulfillBillingOrderOnce(appDb, order.order_id, {
              txHash: q.block_transaction_id,
              verifiedSource: 'active_poll',
              nowMs,
            });
            fulfilledNow = Boolean(res.fulfilled);
          } else if (q.expired || q.status === 3 || Date.parse(order.expires_at) <= nowMs) {
            appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_order'`)
              .run(new Date(nowMs).toISOString(), order.order_id);
          }
        } catch {
          if (Date.parse(order.expires_at) <= nowMs) {
            appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_order'`)
              .run(new Date(nowMs).toISOString(), order.order_id);
          }
        }
      })();
      setPollThrottleEntry(oid, { inFlight: checkPromise, lastCheckedAtMs: nowMs });
      try {
        await checkPromise;
      } finally {
        setPollThrottleEntry(oid, { inFlight: null, lastCheckedAtMs: Date.now() });
      }
    }
  }

  const freshOrder = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow;
  if (freshOrder.status !== 'pending_order') activePollThrottleMap.delete(oid);
  const freshUser = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(freshOrder.user_id) as unknown as UserRow;
  const planInfo = computeUserPlanAndQuotas(freshUser, nowMs);

  return {
    order: { ...freshOrder, is_mock: isMockBillingOrder(freshOrder) },
    fulfilled_now: fulfilledNow,
    user_plan: {
      effective_plan: planInfo.effective_plan,
      plan_tier: planInfo.plan_tier,
      plan_expires_at: planInfo.plan_expires_at || null,
      is_pro: planInfo.is_pro,
      is_curator: planInfo.is_curator,
    },
  };
}

export function mockPayBillingOrder(
  appDb: DatabaseSync,
  user: UserRow,
  orderId: string,
  opts: { nowMs?: number; nodeEnv?: string } = {}
) {
  if (String(opts.nodeEnv ?? process.env.NODE_ENV ?? '').toLowerCase() === 'production') {
    throw new HttpError(403, 'MOCK_PAY_FORBIDDEN', 'Mock pay is forbidden in production');
  }
  const oid = String(orderId || '').trim();
  const order = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow | undefined;
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (order.user_id !== user.id) throw new HttpError(403, 'FORBIDDEN', 'Cannot mock-pay another user order');
  if (!isMockBillingOrder(order)) throw new HttpError(400, 'NOT_A_MOCK_ORDER', 'Only mock orders support mock-pay');

  const nowMs = opts.nowMs ?? Date.now();
  let fulfilledNow = false;
  if (order.status === 'pending_order') {
    const mockTxHash = `mock_tx_${oid}`;
    markMockBepusdtOrderPaid(oid, { txHash: mockTxHash, blockTransactionId: mockTxHash });
    const res = fulfillBillingOrderOnce(appDb, oid, {
      txHash: mockTxHash,
      verifiedSource: 'local_mock_pay',
      verifiedBy: user.id,
      nowMs,
    });
    fulfilledNow = Boolean(res.fulfilled);
  }

  const freshOrder = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow;
  const freshUser = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(freshOrder.user_id) as unknown as UserRow;
  const planInfo = computeUserPlanAndQuotas(freshUser, nowMs);
  return {
    order: { ...freshOrder, is_mock: true },
    fulfilled_now: fulfilledNow,
    user_plan: {
      effective_plan: planInfo.effective_plan,
      plan_tier: planInfo.plan_tier,
      plan_expires_at: planInfo.plan_expires_at || null,
      is_pro: planInfo.is_pro,
      is_curator: planInfo.is_curator,
    },
  };
}

export function handleBepusdtWebhook(
  appDb: DatabaseSync,
  payload: Record<string, unknown>,
  opts: { apiToken?: string; nowMs?: number } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const apiToken = String(opts.apiToken ?? process.env.BEPUSDT_API_TOKEN ?? '').trim();

  if (!apiToken) {
    writeBillingAudit(appDb, {
      orderId: String(payload.order_id || payload.trade_id || 'unknown'),
      userId: 'webhook',
      eventType: 'bepusdt_webhook_secret_not_configured',
      actor: 'webhook',
      payload,
      nowIso,
    });
    throw new HttpError(503, 'WEBHOOK_SECRET_NOT_CONFIGURED', 'BEpusdt API token is not configured');
  }

  if (!verifyBepusdtSignature(payload, apiToken)) {
    writeBillingAudit(appDb, {
      orderId: String(payload.order_id || payload.trade_id || 'unknown'),
      userId: 'webhook',
      eventType: 'bepusdt_webhook_invalid_signature',
      actor: 'webhook',
      payload: { order_id: payload.order_id, trade_id: payload.trade_id },
      nowIso,
    });
    throw new HttpError(403, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid BEpusdt webhook signature');
  }

  const orderId = String(payload.order_id || '').trim();
  const tradeId = String(payload.trade_id || '').trim();
  const order = (orderId
    ? appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(orderId)
    : tradeId
      ? appDb.prepare(`SELECT * FROM billing_orders WHERE provider_trade_id = ?`).get(tradeId)
      : undefined) as unknown as BillingOrderRow | undefined;

  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', `Order not found: ${orderId || tradeId}`);
  if (order.provider_trade_id && tradeId && order.provider_trade_id !== tradeId) {
    throw new HttpError(400, 'ORDER_MISMATCH', 'provider_trade_id mismatch');
  }
  if (payload.actual_amount !== undefined && payload.actual_amount !== '') {
    const paidAmt = Number(payload.actual_amount);
    const expectedAmt = Number(order.pay_amount);
    if (!Number.isFinite(paidAmt) || Math.abs(paidAmt - expectedAmt) > 0.001) {
      throw new HttpError(400, 'AMOUNT_MISMATCH', `Amount mismatch: got ${payload.actual_amount}, expected ${order.pay_amount}`);
    }
  }

  const statusNum = Number(payload.status);
  if (statusNum === 2) {
    const result = fulfillBillingOrderOnce(appDb, order.order_id, {
      txHash: String(payload.block_transaction_id || payload.tx_hash || ''),
      verifiedSource: 'bepusdt_webhook',
      nowMs,
    });
    return { ok: true, text: 'ok', result };
  }
  if (statusNum === 3) {
    appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_order'`)
      .run(nowIso, order.order_id);
  }
  return { ok: true, text: 'ok', result: { fulfilled: false, status: statusNum } };
}

export function handleGmpayWebhook(
  appDb: DatabaseSync,
  payload: Record<string, unknown>,
  opts: { secretKey?: string; nowMs?: number } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const secretKey = String(opts.secretKey ?? process.env.GMPAY_SECRET_KEY ?? process.env.BEPUSDT_API_TOKEN ?? '').trim();

  if (!secretKey) {
    writeBillingAudit(appDb, {
      orderId: String(payload.order_id || payload.trade_id || 'unknown'),
      userId: 'webhook',
      eventType: 'gmpay_webhook_secret_not_configured',
      actor: 'webhook',
      payload,
      nowIso,
    });
    throw new HttpError(503, 'WEBHOOK_SECRET_NOT_CONFIGURED', 'GMPay secret key is not configured');
  }

  if (!verifyGmpaySignature(payload, secretKey)) {
    writeBillingAudit(appDb, {
      orderId: String(payload.order_id || payload.trade_id || 'unknown'),
      userId: 'webhook',
      eventType: 'gmpay_webhook_invalid_signature',
      actor: 'webhook',
      payload: { order_id: payload.order_id, trade_id: payload.trade_id, pid: payload.pid },
      nowIso,
    });
    throw new HttpError(403, 'INVALID_WEBHOOK_SIGNATURE', 'Invalid GMPay HMAC-SHA256 webhook signature');
  }

  const orderId = String(payload.order_id || '').trim();
  const tradeId = String(payload.trade_id || '').trim();
  const order = (orderId
    ? appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(orderId)
    : tradeId
      ? appDb.prepare(`SELECT * FROM billing_orders WHERE provider_trade_id = ?`).get(tradeId)
      : undefined) as unknown as BillingOrderRow | undefined;

  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', `Order not found: ${orderId || tradeId}`);
  if (order.provider_trade_id && tradeId && order.provider_trade_id !== tradeId) {
    throw new HttpError(400, 'ORDER_MISMATCH', 'provider_trade_id mismatch');
  }
  if (payload.actual_amount !== undefined && payload.actual_amount !== '') {
    const paidAmt = Number(payload.actual_amount);
    const expectedAmt = Number(order.pay_amount);
    if (!Number.isFinite(paidAmt) || Math.abs(paidAmt - expectedAmt) > 0.001) {
      throw new HttpError(400, 'AMOUNT_MISMATCH', `Amount mismatch: got ${payload.actual_amount}, expected ${order.pay_amount}`);
    }
  }

  const statusNum = Number(payload.status);
  if (statusNum === 2) {
    const result = fulfillBillingOrderOnce(appDb, order.order_id, {
      txHash: String(payload.block_transaction_id || payload.tx_hash || ''),
      verifiedSource: 'gmpay_webhook',
      nowMs,
    });
    return { ok: true, text: 'ok', result };
  }
  if (statusNum === 3) {
    appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_order'`)
      .run(nowIso, order.order_id);
  }
  return { ok: true, text: 'ok', result: { fulfilled: false, status: statusNum } };
}

export async function submitOrderTxHash(
  appDb: DatabaseSync,
  user: UserRow,
  orderId: string,
  txHash: string,
  opts: { client?: BepusdtClient; nowMs?: number } = {}
) {
  const oid = String(orderId || '').trim();
  const cleanHash = String(txHash || '').trim();
  if (!cleanHash) throw new HttpError(400, 'MISSING_TX_HASH', 'tx_hash is required');
  const order = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow | undefined;
  if (!order) throw new HttpError(404, 'ORDER_NOT_FOUND', 'Order not found');
  if (!user || (user.role !== 'owner' && order.user_id !== user.id)) {
    throw new HttpError(403, 'FORBIDDEN', 'Forbidden');
  }
  if (order.status !== 'pending_order') {
    return getOrderStatus(appDb, user, oid, { client: opts.client, nowMs: opts.nowMs, throttleMs: 0 });
  }
  const client = opts.client;
  if (isDirectOnChainClient(client)) {
    // Anti-replay: reject if this tx_hash already fulfilled another order
    const dup = appDb.prepare(`SELECT order_id FROM billing_orders WHERE LOWER(tx_hash) = LOWER(?) AND status IN ('paid', 'manual_verified') LIMIT 1`).get(cleanHash) as { order_id?: string } | undefined;
    if (dup?.order_id) {
      throw new HttpError(409, 'TX_HASH_ALREADY_USED', '该笔交易哈希已被其他订单核销，请勿重复提交');
    }
    await client.verifyOnChainTransfer({
      tradeType: order.trade_type,
      receiveAddress: order.receive_address,
      expectedAmountUsd: Number(order.pay_amount || order.list_price_usd),
      txHash: cleanHash,
    });
    fulfillBillingOrderOnce(appDb, order.order_id, {
      txHash: cleanHash,
      verifiedSource: 'direct_onchain_rpc',
      nowMs: opts.nowMs,
    });
    return getOrderStatus(appDb, user, oid, { client, nowMs: opts.nowMs, throttleMs: 0 });
  }
  if (!isGmpayClient(client)) {
    throw new HttpError(400, 'UNSUPPORTED_BY_PROVIDER', 'Manual tx hash acceleration requires GMPay or Direct On-Chain gateway');
  }
  const sub = await client.submitTxHash(order.provider_trade_id || order.order_id, cleanHash);
  if (sub.ok && sub.status === 2) {
    fulfillBillingOrderOnce(appDb, order.order_id, {
      txHash: cleanHash,
      verifiedSource: 'gmpay_submit_tx_hash',
      nowMs: opts.nowMs,
    });
  }
  return getOrderStatus(appDb, user, oid, { client, nowMs: opts.nowMs, throttleMs: 0 });
}

export async function reconcilePendingOrdersOnce(
  appDb: DatabaseSync,
  opts: { client?: BepusdtClient; nowMs?: number; lookbackMinutes?: number } = {}
) {
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const client = opts.client ?? createBepusdtClient();
  const cutoffIso = new Date(nowMs - (opts.lookbackMinutes ?? 35) * 60 * 1000).toISOString();

  const pendingOrders = appDb.prepare(`
    SELECT * FROM billing_orders
    WHERE status = 'pending_order' AND created_at >= ?
    ORDER BY created_at ASC
    LIMIT 100
  `).all(cutoffIso) as unknown as BillingOrderRow[];

  let fulfilled = 0;
  let expired = 0;
  let errors = 0;

  for (const order of pendingOrders) {
    try {
      const q = await client.queryTransaction({ tradeId: order.provider_trade_id, orderId: order.order_id });
      if (q.paid || q.status === 2) {
        const res = fulfillBillingOrderOnce(appDb, order.order_id, {
          txHash: q.block_transaction_id,
          verifiedSource: 'reconciler_15s',
          nowMs,
        });
        if (res.fulfilled) fulfilled += 1;
      } else if (q.expired || q.status === 3 || Date.parse(order.expires_at) <= nowMs) {
        const r = appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE order_id = ? AND status = 'pending_order'`)
          .run(nowIso, order.order_id);
        if (Number(r.changes || 0) > 0) expired += 1;
      }
    } catch {
      errors += 1;
    }
  }

  const stale = appDb.prepare(`UPDATE billing_orders SET status = 'expired', updated_at = ? WHERE status = 'pending_order' AND expires_at <= ?`)
    .run(nowIso, nowIso);
  expired += Number(stale.changes || 0);

  return { scanned: pendingOrders.length, fulfilled, expired, errors };
}

export function listUserBillingOrders(appDb: DatabaseSync, userId: string, limit = 30) {
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  return (appDb.prepare(`
    SELECT * FROM billing_orders WHERE user_id = ? ORDER BY created_at DESC LIMIT ?
  `).all(userId, safeLimit) as unknown as BillingOrderRow[]).map((row) => ({
    ...row,
    is_mock: isMockBillingOrder(row),
  }));
}
