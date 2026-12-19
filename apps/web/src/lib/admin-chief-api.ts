import { apiRequest } from './api-client';
import { ROUTE_KEY_LABELS } from './admin-labels';

type AnyRec = Record<string, unknown>;
const cleanHandle = (v: unknown) => String(v || '').trim().replace(/^@+/, '');
const asArr = (v: unknown): AnyRec[] => (Array.isArray(v) ? (v as AnyRec[]) : []);

export type ProactiveCardKind = 'fresh_alpha' | 'discourse_resonance' | 'urgent_window' | string;

export interface ProactiveActionCard {
  id: string;
  kind: ProactiveCardKind;
  handle: string;
  display_name: string;
  avatar_url?: string | null;
  grade: string;
  signal_score?: number | null;
  chain_slug?: string | null;
  chain_label: string;
  cost_label_zh: string;
  window_badge_zh?: string | null;
  headline_zh: string;
  prep_steps_zh: string[];
  website_url?: string | null;
  is_tracked?: boolean;
  scout_count?: number | null;
}

export interface ActiveWatchMandateItem {
  id: string;
  mandate_kind: 'spinoff_watch' | 'window_watch' | 'topic_rescope' | string;
  target_handle: string;
  chain_slug: string;
  pattern_text: string;
  instruction_zh: string;
  status: string;
  priority: number;
  triggered_count: number;
  expires_at: string | null;
  created_at: string;
}

export interface ActiveDynamicRuleItem {
  id: string;
  rule_kind: string;
  pattern: string;
  description_zh: string;
  enabled: boolean;
  hit_count: number;
  created_at: string;
}

export interface ActiveHypothesisBrief {
  id: string;
  project_handle: string;
  source_route: string;
  route_label_zh: string;
  hypothesis_text_zh: string;
  validation_criteria_zh: string;
  status: string;
  expires_at: string;
  updated_at: string;
}

export interface ChiefChatHistoryItem {
  id: string;
  role: 'owner' | 'chief' | string;
  content: string;
  created_at: string;
}

export interface ChiefAppliedActionItem {
  type: string;
  level?: string;
  summary_zh?: string;
  target_id?: string;
  requires_approval?: boolean;
}

export interface L0ToL4Counts {
  l1_raw_events: number;
  l1_scout_mentions: number;
  l2_pure_pretge_featured: number;
  l2_vetted_scouts: number;
  l3_active_hypotheses: number;
  l4_active_mandates: number;
  l4_active_rules: number;
}

export interface AdminProactiveInboxResponse {
  generated_at: string;
  l0_to_l4_counts: L0ToL4Counts;
  action_cards: ProactiveActionCard[];
  watch_mandates: ActiveWatchMandateItem[];
  dynamic_rules: ActiveDynamicRuleItem[];
  discourse_hypotheses: ActiveHypothesisBrief[];
  recent_chat: ChiefChatHistoryItem[];
}

export interface AdminChiefCommandResponse {
  ok: boolean;
  reply_zh: string;
  applied_actions: ChiefAppliedActionItem[];
  blocked_forbidden_count: number;
}

export const EMPTY_PROACTIVE_INBOX: AdminProactiveInboxResponse = {
  generated_at: '',
  l0_to_l4_counts: {
    l1_raw_events: 0, l1_scout_mentions: 0, l2_pure_pretge_featured: 0,
    l2_vetted_scouts: 0, l3_active_hypotheses: 0, l4_active_mandates: 0, l4_active_rules: 0,
  },
  action_cards: [], watch_mandates: [], dynamic_rules: [], discourse_hypotheses: [], recent_chat: [],
};

export async function fetchAdminProactiveInbox(adminToken?: string): Promise<AdminProactiveInboxResponse> {
  const raw = await apiRequest<AnyRec>('/api/v1/admin/proactive-inbox', { adminToken });
  const watch_mandates: ActiveWatchMandateItem[] = asArr(raw.watch_mandates).map((m, i) => ({
    id: String(m.id || `m-${i}`), mandate_kind: String(m.mandate_kind || 'spinoff_watch'),
    target_handle: cleanHandle(m.target_handle), chain_slug: String(m.chain_slug || ''),
    pattern_text: String(m.pattern_text || ''), instruction_zh: String(m.instruction_zh || m.pattern_text || ''),
    status: String(m.status || 'active'), priority: Number(m.priority ?? 90),
    triggered_count: Number(m.triggered_count ?? 0),
    expires_at: typeof m.expires_at === 'string' ? m.expires_at : null, created_at: String(m.created_at || ''),
  }));
  const dynamic_rules: ActiveDynamicRuleItem[] = asArr(raw.dynamic_rules).map((r, i) => ({
    id: String(r.id || `r-${i}`), rule_kind: String(r.rule_kind || r.kind || 'noise_pattern'),
    pattern: String(r.pattern || ''), description_zh: String(r.description_zh || r.description || r.label_zh || r.pattern || ''),
    enabled: r.enabled !== false && r.enabled !== 0, hit_count: Number(r.hit_count ?? 0), created_at: String(r.created_at || ''),
  }));
  const discourse_hypotheses: ActiveHypothesisBrief[] = asArr(raw.discourse_hypotheses).map((h, i) => {
    const route = String(h.source_route || 'scout_discourse_resonance');
    return {
      id: String(h.id || `h-${i}`), project_handle: cleanHandle(h.project_handle || h.handle),
      source_route: route, route_label_zh: String(h.route_label_zh || ROUTE_KEY_LABELS[route]?.zh || route),
      hypothesis_text_zh: String(h.hypothesis_text_zh || ''), validation_criteria_zh: String(h.validation_criteria_zh || ''),
      status: String(h.status || 'active'), expires_at: String(h.expires_at || ''), updated_at: String(h.updated_at || h.created_at || ''),
    };
  });
  const action_cards: ProactiveActionCard[] = asArr(raw.action_cards).map((c, i) => ({
    id: String(c.id || `c-${i}`), kind: String(c.kind || 'fresh_alpha'),
    handle: cleanHandle(c.handle || c.project_handle),
    display_name: String(c.display_name || cleanHandle(c.handle || c.project_handle) || '未命名项目'),
    avatar_url: typeof c.avatar_url === 'string' ? c.avatar_url : null,
    grade: String(c.grade || 'A').toUpperCase(),
    signal_score: typeof c.signal_score === 'number' ? c.signal_score : null,
    chain_slug: typeof c.chain_slug === 'string' ? c.chain_slug : null,
    chain_label: String(c.chain_label || c.chain || '待公布'), cost_label_zh: String(c.cost_label_zh || '待公布'),
    window_badge_zh: typeof c.window_badge_zh === 'string' && c.window_badge_zh.trim() ? c.window_badge_zh : null,
    headline_zh: String(c.headline_zh || c.one_liner_zh || ''),
    prep_steps_zh: Array.isArray(c.prep_steps_zh) ? c.prep_steps_zh.map((s) => String(s || '').trim()).filter(Boolean).slice(0, 3) : [],
    website_url: typeof c.website_url === 'string' && c.website_url.trim() ? c.website_url : null,
    is_tracked: Boolean(c.is_tracked), scout_count: typeof c.scout_count === 'number' ? c.scout_count : null,
  }));
  const recent_chat: ChiefChatHistoryItem[] = asArr(raw.recent_chat).map((m, i) => ({
    id: String(m.id || `chat-${i}`), role: String(m.role || 'owner'), content: String(m.content || ''), created_at: String(m.created_at || ''),
  }));
  const cnt = (raw.l0_to_l4_counts && typeof raw.l0_to_l4_counts === 'object' ? raw.l0_to_l4_counts : {}) as AnyRec;
  return {
    generated_at: String(raw.generated_at || ''),
    l0_to_l4_counts: {
      l1_raw_events: Number(cnt.l1_raw_events ?? cnt.l1_raw_evidence ?? 0),
      l1_scout_mentions: Number(cnt.l1_scout_mentions ?? 0),
      l2_pure_pretge_featured: Number(cnt.l2_pure_pretge_featured ?? cnt.l2_pure_pre_tge ?? 0),
      l2_vetted_scouts: Number(cnt.l2_vetted_scouts ?? cnt.l2_verified_scouts ?? 0),
      l3_active_hypotheses: Number(cnt.l3_active_hypotheses ?? discourse_hypotheses.length),
      l4_active_mandates: Number(cnt.l4_active_mandates ?? watch_mandates.length),
      l4_active_rules: Number(cnt.l4_active_rules ?? dynamic_rules.filter((r) => r.enabled).length),
    },
    action_cards, watch_mandates, dynamic_rules, discourse_hypotheses, recent_chat,
  };
}

export async function sendAdminChiefCommand(message: string, adminToken?: string): Promise<AdminChiefCommandResponse> {
  const res = await apiRequest<AnyRec>('/api/v1/admin/chief-command', {
    method: 'POST', body: JSON.stringify({ message }), adminToken,
  });
  const rawActs = Array.isArray(res.applied_actions) ? res.applied_actions : Array.isArray(res.actions) ? res.actions : [];
  const applied_actions: ChiefAppliedActionItem[] = rawActs.map((a) => {
    if (typeof a === 'string') return { type: a, level: 'L1', summary_zh: a };
    const r = (a || {}) as AnyRec;
    return {
      type: String(r.type || 'action'), level: typeof r.level === 'string' ? r.level : 'L1',
      summary_zh: typeof r.summary_zh === 'string' ? r.summary_zh : typeof r.label_zh === 'string' ? r.label_zh : undefined,
      target_id: typeof r.target_id === 'string' ? r.target_id : undefined,
      requires_approval: Boolean(r.requires_approval ?? r.requiresApproval),
    };
  });
  return {
    ok: res.ok !== false,
    reply_zh: String(res.reply_zh || res.replyText || res.reply || ''),
    applied_actions,
    blocked_forbidden_count: Number(res.blocked_forbidden_count ?? 0),
  };
}

export function cancelAdminWatchMandate(id: string, adminToken?: string) {
  return apiRequest<{ cancelled: boolean; id: string }>(
    `/api/v1/admin/watch-mandates/${encodeURIComponent(id)}/cancel`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export function disableAdminDynamicRule(id: string, adminToken?: string) {
  return apiRequest<{ disabled: boolean; id: string }>(
    `/api/v1/admin/dynamic-rules/${encodeURIComponent(id)}/disable`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}
