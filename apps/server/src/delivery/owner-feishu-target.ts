/**
 * Wave 18 — Owner Primary Feishu Target Resolver (`<75` lines).
 * Resolves Owner's Feishu webhook from `FEISHU_BOSS_WEBHOOK_URL` first,
 * then falls back to Owner's enabled `feishu_webhook` channel in `app.db`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { readChannelConfig } from './channel-secrets.js';

export interface OwnerFeishuTarget {
  webhookUrl: string;
  secret: string;
  source: 'env' | 'owner_channel';
}

export function resolveOwnerFeishuTarget(
  appDb: DatabaseSync | null | undefined,
  env: Record<string, string | undefined> = process.env,
): OwnerFeishuTarget | null {
  const envUrl = String(env.FEISHU_BOSS_WEBHOOK_URL || '').trim();
  if (envUrl) {
    const envSecret = String(env.FEISHU_BOSS_SIGNING_SECRET ?? env.FEISHU_BOSS_WEBHOOK_SECRET ?? '').trim();
    return { webhookUrl: envUrl, secret: envSecret, source: 'env' };
  }

  if (!appDb) return null;
  try {
    const row = appDb
      .prepare(
        `SELECT c.config_json
         FROM user_delivery_channels c
         INNER JOIN users u ON u.id = c.user_id
         WHERE u.role = 'owner' AND c.channel_type = 'feishu_webhook' AND c.enabled = 1
         ORDER BY c.updated_at DESC
         LIMIT 1`,
      )
      .get() as { config_json?: string } | undefined;
    if (!row?.config_json) return null;
    const cfg = readChannelConfig(row.config_json, env);
    const webhookUrl = String(cfg.webhook_url || '').trim();
    if (!webhookUrl) return null;
    const secret = String(cfg.secret || '').trim();
    return { webhookUrl, secret, source: 'owner_channel' };
  } catch {
    return null;
  }
}
