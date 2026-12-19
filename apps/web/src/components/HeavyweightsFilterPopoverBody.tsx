import { X } from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type {
  HeavyweightFundingTier,
  HeavyweightPlayCategory,
  HeavyweightsFundingTierCounts,
  HeavyweightsQuery,
} from '../lib/api-heavyweights';

interface HeavyweightsFilterPopoverBodyProps {
  query: HeavyweightsQuery;
  fundingTierCounts?: HeavyweightsFundingTierCounts;
  playCounts?: Record<string, number>;
  hasAnyFilter: boolean;
  onChange: (patch: Partial<HeavyweightsQuery>) => void;
  onReset: () => void;
  onClose: () => void;
}

const FUNDING_TIER_OPTIONS: Array<{ id: HeavyweightFundingTier; zh: string; en: string }> = [
  { id: 'all', zh: '全部规模', en: 'All Tiers' },
  { id: 'mega_10m', zh: '大额 ≥$10M', en: 'Mega ≥$10M' },
  { id: 'tier1_vc', zh: '一线 VC 参投', en: 'Tier-1 VC' },
  { id: 'early_under_10m', zh: '早期 <$10M', en: 'Early <$10M' },
];

const PLAY_CATEGORY_OPTIONS: Array<{ id: HeavyweightPlayCategory; zh: string; en: string }> = [
  { id: 'all', zh: '全部玩法', en: 'All Plays' },
  { id: 'deposit_points', zh: '预存款 / 积分', en: 'Deposit / Points' },
  { id: 'testnet', zh: '激励测试网', en: 'Incentivized Testnet' },
  { id: 'role_quest', zh: 'Discord / 任务', en: 'Discord / Quests' },
  { id: 'waitlist', zh: 'Waitlist', en: 'Waitlist' },
];

export function HeavyweightsFilterPopoverBody({
  query,
  fundingTierCounts,
  playCounts,
  hasAnyFilter,
  onChange,
  onReset,
  onClose,
}: HeavyweightsFilterPopoverBodyProps) {
  const { pick } = useI18n();

  const optBtnCls = (active: boolean) =>
    `h-8 px-2.5 rounded-lg border text-xs text-center inline-flex items-center justify-center gap-1 truncate ar-ease active:scale-[0.98] ${
      active
        ? 'bg-[var(--accent-btn-bg)] border-transparent text-[var(--accent-btn-fg)] font-medium'
        : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)] font-medium'
    }`;

  return (
    <>
      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('融资规模', 'Funding Tier')}
        </div>
        <div className="grid grid-cols-2 gap-1.5" data-testid="heavyweights-funding-tier-group">
          {FUNDING_TIER_OPTIONS.map((opt) => {
            const active = (query.funding_tier || 'all') === opt.id;
            const cnt = opt.id !== 'all' ? fundingTierCounts?.[opt.id] : undefined;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`heavyweights-funding-tier-${opt.id}`}
                aria-pressed={active}
                onClick={() => onChange({ funding_tier: opt.id })}
                className={optBtnCls(active)}
              >
                <span className="truncate">{pick(opt.zh, opt.en)}</span>
                {typeof cnt === 'number' && cnt > 0 && (
                  <span className="mono-num text-[11px] opacity-75">({cnt})</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('参与玩法', 'Play Category')}
        </div>
        <div className="flex flex-wrap gap-1.5" data-testid="heavyweights-play-category-group">
          {PLAY_CATEGORY_OPTIONS.map((opt) => {
            const active = (query.play_category || 'all') === opt.id;
            const cnt = opt.id !== 'all' ? playCounts?.[opt.id] : undefined;
            return (
              <button
                key={opt.id}
                type="button"
                data-testid={`heavyweight-play-filter-${opt.id}`}
                aria-pressed={active}
                onClick={() => onChange({ play_category: opt.id })}
                className={optBtnCls(active)}
              >
                <span>{pick(opt.zh, opt.en)}</span>
                {typeof cnt === 'number' && cnt > 0 && (
                  <span className="mono-num text-[11px] opacity-75">({cnt})</span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div>
        <div className="text-[11px] font-medium text-[var(--muted)] mb-1.5">
          {pick('专属状态筛选', 'Status Switches')}
        </div>
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            data-testid="heavyweights-filter-pulse-only"
            aria-pressed={Boolean(query.pulse_only)}
            onClick={() => onChange({ pulse_only: !query.pulse_only })}
            className={optBtnCls(Boolean(query.pulse_only))}
          >
            <span>{pick('仅看新阶段脉冲', 'Stage Pulse Only')}</span>
          </button>
          <button
            type="button"
            data-testid="heavyweights-filter-tracked-only"
            aria-pressed={Boolean(query.tracked_only)}
            onClick={() => onChange({ tracked_only: !query.tracked_only })}
            className={optBtnCls(Boolean(query.tracked_only))}
          >
            <span>{pick('仅看已追踪', 'Tracked Only')}</span>
          </button>
        </div>
      </div>

      {hasAnyFilter && (
        <div className="pt-2.5 border-t border-[var(--border-soft)] flex justify-end">
          <button
            type="button"
            data-testid="heavyweights-filter-reset-btn"
            onClick={() => {
              onReset();
              onClose();
            }}
            className="h-7 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center gap-1 ar-ease active:scale-[0.98]"
          >
            <X size={12} strokeWidth={1.6} />
            <span>{pick('重置筛选条件', 'Reset filters')}</span>
          </button>
        </div>
      )}
    </>
  );
}
