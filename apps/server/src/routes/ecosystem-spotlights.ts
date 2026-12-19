/**
 * Hot Ecosystem Spotlights & Owner Seed-Incubation Routes (`<= 120L`).
 * - Public: `GET /api/v1/ecosystems/spotlights`, `GET /api/v1/ecosystems/spotlights/:slug`
 * - Owner-only (stealth 404 for non-owners): `POST /api/v1/ecosystems/spotlights`, `PATCH /api/v1/ecosystems/spotlights/:slug`
 */

import {
  addSpotlightSeed,
  getSpotlightEcosystemDetail,
  listSpotlightEcosystems,
  updateSpotlightStatus,
  upsertSpotlightEcosystem,
  type SpotlightKind,
} from '../domain/ecosystem-hub-service.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { verifyStrictAdminAccess } from '../middleware/security-guards.js';
import type { RouteDef } from '../types.js';

function assertOwnerOrStealth404(ctx: Parameters<RouteDef['handler']>[0]): void {
  const isOwner = Boolean(
    ctx.auth.is_owner || ctx.adminActor || verifyStrictAdminAccess(ctx.req, { authCtx: ctx.auth, env: ctx.deps.env }).ok,
  );
  if (!isOwner) throw new HttpError(404, 'NOT_FOUND', 'Not found');
}

export const ecosystemSpotlightRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/ecosystems/spotlights',
    access: 'public',
    handler: (ctx) => {
      const isOwner = Boolean(ctx.auth.is_owner || ctx.adminActor);
      const data = listSpotlightEcosystems(ctx.deps.intelDb, {
        isPro: ctx.auth.is_pro || isOwner,
        lang: ctx.auth.lang,
        nowMs: ctx.deps.nowFn(),
      });
      return { data };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/ecosystems/spotlights/:slug',
    access: 'public',
    handler: (ctx) => {
      const isOwner = Boolean(ctx.auth.is_owner || ctx.adminActor || verifyStrictAdminAccess(ctx.req, { authCtx: ctx.auth, env: ctx.deps.env }).ok);
      const detail = getSpotlightEcosystemDetail(ctx.deps.intelDb, ctx.params.slug || '', {
        isPro: ctx.auth.is_pro || isOwner,
        isOwner,
        lang: ctx.auth.lang,
        nowMs: ctx.deps.nowFn(),
      });
      if (!detail) throw new HttpError(404, 'SPOTLIGHT_NOT_FOUND', `Ecosystem spotlight not found: ${ctx.params.slug}`);
      return { data: detail };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/ecosystems/spotlights',
    access: 'public',
    handler: async (ctx) => {
      assertOwnerOrStealth404(ctx);
      const body = await readJsonBody<{
        slug?: string;
        kind?: SpotlightKind;
        display_name_zh?: string;
        display_name_en?: string;
        tagline_zh?: string;
        tagline_en?: string;
        parent_chain_slug?: string;
        seed_handles?: string[];
        keywords?: string[];
        pinned_order?: number;
      }>(ctx.req);
      const nameZh = String(body.display_name_zh || '').trim();
      if (!nameZh) throw new HttpError(400, 'INVALID_INPUT', 'display_name_zh is required');
      const res = upsertSpotlightEcosystem(
        ctx.deps.intelDb,
        {
          slug: body.slug,
          kind: body.kind,
          display_name_zh: nameZh,
          display_name_en: body.display_name_en,
          tagline_zh: body.tagline_zh,
          tagline_en: body.tagline_en,
          parent_chain_slug: body.parent_chain_slug,
          seed_handles: Array.isArray(body.seed_handles) ? body.seed_handles : [],
          keywords: Array.isArray(body.keywords) ? body.keywords : [],
          pinned_order: body.pinned_order,
        },
        ctx.deps.nowFn(),
      );
      const detail = getSpotlightEcosystemDetail(ctx.deps.intelDb, res.slug, {
        isPro: true,
        lang: ctx.auth.lang,
        nowMs: ctx.deps.nowFn(),
      });
      return { data: { ...res, detail } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/ecosystems/spotlights/:slug/seeds',
    access: 'public',
    handler: async (ctx) => {
      assertOwnerOrStealth404(ctx);
      const body = await readJsonBody<{ handle?: string }>(ctx.req);
      const res = addSpotlightSeed(ctx.deps.intelDb, ctx.params.slug || '', String(body.handle || ''), ctx.deps.nowFn());
      if (!res) throw new HttpError(400, 'INVALID_SEED', 'Valid X handle and spotlight slug are required');
      return { data: res };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/ecosystems/spotlights/:slug',
    access: 'public',
    handler: async (ctx) => {
      assertOwnerOrStealth404(ctx);
      const body = await readJsonBody<{ status?: 'active' | 'archived' }>(ctx.req);
      const status = body.status === 'archived' ? 'archived' : 'active';
      const updated = updateSpotlightStatus(ctx.deps.intelDb, ctx.params.slug || '', status, ctx.deps.nowFn());
      if (!updated) throw new HttpError(404, 'SPOTLIGHT_NOT_FOUND', `Spotlight not found: ${ctx.params.slug}`);
      return { data: { ok: true, slug: ctx.params.slug, status } };
    },
  },
];
