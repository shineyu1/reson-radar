/**
 * External User Delivery Routes (`/api/v1/delivery/*`):
 * - Official Telegram Bot (@your_reson_bot) 1-click bind / quiet-hours / unbind / webhook
 * - Custom Feishu Webhook channels (Studio 5-channel cap, zero plaintext secret echo)
 * - Real test push (sends live unless DELIVERY_DRY_RUN=1 or explicit dry_run:true)
 * - Day-27 Monthly Avoidance Receipt preview
 */

import { HttpError, readJsonBody } from '../middleware/envelope.js';
import {
  createUserDeliveryChannel,
  deleteUserDeliveryChannel,
  listUserDeliveryChannels,
  sendTestDeliveryPush,
  updateUserDeliveryChannel,
} from '../delivery/outbox.js';
import { updateAllUserDeliveryPrefs } from '../delivery/unified-rules.js';
import { findUserPrefDefaults, readEffectivePrefDefaultsDto } from '../delivery/user-pref-defaults.js';
import {
  checkOfficialTelegramWebhookSecret,
  getTelegramBindStatus,
  handleOfficialTelegramUpdate,
  initTelegramBind,
  unbindTelegram,
  updateTelegramBindPreferences,
} from '../delivery/official-tg-bot.js';
import { buildUserMonthlyAvoidanceReceipt } from '../delivery/monthly-receipt.js';
import { listUserDeliveryHistory } from '../delivery/delivery-history.js';
import type { RouteDef } from '../types.js';

export const deliveryRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/delivery/channels',
    access: 'authenticated',
    handler: (ctx) => {
      const channels = listUserDeliveryChannels(ctx.deps.appDb, ctx.auth.activeUserId!, ctx.deps.nowFn(), ctx.deps.env);
      const tg = getTelegramBindStatus(ctx.deps.appDb, ctx.auth.activeUserId!, { env: ctx.deps.env });
      return {
        data: {
          items: channels,
          total: channels.length,
          max_custom_channels: ctx.auth.quotas.max_custom_channels,
          official_telegram: tg,
          // Unbound users still render the rules form from these saved user-level defaults
          // (or the built-in unified defaults before the first save).
          pref_defaults: readEffectivePrefDefaultsDto(ctx.deps.appDb, ctx.auth.activeUserId!),
          pref_defaults_saved: Boolean(findUserPrefDefaults(ctx.deps.appDb, ctx.auth.activeUserId!)),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/delivery/preferences',
    access: 'authenticated',
    handler: (ctx) => {
      const channels = listUserDeliveryChannels(ctx.deps.appDb, ctx.auth.activeUserId!, ctx.deps.nowFn(), ctx.deps.env);
      const bound = channels.find((c) => c.enabled) ?? channels[0] ?? null;
      const effectiveDefaults = readEffectivePrefDefaultsDto(ctx.deps.appDb, ctx.auth.activeUserId!);
      const savedDefaults = findUserPrefDefaults(ctx.deps.appDb, ctx.auth.activeUserId!);
      return {
        data: {
          has_channels: channels.length > 0,
          has_saved_defaults: Boolean(savedDefaults),
          // Channel rows carry the unified rules once anything is bound; otherwise echo saved
          // defaults, falling back to the built-in unified defaults before the first save.
          preferences: bound ?? effectiveDefaults,
          pref_defaults: effectiveDefaults,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/delivery/channels',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        name: string;
        channel_type: string;
        config: Record<string, unknown>;
        enabled?: boolean;
        topic_filter?: string[];
        watchlist_only?: boolean;
        push_scope?: 'watchlist_plus_s' | 'watchlist_only' | 'all';
        daily_push_cap?: number;
        quiet_hours_start?: string;
        quiet_hours_end?: string;
        timezone?: string;
        bypass_quiet_for_critical?: boolean;
        daily_digest_time?: string;
        alert_prefs?: Record<string, boolean>;
        lang?: 'zh' | 'en';
      }>(ctx.req);

      const channel = createUserDeliveryChannel(
        ctx.deps.appDb,
        ctx.auth.activeUserId!,
        ctx.auth.plan_tier,
        ctx.auth.is_owner,
        body,
        ctx.deps.nowFn(),
        ctx.deps.env
      );
      return { status: 201, data: { channel } };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/delivery/preferences',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<Record<string, unknown>>(ctx.req);
      const result = updateAllUserDeliveryPrefs(
        ctx.deps.appDb,
        ctx.auth.activeUserId!,
        body,
        ctx.deps.nowFn(),
        ctx.deps.env,
      );
      return { data: result };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/delivery/channels/:id',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<Record<string, unknown>>(ctx.req);
      const channel = updateUserDeliveryChannel(
        ctx.deps.appDb,
        ctx.auth.activeUserId!,
        ctx.params.id || '',
        body,
        ctx.deps.nowFn(),
        ctx.deps.env
      );
      return { data: { channel } };
    },
  },
  {
    method: 'DELETE',
    pattern: '/api/v1/delivery/channels/:id',
    access: 'authenticated',
    handler: (ctx) => ({
      data: deleteUserDeliveryChannel(ctx.deps.appDb, ctx.auth.activeUserId!, ctx.params.id || ''),
    }),
  },
  {
    method: 'POST',
    pattern: '/api/v1/delivery/test',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ channel_id?: string; dry_run?: boolean }>(ctx.req);
      const result = await sendTestDeliveryPush(ctx.deps.appDb, ctx.auth.activeUserId!, {
        channelId: body.channel_id,
        dryRun: body.dry_run,
        lang: ctx.auth.lang,
        fetchFn: ctx.deps.fetchFn,
        env: ctx.deps.env,
        nowMs: ctx.deps.nowFn(),
      });
      return { data: result };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/delivery/official-tg/init',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ timezone?: string }>(ctx.req);
      const result = initTelegramBind(ctx.deps.appDb, ctx.auth.activeUserId!, {
        timezone: body.timezone,
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return { data: result };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/delivery/official-tg/status',
    access: 'authenticated',
    handler: (ctx) => ({
      data: getTelegramBindStatus(ctx.deps.appDb, ctx.auth.activeUserId!, { env: ctx.deps.env }),
    }),
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/delivery/official-tg/preferences',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<Record<string, unknown>>(ctx.req);
      const result = updateTelegramBindPreferences(ctx.deps.appDb, ctx.auth.activeUserId!, body, {
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return { data: result };
    },
  },
  {
    method: 'DELETE',
    pattern: '/api/v1/delivery/official-tg',
    access: 'authenticated',
    handler: (ctx) => ({
      data: unbindTelegram(ctx.deps.appDb, ctx.auth.activeUserId!, { env: ctx.deps.env }),
    }),
  },
  {
    method: 'POST',
    pattern: '/api/v1/delivery/webhook/telegram',
    access: 'public',
    handler: async (ctx) => {
      const check = checkOfficialTelegramWebhookSecret(ctx.req, ctx.deps.env.OFFICIAL_TG_WEBHOOK_SECRET || '');
      if (!check.ok) {
        throw new HttpError(check.status, check.code, check.message);
      }
      const update = await readJsonBody<Record<string, unknown>>(ctx.req);
      const res = await handleOfficialTelegramUpdate(ctx.deps.appDb, update, {
        botToken: ctx.deps.env.OFFICIAL_TG_BOT_TOKEN || '',
        fetchFn: ctx.deps.fetchFn,
        dryRun: String(ctx.deps.env.DELIVERY_DRY_RUN || '') === '1',
        nowMs: ctx.deps.nowFn(),
        env: ctx.deps.env,
      });
      return { data: res };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/delivery/history',
    access: 'authenticated',
    handler: (ctx) => ({
      data: listUserDeliveryHistory(ctx.deps.appDb, ctx.deps.intelDb, ctx.auth.activeUserId!, {
        limit: Number(ctx.url.searchParams.get('limit') || 40),
        eventType: ctx.url.searchParams.get('event_type') || 'all',
        nowMs: ctx.deps.nowFn(),
      }),
    }),
  },
  {
    method: 'GET',
    pattern: '/api/v1/delivery/monthly-receipt',
    access: 'authenticated',
    handler: (ctx) => ({
      data: buildUserMonthlyAvoidanceReceipt(ctx.deps.appDb, ctx.deps.intelDb, ctx.auth.activeUserId!, {
        nowMs: ctx.deps.nowFn(),
      }),
    }),
  },
];
