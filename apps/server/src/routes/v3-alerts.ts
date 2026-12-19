/**
 * Reson V3 Wave 2A — In-App Alert Query & Ack Routes (`<= 60` lines).
 * - `GET /api/v1/alerts/in-app` — returns unacknowledged one-shot in-app prompts (never authorizes outbound push)
 * - `POST /api/v1/alerts/in-app/:id/ack` — marks an in-app prompt as displayed/acknowledged
 */

import { HttpError } from '../middleware/envelope.js';
import { ackInAppAlert, listInAppAlerts } from '../delivery/v3-alert-engine.js';
import type { RouteDef } from '../types.js';

export const v3AlertRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/alerts/in-app',
    access: 'authenticated',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const includeAcked = sp.get('include_acked') === '1' || sp.get('include_acked') === 'true';
      const limit = Number(sp.get('limit') || 30);
      const items = listInAppAlerts(ctx.deps.appDb, ctx.auth.activeUserId!, { includeAcked, limit });
      return {
        data: {
          items,
          total: items.length,
          unread_count: items.filter((i) => !i.acked_at).length,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/alerts/in-app/:id/ack',
    access: 'authenticated',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      if (!id) throw new HttpError(400, 'INVALID_ALERT_ID', 'Alert id is required');
      const res = ackInAppAlert(ctx.deps.appDb, ctx.auth.activeUserId!, id, ctx.deps.nowFn());
      if (!res.acked) throw new HttpError(404, 'ALERT_NOT_FOUND', `In-app alert not found: ${id}`);
      return { data: res };
    },
  },
];
