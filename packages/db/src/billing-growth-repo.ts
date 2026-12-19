/**
 * Wave 19 Billing Growth Repository (`billing-growth-repo.ts`, <270 lines).
 * Manages referral codes, first-touch referrer binding, atomic Pro redeem codes,
 * and idempotent 30% lifetime affiliate commissions in `app.db`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export type PaidPlanCode = 'pro_personal' | 'pro_curator';

export interface RedeemCodeRecord {
  code: string; plan_code: PaidPlanCode; duration_days: number; max_uses: number; used_count: number;
  note: string; created_by: string; expires_at: string; status: 'active' | 'revoked' | 'exhausted'; created_at: string; updated_at: string;
}
export interface CreateRedeemCodesInput {
  planCode: PaidPlanCode; durationDays: number; count?: number; maxUses?: number;
  customCode?: string; note?: string; expiresAt?: string; createdBy?: string; nowIso?: string;
}
export interface RedeemCodeResult { redeemed: true; code: string; planCode: PaidPlanCode; durationDays: number; planExpiresAt: string; }
export interface AffiliateCommissionRecord {
  id: string; referrer_user_id: string; referred_user_id: string; order_id: string; order_amount_usd: number;
  commission_rate: number; commission_usd: number; status: 'accrued' | 'paid_out' | 'void'; payout_note: string; created_at: string; updated_at: string;
}
export interface AccrueAffiliateCommissionInput { orderId: string; buyerUserId: string; amountUsd: number; rate?: number; nowIso?: string; }
export interface UserAffiliateSummary {
  referral_code: string; referral_url: string; commission_rate: number; referred_users_count: number; paid_orders_count: number;
  total_earned_usd: number; pending_payout_usd: number; paid_out_usd: number; recent_commissions: AffiliateCommissionRecord[];
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const DEFAULT_RATE = 0.30;

function randomChars(len: number): string {
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += CODE_CHARS[bytes[i] % CODE_CHARS.length];
  return out;
}

const roundUsd = (n: number): number => Math.round(n * 100) / 100;

function mapRedeemRow(r: Record<string, unknown>): RedeemCodeRecord {
  return {
    code: String(r.code), plan_code: String(r.plan_code) as PaidPlanCode, duration_days: Number(r.duration_days || 7),
    max_uses: Number(r.max_uses || 1), used_count: Number(r.used_count || 0), note: String(r.note || ''),
    created_by: String(r.created_by || 'owner'), expires_at: String(r.expires_at || ''),
    status: String(r.status || 'active') as RedeemCodeRecord['status'], created_at: String(r.created_at || ''), updated_at: String(r.updated_at || ''),
  };
}
function mapCommissionRow(r: Record<string, unknown>): AffiliateCommissionRecord {
  return {
    id: String(r.id), referrer_user_id: String(r.referrer_user_id), referred_user_id: String(r.referred_user_id),
    order_id: String(r.order_id), order_amount_usd: Number(r.order_amount_usd || 0),
    commission_rate: Number(r.commission_rate || DEFAULT_RATE), commission_usd: Number(r.commission_usd || 0),
    status: String(r.status || 'accrued') as AffiliateCommissionRecord['status'], payout_note: String(r.payout_note || ''),
    created_at: String(r.created_at || ''), updated_at: String(r.updated_at || ''),
  };
}

export class BillingGrowthRepository {
  constructor(private readonly db: DatabaseSync) {}

  private tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE;');
    try { const out = fn(); this.db.exec('COMMIT;'); return out; }
    catch (err) { try { this.db.exec('ROLLBACK;'); } catch { /* ignore */ } throw err; }
  }

  ensureUserReferralCode(userId: string, nowIso = new Date().toISOString()): string {
    const u = this.db.prepare('SELECT id, referral_code FROM users WHERE id = ? LIMIT 1').get(userId) as { id?: string; referral_code?: string } | undefined;
    if (!u?.id) throw new Error(`User not found: ${userId}`);
    if (u.referral_code) return String(u.referral_code);

    for (let i = 0; i < 16; i++) {
      const candidate = `AR${randomChars(6)}`;
      if (this.db.prepare('SELECT id FROM users WHERE UPPER(referral_code) = ? LIMIT 1').get(candidate)) continue;
      this.db.prepare("UPDATE users SET referral_code = ?, updated_at = ? WHERE id = ? AND referral_code = ''").run(candidate, nowIso, userId);
      const saved = this.db.prepare('SELECT referral_code FROM users WHERE id = ? LIMIT 1').get(userId) as { referral_code?: string } | undefined;
      if (saved?.referral_code) return String(saved.referral_code);
    }
    throw new Error('Failed to generate unique referral code');
  }

  findUserByReferralCode(code: string): { id: string; referral_code: string } | null {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return null;
    const row = this.db.prepare('SELECT id, referral_code FROM users WHERE UPPER(referral_code) = ? LIMIT 1').get(clean) as { id?: string; referral_code?: string } | undefined;
    return row?.id ? { id: String(row.id), referral_code: String(row.referral_code || clean) } : null;
  }

  bindUserReferrerOnce(userId: string, referralCode: string, nowIso = new Date().toISOString()): { bound: boolean; referrerUserId: string; reason?: string } {
    const u = this.db.prepare('SELECT id, referred_by_user_id FROM users WHERE id = ? LIMIT 1').get(userId) as { id?: string; referred_by_user_id?: string } | undefined;
    if (!u?.id) return { bound: false, referrerUserId: '', reason: 'user_not_found' };
    if (u.referred_by_user_id) return { bound: false, referrerUserId: String(u.referred_by_user_id), reason: 'already_bound' };

    const refUser = this.findUserByReferralCode(referralCode);
    if (!refUser) return { bound: false, referrerUserId: '', reason: 'code_not_found' };
    if (refUser.id === userId) return { bound: false, referrerUserId: '', reason: 'self_referral' };

    const refRow = this.db.prepare('SELECT referred_by_user_id FROM users WHERE id = ? LIMIT 1').get(refUser.id) as { referred_by_user_id?: string } | undefined;
    if (String(refRow?.referred_by_user_id || '') === userId) return { bound: false, referrerUserId: '', reason: 'circular_referral' };

    const res = this.db.prepare("UPDATE users SET referred_by_user_id = ?, referred_at = ?, updated_at = ? WHERE id = ? AND referred_by_user_id = ''").run(refUser.id, nowIso, nowIso, userId);
    if (Number(res.changes || 0) === 0) {
      const latest = this.db.prepare('SELECT referred_by_user_id FROM users WHERE id = ? LIMIT 1').get(userId) as { referred_by_user_id?: string } | undefined;
      return { bound: false, referrerUserId: String(latest?.referred_by_user_id || ''), reason: 'already_bound' };
    }
    return { bound: true, referrerUserId: refUser.id };
  }

  createRedeemCodes(input: CreateRedeemCodesInput): RedeemCodeRecord[] {
    const planCode: PaidPlanCode = input.planCode === 'pro_curator' ? 'pro_curator' : 'pro_personal';
    const durationDays = Math.max(1, Math.min(3650, Math.round(Number(input.durationDays || 7))));
    const count = Math.max(1, Math.min(200, Math.round(Number(input.count ?? 1))));
    const maxUses = Math.max(1, Math.min(10000, Math.round(Number(input.maxUses ?? 1))));
    const note = String(input.note || '').trim().slice(0, 200);
    const expiresAt = String(input.expiresAt || '').trim();
    const createdBy = String(input.createdBy || 'owner').trim() || 'owner';
    const nowIso = input.nowIso || new Date().toISOString();
    const customClean = String(input.customCode || '').trim().toUpperCase().replace(/[^A-Z0-9_-]/g, '');

    return this.tx(() => {
      const created: RedeemCodeRecord[] = [];
      const ins = this.db.prepare(
        `INSERT INTO redeem_codes (code, plan_code, duration_days, max_uses, used_count, note, created_by, expires_at, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'active', ?, ?)`,
      );
      for (let i = 0; i < count; i++) {
        let code = count === 1 && customClean ? customClean : '';
        for (let a = 0; !code && a < 16; a++) {
          const cand = `AR-${randomChars(4)}-${randomChars(4)}`;
          if (!this.db.prepare('SELECT code FROM redeem_codes WHERE UPPER(code) = ? LIMIT 1').get(cand)) code = cand;
        }
        if (!code) throw new Error('Failed to generate unique redeem code');
        ins.run(code, planCode, durationDays, maxUses, note, createdBy, expiresAt, nowIso, nowIso);
        created.push(mapRedeemRow(this.db.prepare('SELECT * FROM redeem_codes WHERE code = ? LIMIT 1').get(code) as Record<string, unknown>));
      }
      return created;
    });
  }

  listRedeemCodes(limit = 100): RedeemCodeRecord[] {
    const safeLimit = Math.max(1, Math.min(500, Math.round(limit)));
    return (this.db.prepare('SELECT * FROM redeem_codes ORDER BY created_at DESC, code ASC LIMIT ?').all(safeLimit) as Record<string, unknown>[]).map(mapRedeemRow);
  }

  revokeRedeemCode(code: string, nowIso = new Date().toISOString()): boolean {
    const clean = String(code || '').trim().toUpperCase();
    if (!clean) return false;
    return Number(this.db.prepare("UPDATE redeem_codes SET status = 'revoked', updated_at = ? WHERE UPPER(code) = ? AND status = 'active'").run(nowIso, clean).changes || 0) > 0;
  }

  redeemCodeForUser(userId: string, rawCode: string, nowMs = Date.now()): RedeemCodeResult {
    const cleanCode = String(rawCode || '').trim().toUpperCase();
    if (!cleanCode) throw new Error('Redeem code is required');
    const nowIso = new Date(nowMs).toISOString();

    return this.tx(() => {
      const user = this.db.prepare('SELECT id, plan_code, plan_expires_at FROM users WHERE id = ? LIMIT 1').get(userId) as { id?: string; plan_code?: string; plan_expires_at?: string } | undefined;
      if (!user?.id) throw new Error(`User not found: ${userId}`);
      const codeRow = this.db.prepare('SELECT * FROM redeem_codes WHERE UPPER(code) = ? LIMIT 1').get(cleanCode) as Record<string, unknown> | undefined;
      if (!codeRow) throw new Error('Redeem code not found');
      const rec = mapRedeemRow(codeRow);
      if (rec.status !== 'active') throw new Error(`Redeem code is ${rec.status}`);
      if (rec.expires_at && Date.parse(rec.expires_at) <= nowMs) throw new Error('Redeem code expired');
      if (rec.used_count >= rec.max_uses) throw new Error('Redeem code exhausted');
      if (this.db.prepare('SELECT id FROM redeem_code_redemptions WHERE code = ? AND user_id = ? LIMIT 1').get(rec.code, userId)) {
        throw new Error('User has already redeemed this code');
      }

      const curExpMs = Date.parse(String(user.plan_expires_at || '')) || 0;
      const curPlan = String(user.plan_code || 'free');
      const hasActivePro = (curPlan === 'pro_personal' || curPlan === 'pro_curator') && curExpMs > nowMs;
      const effectivePlan: PaidPlanCode = hasActivePro && curPlan === 'pro_curator' ? 'pro_curator' : rec.plan_code;
      const planExpiresAt = new Date((hasActivePro ? Math.max(nowMs, curExpMs) : nowMs) + rec.duration_days * 86_400_000).toISOString();
      const nextUsed = rec.used_count + 1;
      const nextStatus = nextUsed >= rec.max_uses ? 'exhausted' : 'active';
      const orderRef = `redeem:${rec.code}`;

      this.db.prepare('UPDATE redeem_codes SET used_count = ?, status = ?, updated_at = ? WHERE code = ?').run(nextUsed, nextStatus, nowIso, rec.code);
      this.db.prepare('INSERT INTO redeem_code_redemptions (code, user_id, plan_code, duration_days, redeemed_at) VALUES (?, ?, ?, ?, ?)').run(rec.code, userId, effectivePlan, rec.duration_days, nowIso);
      this.db.prepare('UPDATE users SET plan_code = ?, plan_expires_at = ?, updated_at = ? WHERE id = ?').run(effectivePlan, planExpiresAt, nowIso, userId);
      this.db.prepare(`INSERT INTO subscriptions (id, user_id, plan_code, status, starts_at, expires_at, order_id, created_at, updated_at) VALUES (?, ?, ?, 'active', ?, ?, ?, ?, ?)`)
        .run(`sub_rdm_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`, userId, effectivePlan, nowIso, planExpiresAt, orderRef, nowIso, nowIso);
      this.db.prepare('UPDATE user_delivery_channels SET delay_seconds = 0, tier = ?, updated_at = ? WHERE user_id = ?').run(effectivePlan, nowIso, userId);
      this.db.prepare(`INSERT INTO billing_audit_logs (order_id, user_id, event_type, actor, payload_json, created_at) VALUES (?, ?, 'redeem_code_applied', ?, ?, ?)`)
        .run(orderRef, userId, userId, JSON.stringify({ code: rec.code, planCode: effectivePlan, durationDays: rec.duration_days, planExpiresAt }), nowIso);

      return { redeemed: true, code: rec.code, planCode: effectivePlan, durationDays: rec.duration_days, planExpiresAt };
    });
  }

  accrueAffiliateCommissionOnce(input: AccrueAffiliateCommissionInput): AffiliateCommissionRecord | null {
    const orderId = String(input.orderId || '').trim();
    const buyerUserId = String(input.buyerUserId || '').trim();
    const amountUsd = Number(input.amountUsd || 0);
    const rate = input.rate !== undefined ? Number(input.rate) : DEFAULT_RATE;
    const nowIso = input.nowIso || new Date().toISOString();
    if (!orderId || !buyerUserId || !(amountUsd > 0) || !(rate > 0 && rate <= 1)) return null;

    const buyer = this.db.prepare('SELECT referred_by_user_id FROM users WHERE id = ? LIMIT 1').get(buyerUserId) as { referred_by_user_id?: string } | undefined;
    const referrerUserId = String(buyer?.referred_by_user_id || '').trim();
    const commissionUsd = roundUsd(amountUsd * rate);
    if (!referrerUserId || referrerUserId === buyerUserId || !(commissionUsd > 0)) return null;

    return this.tx(() => {
      const id = `aff_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      this.db.prepare(
        `INSERT INTO affiliate_commissions (id, referrer_user_id, referred_user_id, order_id, order_amount_usd, commission_rate, commission_usd, status, payout_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'accrued', '', ?, ?) ON CONFLICT(order_id) DO NOTHING`,
      ).run(id, referrerUserId, buyerUserId, orderId, roundUsd(amountUsd), rate, commissionUsd, nowIso, nowIso);
      const row = this.db.prepare('SELECT * FROM affiliate_commissions WHERE order_id = ? LIMIT 1').get(orderId) as Record<string, unknown> | undefined;
      if (!row) return null;
      const mapped = mapCommissionRow(row);
      this.db.prepare("UPDATE billing_orders SET referrer_user_id = ?, affiliate_commission_usd = ?, updated_at = ? WHERE order_id = ? AND (referrer_user_id = '' OR referrer_user_id = ?)")
        .run(mapped.referrer_user_id, mapped.commission_usd, nowIso, orderId, mapped.referrer_user_id);
      return mapped;
    });
  }

  getUserAffiliateSummary(userId: string, publicBaseUrl = '', nowIso = new Date().toISOString()): UserAffiliateSummary {
    const referralCode = this.ensureUserReferralCode(userId, nowIso);
    const base = String(publicBaseUrl || '').trim().replace(/\/+$/, '');
    const refCnt = this.db.prepare('SELECT COUNT(*) AS cnt FROM users WHERE referred_by_user_id = ?').get(userId) as { cnt?: number } | undefined;
    const agg = this.db.prepare(
      `SELECT COUNT(*) AS paid_orders_count, COALESCE(SUM(commission_usd), 0) AS total_earned_usd,
              COALESCE(SUM(CASE WHEN status = 'accrued' THEN commission_usd ELSE 0 END), 0) AS pending_payout_usd,
              COALESCE(SUM(CASE WHEN status = 'paid_out' THEN commission_usd ELSE 0 END), 0) AS paid_out_usd
       FROM affiliate_commissions WHERE referrer_user_id = ? AND status != 'void'`,
    ).get(userId) as { paid_orders_count?: number; total_earned_usd?: number; pending_payout_usd?: number; paid_out_usd?: number } | undefined;
    const recent = this.db.prepare('SELECT * FROM affiliate_commissions WHERE referrer_user_id = ? ORDER BY created_at DESC LIMIT 20').all(userId) as Record<string, unknown>[];

    return {
      referral_code: referralCode, referral_url: `${base}/?ref=${encodeURIComponent(referralCode)}`,
      commission_rate: DEFAULT_RATE, referred_users_count: Number(refCnt?.cnt || 0),
      paid_orders_count: Number(agg?.paid_orders_count || 0), total_earned_usd: roundUsd(Number(agg?.total_earned_usd || 0)),
      pending_payout_usd: roundUsd(Number(agg?.pending_payout_usd || 0)), paid_out_usd: roundUsd(Number(agg?.paid_out_usd || 0)),
      recent_commissions: recent.map(mapCommissionRow),
    };
  }

  listAdminAffiliateCommissions(status?: string, limit = 100): AffiliateCommissionRecord[] {
    const safeLimit = Math.max(1, Math.min(500, Math.round(limit)));
    const clean = String(status || '').trim().toLowerCase();
    const rows = clean && ['accrued', 'paid_out', 'void'].includes(clean)
      ? (this.db.prepare('SELECT * FROM affiliate_commissions WHERE status = ? ORDER BY created_at DESC LIMIT ?').all(clean, safeLimit) as Record<string, unknown>[])
      : (this.db.prepare('SELECT * FROM affiliate_commissions ORDER BY created_at DESC LIMIT ?').all(safeLimit) as Record<string, unknown>[]);
    return rows.map(mapCommissionRow);
  }

  markCommissionPaidOut(id: string, payoutNote: string, nowIso = new Date().toISOString()): AffiliateCommissionRecord | null {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const res = this.db.prepare("UPDATE affiliate_commissions SET status = 'paid_out', payout_note = ?, updated_at = ? WHERE id = ? AND status = 'accrued'")
      .run(String(payoutNote || '').trim().slice(0, 300), nowIso, cleanId);
    if (Number(res.changes || 0) === 0) return null;
    const row = this.db.prepare('SELECT * FROM affiliate_commissions WHERE id = ? LIMIT 1').get(cleanId) as Record<string, unknown> | undefined;
    return row ? mapCommissionRow(row) : null;
  }
}
