import { apiRequest } from './api-client';
import { invalidateSwrPrefix } from './api-swr-cache';
import { adaptUserState } from './adapters-domain';
import type { UserProjectFeedback, UserProjectFeedbackKind, UserProjectState } from '../types/api';

type AnyRec = Record<string, unknown>;

export async function markProjectViewed(handle: string): Promise<{ success: boolean; user_state?: UserProjectState | null }> {
  const clean = handle.replace(/^@+/, '').trim();
  const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/viewed`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
  invalidateSwrPrefix('discover:');
  return { success: Boolean(raw.success ?? true), user_state: adaptUserState(raw.user_state) };
}

export async function markProjectsReadBatch(handles: string[]) {
  const cleaned = Array.from(new Set(handles.map((h) => h.replace(/^@+/, '').trim()).filter(Boolean))).slice(0, 100);
  const res = await apiRequest<{ success: boolean; marked_count: number; handles: string[] }>('/api/v1/projects/mark-read-batch', {
    method: 'POST',
    body: JSON.stringify({ handles: cleaned }),
  });
  invalidateSwrPrefix('discover:');
  return res;
}

export async function submitProjectFeedback(
  handle: string,
  kind: UserProjectFeedbackKind,
  note?: string
): Promise<{ success: boolean; feedback: UserProjectFeedback; escalated_to_rl: boolean }> {
  const clean = handle.replace(/^@+/, '').trim();
  const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/feedback`, {
    method: 'POST',
    body: JSON.stringify({ kind, ...(note ? { note } : {}) }),
  });
  const fb = (raw.feedback && typeof raw.feedback === 'object' ? raw.feedback : {}) as AnyRec;
  return {
    success: Boolean(raw.success ?? true),
    feedback: {
      id: fb.id as string | number | undefined,
      project_handle: String(fb.project_handle || fb.projectHandle || clean),
      feedback_kind: (fb.feedback_kind || fb.feedbackKind || kind) as UserProjectFeedbackKind,
      note: typeof fb.note === 'string' ? fb.note : note,
      updated_at: typeof (fb.updated_at || fb.updatedAt) === 'string' ? String(fb.updated_at || fb.updatedAt) : undefined,
    },
    escalated_to_rl: Boolean(raw.escalated_to_rl),
  };
}

export async function manualTrackProject(payload: {
  input: string;
  category?: string;
  note?: string;
}): Promise<{ handle: string; created: boolean; user_state?: UserProjectState | null }> {
  const raw = await apiRequest<AnyRec>('/api/v1/projects/manual-track', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
  invalidateSwrPrefix('tracking:');
  invalidateSwrPrefix('discover:');
  invalidateSwrPrefix('heavyweights:');
  invalidateSwrPrefix('calendar:');
  return {
    handle: String(raw.handle || ''),
    created: Boolean(raw.created),
    user_state: adaptUserState(raw.user_state),
  };
}

export function reportMissingProject(payload: {
  input: string;
  category?: string;
  note?: string;
}) {
  return apiRequest<{ status: 'duplicate' | 'queued' | string; task_enqueued: boolean; report?: AnyRec }>(
    '/api/v1/projects/report-missing',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    }
  );
}
