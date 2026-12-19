/**
 * Per-User Chain Mainnet Launch Alert Subscription Helpers.
 * `user_chain_launch_alerts` is the ONLY authority for `mainnet_launch_alert` recipients:
 * users must explicitly subscribe (`subscribed = 1`) to a chain to receive its launch alerts.
 */

import type { DatabaseSync } from 'node:sqlite';

const initializedDbs = new WeakSet<DatabaseSync>();

export function ensureUserLaunchAlertTable(appDb: DatabaseSync): void {
  if (initializedDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS user_chain_launch_alerts (
      user_id TEXT NOT NULL,
      chain_slug TEXT NOT NULL,
      subscribed INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (user_id, chain_slug)
    );
  `);
  initializedDbs.add(appDb);
}

export function normalizeChainSlug(rawSlug: unknown): string {
  return String(rawSlug ?? '').trim().toLowerCase();
}

export function extractChainSlugFromHandle(rawHandle: unknown): string | null {
  const handle = String(rawHandle ?? '').trim().replace(/^@+/, '').toLowerCase();
  if (!handle.startsWith('__chain:')) return null;
  const slug = normalizeChainSlug(handle.slice('__chain:'.length));
  return slug || null;
}

export function listChainLaunchSubscriberIds(appDb: DatabaseSync, rawSlug: string): string[] {
  const slug = normalizeChainSlug(rawSlug);
  if (!slug) return [];
  try {
    ensureUserLaunchAlertTable(appDb);
    const rows = appDb
      .prepare(`SELECT user_id FROM user_chain_launch_alerts WHERE chain_slug = ? AND subscribed = 1 ORDER BY user_id ASC`)
      .all(slug) as Array<{ user_id?: string }>;
    return rows.map((r) => String(r.user_id || '').trim()).filter(Boolean);
  } catch {
    return [];
  }
}

export function isUserSubscribedToChainLaunch(appDb: DatabaseSync, userId: string, rawSlug: string): boolean {
  const slug = normalizeChainSlug(rawSlug);
  const uid = String(userId || '').trim();
  if (!uid || !slug) return false;
  try {
    ensureUserLaunchAlertTable(appDb);
    const row = appDb
      .prepare(`SELECT subscribed FROM user_chain_launch_alerts WHERE user_id = ? AND chain_slug = ? LIMIT 1`)
      .get(uid, slug) as { subscribed?: number } | undefined;
    return Number(row?.subscribed || 0) === 1;
  } catch {
    return false;
  }
}
