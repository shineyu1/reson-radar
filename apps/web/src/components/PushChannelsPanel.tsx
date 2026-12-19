import { useEffect, useState } from 'react';
import {
  BellRing,
  Loader2,
  MessageCircle,
  Plus,
  Send,
  Webhook,
} from 'lucide-react';
import { createDeliveryChannel, deleteDeliveryChannel, updateDeliveryChannel } from '../lib/api';
import {
  getBrowserNotifyStatus,
  requestBrowserNotifyPermission,
  setBrowserNotifyEnabled,
  type BrowserNotifyPermission,
} from '../lib/browser-notifications';
import { useI18n } from '../lib/i18n';
import type { DeliveryChannel } from '../types/api';
import { PushChannelAddForms } from './PushChannelAddForms';
import { PushChannelRow } from './PushChannelRow';

interface PushChannelsPanelProps {
  channels: DeliveryChannel[];
  loadingChannels: boolean;
  isPro: boolean;
  testingId?: string | null;
  onTestChannel?: (channelId: string) => void;
  onReloadChannels: () => Promise<void>;
  onOpenUpgrade?: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PushChannelsPanel({
  channels,
  loadingChannels,
  isPro,
  testingId,
  onTestChannel,
  onReloadChannels,
  onOpenUpgrade,
  onToast,
}: PushChannelsPanelProps) {
  const { pick } = useI18n();
  const [showAddFeishu, setShowAddFeishu] = useState(false);
  const [feishuLabel, setFeishuLabel] = useState('');
  const [feishuUrl, setFeishuUrl] = useState('');
  const [feishuSecret, setFeishuSecret] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [webBusy, setWebBusy] = useState(false);
  const [browserPerm, setBrowserPerm] = useState<BrowserNotifyPermission>(() => getBrowserNotifyStatus());

  useEffect(() => {
    setBrowserPerm(getBrowserNotifyStatus());
  }, []);

  const webChannel = channels.find((c) => c.channel_type === 'web') ?? null;
  const webEnabled = Boolean(webChannel?.enabled && browserPerm === 'granted');
  const feishuChannels = channels.filter((c) => c.channel_type === 'feishu');

  const handleToggleBrowserNotify = async () => {
    if (webBusy) return;
    setWebBusy(true);
    try {
      const nextEnable = !webEnabled;
      if (nextEnable) {
        const perm = await requestBrowserNotifyPermission();
        setBrowserPerm(perm);
        if (perm === 'unsupported') {
          onToast(pick('当前浏览器不支持桌面系统通知', 'Desktop notifications are not supported in this browser'), 'error');
          return;
        }
        if (perm !== 'granted') {
          onToast(pick('请在浏览器地址栏允许 Reson 发送通知权限', 'Please allow notifications in your browser settings'), 'error');
          return;
        }
        setBrowserNotifyEnabled(true);
        if (webChannel) {
          await updateDeliveryChannel(webChannel.id, { enabled: true });
        } else {
          await createDeliveryChannel({
            channel_type: 'web',
            label: pick('浏览器桌面通知', 'Browser Desktop Alerts'),
            enabled: true,
            push_scope: 'watchlist_only',
            watchlist_only: true,
            daily_push_cap: 15,
          });
        }
        onToast(pick('浏览器桌面通知已开启，保持网页打开即可接收系统弹窗', 'Browser desktop notifications enabled'), 'success');
      } else {
        setBrowserNotifyEnabled(false);
        if (webChannel) {
          await updateDeliveryChannel(webChannel.id, { enabled: false });
        }
        onToast(pick('已暂停浏览器桌面通知', 'Browser desktop notifications paused'), 'info');
      }
      await onReloadChannels();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('切换浏览器通知失败', 'Failed to update browser alerts'), 'error');
    } finally {
      setWebBusy(false);
    }
  };

  const handleAddFeishu = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!feishuUrl.trim() || busy) return;
    setBusy(true);
    try {
      await createDeliveryChannel({
        channel_type: 'feishu',
        label: feishuLabel.trim() || pick('飞书群机器人', 'Feishu Webhook'),
        target: feishuUrl.trim(),
        secret: feishuSecret.trim() || undefined,
        push_scope: 'watchlist_only',
        watchlist_only: true,
        daily_push_cap: 15,
      });
      setFeishuLabel('');
      setFeishuUrl('');
      setFeishuSecret('');
      setShowAddFeishu(false);
      onToast(pick('飞书群机器人已保存，请先点「发测试」验证连通性！', 'Feishu saved — run Test to verify connectivity'), 'success');
      await onReloadChannels();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('添加失败，请检查 Webhook 地址', 'Failed to connect'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleChannel = async (ch: DeliveryChannel) => {
    try {
      await updateDeliveryChannel(ch.id, { enabled: !ch.enabled });
      await onReloadChannels();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  const handleDelete = async (id: string) => {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const ok = window.confirm(pick('确认移除该通道？', 'Remove this channel?'));
      if (!ok) return;
    }
    try {
      await deleteDeliveryChannel(id);
      if (editingId === id) setEditingId(null);
      onToast(pick('通道已移除', 'Channel removed'), 'info');
      await onReloadChannels();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  };

  const rowProps = (ch: DeliveryChannel, allowDelete: boolean, allowEdit: boolean) => ({
    channel: ch,
    testingId,
    allowDelete,
    allowEdit,
    editing: editingId === ch.id,
    onToggle: handleToggleChannel,
    onTest: onTestChannel,
    onEditToggle: (id: string) => setEditingId(editingId === id ? null : id),
    onDelete: handleDelete,
    onSaved: onReloadChannels,
    onToast,
  });

  return (
    <section data-testid="web-channel-section" className="space-y-3">
      <div className="space-y-3">
        {/* Card 1: Browser Desktop Notifications (Recommended / Free) */}
        <div
          data-testid="web-browser-channel-card"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col gap-3"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="space-y-1 min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="h-8 w-8 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
                  <BellRing size={15} />
                </span>
                <div className="text-[13.5px] font-semibold text-[var(--ink)] truncate">
                  {pick('浏览器桌面通知', 'Browser Desktop Alerts')}
                </div>
                <span className="px-1.5 py-0.5 rounded-md border border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)] text-[10.5px] font-medium shrink-0">
                  {pick('推荐 · 免费', 'Recommended · Free')}
                </span>
              </div>
              <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed">
                {pick('保持网页打开，在 Windows / Mac 桌面接收系统弹窗通知', 'Keep Reson open to receive native Windows / Mac desktop popups')}
              </p>
            </div>
            <button
              type="button"
              data-testid="web-browser-channel-toggle"
              disabled={webBusy || loadingChannels}
              onClick={() => void handleToggleBrowserNotify()}
              className="shrink-0 inline-flex items-center gap-1.5 text-xs font-medium hover:opacity-85 ar-ease disabled:opacity-50 pt-1"
            >
              <span className={`h-4 w-7 rounded-full p-0.5 inline-flex items-center ar-ease ${webEnabled ? 'bg-[var(--green)] justify-end' : 'bg-[var(--border)] justify-start'}`}>
                <span className="h-3 w-3 rounded-full bg-white shadow-sm" />
              </span>
              <span className={webEnabled ? 'text-[var(--green)] font-semibold' : 'text-[var(--muted)]'}>
                {webBusy ? pick('处理中', '…') : webEnabled ? pick('已开启', 'On') : pick('未开启', 'Off')}
              </span>
            </button>
          </div>

          {browserPerm === 'denied' && (
            <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)]/50 px-2.5 py-1.5 text-[11px] text-[var(--rose)]">
              {pick('浏览器已拦截通知权限，请点击地址栏左侧锁形图标改为「允许」。', 'Notification permission is blocked — allow it in browser site settings.')}
            </div>
          )}
          {browserPerm === 'unsupported' && (
            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] px-2.5 py-1.5 text-[11px] text-[var(--muted)]">
              {pick('当前浏览器环境不支持桌面通知，建议使用 Chrome / Edge / Safari 桌面端。', 'Desktop notifications are unavailable in this browser.')}
            </div>
          )}

          <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 flex-wrap">
            {webEnabled && webChannel && onTestChannel ? (
              <button
                type="button"
                data-testid="web-browser-test-btn"
                disabled={testingId === webChannel.id}
                onClick={() => onTestChannel(webChannel.id)}
                className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[11.5px] font-medium text-[var(--ink)] inline-flex items-center gap-1 ar-ease disabled:opacity-50"
              >
                {testingId === webChannel.id ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />}
                <span>{pick('发送测试', 'Send Test')}</span>
              </button>
            ) : (
              <button
                type="button"
                data-testid="web-browser-enable-btn"
                disabled={webBusy || loadingChannels || browserPerm === 'unsupported'}
                onClick={() => void handleToggleBrowserNotify()}
                className="h-7 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 hover:opacity-90 ar-ease disabled:opacity-50"
              >
                {webBusy ? <Loader2 size={11} className="animate-spin" /> : <BellRing size={11.5} />}
                <span>{pick('授权并开启', 'Enable Desktop Alerts')}</span>
              </button>
            )}
            <span className="text-[11px] text-[var(--muted)]">
              {webEnabled
                ? pick('已授权系统弹窗', 'OS popups granted')
                : pick('支持追踪提醒与精选开关', 'Works with tracked & featured rules')}
            </span>
          </div>
        </div>

        {/* Card 2: Feishu Group Webhook (Full existing capabilities preserved) */}
        <div
          data-testid="feishu-channel-card"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4 flex flex-col gap-3"
        >
          <div className="space-y-1">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-8 w-8 rounded-xl border border-emerald-500/25 bg-emerald-500/10 text-emerald-500 inline-flex items-center justify-center shrink-0">
                <Webhook size={15} />
              </span>
              <div className="text-[13.5px] font-semibold text-[var(--ink)] truncate">{pick('飞书群机器人', 'Feishu Webhook')}</div>
            </div>
            <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed">
              {pick('把飞书群机器人 Webhook 粘进来，推送到你的群', 'Paste a Feishu group bot webhook to push alerts to your group')}
            </p>
          </div>

          {feishuChannels.length > 0 ? (
            <div className="space-y-2">{feishuChannels.map((ch) => <PushChannelRow key={ch.id} {...rowProps(ch, true, true)} />)}</div>
          ) : (
            <div className="rounded-lg border border-dashed border-[var(--border)] px-3 py-2 text-[11px] text-[var(--muted)]">
              {loadingChannels ? pick('加载中…', 'Loading…') : pick('尚未接入飞书群机器人', 'No Feishu webhook connected yet')}
            </div>
          )}

          <div className="pt-2 border-t border-[var(--border-soft)] flex items-center gap-2">
            {isPro ? (
              <button
                type="button"
                data-testid="push-add-feishu-toggle"
                onClick={() => setShowAddFeishu((v) => !v)}
                className="h-7 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1 hover:opacity-90 ar-ease"
              >
                <Plus size={12} />
                <span>{showAddFeishu ? pick('收起', 'Close') : pick('添加飞书群', 'Add Feishu')}</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={onOpenUpgrade}
                className="h-7 px-3 rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] text-xs font-semibold inline-flex items-center gap-1 hover:opacity-90 ar-ease"
              >
                <span>{pick('升级 Pro 解锁飞书群', 'Upgrade for Feishu')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Card 3: Telegram — Temporarily Closed ("待开放"), no bot username, no bind/custom form */}
        <div
          data-testid="tg-coming-soon-card"
          aria-disabled="true"
          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 p-4 flex flex-col gap-1.5 opacity-75 select-none"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="h-8 w-8 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center shrink-0">
                <MessageCircle size={15} />
              </span>
              <div className="text-[13.5px] font-semibold text-[var(--ink-2)] truncate">
                {pick('Telegram 提醒', 'Telegram Alerts')}
              </div>
            </div>
            <span
              data-testid="tg-coming-soon-badge"
              className="px-2 py-0.5 rounded-md border border-[var(--border)] bg-[var(--surface)] text-[11px] font-medium text-[var(--muted)] shrink-0"
            >
              {pick('待开放', 'Coming Soon')}
            </span>
          </div>
          <p className="m-0 text-xs text-[var(--muted)] leading-relaxed">
            {pick('即将开放，当前请先使用浏览器桌面通知或飞书群', 'Opening soon — use Browser Desktop Alerts or Feishu for now')}
          </p>
        </div>
      </div>

      <PushChannelAddForms
        showAddFeishu={showAddFeishu}
        showAddTg={false}
        busy={busy}
        feishuLabel={feishuLabel}
        feishuUrl={feishuUrl}
        feishuSecret={feishuSecret}
        tgLabel=""
        tgBotToken=""
        tgChatId=""
        tgTopicId=""
        onChangeFeishuLabel={setFeishuLabel}
        onChangeFeishuUrl={setFeishuUrl}
        onChangeFeishuSecret={setFeishuSecret}
        onChangeTgLabel={() => {}}
        onChangeTgBotToken={() => {}}
        onChangeTgChatId={() => {}}
        onChangeTgTopicId={() => {}}
        onCloseFeishu={() => setShowAddFeishu(false)}
        onCloseTg={() => {}}
        onSubmitFeishu={handleAddFeishu}
        onSubmitTg={(e) => e.preventDefault()}
      />
    </section>
  );
}
