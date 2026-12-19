/**
 * Admin Error Center & Runtime Status Routes:
 * - `GET /api/v1/admin/runtime-status` (Owner runtime telemetry snapshot)
 * - `GET /api/v1/admin/error-center`
 * - `POST /api/v1/admin/error-center/resolve-bulk`
 * - `POST /api/v1/admin/error-center/:id/resolve`
 */

import type { DatabaseSync } from 'node:sqlite';
import { redactSecrets, verifySoulIntegrity } from '@reson/core';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { buildDegradedSchedulerSnapshot, fetchWorkerSchedulerHealth } from '../worker-internal-client.js';
import type { RouteDef } from '../types.js';

interface AgentIssueRow {
  id: string;
  severity: string;
  source_role: string;
  category: string;
  project_handle: string;
  chain_slug: string;
  title: string;
  detail_json: string;
  status: string;
  boss_notified_at: string;
  created_at: string;
  resolved_at: string;
}

function safeParseDetail(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function safeCount(db: DatabaseSync, sql: string, ...params: Array<string | number>): number {
  try {
    const row = db.prepare(sql).get(...params) as { cnt?: number } | undefined;
    return Number(row?.cnt || 0);
  } catch {
    return 0;
  }
}

const CORE_ERROR_CATEGORIES = new Set([
  'gateway_timeout',
  'translation_fallback',
  'sensor_error',
  'fast_lane_security_breaker',
  'feedback_issue',
]);

function normalizeErrorCategory(raw: string): string {
  const c = String(raw || '').trim();
  return CORE_ERROR_CATEGORIES.has(c) ? c : 'feedback_issue';
}

function summarizeOpenIssues(intelDb: DatabaseSync) {
  const catRows = intelDb
    .prepare(`SELECT category, COUNT(*) AS cnt FROM agent_issues WHERE status = 'open' GROUP BY category`)
    .all() as Array<{ category: string; cnt: number }>;
  const sevRows = intelDb
    .prepare(`SELECT severity, COUNT(*) AS cnt FROM agent_issues WHERE status = 'open' GROUP BY severity`)
    .all() as Array<{ severity: string; cnt: number }>;

  const countsByCategory: Record<string, number> = {};
  let openCount = 0;
  for (const r of catRows) {
    const cnt = Number(r.cnt || 0);
    const norm = normalizeErrorCategory(r.category);
    countsByCategory[norm] = (countsByCategory[norm] || 0) + cnt;
    openCount += cnt;
  }
  const bySeverity: Record<string, number> = {};
  for (const r of sevRows) {
    bySeverity[String(r.severity || 'warn').toLowerCase()] = Number(r.cnt || 0);
  }

  return {
    open_count: openCount,
    critical_count: bySeverity.critical || 0,
    error_count: bySeverity.error || 0,
    warn_count: bySeverity.warn || 0,
    counts_by_category: countsByCategory,
  };
}

export const errorCenterRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/runtime-status',
    access: 'admin',
    handler: async (ctx) => {
      const nowMs = ctx.deps.nowFn();
      const since24hIso = new Date(nowMs - 24 * 3600_000).toISOString();
      const soulVerified = (() => {
        try {
          return Boolean(verifySoulIntegrity(ctx.deps.governanceDir).ok);
        } catch {
          return false;
        }
      })();

      let schedHealth = ctx.deps.scheduler.getHealth();
      let workerStatus: 'online' | 'offline' = 'online';
      if (ctx.deps.role === 'web') {
        const proxied = await fetchWorkerSchedulerHealth(ctx.deps.env, ctx.deps.fetchFn);
        workerStatus = proxied.worker_status;
        schedHealth = proxied.ok && proxied.data ? proxied.data : buildDegradedSchedulerSnapshot();
      }
      const errorCenter = summarizeOpenIssues(ctx.deps.intelDb);
      const overallStatus: 'healthy' | 'warning' | 'degraded' =
        !soulVerified || errorCenter.critical_count > 0
          ? 'degraded'
          : errorCenter.error_count > 0 || errorCenter.warn_count > 0 || errorCenter.open_count > 0
            ? 'warning'
            : 'healthy';

      const autonomousLoop = {
        active_dynamic_rules: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM dynamic_signal_rules WHERE enabled = 1`),
        scheduled_goals: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM agent_goals WHERE status = 'scheduled'`),
        completed_goals_24h: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM agent_goals WHERE status = 'completed' AND updated_at >= ?`, since24hIso),
        owner_feedback_24h: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM owner_feedback WHERE created_at >= ?`, since24hIso),
        signal_pool_held: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM signal_pool WHERE pool_status IN ('held_in_pool', 'pending_retranslate')`),
        signal_pool_pushed: safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM signal_pool WHERE pool_status = 'pushed'`),
        outbox_sent_24h: safeCount(ctx.deps.appDb, `SELECT COUNT(*) AS cnt FROM delivery_outbox WHERE status = 'sent' AND sent_at >= ?`, since24hIso),
      };

      return {
        data: {
          overall_status: overallStatus,
          server: {
            uptime_seconds: Math.round(process.uptime()),
            memory_rss_mb: Math.round(process.memoryUsage().rss / 1048576),
            brain_engine: ctx.deps.brain.engineName,
            soul_verified: soulVerified,
          },
          scheduler: {
            total: schedHealth.total_jobs,
            enabled: schedHealth.jobs.filter((j) => j.enabled).length,
            started: schedHealth.started,
            active_in_flight: schedHealth.active_in_flight,
            worker_status: workerStatus,
            jobs: schedHealth.jobs,
          },
          error_center: errorCenter,
          autonomous_loop: autonomousLoop,
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/error-center',
    access: 'admin',
    handler: (ctx) => {
      const statusFilter = String(ctx.url.searchParams.get('status') || '').trim().toLowerCase();
      const categoryFilter = String(ctx.url.searchParams.get('category') || '').trim();
      const limit = Math.max(1, Math.min(200, Number(ctx.url.searchParams.get('limit') || 80)));

      const where: string[] = [];
      const params: Array<string | number> = [];
      if (statusFilter && statusFilter !== 'all') {
        where.push('status = ?');
        params.push(statusFilter);
      }
      if (categoryFilter && categoryFilter !== 'all') {
        where.push('category = ?');
        params.push(categoryFilter);
      }
      const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
      const rows = ctx.deps.intelDb
        .prepare(`SELECT * FROM agent_issues ${clause} ORDER BY created_at DESC LIMIT ?`)
        .all(...params, limit) as unknown as AgentIssueRow[];

      const summary = summarizeOpenIssues(ctx.deps.intelDb);
      const items = rows.map((r) => ({
        id: r.id,
        severity: r.severity,
        source_role: r.source_role,
        category: normalizeErrorCategory(r.category),
        raw_category: r.category,
        project_handle: r.project_handle,
        chain_slug: r.chain_slug,
        title: redactSecrets(r.title),
        detail: safeParseDetail(r.detail_json),
        detail_json: redactSecrets(r.detail_json),
        status: r.status,
        boss_notified_at: r.boss_notified_at || null,
        created_at: r.created_at,
        resolved_at: r.resolved_at || null,
      }));

      return {
        data: {
          items,
          counts_by_category: summary.counts_by_category,
          open_count: summary.open_count,
          total: items.length,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/error-center/resolve-bulk',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ ids?: unknown; category?: unknown; all_open?: unknown }>(ctx.req);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const allOpen = body.all_open === true;
      const category = typeof body.category === 'string' ? body.category.trim() : '';
      const ids = Array.isArray(body.ids)
        ? body.ids.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 200)
        : [];

      let resolvedCount = 0;
      if (allOpen) {
        const res = ctx.deps.intelDb
          .prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE status = 'open'`)
          .run(nowIso);
        resolvedCount = Number(res.changes || 0);
      } else if (ids.length > 0) {
        const placeholders = ids.map(() => '?').join(', ');
        const res = ctx.deps.intelDb
          .prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE status = 'open' AND id IN (${placeholders})`)
          .run(nowIso, ...ids);
        resolvedCount = Number(res.changes || 0);
      } else if (category) {
        const res = ctx.deps.intelDb
          .prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE status = 'open' AND category = ?`)
          .run(nowIso, category);
        resolvedCount = Number(res.changes || 0);
      } else {
        throw new HttpError(400, 'INVALID_RESOLVE_FILTER', 'Provide ids, category, or all_open: true');
      }

      const remainingOpenCount = safeCount(ctx.deps.intelDb, `SELECT COUNT(*) AS cnt FROM agent_issues WHERE status = 'open'`);
      return {
        data: {
          resolved_count: resolvedCount,
          remaining_open_count: remainingOpenCount,
          resolved_at: nowIso,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/error-center/:id/resolve',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const res = ctx.deps.intelDb
        .prepare(`UPDATE agent_issues SET status = 'resolved', resolved_at = ? WHERE id = ?`)
        .run(nowIso, id);
      if (Number(res.changes || 0) === 0) {
        throw new HttpError(404, 'ISSUE_NOT_FOUND', `Issue not found: ${id}`);
      }
      return { data: { resolved: true, id, resolved_at: nowIso } };
    },
  },
];
