import { buildLiveResonanceFeed } from '../domain/live-resonance-service.js';
import type { RouteDef } from '../types.js';

export const resonanceRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/resonance/feed',
    access: 'public',
    handler: (ctx) => ({
      data: buildLiveResonanceFeed(ctx.deps.intelDb, {
        window: ctx.url.searchParams.get('window') || '3d',
        filter: ctx.url.searchParams.get('filter') || 'all',
        type: ctx.url.searchParams.get('type') || ctx.url.searchParams.get('kind') || '',
        earlyOnly: ctx.url.searchParams.get('early') === '1' || ctx.url.searchParams.get('filter') === 'early',
        chain: ctx.url.searchParams.get('chain') || 'all',
        isPro: ctx.auth.is_pro,
        nowMs: ctx.deps.nowFn(),
      }),
    }),
  },
];
