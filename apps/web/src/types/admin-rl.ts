export type HypothesisStatus = 'proposed' | 'active' | 'validated' | 'rejected' | 'abandoned';

export interface AdminRlRouteRoiItem {
  route_key: string;
  label_zh: string;
  candidates_discovered: number;
  analyst_tasks_consumed: number;
  promoted_sa_count: number;
  promoted_b_count: number;
  rejected_noise_count: number;
  owner_good_count: number;
  owner_noise_count: number;
  verified_wins_count: number;
  follower_2x_hits: number;
  snr_roi_score: number;
}

export interface AdminRlHypothesisRow {
  id: string;
  project_handle: string;
  source_route: string;
  route_label_zh: string;
  hypothesis_text_zh: string;
  validation_criteria_zh: string;
  status: HypothesisStatus;
  baseline_followers: number;
  latest_followers: number;
  expires_at: string;
  reward_score: number;
  outcome_note_zh: string;
  updated_at: string;
}

export interface AdminRlProposalItem {
  id: string;
  kind: 'upgrade_chain_heat' | 'promote_hunter_s' | 'promote_win' | string;
  target_handle: string;
  title_zh: string;
  summary_zh: string;
  action_label_zh: string;
  tweet_draft_zh?: string | null;
  metrics?: Record<string, string | number>;
  created_at: string;
}

export interface AdminRlSourceItem {
  handle: string;
  display_name?: string;
  tier?: string;
  early_hits: number;
  sample_count: number;
  noise_ratio: number;
  wilson_score?: number;
  pinned_immune?: boolean;
}

export interface AdminRlDashboardResponse {
  window_days: 7 | 30;
  generated_at: string;
  route_roi: AdminRlRouteRoiItem[];
  hypothesis_stats: {
    total: number;
    proposed: number;
    active: number;
    validated: number;
    rejected: number;
    abandoned: number;
  };
  recent_hypotheses: AdminRlHypothesisRow[];
  pending_proposals: AdminRlProposalItem[];
  source_leaderboard: {
    top_sources: AdminRlSourceItem[];
    noisy_sources: AdminRlSourceItem[];
  };
}
