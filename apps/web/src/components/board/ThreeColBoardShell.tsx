import { useState, type ReactNode } from 'react';
import { AlertCircle } from 'lucide-react';
import {
  BOARD_SORT_OPTIONS,
  type BoardColumnTone,
} from '../../lib/board-helpers';
import type { BoardSortKey } from '../../types/board';

export interface ThreeColColumnDef<T> {
  key: string;
  title: string;
  shortTitle: string;
  emoji: string;
  tone: BoardColumnTone;
  count: number;
  items: T[];
  emptyText: string;
  getItemKey: (item: T, idx: number) => string;
}

export interface ThreeColBoardShellProps<T> {
  testId: string;
  toolbar: ReactNode;
  subStrip?: ReactNode;
  columns: readonly ThreeColColumnDef<T>[];
  sortByCol: Record<string, BoardSortKey>;
  onSortChange: (colKey: string, nextSort: BoardSortKey) => void;
  renderCard: (item: T, colKey: string) => ReactNode;
  loading?: boolean;
  degraded?: boolean;
  degradedNotice?: string;
  onRetry?: () => void;
}

const TONE_BADGE_CLASS: Record<BoardColumnTone, string> = {
  live: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
  upcoming: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
  new: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
};

const TONE_DOT_CLASS: Record<BoardColumnTone, string> = {
  live: 'bg-[var(--green)]',
  upcoming: 'bg-[var(--amber)]',
  new: 'bg-[var(--brand)]',
};

function BoardColumnSkeleton() {
  return (
    <div className="space-y-2.5">
      {[0, 1, 2, 3].map((i) => (
        <div
          key={i}
          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3.5 animate-pulse space-y-2.5"
        >
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[var(--surface-sub)] shrink-0" />
            <div className="flex-1 min-w-0 space-y-1.5">
              <div className="h-3.5 w-2/3 rounded bg-[var(--surface-sub)]" />
              <div className="h-2.5 w-1/3 rounded bg-[var(--surface-sub)]" />
            </div>
          </div>
          <div className="h-3 w-full rounded bg-[var(--surface-sub)]" />
          <div className="h-3 w-4/5 rounded bg-[var(--surface-sub)]" />
        </div>
      ))}
    </div>
  );
}

export function ThreeColBoardShell<T>({
  testId,
  toolbar,
  subStrip,
  columns,
  sortByCol,
  onSortChange,
  renderCard,
  loading = false,
  degraded = false,
  degradedNotice,
  onRetry,
}: ThreeColBoardShellProps<T>) {
  const [mobileColKey, setMobileColKey] = useState<string>(() => columns[0]?.key ?? '');
  const resolvedMobileKey = columns.some((c) => c.key === mobileColKey)
    ? mobileColKey
    : columns[0]?.key ?? '';

  const renderColumnHeader = (col: ThreeColColumnDef<T>) => {
    const activeSort = sortByCol[col.key] ?? 'default';
    return (
      <div
        data-testid={`${testId}-col-header-${col.key}`}
        className="shrink-0 sticky top-0 z-10 px-3.5 py-2.5 border-b border-[var(--border-soft)] bg-[var(--surface)]/95 backdrop-blur-sm flex items-center justify-between gap-2"
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className={`h-5 px-2 rounded-full border text-[11px] font-semibold inline-flex items-center gap-1 shrink-0 ${TONE_BADGE_CLASS[col.tone]}`}
          >
            <span className={`h-1.5 w-1.5 rounded-full ${TONE_DOT_CLASS[col.tone]}`} />
            <span>{col.emoji}</span>
          </span>
          <h2 className="text-[13.5px] font-semibold tracking-[-0.015em] text-[var(--ink)] truncate">
            {col.title}
          </h2>
          <span
            data-testid={`${testId}-col-count-${col.key}`}
            className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[11px] leading-none font-semibold mono-num text-[var(--ink-2)] shrink-0"
          >
            {col.count}
          </span>
        </div>

        <div
          role="group"
          aria-label={`${col.title}排序`}
          className="inline-flex items-center rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] p-0.5 shrink-0"
        >
          {BOARD_SORT_OPTIONS.map((opt) => {
            const active = activeSort === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                data-testid={`${testId}-sort-${col.key}-${opt.key}`}
                onClick={() => onSortChange(col.key, opt.key)}
                className={`h-5.5 px-1.5 rounded-md text-[11px] leading-none ar-ease ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                {opt.label}
              </button>
            );
          })}
        </div>
      </div>
    );
  };

  const renderColumnBody = (col: ThreeColColumnDef<T>) => (
    <div
      data-testid={`${testId}-col-body-${col.key}`}
      className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden px-3 py-3 space-y-2.5"
    >
      {loading && col.items.length === 0 ? (
        <BoardColumnSkeleton />
      ) : col.items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface)]/70 px-4 py-10 text-center space-y-1.5">
          <div className="text-[13px] font-medium text-[var(--ink-2)]">{col.emptyText}</div>
          <div className="text-[11.5px] text-[var(--muted)]">
            雷达持续巡检中，发现新动态会自动更新
          </div>
        </div>
      ) : (
        col.items.map((item, idx) => (
          <div key={col.getItemKey(item, idx)}>{renderCard(item, col.key)}</div>
        ))
      )}
    </div>
  );

  return (
    <div
      data-testid={testId}
      className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)]"
    >
      {toolbar}
      {subStrip}

      {degraded && (
        <div
          data-testid={`${testId}-degraded-banner`}
          className="mx-3.5 mt-2.5 rounded-xl border border-[var(--amber-border)] bg-[var(--amber-soft)] px-3.5 py-2 flex items-center justify-between gap-3 text-[12px] text-[var(--amber-ink)] shrink-0"
        >
          <span className="inline-flex items-center gap-1.5 min-w-0 truncate">
            <AlertCircle size={13.5} className="shrink-0" />
            <span className="truncate">
              {degradedNotice || '看板接口暂未就绪，已自动降级为空态展示，可稍后重试'}
            </span>
          </span>
          {onRetry && (
            <button
              type="button"
              onClick={onRetry}
              className="h-6.5 px-2.5 rounded-lg border border-[var(--amber-border)] bg-[var(--surface)] text-[11.5px] font-medium text-[var(--ink)] hover:bg-[var(--hover)] shrink-0 ar-ease"
            >
              重试
            </button>
          )}
        </div>
      )}

      {/* Mobile (< lg) 3-tab switcher — zero horizontal overflow at 375px */}
      <div
        role="tablist"
        aria-label="三栏看板切换"
        data-testid={`${testId}-mobile-tabs`}
        className="lg:hidden shrink-0 border-b border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-2 grid grid-cols-3 gap-1.5"
      >
        {columns.map((col) => {
          const active = col.key === resolvedMobileKey;
          return (
            <button
              key={col.key}
              type="button"
              role="tab"
              aria-selected={active}
              data-testid={`${testId}-mobile-tab-${col.key}`}
              onClick={() => setMobileColKey(col.key)}
              className={`h-8.5 px-1.5 rounded-lg border text-[12px] min-w-0 inline-flex items-center justify-center gap-1 ar-ease ${
                active
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                  : 'border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--ink-2)] font-medium'
              }`}
            >
              <span className="shrink-0">{col.emoji}</span>
              <span className="truncate">{col.shortTitle}</span>
              <span className="text-[10.5px] mono-num opacity-80 shrink-0">{col.count}</span>
            </button>
          );
        })}
      </div>

      {/* Desktop: 3 independent vertical scroll columns | Mobile: active column */}
      <div className="flex-1 min-h-0 flex flex-col lg:grid lg:grid-cols-3 lg:divide-x lg:divide-[var(--border-soft)] overflow-hidden bg-[var(--bg)]/45">
        {columns.map((col) => {
          const visibleOnMobile = col.key === resolvedMobileKey;
          return (
            <section
              key={col.key}
              data-testid={`${testId}-col-${col.key}`}
              className={`${
                visibleOnMobile ? 'flex' : 'hidden lg:flex'
              } flex-1 flex-col min-w-0 min-h-0 overflow-hidden`}
            >
              {renderColumnHeader(col)}
              {renderColumnBody(col)}
            </section>
          );
        })}
      </div>
    </div>
  );
}
