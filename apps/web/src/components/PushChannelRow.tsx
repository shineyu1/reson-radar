import { Loader2, Pencil, Send, Trash2 } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { DeliveryChannel } from '../types/api';
import { PushChannelEditForm } from './PushChannelEditForm';

interface PushChannelRowProps {
  channel: DeliveryChannel;
  testingId?: string | null;
  allowDelete: boolean;
  allowEdit: boolean;
  editing: boolean;
  onToggle: (ch: DeliveryChannel) => void | Promise<void>;
  onTest?: (channelId: string) => void;
  onEditToggle: (id: string) => void;
  onDelete: (id: string) => void | Promise<void>;
  onSaved: () => Promise<void> | void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function PushChannelRow({
  channel: ch,
  testingId,
  allowDelete,
  allowEdit,
  editing,
  onToggle,
  onTest,
  onEditToggle,
  onDelete,
  onSaved,
  onToast,
}: PushChannelRowProps) {
  const { pick } = useI18n();
  return (
    <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/35 p-2.5 space-y-2">
      <div className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="text-xs font-semibold text-[var(--ink)] truncate">{ch.label}</div>
          <div className="text-[11px] text-[var(--muted)] truncate mono-num">{ch.target_masked || pick('已配置', 'Configured')}</div>
        </div>
        <button
          type="button"
          data-testid={`channel-toggle-${ch.id}`}
          onClick={() => void onToggle(ch)}
          className="shrink-0 inline-flex items-center gap-1.5 text-xs font-medium hover:opacity-85 ar-ease"
        >
          <span className={`h-4 w-7 rounded-full p-0.5 inline-flex items-center ar-ease ${ch.enabled ? 'bg-[var(--green)] justify-end' : 'bg-[var(--border)] justify-start'}`}>
            <span className="h-3 w-3 rounded-full bg-white shadow-sm" />
          </span>
          <span className={ch.enabled ? 'text-[var(--green)] font-semibold' : 'text-[var(--muted)]'}>
            {ch.enabled ? pick('已开启', 'On') : pick('已暂停', 'Off')}
          </span>
        </button>
      </div>

      <div className="flex items-center gap-1.5 flex-wrap">
        {onTest && (
          <button
            type="button"
            disabled={testingId === ch.id}
            onClick={() => onTest(ch.id)}
            className="h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[11.5px] font-medium text-[var(--ink)] inline-flex items-center gap-1 ar-ease disabled:opacity-50"
          >
            {testingId === ch.id ? <Loader2 size={11} className="animate-spin" /> : <Send size={11} />}
            <span>{pick('发测试', 'Test')}</span>
          </button>
        )}
        {allowEdit && (
          <button
            type="button"
            data-testid={`channel-edit-${ch.id}`}
            onClick={() => onEditToggle(ch.id)}
            className="h-7 w-7 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] inline-flex items-center justify-center hover:bg-[var(--hover)] ar-ease"
            aria-label="Edit"
          >
            <Pencil size={11.5} />
          </button>
        )}
        {allowDelete && (
          <button
            type="button"
            onClick={() => void onDelete(ch.id)}
            className="h-7 w-7 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--rose)] inline-flex items-center justify-center hover:bg-[var(--rose-soft)] ar-ease"
            aria-label="Delete"
          >
            <Trash2 size={11.5} />
          </button>
        )}
      </div>

      {editing && (
        <PushChannelEditForm
          channel={ch}
          onClose={() => onEditToggle(ch.id)}
          onSaved={onSaved}
          onToast={onToast}
        />
      )}
    </div>
  );
}
