/**
 * Loopback-only (`127.0.0.1`) Internal Control Server for `RESON_ROLE=worker`.
 * Exposes `/internal/health`, `/internal/scheduler-health`, and `/internal/trigger`
 * with constant-time token auth. NEVER binds to `0.0.0.0`.
 */

import crypto from 'node:crypto';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { BrainAdapter } from '@reson/brain-contract';
import { verifySoulIntegrity } from '@reson/core';
import type { BuiltinScheduler } from './scheduler/index.js';
import type { WorkerInternalConfig } from './role-config.js';

export interface WorkerInternalServerDeps {
  scheduler: BuiltinScheduler;
  brain: BrainAdapter;
  governanceDir: string;
  bellHeartbeats: Map<string, Record<string, unknown>>;
  config: WorkerInternalConfig;
}

function constantTimeTokenMatch(expected: string, provided: string): boolean {
  if (!expected) return true;
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(provided, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

async function readJsonPayload(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > 64 * 1024) throw new Error('Payload too large');
    chunks.push(buf);
  }
  if (chunks.length === 0) return {};
  const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

export function createWorkerInternalServer(deps: WorkerInternalServerDeps): http.Server {
  return http.createServer((req, res) => {
    void (async () => {
      try {
        const providedToken = String(req.headers['x-worker-token'] || '').trim();
        if (!constantTimeTokenMatch(deps.config.token, providedToken)) {
          sendJson(res, 401, { ok: false, error: 'Unauthorized internal worker request' });
          return;
        }

        const method = String(req.method || 'GET').toUpperCase();
        const url = new URL(req.url || '/', `http://127.0.0.1:${deps.config.port}`);

        if (method === 'GET' && url.pathname === '/internal/health') {
          const sched = deps.scheduler.getHealth();
          sendJson(res, 200, {
            ok: true,
            role: 'worker',
            pid: process.pid,
            uptime_seconds: Math.round(process.uptime()),
            memory_rss_mb: Math.round(process.memoryUsage().rss / 1048576),
            scheduler_started: sched.started,
            total_jobs: sched.total_jobs,
            active_in_flight: sched.active_in_flight,
          });
          return;
        }

        if (method === 'GET' && url.pathname === '/internal/scheduler-health') {
          const checkBrain = url.searchParams.get('check_brain') === '1';
          const brainHealth = checkBrain ? await deps.brain.healthCheck() : undefined;
          sendJson(res, 200, {
            ok: true,
            data: {
              ...deps.scheduler.getHealth(),
              soul_integrity: verifySoulIntegrity(deps.governanceDir),
              brain_engine: deps.brain.engineName,
              ...(brainHealth ? { brain_health: brainHealth } : {}),
              bell_agents: Array.from(deps.bellHeartbeats.values()),
            },
          });
          return;
        }

        if (method === 'POST' && url.pathname === '/internal/trigger') {
          const body = await readJsonPayload(req);
          const job = String(body.job || '').trim();
          if (!job) {
            sendJson(res, 400, { ok: false, error: 'Missing required field: job' });
            return;
          }
          const result = await deps.scheduler.runJobNow(job);
          if (!result.ok && result.error?.startsWith('Unknown scheduler job')) {
            sendJson(res, 404, { ok: false, code: 'JOB_NOT_FOUND', error: result.error });
            return;
          }
          sendJson(res, 200, { ok: true, data: result });
          return;
        }

        sendJson(res, 404, { ok: false, error: `Unknown internal route: ${method} ${url.pathname}` });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    })();
  });
}
