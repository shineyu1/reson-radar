import type { ReactNode } from 'react';

export type BadgeTone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

interface BadgeProps {
  tone?: BadgeTone;
  dot?: boolean;
  className?: string;
  children: ReactNode;
}

const TONE_CLS: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border-soft)]',
  brand: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
  success: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
  warning: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
  danger: 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]',
};

const DOT_CLS: Record<BadgeTone, string> = {
  neutral: 'bg-[var(--muted)]',
  brand: 'bg-[var(--brand)]',
  success: 'bg-[var(--green)]',
  warning: 'bg-[var(--amber)]',
  danger: 'bg-[var(--rose)]',
};

export function Badge({ tone = 'neutral', dot = false, className = '', children }: BadgeProps) {
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11px] font-medium leading-tight whitespace-nowrap ${TONE_CLS[tone]} ${className}`}
    >
      {dot && <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${DOT_CLS[tone]}`} />}
      {children}
    </span>
  );
}
