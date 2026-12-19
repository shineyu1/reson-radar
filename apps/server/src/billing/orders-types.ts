/**
 * Billing Order Types, Pricing Catalog & Non-Swallowed Billing Audit Writer.
 */

import type { DatabaseSync } from 'node:sqlite';
import { BEPUSDT_CONFIG, resolvePersonalCycleCatalog, type PersonalBillingCycle } from '@reson/core';
import { PLAN_QUOTAS } from '../middleware/auth-context.js';
import { SUPPORTED_TRADE_RAILS } from './bepusdt-client.js';

export const ORDER_TTL_MS = BEPUSDT_CONFIG.orderTtlMinutes * 60 * 1000;
export const MAX_ACTIVE_PENDING_ORDERS_PER_USER = BEPUSDT_CONFIG.maxPendingOrdersPerUser;
export const PLAN_RANK: Readonly<Record<string, number>> = Object.freeze({ free: 0, pro_personal: 1, pro_curator: 2 });

export interface BillingOrderRow {
  order_id: string;
  user_id: string;
  target_plan_code: 'pro_personal' | 'pro_curator';
  billing_cycle?: PersonalBillingCycle | string;
  duration_days: number;
  payment_provider: string;
  fiat: string;
  trade_type: string;
  chain: string;
  asset: string;
  list_price_usd: number;
  pay_amount: string;
  receive_address: string;
  provider_trade_id: string;
  tx_hash: string;
  status: 'pending_order' | 'paid' | 'expired' | 'cancelled' | 'manual_verified';
  verified_source: string;
  verified_by: string;
  admin_note: string;
  created_at: string;
  expires_at: string;
  verified_at: string;
  updated_at: string;
}

export function isMockBillingOrder(order: Partial<BillingOrderRow> | null | undefined): boolean {
  return Boolean(order && String(order.provider_trade_id || '').startsWith('bep_mock_'));
}

export function getPricingCatalog(env: Record<string, string | undefined> = process.env) {
  const personalCycles = resolvePersonalCycleCatalog(env);
  const monthlyPrice = personalCycles[0]?.price_usd ?? 29;
  const personalUsd = Number(env.PRO_PERSONAL_PRICE_USD || env.PLAN_PRO_PERSONAL_USD || monthlyPrice);
  const curatorUsd = Number(env.PRO_CURATOR_PRICE_USD || env.PLAN_PRO_CURATOR_USD || 99);
  return {
    currency: 'USD' as const,
    auto_renew: false as const,
    payment_method: 'stablecoin_one_time' as const,
    personal_cycles: personalCycles,
    tiers: [
      {
        plan_code: 'free',
        name_zh: '免费公开版',
        name_en: 'Free Public',
        price_usd: 0,
        duration_days: 0,
        auto_renew: false,
        quotas: { ...PLAN_QUOTAS.free },
      },
      {
        plan_code: 'pro_personal',
        name_zh: 'Pro 个人版',
        name_en: 'Pro Personal',
        price_usd: Number.isFinite(personalUsd) && personalUsd > 0 ? personalUsd : 29,
        duration_days: 30,
        auto_renew: false,
        recommended: true,
        quotas: { ...PLAN_QUOTAS.pro_personal },
      },
      {
        plan_code: 'pro_curator',
        name_zh: 'Pro 社群主 / 工作室版',
        name_en: 'Pro Curator / Studio',
        price_usd: Number.isFinite(curatorUsd) && curatorUsd > 0 ? curatorUsd : 99,
        duration_days: 30,
        auto_renew: false,
        quotas: { ...PLAN_QUOTAS.pro_curator },
      },
    ],
    rails: Object.values(SUPPORTED_TRADE_RAILS)
      .filter((r) => r.listed !== false)
      .map((r) => ({
        trade_type: r.trade_type,
        label: r.label,
        chain: r.chain,
        chain_label: r.chain_label,
        asset: r.asset,
        recommended: r.recommended,
        eta_seconds: r.eta_seconds,
      })),
  };
}

/**
 * Non-swallowed billing audit log writer. Throws if SQLite insert fails!
 */
export function writeBillingAudit(
  appDb: DatabaseSync,
  entry: {
    orderId: string;
    userId: string;
    eventType: string;
    actor?: string;
    payload?: Record<string, unknown>;
    nowIso?: string;
  }
): void {
  const createdAt = entry.nowIso || new Date().toISOString();
  appDb.prepare(`
    INSERT INTO billing_audit_logs (order_id, user_id, event_type, actor, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(
    String(entry.orderId || 'billing').trim(),
    String(entry.userId || 'system').trim(),
    String(entry.eventType || 'billing_event').trim(),
    String(entry.actor || 'system').trim(),
    JSON.stringify(entry.payload || {}),
    createdAt
  );
}
