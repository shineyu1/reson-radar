import { useState } from 'react';
import { Archive, CheckCircle2, Loader2, Lock, PauseCircle, Plus, Radar } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { InspectorEmptyFeedGuide } from '../lib/inspector-feed-helpers';

interface InspectorEmptyFeedGuideCardProps {
  guide: InspectorEmptyFeedGuide;
  isPro: boolean;
  onTrack?: () => void | Promise<void>;
}

export function InspectorEmptyFeedGuideCard({
  guide,
  isPro,
  onTrack,
}: InspectorEmptyFeedGuideCardProps) {
  const { pick } = useI18n();
  const [busy, setBusy] = useState(false);

  const isArchived = guide.tone === 'archived';
  const isFilteredArchived = guide.tone === 'archived_filtered';
  const badgeCls = guide.isTracked
    ? 'border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
    : isFilteredArchived
      ? 'border border-slate-300/80 bg-slate-100/85 text-slate-600 dark:border-slate-600/60 dark:bg-slate-800/70 dark:text-slate-300'
      : isArchived
        ? 'border border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
        : 'border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';

  const iconBoxCls = guide.isTracked
    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
    : isFilteredArchived
      ? 'border-slate-300/80 bg-slate-100/85 text-slate-600 dark:border-slate-600/60 dark:bg-slate-800/70 dark:text-slate-300'
      : isArchived
        ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
        : 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';

  const dotCls = guide.isTracked
    ? 'bg-[var(--brand)]'
    : isFilteredArchived
      ? 'bg-slate-400 dark:bg-slate-500'
      : isArchived
        ? 'bg-[rgb(248,113,113)]'
        : 'bg-[var(--amber)]';

  const handleClick = async () => {
    if (busy || guide.isTracked || !onTrack) return;
    setBusy(true);
    try {
      await Promise.resolve(onTrack());
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      data-testid="inspector-empty-feed-guide"
      data-empty-reason={guide.kind}
      data-tracked={guide.isTracked ? 'true' : 'false'}
      className="my-2.5 rounded-2xl border border-[var(--border)] bg-[var(--surface-sub)]/75 p-4 sm:p-5 space-y-3.5 shadow-[var(--shadow-sm)]"
    >
      <div className="flex items-start gap-3">
        <div
          className={`mt-0.5 h-8 w-8 rounded-xl border shrink-0 inline-flex items-center justify-center ${iconBoxCls}`}
          aria-hidden="true"
        >
          {guide.isTracked ? (
            <CheckCircle2 size={15} strokeWidth={1.8} />
          ) : isFilteredArchived ? (
            <Archive size={15} strokeWidth={1.8} />
          ) : isArchived ? (
            <PauseCircle size={15} strokeWidth={1.8} />
          ) : (
            <Radar size={15} strokeWidth={1.8} />
          )}
        </div>

        <div className="min-w-0 flex-1 space-y-1.5">
          <div className="flex items-center gap-2 flex-wrap">
            <span
              data-testid="empty-feed-mode-badge"
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[11px] font-medium ${badgeCls}`}
            >
              <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${dotCls}`} />
              <span>{guide.badgeLabel}</span>
            </span>
          </div>

          <h4 className="m-0 text-[13.5px] font-semibold tracking-[-0.01em] text-[var(--ink)] leading-snug">
            {guide.title}
          </h4>

          <p
            data-testid="empty-feed-guide-hint"
            className="m-0 text-[12.5px] leading-[1.65] text-[var(--ink-2)]"
          >
            {guide.hint}
          </p>
        </div>
      </div>

      {((guide.showTrackCta && Boolean(onTrack)) || (guide.isTracked && Boolean(guide.trackedLabel))) && (
        <div className="pt-0.5 pl-0 sm:pl-11 flex flex-col sm:flex-row sm:items-center gap-2">
          {guide.showTrackCta ? (
            <button
              type="button"
              data-testid="empty-feed-track-cta"
              disabled={busy}
              onClick={() => void handleClick()}
              className="w-full sm:w-auto h-9 px-4 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] shadow-[var(--shadow-sm)] hover:opacity-95 disabled:opacity-60 text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap select-none ar-ease active:scale-[0.98]"
            >
              {busy ? (
                <Loader2 size={13} strokeWidth={2} className="animate-spin shrink-0" />
              ) : !isPro ? (
                <Lock size={12.5} strokeWidth={1.8} className="shrink-0" />
              ) : (
                <Plus size={13.5} strokeWidth={2} className="shrink-0" />
              )}
              <span>{busy ? pick('开启实时监控中…', 'Enabling realtime…') : guide.ctaLabel}</span>
            </button>
          ) : (
            <span
              data-testid="empty-feed-tracked-badge"
              className="inline-flex items-center justify-center sm:justify-start gap-1.5 rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)] px-3 py-1.5 text-xs font-medium text-[var(--brand)]"
            >
              <CheckCircle2 size={13} strokeWidth={1.8} className="shrink-0" />
              <span>{guide.trackedLabel}</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
