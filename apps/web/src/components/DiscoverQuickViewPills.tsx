import type { ReactNode } from 'react';
import { Gamepad2, Rocket } from 'lucide-react';
import {
  DISCOVER_QUICK_VIEWS,
  type DiscoverQuickViewTone,
} from '../lib/discover-quick-views';
import { useI18n } from '../lib/i18n';
import type {
  DiscoverQuery,
  DiscoverQuickViewCounts,
  DiscoverQuickViewKey,
  SectorFacetItem,
} from '../types/api';

interface DiscoverQuickViewPillsProps {
  query: DiscoverQuery;
  quickViewCounts?: DiscoverQuickViewCounts;
  sectorFacets?: SectorFacetItem[];
  chains: Array<{ slug: string; name: string; count: number }>;
  onToggle: (key: DiscoverQuickViewKey) => void;
}

const TONE_CLASSES: Readonly<
  Record<
    DiscoverQuickViewTone,
    { active: string; inactive: string; badgeActive: string; badgeInactive: string }
  >
> = {
  brand: {
    active:
      'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold shadow-[var(--shadow-sm)] ring-1 ring-[var(--brand-border)]/50',
    inactive:
      'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] hover:border-[var(--brand-border)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium',
    badgeActive: 'bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)]',
    badgeInactive: 'bg-[var(--surface-sub)] text-[var(--muted)]',
  },
  btc: {
    active:
      'border-[var(--btc-border)] bg-[var(--btc-soft)] text-[var(--btc-ink)] font-semibold shadow-[var(--shadow-sm)] ring-1 ring-[var(--btc-border)]/55',
    inactive:
      'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--btc-hover)] hover:border-[var(--btc-border)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium',
    badgeActive: 'bg-[var(--btc-badge-bg)] text-[var(--btc-badge-fg)]',
    badgeInactive: 'bg-[var(--surface-sub)] text-[var(--muted)]',
  },
  gamefi: {
    active:
      'border-[var(--gamefi-border)] bg-[var(--gamefi-soft)] text-[var(--gamefi-ink)] font-semibold shadow-[var(--shadow-sm)] ring-1 ring-[var(--gamefi-border)]/55',
    inactive:
      'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--gamefi-hover)] hover:border-[var(--gamefi-border)] text-[var(--ink-2)] hover:text-[var(--ink)] font-medium',
    badgeActive: 'bg-[var(--gamefi-badge-bg)] text-[var(--gamefi-badge-fg)]',
    badgeInactive: 'bg-[var(--surface-sub)] text-[var(--muted)]',
  },
};

const QUICK_VIEW_ICONS: Readonly<Record<DiscoverQuickViewKey, (active: boolean) => ReactNode>> = {
  meme_launchpad: (active) => (
    <Rocket
      size={12.5}
      strokeWidth={1.85}
      className={`shrink-0 ar-ease ${
        active ? 'text-[var(--brand)]' : 'text-[var(--brand)]/85 group-hover:text-[var(--brand)]'
      }`}
    />
  ),
  btc_ecosystem: (active) => (
    <span
      aria-hidden="true"
      className={`inline-flex items-center justify-center h-[15px] w-[15px] rounded-full text-[10px] font-extrabold leading-none shrink-0 ar-ease ${
        active
          ? 'bg-[var(--btc)] text-[var(--btc-badge-fg)] shadow-[0_0_0_1px_rgba(247,147,26,0.28)]'
          : 'bg-[var(--btc-soft)] text-[var(--btc)] ring-1 ring-[var(--btc-border)]/70 group-hover:bg-[var(--btc)] group-hover:text-[var(--btc-badge-fg)]'
      }`}
    >
      ₿
    </span>
  ),
  gamefi: (active) => (
    <Gamepad2
      size={13}
      strokeWidth={1.85}
      className={`shrink-0 ar-ease ${
        active
          ? 'text-[var(--gamefi)] scale-[1.03]'
          : 'text-[var(--gamefi)]/85 group-hover:text-[var(--gamefi)]'
      }`}
    />
  ),
};

export function DiscoverQuickViewPills({
  query,
  quickViewCounts,
  sectorFacets = [],
  chains,
  onToggle,
}: DiscoverQuickViewPillsProps) {
  const { pick } = useI18n();
  const countSources = { quickViewCounts, sectorFacets, chains };

  return (
    <div
      data-testid="discover-quick-views"
      className="inline-flex items-center gap-1.5 max-w-full overflow-x-auto no-scrollbar shrink-0"
    >
      {DISCOVER_QUICK_VIEWS.map((view) => {
        const active = view.isActive(query);
        const count = view.resolveCount(countSources);
        const styles = TONE_CLASSES[view.tone];
        return (
          <button
            key={view.key}
            type="button"
            data-testid={view.testId}
            data-quick-view={view.key}
            aria-pressed={active}
            onClick={() => onToggle(view.key)}
            title={
              active
                ? pick(view.titleActiveZh, view.titleActiveEn)
                : pick(view.titleInactiveZh, view.titleInactiveEn)
            }
            className={`group h-8 px-2.5 sm:px-3 rounded-lg border text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 ar-ease active:scale-[0.98] ${
              active ? styles.active : styles.inactive
            }`}
          >
            {QUICK_VIEW_ICONS[view.key](active)}
            <span>{pick(view.labelZh, view.labelEn)}</span>
            {count !== null && (
              <span
                data-testid={view.countTestId}
                className={`rounded-full px-1.5 py-0 text-[10.5px] font-semibold mono-num leading-[17px] ar-ease ${
                  active ? styles.badgeActive : styles.badgeInactive
                }`}
              >
                {count}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}
