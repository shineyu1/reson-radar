import { useState, type FormEvent } from 'react';
import { Loader2 } from 'lucide-react';
import { updateDeliveryChannel } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { DeliveryChannel } from '../types/api';

interface PushChannelEditFormProps {
  channel: DeliveryChannel;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PushChannelEditForm({ channel, onClose, onSaved, onToast }: PushChannelEditFormProps) {
  const { pick } = useI18n();
  const isFeishu = channel.channel_type === 'feishu';
  const [name, setName] = useState(channel.label);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [secret, setSecret] = useState('');
  const [clearSecret, setClearSecret] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState(channel.chat_id || '');
  const [topicId, setTopicId] = useState(channel.topic_id || '');
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const config: Record<string, unknown> = isFeishu
        ? {
            ...(webhookUrl.trim() ? { webhook_url: webhookUrl.trim() } : {}),
            ...(secret.trim() ? { secret: secret.trim() } : {}),
            ...(clearSecret ? { clear_secret: true } : {}),
          }
        : {
            ...(botToken.trim() ? { bot_token: botToken.trim() } : {}),
            ...(chatId.trim() ? { chat_id: chatId.trim() } : {}),
            topic_id: topicId.trim(),
          };
      await updateDeliveryChannel(channel.id, {
        name: name.trim() || channel.label,
        ...(Object.keys(config).length > 0 ? { config } : {}),
      });
      onToast(
        pick('通道配置已更新，建议先点「发测试」验证连通性', 'Channel updated — run a test push to verify connectivity'),
        'success',
      );
      await onSaved();
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('更新失败', 'Update failed'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      data-testid={`channel-edit-form-${channel.id}`}
      onSubmit={(e) => void handleSubmit(e)}
      className="rounded-lg border border-[var(--brand-border)] bg-[var(--surface-sub)]/40 p-3 space-y-2.5 text-xs"
    >
      <div className="text-[11px] font-semibold text-[var(--ink-2)]">
        {pick('编辑已有通道', 'Edit Existing Channel')} · {isFeishu ? pick('飞书群机器人', 'Feishu Webhook') : pick('自带 Telegram Bot', 'Custom Telegram Bot')}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <input
          type="text"
          placeholder={pick('备注名称', 'Label')}
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs focus:outline-none focus:border-[var(--brand)]"
        />
        {isFeishu ? (
          <>
            <input
              type="url"
              placeholder={pick(`新 Webhook（留空保持 ${channel.target_masked || '原地址'}）`, 'New webhook URL (leave blank to keep)')}
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              className="sm:col-span-2 h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="password"
              placeholder={channel.has_secret ? pick('新签名 Secret（留空保持）', 'New signing secret (keep blank)') : pick('签名 Secret（选填）', 'Signing secret (optional)')}
              value={secret}
              onChange={(e) => setSecret(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
          </>
        ) : (
          <>
            <input
              type="password"
              placeholder={channel.custom_bot ? pick('新 Bot Token（留空保持）', 'New bot token (keep blank)') : 'Bot Token'}
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              placeholder="Chat ID"
              value={chatId}
              onChange={(e) => setChatId(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
            <input
              type="text"
              placeholder={pick('Topic ID（留空清除）', 'Topic ID (blank clears)')}
              value={topicId}
              onChange={(e) => setTopicId(e.target.value)}
              className="h-8 rounded-lg border border-[var(--border)] bg-[var(--bg)]/60 px-2.5 text-xs mono-num focus:outline-none focus:border-[var(--brand)]"
            />
          </>
        )}
      </div>
      {isFeishu && channel.has_secret && (
        <label className="inline-flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
          <input type="checkbox" checked={clearSecret} onChange={(e) => setClearSecret(e.target.checked)} />
          <span>{pick('清除已保存的签名 Secret', 'Clear saved signing secret')}</span>
        </label>
      )}
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-[var(--muted)]">
          {pick('凭据保存后仅返回掩码，不回显明文', 'Credentials are masked after save and never echoed back')}
        </span>
        <div className="flex gap-2">
          <button type="button" onClick={onClose} className="h-7 px-2.5 rounded-lg text-[11.5px] text-[var(--muted)] hover:text-[var(--ink)]">
            {pick('取消', 'Cancel')}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="h-7 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[11.5px] font-semibold inline-flex items-center gap-1 disabled:opacity-50"
          >
            {busy && <Loader2 size={11} className="animate-spin" />}
            <span>{pick('保存修改', 'Save Changes')}</span>
          </button>
        </div>
      </div>
    </form>
  );
}
