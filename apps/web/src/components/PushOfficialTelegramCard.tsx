import { useEffect, useState } from 'react';
import { CheckCircle2, ExternalLink, Link2, Loader2, RefreshCw, Unlink } from 'lucide-react';
import { initTgDeliveryBind, unbindOfficialTg } from '../lib/api';
import { useI18n } from '../lib/i18n';
import type { OfficialTelegramStatus } from '../types/api';

interface PushOfficialTelegramCardProps {
  official: OfficialTelegramStatus | null;
  tgBot: string | null;
  loading?: boolean;
  onRefresh: () => Promise<void> | void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PushOfficialTelegramCard({
  official,
  tgBot,
  loading,
  onRefresh,
  onToast,
}: PushOfficialTelegramCardProps) {
  const { pick } = useI18n();
  const binding = official?.binding || null;
  const bound = Boolean(official?.bound);
  const botName = String(official?.bot_username || tgBot || '').replace(/^@/, '');
  const [bindBusy, setBindBusy] = useState(false);
  const [unbindBusy, setUnbindBusy] = useState(false);
  const [deepLink, setDeepLink] = useState('');

  useEffect(() => {
    if (bound) setDeepLink('');
  }, [bound]);

  const handleBind = async () => {
    if (bindBusy) return;
    setBindBusy(true);
    try {
      const res = await initTgDeliveryBind();
      setDeepLink(res.deep_link);
      try {
        window.open(res.deep_link, '_blank', 'noopener,noreferrer');
      } catch { /* popup blocked: link stays visible */ }
      onToast(pick('已在 Telegram 打开绑定链接，点击「开始」即完成绑定', 'Bind link opened in Telegram; press Start to finish'), 'success');
    } catch (err) {
      onToast(
        err instanceof Error
          ? err.message
          : pick('官方 Bot 暂不可用，请稍后重试', 'Official Bot unavailable, please retry later'),
        'error',
      );
    } finally {
      setBindBusy(false);
    }
  };

  const handleRefreshStatus = async () => {
    await onRefresh();
    onToast(pick('已刷新绑定状态', 'Bind status refreshed'), 'info');
  };

  const handleUnbind = async () => {
    if (unbindBusy) return;
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      const ok = window.confirm(pick('确认取消绑定 Telegram 官方提醒？', 'Unbind official Telegram alerts?'));
      if (!ok) return;
    }
    setUnbindBusy(true);
    try {
      await unbindOfficialTg();
      setDeepLink('');
      await onRefresh();
      onToast(pick('已取消 Telegram 官方绑定', 'Official Telegram unbound'), 'info');
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('取消绑定失败', 'Unbind failed'), 'error');
    } finally {
      setUnbindBusy(false);
    }
  };

  return (
    <div data-testid="tg-official-card" className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/40 p-3 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="text-[12.5px] font-semibold text-[var(--ink)] flex items-center gap-1.5 min-w-0">
          <Link2 size={12.5} className="text-[var(--brand)] shrink-0" />
          <span className="truncate">
            {botName ? `@${botName}` : pick('Telegram 官方 Bot', 'Official Telegram Bot')}
          </span>
        </div>
        <span
          className={`shrink-0 px-2 py-0.5 rounded-md text-[11px] font-medium ${
            bound
              ? 'bg-[var(--green-soft)] text-[var(--green)] border border-[var(--green-border)]'
              : 'bg-[var(--surface-sub)] text-[var(--muted)]'
          }`}
        >
          {bound ? pick('已绑定', 'Bound') : pick('未绑定', 'Not bound')}
        </span>
      </div>

      {!bound ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="tg-official-bind-btn"
              disabled={bindBusy || loading || !botName}
              onClick={() => void handleBind()}
              className="h-8 px-3.5 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1.5 hover:opacity-90 ar-ease disabled:opacity-50"
            >
              {bindBusy ? <Loader2 size={12} className="animate-spin" /> : <Link2 size={12} />}
              <span>{pick('一键绑定官方 Bot', 'Bind Official Bot')}</span>
            </button>
            <button
              type="button"
              onClick={() => void handleRefreshStatus()}
              className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1.5 hover:bg-[var(--hover)] ar-ease"
            >
              <RefreshCw size={12} />
              <span>{pick('刷新绑定状态', 'Refresh')}</span>
            </button>
          </div>
          {deepLink && (
            <div className="rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)]/50 px-2.5 py-2 text-[11px] text-[var(--ink-2)] space-y-1">
              <div>{pick('已生成专属绑定链接（10 分钟内有效）：', 'Your bind link (valid 10 minutes):')}</div>
              <a
                href={deepLink}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="tg-official-deep-link"
                className="text-[var(--brand)] font-medium break-all inline-flex items-center gap-1 hover:underline"
              >
                <ExternalLink size={11} />
                <span>{deepLink}</span>
              </a>
              <div className="text-[var(--muted)]">
                {pick('在 Telegram 中打开并点击「开始」，然后回来点刷新即可看到已绑定。', 'Open in Telegram and press Start, then refresh here.')}
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--ink-2)] min-w-0">
            <CheckCircle2 size={12} className="text-[var(--green)] shrink-0" />
            <span className="truncate">
              {binding?.telegram_username
                ? `@${binding.telegram_username}`
                : binding?.telegram_chat_id
                  ? `Chat ${binding.telegram_chat_id}`
                  : pick('已连接官方 Bot', 'Connected to official bot')}
            </span>
          </div>
          <button
            type="button"
            data-testid="tg-official-unbind-btn"
            disabled={unbindBusy}
            onClick={() => void handleUnbind()}
            className="h-7 px-2.5 rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] hover:opacity-90 text-[11.5px] font-medium text-[var(--rose)] inline-flex items-center gap-1 ar-ease disabled:opacity-50"
          >
            {unbindBusy ? <Loader2 size={11} className="animate-spin" /> : <Unlink size={11} />}
            <span>{pick('取消绑定', 'Unbind')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
