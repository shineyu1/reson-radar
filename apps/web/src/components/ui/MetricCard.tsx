import type { ReactNode } from 'react';

interface MetricCardProps {
  label: string;
  value: ReactNode;
  caption?: ReactNode;
  accent?: 'brand' | 'success' | 'warning' | 'danger' | 'neutral';
  active?: boolean;
  onClick?: () => void;
  testId?: string;
  rightSlot?: ReactNode;
}

const DOT_COLOR = {
  brand: 'bg-[var(--brand)]',
  success: 'bg-[var(--green)]',
  warning: 'bg-[var(--amber)]',
  danger: 'bg-[var(--rose)]',
  neutral: 'bg-[var(--muted)]',
};

const VALUE_COLOR = {
  brand: 'text-[var(--ink)]',
  success: 'text-[var(--green)]',
  warning: 'text-[var(--amber-ink)]',
  danger: 'text-[var(--rose)]',
  neutral: 'text-[var(--ink)]',
};

export function MetricCard({
  label,
  value,
  caption,
  accent = 'neutral',
  active = false,
  onClick,
  testId,
  rightSlot,
}: MetricCardProps) {
  const baseCls = `w-full text-left rounded-xl border p-4 ar-ease ${
    active
      ? 'border-[var(--brand-border)] bg-[var(--selected)]'
      : 'border-[var(--border)] bg-[var(--surface)]'
  } ${onClick ? 'cursor-pointer hover:border-[var(--brand-border)] hover:bg-[var(--surface-sub)]/60 active:scale-[0.99]' : ''}`;

  const inner = (
    <>
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--muted)]">
          <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${DOT_COLOR[accent]}`} />
          <span>{label}</span>
        </div>
        {rightSlot}
      </div>
      <div className={`mt-2 text-2xl font-bold tracking-tight mono-num ${VALUE_COLOR[accent]}`}>
        {value}
      </div>
      {caption && <div className="mt-1.5 text-[11.5px] text-[var(--muted)] leading-snug">{caption}</div>}
    </>
  );

  if (onClick) {
    return (
      <button type="button" data-testid={testId} onClick={onClick} className={baseCls}>
        {inner}
      </button>
    );
  }
  return (
    <div data-testid={testId} className={baseCls}>
      {inner}
    </div>
  );
}
