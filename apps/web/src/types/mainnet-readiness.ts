export type ReadinessStepState = 'done' | 'active' | 'pending';
export type ReadinessLevel = 'early' | 'warming' | 'imminent' | 'live';

export interface ReadinessStepItem {
  index: 1 | 2 | 3 | 4 | 5;
  key: 'testnet' | 'infra' | 'contracts' | 'bridge' | 'mainnet';
  state: ReadinessStepState;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
}

export interface ReadinessUpdateItem {
  id: string;
  step: 1 | 2 | 3 | 4 | 5;
  headline_zh: string;
  headline_en: string;
  occurred_at: string;
  evidence_label_zh: string;
  evidence_label_en: string;
  evidence_url: string;
}

export interface ReadinessEvidenceItem {
  label_zh: string;
  label_en: string;
  detail: string;
  url: string;
  status: 'verified' | 'watching';
  checked_at: string;
}

export interface ChainReadinessSummary {
  completed_steps: number;
  total_steps: 5;
  level: ReadinessLevel;
  badge_zh: string;
  badge_en: string;
  short_hint_zh: string;
  short_hint_en: string;
  has_recent_activity: boolean;
  last_checked_at: string;
}

export interface ChainMainnetReadiness extends ChainReadinessSummary {
  slug: string;
  name: string;
  mainnet_chain_id: number | null;
  native_gas: string;
  public_rpc_url: string;
  bridge_url: string;
  explorer_url: string;
  faucet_url: string;
  bridge_one_way: boolean;
  verdict_zh: string;
  verdict_en: string;
  caution_zh: string;
  caution_en: string;
  action_tips_zh: string[];
  action_tips_en: string[];
  steps: ReadinessStepItem[];
  recent_updates: ReadinessUpdateItem[];
  evidence_items: ReadinessEvidenceItem[];
  monitored_sources_count: number;
}
