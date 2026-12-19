import { X } from 'lucide-react';
import {
  V3_OBSERVED_DAYS_OPTIONS,
  V3_RISK_OPTIONS,
  V3_SIGNAL_SOURCE_OPTIONS,
  type V3DiscoverFilterState,
} from '../lib/v3-discover-state';
import { useI18n } from '../lib/i18n';
import type {
  V3FirstObservedDays,
  V3RatingFilter,
  V3RiskFilter,
  V3SignalSourceFilter,
} from '../types/api';

interface DiscoverFilterPopoverBodyProps {
  state: V3DiscoverFilterState;
  hasAnyFilter: boolean;
  onToggleMechanism: () => void;
  onToggleEarlyMeme: () => void;
  onToggleHasFunding: () => void;
  onToggleSignalSource: (src: V3SignalSourceFilter) => void;
  onToggleRating: (r: V3RatingFilter) => void;
  onToggleRisk: (risk: V3RiskFilter) => void;
  onSelectObservedDays: (days: V3FirstObservedDays | null) => void;
  onClearFilters: () => void;
  onClose: () => void;
}

const RATINGS: ReadonlyArray<V3RatingFilter> = ['S', 'A', 'B'];

export function DiscoverFilterPopoverBody({
  state,
  hasAnyFilter,
  onToggleMechanism,
  onToggleEarlyMeme,
  onToggleHasFunding,
  onToggleSignalSource,
  onToggleRating,
  onToggleRisk,
  onSelectObservedDays,
  onClearFilters,
  onClose,
}: DiscoverFilterPopoverBodyProps) {
  const { pick } = useI18n();

  const btnCls = (active: boolean) =>
    `h-7.5 px-2.5 rounded-lg border text-xs inline-flex items-center justify-center whitespace-nowrap ar-ease active:scale-[0.98] ${
      active
        ? 'bg-[var(--brand-soft)] border-[var(--brand-border)] text-[var(--brand)] font-semibold'
        : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)] font-medium'
    }`;

  return (
    <div className="space-y-3.5">
      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('玩法与背景（可与公链/类别自由叠加）', 'Traits & Funding (Orthogonal)')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="filter-v3-mechanism"
            aria-pressed={state.mechanism}
            onClick={onToggleMechanism}
            className={btnCls(state.mechanism)}
          >
            {pick('机制盘', 'Mechanism')}
          </button>
          <button
            type="button"
            data-testid="filter-v3-early-meme"
            aria-pressed={state.earlyMeme}
            onClick={onToggleEarlyMeme}
            className={btnCls(state.earlyMeme)}
          >
            {pick('早期 Meme', 'Early Meme')}
          </button>
          <button
            type="button"
            data-testid="filter-v3-has-funding"
            aria-pressed={state.hasFunding}
            onClick={onToggleHasFunding}
            className={btnCls(state.hasFunding)}
          >
            {pick('有融资背景', 'Has Funding')}
          </button>
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('信号来源', 'Signal Source')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {V3_SIGNAL_SOURCE_OPTIONS.map((opt) => {
            const active = state.signalSources.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`filter-v3-source-${opt.id}`}
                aria-pressed={active}
                onClick={() => onToggleSignalSource(opt.id)}
                className={btnCls(active)}
              >
                {pick(opt.labelZh, opt.labelEn)}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('项目评级', 'Rating')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {RATINGS.map((r) => {
            const active = state.ratings.includes(r);
            return (
              <button
                key={r}
                type="button"
                data-testid={`filter-v3-rating-${r}`}
                aria-pressed={active}
                onClick={() => onToggleRating(r)}
                className={`${btnCls(active)} min-w-[54px] mono-num`}
              >
                {pick(`${r} 级`, `Grade ${r}`)}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('风险核查状态', 'Risk Status')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {V3_RISK_OPTIONS.map((opt) => {
            const active = state.risks.includes(opt.id);
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`filter-v3-risk-${opt.id}`}
                aria-pressed={active}
                onClick={() => onToggleRisk(opt.id)}
                className={btnCls(active)}
              >
                {pick(opt.labelZh, opt.labelEn)}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('首次发现时间', 'First Observed')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          {V3_OBSERVED_DAYS_OPTIONS.map((opt) => {
            const active = state.firstObservedDays === opt.days;
            return (
              <button
                key={opt.days}
                type="button"
                data-testid={`filter-v3-days-${opt.days}`}
                aria-pressed={active}
                onClick={() => onSelectObservedDays(active ? null : opt.days)}
                className={btnCls(active)}
              >
                {pick(opt.labelZh, opt.labelEn)}
              </button>
            );
          })}
        </div>
      </div>

      {hasAnyFilter && (
        <div className="pt-2.5 border-t border-[var(--border-soft)] flex justify-end">
          <button
            type="button"
            data-testid="filter-v3-popover-clear"
            onClick={() => {
              onClearFilters();
              onClose();
            }}
            className="h-7 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 ar-ease active:scale-[0.98]"
          >
            <X size={12} strokeWidth={1.6} />
            <span>{pick('清空筛选', 'Clear filters')}</span>
          </button>
        </div>
      )}
    </div>
  );
}
