import { useI18n } from '../lib/i18n';

interface TrackingDeliveryStatusStripProps {
  enabledChannelCount: number | null;
  onOpenDelivery?: () => void;
}

export function TrackingDeliveryStatusStrip({
  enabledChannelCount,
  onOpenDelivery,
}: TrackingDeliveryStatusStripProps) {
  const { pick } = useI18n();
  if (enabledChannelCount === null || enabledChannelCount > 0) return null;

  return (
    <div
      data-testid="tracking-delivery-status-strip"
      className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--amber-soft)] px-3.5 py-1.5 flex items-center justify-between gap-2 text-2xs text-[var(--amber-ink)]"
    >
      <div className="min-w-0 flex items-center gap-1.5 truncate">
        <span className="ar-dot bg-[var(--amber)]" />
        <span className="truncate">
          {pick(
            '提醒通道未启用 · 开启后可接收追踪变动与截止通知',
            'Alerts disabled — enable to receive updates & deadlines'
          )}
        </span>
      </div>
      {onOpenDelivery && (
        <button
          type="button"
          data-testid="tracking-manage-delivery-btn"
          onClick={onOpenDelivery}
          className="shrink-0 h-5 px-2 rounded border border-[var(--amber-border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-2xs font-medium text-[var(--ink)] ar-ease"
        >
          {pick('配置', 'Configure')}
        </button>
      )}
    </div>
  );
}
