export type UserPlayStyle = 'all' | 'zero_cost' | 'boutique_single' | 'multi_wallet_studio';

export interface UserPlayProfile {
  style: UserPlayStyle;
  preferred_chains: string[];
  max_entry_usd: number | null;
  updated_at: string;
}

export type UserOutcomeVerdict = '' | 'profit' | 'rekt' | 'noise';

export type DetectiveVerdictBadge = 'verified_alpha' | 'cautious_watch' | 'pua_warning' | 'high_risk';

export interface DeepResearchDossier {
  handle: string;
  verdict_badge: DetectiveVerdictBadge;
  pua_risk_level: 'low' | 'medium' | 'high';
  summary_zh: string;
  summary_en: string;
  docs_findings_zh: string;
  docs_findings_en: string;
  onchain_check_zh: string;
  onchain_check_en: string;
  team_check_zh: string;
  team_check_en: string;
  anti_pua_zh: string;
  anti_pua_en: string;
  red_flags_zh: string[];
  red_flags_en: string[];
  green_flags_zh: string[];
  green_flags_en: string[];
  sources: Array<{ label: string; url: string }>;
  verified_at: string;
  used_llm: boolean;
}

export interface DailyActionPlanItem {
  handle: string;
  display_name: string;
  chain?: string | null;
  grade?: string | null;
  urgency: 'critical' | 'urgent' | 'today' | 'update' | string;
  urgency_label_zh: string;
  urgency_label_en: string;
  action_zh: string;
  action_en: string;
  cost_label_zh?: string | null;
  est_minutes: number;
  source_url?: string | null;
}

export interface DailyActionPlan {
  generated_at: string;
  date_label?: string;
  total_tracked: number;
  must_do: DailyActionPlanItem[];
  skipped_count: number;
  estimated_minutes: number;
  summary_zh?: string;
  summary_en?: string;
}
