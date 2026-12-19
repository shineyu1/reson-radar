import { useCallback, useEffect, useLayoutEffect, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, X } from 'lucide-react';
import type { NavTab } from '../../types/api';
import { ONBOARDING_TOUR_STEPS, type TourPlacement } from './tour-steps';

interface OnboardingTourProps {
  open: boolean;
  onNavigateTab: (tab: NavTab) => void;
  onFinish: () => void;
  onDismiss: () => void;
}

interface SpotlightRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 8;
const POPOVER_W = 368;
const POPOVER_EST_H = 356;
const VIEW_MARGIN = 16;

function findVisibleElement(selector: string, fallback?: string): HTMLElement | null {
  const tryMatch = (sel: string): HTMLElement | null => {
    const nodes = document.querySelectorAll<HTMLElement>(sel);
    for (const el of nodes) {
      const r = el.getBoundingClientRect();
      if (r.width >= 12 && r.height >= 12) return el;
    }
    return null;
  };
  return tryMatch(selector) || (fallback ? tryMatch(fallback) : null);
}

function clampRectToViewport(el: HTMLElement): SpotlightRect {
  const r = el.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const top = Math.max(6, r.top - PAD);
  const left = Math.max(6, r.left - PAD);
  const right = Math.min(vw - 6, r.right + PAD);
  const bottom = Math.min(vh - 6, r.bottom + PAD);
  return {
    top,
    left,
    width: Math.max(24, right - left),
    height: Math.max(24, bottom - top),
  };
}

function computePopoverCoords(
  rect: SpotlightRect | null,
  preferred: TourPlacement,
): { top: number; left: number; width: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = Math.min(POPOVER_W, vw - VIEW_MARGIN * 2);

  if (!rect || vw < 768) {
    return {
      width: w,
      left: Math.max(VIEW_MARGIN, Math.round((vw - w) / 2)),
      top: Math.max(VIEW_MARGIN, vh - POPOVER_EST_H - 24),
    };
  }

  const gap = 16;
  const candidates: TourPlacement[] =
    preferred === 'right'
      ? ['right', 'bottom', 'left', 'top']
      : preferred === 'left'
        ? ['left', 'bottom', 'right', 'top']
        : preferred === 'top'
          ? ['top', 'bottom', 'right', 'left']
          : ['bottom', 'top', 'right', 'left'];

  for (const dir of candidates) {
    if (dir === 'right' && rect.left + rect.width + gap + w + VIEW_MARGIN <= vw) {
      return {
        width: w,
        left: rect.left + rect.width + gap,
        top: Math.min(Math.max(VIEW_MARGIN, rect.top + 8), vh - POPOVER_EST_H - VIEW_MARGIN),
      };
    }
    if (dir === 'left' && rect.left - gap - w >= VIEW_MARGIN) {
      return {
        width: w,
        left: rect.left - gap - w,
        top: Math.min(Math.max(VIEW_MARGIN, rect.top + 8), vh - POPOVER_EST_H - VIEW_MARGIN),
      };
    }
    if (dir === 'bottom' && rect.top + rect.height + gap + POPOVER_EST_H + VIEW_MARGIN <= vh) {
      const idealLeft = rect.left + rect.width / 2 - w / 2;
      return {
        width: w,
        left: Math.min(Math.max(VIEW_MARGIN, idealLeft), vw - w - VIEW_MARGIN),
        top: rect.top + rect.height + gap,
      };
    }
    if (dir === 'top' && rect.top - gap - POPOVER_EST_H >= VIEW_MARGIN) {
      const idealLeft = rect.left + rect.width / 2 - w / 2;
      return {
        width: w,
        left: Math.min(Math.max(VIEW_MARGIN, idealLeft), vw - w - VIEW_MARGIN),
        top: rect.top - gap - POPOVER_EST_H,
      };
    }
  }

  return {
    width: w,
    left: Math.max(VIEW_MARGIN, Math.round((vw - w) / 2)),
    top: Math.max(VIEW_MARGIN, Math.round((vh - POPOVER_EST_H) / 2)),
  };
}

export function OnboardingTour({
  open,
  onNavigateTab,
  onFinish,
  onDismiss,
}: OnboardingTourProps) {
  const [stepIndex, setStepIndex] = useState(0);
  const [spotRect, setSpotRect] = useState<SpotlightRect | null>(null);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1440,
    h: typeof window !== 'undefined' ? window.innerHeight : 900,
  }));

  const step = ONBOARDING_TOUR_STEPS[stepIndex] ?? ONBOARDING_TOUR_STEPS[0];
  const isFirst = stepIndex === 0;
  const isLast = stepIndex === ONBOARDING_TOUR_STEPS.length - 1;

  useEffect(() => {
    if (open) setStepIndex(0);
  }, [open]);

  // Switch active tab whenever step changes
  useEffect(() => {
    if (!open || !step) return;
    onNavigateTab(step.tab);
  }, [open, step, onNavigateTab]);

  // Measure target element reliably across tab transitions, resizes, and scroll
  useLayoutEffect(() => {
    if (!open || !step) return;
    let cancelled = false;
    let rafId = 0;
    let resizeObs: ResizeObserver | null = null;
    let attempts = 0;

    const measure = () => {
      if (cancelled) return;
      setViewport({ w: window.innerWidth, h: window.innerHeight });
      const el = findVisibleElement(step.selector, step.fallbackSelector);
      if (el) {
        setSpotRect(clampRectToViewport(el));
        if (!resizeObs && typeof ResizeObserver !== 'undefined') {
          resizeObs = new ResizeObserver(() => {
            if (!cancelled) setSpotRect(clampRectToViewport(el));
          });
          resizeObs.observe(el);
        }
      } else if (attempts < 24) {
        attempts += 1;
        rafId = window.requestAnimationFrame(measure);
      } else {
        setSpotRect(null);
      }
    };

    // Slight delay lets React paint the newly activated tab before locking spotlight bounds
    const startTimer = window.setTimeout(measure, 75);
    const onReflow = () => measure();
    window.addEventListener('resize', onReflow);
    window.addEventListener('scroll', onReflow, true);

    return () => {
      cancelled = true;
      window.clearTimeout(startTimer);
      window.cancelAnimationFrame(rafId);
      resizeObs?.disconnect();
      window.removeEventListener('resize', onReflow);
      window.removeEventListener('scroll', onReflow, true);
    };
  }, [open, step]);

  const handleNext = useCallback(() => {
    if (isLast) {
      onFinish();
    } else {
      setStepIndex((i) => Math.min(ONBOARDING_TOUR_STEPS.length - 1, i + 1));
    }
  }, [isLast, onFinish]);

  const handlePrev = useCallback(() => {
    setStepIndex((i) => Math.max(0, i - 1));
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onDismiss();
      } else if (e.key === 'ArrowRight' || e.key === 'Enter') {
        e.preventDefault();
        handleNext();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrev();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, handleNext, handlePrev, onDismiss]);

  if (!open || !step) return null;

  const popover = computePopoverCoords(spotRect, step.placement);

  return (
    <div
      data-testid="onboarding-tour-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`新手指引第 ${stepIndex + 1} 步：${step.title}`}
      className="fixed inset-0 z-[80]"
    >
      {/* SVG Spotlight Cutout Backdrop */}
      <svg
        className="fixed inset-0 w-full h-full pointer-events-auto"
        width={viewport.w}
        height={viewport.h}
        onClick={onDismiss}
        aria-hidden="true"
      >
        <defs>
          <mask id="ar-tour-spotlight-mask">
            <rect x="0" y="0" width="100%" height="100%" fill="white" />
            {spotRect && (
              <rect
                x={spotRect.left}
                y={spotRect.top}
                width={spotRect.width}
                height={spotRect.height}
                rx="12"
                ry="12"
                fill="black"
              />
            )}
          </mask>
        </defs>
        <rect
          x="0"
          y="0"
          width="100%"
          height="100%"
          fill="rgba(7, 8, 13, 0.72)"
          mask="url(#ar-tour-spotlight-mask)"
        />
      </svg>

      {/* Luminous Royal Violet Spotlight Ring around active target */}
      {spotRect && (
        <div
          data-testid="onboarding-tour-spotlight"
          aria-hidden="true"
          className="fixed pointer-events-none rounded-xl border-2 border-[var(--brand)] transition-[top,left,width,height] duration-200 ease-out"
          style={{
            top: spotRect.top,
            left: spotRect.left,
            width: spotRect.width,
            height: spotRect.height,
            boxShadow: '0 0 0 4px rgba(139, 116, 255, 0.22), 0 12px 32px rgba(0, 0, 0, 0.35)',
          }}
        />
      )}

      {/* Interactive Guide Popover */}
      <div
        data-testid="onboarding-tour-popover"
        className="fixed z-[85] rounded-2xl border border-[var(--brand-border)] bg-[var(--surface-elev)] text-[var(--ink)] shadow-[var(--shadow-lg)] p-5 space-y-4 transition-[top,left] duration-200 ease-out"
        style={{ top: popover.top, left: popover.left, width: popover.width }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[12px] font-semibold text-[var(--brand)] mono-num">
              {stepIndex + 1} / {ONBOARDING_TOUR_STEPS.length}
            </span>
            <span className="text-[12px] font-medium text-[var(--muted)] truncate">
              · {step.areaLabel}
            </span>
          </div>
          <button
            type="button"
            data-testid="tour-close-btn"
            onClick={onDismiss}
            aria-label="关闭新手指引"
            className="h-7 w-7 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease shrink-0"
          >
            <X size={14} />
          </button>
        </div>

        <div className="space-y-2">
          <h3 className="ar-heading text-[15.5px] font-semibold text-[var(--ink)] leading-snug m-0">
            {step.title}
          </h3>
          <p className="text-[13.5px] leading-relaxed text-[var(--ink-2)] m-0">
            {step.body}
          </p>
        </div>

        <div className="rounded-lg bg-[var(--brand-soft)]/60 border border-[var(--brand-border)]/45 px-3 py-2 text-[12.5px] leading-snug text-[var(--ink-2)]">
          <span className="font-semibold text-[var(--brand)]">实战建议：</span>
          <span>{step.tip}</span>
        </div>

        {/* Progress Dots + Navigation Actions */}
        <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-3">
          <div className="flex items-center gap-1.5" role="tablist" aria-label="指引步骤">
            {ONBOARDING_TOUR_STEPS.map((s, idx) => {
              const active = idx === stepIndex;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-label={`跳至第 ${idx + 1} 步`}
                  onClick={() => setStepIndex(idx)}
                  className={`h-1.5 rounded-full transition-[width,background-color] duration-200 ${
                    active
                      ? 'w-5 bg-[var(--brand)]'
                      : idx < stepIndex
                        ? 'w-1.5 bg-[var(--brand)]/55 hover:bg-[var(--brand)]'
                        : 'w-1.5 bg-[var(--border)] hover:bg-[var(--muted)]'
                  }`}
                />
              );
            })}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {isFirst ? (
              <button
                type="button"
                data-testid="tour-skip-btn"
                onClick={onDismiss}
                className="h-8 px-2.5 rounded-lg text-[12.5px] font-medium text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] ar-ease"
              >
                跳过
              </button>
            ) : (
              <button
                type="button"
                data-testid="tour-prev-btn"
                onClick={handlePrev}
                className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12.5px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1 ar-ease"
              >
                <ArrowLeft size={13} />
                <span>上一步</span>
              </button>
            )}

            <button
              type="button"
              data-testid="tour-next-btn"
              onClick={handleNext}
              className="h-8 px-3.5 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[12.5px] font-semibold inline-flex items-center gap-1.5 hover:opacity-90 active:scale-[0.98] ar-ease"
            >
              {isLast ? (
                <>
                  <Check size={13.5} strokeWidth={2.2} />
                  <span>完成并开始扫盘</span>
                </>
              ) : (
                <>
                  <span>下一步</span>
                  <ArrowRight size={13} />
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
