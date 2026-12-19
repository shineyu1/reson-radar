import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, X } from 'lucide-react';
import {
  fetchDeliveryChannels,
  sendDeliveryTestPush,
} from '../lib/api';
import { fireBrowserDesktopNotification } from '../lib/browser-notifications';
import { peekSwrCache } from '../lib/api-swr-cache';
import { prefDefaultsToSource, UNBOUND_PREFS_KEY } from '../lib/delivery-prefs';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse, DeliveryChannel, DeliveryPrefDefaults } from '../types/api';
import { DeliveryPreferencesForm } from './DeliveryPreferencesForm';
import { FreePlanGate } from './FreePlanGate';
import { PushChannelsPanel } from './PushChannelsPanel';

interface NotificationPanelProps {
  open: boolean;
  onClose: () => void;
  authMe: AuthMeResponse;
  /** When true (opened from the 项目精选 empty state) the rules section starts expanded and focused. */
  focusRules?: boolean;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onChannelsSynced?: (connected: boolean) => void;
  onTriggerBrowserTest?: (title: string, body: string, pushId?: number) => boolean;
  onMarkAllPushSeen?: (maxId?: number) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type ChannelsCache = {
  channels: DeliveryChannel[];
  pref_defaults?: DeliveryPrefDefaults | null;
};

export function NotificationPanel({
  open, onClose, authMe, focusRules = false, onOpenUpgrade, onOpenAuth,
  onChannelsSynced, onTriggerBrowserTest, onMarkAllPushSeen, onToast,
}: NotificationPanelProps) {
  const { pick } = useI18n();
  const isAuthed = Boolean(authMe.authenticated);
  const isPro = authMe.plan_tier !== 'free';

  const initCh = peekSwrCache<ChannelsCache>('delivery:channels');

  const [channels, setChannels] = useState<DeliveryChannel[]>(() => initCh?.channels ?? []);
  const [prefDefaults, setPrefDefaults] = useState<DeliveryPrefDefaults | null>(() => initCh?.pref_defaults ?? null);
  const [loadingChannels, setLoadingChannels] = useState(false);
  const [testingId, setTestingId] = useState<string | null>(null);
  const [showRules, setShowRules] = useState(focusRules);

  const loadChannels = useCallback(async () => {
    if (!isAuthed) return;
    const cached = peekSwrCache<ChannelsCache>('delivery:channels');
    if (!cached && channels.length === 0) setLoadingChannels(true);
    try {
      const res = await fetchDeliveryChannels();
      setChannels(res.channels);
      setPrefDefaults(res.pref_defaults ?? null);
      onChannelsSynced?.(res.channels.some((c) => c.enabled));
    } catch (err) {
      if (!cached) onToast(err instanceof Error ? err.message : pick('加载提醒设置失败', 'Failed to load channels'), 'error');
    } finally {
      setLoadingChannels(false);
    }
  }, [isAuthed, onChannelsSynced, onToast, pick]);

  useEffect(() => {
    if (!open) return;
    setShowRules(focusRules);
    void loadChannels();
  }, [open, focusRules, loadChannels]);

  // Opened from the 项目精选 empty state: bring the (now expanded) rules card into view.
  useEffect(() => {
    if (!open || !focusRules) return;
    const timer = setTimeout(() => {
      document.getElementById('notification-rules-section')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
    return () => clearTimeout(timer);
  }, [open, focusRules]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const rulesChannel = channels.find((c) => c.enabled) ?? channels[0] ?? null;

  const handleTestPush = async (channelId?: string) => {
    setTestingId(channelId || '__pending__');
    try {
      let targetId = channelId || channels.find((c) => c.enabled)?.id || channels[0]?.id || '';
      if (!targetId) {
        const fresh = await fetchDeliveryChannels();
        setChannels(fresh.channels);
        targetId = (fresh.channels.find((c) => c.enabled) ?? fresh.channels[0])?.id || '';
      }
      const res = targetId ? await sendDeliveryTestPush(targetId) : { sent: false, delivered: false, detail: '' };
      if (res.sent || res.delivered) {
        const targetCh = channels.find((c) => c.id === targetId);
        if (targetCh?.channel_type === 'web' || res.channel_type === 'web_browser') {
          const title = res.preview?.title || pick('Reson · 浏览器桌面通知测试', 'Reson · Desktop Notification Test');
          const body = res.preview?.summary || pick('浏览器桌面通知已开启，保持网页打开即可实时收到系统弹窗提醒。', 'Desktop notifications are connected. Keep Reson open to receive alerts.');
          const fired = onTriggerBrowserTest
            ? onTriggerBrowserTest(title, body, res.outbox_id)
            : fireBrowserDesktopNotification({ title, body, pushId: res.outbox_id, force: true });
          if (res.outbox_id) onMarkAllPushSeen?.(res.outbox_id);
          onToast(
            fired
              ? pick('已发送桌面测试弹窗，请留意系统通知', 'Desktop test notification popped up')
              : pick('测试记录已写入通知列表（请确认浏览器已允许通知权限）', 'Test logged — please verify browser notification permission'),
            'success',
          );
        } else {
          onToast(pick('测试提醒已发送，请在通知列表查看', 'Test notification sent — see notifications above'), 'success');
        }
      } else {
        onToast(res.detail || pick('测试提醒未送达', 'Push undelivered'), 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('发送测试提醒失败', 'Test push failed'), 'error');
    } finally {
      setTestingId(null);
    }
  };

  if (!open) return null;

  return (
    <div
      data-testid="notification-panel-overlay"
      className="fixed inset-0 z-[80] flex justify-end bg-black/45 backdrop-blur-[1px]"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <aside
        data-testid="notification-panel"
        role="dialog"
        aria-modal="true"
        aria-label={pick('通知设置', 'Notification settings')}
        className="h-full w-full sm:w-[420px] max-w-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] flex flex-col overflow-hidden"
      >
        <div className="shrink-0 border-b border-[var(--border-soft)] px-3.5 py-3 flex items-center justify-between gap-2">
          <h2 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0 truncate">
            {pick('通知设置', 'Notification Settings')}
          </h2>
          <button
            type="button"
            data-testid="notification-panel-close-btn"
            onClick={onClose}
            aria-label={pick('关闭', 'Close')}
            title={pick('关闭', 'Close')}
            className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <div data-testid="notification-settings-view" className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg)]/40 p-3.5 space-y-4">
          {!isAuthed ? (
            <FreePlanGate scene="delivery" onUpgradeToPro={onOpenUpgrade} onSignIn={onOpenAuth} />
          ) : (
            <>
              <section data-testid="notification-settings-channels" className="space-y-2">
                <h3 className="ar-heading text-[12.5px] font-semibold text-[var(--ink)] m-0">
                  {pick('通知渠道', 'Channels')}
                </h3>
                <PushChannelsPanel
                  channels={channels}
                  loadingChannels={loadingChannels}
                  isPro={isPro}
                  testingId={testingId}
                  onTestChannel={(id) => void handleTestPush(id)}
                  onReloadChannels={loadChannels}
                  onOpenUpgrade={onOpenUpgrade}
                  onToast={onToast}
                />
              </section>

              {/* Alert rules stay visible whether or not a channel is bound: unbound users save
                  user-level defaults that their next channel inherits. */}
              <div
                data-testid="notification-settings-rules"
                id="notification-rules-section"
                className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden scroll-mt-3"
              >
                <button
                  type="button"
                  data-testid="notification-rules-toggle"
                  aria-expanded={showRules}
                  aria-controls="notification-rules-form"
                  onClick={() => setShowRules((v) => !v)}
                  className="w-full px-4 py-2.5 flex items-center justify-between gap-2 text-left hover:bg-[var(--hover)] ar-ease"
                >
                  <span className="text-xs text-[var(--ink-2)]">
                    {pick('提醒规则：只提醒你手动追踪的项目', 'Alert rules: only manually tracked projects')}
                  </span>
                  {showRules ? <ChevronUp size={14} className="shrink-0 text-[var(--muted)]" /> : <ChevronDown size={14} className="shrink-0 text-[var(--muted)]" />}
                </button>
                {showRules && (
                  <div id="notification-rules-form" className="border-t border-[var(--border-soft)] p-4">
                    <DeliveryPreferencesForm
                      key={`${rulesChannel?.id || UNBOUND_PREFS_KEY}:${rulesChannel?.updated_at || prefDefaults?.updated_at || ''}:${channels.length}`}
                      channel={rulesChannel ?? prefDefaultsToSource(prefDefaults)}
                      formId={rulesChannel?.id || UNBOUND_PREFS_KEY}
                      unbound={!rulesChannel}
                      onSaved={() => void loadChannels()}
                      onToast={onToast}
                    />
                  </div>
                )}
              </div>
              {!rulesChannel && loadingChannels && (
                <div
                  data-testid="notification-rules-empty"
                  className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)] px-4 py-2.5 text-xs text-[var(--muted)]"
                >
                  {pick('正在加载已保存的偏好…', 'Loading saved preferences…')}
                </div>
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
