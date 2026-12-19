import { useI18n } from '../lib/i18n';
import type { InboxCounts, InboxMode } from '../types/api';

export interface InboxModeSegmentedProps {
  value: InboxMode;
  counts?: InboxCounts;
  onChange: (next: InboxMode) => void;
  testIdPrefix?: string;
}

const MODE_DEFS: ReadonlyArray<{
  id: InboxMode;
  labelZh: string;
  labelEn: string;
  mutedVisual?: boolean;
}> = [
  { id: 'pending', labelZh: '待看', labelEn: 'Pending' },
  { id: 'all', labelZh: '不限', labelEn: 'Any' },
  { id: 'seen', labelZh: '已阅', labelEn: 'Seen' },
  { id: 'muted', labelZh: '已忽略', labelEn: 'Muted', mutedVisual: true },
];

export function InboxModeSegmented({
  value,
  counts,
  onChange,
  testIdPrefix = 'inbox-mode',
}: InboxModeSegmentedProps) {
  const { pick } = useI18n();

  const resolveCount = (id: InboxMode): number | undefined => {
    if (!counts) return undefined;
    if (id === 'pending') return counts.pending;
    if (id === 'all') return counts.all;
    if (id === 'seen') return counts.seen;
    return counts.muted;
  };

  return (
    <div
      role="tablist"
      aria-label={pick('收件箱视图筛选', 'Inbox mode filter')}
      data-testid={`${testIdPrefix}-segmented`}
      className="inline-flex items-center rounded-lg bg-[var(--surface-sub)] border border-[var(--border-soft)] p-0.5 gap-0.5 max-w-full overflow-x-auto no-scrollbar shrink-0"
    >
      {MODE_DEFS.map(({ id, labelZh, labelEn, mutedVisual }) => {
        const active = value === id;
        const count = resolveCount(id);
        return (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`${testIdPrefix}-${id}`}
            onClick={() => onChange(id)}
            className={`h-7 px-1.5 sm:px-2 xl:px-1.5 2xl:px-2 rounded-md text-[12px] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98] ${
              active
                ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)] border border-[var(--border)]/70'
                : mutedVisual
                  ? 'border border-transparent text-[var(--muted-2)] hover:text-[var(--muted)] font-normal'
                  : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            {id === 'pending' && (
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                  active || (count ?? 0) > 0 ? 'bg-[var(--brand)]' : 'bg-[var(--muted-2)]'
                }`}
              />
            )}
            <span>{pick(labelZh, labelEn)}</span>
            {typeof count === 'number' && (
              <span
                data-testid={`${testIdPrefix}-count-${id}`}
                className={`mono-num text-[10.5px] leading-none min-w-[12px] text-center ${
                  active
                    ? id === 'pending'
                      ? 'text-[var(--brand)] font-semibold'
                      : 'text-[var(--ink-2)] font-semibold'
                    : mutedVisual
                      ? 'text-[var(--muted-2)]'
                      : 'text-[var(--muted)]'
                }`}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
