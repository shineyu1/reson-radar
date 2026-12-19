import { apiRequest } from './api-client';
import { adaptDiscoverResponse } from './api-adapters';
import type {
  AdminErrorCenterResponse,
  AdminOrderRow,
  AdminRuntimeStatusResponse,
  AgentIssueRow,
  AgentTaskRow,
  DiscoverResponse,
  LangCode,
  OracleWinItem,
  SchedulerJobHealth,
  SkillVersionRow,
} from '../types/api';

type AnyRec = Record<string, unknown>;

function adaptSchedulerJob(j: AnyRec): SchedulerJobHealth {
  return {
    name: String(j.name || ''),
    interval_ms: Number(j.interval_ms || 0),
    running: typeof j.in_flight === 'boolean' ? j.in_flight : Boolean(j.running),
    run_count: Number(j.run_count || 0),
    last_run_at:
      typeof (j.last_finished_at || j.last_run_at) === 'string'
        ? String(j.last_finished_at || j.last_run_at)
        : null,
    last_status: j.last_error
      ? 'error'
      : Number(j.success_count || 0) > 0 || j.last_status === 'ok'
        ? 'ok'
        : 'idle',
    last_duration_ms: typeof j.last_duration_ms === 'number' ? j.last_duration_ms : null,
    last_error: typeof j.last_error === 'string' ? j.last_error : null,
  };
}

function adaptAgentIssueRow(it: AnyRec): AgentIssueRow {
  const title = typeof it.title === 'string' ? it.title.trim() : '';
  const detailObj = it.detail && typeof it.detail === 'object' ? (it.detail as AnyRec) : null;
  const detail =
    typeof it.detail === 'string'
      ? it.detail.trim()
      : typeof it.message === 'string'
        ? it.message.trim()
        : detailObj
          ? String(detailObj.error || detailObj.reason || detailObj.summary || detailObj.message || '').trim()
          : '';
  return {
    id: String(it.id || ''),
    severity: String(it.severity || 'warning'),
    source_agent: String(it.source_role || it.source_agent || it.agent_role || 'system'),
    code: String(it.category || it.code || it.issue_code || 'ISSUE'),
    message: title && detail && detail !== title ? `${title} — ${detail}` : title || detail,
    target_handle:
      typeof (it.project_handle || it.target_handle) === 'string'
        ? String(it.project_handle || it.target_handle)
        : null,
    resolved: it.status === 'resolved' || Boolean(it.resolved),
    created_at: String(it.created_at || ''),
  };
}

export async function fetchAdminDashboard(adminToken?: string): Promise<{
  orders: AdminOrderRow[];
  wins: OracleWinItem[];
  scheduler: SchedulerJobHealth[];
  agent_tasks: AgentTaskRow[];
  agent_issues: AgentIssueRow[];
  skill_versions: SkillVersionRow[];
}> {
  const [ordersRes, winsRes, schedRes, tasksRes, issuesRes, skillsRes] = await Promise.all([
    apiRequest<AnyRec>('/api/v1/admin/orders', { adminToken }),
    apiRequest<AnyRec>('/api/v1/admin/wins', { adminToken }),
    apiRequest<AnyRec>('/api/v1/admin/scheduler-health', { adminToken }),
    apiRequest<AnyRec>('/api/v1/admin/ai-company/tasks', { adminToken }),
    apiRequest<AnyRec>('/api/v1/admin/ai-company/issues', { adminToken }),
    apiRequest<AnyRec>('/api/v1/admin/ai-company/skills', { adminToken }),
  ]);

  const rawOrders = (Array.isArray(ordersRes.orders) ? ordersRes.orders : Array.isArray(ordersRes.items) ? ordersRes.items : []) as AnyRec[];
  const orders: AdminOrderRow[] = rawOrders.map((o) => {
    const st = String(o.status || 'pending');
    return {
      order_id: String(o.order_id || o.id || ''),
      user_email: typeof o.user_email === 'string' ? o.user_email : null,
      plan_tier: String(o.target_plan_code || o.plan_tier || o.plan_code || 'pro_personal'),
      chain_code: String(o.trade_type || o.chain_code || ''),
      amount_usd: Number(o.amount_usd ?? o.fiat_amount ?? o.amount ?? 0),
      actual_amount: String(o.pay_amount ?? o.actual_amount ?? o.amount_usd ?? o.amount ?? '0'),
      status: st === 'pending_order' ? 'pending' : st,
      created_at: String(o.created_at || ''),
    };
  });

  const rawWins = (Array.isArray(winsRes.wins) ? winsRes.wins : Array.isArray(winsRes.items) ? winsRes.items : []) as AnyRec[];
  const wins: OracleWinItem[] = rawWins.map((w, i) => ({
    id: String(w.win_id || w.id || `win-${i}`),
    handle: String(w.project_handle || w.handle || ''),
    display_name: String(w.display_name || w.project_handle || w.handle || ''),
    chain: typeof w.chain === 'string' ? w.chain : null,
    first_seen_at: String(w.first_seen_at || w.published_at || ''),
    first_seen_followers: typeof w.first_seen_followers === 'number' ? w.first_seen_followers : null,
    real_cost_zh: String(w.cost_summary_zh || w.real_cost_zh || '仅 Gas'),
    real_cost_en: typeof w.cost_summary_en === 'string' ? w.cost_summary_en : null,
    peak_multiple: String(w.multiplier_label || w.peak_multiple || '—'),
    verified_at: String(w.published_at || w.verified_at || ''),
    notes_zh: typeof w.case_summary_zh === 'string' ? w.case_summary_zh : null,
    notes_en: typeof w.case_summary_en === 'string' ? w.case_summary_en : null,
    evidence_url: typeof w.proof_tweet_url === 'string' ? w.proof_tweet_url : null,
  }));

  const rawJobs = (Array.isArray(schedRes.jobs) ? schedRes.jobs : Array.isArray(schedRes.tasks) ? schedRes.tasks : []) as AnyRec[];
  const scheduler: SchedulerJobHealth[] = rawJobs.map(adaptSchedulerJob);

  const rawTasks = (Array.isArray(tasksRes.tasks) ? tasksRes.tasks : Array.isArray(tasksRes.items) ? tasksRes.items : []) as AnyRec[];
  const agent_tasks: AgentTaskRow[] = rawTasks.map((t) => ({
    id: String(t.id || ''),
    role: String(t.assigned_role || t.role || 'analyst'),
    task_type: String(t.task_type || ''),
    target_handle: typeof t.target_handle === 'string' ? t.target_handle : null,
    chain_slug: typeof t.chain_slug === 'string' ? t.chain_slug : null,
    status: String(t.status || 'queued'),
    priority: Number(t.priority || 0),
    steps_used: typeof t.steps_used === 'number' ? t.steps_used : 0,
    max_steps: typeof t.max_steps === 'number' ? t.max_steps : undefined,
    created_at: String(t.created_at || ''),
    updated_at: typeof (t.finished_at || t.updated_at) === 'string' ? String(t.finished_at || t.updated_at) : null,
  }));

  const rawIssues = (Array.isArray(issuesRes.issues) ? issuesRes.issues : Array.isArray(issuesRes.items) ? issuesRes.items : []) as AnyRec[];
  const agent_issues: AgentIssueRow[] = rawIssues.map(adaptAgentIssueRow);

  const skill_versions: SkillVersionRow[] = [];
  if (Array.isArray(skillsRes.versions)) {
    for (const sv of skillsRes.versions as AnyRec[]) {
      skill_versions.push({
        id: String(sv.versionId || sv.version_id || sv.id || ''),
        skill_path: String(sv.skillPath || sv.skill_path || ''),
        version: Number(sv.version || 1),
        summary: String(sv.reason || sv.summary || ''),
        diff_text: String(sv.diff || sv.diff_text || ''),
        author_agent: String(sv.author || sv.author_agent || 'chief'),
        status: String(sv.status || 'active'),
        created_at: String(sv.createdAt || sv.created_at || ''),
      });
    }
  } else if (Array.isArray(skillsRes.items)) {
    for (const sk of skillsRes.items as AnyRec[]) {
      const sp = String(sk.relativePath || sk.skillPath || sk.skill_path || sk.name || '');
      const versions = Array.isArray(sk.versions) ? (sk.versions as AnyRec[]) : [];
      const mapped = versions.map((v, idx) => ({
        id: String(v.versionId || v.version_id || v.id || `${sp}-v${idx}`),
        skill_path: String(v.skillPath || sp),
        version: Number(v.version ?? idx),
        summary: String(v.reason || v.summary || sk.title || sp),
        diff_text: String(v.diff || v.diff_text || ''),
        author_agent: String(v.author || v.author_agent || 'chief'),
        status: idx === versions.length - 1 ? 'active' : 'superseded',
        created_at: String(v.createdAt || v.created_at || ''),
      }));
      mapped.reverse();
      skill_versions.push(...mapped);
    }
  }

  return { orders, wins, scheduler, agent_tasks, agent_issues, skill_versions };
}

export function verifyAdminOrder(orderId: string, adminToken?: string) {
  return apiRequest<{ verified?: boolean }>(`/api/v1/admin/orders/${encodeURIComponent(orderId)}/verify`, {
    method: 'POST',
    body: JSON.stringify({}),
    adminToken,
  });
}

export function publishAdminWin(
  payload: {
    handle: string;
    display_name: string;
    chain?: string;
    real_cost_zh: string;
    real_cost_en?: string;
    peak_multiple: string;
    notes_zh?: string;
    notes_en?: string;
    evidence_url?: string;
  },
  adminToken?: string
) {
  return apiRequest<{ win: OracleWinItem }>('/api/v1/admin/wins', {
    method: 'POST',
    body: JSON.stringify({
      project_handle: payload.handle,
      cost_type: 'platform_fee_only',
      cost_summary_zh: payload.real_cost_zh,
      cost_summary_en: payload.real_cost_en || payload.real_cost_zh,
      multiplier_label: payload.peak_multiple,
      case_summary_zh: payload.notes_zh || '',
      case_summary_en: payload.notes_en || payload.notes_zh || '',
      proof_tweet_url: payload.evidence_url || '',
    }),
    adminToken,
  });
}

export function triggerSchedulerJob(jobName: string, adminToken?: string) {
  return apiRequest<{ triggered?: boolean }>(
    `/api/v1/admin/scheduler/${encodeURIComponent(jobName)}/run`,
    { method: 'POST', adminToken }
  );
}

export function resolveAgentIssue(issueId: string, adminToken?: string) {
  return apiRequest<{ resolved?: boolean }>(
    `/api/v1/admin/ai-company/issues/${encodeURIComponent(issueId)}/resolve`,
    { method: 'POST', adminToken }
  );
}

export async function fetchAdminErrorCenter(adminToken?: string): Promise<AdminErrorCenterResponse> {
  const res = await apiRequest<AnyRec>('/api/v1/admin/error-center', { adminToken });
  const rawItems = (Array.isArray(res.items) ? res.items : Array.isArray(res.issues) ? res.issues : []) as AnyRec[];
  const items = rawItems.map(adaptAgentIssueRow);
  const rawCounts = res.counts_by_category && typeof res.counts_by_category === 'object'
    ? (res.counts_by_category as Record<string, unknown>)
    : null;
  const counts_by_category: Record<string, number> = {};
  if (rawCounts) {
    for (const [k, v] of Object.entries(rawCounts)) {
      counts_by_category[k] = Number(v || 0);
    }
  } else {
    for (const it of items) {
      counts_by_category[it.code] = (counts_by_category[it.code] || 0) + 1;
    }
  }
  const open_count =
    typeof res.open_count === 'number' ? res.open_count : items.filter((it) => !it.resolved).length;
  return { items, counts_by_category, open_count };
}

export function resolveAdminErrorIssue(id: string, adminToken?: string) {
  return apiRequest<{ resolved?: boolean }>(
    `/api/v1/admin/error-center/${encodeURIComponent(id)}/resolve`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export function resolveBulkAdminErrors(
  payload: { ids?: string[]; category?: string; all_open?: boolean },
  adminToken?: string
) {
  return apiRequest<{ resolved_count?: number; remaining_open_count?: number }>(
    '/api/v1/admin/error-center/resolve-bulk',
    { method: 'POST', body: JSON.stringify(payload), adminToken }
  );
}

export async function fetchAdminRuntimeStatus(adminToken?: string): Promise<AdminRuntimeStatusResponse> {
  const res = await apiRequest<AnyRec>('/api/v1/admin/runtime-status', { adminToken });
  const srv = (res.server && typeof res.server === 'object' ? res.server : {}) as AnyRec;
  const sched = (res.scheduler && typeof res.scheduler === 'object' ? res.scheduler : {}) as AnyRec;
  const ec = (res.error_center && typeof res.error_center === 'object' ? res.error_center : {}) as AnyRec;
  const loop = (res.autonomous_loop && typeof res.autonomous_loop === 'object' ? res.autonomous_loop : {}) as AnyRec;
  const jobs = (Array.isArray(sched.jobs) ? sched.jobs : []).map((j) => adaptSchedulerJob(j as AnyRec));
  const rawCats = ec.counts_by_category && typeof ec.counts_by_category === 'object'
    ? (ec.counts_by_category as Record<string, unknown>)
    : {};
  const counts_by_category: Record<string, number> = {};
  for (const [k, v] of Object.entries(rawCats)) counts_by_category[k] = Number(v || 0);
  const rawStatus = String(res.overall_status || 'healthy').toLowerCase();
  const overall_status: AdminRuntimeStatusResponse['overall_status'] =
    rawStatus === 'degraded' ? 'degraded' : rawStatus === 'warning' ? 'warning' : 'healthy';

  return {
    overall_status,
    server: {
      uptime_seconds: Number(srv.uptime_seconds || 0),
      memory_rss_mb: Number(srv.memory_rss_mb || 0),
      brain_engine: String(srv.brain_engine || 'mastra'),
      soul_verified: srv.soul_verified !== false,
    },
    scheduler: {
      total: Number(sched.total ?? jobs.length),
      enabled: Number(sched.enabled ?? jobs.length),
      jobs,
    },
    error_center: {
      open_count: Number(ec.open_count || 0),
      critical_count: Number(ec.critical_count || 0),
      error_count: Number(ec.error_count || 0),
      warn_count: Number(ec.warn_count || 0),
      counts_by_category,
    },
    autonomous_loop: {
      active_dynamic_rules: Number(loop.active_dynamic_rules || 0),
      scheduled_goals: Number(loop.scheduled_goals || 0),
      completed_goals_24h: Number(loop.completed_goals_24h || 0),
      owner_feedback_24h: Number(loop.owner_feedback_24h || 0),
      signal_pool_held: Number(loop.signal_pool_held || 0),
      signal_pool_pushed: Number(loop.signal_pool_pushed || 0),
      outbox_sent_24h: Number(loop.outbox_sent_24h || 0),
    },
  };
}

export {
  EMPTY_RL_DASHBOARD,
  EMPTY_RUNTIME_STATUS,
  decideAdminRlProposal,
  fetchAdminRlDashboard,
  triggerAdminRlBacktest,
} from './admin-rl-api';

export function rollbackSkillVersion(skillName: string, versionId: string, adminToken?: string) {
  return apiRequest<{ rolled_back?: boolean; restored_version?: number }>(
    `/api/v1/admin/ai-company/skills/${encodeURIComponent(skillName)}/rollback`,
    {
      method: 'POST',
      body: JSON.stringify({ version_id: versionId, skill_path: skillName }),
      adminToken,
    }
  );
}

export async function fetchAdminPoolProjects(
  pool: 'observation' | 'parked' | 'removed_7d',
  opts: { chain?: string; q?: string; sort?: string; limit?: number; offset?: number; lang?: LangCode } = {},
  adminToken?: string
): Promise<DiscoverResponse> {
  const qs = new URLSearchParams();
  qs.set('pool', pool);
  if (opts.chain && opts.chain !== 'all') qs.set('chain', opts.chain);
  if (opts.q?.trim()) qs.set('q', opts.q.trim());
  if (opts.sort) qs.set('sort', opts.sort);
  if (opts.limit) qs.set('limit', String(opts.limit));
  if (opts.offset) qs.set('offset', String(opts.offset));
  if (opts.lang) qs.set('lang', opts.lang);
  const raw = await apiRequest<AnyRec>(`/api/v1/admin/pools/enriched?${qs.toString()}`, { adminToken });
  return adaptDiscoverResponse(raw);
}

export function rescueAdminPoolProject(handle: string, adminToken?: string) {
  const clean = handle.replace(/^@+/, '').trim();
  return apiRequest<{ rescued: boolean; handle: string; pool_tier: string; grade: string }>(
    `/api/v1/admin/pools/${encodeURIComponent(clean)}/rescue`,
    { method: 'POST', body: JSON.stringify({}), adminToken }
  );
}

export function fetchAdminLabSettings(adminToken?: string): Promise<{ lab_enabled: boolean; updated_at: string }> {
  return apiRequest<{ lab_enabled: boolean; updated_at: string }>('/api/v1/admin/lab-settings', { adminToken });
}

export function updateAdminLabSettings(
  labEnabled: boolean,
  adminToken?: string
): Promise<{ lab_enabled: boolean; updated_at: string }> {
  return apiRequest<{ lab_enabled: boolean; updated_at: string }>('/api/v1/admin/lab-settings', {
    method: 'PATCH',
    body: JSON.stringify({ lab_enabled: labEnabled }),
    adminToken,
  });
}
