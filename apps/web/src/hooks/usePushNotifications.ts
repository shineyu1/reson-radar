import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchDeliveryHistory, type DeliveryHistoryItem } from '../lib/api';
import {
  fireBrowserDesktopNotification,
  getLastSeenPushId,
  setLastSeenPushId,
} from '../lib/browser-notifications';
import {
  ackV3InAppAlert,
  dispatchV3AlertBrowserNotification,
  fetchV3InAppAlerts,
} from '../lib/v3-alerts-api';
import type { NavTab, V3InAppAlertItem } from '../types/api';

interface UsePushNotificationsOptions {
  enabled: boolean;
  activeTab: NavTab;
  onOpenPushRow: (pushId?: number) => void;
  onFocusProject?: (handle: string) => void;
}

const POLL_INTERVAL_MS = 30000;

export function usePushNotifications({
  enabled,
  activeTab,
  onOpenPushRow,
  onFocusProject,
}: UsePushNotificationsOptions) {
  const [unreadPushCount, setUnreadPushCount] = useState(0);
  const [latestAlertBanner, setLatestAlertBanner] = useState<DeliveryHistoryItem | null>(null);
  const [activeInAppAlert, setActiveInAppAlert] = useState<V3InAppAlertItem | null>(null);

  const activeTabRef = useRef<NavTab>(activeTab);
  const onOpenRef = useRef(onOpenPushRow);
  const onFocusRef = useRef(onFocusProject);
  const latestKnownIdRef = useRef<number>(getLastSeenPushId());
  const announcedIdRef = useRef<number>(0);
  const initializedRef = useRef<boolean>(false);
  const notifiedPushIdsRef = useRef<Set<number>>(new Set());
  const notifiedV3AlertIdsRef = useRef<Set<string>>(new Set());

  activeTabRef.current = activeTab;
  onOpenRef.current = onOpenPushRow;
  onFocusRef.current = onFocusProject;

  const markAllPushSeen = useCallback((maxId?: number) => {
    const target = Math.max(latestKnownIdRef.current, Number(maxId || 0));
    if (target > 0) {
      latestKnownIdRef.current = target;
      if (target > announcedIdRef.current) announcedIdRef.current = target;
      setLastSeenPushId(target);
    }
    setUnreadPushCount(0);
    setLatestAlertBanner(null);
  }, []);

  const dismissAlertBanner = useCallback(() => setLatestAlertBanner(null), []);

  const dismissInAppAlert = useCallback((id?: string) => {
    const targetId = id || activeInAppAlert?.id;
    setActiveInAppAlert(null);
    if (targetId) {
      void ackV3InAppAlert(targetId);
    }
  }, [activeInAppAlert?.id]);

  const triggerBrowserTestNotification = useCallback(
    (title: string, body: string, pushId?: number) => {
      if (pushId && pushId > 0) {
        notifiedPushIdsRef.current.add(pushId);
        if (pushId > announcedIdRef.current) announcedIdRef.current = pushId;
      }
      return fireBrowserDesktopNotification({
        title,
        body,
        pushId,
        force: true,
        onClick: (id) => onOpenRef.current(id),
      });
    },
    [],
  );

  useEffect(() => {
    if (activeTab === 'delivery') markAllPushSeen();
  }, [activeTab, markAllPushSeen]);

  useEffect(() => {
    if (!enabled) {
      setUnreadPushCount(0);
      setLatestAlertBanner(null);
      setActiveInAppAlert(null);
      initializedRef.current = false;
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        // 1. Poll V3 In-App Alerts; OS desktop push only fires when `browser_push === true`.
        const v3Res = await fetchV3InAppAlerts({ includeAcked: false, limit: 20 });
        if (!cancelled && v3Res.items.length > 0) {
          const firstUnacked = v3Res.items.find((it) => !it.acked_at) || null;
          if (firstUnacked) {
            setActiveInAppAlert(firstUnacked);
            const dedupKey = firstUnacked.event_id || firstUnacked.id;
            if (firstUnacked.browser_push === true && !notifiedV3AlertIdsRef.current.has(dedupKey)) {
              notifiedV3AlertIdsRef.current.add(dedupKey);
              dispatchV3AlertBrowserNotification(firstUnacked, {
                onClick: (handle) => onFocusRef.current?.(handle),
              });
            }
          }
        }

        // 2. Poll delivery history: update unread badge & fire OS desktop popup for new sent web alerts.
        const res = await fetchDeliveryHistory({ limit: 15 });
        if (cancelled) return;
        const items = Array.isArray(res.items) ? res.items : [];
        if (items.length === 0) {
          initializedRef.current = true;
          return;
        }
        const maxId = items.reduce((m, it) => (it.id > m ? it.id : m), 0);
        if (maxId > latestKnownIdRef.current) latestKnownIdRef.current = maxId;

        const storedSeen = getLastSeenPushId();
        if (!initializedRef.current) {
          initializedRef.current = true;
          announcedIdRef.current = Math.max(announcedIdRef.current, maxId);
          if (storedSeen === 0 || activeTabRef.current === 'delivery') {
            setLastSeenPushId(maxId);
            setUnreadPushCount(0);
          } else {
            setUnreadPushCount(items.filter((it) => it.id > storedSeen).length);
          }
          return;
        }

        const fresh = items.filter((it) => it.id > announcedIdRef.current);
        if (fresh.length > 0) {
          announcedIdRef.current = maxId;
          // Fire OS desktop notifications for sent web_browser rows (server already enforces
          // channel enabled flag, tracking hard gate / featured opt-in, and quiet hours).
          for (const it of fresh) {
            if (it.channel_type !== 'web' || it.status !== 'sent') continue;
            if (notifiedPushIdsRef.current.has(it.id)) continue;
            notifiedPushIdsRef.current.add(it.id);
            fireBrowserDesktopNotification({
              title: it.title || 'Reson 项目提醒',
              body: it.summary || '',
              pushId: it.id,
              onClick: (id) => {
                if (it.project_handle) onFocusRef.current?.(it.project_handle);
                else onOpenRef.current(id);
              },
            });
          }
          if (activeTabRef.current !== 'delivery') {
            setLatestAlertBanner(fresh[0]);
          }
        }

        if (activeTabRef.current === 'delivery') {
          setLastSeenPushId(maxId);
          setUnreadPushCount(0);
          return;
        }

        setUnreadPushCount(items.filter((it) => it.id > storedSeen).length);
      } catch {
        /* non-blocking background poll */
      }
    };

    void poll();
    const timer = window.setInterval(() => void poll(), POLL_INTERVAL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled]);

  return {
    unreadPushCount,
    latestAlertBanner,
    activeInAppAlert,
    markAllPushSeen,
    dismissAlertBanner,
    dismissInAppAlert,
    triggerBrowserTestNotification,
  };
}
