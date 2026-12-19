import { useI18n } from '../lib/i18n';
import type { DigestCounts, DiscoverDigestMode, DiscoverMorningBrief } from '../types/api';

type TimeframeOption = 'all' | '24h' | '3d' | '7d';

interface DiscoverMorningBriefStripProps {
  brief?: DiscoverMorningBrief | null;
  timeframe: TimeframeOption;
  onChangeTimeframe: (next: TimeframeOption) => void;
  digestCounts?: DigestCounts;
  activeDigest?: DiscoverDigestMode | null;
  onToggleDigest?: (mode: DiscoverDigestMode) => void;
  hideUnreadPill?: boolean;
}

/**
 * Clean 1-line horizontal Timeframe + Daily Freshness bar on Discover.
 */
export function DiscoverMorningBriefStrip({
  brief,
  timeframe,
  onChangeTimeframe,
  digestCounts,
  activeDigest,
  onToggleDigest,
  hideUnreadPill = false,
}: DiscoverMorningBriefStripProps) {
  const { pick } = useI18n();
  const todayNew = digestCounts?.today_new ?? brief?.new_24h_count ?? 0;
  const updatedCount = digestCounts?.updated ?? 0;
  const unreadCount = hideUnreadPill ? 0 : (digestCounts?.unread ?? 0);

  const timeOptions: Array<{ id: TimeframeOption; label: string }> = [
    { id: 'all', label: pick('全部时间', 'All') },
    { id: '24h', label: pick('今天', 'Today') },
    { id: '3d', label: pick('近3天', '3d') },
    { id: '7d', label: pick('近7天', '7d') },
  ];

  const hasDigestPills = Boolean(
    onToggleDigest &&
      (todayNew > 0 || updatedCount > 0 || unreadCount > 0 || activeDigest),
  );

  const pillCls = (active: boolean) =>
    `h-6 inline-flex items-center gap-1 rounded-md border px-2 text-[11px] font-medium whitespace-nowrap ar-ease active:scale-[0.98] ${
      active
        ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
        : 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'
    }`;

  return (
    <div
      data-testid="discover-morning-brief"
      className="shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45"
    >
      <div className="flex items-center justify-between gap-2 px-3.5 sm:px-5 py-1.5 overflow-x-auto no-scrollbar">
      {/* Left: 1-Click Horizontal Timeframe Pills */}
      <div
        data-testid="filter-timeframe-bar"
        className="inline-flex items-center gap-1 shrink-0"
      >
        {timeOptions.map((opt) => {
          const active =
            opt.id === '24h'
              ? activeDigest === 'today_new' || (!activeDigest && timeframe === '24h')
              : !activeDigest && timeframe === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              data-testid={`filter-timeframe-${opt.id}`}
              aria-pressed={active}
              onClick={() => onChangeTimeframe(opt.id)}
              className={`h-6 px-2 rounded-md text-[11.5px] whitespace-nowrap ar-ease active:scale-[0.98] ${
                active
                  ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold border border-[var(--border)] shadow-[var(--shadow-sm)]'
                  : 'border border-transparent text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      {/* Right: Clickable Freshness Pills */}
      {hasDigestPills && onToggleDigest && (
        <div className="inline-flex items-center gap-1.5 shrink-0">
          {(todayNew > 0 || activeDigest === 'today_new') && (
            <button
              type="button"
              data-testid="brief-pill-today-new"
              aria-pressed={activeDigest === 'today_new'}
              onClick={() => onToggleDigest('today_new')}
              className={pillCls(activeDigest === 'today_new')}
            >
              <span className="h-1.5 w-1.5 rounded-full bg-[var(--green)] shrink-0" />
              <span>{pick('今日新增', 'New Today')}</span>
              <span className="mono-num font-semibold">{todayNew}</span>
            </button>
          )}

          {(updatedCount > 0 || activeDigest === 'updated') && (
            <button
              type="button"
              data-testid="brief-pill-updated"
              aria-pressed={activeDigest === 'updated'}
              onClick={() => onToggleDigest('updated')}
              className={pillCls(activeDigest === 'updated')}
            >
              <span>{pick('今日有动态', 'Updated')}</span>
              <span className="mono-num font-semibold">{updatedCount}</span>
            </button>
          )}

          {!hideUnreadPill && (unreadCount > 0 || activeDigest === 'unread') && (
            <button
              type="button"
              data-testid="brief-pill-unread"
              aria-pressed={activeDigest === 'unread'}
              onClick={() => onToggleDigest('unread')}
              className={pillCls(activeDigest === 'unread')}
            >
              <span>{pick('未读', 'Unread')}</span>
              <span className="mono-num font-semibold">{unreadCount}</span>
            </button>
          )}
        </div>
      )}
      </div>
    </div>
  );
}
