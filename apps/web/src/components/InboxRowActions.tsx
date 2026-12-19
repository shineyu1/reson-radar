import { Check, RotateCcw, X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import { resolveEffectiveInboxStatus } from '../lib/inbox-v22-helpers';
import type { InboxAction, InboxMode, ProjectSummary } from '../types/api';

export interface InboxRowActionsProps {
  item: ProjectSummary;
  inboxMode?: InboxMode;
  isTracked: boolean;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  trackTestIdPrefix?: string;
}

export function InboxRowActions({
  item,
  inboxMode = 'pending',
  isTracked,
  onToggleTrack,
  onInboxAction,
  trackTestIdPrefix = 'row-track',
}: InboxRowActionsProps) {
  const { pick } = useI18n();
  if (item.locked || !item.handle) return null;

  const status = resolveEffectiveInboxStatus(item);
  const showRestore = inboxMode === 'seen' || inboxMode === 'muted' || status === 'seen' || status === 'muted';
  const showMute = inboxMode !== 'muted' && status !== 'muted';

  return (
    <div
      className="flex items-center justify-end gap-1 shrink-0"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      {onInboxAction && (
        showRestore ? (
          <button
            type="button"
            data-testid={`row-inbox-unread-${item.handle}`}
            onClick={() => onInboxAction(item, 'unread')}
            title={pick('恢复待看', 'Restore to pending')}
            aria-label={pick('恢复待看', 'Restore to pending')}
            className="h-7 px-1.5 rounded-lg border border-transparent text-[var(--muted)] hover:border-[var(--brand-border)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)] inline-flex items-center justify-center gap-0.5 text-[11px] font-medium ar-ease active:scale-[0.96]"
          >
            <RotateCcw size={12} strokeWidth={1.85} />
            <span className="hidden xl:inline">{pick('恢复', 'Undo')}</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid={`row-inbox-seen-${item.handle}`}
            onClick={() => onInboxAction(item, 'seen')}
            title={pick('已阅收起', 'Mark seen')}
            aria-label={pick('已阅收起', 'Mark seen')}
            className="h-7 w-7 rounded-lg border border-transparent text-[var(--muted)] hover:border-[var(--green-border)] hover:bg-[var(--green-soft)] hover:text-[var(--green)] inline-flex items-center justify-center ar-ease active:scale-[0.95]"
          >
            <Check size={13.5} strokeWidth={2.2} />
          </button>
        )
      )}

      <button
        type="button"
        data-testid={`${trackTestIdPrefix}-${item.handle}`}
        aria-pressed={isTracked}
        onClick={() => onToggleTrack(item)}
        title={isTracked ? pick('点击取消追踪', 'Untrack') : pick('点击追踪', 'Track')}
        className={`h-7 px-2 rounded-lg text-[11.5px] font-medium inline-flex items-center justify-center whitespace-nowrap select-none ar-ease active:scale-[0.98] ${
          isTracked
            ? 'bg-[var(--brand-soft)] text-[var(--brand)] border border-[var(--brand-border)]/70 hover:opacity-90'
            : 'text-[var(--ink-2)] sm:text-[var(--muted)] border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 sm:border-transparent sm:bg-transparent group-hover:border-[var(--border)] group-hover:bg-[var(--surface)] group-hover:text-[var(--ink-2)] hover:!border-[var(--brand-border)] hover:!text-[var(--brand)]'
        }`}
      >
        {isTracked ? pick('已追踪', 'Tracked') : pick('+追踪', '+Track')}
      </button>

      {onInboxAction && showMute && (
        <button
          type="button"
          data-testid={`row-inbox-mute-${item.handle}`}
          onClick={() => onInboxAction(item, 'mute')}
          title={pick('永久忽略（不再自动回弹）', 'Mute permanently')}
          aria-label={pick('永久忽略', 'Mute')}
          className="h-7 w-7 rounded-lg border border-transparent text-[var(--muted-2)] hover:border-[var(--rose-border)] hover:bg-[var(--rose-soft)] hover:text-[var(--rose)] inline-flex items-center justify-center ar-ease active:scale-[0.95]"
        >
          <X size={13} strokeWidth={2} />
        </button>
      )}
    </div>
  );
}

export function InspectorInboxActions({
  item,
  inboxMode = 'pending',
  onInboxAction,
}: {
  item: ProjectSummary;
  inboxMode?: InboxMode;
  onInboxAction: (item: ProjectSummary, action: InboxAction) => void;
}) {
  const { pick } = useI18n();
  const status = resolveEffectiveInboxStatus(item);
  const showRestore = inboxMode === 'seen' || inboxMode === 'muted' || status === 'seen' || status === 'muted';
  const showMute = inboxMode !== 'muted' && status !== 'muted';

  return (
    <>
      {showRestore ? (
        <button
          type="button"
          data-testid="inspector-inbox-unread-btn"
          onClick={() => onInboxAction(item, 'unread')}
          title={pick('恢复待看', 'Restore to pending')}
          className="h-8 px-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98]"
        >
          <RotateCcw size={12} strokeWidth={1.85} />
          <span>{pick('恢复待看', 'Restore')}</span>
        </button>
      ) : (
        <button
          type="button"
          data-testid="inspector-inbox-seen-btn"
          onClick={() => onInboxAction(item, 'seen')}
          title={pick('标记已阅并收起', 'Mark seen')}
          className="h-8 px-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--green-border)] hover:bg-[var(--green-soft)] hover:text-[var(--green)] text-xs font-medium text-[var(--ink-2)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98]"
        >
          <Check size={12.5} strokeWidth={2.1} />
          <span>{pick('已阅', 'Seen')}</span>
        </button>
      )}
      {showMute && (
        <button
          type="button"
          data-testid="inspector-inbox-mute-btn"
          onClick={() => onInboxAction(item, 'mute')}
          title={pick('永久忽略', 'Mute permanently')}
          className="h-8 px-2 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--rose-border)] hover:bg-[var(--rose-soft)] hover:text-[var(--rose)] text-xs font-medium text-[var(--muted)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98]"
        >
          <X size={12.5} strokeWidth={2} />
          <span>{pick('忽略', 'Mute')}</span>
        </button>
      )}
    </>
  );
}
