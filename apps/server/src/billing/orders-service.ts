/**
 * Billing Order Creation (Single-User Atomic Lock + Max 2 Pending) & Atomic Idempotent Fulfillment.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { resolvePersonalCycleCatalog, resolveRequestedBillingCycle, type PersonalBillingCycle } from '@reson/core';
import { BillingGrowthRepository } from '@reson/db';
import { HttpError } from '../middleware/envelope.js';
import { computeUserPlanAndQuotas, type UserRow } from '../middleware/auth-context.js';
import {
  SUPPORTED_TRADE_RAILS,
  createBepusdtClient,
  getMockBepusdtOrder,
  normalizeTradeType,
  type BepusdtClient,
} from './bepusdt-client.js';
import { isGmpayClient } from './payment-factory.js';
import {
  MAX_ACTIVE_PENDING_ORDERS_PER_USER,
  ORDER_TTL_MS,
  PLAN_RANK,
  getPricingCatalog,
  isMockBillingOrder,
  writeBillingAudit,
  type BillingOrderRow,
} from './orders-types.js';

export * from './orders-types.js';
export {
  getOrderStatus,
  handleBepusdtWebhook,
  handleGmpayWebhook,
  listUserBillingOrders,
  mockPayBillingOrder,
  reconcilePendingOrdersOnce,
  submitOrderTxHash,
} from './orders-reconciler.js';

const createOrderUserLocks = new Map<string, Promise<unknown>>();

async function withUserOrderLock<T>(userId: string, taskFn: () => Promise<T>): Promise<T> {
  const lockKey = userId.trim();
  const prev = createOrderUserLocks.get(lockKey) ?? Promise.resolve();
  let releaseCurrent!: () => void;
  const gate = new Promise<void>((resolve) => { releaseCurrent = resolve; });
  const tail = prev.then(() => gate);
  createOrderUserLocks.set(lockKey, tail);
  try {
    await prev;
    return await taskFn();
  } finally {
    releaseCurrent();
    if (createOrderUserLocks.get(lockKey) === tail) createOrderUserLocks.delete(lockKey);
  }
}

export async function createBillingOrder(
  appDb: DatabaseSync,
  user: UserRow,
  input: {
    target_plan_code?: string;
    plan_code?: string;
    billing_cycle?: string;
    trade_type?: string;
    notify_url?: string;
    redirect_url?: string;
  } = {},
  opts: { client?: BepusdtClient; nowMs?: number; env?: Record<string, string | undefined> } = {}
) {
  if (!user?.id) throw new HttpError(401, 'UNAUTHORIZED', 'Authentication required');

  const env = opts.env ?? process.env;
  const nowMs = opts.nowMs ?? Date.now();
  const client = opts.client ?? createBepusdtClient();

  const rawPlan = String(input.target_plan_code || input.plan_code || 'pro_personal').trim().toLowerCase();
  const catalog = getPricingCatalog(env);
  let targetPlanCode: 'pro_personal' | 'pro_curator' = 'pro_personal';
  let billingCycle: PersonalBillingCycle = 'monthly';
  let durationDays = 30;
  let priceUsd = 29;

  if (rawPlan === 'pro_curator') {
    const curatorTier = catalog.tiers.find((t) => t.plan_code === 'pro_curator' && t.price_usd > 0);
    if (!curatorTier) throw new HttpError(400, 'INVALID_PLAN_CODE', `Invalid target_plan_code: ${rawPlan}`);
    targetPlanCode = 'pro_curator';
    durationDays = curatorTier.duration_days;
    priceUsd = curatorTier.price_usd;
  } else if (['pro_personal', 'pro_monthly', 'pro_quarterly', 'pro_yearly'].includes(rawPlan)) {
    billingCycle = resolveRequestedBillingCycle(input.billing_cycle, rawPlan);
    const cycles = resolvePersonalCycleCatalog(env);
    const matchedCycle = cycles.find((c) => c.cycle === billingCycle) ?? cycles[0]!;
    targetPlanCode = 'pro_personal';
    billingCycle = matchedCycle.cycle;
    durationDays = matchedCycle.duration_days;
    priceUsd = matchedCycle.price_usd;
  } else {
    throw new HttpError(400, 'INVALID_PLAN_CODE', `Invalid target_plan_code: ${rawPlan}`);
  }

  const railKey = normalizeTradeType(input.trade_type, { fallback: 'usdt.bep20' });
  const rail = SUPPORTED_TRADE_RAILS[railKey];
  if (!rail) throw new HttpError(400, 'UNSUPPORTED_TRADE_TYPE', `Unsupported payment rail: ${railKey}`);

  return withUserOrderLock(user.id, async () => {
    const pendingRows = appDb.prepare(`
      SELECT * FROM billing_orders WHERE user_id = ? AND status = 'pending_order' ORDER BY created_at DESC
    `).all(user.id) as unknown as BillingOrderRow[];

    const activePending = pendingRows.filter((row) => {
      const expMs = Date.parse(row.expires_at);
      return Number.isFinite(expMs) && expMs > nowMs;
    });

    const reusable = activePending.find(
      (row) =>
        row.target_plan_code === targetPlanCode &&
        Number(row.duration_days || 30) === durationDays &&
        normalizeTradeType(row.trade_type) === railKey
    );

    if (reusable) {
      const mockRec = isMockBillingOrder(reusable) ? getMockBepusdtOrder(reusable.provider_trade_id || reusable.order_id) : null;
      return {
        ...reusable,
        billing_cycle: reusable.billing_cycle || billingCycle,
        trade_type: railKey,
        chain_label: rail.chain_label,
        payment_url: mockRec?.payment_url || '',
        is_mock: isMockBillingOrder(reusable),
        auto_renew: false,
        reused: true,
      };
    }

    if (activePending.length >= MAX_ACTIVE_PENDING_ORDERS_PER_USER) {
      throw new HttpError(
        429,
        'TOO_MANY_PENDING_ORDERS',
        `Too many active pending orders (max ${MAX_ACTIVE_PENDING_ORDERS_PER_USER}). Complete or wait for an existing pending order to expire.`,
        { active_pending_count: activePending.length, max_pending_orders: MAX_ACTIVE_PENDING_ORDERS_PER_USER }
      );
    }

    const orderId = `ord_${Date.now().toString(36)}_${crypto.randomBytes(5).toString('hex')}`;
    const providerTag = isGmpayClient(client) ? 'gmpay' : 'bepusdt';
    const publicBase = String(env.PUBLIC_APP_URL || '').replace(/\/+$/, '');
    const defaultWebhookPath = providerTag === 'gmpay' ? '/api/v1/billing/webhook/gmpay' : '/api/v1/billing/webhook/bepusdt';
    const notifyUrl = input.notify_url || (providerTag === 'gmpay' ? env.GMPAY_NOTIFY_URL : env.BEPUSDT_NOTIFY_URL) || (publicBase ? `${publicBase}${defaultWebhookPath}` : '');
    const redirectUrl = input.redirect_url || env.BEPUSDT_REDIRECT_URL || (publicBase ? `${publicBase}/?billing=done` : '');

    const tx = await client.createTransaction({
      orderId,
      amount: priceUsd,
      fiat: 'USD',
      tradeType: railKey,
      notifyUrl,
      redirectUrl,
      timeout: Math.floor(ORDER_TTL_MS / 1000),
    });

    const createdAt = new Date(nowMs).toISOString();
    const expiresAt = new Date(nowMs + ORDER_TTL_MS).toISOString();
    const hasCycleCol = (appDb.prepare(`PRAGMA table_info(billing_orders)`).all() as Array<{ name?: string }>)
      .some((c) => String(c.name || '').toLowerCase() === 'billing_cycle');

    appDb.exec('BEGIN IMMEDIATE');
    try {
      if (hasCycleCol) {
        appDb.prepare(`
          INSERT INTO billing_orders (
            order_id, user_id, target_plan_code, billing_cycle, duration_days, payment_provider, fiat,
            trade_type, chain, asset, list_price_usd, pay_amount, receive_address,
            provider_trade_id, tx_hash, status, verified_source, verified_by, admin_note,
            created_at, expires_at, verified_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, ?, ?, '', 'pending_order', '', '', '', ?, ?, '', ?)
        `).run(
          orderId, user.id, targetPlanCode, billingCycle, durationDays, providerTag, railKey, rail.chain, rail.asset,
          priceUsd, String(tx.actual_amount || priceUsd), String(tx.token || ''),
          String(tx.trade_id || ''), createdAt, expiresAt, createdAt
        );
      } else {
        appDb.prepare(`
          INSERT INTO billing_orders (
            order_id, user_id, target_plan_code, duration_days, payment_provider, fiat,
            trade_type, chain, asset, list_price_usd, pay_amount, receive_address,
            provider_trade_id, tx_hash, status, verified_source, verified_by, admin_note,
            created_at, expires_at, verified_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, ?, ?, '', 'pending_order', '', '', '', ?, ?, '', ?)
        `).run(
          orderId, user.id, targetPlanCode, durationDays, providerTag, railKey, rail.chain, rail.asset,
          priceUsd, String(tx.actual_amount || priceUsd), String(tx.token || ''),
          String(tx.trade_id || ''), createdAt, expiresAt, createdAt
        );
      }

      writeBillingAudit(appDb, {
        orderId,
        userId: user.id,
        eventType: 'billing_order_created',
        actor: user.id,
        payload: {
          target_plan_code: targetPlanCode,
          billing_cycle: billingCycle,
          duration_days: durationDays,
          fiat: 'USD',
          trade_type: railKey,
          pay_amount: String(tx.actual_amount || priceUsd),
          provider_trade_id: String(tx.trade_id || ''),
        },
        nowIso: createdAt,
      });
      appDb.exec('COMMIT');
    } catch (err) {
      try { appDb.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }

    return {
      order_id: orderId,
      user_id: user.id,
      target_plan_code: targetPlanCode,
      billing_cycle: billingCycle,
      duration_days: durationDays,
      payment_provider: providerTag,
      fiat: 'USD',
      trade_type: railKey,
      chain: rail.chain,
      chain_label: rail.chain_label,
      asset: rail.asset,
      list_price_usd: priceUsd,
      pay_amount: String(tx.actual_amount || priceUsd),
      receive_address: String(tx.token || ''),
      provider_trade_id: String(tx.trade_id || ''),
      payment_url: String(tx.payment_url || ''),
      status: 'pending_order' as const,
      is_mock: Boolean(tx.mock || client.useMock),
      auto_renew: false,
      reused: false,
      created_at: createdAt,
      expires_at: expiresAt,
    };
  });
}

export function fulfillBillingOrderOnce(
  appDb: DatabaseSync,
  orderId: string,
  opts: {
    txHash?: string;
    verifiedSource?: string;
    verifiedBy?: string;
    adminNote?: string;
    allowExpired?: boolean;
    manual?: boolean;
    nowMs?: number;
  } = {}
) {
  const oid = String(orderId || '').trim();
  if (!oid) throw new HttpError(400, 'MISSING_ORDER_ID', 'Missing order_id');

  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const nextOrderStatus = opts.manual ? 'manual_verified' : 'paid';
  const cleanTx = String(opts.txHash || '').trim().slice(0, 128);
  const cleanSource = String(opts.verifiedSource || 'bepusdt_webhook').trim().slice(0, 48);
  const cleanBy = String(opts.verifiedBy || '').trim().slice(0, 64);
  const cleanNote = String(opts.adminNote || '').trim().slice(0, 240);

  appDb.exec('BEGIN IMMEDIATE');
  try {
    const statusClause = opts.allowExpired ? `status IN ('pending_order', 'expired')` : `status = 'pending_order'`;
    const updateRes = appDb.prepare(`
      UPDATE billing_orders
      SET status = ?,
          tx_hash = CASE WHEN ? != '' THEN ? ELSE tx_hash END,
          verified_source = ?,
          verified_by = ?,
          admin_note = CASE WHEN ? != '' THEN ? ELSE admin_note END,
          verified_at = ?,
          updated_at = ?
      WHERE order_id = ? AND ${statusClause}
    `).run(nextOrderStatus, cleanTx, cleanTx, cleanSource, cleanBy, cleanNote, cleanNote, nowIso, nowIso, oid);

    const currentOrder = appDb.prepare(`SELECT * FROM billing_orders WHERE order_id = ?`).get(oid) as unknown as BillingOrderRow | undefined;
    if (!currentOrder) {
      appDb.exec('COMMIT');
      throw new HttpError(404, 'ORDER_NOT_FOUND', `Order not found: ${oid}`);
    }

    if (Number(updateRes.changes || 0) !== 1) {
      appDb.exec('COMMIT');
      return {
        fulfilled: false,
        already_fulfilled: currentOrder.status === 'paid' || currentOrder.status === 'manual_verified',
        order: currentOrder,
      };
    }

    const user = appDb.prepare(`SELECT * FROM users WHERE id = ?`).get(currentOrder.user_id) as unknown as UserRow | undefined;
    if (!user) {
      appDb.exec('ROLLBACK');
      throw new HttpError(404, 'USER_NOT_FOUND', `Order user not found: ${currentOrder.user_id}`);
    }

    const durationDays = Math.max(1, Number(currentOrder.duration_days || 30));
    const currentPlan = computeUserPlanAndQuotas(user, nowMs);
    const existingExpMs = user.plan_expires_at ? Date.parse(user.plan_expires_at) : 0;
    const baseMs = currentPlan.is_pro && Number.isFinite(existingExpMs) && existingExpMs > nowMs ? existingExpMs : nowMs;
    const nextExpiresAt = new Date(baseMs + durationDays * 86400 * 1000).toISOString();

    const targetPlan = currentOrder.target_plan_code;
    const nextPlanCode =
      currentPlan.is_pro && (PLAN_RANK[currentPlan.plan_tier] ?? 0) > (PLAN_RANK[targetPlan] ?? 0)
        ? currentPlan.plan_tier
        : targetPlan;

    appDb.prepare(`UPDATE users SET plan_code = ?, plan_expires_at = ?, updated_at = ? WHERE id = ?`)
      .run(nextPlanCode, nextExpiresAt, nowIso, user.id);

    const subId = `sub_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    appDb.prepare(`
      INSERT INTO subscriptions (id, user_id, plan_code, status, starts_at, expires_at, order_id, created_at, updated_at)
      VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)
    `).run(subId, user.id, nextPlanCode, new Date(baseMs).toISOString(), nextExpiresAt, oid, nowIso, nowIso);

    appDb.prepare(`
      UPDATE user_delivery_channels
      SET tier = ?, delay_seconds = 0, updated_at = ?
      WHERE user_id = ? AND channel_type = 'telegram_official'
    `).run(nextPlanCode, nowIso, user.id);

    writeBillingAudit(appDb, {
      orderId: oid,
      userId: user.id,
      eventType: 'billing_order_fulfilled',
      actor: cleanBy || cleanSource,
      payload: {
        target_plan_code: targetPlan,
        next_plan_code: nextPlanCode,
        plan_expires_at: nextExpiresAt,
        duration_days: durationDays,
        verified_source: cleanSource,
        tx_hash: cleanTx,
      },
      nowIso,
    });

    appDb.exec('COMMIT');

    let affiliateCommissionUsd = 0;
    try {
      const rate = Number(process.env.AFFILIATE_COMMISSION_RATE || 0.30) || 0.30;
      const comm = new BillingGrowthRepository(appDb).accrueAffiliateCommissionOnce({
        orderId: oid,
        buyerUserId: user.id,
        amountUsd: Number(currentOrder.list_price_usd || 0),
        rate,
        nowIso,
      });
      if (comm) affiliateCommissionUsd = comm.commission_usd;
    } catch { /* non-blocking affiliate accrual */ }

    const feishuHook = String(process.env.FEISHU_BOSS_WEBHOOK_URL || '').trim();
    if (feishuHook && String(process.env.NODE_ENV || '').toLowerCase() !== 'test') {
      const buyer = user.x_username ? `@${user.x_username}` : user.display_name || user.email || user.id;
      const md = [
        `**实收金额**：$${currentOrder.pay_amount} ${currentOrder.asset}（${currentOrder.chain}）`,
        `**付款用户**：${buyer}`,
        `**开通周期**：${durationDays} 天（到期 ${nextExpiresAt.slice(0, 10)}）`,
        `**订单编号**：\`${oid}\``,
        cleanTx ? `**交易哈希**：\`${cleanTx}\`` : '',
      ].filter(Boolean).join('\n');
      void fetch(feishuHook, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          msg_type: 'interactive',
          card: {
            header: { title: { tag: 'plain_text', content: `💰 Reson 收到一笔 $${currentOrder.pay_amount} Pro 付款！` }, template: 'green' },
            elements: [{ tag: 'markdown', content: md }],
          },
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch(() => {});
    }

    return {
      fulfilled: true,
      already_fulfilled: false,
      order: currentOrder,
      user_id: user.id,
      plan_code: nextPlanCode,
      plan_expires_at: nextExpiresAt,
      affiliate_commission_usd: affiliateCommissionUsd,
    };
  } catch (err) {
    try { appDb.exec('ROLLBACK'); } catch { /* ignore */ }
    throw err;
  }
}
