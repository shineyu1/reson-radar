import { Compass, Sparkles, X } from 'lucide-react';

interface OnboardingWelcomePillProps {
  visible: boolean;
  onStartTour: () => void;
  onOpenLanding: () => void;
  onDismiss: () => void;
}

export function OnboardingWelcomePill({
  visible,
  onStartTour,
  onOpenLanding,
  onDismiss,
}: OnboardingWelcomePillProps) {
  if (!visible) return null;

  return (
    <div
      data-testid="onboarding-welcome-pill"
      role="region"
      aria-label="新手指引快捷入口"
      className="hidden md:flex fixed bottom-4 left-4 z-40 items-center gap-2.5 rounded-xl border border-[var(--brand-border)] bg-[var(--surface-elev)]/95 backdrop-blur-md px-3 py-2 shadow-[var(--shadow-lg)]"
    >
      <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
        <Compass size={15} strokeWidth={1.85} />
      </span>

      <div className="pr-1">
        <div className="text-[13px] font-semibold text-[var(--ink)] leading-tight">
          第一次用 Reson？
        </div>
        <div className="text-[12px] text-[var(--muted)] leading-tight mt-0.5">
          3 步交互指引：只看精选 → + 追踪 → 绑 TG/飞书提醒
        </div>
      </div>

      <button
        type="button"
        data-testid="welcome-pill-start-tour"
        onClick={onStartTour}
        className="h-8 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 active:scale-[0.98] ar-ease shrink-0"
      >
        <Sparkles size={12.5} />
        <span>开始指引</span>
      </button>

      <button
        type="button"
        data-testid="welcome-pill-open-landing"
        onClick={onOpenLanding}
        className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] ar-ease shrink-0"
      >
        产品首页
      </button>

      <button
        type="button"
        data-testid="welcome-pill-dismiss"
        onClick={onDismiss}
        aria-label="关闭提示"
        className="h-7 w-7 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease shrink-0"
      >
        <X size={13.5} />
      </button>
    </div>
  );
}
