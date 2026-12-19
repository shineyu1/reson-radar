export type ProjectPoolLevel = 1 | 2 | 3 | 4;

export type RejectionCategory =
  | 'non_crypto_noise'
  | 'no_retail_reward'
  | 'inactive_stale'
  | 'post_tge_old'
  | 'risk_sybil_shell';

export interface BackingQualitySummary {
  backing_score: number;
  tier_label_zh: string;
  sniper_hunter_count: number;
  vc_founder_count: number;
  builder_bd_count: number;
  watery_count: number;
  cross_circle_count: number;
  summary_zh: string;
  watery_capped?: boolean;
}

export type RadarTier =
  | 'elite_hunter'
  | 'vc_ecosystem'
  | 'founder_builder'
  | 'probation_kol'
  | 'vault_only';

export interface WatcherScoreBreakdown {
  web3_purity?: number;
  role_base_score?: number;
  hit_win_score?: number;
  sniper_hygiene_delta?: number;
  shill_penalty?: number;
  identity?: number;
  hygiene?: number;
  accuracy?: number;
  earliness?: number;
  activity?: number;
  [key: string]: number | undefined;
}

export interface AdminSmartRadarSummary {
  active_radar_total: number;
  vault_only_total: number;
  elite_hunter?: number;
  vc_ecosystem?: number;
  founder_builder?: number;
  probation_kol?: number;
  by_tier: {
    elite_hunter: number;
    vc_ecosystem: number;
    founder_builder: number;
    probation_kol: number;
    vault_only: number;
  };
}

declare module './api' {
  interface ProjectSummary {
    backing_quality?: BackingQualitySummary | null;
    pool_level?: ProjectPoolLevel | null;
    rejection_category?: RejectionCategory | null;
    rejection_category_label_zh?: string | null;
    gate_reason?: string | null;
    intercept_reason?: string | null;
  }

  interface ProjectDetail {
    backing_quality?: BackingQualitySummary | null;
    pool_level?: ProjectPoolLevel | null;
    rejection_category?: RejectionCategory | null;
    rejection_category_label_zh?: string | null;
    gate_reason?: string | null;
    intercept_reason?: string | null;
  }
}
