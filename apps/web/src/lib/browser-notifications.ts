export type BrowserNotifyPermission = 'granted' | 'denied' | 'default' | 'unsupported';

const ENABLED_KEY = 'ar_browser_notify_enabled';
const LAST_SEEN_ID_KEY = 'ar_last_seen_push_id';

export function getBrowserNotifyStatus(): BrowserNotifyPermission {
  if (typeof window === 'undefined' || typeof window.Notification === 'undefined') {
    return 'unsupported';
  }
  const perm = window.Notification.permission;
  if (perm === 'granted' || perm === 'denied') return perm;
  return 'default';
}

export function isBrowserNotifyEnabled(): boolean {
  try {
    const raw = localStorage.getItem(ENABLED_KEY);
    if (raw === '0' || raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

export function setBrowserNotifyEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    /* ignore storage restrictions */
  }
}

export async function requestBrowserNotifyPermission(): Promise<BrowserNotifyPermission> {
  const current = getBrowserNotifyStatus();
  if (current === 'unsupported') return 'unsupported';
  if (current === 'granted') {
    setBrowserNotifyEnabled(true);
    return 'granted';
  }
  try {
    const result = await window.Notification.requestPermission();
    if (result === 'granted') setBrowserNotifyEnabled(true);
    return result === 'granted' || result === 'denied' ? result : 'default';
  } catch {
    return getBrowserNotifyStatus();
  }
}

export function getLastSeenPushId(): number {
  try {
    const n = Number(localStorage.getItem(LAST_SEEN_ID_KEY) || '0');
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

export function setLastSeenPushId(id: number): void {
  if (!Number.isFinite(id) || id <= 0) return;
  try {
    const prev = getLastSeenPushId();
    if (id > prev) localStorage.setItem(LAST_SEEN_ID_KEY, String(Math.floor(id)));
  } catch {
    /* ignore storage restrictions */
  }
}

export function fireBrowserDesktopNotification(opts: {
  title: string;
  body: string;
  tag?: string;
  pushId?: number;
  force?: boolean;
  onClick?: (pushId?: number) => void;
}): boolean {
  if (getBrowserNotifyStatus() !== 'granted') return false;
  if (!opts.force && !isBrowserNotifyEnabled()) return false;
  try {
    const cleanBody = opts.body.replace(/\*\*(.*?)\*\*/g, '$1').trim().slice(0, 180);
    const notif = new window.Notification(opts.title || 'Reson 实时提醒', {
      body: cleanBody || '有新的项目动态，点击进入 Reson 查看',
      tag: opts.tag || (opts.pushId ? `reson-push-${opts.pushId}` : 'reson-push'),
    });
    notif.onclick = () => {
      try {
        window.focus();
      } catch {
        /* ignore */
      }
      opts.onClick?.(opts.pushId);
      notif.close();
    };
    window.setTimeout(() => {
      try {
        notif.close();
      } catch {
        /* ignore */
      }
    }, 10000);
    return true;
  } catch {
    return false;
  }
}
