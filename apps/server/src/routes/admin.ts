/**
 * Admin & AI Company Control Panel Routes (`/api/v1/admin/*`).
 * Strictly requires `ADMIN_API_TOKEN` (timingSafeEqual) OR authenticated `owner` session.
 * NEVER trusts `127.0.0.1`!
 */

import fs from 'node:fs';
import path from 'node:path';
import {
  applySkillPatch,
  lintSkills,
  listSkillIndex,
  listSkillVersions,
  rollbackSkillVersion,
  verifySoulIntegrity,
} from '@reson/core';
import { BossChangeLogRepository, ChainRosterRepository, type UpsertChainRosterInput } from '@reson/db';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { fulfillBillingOrderOnce } from '../billing/orders-service.js';
import { publishOfficialWin, revokeOfficialWin } from '../domain/oracle-service.js';
import { withDbReadCacheAsync } from '../domain/read-cache.js';
import { buildWebProxiedSchedulerHealth, triggerWorkerJob } from '../worker-internal-client.js';
import { adminPoolRoutes } from './admin-pools.js';
import type { RouteDef } from '../types.js';

export const adminRoutes: RouteDef[] = [
  // ── Billing Orders Admin ───────────────────────────────────────────────────
  {
    method: 'GET',
    pattern: '/api/v1/admin/orders',
    access: 'admin',
    handler: (ctx) => {
      const status = (ctx.url.searchParams.get('status') || '').trim();
      const limit = Math.min(200, Math.max(1, Number(ctx.url.searchParams.get('limit') || 50)));
      const rows = status
        ? ctx.deps.appDb.prepare(`SELECT * FROM billing_orders WHERE status = ? ORDER BY created_at DESC LIMIT ?`).all(status, limit)
        : ctx.deps.appDb.prepare(`SELECT * FROM billing_orders ORDER BY created_at DESC LIMIT ?`).all(limit);
      return { data: { items: rows, total: rows.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/orders/:orderId/verify',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ tx_hash?: string; admin_note?: string; allow_expired?: boolean }>(ctx.req);
      const result = fulfillBillingOrderOnce(ctx.deps.appDb, ctx.params.orderId || '', {
        txHash: body.tx_hash || '',
        verifiedSource: 'admin_manual',
        verifiedBy: ctx.adminActor || 'owner',
        adminNote: body.admin_note || '',
        allowExpired: body.allow_expired !== false,
        manual: true,
        nowMs: ctx.deps.nowFn(),
      });
      return { data: result };
    },
  },

  // ── Official Wins & Candidate Leads Admin ──────────────────────────────────
  {
    method: 'GET',
    pattern: '/api/v1/admin/wins',
    access: 'admin',
    handler: (ctx) => {
      const rows = ctx.deps.appDb.prepare(`SELECT * FROM official_wins ORDER BY published_at DESC LIMIT 100`).all();
      return { data: { items: rows, total: rows.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/wins',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<Record<string, unknown>>(ctx.req);
      const win = publishOfficialWin(ctx.deps.appDb, ctx.deps.intelDb, body, {
        actor: ctx.adminActor || 'owner',
        nowIso: new Date(ctx.deps.nowFn()).toISOString(),
      });
      return { status: 201, data: { win } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/wins/:winId/revoke',
    access: 'admin',
    handler: (ctx) => {
      const win = revokeOfficialWin(ctx.deps.appDb, ctx.params.winId || '', new Date(ctx.deps.nowFn()).toISOString());
      return { data: { win } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/win-leads',
    access: 'admin',
    handler: (ctx) => {
      const status = (ctx.url.searchParams.get('status') || 'pending').trim();
      const rows = status === 'all'
        ? ctx.deps.appDb.prepare(`SELECT * FROM win_candidate_leads ORDER BY lead_confidence DESC, created_at DESC LIMIT 100`).all()
        : ctx.deps.appDb.prepare(`SELECT * FROM win_candidate_leads WHERE review_status = ? ORDER BY lead_confidence DESC LIMIT 100`).all(status);
      return { data: { items: rows, total: rows.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/win-leads/:id/dismiss',
    access: 'admin',
    handler: async (ctx) => {
      const id = Number(ctx.params.id);
      if (!Number.isInteger(id) || id <= 0) throw new HttpError(400, 'INVALID_LEAD_ID', 'Invalid lead id');
      const body = await readJsonBody<{ note?: string }>(ctx.req);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const res = ctx.deps.appDb.prepare(`UPDATE win_candidate_leads SET review_status = 'rejected', review_note = ?, updated_at = ? WHERE id = ?`)
        .run(String(body.note || ''), nowIso, id);
      if (Number(res.changes || 0) === 0) throw new HttpError(404, 'LEAD_NOT_FOUND', `Lead #${id} not found`);
      return { data: { dismissed: true, id } };
    },
  },

  // ── Built-in Scheduler Health & Manual Trigger ─────────────────────────────
  {
    method: 'GET',
    pattern: '/api/v1/admin/scheduler-health',
    access: 'admin',
    handler: async (ctx) => {
      const checkBrain = ctx.url.searchParams.get('check_brain') === '1';
      if (ctx.deps.role === 'web') {
        return {
          data: await buildWebProxiedSchedulerHealth({
            env: ctx.deps.env, fetchFn: ctx.deps.fetchFn, checkBrain,
            soulIntegrity: verifySoulIntegrity(ctx.deps.governanceDir),
            brainEngine: ctx.deps.brain.engineName, bellAgents: Array.from(ctx.deps.bellHeartbeats.values()),
          }),
        };
      }
      const brainHealth = checkBrain ? await ctx.deps.brain.healthCheck() : undefined;
      return {
        data: {
          ...ctx.deps.scheduler.getHealth(), reson_role: ctx.deps.role ?? 'all', worker_status: 'online',
          soul_integrity: verifySoulIntegrity(ctx.deps.governanceDir), brain_engine: ctx.deps.brain.engineName,
          ...(brainHealth ? { brain_health: brainHealth } : {}), bell_agents: Array.from(ctx.deps.bellHeartbeats.values()),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/ai-company/brain-health',
    access: 'admin',
    handler: async (ctx) => {
      const compute = async () => {
        const health = await ctx.deps.brain.healthCheck();
        return { engine: ctx.deps.brain.engineName, ok: health.ok, detail: health.detail || '', soul_integrity: verifySoulIntegrity(ctx.deps.governanceDir) };
      };
      const data = ctx.url.searchParams.get('force') === '1'
        ? await compute()
        : await withDbReadCacheAsync(ctx.deps.intelDb, `admin:brain_health:${ctx.deps.brain.engineName}`, 60_000, ctx.deps.nowFn(), compute);
      return { data };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/scheduler/:job/run',
    access: 'admin',
    handler: async (ctx) => {
      const job = ctx.params.job || '';
      if (ctx.deps.role === 'web') {
        const proxied = await triggerWorkerJob(ctx.deps.env, ctx.deps.fetchFn, job);
        if (proxied.notFound) throw new HttpError(404, 'JOB_NOT_FOUND', proxied.error || `Unknown scheduler job: ${job}`);
        return { data: proxied.ok ? proxied.data : { ok: false, degraded: true, worker_status: 'offline', error: proxied.error || 'Worker unavailable' } };
      }
      const result = await ctx.deps.scheduler.runJobNow(job);
      if (!result.ok && result.error?.startsWith('Unknown scheduler job')) throw new HttpError(404, 'JOB_NOT_FOUND', result.error);
      return { data: result };
    },
  },

  // ── Dynamic Chain Roster Management (ZERO 3-chain cap!) ────────────────────
  {
    method: 'POST',
    pattern: '/api/v1/admin/warrooms',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<UpsertChainRosterInput>(ctx.req);
      if (!body.slug || !body.displayName || !body.displayNameZh) {
        throw new HttpError(400, 'INVALID_ROSTER', 'slug, displayName, and displayNameZh are required');
      }
      const repo = new ChainRosterRepository(ctx.deps.intelDb);
      const before = repo.getRoster(body.slug);
      const saved = repo.upsertRoster({ ...body, nowIso: new Date(ctx.deps.nowFn()).toISOString() });
      await ctx.deps.bossNotifier.notifyWhitelistChange({
        targetKind: 'chain_roster',
        targetKey: saved.slug,
        action: before ? 'update' : 'add',
        beforeSummary: before ? `${before.displayName} (${before.heatTier}, ${before.patrolIntervalHours}h)` : '(new chain)',
        afterSummary: `${saved.displayName} (${saved.heatTier}, ${saved.patrolIntervalHours}h)`,
        actor: ctx.adminActor || 'owner',
        nowMs: ctx.deps.nowFn(),
      });
      return { status: before ? 200 : 201, data: { chain: saved } };
    },
  },

  // ── AI Company Control Panel (Tasks, Issues, Skills & 1-Click Rollback) ────
  {
    method: 'GET',
    pattern: '/api/v1/admin/ai-company/tasks',
    access: 'admin',
    handler: (ctx) => {
      const status = (ctx.url.searchParams.get('status') || '').trim();
      const limit = Math.min(200, Math.max(1, Number(ctx.url.searchParams.get('limit') || 50)));
      const rows = status
        ? ctx.deps.intelDb.prepare(`SELECT * FROM agent_tasks WHERE status = ? ORDER BY created_at DESC LIMIT ?`).all(status, limit)
        : ctx.deps.intelDb.prepare(`SELECT * FROM agent_tasks ORDER BY created_at DESC LIMIT ?`).all(limit);
      return { data: { items: rows, total: rows.length } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/ai-company/issues',
    access: 'admin',
    handler: (ctx) => {
      const status = (ctx.url.searchParams.get('status') || '').trim();
      const limit = Math.min(200, Math.max(1, Number(ctx.url.searchParams.get('limit') || 50)));
      const rows = status
        ? ctx.deps.intelDb.prepare(`SELECT * FROM agent_issues WHERE status = ? ORDER BY created_at DESC LIMIT ?`).all(status, limit)
        : ctx.deps.intelDb.prepare(`SELECT * FROM agent_issues ORDER BY created_at DESC LIMIT ?`).all(limit);
      return { data: { items: rows, total: rows.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/ai-company/issues/:id/resolve',
    access: 'admin',
    handler: (ctx) => {
      const id = ctx.params.id || '';
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const res = ctx.deps.intelDb.prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE id = ?`).run(nowIso, id);
      if (Number(res.changes || 0) === 0) throw new HttpError(404, 'ISSUE_NOT_FOUND', `Issue not found: ${id}`);
      return { data: { resolved: true, id, resolved_at: nowIso } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/ai-company/skills',
    access: 'admin',
    handler: (ctx) => {
      const skillsDir = path.resolve(ctx.deps.governanceDir, 'skills');
      const index = listSkillIndex(skillsDir);
      const lint = lintSkills(skillsDir);
      const items = index.map((entry) => ({
        ...entry,
        versions: listSkillVersions(skillsDir, entry.relativePath),
      }));
      return { data: { items, total: items.length, lint, soul_integrity: verifySoulIntegrity(ctx.deps.governanceDir) } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/ai-company/skills/patch',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ skill_path: string; content: string; reason: string; author?: string }>(ctx.req);
      if (!body.skill_path || !body.content) {
        throw new HttpError(400, 'INVALID_SKILL_PATCH', 'skill_path and content are required');
      }
      const skillsDir = path.resolve(ctx.deps.governanceDir, 'skills');
      const absPath = path.resolve(skillsDir, body.skill_path);
      const beforeContent = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();

      let applied;
      try {
        applied = applySkillPatch(skillsDir, body.skill_path, body.content, {
          author: body.author || ctx.adminActor || 'owner',
          reason: body.reason || 'Admin skill update',
          nowIso,
        });
      } catch (err) {
        throw new HttpError(400, (err as { code?: string }).code || 'SKILL_PATCH_REJECTED', (err as Error).message);
      }

      ctx.deps.intelDb.prepare(`
        INSERT INTO skill_versions (
          version_id, skill_path, previous_version_id, sha256, diff_text, content,
          author, reason_zh, reason_en, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
      `).run(
        applied.versionId,
        applied.skillPath,
        applied.previousVersionId || '',
        applied.sha256,
        applied.diff,
        body.content,
        applied.author,
        applied.reason,
        applied.reason,
        nowIso
      );

      const bossMsg = await ctx.deps.bossNotifier.notifySkillPatchDiff({
        skillName: applied.skillPath,
        versionId: applied.versionId,
        previousVersionId: applied.previousVersionId || undefined,
        rationale: applied.reason,
        beforeContent,
        afterContent: body.content,
        actor: applied.author,
        nowMs: ctx.deps.nowFn(),
      });

      return { status: 201, data: { version: applied, boss_notification: bossMsg } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/ai-company/skills/:skillName/rollback',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ version_id: string; skill_path?: string; reason?: string }>(ctx.req);
      const skillPath = body.skill_path || decodeURIComponent(ctx.params.skillName || '');
      if (!skillPath || !body.version_id) {
        throw new HttpError(400, 'INVALID_ROLLBACK_REQUEST', 'skill_path and version_id are required');
      }
      const skillsDir = path.resolve(ctx.deps.governanceDir, 'skills');
      const absPath = path.resolve(skillsDir, skillPath);
      const beforeContent = fs.existsSync(absPath) ? fs.readFileSync(absPath, 'utf8') : '';
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();

      let rolled;
      try {
        rolled = rollbackSkillVersion(skillsDir, skillPath, body.version_id, {
          actor: ctx.adminActor || 'owner',
          reason: body.reason || `1-click rollback to ${body.version_id}`,
          nowIso,
        });
      } catch (err) {
        throw new HttpError(404, 'ROLLBACK_FAILED', (err as Error).message);
      }

      ctx.deps.intelDb.prepare(`
        INSERT INTO skill_versions (
          version_id, skill_path, previous_version_id, sha256, diff_text, content,
          author, reason_zh, reason_en, status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
      `).run(
        rolled.versionId,
        rolled.skillPath,
        rolled.previousVersionId || '',
        rolled.sha256,
        rolled.diff,
        rolled.content,
        rolled.author,
        rolled.reason,
        rolled.reason,
        nowIso
      );

      const bossMsg = await ctx.deps.bossNotifier.notifySkillPatchDiff({
        skillName: rolled.skillPath,
        versionId: rolled.versionId,
        previousVersionId: body.version_id,
        rationale: rolled.reason,
        beforeContent,
        afterContent: rolled.content,
        actor: ctx.adminActor || 'owner',
        nowMs: ctx.deps.nowFn(),
      });

      return { data: { rollback: rolled, boss_notification: bossMsg } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/boss-changes',
    access: 'admin',
    handler: (ctx) => {
      const limit = Number(ctx.url.searchParams.get('limit') || 50);
      const repo = new BossChangeLogRepository(ctx.deps.appDb);
      return { data: { items: repo.listRecent(limit), captured: ctx.deps.bossNotifier.getCaptured() } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/boss-changes/:id/rollback',
    access: 'admin',
    handler: (ctx) => {
      const repo = new BossChangeLogRepository(ctx.deps.appDb);
      const ok = repo.markRolledBack(ctx.params.id || '', ctx.adminActor || 'owner', new Date(ctx.deps.nowFn()).toISOString());
      if (!ok) throw new HttpError(404, 'CHANGE_LOG_NOT_FOUND', `Boss change log not found: ${ctx.params.id}`);
      return { data: { rolled_back: true, id: ctx.params.id } };
    },
  },
  ...adminPoolRoutes,
];
