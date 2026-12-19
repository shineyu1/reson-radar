/**
 * Track A: Radar API Routes (`/api/v1/radar/*`).
 * - GET  /api/v1/radar/sources          (public)
 * - GET  /api/v1/radar/events           (public, strict Free sanitization & 10-item cap)
 * - POST /api/v1/radar/sync             (admin)
 * - POST /api/v1/radar/events/:id/archive (admin, soft archive only)
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteContext, RouteDef } from '../types.js';
import { RadarService } from './service.js';
import type { RadarSeverity, RadarSourceCategory } from './types.js';

const VALID_CATEGORIES = new Set<string>([
  'all',
  'launchpad_bsc',
  'launchpad_sol',
  'launchpad_evm',
  'dex_new_pool',
  'geek_early_clue',
  'cex_announcement',
]);

const VALID_SEVERITIES = new Set<string>(['all', 'critical', 'high', 'normal']);

const serviceByDb = new WeakMap<DatabaseSync, RadarService>();

function getRadarService(ctx: RouteContext): RadarService {
  let svc = serviceByDb.get(ctx.deps.intelDb);
  if (!svc) {
    svc = new RadarService({
      intelDb: ctx.deps.intelDb,
      fetchFn: ctx.deps.fetchFn,
      nowFn: ctx.deps.nowFn,
    });
    serviceByDb.set(ctx.deps.intelDb, svc);
  }
  return svc;
}

export const radarRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/radar/sources',
    access: 'public',
    handler: (ctx) => {
      const svc = getRadarService(ctx);
      return { data: svc.getSourcesSnapshot() };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/radar/events',
    access: 'public',
    handler: (ctx) => {
      const svc = getRadarService(ctx);
      const rawCat = String(ctx.url.searchParams.get('category') || 'all').trim();
      const rawSev = String(ctx.url.searchParams.get('severity') || 'all').trim();
      const chain = String(ctx.url.searchParams.get('chain') || 'all').trim();
      const q = String(ctx.url.searchParams.get('q') || '').trim();
      const onlyResonant =
        ctx.url.searchParams.get('only_resonant') === '1' ||
        ctx.url.searchParams.get('only_resonant') === 'true';
      const limit = Number(ctx.url.searchParams.get('limit') || 50);

      const category = (VALID_CATEGORIES.has(rawCat) ? rawCat : 'all') as RadarSourceCategory | 'all';
      const severity = (VALID_SEVERITIES.has(rawSev) ? rawSev : 'all') as RadarSeverity | 'all';

      const data = svc.listEvents(
        { category, chain, severity, q, onlyResonant, limit },
        ctx.auth
      );
      return { data };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/radar/sync',
    access: 'admin',
    handler: async (ctx) => {
      const svc = getRadarService(ctx);
      const body = await readJsonBody<{ source_ids?: string[] }>(ctx.req);
      const sourceIds = Array.isArray(body?.source_ids)
        ? body.source_ids.map((s) => String(s || '').trim()).filter(Boolean)
        : undefined;
      const result = await svc.syncSources(sourceIds);
      return { data: result };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/radar/events/:id/archive',
    access: 'admin',
    handler: (ctx) => {
      const svc = getRadarService(ctx);
      const id = String(ctx.params.id || '').trim();
      const res = svc.archiveEvent(id);
      if (!res) {
        throw new HttpError(404, 'RADAR_EVENT_NOT_FOUND', 'Radar event not found');
      }
      return { data: res };
    },
  },
];
