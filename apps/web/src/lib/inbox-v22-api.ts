/**
 * Reson V2.2 Inbox Zero API client & response adapters.
 * Unauthenticated (401/403) and network errors degrade silently with zero error toasts.
 */

import { ApiError, apiRequest } from './api-client';
import { invalidateSwrPrefix } from './api-swr-cache';
import { asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import { sanitizeUserCopy } from './copy-guard';
import type {
  InboxAction,
  InboxCounts,
  ProjectInboxActionResult,
  ProjectInboxBatchResult,
  ProjectSummary,
  UserInboxStatus,
} from '../types/api';

function normUserInboxStatus(raw: unknown): UserInboxStatus | undefined {
  const s = asStr(raw).toLowerCase();
  if (s === 'unread' || s === 'resurfaced' || s === 'seen' || s === 'muted') return s;
  return undefined;
}

export function extractProjectInboxFields(raw: AnyRec, locked: boolean): Partial<ProjectSummary> {
  if (locked) return {};
  const user_inbox_status = normUserInboxStatus(raw.user_inbox_status);
  const has_material_update =
    typeof raw.has_material_update === 'boolean'
      ? raw.has_material_update
      : undefined;
  const last_material_update_at = asStr(raw.last_material_update_at) || null;
  const material_update_reason_zh = sanitizeUserCopy(asStr(raw.material_update_reason_zh)) || null;
  const muted_at = asStr(raw.muted_at) || null;
  return {
    ...(user_inbox_status ? { user_inbox_status } : {}),
    ...(has_material_update !== undefined ? { has_material_update } : {}),
    ...(last_material_update_at ? { last_material_update_at } : { last_material_update_at: null }),
    ...(material_update_reason_zh ? { material_update_reason_zh } : { material_update_reason_zh: null }),
    ...(muted_at ? { muted_at } : { muted_at: null }),
  };
}

export function extractInboxCounts(raw: AnyRec, facetsObj?: AnyRec | null): InboxCounts | undefined {
  const src =
    raw.inbox_counts && typeof raw.inbox_counts === 'object'
      ? (raw.inbox_counts as AnyRec)
      : facetsObj?.inbox_counts && typeof facetsObj.inbox_counts === 'object'
        ? (facetsObj.inbox_counts as AnyRec)
        : null;
  if (!src) return undefined;
  const unread = Math.max(0, Math.floor(asNum(src.unread) ?? 0));
  const resurfaced = Math.max(0, Math.floor(asNum(src.resurfaced) ?? 0));
  const pending = Math.max(0, Math.floor(asNum(src.pending) ?? unread + resurfaced));
  const seen = Math.max(0, Math.floor(asNum(src.seen) ?? 0));
  const muted = Math.max(0, Math.floor(asNum(src.muted) ?? 0));
  const all = Math.max(0, Math.floor(asNum(src.all) ?? pending + seen));
  return { pending, unread, resurfaced, seen, muted, all };
}

function isAuthIgnoredError(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 401 || err.status === 403);
}

function fallbackStatusForAction(action: InboxAction): UserInboxStatus {
  if (action === 'seen') return 'seen';
  if (action === 'mute') return 'muted';
  return 'unread';
}

export async function postProjectInboxAction(
  handle: string,
  action: InboxAction,
): Promise<ProjectInboxActionResult> {
  const clean = String(handle || '').replace(/^@+/, '').trim();
  const fallbackStatus = fallbackStatusForAction(action);
  if (!clean || clean.startsWith('locked-')) {
    return {
      ok: false,
      handle: clean,
      user_inbox_status: fallbackStatus,
      last_seen_at: null,
      muted_at: null,
    };
  }
  try {
    const raw = await apiRequest<AnyRec>(`/api/v1/projects/${encodeURIComponent(clean)}/inbox`, {
      method: 'POST',
      body: JSON.stringify({ action }),
      timeoutMs: 7_000,
    });
    invalidateSwrPrefix('discover:');
    invalidateSwrPrefix('heavyweights:');
    return {
      ok: true,
      handle: asStr(raw.handle, clean),
      user_inbox_status: normUserInboxStatus(raw.user_inbox_status) ?? fallbackStatus,
      last_seen_at: asStr(raw.last_seen_at) || null,
      muted_at: asStr(raw.muted_at) || null,
    };
  } catch (err) {
    return {
      ok: false,
      skipped_auth: isAuthIgnoredError(err),
      handle: clean,
      user_inbox_status: fallbackStatus,
      last_seen_at: null,
      muted_at: null,
    };
  }
}

export async function postProjectInboxBatch(
  handles: ReadonlyArray<string>,
  action: InboxAction,
): Promise<ProjectInboxBatchResult> {
  const cleanHandles = Array.from(
    new Set(
      handles
        .map((h) => String(h || '').replace(/^@+/, '').trim())
        .filter((h) => Boolean(h) && !h.startsWith('locked-')),
    ),
  ).slice(0, 500);

  if (cleanHandles.length === 0) {
    return { ok: true, updated_count: 0, action, handles: [] };
  }

  try {
    const raw = await apiRequest<AnyRec>('/api/v1/projects/inbox/batch', {
      method: 'POST',
      body: JSON.stringify({ handles: cleanHandles, action }),
      timeoutMs: 9_000,
    });
    invalidateSwrPrefix('discover:');
    invalidateSwrPrefix('heavyweights:');
    const returnedHandles = asArr<string>(raw.handles);
    return {
      ok: asBool(raw.ok) || true,
      updated_count: asNum(raw.updated_count) ?? cleanHandles.length,
      action,
      handles: returnedHandles.length > 0 ? returnedHandles : cleanHandles,
    };
  } catch (err) {
    return {
      ok: false,
      skipped_auth: isAuthIgnoredError(err),
      updated_count: 0,
      action,
      handles: [],
    };
  }
}
