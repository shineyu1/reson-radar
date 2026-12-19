/**
 * Mainnet Launch Readiness & Per-Chain User Alert Subscription Routes.
 * Mounted BEFORE `warroomRoutes` so `/api/v1/warrooms/readiness` never collides with `:slug`.
 */

import {
  getChainReadinessDetail,
  getUserChainLaunchAlertSubscribed,
  listAllChainReadinessDetails,
  setUserChainLaunchAlertSubscribed,
} from '../domain/mainnet-readiness-service.js';
import { WATCHED_READINESS_BY_SLUG } from '../domain/mainnet-readiness-config.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export const warroomReadinessRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/warrooms/readiness',
    access: 'public',
    handler: (ctx) => {
      const items = listAllChainReadinessDetails(ctx.deps.intelDb, ctx.deps.nowFn());
      return { data: { items, total: items.length } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/warrooms/:slug/launch-alert',
    access: 'authenticated',
    handler: (ctx) => {
      const slug = String(ctx.params.slug || '').trim().toLowerCase();
      if (!slug) throw new HttpError(400, 'INVALID_CHAIN', 'Chain slug is required');
      const subscribed = getUserChainLaunchAlertSubscribed(ctx.deps.appDb, ctx.auth.activeUserId!, slug);
      return { data: { slug, subscribed } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/warrooms/:slug/launch-alert',
    access: 'authenticated',
    handler: async (ctx) => {
      const slug = String(ctx.params.slug || '').trim().toLowerCase();
      if (!slug || !WATCHED_READINESS_BY_SLUG[slug]) {
        throw new HttpError(404, 'READINESS_CHAIN_NOT_FOUND', `Mainnet readiness monitor not configured for: ${slug}`);
      }
      const body = await readJsonBody<{ subscribed?: boolean }>(ctx.req);
      const next = body.subscribed !== false;
      const result = setUserChainLaunchAlertSubscribed(
        ctx.deps.appDb,
        ctx.auth.activeUserId!,
        slug,
        next,
        ctx.deps.nowFn(),
      );
      const readiness = getChainReadinessDetail(ctx.deps.intelDb, slug, ctx.deps.nowFn());
      return { data: { ...result, completed_steps: readiness?.completed_steps ?? 0 } };
    },
  },
];
