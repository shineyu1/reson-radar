/**
 * Billing Routes (`/api/v1/billing/*`):
 * - Real v03413/BEpusdt protocol (mandatory fiat:'USD', /pay/check-status/{trade_id}, 5 chains incl. usdt.bep20)
 * - Single-user atomic lock, max 2 pending orders, non-swallowed billing_audit_logs
 */

import { BillingGrowthRepository } from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import {
  createBillingOrder,
  getOrderStatus,
  getPricingCatalog,
  handleBepusdtWebhook,
  handleGmpayWebhook,
  listUserBillingOrders,
  mockPayBillingOrder,
  submitOrderTxHash,
} from '../billing/orders-service.js';
import type { RouteDef } from '../types.js';

export const billingRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/billing/pricing',
    access: 'public',
    handler: (ctx) => ({
      data: getPricingCatalog(ctx.deps.env),
    }),
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/orders',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        target_plan_code?: string;
        plan_code?: string;
        billing_cycle?: string;
        trade_type?: string;
      }>(ctx.req);
      const order = await createBillingOrder(ctx.deps.appDb, ctx.auth.user!, body, {
        client: ctx.deps.bepusdtClient,
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return { status: 201, data: { order } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/billing/orders',
    access: 'authenticated',
    handler: (ctx) => {
      const limit = Number(ctx.url.searchParams.get('limit') || 30);
      const orders = listUserBillingOrders(ctx.deps.appDb, ctx.auth.activeUserId!, limit);
      return { data: { items: orders, total: orders.length } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/billing/orders/:orderId/status',
    access: 'authenticated',
    handler: async (ctx) => {
      const res = await getOrderStatus(ctx.deps.appDb, ctx.auth.user!, ctx.params.orderId || '', {
        client: ctx.deps.bepusdtClient,
        nowMs: ctx.deps.nowFn(),
      });
      return { data: res };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/orders/:orderId/mock-pay',
    access: 'authenticated',
    handler: (ctx) => {
      const res = mockPayBillingOrder(ctx.deps.appDb, ctx.auth.user!, ctx.params.orderId || '', {
        nowMs: ctx.deps.nowFn(),
        nodeEnv: ctx.deps.env.NODE_ENV,
      });
      return { data: res };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/orders/:orderId/submit-tx-hash',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ tx_hash?: string; block_transaction_id?: string }>(ctx.req);
      const res = await submitOrderTxHash(
        ctx.deps.appDb,
        ctx.auth.user!,
        ctx.params.orderId || '',
        body.tx_hash || body.block_transaction_id || '',
        { client: ctx.deps.bepusdtClient, nowMs: ctx.deps.nowFn() },
      );
      return { data: res };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/webhook/bepusdt',
    access: 'public',
    handler: async (ctx) => {
      const payload = await readJsonBody<Record<string, unknown>>(ctx.req);
      const res = handleBepusdtWebhook(ctx.deps.appDb, payload, {
        apiToken: ctx.deps.env.BEPUSDT_API_TOKEN || ctx.deps.bepusdtClient.apiToken,
        nowMs: ctx.deps.nowFn(),
      });
      return {
        raw: {
          contentType: 'text/plain; charset=utf-8',
          body: res.text,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/webhook/gmpay',
    access: 'public',
    handler: async (ctx) => {
      const payload = await readJsonBody<Record<string, unknown>>(ctx.req);
      const res = handleGmpayWebhook(ctx.deps.appDb, payload, {
        secretKey: ctx.deps.env.GMPAY_SECRET_KEY || ctx.deps.env.BEPUSDT_API_TOKEN || ctx.deps.bepusdtClient.apiToken,
        nowMs: ctx.deps.nowFn(),
      });
      return {
        raw: {
          contentType: 'text/plain; charset=utf-8',
          body: res.text,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/redeem',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ code?: string }>(ctx.req);
      const code = String(body.code || '').trim();
      if (!code) throw new HttpError(400, 'INVALID_REDEEM_CODE', 'Redeem code is required');
      try {
        const res = new BillingGrowthRepository(ctx.deps.appDb).redeemCodeForUser(
          ctx.auth.activeUserId!,
          code,
          ctx.deps.nowFn(),
        );
        return {
          data: {
            redeemed: true,
            code: res.code,
            plan_code: res.planCode,
            duration_days: res.durationDays,
            plan_expires_at: res.planExpiresAt,
          },
        };
      } catch (err) {
        throw new HttpError(400, 'INVALID_REDEEM_CODE', err instanceof Error ? err.message : String(err));
      }
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/billing/affiliate',
    access: 'authenticated',
    handler: (ctx) => {
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const summary = new BillingGrowthRepository(ctx.deps.appDb).getUserAffiliateSummary(
        ctx.auth.activeUserId!,
        ctx.deps.env.PUBLIC_APP_URL || '',
        nowIso,
      );
      return { data: summary };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/billing/affiliate/bind',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ referral_code?: string }>(ctx.req);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const res = new BillingGrowthRepository(ctx.deps.appDb).bindUserReferrerOnce(
        ctx.auth.activeUserId!,
        String(body.referral_code || ''),
        nowIso,
      );
      return {
        data: {
          bound: res.bound,
          referrer_user_id: res.referrerUserId,
          reason: res.reason || '',
        },
      };
    },
  },
];
