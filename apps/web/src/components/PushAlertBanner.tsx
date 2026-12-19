import { ArrowUpRight, BellRing, ExternalLink, X } from 'lucide-react';
import type { DeliveryHistoryItem } from '../lib/api';
import { safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { V3InAppAlertItem } from '../types/api';

interface PushAlertBannerProps {
  item: DeliveryHistoryItem | null;
  v3Alert?: V3InAppAlertItem | null;
  onOpen: (pushId: number) => void;
  onDismiss: () => void;
  onFocusProject?: (handle: string) => void;
  onAckV3Alert?: (id: string) => void;
}

export function PushAlertBanner({
  item,
  v3Alert = null,
  onOpen,
  onDismiss,
  onFocusProject,
  onAckV3Alert,
}: PushAlertBannerProps) {
  const { pick } = useI18n();

  if (v3Alert) {
    const entryUrl = safeExternalUrl(v3Alert.entry_url || undefined);
    const postUrl = safeExternalUrl(v3Alert.original_post_url || undefined);
    return (
      <div
        data-testid="v3-in-app-alert-banner"
        data-browser-push={v3Alert.browser_push ? 'true' : 'false'}
        className="fixed bottom-4 right-4 z-50 w-[352px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--brand-border)] bg-[var(--surface-elev)] shadow-[var(--shadow-lg)] p-3.5 space-y-2"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--brand)]">
            <BellRing size={13} />
            <span>
              {v3Alert.browser_push
                ? pick('已追踪项目提醒', 'Tracked Project Alert')
                : pick('站内一次提示 · 仅网页可见', 'In-App Notice · Web Only')}
            </span>
          </div>
          <button
            type="button"
            data-testid="v3-alert-ack-close-btn"
            onClick={() => onAckV3Alert?.(v3Alert.id)}
            aria-label={pick('已知晓并关闭', 'Acknowledge and close')}
            className="text-[var(--muted)] hover:text-[var(--ink)] p-0.5 rounded"
          >
            <X size={13} />
          </button>
        </div>

        <div className="text-xs font-semibold text-[var(--ink)] leading-snug line-clamp-2">
          {v3Alert.title_zh}
        </div>

        {v3Alert.message_zh && (
          <div className="text-[11.5px] text-[var(--ink-2)] leading-relaxed line-clamp-3">
            {v3Alert.message_zh}
          </div>
        )}

        <div className="flex items-center justify-between gap-2 pt-0.5 flex-wrap">
          <div className="flex items-center gap-2">
            {entryUrl && (
              <a
                href={entryUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onAckV3Alert?.(v3Alert.id)}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
              >
                <span>{pick('官网入口', 'Entry')}</span>
                <ArrowUpRight size={11} />
              </a>
            )}
            {postUrl && (
              <a
                href={postUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => onAckV3Alert?.(v3Alert.id)}
                className="text-[11px] font-medium text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-0.5"
              >
                <span>{pick('原帖', 'Post')}</span>
                <ExternalLink size={10.5} />
              </a>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {v3Alert.project_handle && onFocusProject && (
              <button
                type="button"
                data-testid="v3-alert-open-project-btn"
                onClick={() => {
                  onFocusProject(v3Alert.project_handle);
                  onAckV3Alert?.(v3Alert.id);
                }}
                className="h-7 px-2.5 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[11px] font-semibold hover:opacity-90"
              >
                {pick('查看项目', 'View Project')}
              </button>
            )}
            <button
              type="button"
              data-testid="v3-alert-ack-btn"
              onClick={() => onAckV3Alert?.(v3Alert.id)}
              className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[11px] font-medium text-[var(--ink-2)]"
            >
              {pick('已知晓', 'Got it')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!item) return null;

  return (
    <div
      data-testid="push-floating-banner"
      className="fixed bottom-4 right-4 z-50 w-[340px] max-w-[calc(100vw-2rem)] rounded-2xl border border-[var(--brand-border)] bg-[var(--surface)] shadow-xl p-3.5 space-y-2"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-1.5 text-2xs font-bold text-[var(--brand)]">
          <BellRing size={13} />
          <span>{pick('新提醒到达', 'New Alert')}</span>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          className="text-[var(--muted)] hover:text-[var(--ink)] p-0.5 rounded"
        >
          <X size={13} />
        </button>
      </div>
      <div className="text-xs font-bold text-[var(--ink)] leading-snug line-clamp-2">
        {item.title || item.project_name || pick('有新的高优先级推送', 'New high-priority alert')}
      </div>
      {item.summary && (
        <div className="text-2xs text-[var(--ink-2)] leading-relaxed line-clamp-2">
          {item.summary.replace(/\*\*(.*?)\*\*/g, '$1')}
        </div>
      )}
      <div className="flex items-center justify-end gap-2 pt-0.5">
        <button
          type="button"
          data-testid="push-banner-open-btn"
          onClick={() => onOpen(item.id)}
          className="h-7 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-2xs font-semibold hover:opacity-90"
        >
          {pick('进入推送板块检查 →', 'Inspect in Push Tab →')}
        </button>
      </div>
    </div>
  );
}
