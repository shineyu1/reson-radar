import { AlertCircle, CheckCircle2, Info } from 'lucide-react';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastOptions {
  action?: ToastAction;
  durationMs?: number;
}

export type ToastPushFn = (
  text: string,
  tone?: 'success' | 'error' | 'info',
  opts?: ToastOptions,
) => void;

export interface ToastMessage {
  id: number;
  text: string;
  tone?: 'success' | 'error' | 'info';
  action?: ToastAction;
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastMessage[];
  onDismiss?: (id: number) => void;
}) {
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-4 right-4 z-[90] flex flex-col gap-2 pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          role="status"
          className="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-elev)] px-3.5 py-2 text-sm font-medium text-[var(--ink)]"
          style={{ boxShadow: 'var(--shadow-lg)' }}
        >
          {t.tone === 'error' ? (
            <AlertCircle size={15} className="text-[var(--rose)] shrink-0" />
          ) : t.tone === 'info' ? (
            <Info size={15} className="text-[var(--brand)] shrink-0" />
          ) : (
            <CheckCircle2 size={15} className="text-[var(--green)] shrink-0" />
          )}
          <span>{t.text}</span>
          {t.action && (
            <button
              type="button"
              onClick={() => {
                t.action?.onClick();
                onDismiss?.(t.id);
              }}
              className="ml-1 rounded px-2 py-0.5 text-xs font-semibold bg-[var(--brand-soft)] text-[var(--brand)] hover:opacity-85 transition-opacity"
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
