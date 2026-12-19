/**
 * Wave 19 Admin Redeem Codes & 30% Curator Affiliate Ledger Routes (`<160L`).
 * Strictly `access: 'admin'` (Owner session or X-Admin-Token only).
 */

import { BillingGrowthRepository, type PaidPlanCode } from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export const adminBillingGrowthRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/redeem-codes',
    access: 'admin',
    handler: (ctx) => {
      const limit = Number(ctx.url.searchParams.get('limit') || 100);
      const items = new BillingGrowthRepository(ctx.deps.appDb).listRedeemCodes(limit);
      return { data: { items, total: items.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/redeem-codes',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        plan_code?: string;
        duration_days?: number;
        count?: number;
        max_uses?: number;
        custom_code?: string;
        note?: string;
        expires_at?: string;
      }>(ctx.req);
      const rawPlan = String(body.plan_code || 'pro_personal').trim().toLowerCase();
      if (rawPlan !== 'pro_personal' && rawPlan !== 'pro_curator') {
        throw new HttpError(400, 'INVALID_PLAN_CODE', `Unsupported plan_code: ${rawPlan}`);
      }
      const durationDays = Number(body.duration_days ?? 7);
      if (!Number.isFinite(durationDays) || durationDays < 1 || durationDays > 3650) {
        throw new HttpError(400, 'INVALID_DURATION_DAYS', 'duration_days must be between 1 and 3650');
      }
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      try {
        const codes = new BillingGrowthRepository(ctx.deps.appDb).createRedeemCodes({
          planCode: rawPlan as PaidPlanCode,
          durationDays,
          count: body.count !== undefined ? Number(body.count) : 1,
          maxUses: body.max_uses !== undefined ? Number(body.max_uses) : 1,
          customCode: body.custom_code,
          note: body.note,
          expiresAt: body.expires_at,
          createdBy: ctx.adminActor || ctx.auth.activeUserId || 'owner',
          nowIso,
        });
        return { status: 201, data: { items: codes, total: codes.length } };
      } catch (err) {
        throw new HttpError(400, 'CREATE_REDEEM_CODE_FAILED', err instanceof Error ? err.message : String(err));
      }
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/redeem-codes/:code/revoke',
    access: 'admin',
    handler: (ctx) => {
      const code = String(ctx.params.code || '').trim().toUpperCase();
      if (!code) throw new HttpError(400, 'INVALID_CODE', 'Code is required');
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const revoked = new BillingGrowthRepository(ctx.deps.appDb).revokeRedeemCode(code, nowIso);
      return { data: { revoked, code } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/affiliates',
    access: 'admin',
    handler: (ctx) => {
      const status = ctx.url.searchParams.get('status') || undefined;
      const limit = Number(ctx.url.searchParams.get('limit') || 100);
      const items = new BillingGrowthRepository(ctx.deps.appDb).listAdminAffiliateCommissions(status, limit);
      return { data: { items, total: items.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/affiliates/:id/mark-paid',
    access: 'admin',
    handler: async (ctx) => {
      const id = String(ctx.params.id || '').trim();
      if (!id) throw new HttpError(400, 'INVALID_COMMISSION_ID', 'Commission id is required');
      const body = await readJsonBody<{ payout_note?: string }>(ctx.req);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const updatedRec = new BillingGrowthRepository(ctx.deps.appDb).markCommissionPaidOut(
        id,
        String(body.payout_note || ''),
        nowIso,
      );
      return { data: { updated: Boolean(updatedRec), id, commission: updatedRec } };
    },
  },
];
