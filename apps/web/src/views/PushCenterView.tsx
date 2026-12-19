import { useCallback, useEffect, useState } from 'react';
import { fetchDeliveryHistory, type DeliveryHistoryItem } from '../lib/api';
import { peekSwrCache } from '../lib/api-swr-cache';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse } from '../types/api';
import { FreePlanGate } from '../components/FreePlanGate';
import { NotificationPanel } from '../components/NotificationPanel';
import { PushHistoryPanel } from '../components/PushHistoryPanel';

interface PushCenterViewProps {
  authMe: AuthMeResponse;
  highlightPushId?: number | null;
  onFocusProject: (handle: string) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onChannelsSynced?: (connected: boolean) => void;
  onTriggerBrowserTest?: (title: string, body: string, pushId?: number) => boolean;
  onMarkAllPushSeen?: (maxId?: number) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export default function PushCenterView({
  authMe, highlightPushId, onFocusProject, onOpenUpgrade, onOpenAuth,
  onChannelsSynced, onTriggerBrowserTest, onMarkAllPushSeen, onToast,
}: PushCenterViewProps) {
  const { pick } = useI18n();
  const isAuthed = Boolean(authMe.authenticated);

  const initHist = peekSwrCache<{ items?: DeliveryHistoryItem[] }>('delivery:history:all:50');

  const [historyItems, setHistoryItems] = useState<DeliveryHistoryItem[]>(() => initHist?.items ?? []);
  const [historyFilter, setHistoryFilter] = useState<string>('all');
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocusRules, setSettingsFocusRules] = useState(false);

  const openSettings = useCallback((focusRules = false) => {
    setSettingsFocusRules(focusRules);
    setSettingsOpen(true);
  }, []);

  const loadHistory = useCallback(async () => {
    if (!isAuthed) return;
    const cached = peekSwrCache<{ items?: DeliveryHistoryItem[] }>(`delivery:history:${historyFilter}:50`);
    if (cached) {
      setHistoryItems(cached.items || []);
      setLoadingHistory(false);
    } else if (historyItems.length === 0) {
      setLoadingHistory(true);
    }
    try {
      const res = await fetchDeliveryHistory({ event_type: historyFilter, limit: 50 });
      const items = res.items || [];
      setHistoryItems(items);
      const maxId = items.reduce((m, it) => (it.id > m ? it.id : m), 0);
      onMarkAllPushSeen?.(maxId);
    } catch {
      /* non-blocking */
    } finally {
      setLoadingHistory(false);
    }
  }, [isAuthed, historyFilter, onMarkAllPushSeen]);

  useEffect(() => { void loadHistory(); }, [loadHistory]);

  const sectionHeading = (title: string) => (
    <h2 className="ar-heading text-[13px] font-semibold text-[var(--ink)] m-0">{title}</h2>
  );

  return (
    <div data-testid="push-center-view" className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]">
      {/* Slim command bar: title + subtitle + labeled settings button beside title */}
      <div data-testid="push-command-bar" className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)] px-3.5 sm:px-5 py-2.5 flex items-center gap-2.5 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap min-w-0">
          <h1 className="ar-heading text-sm font-semibold text-[var(--ink)] m-0">
            {pick('通知提醒', 'Notifications')}
          </h1>
          <span className="text-[11px] text-[var(--muted)]">
            {pick('只提醒你手动追踪的项目', 'Only manual tracking alerts')}
          </span>
          <button
            type="button"
            data-testid="push-settings-btn"
            onClick={() => openSettings(false)}
            aria-label={pick('通知设置', 'Notification settings')}
            title={pick('通知设置', 'Notification settings')}
            className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1 text-[11.5px] font-medium shrink-0 ar-ease"
          >
            <span aria-hidden="true">⚙</span>
            <span>{pick('通知设置', 'Notification settings')}</span>
          </button>
        </div>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto bg-[var(--bg)]/40">
        <div className="max-w-[1440px] mx-auto px-3.5 sm:px-5 py-3.5 sm:py-4">
          {!isAuthed ? (
            <FreePlanGate scene="delivery" onUpgradeToPro={onOpenUpgrade} onSignIn={onOpenAuth} />
          ) : (
            <div className="space-y-5">
              {/* Notifications list */}
              <section data-testid="push-section-history" className="space-y-2.5">
                {sectionHeading(pick('通知', 'Notifications'))}
                <PushHistoryPanel
                  items={historyItems}
                  loading={loadingHistory}
                  filter={historyFilter}
                  highlightPushId={highlightPushId}
                  onChangeFilter={setHistoryFilter}
                  onRefresh={() => void loadHistory()}
                  onFocusProject={onFocusProject}
                  onOpenAlertRules={() => openSettings(true)}
                />
              </section>
            </div>
          )}
        </div>
      </div>

      <NotificationPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        authMe={authMe}
        focusRules={settingsFocusRules}
        onChannelsSynced={onChannelsSynced}
        onTriggerBrowserTest={onTriggerBrowserTest}
        onMarkAllPushSeen={onMarkAllPushSeen}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onToast={onToast}
      />
    </div>
  );
}
