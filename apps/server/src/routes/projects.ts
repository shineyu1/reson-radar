/**
 * Projects, Tracking State, Search, Instant Research (`⌘K`) & Export Routes.
 * - Single-truth 7-control orthogonal filtering
 * - Backend true field-stripping Free paywall (48h locked / >72h open)
 * - Strict multi-tenant `WHERE user_id = ?` state updates + private-key/mnemonic note blocker
 * - `POST /api/v1/projects/research-now` enqueues/runs BrainAdapter.runAnalystTask
 */

import crypto from 'node:crypto';
import {
  AGENT_STEP_BUDGETS,
  extractHandleString,
  normalizeUserSearchQuery,
  redactSecrets,
  type ProgressCapsule,
  type UserWorkState,
} from '@reson/core';
import { UserProjectStateRepository } from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { verifyStrictAdminAccess } from '../middleware/security-guards.js';
import { exportUserTracking, getProjectDetailProjected, invalidateDbReadCache, listProjectsWithFilters } from '../domain/project-presenter.js';
import { parseDiscoverQuery } from '../domain/v3-project-filters.js';
import { enrichTrackingItemsWithSparklines } from '../domain/tracking-telemetry-service.js';
import { withDbReadCache } from '../domain/read-cache.js';
import { listHeavyweightProjects } from '../domain/heavyweights-presenter.js';
import { listOfficialIcmProjects } from '../domain/icm-presenter.js';
import { searchProjectsUniversal } from '../domain/project-search.js';
import { unfreezeProjectOnUserTrack } from '../scheduler/lifecycle-revive.js';
import type { RouteDef } from '../types.js';

const PRIVATE_KEY_64HEX_RE = /(?:^|[^0-9a-fA-F])(?:0x)?[0-9a-fA-F]{64}(?:$|[^0-9a-fA-F])/;
const PEM_KEY_RE = /-----BEGIN\s+(?:[A-Z0-9 ]+\s+)?PRIVATE\s+KEY-----/i;
const SOLANA_SECRET_RE = /(?:^|[\s,;:"'()[\]{}])([1-9A-HJ-NP-Za-km-z]{87,88})(?=$|[\s,;:"'()[\]{}])/;
const MNEMONIC_12_24_RE = /(?:^|[\s,;:"'()[\]{}])([a-z]{3,10}(?:\s+[a-z]{3,10}){11}(?:(?:\s+[a-z]{3,10}){12})?)(?=$|[\s,;:"'()[\]{}.!?])/;

export function detectUnsafeSecretInNote(note: string): { unsafe: boolean; reason: string; message: string } {
  const text = String(note || '');
  if (!text.trim()) return { unsafe: false, reason: '', message: '' };
  if (PEM_KEY_RE.test(text) || PRIVATE_KEY_64HEX_RE.test(text) || SOLANA_SECRET_RE.test(text)) {
    return { unsafe: true, reason: 'private_key', message: '检测到疑似私钥材料，已禁止保存在个人备注中' };
  }
  const m = text.match(MNEMONIC_12_24_RE);
  if (m?.[1]) {
    const len = m[1].trim().split(/\s+/).length;
    if (len === 12 || len === 24) {
      return { unsafe: true, reason: 'mnemonic_phrase', message: '检测到疑似 12/24 词助记词，已禁止保存在个人备注中' };
    }
  }
  return { unsafe: false, reason: '', message: '' };
}

function normalizeWorkState(raw: unknown): UserWorkState | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim().toLowerCase();
  if (s === 'following') return 'tracking';
  if (s === 'archived') return 'skipped';
  if (['inbox', 'tracking', 'participated', 'claimable', 'claimed', 'stopped', 'skipped'].includes(s)) {
    return s as UserWorkState;
  }
  throw new HttpError(400, 'INVALID_WORK_STATE', `Unsupported work_state: ${s}`);
}

function normalizeCapsule(raw: unknown): ProgressCapsule | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const s = String(raw).trim().toLowerCase();
  if (s === 'joined') return 'participated';
  if (['watching', 'participated', 'claimable', 'claimed', 'stopped'].includes(s)) {
    return s as ProgressCapsule;
  }
  throw new HttpError(400, 'INVALID_PROGRESS_CAPSULE', `Unsupported progress_capsule: ${s}`);
}

function dispatchDiscoverOrIcm(ctx: Parameters<RouteDef['handler']>[0]) {
  const parsed = parseDiscoverQuery(ctx);
  if (parsed.tab === 'icm') {
    const key = `icm:${parsed.ecosystem || ''}:${parsed.sort || ''}:${parsed.q || ''}:${parsed.skipped ? 1 : 0}:${parsed.offset}:${parsed.limit}:${parsed.lang}:${parsed.isPro ? 1 : 0}:${parsed.userId || ''}`;
    return withDbReadCache(ctx.deps.intelDb, key, 300_000, parsed.nowMs ?? ctx.deps.nowFn(), () =>
      listOfficialIcmProjects(ctx.deps.appDb, ctx.deps.intelDb, {
        chain: parsed.ecosystem, sort: parsed.sort, q: parsed.q, skipped: parsed.skipped,
        limit: parsed.limit, offset: parsed.offset, lang: parsed.lang, isPro: parsed.isPro,
        userId: parsed.userId, nowMs: parsed.nowMs, env: parsed.env,
      })
    );
  }
  return listProjectsWithFilters(ctx.deps.appDb, ctx.deps.intelDb, parsed);
}

export const projectRoutes: RouteDef[] = [
  { method: 'GET', pattern: '/api/v1/projects', access: 'public', handler: (ctx) => ({ data: dispatchDiscoverOrIcm(ctx) }) },
  { method: 'GET', pattern: '/api/v1/discover', access: 'public', handler: (ctx) => ({ data: dispatchDiscoverOrIcm(ctx) }) },
  {
    method: 'GET',
    pattern: '/api/v1/tracking',
    access: 'authenticated',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const nowMs = ctx.deps.nowFn();
      const res = listProjectsWithFilters(ctx.deps.appDb, ctx.deps.intelDb, {
        tab: 'tracking', limit: Number(sp.get('limit') || 100), offset: Number(sp.get('offset') || 0),
        lang: ctx.auth.lang, isPro: ctx.auth.is_pro, userId: ctx.auth.activeUserId, nowMs,
      });
      return { data: { ...res, items: enrichTrackingItemsWithSparklines(ctx.deps.intelDb, res.items as Array<Record<string, unknown>>, nowMs) } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/research-now',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        handle?: string;
        chain_slug?: string;
        dry_run?: boolean;
        note?: string;
        tweet_text?: string;
        poster_urls?: string[];
        video_urls?: string[];
      }>(ctx.req);
      const parsedInput = normalizeUserSearchQuery(body.handle);
      const handle = parsedInput.extractedHandle || extractHandleString(parsedInput.normalizedQuery || body.handle);
      if (!handle) {
        throw new HttpError(400, 'INVALID_HANDLE', 'Valid X handle (1..30 alphanumeric/underscore) is required');
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const taskId = `task_rn_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
      const taskRecord = {
        id: taskId, taskType: 'research_now', assignedRole: 'analyst' as const, targetHandle: handle,
        chainSlug: String(body.chain_slug || '').trim().toLowerCase() || undefined, priority: 95,
        maxSteps: AGENT_STEP_BUDGETS.analyst_deep.maxSteps, timeoutMs: AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
        payload: {
          requested_by: ctx.auth.activeUserId, dry_run: Boolean(body.dry_run),
          ...(body.note ? { note: String(body.note).slice(0, 1200) } : {}),
          ...(body.tweet_text ? { tweet_text: String(body.tweet_text).slice(0, 1600) } : {}),
          ...(Array.isArray(body.poster_urls) ? { poster_urls: body.poster_urls.slice(0, 4) } : {}),
          ...(Array.isArray(body.video_urls) ? { video_urls: body.video_urls.slice(0, 4) } : {}),
        },
        createdAt: nowIso,
      };
      ctx.deps.intelDb.prepare(`
        INSERT INTO agent_tasks (
          id, task_type, assigned_role, target_handle, chain_slug, priority, status,
          max_steps, timeout_ms, payload_json, created_by, created_at
        ) VALUES (?, 'research_now', 'analyst', ?, ?, 95, 'running', ?, ?, ?, ?, ?)
      `).run(
        taskId, handle, taskRecord.chainSlug || '', taskRecord.maxSteps, taskRecord.timeoutMs,
        JSON.stringify(taskRecord.payload), ctx.auth.activeUserId || 'user', nowIso,
      );

      try {
        const decision = await ctx.deps.brain.runAnalystTask(taskRecord);
        const finishedAt = new Date(ctx.deps.nowFn()).toISOString();
        ctx.deps.intelDb.prepare(`
          UPDATE agent_tasks
          SET status = 'completed', steps_used = ?, result_json = ?, started_at = ?, finished_at = ?
          WHERE id = ?
        `).run(decision.stepsUsed, JSON.stringify(decision), nowIso, finishedAt, taskId);

        return {
          data: {
            handle,
            task_id: taskId,
            deduplicated: false,
            dry_run: Boolean(body.dry_run),
            engine: ctx.deps.brain.engineName,
            result: decision,
          },
        };
      } catch (err) {
        const finishedAt = new Date(ctx.deps.nowFn()).toISOString();
        const safeErr = redactSecrets(String((err as Error)?.message || err)).slice(0, 400);
        ctx.deps.intelDb.prepare(`
          UPDATE agent_tasks SET status = 'failed', error_text = ?, finished_at = ? WHERE id = ?
        `).run(safeErr, finishedAt, taskId);
        throw err;
      }
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/projects/heavyweights',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const langParam = sp.get('lang');
      return {
        data: listHeavyweightProjects(ctx.deps.appDb, ctx.deps.intelDb, {
          play_category: sp.get('play_category') || 'all',
          funding_tier: sp.get('funding_tier') || 'all',
          pulse_only: sp.get('pulse_only') === '1' || sp.get('pulse_only') === 'true',
          tracked_only: sp.get('tracked_only') === '1' || sp.get('tracked_only') === 'true',
          chain: sp.get('chain') || sp.get('ecosystem') || 'all',
          ecosystem: sp.get('ecosystem') || sp.get('chain') || 'all',
          time_window: sp.get('time_window') || sp.get('timeframe') || sp.get('window') || 'all',
          pre_launch_only: sp.get('pre_launch_only') === '1' || sp.get('pre_launch_only') === 'true',
          sort: sp.get('sort') || 'evergreen',
          q: sp.get('q') || undefined,
          skipped: sp.get('skipped') === '1' || sp.get('skipped') === 'true',
          inbox_mode: sp.get('inbox_mode') || undefined,
          unread_only: sp.get('unread_only') === '1' || sp.get('unread_only') === 'true',
          limit: Number(sp.get('limit') || 100), offset: Number(sp.get('offset') || 0),
          lang: langParam === 'en' ? 'en' : langParam === 'zh' ? 'zh' : ctx.auth.lang,
          isPro: ctx.auth.is_pro, userId: ctx.auth.activeUserId, nowMs: ctx.deps.nowFn(),
        }),
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/projects/icm',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const langParam = sp.get('lang');
      const chain = sp.get('chain') || sp.get('ecosystem') || 'all';
      const sort = sp.get('sort') || 'icm_score';
      const q = sp.get('q') || undefined;
      const skipped = sp.get('skipped') === '1' || sp.get('skipped') === 'true';
      const limit = Number(sp.get('limit') || 60);
      const offset = Number(sp.get('offset') || 0);
      const lang = langParam === 'en' ? 'en' : langParam === 'zh' ? 'zh' : ctx.auth.lang;
      const nowMs = ctx.deps.nowFn();
      const key = `icm_route:${chain}:${sort}:${q || ''}:${skipped ? 1 : 0}:${offset}:${limit}:${lang}:${ctx.auth.is_pro ? 1 : 0}:${ctx.auth.activeUserId || ''}`;
      return {
        data: withDbReadCache(ctx.deps.intelDb, key, 300_000, nowMs, () =>
          listOfficialIcmProjects(ctx.deps.appDb, ctx.deps.intelDb, {
            chain, sort, q, skipped, limit, offset, lang,
            isPro: ctx.auth.is_pro, userId: ctx.auth.activeUserId, nowMs, env: ctx.deps.env,
          })
        ),
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/projects/:handle',
    access: 'public',
    handler: (ctx) => {
      const isOwner = Boolean(ctx.auth.is_owner || ctx.adminActor || verifyStrictAdminAccess(ctx.req, { authCtx: ctx.auth, env: ctx.deps.env }).ok);
      const res = getProjectDetailProjected(ctx.deps.appDb, ctx.deps.intelDb, ctx.params.handle || '', {
        lang: ctx.auth.lang, isPro: ctx.auth.is_pro || isOwner, isOwner,
        userId: ctx.auth.activeUserId, nowMs: ctx.deps.nowFn(), env: ctx.deps.env,
      });
      if (!res) throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${ctx.params.handle}`);
      if (res.locked) {
        throw new HttpError(402, res.error.code, res.error.message, res.error);
      }
      return { data: res.detail };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/projects/:handle/state',
    access: 'authenticated',
    handler: async (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');

      const body = await readJsonBody<{
        work_state?: string; action_status?: string; progress_capsule?: string;
        user_note?: string; is_read?: boolean | number; mark_seen?: boolean; protected_lock?: boolean;
      }>(ctx.req);

      if (body.user_note !== undefined) {
        const secretCheck = detectUnsafeSecretInNote(body.user_note);
        if (secretCheck.unsafe) {
          throw new HttpError(400, 'UNSAFE_SECRET_DETECTED', secretCheck.message, { reason: secretCheck.reason });
        }
      }

      const workState = normalizeWorkState(body.work_state);
      const progressCapsule = normalizeCapsule(body.progress_capsule ?? body.action_status);
      const markSeen = body.mark_seen === true;

      // Enforce Pro tracking quota if moving into tracking state
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const existing = repo.getByUserAndHandle(ctx.auth.activeUserId!, handle);
      if (
        workState && ['tracking', 'participated', 'claimable'].includes(workState) &&
        (!existing || !['tracking', 'participated', 'claimable', 'claimed'].includes(existing.workState))
      ) {
        if (!ctx.auth.is_pro && !ctx.auth.is_owner) throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Personal tracking requires Pro tier');
        const used = repo.countTrackedByUser(ctx.auth.activeUserId!);
        if (used >= ctx.auth.quotas.max_tracking) throw new HttpError(429, 'TRACKING_QUOTA_EXCEEDED', `Tracking limit reached (${ctx.auth.quotas.max_tracking})`);
      }

      const nowMs = ctx.deps.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      const onlyMarkSeen =
        markSeen && !workState && !progressCapsule && body.user_note === undefined && body.protected_lock === undefined;
      const explicitRead = body.is_read !== undefined ? Boolean(body.is_read) : undefined;
      const updated = onlyMarkSeen
        ? repo.markViewed(ctx.auth.activeUserId!, handle, nowIso)
        : repo.upsertState(ctx.auth.activeUserId!, handle, {
            workState: workState ?? (markSeen || explicitRead !== undefined ? (existing?.workState ?? 'inbox') : undefined),
            progressCapsule,
            userNote: body.user_note !== undefined ? String(body.user_note).slice(0, 300) : undefined,
            isRead: markSeen ? true : explicitRead,
            lastViewedAt: markSeen ? nowIso : explicitRead === true ? (existing?.lastViewedAt || nowIso) : explicitRead === false ? '' : undefined,
            protectedLock: body.protected_lock,
            nowIso,
          });
      if (workState && ['tracking', 'participated', 'claimable'].includes(workState)) {
        await unfreezeProjectOnUserTrack(ctx.deps.intelDb, handle, {
          userId: ctx.auth.activeUserId || 'user', env: ctx.deps.env, fetchFn: ctx.deps.fetchFn, nowMs,
        });
      }
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);
      return {
        data: {
          success: true,
          user_state: {
            user_id: updated.userId, project_handle: updated.projectHandle,
            work_state: updated.workState, action_status: updated.progressCapsule, progress_capsule: updated.progressCapsule,
            user_note: updated.userNote, is_read: updated.isRead,
            last_viewed_at: updated.lastViewedAt || null, seen_at: updated.lastViewedAt || null,
            stop_ddl_reminders: updated.stopDdlReminders, row_version: updated.version, updated_at: updated.updatedAt,
          },
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/tracking/export',
    access: 'authenticated',
    handler: (ctx) => {
      const fmtRaw = (ctx.url.searchParams.get('format') || 'csv').toLowerCase();
      const format: 'csv' | 'md' | 'json' = fmtRaw === 'md' || fmtRaw === 'markdown' ? 'md' : fmtRaw === 'json' ? 'json' : 'csv';
      const exported = exportUserTracking(ctx.deps.appDb, ctx.deps.intelDb, ctx.auth.activeUserId!, {
        format,
        lang: ctx.auth.lang,
      });
      return {
        raw: {
          contentType: exported.contentType,
          body: exported.body,
          headers: { 'Content-Disposition': `attachment; filename="${exported.filename}"` },
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/search',
    access: 'public',
    handler: (ctx) => ({
      data: searchProjectsUniversal(ctx.deps.appDb, ctx.deps.intelDb, {
        q: ctx.url.searchParams.get('q') || '',
        limit: Math.min(50, Math.max(1, Number(ctx.url.searchParams.get('limit') || 20))),
        lang: ctx.auth.lang,
        isPro: ctx.auth.is_pro,
        userId: ctx.auth.activeUserId,
        nowMs: ctx.deps.nowFn(),
      }),
    }),
  },
];
