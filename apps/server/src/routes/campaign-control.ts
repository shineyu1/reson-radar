/**
 * Campaign Access Gate, Early Users Wall & Stealth Owner Control Panel Routes.
 * All `/api/v1/admin/control/*` routes require `access: 'admin'` and return 404 to non-owners.
 */

import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { getLandingShowcaseSwr } from '../domain/landing-showcase-cache.js';
import {
  adminUpdateUserAccess,
  getCampaignSettings,
  listAdminControlUsers,
  listEarlyUsersWall,
  runDailyRetentionCheck,
  updateCampaignSettings,
  verifyAndUnlockCampaign,
} from '../auth/campaign-access-service.js';
import type { RouteDef } from '../types.js';

export const campaignControlRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/landing/showcase',
    access: 'public',
    handler: async (ctx) => {
      const lang = ctx.auth.lang;
      const nowMs = ctx.deps.nowFn();
      const data = await getLandingShowcaseSwr(ctx.deps.appDb, ctx.deps.intelDb, { lang, nowMs });
      return { data };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/campaign/early-users',
    access: 'public',
    handler: (ctx) => {
      const settings = getCampaignSettings(ctx.deps.appDb, ctx.deps.nowFn());
      const users = listEarlyUsersWall(ctx.deps.appDb, 60);
      return {
        data: {
          settings: {
            gate_enabled: settings.gate_enabled,
            campaign_enabled: settings.campaign_enabled,
            target_x_handle: settings.target_x_handle,
            target_tweet_url: settings.target_tweet_url,
            retention_days_required: settings.retention_days_required,
          },
          total_early_users: users.length,
          users,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/campaign/verify',
    access: 'authenticated',
    handler: async (ctx) => {
      if (!ctx.auth.user) throw new HttpError(401, 'AUTH_REQUIRED', '请先使用 X 账号登录');
      const body = await readJsonBody<{ proof_url?: string }>(ctx.req);
      const result = await verifyAndUnlockCampaign(ctx.deps.appDb, ctx.auth.user, {
        proofUrl: body.proof_url,
        nowMs: ctx.deps.nowFn(),
        fetchFn: ctx.deps.fetchFn,
      });
      return { data: result };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/control/overview',
    access: 'admin',
    handler: (ctx) => {
      const nowMs = ctx.deps.nowFn();
      const settings = getCampaignSettings(ctx.deps.appDb, nowMs);
      const users = listAdminControlUsers(ctx.deps.appDb, nowMs);
      const stats = {
        total_users: users.length,
        unlocked_users: users.filter((u) => u.has_access).length,
        campaign_active: users.filter((u) => u.access_reason === 'campaign').length,
        retention_graduated: users.filter((u) => u.access_reason === 'campaign' && u.retention_locked).length,
        paid_users: users.filter((u) => u.access_reason === 'paid').length,
        revoked_or_banned: users.filter((u) => u.access_reason === 'revoked' || u.access_reason === 'banned').length,
      };
      return { data: { settings, stats, users } };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/admin/control/settings',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        gate_enabled?: boolean;
        campaign_enabled?: boolean;
        target_x_handle?: string;
        target_tweet_url?: string;
        retention_days_required?: number;
      }>(ctx.req);
      const settings = updateCampaignSettings(ctx.deps.appDb, body, ctx.deps.nowFn());
      return { data: { settings } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/control/users/:userId/action',
    access: 'admin',
    handler: async (ctx) => {
      const userId = ctx.params.userId || '';
      const body = await readJsonBody<{ action?: string }>(ctx.req);
      const valid = new Set(['grant_free', 'revoke', 'grant_pro_30d', 'ban', 'unban']);
      const action = String(body.action || '');
      if (!userId || !valid.has(action)) {
        throw new HttpError(400, 'INVALID_ACTION', 'Invalid user control action');
      }
      const res = adminUpdateUserAccess(
        ctx.deps.appDb,
        userId,
        action as 'grant_free' | 'revoke' | 'grant_pro_30d' | 'ban' | 'unban',
        ctx.deps.nowFn(),
      );
      return { data: res };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/control/retention-check',
    access: 'admin',
    handler: async (ctx) => {
      const result = await runDailyRetentionCheck(ctx.deps.appDb, {
        nowMs: ctx.deps.nowFn(),
        fetchFn: ctx.deps.fetchFn,
      });
      return { data: result };
    },
  },
];
