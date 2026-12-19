/**
 * Wave 13 Module M5 — User Engagement, Feedback -> RL Bridge, Manual Track & Missed Project Reports.
 * Mounted BEFORE `projectRoutes` in `router.ts` so static POST paths never collide with `:handle`.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { AGENT_STEP_BUDGETS, extractHandleString, normalizeUserSearchQuery } from '@reson/core';
import {
  OwnerFeedbackRepository,
  USER_FEEDBACK_KINDS,
  UserFeedbackRepository,
  UserProjectStateRepository,
  type OwnerFeedbackKind,
  type UserProjectFeedbackKind,
} from '@reson/db';
import { hydrateMissingProjectProfiles } from '@reson/tools';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { projectUserStateDto } from '../domain/tracking-export.js';
import { invalidateDbReadCache } from '../domain/project-presenter.js';
import { isLiveSensorsEnabled } from '../scheduler/live-runtime-jobs.js';
import { unfreezeProjectOnUserTrack } from '../scheduler/lifecycle-revive.js';
import { applyCrossPodOutcomeCredit, type CrossPodCreditSummary } from '../agent-loop/rl-cross-pod-credit.js';
import { detectUnsafeSecretInNote } from './projects.js';
import type { RouteDef } from '../types.js';

const VALID_FEEDBACK_SET = new Set<string>(USER_FEEDBACK_KINDS);
const X_URL_RE = /^https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/([A-Za-z0-9_]{1,30})(?:[/?#]|$)/i;

function parseHandleAndUrl(rawInput: unknown): { handle: string; xUrl: string } {
  const parsed = normalizeUserSearchQuery(rawInput);
  if (parsed.extractedHandle) return { handle: parsed.extractedHandle, xUrl: `https://x.com/${parsed.extractedHandle}` };
  const s = parsed.rawTrimmed;
  if (!s) return { handle: '', xUrl: '' };
  const urlMatch = s.match(X_URL_RE);
  if (urlMatch?.[1]) {
    const h = urlMatch[1].toLowerCase();
    return { handle: h, xUrl: `https://x.com/${h}` };
  }
  const handle = extractHandleString(parsed.normalizedQuery || s) || '';
  return { handle, xUrl: handle ? `https://x.com/${handle}` : '' };
}

function enqueueResearchTaskIfAbsent(
  intelDb: DatabaseSync,
  handle: string,
  taskType: string,
  priority: number,
  payload: Record<string, unknown>,
  createdBy: string,
  nowIso: string,
): boolean {
  if (String(taskType || '').trim().toLowerCase() === 'spinoff_partner_extract') return false;
  const existing = intelDb
    .prepare(
      `SELECT id FROM agent_tasks
       WHERE LOWER(target_handle) = LOWER(?) AND assigned_role = 'analyst' AND status IN ('queued', 'running')
       LIMIT 1`,
    )
    .get(handle) as { id?: string } | undefined;
  if (existing?.id) return false;

  const taskId = `task_w13_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`;
  intelDb
    .prepare(
      `INSERT INTO agent_tasks (
        id, task_type, assigned_role, target_handle, status, priority,
        max_steps, timeout_ms, payload_json, created_by, created_at
      ) VALUES (?, ?, 'analyst', ?, 'queued', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      taskId,
      taskType,
      handle,
      priority,
      AGENT_STEP_BUDGETS.analyst_deep.maxSteps,
      AGENT_STEP_BUDGETS.analyst_deep.timeoutMs,
      JSON.stringify(payload),
      createdBy,
      nowIso,
    );
  return true;
}

function recordFeedbackToRlLoop(
  intelDb: DatabaseSync,
  handle: string,
  kind: UserProjectFeedbackKind,
  note: string,
  actor: string,
  nowIso: string,
): string | null {
  try {
    const feedbackKind: OwnerFeedbackKind =
      kind === 'useful' ? 'good' : kind === 'already_knew' ? 'teaser' : 'noise';
    const fb = new OwnerFeedbackRepository(intelDb).create({
      targetType: 'project',
      targetId: handle,
      projectHandle: handle,
      feedbackKind,
      noteText: `[${kind}] ${note}`.trim().slice(0, 400),
      attribution: { actor, source_channel: 'web_user_feedback', user_feedback_kind: kind },
      status: 'applied',
      nowIso,
    });
    return fb.id;
  } catch {
    return null;
  }
}

export const projectWave13Routes: RouteDef[] = [
  {
    method: 'POST',
    pattern: '/api/v1/projects/mark-read-batch',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ handles?: unknown }>(ctx.req);
      if (!Array.isArray(body.handles)) {
        throw new HttpError(400, 'INVALID_HANDLES', 'handles must be an array of project handles');
      }
      const handles = Array.from(
        new Set(
          body.handles
            .slice(0, 100)
            .map((h) => extractHandleString(h))
            .filter((h): h is string => Boolean(h)),
        ),
      );
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const markedCount = repo.markReadBatch(ctx.auth.activeUserId!, handles, nowIso);
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, 'detail:');
      return { data: { success: true, marked_count: markedCount, handles } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/manual-track',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ input?: string; category?: string; note?: string }>(ctx.req);
      const { handle } = parseHandleAndUrl(body.input);
      if (!handle) {
        throw new HttpError(400, 'INVALID_HANDLE', 'Please provide a valid @handle or X profile URL');
      }

      const note = String(body.note || '').trim().slice(0, 300);
      if (note) {
        const secretCheck = detectUnsafeSecretInNote(note);
        if (secretCheck.unsafe) {
          throw new HttpError(400, 'UNSAFE_SECRET_DETECTED', secretCheck.message, { reason: secretCheck.reason });
        }
      }

      const stateRepo = new UserProjectStateRepository(ctx.deps.appDb);
      const existingState = stateRepo.getByUserAndHandle(ctx.auth.activeUserId!, handle);
      const alreadyTracked = Boolean(
        existingState && ['tracking', 'participated', 'claimable', 'claimed'].includes(existingState.workState),
      );
      if (!alreadyTracked) {
        if (!ctx.auth.is_pro && !ctx.auth.is_owner) {
          throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Personal tracking requires Pro tier');
        }
        const used = stateRepo.countTrackedByUser(ctx.auth.activeUserId!);
        if (used >= ctx.auth.quotas.max_tracking) {
          throw new HttpError(429, 'TRACKING_QUOTA_EXCEEDED', `Tracking limit reached (${ctx.auth.quotas.max_tracking})`);
        }
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const rawCategory = String(body.category || '').trim().slice(0, 48);
      const lowerCat = rawCategory.toLowerCase();
      const opportunityKind =
        lowerCat === 'new_project' || lowerCat === 'old_protocol_play' || lowerCat === 'fast_alert'
          ? lowerCat
          : 'new_project';
      const sectorNarrative = rawCategory && lowerCat !== opportunityKind ? rawCategory : '';
      const existingProj = ctx.deps.intelDb
        .prepare(`SELECT handle, display_name, pool_tier, grade, chain_slug FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as Record<string, unknown> | undefined;

      let created = false;
      if (!existingProj) {
        created = true;
        try {
          ctx.deps.intelDb
            .prepare(
              `INSERT OR IGNORE INTO projects (
                handle, display_name, pool_tier, grade, opportunity_kind, sector_narrative,
                one_liner_zh, one_liner_en, pool_reason_zh, pool_reason_en,
                first_seen_at, created_at, updated_at
              ) VALUES (?, ?, 'observation', 'PENDING', ?, ?, '用户手动添加追踪，待系统核验。', 'Manually tracked by user; pending verification.', '用户手动添加追踪', 'Manually added by user', ?, ?, ?)`,
            )
            .run(handle, handle, opportunityKind, sectorNarrative, nowIso, nowIso, nowIso);
        } catch {
          ctx.deps.intelDb
            .prepare(
              `INSERT OR IGNORE INTO projects (
                handle, display_name, pool_tier, grade, opportunity_kind, sector_narrative,
                one_liner_zh, one_liner_en, first_seen_at, created_at, updated_at
              ) VALUES (?, ?, 'observation', 'PENDING', ?, ?, '用户手动添加追踪，待系统核验。', 'Manually tracked by user; pending verification.', ?, ?, ?)`,
            )
            .run(handle, handle, opportunityKind, sectorNarrative, nowIso, nowIso, nowIso);
        }
        enqueueResearchTaskIfAbsent(
          ctx.deps.intelDb,
          handle,
          'manual_track_research',
          88,
          { requested_by: ctx.auth.activeUserId, category: rawCategory || opportunityKind, note },
          ctx.auth.activeUserId || 'user',
          nowIso,
        );
        if (process.env.NODE_ENV !== 'test' && isLiveSensorsEnabled(ctx.deps.env)) {
          void hydrateMissingProjectProfiles(ctx.deps.intelDb, { limit: 1, concurrency: 1 }).catch(() => undefined);
        }
      } else {
        await unfreezeProjectOnUserTrack(ctx.deps.intelDb, handle, {
          userId: ctx.auth.activeUserId || 'user', env: ctx.deps.env, fetchFn: ctx.deps.fetchFn, nowMs: ctx.deps.nowFn(),
        });
      }

      const savedState = stateRepo.upsertState(ctx.auth.activeUserId!, handle, {
        workState: 'tracking',
        progressCapsule: 'watching',
        userNote: note || undefined,
        nowIso,
      });
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);

      const projRow = ctx.deps.intelDb
        .prepare(`SELECT handle, display_name, pool_tier, grade, chain_slug, one_liner_zh FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as Record<string, unknown> | undefined;

      return {
        status: created ? 201 : 200,
        data: {
          handle,
          created,
          user_state: projectUserStateDto(savedState),
          project: projRow || { handle, display_name: handle, pool_tier: 'observation', grade: 'PENDING' },
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/report-missing',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ input?: string; category?: string; note?: string }>(ctx.req);
      const { handle, xUrl } = parseHandleAndUrl(body.input);
      if (!handle) {
        throw new HttpError(400, 'INVALID_HANDLE', 'Please provide a valid @handle or X URL');
      }
      const note = String(body.note || '').trim().slice(0, 500);
      if (note) {
        const secretCheck = detectUnsafeSecretInNote(note);
        if (secretCheck.unsafe) {
          throw new HttpError(400, 'UNSAFE_SECRET_DETECTED', secretCheck.message, { reason: secretCheck.reason });
        }
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const existingProj = ctx.deps.intelDb
        .prepare(`SELECT handle, pool_tier FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as { handle?: string; pool_tier?: string } | undefined;
      const isDuplicate = Boolean(
        existingProj && ['featured', 'tracked'].includes(String(existingProj.pool_tier || '').toLowerCase()),
      );

      const fbRepo = new UserFeedbackRepository(ctx.deps.appDb);
      const report = fbRepo.createMissedReport({
        userId: ctx.auth.activeUserId!,
        handle,
        xUrl,
        category: String(body.category || '').trim().slice(0, 60),
        note,
        status: isDuplicate ? 'duplicate' : 'queued',
        createdAt: nowIso,
      });

      const taskEnqueued = !isDuplicate
        ? enqueueResearchTaskIfAbsent(
            ctx.deps.intelDb,
            handle,
            'missed_project_report',
            86,
            { report_id: report.id, reported_by: ctx.auth.activeUserId, x_url: xUrl, category: report.category, note },
            ctx.auth.activeUserId || 'user',
            nowIso,
          )
        : false;

      return { status: 201, data: { report, status: report.status, task_enqueued: taskEnqueued } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/viewed',
    access: 'authenticated',
    handler: (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const updated = repo.markViewed(ctx.auth.activeUserId!, handle, nowIso);
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);
      return { data: { success: true, user_state: projectUserStateDto(updated) } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/feedback',
    access: 'authenticated',
    handler: async (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const body = await readJsonBody<{ kind?: string; note?: string }>(ctx.req);
      const kind = String(body.kind || '').trim().toLowerCase() as UserProjectFeedbackKind;
      if (!VALID_FEEDBACK_SET.has(kind)) {
        throw new HttpError(400, 'INVALID_FEEDBACK_KIND', `Unsupported feedback kind: ${kind}`);
      }
      const note = String(body.note || '').trim().slice(0, 500);
      if (note) {
        const secretCheck = detectUnsafeSecretInNote(note);
        if (secretCheck.unsafe) {
          throw new HttpError(400, 'UNSAFE_SECRET_DETECTED', secretCheck.message, { reason: secretCheck.reason });
        }
      }

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const fbRepo = new UserFeedbackRepository(ctx.deps.appDb);
      const feedback = fbRepo.upsertFeedback({
        userId: ctx.auth.activeUserId!,
        projectHandle: handle,
        feedbackKind: kind,
        note,
        nowIso,
      });

      let rlFeedbackId: string | null = null;
      let rlActor = 'owner';
      if (ctx.auth.is_owner) {
        rlFeedbackId = recordFeedbackToRlLoop(ctx.deps.intelDb, handle, kind, note, 'owner', nowIso);
      } else if (kind.startsWith('ended_')) {
        const counts = fbRepo.countDistinctFeedbackByKind(handle);
        const totalEndedReports =
          Number(counts.ended_sold_out || 0) + Number(counts.ended_expired || 0) + Number(counts.ended_rug || 0);
        if (totalEndedReports >= 2) {
          rlActor = 'crowd_consensus';
          rlFeedbackId = recordFeedbackToRlLoop(
            ctx.deps.intelDb,
            handle,
            kind,
            `>=2 distinct users reported ${kind}${note ? `: ${note}` : ''}`,
            'crowd_consensus',
            nowIso,
          );
        }
      }
      const escalatedToRl = Boolean(rlFeedbackId);
      const creditSummary: CrossPodCreditSummary | null = escalatedToRl
        ? applyCrossPodOutcomeCredit({
            appDb: ctx.deps.appDb,
            intelDb: ctx.deps.intelDb,
            userId: ctx.auth.activeUserId!,
            handle,
            verdict: kind,
            note,
            actor: rlActor,
            feedbackId: rlFeedbackId || undefined,
            nowIso,
          })
        : null;

      return { data: { success: true, feedback, escalated_to_rl: escalatedToRl, credit_summary: creditSummary } };
    },
  },
];
