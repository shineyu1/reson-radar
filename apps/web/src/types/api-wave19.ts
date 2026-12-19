export interface QuickTradeLink {
  id: 'gmgn' | 'okx_dex' | 'fomo' | string;
  label_zh: string;
  label_en: string;
  url: string;
  has_referral: boolean;
}

export interface InboundEliteItem {
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  followers: number;
  elite_kind: 'smart_money_db' | 'external_tech_vc_elite' | string;
  authority_score: number;
  badge_zh: string;
  badge_en: string;
  credentials: string[];
  bio_excerpt?: string;
}

export interface RenameHistoryItem {
  old_handle: string;
  new_handle: string;
  detected_at?: string;
}

export interface SmartBackingGroupedCounts {
  vc_count: number;
  builder_official_count: number;
  hunter_count: number;
  external_elite_count: number;
}

export interface RedeemCodeResponse {
  redeemed: boolean;
  code: string;
  plan_code: 'pro_personal' | 'pro_curator' | string;
  duration_days: number;
  plan_expires_at: string;
}

export interface AdminRedeemCodeItem {
  code: string;
  plan_code: 'pro_personal' | 'pro_curator' | string;
  duration_days: number;
  max_uses: number;
  used_count: number;
  note: string;
  created_by: string;
  expires_at: string;
  status: 'active' | 'revoked' | 'exhausted' | string;
  created_at: string;
  updated_at: string;
}

export interface AdminAffiliateCommissionItem {
  id: string;
  referrer_user_id: string;
  referred_user_id: string;
  order_id: string;
  order_amount_usd: number;
  commission_rate: number;
  commission_usd: number;
  status: 'accrued' | 'paid_out' | 'void' | string;
  payout_note: string;
  created_at: string;
  updated_at: string;
}

export interface UserAffiliateSummary {
  referral_code: string;
  referral_url: string;
  commission_rate: number;
  referred_users_count: number;
  paid_orders_count: number;
  total_earned_usd: number;
  pending_payout_usd: number;
  paid_out_usd: number;
  recent_commissions: AdminAffiliateCommissionItem[];
}

declare module './api' {
  interface ProjectSummary {
    is_official_icm?: boolean;
    icm_score?: number;
    cashtag?: string;
    contract_address?: string;
    contract_chain?: string;
    inbound_elites?: InboundEliteItem[];
    rename_history?: RenameHistoryItem[];
    trade_links?: QuickTradeLink[];
    pulse_locked_for_free?: boolean;
  }
}
