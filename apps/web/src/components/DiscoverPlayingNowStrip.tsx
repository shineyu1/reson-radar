import { ArrowUpRight, Flame } from 'lucide-react';
import { formatGradeLabel } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { PlayingNowTop3Item } from '../types/api';

export interface DiscoverPlayingNowStripProps {
  items?: PlayingNowTop3Item[] | null;
  selectedKey?: string | null;
  isPlayingNowSort?: boolean;
  onSelectHandle?: (handle: string) => void;
  onSortPlayingNow?: () => void;
}

function gradeBadgeClass(grade?: string | null): string {
  const g = String(grade || '').trim().toUpperCase();
  if (g === 'S') return 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]';
  return 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border-soft)]';
}

/**
 * Top-3 untracked dark-horse quick cards for "🔥 大家正在玩" inside the Discover brief strip.
 * Responsive: horizontal snap rail on 375px mobile, 3-column grid on sm+ desktop.
 */
export function DiscoverPlayingNowStrip({
  items,
  selectedKey,
  isPlayingNowSort = false,
  onSelectHandle,
  onSortPlayingNow,
}: DiscoverPlayingNowStripProps) {
  const { lang, pick } = useI18n();
  const list = Array.isArray(items) ? items.filter((it) => Boolean(it?.handle)).slice(0, 3) : [];
  if (list.length === 0) return null;

  const selLow = (selectedKey || '').replace(/^@+/, '').toLowerCase();

  return (
    <div
      data-testid="discover-playing-now-top3"
      className="border-t border-[var(--border-soft)] px-3.5 sm:px-5 py-2 bg-[var(--surface)]/75"
    >
      <div className="flex items-center justify-between gap-2 mb-1.5">
        <div className="inline-flex items-center gap-1.5 min-w-0">
          <span className="inline-flex items-center justify-center h-4.5 w-4.5 rounded-md bg-[var(--btc-soft)] border border-[var(--btc-border)] text-[var(--btc)] shrink-0">
            <Flame size={11} strokeWidth={2.2} />
          </span>
          <span className="text-[11.5px] font-semibold tracking-[-0.01em] text-[var(--ink)] whitespace-nowrap">
            {pick('大家正在玩', 'Playing Now')}
          </span>
          <span className="text-[11px] text-[var(--muted)] truncate hidden xs:inline sm:inline">
            {pick('近72h 聪明圈高频热议 Top 3', 'Top 3 buzz in smart circles (72h)')}
          </span>
        </div>

        {onSortPlayingNow && !isPlayingNowSort && (
          <button
            type="button"
            data-testid="playing-now-sort-shortcut"
            onClick={onSortPlayingNow}
            className="text-[11px] font-medium text-[var(--btc-ink)] hover:text-[var(--btc)] inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 ar-ease"
          >
            <span>{pick('按热度看全榜', 'Sort by buzz')}</span>
            <ArrowUpRight size={11} />
          </button>
        )}
      </div>

      <div className="flex sm:grid sm:grid-cols-3 gap-2 overflow-x-auto no-scrollbar snap-x snap-mandatory pb-0.5">
        {list.map((item, idx) => {
          const isSelected = selLow !== '' && item.handle.toLowerCase() === selLow;
          return (
            <button
              key={item.handle}
              type="button"
              data-testid={`playing-now-top3-card-${item.handle}`}
              aria-pressed={isSelected}
              onClick={() => onSelectHandle?.(item.handle)}
              className={`group snap-start text-left min-w-[228px] sm:min-w-0 rounded-xl border px-2.5 py-2 flex flex-col gap-1 transition-colors ar-ease active:scale-[0.99] ${
                isSelected
                  ? 'border-[var(--selected-border)] bg-[var(--selected)] shadow-[var(--shadow-sm)]'
                  : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--btc-border)] hover:bg-[var(--btc-hover)]'
              }`}
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="inline-flex items-center justify-center h-4 min-w-[16px] px-1 rounded bg-[var(--btc-soft)] text-[var(--btc-ink)] text-[10px] font-bold mono-num shrink-0">
                    {idx + 1}
                  </span>
                  <span className="text-[12.5px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                    {item.display_name}
                  </span>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {item.grade && (
                    <span
                      className={`inline-flex items-center rounded border px-1 py-0 text-[10px] font-semibold mono-num leading-[15px] ${gradeBadgeClass(item.grade)}`}
                    >
                      {formatGradeLabel(item.grade, lang)}
                    </span>
                  )}
                  {item.chain_label && (
                    <span className="hidden md:inline text-[10px] text-[var(--muted)] truncate max-w-[54px]">
                      {item.chain_label}
                    </span>
                  )}
                </div>
              </div>

              {item.playing_now_reason_zh && (
                <div className="inline-flex items-center gap-1 text-[10.5px] font-medium text-[var(--btc-ink)] min-w-0">
                  <Flame size={10} strokeWidth={2.2} className="shrink-0 text-[var(--btc)]" aria-hidden="true" />
                  <span className="truncate">{item.playing_now_reason_zh}</span>
                </div>
              )}

              {item.one_liner_zh && (
                <p className="text-[11px] text-[var(--muted)] truncate leading-snug">
                  {item.one_liner_zh}
                </p>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
