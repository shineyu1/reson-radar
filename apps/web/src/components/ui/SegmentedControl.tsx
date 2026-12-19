import type { ReactNode } from 'react';

export interface SegmentOption<T extends string> {
  id: T;
  label: ReactNode;
  badge?: number | string;
  testId?: string;
  disabled?: boolean;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: ReadonlyArray<SegmentOption<T>>;
  onChange: (value: T) => void;
  size?: 'sm' | 'md';
  className?: string;
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  size = 'md',
  className = '',
}: SegmentedControlProps<T>) {
  const btnHeight = size === 'sm' ? 'h-6 px-2.5 text-[11.5px]' : 'h-7 px-3 text-[12.5px]';
  return (
    <div
      className={`rounded-lg bg-[var(--surface-sub)] border border-[var(--border-soft)] p-0.5 inline-flex items-center gap-0.5 shrink-0 ${className}`}
    >
      {options.map((opt) => {
        const active = value === opt.id;
        return (
          <button
            key={opt.id}
            type="button"
            disabled={opt.disabled}
            data-testid={opt.testId}
            onClick={() => onChange(opt.id)}
            className={`${btnHeight} rounded-md inline-flex items-center gap-1.5 whitespace-nowrap ar-ease active:scale-[0.98] disabled:opacity-50 ${
              active
                ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)] border border-[var(--border)]/70'
                : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] font-medium'
            }`}
          >
            <span>{opt.label}</span>
            {opt.badge !== undefined && opt.badge !== '' && (
              <span className="mono-num text-[11px] opacity-75">{opt.badge}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
