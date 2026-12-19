/**
 * Oracle Proof-of-Record & Discoverer Leaderboard Routes (`/api/v1/oracle`, `/api/v1/leaderboard/discoverers`).
 * Transparent denominator + <200ms cached/indexed response.
 */

import { getOracleSummary } from '../domain/oracle-service.js';
import type { RouteDef } from '../types.js';

export const oracleRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/oracle',
    access: 'public',
    handler: (ctx) => ({
      data: getOracleSummary(ctx.deps.appDb, ctx.deps.intelDb, {
        lang: ctx.auth.lang,
        nowMs: ctx.deps.nowFn(),
      }),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/leaderboard/discoverers',
    access: 'public',
    handler: (ctx) => {
      const summary = getOracleSummary(ctx.deps.appDb, ctx.deps.intelDb, {
        lang: ctx.auth.lang,
        nowMs: ctx.deps.nowFn(),
      });
      return {
        data: {
          denominator: summary.denominator,
          official_wins: summary.official_wins,
          discoverers: summary.discoverers,
          cached_at: summary.cached_at,
        },
      };
    },
  },
];
