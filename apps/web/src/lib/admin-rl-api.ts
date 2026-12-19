import { apiRequest } from './api-client';
import { ROUTE_KEY_LABELS } from './admin-labels';
import type {
  AdminRlDashboardResponse,
  AdminRlHypothesisRow,
  AdminRlProposalItem,
  AdminRlRouteRoiItem,
  AdminRlSourceItem,
  AdminRuntimeStatusResponse,
  HypothesisStatus,
} from '../types/api';

type AnyRec = Record<string, unknown>;

export const EMPTY_RUNTIME_STATUS: AdminRuntimeStatusResponse = {
  overall_status: 'healthy',
  server: { uptime_seconds: 0, memory_rss_mb: 0, brain_engine: 'mastra', soul_verified: true },
  scheduler: { total: 0, enabled: 0, jobs: [] },
  error_center: { open_count: 0, critical_count: 0, error_count: 0, warn_count: 0, counts_by_category: {} },
  autonomous_loop: {
    active_dynamic_rules: 0,
    scheduled_goals: 0,
    completed_goals_24h: 0,
    owner_feedback_24h: 0,
    signal_pool_held: 0,
    signal_pool_pushed: 0,
    outbox_sent_24h: 0,
  },
};

export const EMPTY_RL_DASHBOARD: AdminRlDashboardResponse = {
  window_days: 7,
  generated_at: '',
  route_roi: [],
  hypothesis_stats: { total: 0, proposed: 0, active: 0, validated: 0, rejected: 0, abandoned: 0 },
  recent_hypotheses: [],
  pending_proposals: [],
  source_leaderboard: { top_sources: [], noisy_sources: [] },
};

function adaptSource(r: AnyRec): AdminRlSourceItem {
  return {
    handle: String(r.handle || r.source_handle || '').replace(/^@+/, ''),
    display_name: typeof r.display_name === 'string' ? r.display_name : undefined,
    tier: typeof r.tier === 'string' ? r.tier : undefined,
    early_hits: Number(r.early_hits || 0),
    sample_count: Number(r.sample_count || 0),
    noise_ratio: Number(r.noise_ratio || 0),
    wilson_score: typeof (r.wilson_score ?? r.wilson_score_95) === 'number'
      ? Number(r.wilson_score ?? r.wilson_score_95)
      : undefined,
    pinned_immune: Boolean(r.pinned_immune),
  };
}

export async function fetchAdminRlDashboard(
  windowDays: 7 | 30 = 7,
  adminToken?: string
): Promise<AdminRlDashboardResponse> {
  const res = await apiRequest<AnyRec>(`/api/v1/admin/rl-dashboard?window=${windowDays}`, { adminToken });
  const rawRoutes = Array.isArray(res.route_roi) ? (res.route_roi as AnyRec[]) : [];
  const route_roi: AdminRlRouteRoiItem[] = rawRoutes.map((r) => {
    const key = String(r.route_key || 'other');
    return {
      route_key: key,
      label_zh: String(r.label_zh || ROUTE_KEY_LABELS[key]?.zh || key),
      candidates_discovered: Number(r.candidates_discovered || 0),
      analyst_tasks_consumed: Number(r.analyst_tasks_consumed || 0),
      promoted_sa_count: Number(r.promoted_sa_count || 0),
      promoted_b_count: Number(r.promoted_b_count || 0),
      rejected_noise_count: Number(r.rejected_noise_count || 0),
      owner_good_count: Number(r.owner_good_count || 0),
      owner_noise_count: Number(r.owner_noise_count || 0),
      verified_wins_count: Number(r.verified_wins_count || 0),
      follower_2x_hits: Number(r.follower_2x_hits || 0),
      snr_roi_score: Number(r.snr_roi_score || 0),
    };
  });

  const stats = (res.hypothesis_stats && typeof res.hypothesis_stats === 'object' ? res.hypothesis_stats : {}) as AnyRec;
  const rawHyps = Array.isArray(res.recent_hypotheses) ? (res.recent_hypotheses as AnyRec[]) : [];
  const recent_hypotheses: AdminRlHypothesisRow[] = rawHyps.map((h) => {
    const routeKey = String(h.source_route || 'other');
    return {
      id: String(h.id || ''),
      project_handle: String(h.project_handle || '').replace(/^@+/, ''),
      source_route: routeKey,
      route_label_zh: String(h.route_label_zh || ROUTE_KEY_LABELS[routeKey]?.zh || routeKey),
      hypothesis_text_zh: String(h.hypothesis_text_zh || ''),
      validation_criteria_zh: String(h.validation_criteria_zh || ''),
      status: String(h.status || 'active') as HypothesisStatus,
      baseline_followers: Number(h.baseline_followers || 0),
      latest_followers: Number(h.latest_followers || 0),
      expires_at: String(h.expires_at || ''),
      reward_score: Number(h.reward_score || 0),
      outcome_note_zh: String(h.outcome_note_zh || ''),
      updated_at: String(h.updated_at || ''),
    };
  });

  const rawProps = Array.isArray(res.pending_proposals) ? (res.pending_proposals as AnyRec[]) : [];
  const pending_proposals: AdminRlProposalItem[] = rawProps.map((p) => ({
    id: String(p.id || ''),
    kind: String(p.kind || 'proposal'),
    target_handle: String(p.target_handle || p.project_handle || '').replace(/^@+/, ''),
    title_zh: String(p.title_zh || ''),
    summary_zh: String(p.summary_zh || ''),
    action_label_zh: String(p.action_label_zh || '批准执行'),
    tweet_draft_zh: typeof p.tweet_draft_zh === 'string' && p.tweet_draft_zh.trim() ? p.tweet_draft_zh : null,
    metrics: p.metrics && typeof p.metrics === 'object' ? (p.metrics as Record<string, string | number>) : undefined,
    created_at: String(p.created_at || ''),
  }));

  const lb = (res.source_leaderboard && typeof res.source_leaderboard === 'object' ? res.source_leaderboard : {}) as AnyRec;
  return {
    window_days: Number(res.window_days) === 30 ? 30 : 7,
    generated_at: String(res.generated_at || ''),
    route_roi,
    hypothesis_stats: {
      total: Number(stats.total || 0),
      proposed: Number(stats.proposed || 0),
      active: Number(stats.active || 0),
      validated: Number(stats.validated || 0),
      rejected: Number(stats.rejected || 0),
      abandoned: Number(stats.abandoned || 0),
    },
    recent_hypotheses,
    pending_proposals,
    source_leaderboard: {
      top_sources: (Array.isArray(lb.top_sources) ? (lb.top_sources as AnyRec[]) : []).map(adaptSource),
      noisy_sources: (Array.isArray(lb.noisy_sources) ? (lb.noisy_sources as AnyRec[]) : []).map(adaptSource),
    },
  };
}

export function decideAdminRlProposal(
  id: string,
  decision: 'approve' | 'reject',
  adminToken?: string
) {
  return apiRequest<{ id?: string; decision?: string; summary_zh?: string }>(
    `/api/v1/admin/rl-proposals/${encodeURIComponent(id)}/decide`,
    { method: 'POST', body: JSON.stringify({ decision }), adminToken }
  );
}

export function triggerAdminRlBacktest(adminToken?: string) {
  return apiRequest<{ backtest?: AnyRec; proposals?: AnyRec }>(
    '/api/v1/admin/rl-backtest/run',
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export type DynamicRuleKind = 'noise_pattern' | 'teaser_pattern' | 'actionable_pattern' | 'handle_mute';

export interface AdminPodHealthItem {
  id: string;
  name_zh: string;
  status: 'ok' | 'warn' | 'critical';
  headline_zh: string;
  metrics?: Record<string, unknown>;
  issues: string[];
}

export interface AdminRlHealthResponse {
  overall_status: 'ok' | 'warn' | 'critical';
  generated_at?: string;
  pods: AdminPodHealthItem[];
}

export interface AdminDynamicRuleItem {
  id: string;
  rule_kind: DynamicRuleKind | string;
  pattern: string;
  label_zh?: string;
  description_zh?: string;
  enabled: boolean;
  hit_count?: number;
  created_at?: string;
}

export async function fetchAdminRlHealth(adminToken?: string): Promise<AdminRlHealthResponse> {
  const res = await apiRequest<AnyRec>('/api/v1/admin/rl-health', { adminToken });
  const rawPods = Array.isArray(res.pods) ? (res.pods as AnyRec[]) : [];
  const pods: AdminPodHealthItem[] = rawPods.map((p) => {
    const st = String(p.status || 'ok').toLowerCase();
    return {
      id: String(p.id || ''),
      name_zh: String(p.name_zh || p.id || ''),
      status: st === 'critical' ? 'critical' : st === 'warn' ? 'warn' : 'ok',
      headline_zh: String(p.headline_zh || ''),
      metrics: p.metrics && typeof p.metrics === 'object' ? (p.metrics as Record<string, unknown>) : undefined,
      issues: Array.isArray(p.issues) ? p.issues.map((x) => String(x || '')).filter(Boolean) : [],
    };
  });
  const ov = String(res.overall_status || 'ok').toLowerCase();
  return {
    overall_status: ov === 'critical' ? 'critical' : ov === 'warn' ? 'warn' : 'ok',
    generated_at: typeof res.generated_at === 'string' ? res.generated_at : undefined,
    pods,
  };
}

export async function fetchAdminDynamicRules(adminToken?: string): Promise<AdminDynamicRuleItem[]> {
  const res = await apiRequest<AnyRec>('/api/v1/admin/dynamic-rules', { adminToken });
  const list = (Array.isArray(res.items) ? res.items : Array.isArray(res.rules) ? res.rules : Array.isArray(res) ? res : []) as AnyRec[];
  return list.map((r) => ({
    id: String(r.id || ''),
    rule_kind: String(r.rule_kind || r.kind || 'noise_pattern'),
    pattern: String(r.pattern || ''),
    label_zh: typeof r.label_zh === 'string' ? r.label_zh : typeof r.reason_zh === 'string' ? r.reason_zh : undefined,
    description_zh: typeof r.description_zh === 'string' ? r.description_zh : typeof r.instruction === 'string' ? r.instruction : undefined,
    enabled: r.enabled !== false && r.enabled !== 0,
    hit_count: typeof r.hit_count === 'number' ? r.hit_count : undefined,
    created_at: typeof r.created_at === 'string' ? r.created_at : undefined,
  }));
}

export function teachAdminRule(
  payload: { instruction: string; rule_kind?: DynamicRuleKind; pattern?: string },
  adminToken?: string
) {
  return apiRequest<{
    rule?: AnyRec;
    summary_zh?: string;
    retroactive_demoted_handles?: string[];
    skill_path?: string;
    skill_version?: number;
  }>(
    '/api/v1/admin/teach-rule',
    { method: 'POST', body: JSON.stringify(payload), adminToken }
  );
}

export function toggleAdminDynamicRule(id: string, adminToken?: string) {
  return apiRequest<{ id?: string; enabled?: boolean }>(
    `/api/v1/admin/dynamic-rules/${encodeURIComponent(id)}/toggle`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export type OwnerProjectVerdict = 'profit' | 'rekt' | 'noise';

export interface OwnerVerdictResponse {
  verdict: OwnerProjectVerdict;
  boosted_sources?: string[];
  penalized_sources?: string[];
  hypothesis_status?: string;
  pool_tier?: string;
  summary_zh?: string;
}

export function submitOwnerProjectVerdict(
  handle: string,
  verdict: OwnerProjectVerdict,
  note?: string,
  adminToken?: string
) {
  const clean = handle.replace(/^@+/, '').trim();
  return apiRequest<OwnerVerdictResponse>(
    `/api/v1/admin/projects/${encodeURIComponent(clean)}/verdict`,
    {
      method: 'POST',
      body: JSON.stringify({ verdict, ...(note ? { note } : {}) }),
      adminToken,
    }
  );
}
