import { Lock } from 'lucide-react';
import { prefetchProjectDetail } from '../lib/api';
import { formatRelativeCaptureTime } from '../lib/discover-inbox-helpers';
import { formatFollowers, formatGradeLabel, formatShortChain, gradeBadgeClass } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { isItemResurfaced, resolveEffectiveInboxStatus } from '../lib/inbox-v22-helpers';
import type { InboxAction, InboxMode, ProjectSummary } from '../types/api';
import { Avatar } from './Avatar';
import { InboxRowActions } from './InboxRowActions';

interface HeavyweightProjectRowProps {
  item: ProjectSummary;
  inboxMode?: InboxMode;
  selected: boolean;
  isPro?: boolean;
  onSelect: () => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  onOpenUpgrade?: () => void;
}

const PLAY_CATEGORY_FALLBACK: Record<string, string> = {
  deposit_points: '预存款 / 积分',
  testnet: '激励测试网',
  role_quest: 'Discord / 任务',
  waitlist: 'Waitlist 候补',
};

export function HeavyweightProjectRow({
  item,
  inboxMode = 'pending',
  selected,
  isPro = true,
  onSelect,
  onToggleTrack,
  onInboxAction,
  onOpenUpgrade,
}: HeavyweightProjectRowProps) {
  const { lang, pick, bilingual } = useI18n();
  const isTracked = Boolean(
    item.user_state?.is_tracked ||
      (item.user_state?.action_status && ['joined', 'claimable', 'claimed'].includes(item.user_state.action_status)),
  );
  const resurfaced = isItemResurfaced(item);
  const effectiveStatus = resolveEffectiveInboxStatus(item);
  const isSeenMuted = !item.locked && !selected && (effectiveStatus === 'seen' || effectiveStatus === 'muted');
  const score = Math.round(item.evergreen_score ?? item.signal_score ?? 0);
  const smartCount = item.smart_circle?.total_count ?? 0;
  const captureTimeLabel = !item.locked ? formatRelativeCaptureTime(item.first_discovered_at, lang) : '';
  const fundingLabel =
    item.funding_label_zh ||
    (item.funding_amount_usd && item.funding_amount_usd >= 1_000_000
      ? `$${(item.funding_amount_usd / 1_000_000).toFixed(item.funding_amount_usd % 1_000_000 === 0 ? 0 : 1)}M 融资`
      : item.vc_badge_zh || '');
  const entryPlayLabel =
    item.entry_play_tag_zh || (item.play_category ? PLAY_CATEGORY_FALLBACK[item.play_category] || '' : '');
  const chainLabel = formatShortChain(item.chain);
  const oneLiner = bilingual(item.one_liner_zh, item.one_liner_en);
  const investors = (item.lead_investors || []).filter((inv) => inv && !fundingLabel.includes(inv)).slice(0, 2);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`heavyweight-row-${item.handle || item.id}`}
      data-selected={selected ? 'true' : 'false'}
      onMouseEnter={() => { if (!item.locked && item.handle) prefetchProjectDetail(item.handle, lang); }}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group cursor-pointer border-b border-[var(--border-soft)] border-l-[2.5px] px-3.5 sm:px-4 py-3 ar-ease focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--brand)] ${
        selected
          ? 'border-l-[var(--selected-rail)] bg-[var(--selected)]'
          : 'border-l-transparent bg-[var(--surface)] hover:bg-[var(--hover)]'
      }`}
    >
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-2 lg:gap-2">
        {/* Column 1: Identity + Typographic Funding/VC + Play Tag + 1-Line Summary */}
        <div className="flex items-start gap-2.5 sm:gap-3 flex-1 min-w-0">
          <div className={isSeenMuted ? 'opacity-75 group-hover:opacity-100 transition-opacity' : ''}>
            <Avatar src={item.avatar_url} handle={item.locked ? null : item.handle} name={item.display_name} size={36} locked={item.locked} className="mt-0.5" />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              {!item.locked && effectiveStatus === 'unread' && (
                <span
                  data-testid="row-unread-dot"
                  aria-label={pick('未读', 'Unread')}
                  className="h-1.5 w-1.5 rounded-full bg-[var(--brand)] shrink-0 ring-2 ring-[var(--brand-soft)]"
                />
              )}
              <span className={`ar-heading text-[13.5px] tracking-[-0.01em] shrink-0 max-w-[175px] sm:max-w-[225px] truncate ${isSeenMuted ? 'font-medium text-[var(--muted)]' : 'font-semibold text-[var(--ink)]'}`}>
                {item.locked ? pick('Pro 抢先看项目', 'Pro Early-Access') : item.display_name}
              </span>

              {!item.locked && resurfaced && (
                <span
                  data-testid="row-resurfaced-badge"
                  title={item.material_update_reason_zh || pick('检测到重大新动态', 'Material update')}
                  className="shrink-0 inline-flex items-center gap-0.5 rounded-md border border-[var(--amber-border)] bg-[var(--amber-soft)] px-1.5 py-0 text-[10.5px] font-semibold text-[var(--amber-ink)] whitespace-nowrap"
                >
                  <span aria-hidden="true">✨</span>
                  <span>{pick('有新动态', 'Updated')}</span>
                </span>
              )}

              {captureTimeLabel && (
                <span data-testid="row-capture-time" className="shrink-0 text-[10.5px] mono-num text-[var(--muted-2)] whitespace-nowrap">
                  {captureTimeLabel}
                </span>
              )}

              <span className={`shrink-0 rounded border px-1.5 py-0 text-2xs font-semibold mono-num ${gradeBadgeClass(item.grade)}`}>
                {formatGradeLabel(item.grade, lang)}
              </span>

              {!item.locked && fundingLabel && (
                <span
                  data-testid="heavyweight-funding-badge"
                  className="shrink-0 text-xs font-semibold mono-num text-[var(--ink)]"
                >
                  · {fundingLabel}
                </span>
              )}

              {!item.locked && investors.length > 0 && (
                <span className="shrink min-w-0 truncate text-2xs text-[var(--muted)]">
                  · {investors.join(' / ')}
                </span>
              )}

              {!item.locked && entryPlayLabel && (
                <span
                  data-testid="heavyweight-play-pill"
                  className="shrink-0 rounded border border-[var(--border)] bg-[var(--surface-sub)] px-1.5 py-0 text-2xs font-medium text-[var(--ink-2)] whitespace-nowrap"
                >
                  {entryPlayLabel}
                </span>
              )}

              {!item.locked && (item.pulse_locked_for_free || (!isPro && item.stage_pulse_active)) ? (
                <button
                  type="button"
                  data-testid="heavyweight-pulse-lock"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenUpgrade?.();
                  }}
                  className="shrink-0 inline-flex items-center gap-1 rounded border border-[var(--amber-border)] bg-[var(--amber-soft)] px-1.5 py-0 text-2xs font-semibold text-[var(--amber-ink)] hover:opacity-90 whitespace-nowrap ar-ease"
                >
                  <Lock size={10} />
                  <span>{pick('新阶段 · Pro 解锁', 'New Stage · Pro')}</span>
                </button>
              ) : !item.locked && item.stage_pulse_active ? (
                <span className="shrink-0 inline-flex items-center gap-1 text-2xs font-semibold text-[var(--amber-ink)] whitespace-nowrap">
                  <span className="ar-dot bg-[var(--amber)]" />
                  <span>{pick('新阶段', 'Pulse')}</span>
                </span>
              ) : null}
            </div>

            {!item.locked && resurfaced && item.material_update_reason_zh && (
              <div
                data-testid="row-material-update-reason"
                title={item.material_update_reason_zh}
                className="mt-0.5 text-[11.5px] font-medium text-[var(--amber-ink)] leading-snug line-clamp-2 break-words"
              >
                ✨ {item.material_update_reason_zh}
              </div>
            )}

            <div className="mt-1 text-xs text-[var(--muted)] leading-snug line-clamp-2 sm:truncate">
              {item.locked ? (
                <span className="inline-flex items-center gap-1 text-[var(--amber-ink)]">
                  <Lock size={11} />
                  <span>{pick('Pro 抢先看窗口内，升级可查看完整详情', 'Pro early-access window')}</span>
                </span>
              ) : (
                oneLiner || pick('高融资未发币早期项目，持续跟进中。', 'Funded Pre-TGE project.')
              )}
            </div>
          </div>
        </div>

        {/* Column 2: Aligned Chain + Score/Resonance + Inbox/Track Actions */}
        <div className={`flex items-center justify-between lg:justify-end gap-2 shrink-0 pl-[46px] sm:pl-[48px] lg:pl-0 ${isSeenMuted ? 'opacity-80 group-hover:opacity-100 transition-opacity' : ''}`}>
          <div className="xl:w-[84px] text-left lg:text-right text-2xs text-[var(--muted)] truncate">
            {!item.locked && chainLabel && chainLabel !== '待公布' ? chainLabel : '—'}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <div className="w-[74px] sm:w-[68px] shrink-0 text-right leading-tight mono-num tabular-nums">
              <div className={`text-[12.5px] font-semibold ${isSeenMuted ? 'text-[var(--ink-2)]' : 'text-[var(--ink)]'}`}>
                <span className="text-[10.5px] font-normal text-[var(--muted)] mr-0.5">
                  {item.evergreen_score != null ? pick('实力', 'Evg') : pick('共振', 'Res')}
                </span>
                {score}
              </div>
              <div className="text-[11px] text-[var(--muted)] mt-0.5">
                {smartCount > 0
                  ? pick(`${smartCount} 聪明钱`, `${smartCount} smart`)
                  : item.followers_now != null && item.followers_now > 0
                    ? formatFollowers(item.followers_now)
                    : '—'}
              </div>
            </div>

            <div className="w-[116px] shrink-0 flex items-center justify-end">
              <InboxRowActions
                item={item}
                inboxMode={inboxMode}
                isTracked={isTracked}
                onToggleTrack={onToggleTrack}
                onInboxAction={onInboxAction}
                trackTestIdPrefix="heavyweight-track"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
