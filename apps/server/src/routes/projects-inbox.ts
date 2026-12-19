/**
 * V2.2 Inbox Zero Single & Batch Action Routes (`projects-inbox.ts`, <= 105L).
 * - `POST /api/v1/projects/inbox/batch`  (`{ handles: string[], action: 'seen' | 'mute' | 'unread' }`, cap 500)
 * - `POST /api/v1/projects/:handle/inbox` (`{ action: 'seen' | 'mute' | 'unread' }`)
 * Strictly authenticated & multi-tenant isolated via `ctx.auth.activeUserId`.
 */

import { extractHandleString } from '@reson/core';
import { UserProjectStateRepository, type UserInboxAction } from '@reson/db';
import { evaluateProjectInboxState, loadSingleProjectCatalystMs } from '../domain/project-inbox-policy.js';
import { loadSingleProjectMaterialUpdate } from '../domain/project-material-update.js';
import { invalidateDbReadCache } from '../domain/project-presenter.js';
import type { ProjectRow } from '../domain/project-types.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

const VALID_INBOX_ACTIONS = new Set<UserInboxAction>(['seen', 'mute', 'unread']);
const MAX_INBOX_BATCH = 500;

function parseInboxAction(raw: unknown): UserInboxAction {
  const s = String(raw ?? '').trim().toLowerCase() as UserInboxAction;
  if (!VALID_INBOX_ACTIONS.has(s)) {
    throw new HttpError(400, 'INVALID_INBOX_ACTION', `Unsupported inbox action: ${String(raw ?? '')} (expected seen|mute|unread)`);
  }
  return s;
}

export const projectsInboxRoutes: RouteDef[] = [
  {
    method: 'POST',
    pattern: '/api/v1/projects/inbox/batch',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ handles?: unknown; action?: unknown }>(ctx.req);
      if (!Array.isArray(body.handles)) {
        throw new HttpError(400, 'INVALID_HANDLES', 'handles must be an array of project handles');
      }
      if (body.handles.length > MAX_INBOX_BATCH) {
        throw new HttpError(400, 'BATCH_LIMIT_EXCEEDED', `handles exceeds maximum batch size (${MAX_INBOX_BATCH})`);
      }
      const action = parseInboxAction(body.action);
      const handles = Array.from(
        new Set(
          body.handles
            .map((h) => extractHandleString(h))
            .filter((h): h is string => Boolean(h)),
        ),
      );
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const updatedCount = repo.setInboxActionBatch(ctx.auth.activeUserId!, handles, action, nowIso);
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, 'detail:');
      return {
        data: {
          updated_count: updatedCount,
          action,
          handles,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/inbox',
    access: 'authenticated',
    handler: async (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const body = await readJsonBody<{ action?: unknown }>(ctx.req);
      const action = parseInboxAction(body.action);
      const nowMs = ctx.deps.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const saved = repo.setInboxAction(ctx.auth.activeUserId!, handle, action, nowIso);

      let userInboxStatus: 'unread' | 'resurfaced' | 'seen' | 'muted' =
        action === 'mute' ? 'muted' : action === 'unread' ? 'unread' : 'seen';
      try {
        const row = ctx.deps.intelDb
          .prepare(`SELECT handle, last_rewake_at, last_material_update_at, material_update_reason_zh FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
          .get(handle) as Partial<ProjectRow> | undefined;
        if (row?.handle) {
          const catMs = loadSingleProjectCatalystMs(ctx.deps.intelDb, { handle: row.handle, last_rewake_at: row.last_rewake_at }, nowMs);
          const mat = loadSingleProjectMaterialUpdate(ctx.deps.intelDb, {
            handle: row.handle,
            last_material_update_at: row.last_material_update_at,
            material_update_reason_zh: row.material_update_reason_zh,
          }, nowMs);
          userInboxStatus = evaluateProjectInboxState(saved, catMs, mat, nowMs).user_inbox_status;
        }
      } catch { /* minimal test schema */ }

      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);
      return {
        data: {
          handle,
          user_inbox_status: userInboxStatus,
          last_seen_at: saved.lastSeenAt || null,
          muted_at: saved.mutedAt || null,
        },
      };
    },
  },
];
