/**
 * Reson V2.1 Wave 3 — Read-Only Emerging-Chain Signal Lamp & 3-Column Board Routes (`<= 60L`).
 * - Public: `GET /api/v1/chains/opportunities`
 * - Public: `GET /api/v1/chains/board`
 */

import { isNonRealPlaceholderChain, listChainOpportunities } from '../agent-loop/chain-opportunity-radar.js';
import { buildChainBoard } from '../domain/chain-board.js';
import type { RouteDef } from '../types.js';

export const chainOpportunityRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/chains/opportunities',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const nowMs = ctx.deps.nowFn();
      const rawTier = String(sp.get('tier') || 'all').trim().toLowerCase();
      const tier: 'all' | 'hot' | 'warm' = rawTier === 'hot' ? 'hot' : rawTier === 'warm' ? 'warm' : 'all';
      const minScore = Number(sp.get('min_score') || 0) || 0;
      const limit = Number(sp.get('limit') || 30) || 30;
      const chains = listChainOpportunities(ctx.deps.intelDb, { nowMs, tier, minScore, limit }).filter(
        (c) => !isNonRealPlaceholderChain(c.slug) && !isNonRealPlaceholderChain(c.display_name_zh),
      );
      const heatingChainsCount = chains.filter((c) => c.is_heating).length;
      const mainnetTeaserChainsCount = chains.filter((c) => c.has_mainnet_teaser).length;
      const hasHeatingChains = heatingChainsCount > 0;
      return {
        data: {
          chains,
          total: chains.length,
          has_heating_chains: hasHeatingChains,
          heating_chains_count: heatingChainsCount,
          mainnet_teaser_chains_count: mainnetTeaserChainsCount,
          updated_at: new Date(nowMs).toISOString(),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/chains/board',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const rawLimit = Number(sp.get('limit_per_col') || 40);
      const limitPerCol = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.floor(rawLimit) : 40;
      return {
        data: buildChainBoard(ctx.deps.intelDb, {
          q: sp.get('q') || '',
          limitPerCol,
          nowMs: ctx.deps.nowFn(),
        }),
      };
    },
  },
];
