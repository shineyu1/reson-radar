import { apiRequest } from './api-client';
import { adaptUserState, asArr, asNum, asStr, type AnyRec } from './adapters-domain';
import { adaptDeepResearchDossier } from './adapters-wave13';
import { sanitizeUserCopy } from './copy-guard';
import type {
  DailyActionPlan,
  DailyActionPlanItem,
  DeepResearchDossier,
  UserOutcomeVerdict,
  UserPlayProfile,
  UserProjectState,
} from '../types/api';

export async function saveUserPlayProfile(
  patch: Partial<Pick<UserPlayProfile, 'style' | 'preferred_chains' | 'max_entry_usd'>>
): Promise<{ play_profile: UserPlayProfile }> {
  const raw = await apiRequest<AnyRec>('/api/v1/auth/play-profile', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  const p = (raw.play_profile || raw.profile || raw) as AnyRec;
  return {
    play_profile: {
      style: (asStr(p.style, patch.style || 'all') as UserPlayProfile['style']),
      preferred_chains: asArr<string>(p.preferred_chains),
      max_entry_usd: asNum(p.max_entry_usd),
      updated_at: asStr(p.updated_at, new Date().toISOString()),
    },
  };
}

export async function submitProjectOutcome(
  handle: string,
  verdict: UserOutcomeVerdict,
  note?: string
): Promise<{ user_state: UserProjectState }> {
  const clean = handle.replace(/^@+/, '');
  const raw = await apiRequest<AnyRec>(
    `/api/v1/projects/${encodeURIComponent(clean)}/outcome`,
    {
      method: 'POST',
      body: JSON.stringify({ verdict, ...(note !== undefined ? { note } : {}) }),
    }
  );
  const adapted = adaptUserState(raw.user_state || raw);
  return {
    user_state: adapted || {
      is_tracked: true,
      is_skipped: false,
      action_status: 'watching',
      user_note: '',
      outcome_verdict: verdict,
      outcome_note: note || '',
    },
  };
}

export async function triggerProjectDeepResearch(
  handle: string,
  force = false
): Promise<{ deep_research: DeepResearchDossier | null; cached?: boolean }> {
  const clean = handle.replace(/^@+/, '');
  const raw = await apiRequest<AnyRec>(
    `/api/v1/projects/${encodeURIComponent(clean)}/deep-research`,
    {
      method: 'POST',
      body: JSON.stringify({ force }),
    }
  );
  return {
    deep_research: adaptDeepResearchDossier(raw.deep_research || raw.dossier || raw),
    cached: Boolean(raw.cached),
  };
}

const URGENCY_LABEL_MAP: Record<string, [string, string]> = {
  critical: ['安全预警', 'Critical'],
  urgent_24h: ['24h 临门', 'Due <24h'],
  urgent: ['紧急待办', 'Urgent'],
  new_stage: ['阶段更新', 'New Stage'],
  preview: ['明日预告', 'Preview'],
  today: ['今日待办', 'Today'],
};

export async function fetchDailyActionPlan(): Promise<DailyActionPlan> {
  const raw = await apiRequest<AnyRec>('/api/v1/delivery/daily-action-plan');
  const planObj = (raw.plan && typeof raw.plan === 'object' ? raw.plan : raw) as AnyRec;
  const rawItems = asArr<AnyRec>(planObj.must_do_items || planObj.must_do || planObj.items || planObj.tasks);
  const must_do: DailyActionPlanItem[] = rawItems.map((it) => {
    const urg = asStr(it.urgency || it.priority, 'today');
    const mappedUrg = URGENCY_LABEL_MAP[urg] || ['今日待办', 'Today'];
    return {
      handle: asStr(it.handle || it.project_handle).replace(/^@+/, ''),
      display_name: sanitizeUserCopy(asStr(it.display_name || it.name || it.handle)),
      chain: asStr(it.chain_label || it.chain || it.chain_slug) || null,
      grade: asStr(it.grade) ? asStr(it.grade).toUpperCase() : null,
      urgency: urg,
      urgency_label_zh: sanitizeUserCopy(asStr(it.urgency_label_zh || it.badge_zh, mappedUrg[0])),
      urgency_label_en: sanitizeUserCopy(asStr(it.urgency_label_en || it.badge_en, mappedUrg[1])),
      action_zh: sanitizeUserCopy(asStr(it.action_zh || it.action || it.summary_zh)),
      action_en: sanitizeUserCopy(asStr(it.action_en || it.action_zh || it.summary_en)),
      cost_label_zh: sanitizeUserCopy(asStr(it.cost_hint_zh || it.cost_label_zh || it.cost_badge_zh)) || null,
      est_minutes: asNum(it.est_minutes ?? it.minutes) ?? 2,
      source_url: asStr(it.source_url || it.entry_url) || null,
    };
  });
  const skipped = asNum(planObj.silent_count ?? planObj.skipped_count ?? planObj.quiet_count) ?? 0;
  return {
    generated_at: asStr(planObj.generated_at, new Date().toISOString()),
    date_label: asStr(planObj.date || planObj.date_label) || undefined,
    total_tracked: asNum(planObj.total_tracked) ?? must_do.length + skipped,
    must_do,
    skipped_count: skipped,
    estimated_minutes: asNum(planObj.estimated_minutes ?? planObj.total_minutes) ?? must_do.reduce((s, i) => s + i.est_minutes, 0),
    summary_zh: sanitizeUserCopy(asStr(planObj.estimated_cost_label_zh || planObj.summary_zh)) || undefined,
    summary_en: sanitizeUserCopy(asStr(planObj.estimated_cost_label_en || planObj.summary_en)) || undefined,
  };
}

export function sendDailyActionPlanToFeishu() {
  return apiRequest<{ sent?: boolean; delivered?: boolean; detail?: string; enqueued?: number }>(
    '/api/v1/delivery/daily-action-plan/send',
    { method: 'POST', body: JSON.stringify({}) }
  );
}
