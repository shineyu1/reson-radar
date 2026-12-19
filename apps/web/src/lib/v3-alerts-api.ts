/**
 * Reson V3 Wave 2B — In-App Alerts API & Strict Manual-Tracking Browser Push Gate.
 * Constitution V3 Section 5 Red Line:
 * - Browser system notifications (`window.Notification`) MUST ONLY fire when `item.browser_push === true`.
 * - Untracked items (`browser_push === false`) are strictly in-app only — 0 OS notifications ever.
 */

import { apiRequest } from './api-client';
import { fireBrowserDesktopNotification } from './browser-notifications';
import type {
  V3InAppAlertAckResponse,
  V3InAppAlertItem,
  V3InAppAlertListResponse,
} from '../types/v3-wave2b';

type AnyRec = Record<string, unknown>;

function asStr(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : fallback;
}

export function adaptV3InAppAlertItem(raw: unknown): V3InAppAlertItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const id = asStr(r.id);
  if (!id) return null;
  return {
    id,
    event_id: asStr(r.event_id, id),
    project_handle: asStr(r.project_handle).replace(/^@+/, ''),
    alert_kind: asStr(r.alert_kind, 'window'),
    channel: 'in_app',
    browser_push: r.browser_push === true,
    telegram_push: r.telegram_push === true,
    event_status: asStr(r.event_status, 'pending'),
    title_zh: asStr(r.title_zh, '新参与窗口提醒'),
    message_zh: asStr(r.message_zh),
    announced_at: asStr(r.announced_at) || null,
    received_at: asStr(r.received_at) || null,
    expected_open_at: asStr(r.expected_open_at) || null,
    entry_url: asStr(r.entry_url),
    original_post_url: asStr(r.original_post_url),
    calendar_visible: r.calendar_visible === true,
    acked_at: asStr(r.acked_at) || null,
    created_at: asStr(r.created_at),
  };
}

export async function fetchV3InAppAlerts(opts: {
  includeAcked?: boolean;
  limit?: number;
} = {}): Promise<V3InAppAlertListResponse> {
  const qs = new URLSearchParams();
  qs.set('include_acked', opts.includeAcked ? '1' : '0');
  qs.set('limit', String(opts.limit ?? 30));
  try {
    const raw = await apiRequest<AnyRec>(`/api/v1/alerts/in-app?${qs.toString()}`);
    const payload = raw.data && typeof raw.data === 'object' ? (raw.data as AnyRec) : raw;
    const rawItems = Array.isArray(payload.items) ? payload.items : [];
    const items = rawItems
      .map(adaptV3InAppAlertItem)
      .filter((it): it is V3InAppAlertItem => it !== null);
    const total = typeof payload.total === 'number' ? payload.total : items.length;
    const unread_count =
      typeof payload.unread_count === 'number'
        ? payload.unread_count
        : items.filter((it) => !it.acked_at).length;
    return { items, total, unread_count };
  } catch {
    return { items: [], total: 0, unread_count: 0 };
  }
}

export async function ackV3InAppAlert(id: string): Promise<V3InAppAlertAckResponse> {
  const clean = String(id || '').trim();
  if (!clean) return { acked: false, event_id: null, acked_at: null };
  try {
    const raw = await apiRequest<AnyRec>(`/api/v1/alerts/in-app/${encodeURIComponent(clean)}/ack`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    const payload = raw.data && typeof raw.data === 'object' ? (raw.data as AnyRec) : raw;
    return {
      acked: payload.acked === true,
      event_id: asStr(payload.event_id) || null,
      acked_at: asStr(payload.acked_at) || null,
    };
  } catch {
    return { acked: false, event_id: null, acked_at: null };
  }
}

/**
 * Hard Gate: ONLY items explicitly marked `browser_push === true` (manually tracked by user
 * AND cleared by backend state machine) may trigger OS-level Web Notifications.
 */
export function canTriggerBrowserSystemNotification(
  item: Pick<V3InAppAlertItem, 'browser_push'> | null | undefined,
): boolean {
  return Boolean(item && item.browser_push === true);
}

export function dispatchV3AlertBrowserNotification(
  item: V3InAppAlertItem,
  opts: {
    onClick?: (handle: string) => void;
    fireFn?: typeof fireBrowserDesktopNotification;
  } = {},
): boolean {
  if (!canTriggerBrowserSystemNotification(item)) return false;
  if (item.browser_push !== true) return false;
  const fire = opts.fireFn ?? fireBrowserDesktopNotification;
  return fire({
    title: item.title_zh || 'Reson 追踪项目提醒',
    body: item.message_zh || '点击查看最新参与窗口与入口',
    tag: `reson-v3-alert-${item.event_id || item.id}`,
    onClick: () => {
      if (item.project_handle) opts.onClick?.(item.project_handle);
    },
  });
}

