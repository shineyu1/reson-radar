import { Lock, Radio } from 'lucide-react';
import {
  formatRelativeCaptureTime,
  resolveProjectInboxVisualState,
} from '../lib/discover-inbox-helpers';
import { formatShortChain } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { isItemResurfaced, resolveEffectiveInboxStatus } from '../lib/inbox-v22-helpers';
import type {
  DiscoverPoolMode,
  DiscoverQuery,
  InboxAction,
  InboxMode,
  ProjectSummary,
} from '../types/api';
import { Avatar } from './Avatar';
import { InboxRowActions } from './InboxRowActions';
import { LiveCountdown } from './LiveCountdown';

interface ProjectRowProps {
  item: ProjectSummary;
  poolMode?: DiscoverPoolMode;
  subtab?: DiscoverQuery['subtab'];
  inboxMode?: InboxMode;
  selected: boolean;
  viewed?: boolean;
  onPrefetch?: () => void;
  onSelect: () => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  onToggleSkip?: (item: ProjectSummary) => void;
}

const BANNED_UI_EMOJI_RE = /[\u{1F525}\u{1F331}\u{2705}\u{26A0}\u{FE0F}\u{1F6AB}\u{1F4C5}\u{1F514}\u{1F440}]/gu;

function cleanLine(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(BANNED_UI_EMOJI_RE, '')
    .replace(/^(?:\[[^\]]{1,28}\]|【[^】]{1,28}】)\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export function OpportunityKindTag({ kind }: { kind: ProjectSummary['opportunity_kind'] }) {
  const { t } = useI18n();
  const cls =
    kind === 'fast_alert'
      ? 'bg-[var(--rose-soft)] text-[var(--rose)]'
      : kind === 'old_protocol_play'
        ? 'bg-[var(--surface-sub)] text-[var(--ink-2)]'
        : 'bg-[var(--surface-sub)] text-[var(--muted)]';
  const label =
    kind === 'fast_alert'
      ? t('ws.kindFastAlert')
      : kind === 'old_protocol_play'
        ? t('ws.kindOldPlay')
        : t('ws.kindNew');
  return <span className={`inline-flex items-center rounded-md px-1.5 py-0 text-[11px] font-medium whitespace-nowrap ${cls}`}>{label}</span>;
}

export function ProjectRow({
  item,
  inboxMode = 'pending',
  selected,
  viewed = false,
  onPrefetch,
  onSelect,
  onToggleTrack,
  onInboxAction,
}: ProjectRowProps) {
  const { lang, pick, bilingual } = useI18n();
  const isTracked = Boolean(item.user_state?.is_tracked);
  const inboxState = resolveProjectInboxVisualState(item, viewed);
  const effectiveInboxStatus = resolveEffectiveInboxStatus(item);
  const resurfaced = isItemResurfaced(item);
  const isSeenMuted = !item.locked && !selected && (effectiveInboxStatus === 'seen' || effectiveInboxStatus === 'muted');

  const specificChainTags = (item.chain_tags || []).filter((t) => t.slug !== 'multichain' && t.slug !== 'chain_agnostic');
  const chainLabel =
    specificChainTags.length >= 2
      ? specificChainTags.slice(0, 2).map((t) => t.name).join(' · ')
      : formatShortChain(item.chain);
  const captureTimeLabel = !item.locked
    ? formatRelativeCaptureTime(item.first_observed_at || item.first_discovered_at, lang)
    : '';

  const oneLiner = cleanLine(
    item.active_campaign?.title_zh
      ? `${item.active_campaign.title_zh}${item.one_liner_zh ? ` · ${item.one_liner_zh}` : ''}`
      : bilingual(item.one_liner_zh, item.one_liner_en),
  );

  const signalCount =
    typeof item.independent_signal_count === 'number'
      ? item.independent_signal_count
      : item.smart_circle?.total_count ?? 0;
  const discoveryChannelLabel =
    signalCount === 0 && typeof item.discovery_channel_label_zh === 'string'
      ? item.discovery_channel_label_zh.trim()
      : '';

  const riskBadges = !item.locked && Array.isArray(item.risk_badges) ? item.risk_badges.slice(0, 2) : [];
  const showFundingCampaignBadge =
    !item.locked && Boolean(item.active_campaign?.has_funding_badge || (item.active_campaign && item.has_funding_badge));
  const showFundingOnlyBadge = !item.locked && !showFundingCampaignBadge && Boolean(item.has_funding_badge);

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`project-row-${item.handle || item.id}`}
      data-selected={selected ? 'true' : 'false'}
      data-inbox-state={inboxState}
      onMouseEnter={onPrefetch}
      onFocus={onPrefetch}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group relative cursor-pointer border-b border-[var(--border-soft)] border-l-[2.5px] px-3.5 sm:px-4 py-2.5 transition-colors duration-150 focus:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-[var(--brand)] ${
        selected
          ? 'border-l-[var(--selected-rail)] bg-[var(--selected)]'
          : 'border-l-transparent bg-[var(--surface)] hover:bg-[var(--hover)]'
      }`}
    >
      <div className="flex items-start gap-2.5 sm:gap-3 min-w-0">
        <div className={isSeenMuted ? 'opacity-70 group-hover:opacity-100 transition-opacity' : ''}>
          <Avatar
            src={item.avatar_url}
            handle={item.locked ? null : item.handle}
            name={item.display_name}
            size={34}
            locked={item.locked}
            className="mt-0.5 shrink-0"
          />
        </div>

        <div className="flex-1 min-w-0 space-y-1">
          {/* Line 1: Identity + Chain + Time/Stage + Funding/Campaign + Restrained Risk Badges */}
          <div
            data-testid="project-row-line1"
            className="flex items-center gap-1.5 min-w-0 flex-wrap sm:flex-nowrap"
          >
            {!item.locked && inboxState === 'unread_new' && (
              <span
                data-testid="row-unread-dot"
                aria-label={pick('未读', 'Unread')}
                className="h-1.5 w-1.5 rounded-full bg-[var(--brand)] shrink-0 ring-2 ring-[var(--brand-soft)]"
              />
            )}

            <span
              className={`text-[13.5px] tracking-[-0.01em] truncate max-w-[170px] sm:max-w-[220px] ${
                isSeenMuted
                  ? 'font-medium text-[var(--muted)] group-hover:text-[var(--ink-2)]'
                  : 'font-semibold text-[var(--ink)]'
              }`}
            >
              {item.locked ? pick('Pro 抢先看项目', 'Pro Early-Access Project') : item.display_name}
            </span>

            {!item.locked && chainLabel && chainLabel !== '待公布' && (
              <span
                data-testid="row-chain-pill"
                className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium bg-[var(--surface-sub)] text-[var(--ink-2)] whitespace-nowrap"
              >
                {chainLabel}
              </span>
            )}

            {showFundingCampaignBadge && (
              <span
                data-testid="row-funding-campaign-badge"
                className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium bg-[var(--brand-soft)] text-[var(--brand)] whitespace-nowrap"
              >
                {pick('有融资背景 · 限时活动', 'Funded · Campaign')}
              </span>
            )}

            {showFundingOnlyBadge && (
              <span
                data-testid="row-funding-badge"
                className="shrink-0 rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium bg-[var(--surface-sub)] text-[var(--ink-2)] whitespace-nowrap"
              >
                {pick('有融资背景', 'Funded')}
              </span>
            )}

            {riskBadges.map((rb) => (
              <span
                key={rb.code}
                data-testid={`row-risk-badge-${rb.code}`}
                className={`shrink-0 rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium whitespace-nowrap ${
                  rb.tone === 'yellow'
                    ? 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border border-[var(--amber-border)]/70'
                    : 'bg-[var(--surface-sub)] text-[var(--muted)] border border-[var(--border-soft)]'
                }`}
              >
                {rb.label_zh}
              </span>
            ))}

            {!item.locked && resurfaced && (
              <span
                data-testid="row-resurfaced-badge"
                title={item.material_update_reason_zh || pick('检测到重大新动态', 'Material update detected')}
                className="shrink-0 rounded border border-[var(--amber-border)] bg-[var(--amber-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-semibold text-[var(--amber-ink)] whitespace-nowrap"
              >
                {pick('有新动态', 'Updated')}
              </span>
            )}

            {captureTimeLabel && (
              <span
                data-testid="row-capture-time"
                className="ml-auto hidden sm:inline shrink-0 text-[10.5px] mono-num text-[var(--muted-2)] whitespace-nowrap"
              >
                {captureTimeLabel}
              </span>
            )}
          </div>

          {!item.locked && resurfaced && item.material_update_reason_zh && (
            <div
              data-testid="row-material-update-reason"
              title={item.material_update_reason_zh}
              className="text-[11px] font-medium text-[var(--amber-ink)] leading-snug line-clamp-2 break-words"
            >
              {item.material_update_reason_zh}
            </div>
          )}

          {/* Line 2: One-line Gameplay + Right Deduplicated Independent Signal Count & Inbox Actions */}
          <div
            data-testid="project-row-line2"
            className="flex items-center justify-between gap-2 min-w-0"
          >
            <div
              className={`min-w-0 flex-1 text-[12.5px] leading-snug truncate ${
                isSeenMuted ? 'text-[var(--muted)]/80' : 'text-[var(--muted)]'
              }`}
              title={oneLiner}
            >
              {item.locked ? (
                <span className="inline-flex items-center gap-1 text-[12px] text-[var(--amber-ink)]">
                  <Lock size={11} strokeWidth={1.6} className="shrink-0" />
                  <span>{pick('Pro 抢先体验期内', 'Pro early-access window')}</span>
                  {item.unlocks_at && (
                    <span className="text-[var(--muted)] mono-num">
                      (<LiveCountdown target={item.unlocks_at} />)
                    </span>
                  )}
                </span>
              ) : (
                oneLiner || pick('玩法简介整理中…', 'Summary updating…')
              )}
            </div>

            <div className="shrink-0 flex items-center gap-2">
              {!item.locked && (
                discoveryChannelLabel ? (
                  <span
                    data-testid="row-discovery-channel-label"
                    title={pick('由官网或生态直录收录，暂无独立猎手信号记录', 'Indexed via official site or ecosystem registry')}
                    className="inline-flex items-center rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium bg-[var(--surface-sub)] text-[var(--muted)] border border-[var(--border-soft)] whitespace-nowrap"
                  >
                    {discoveryChannelLabel}
                  </span>
                ) : (
                  <span
                    data-testid="row-independent-signal-count"
                    title={
                      item.signal_breakdown_zh ||
                      pick('去重独立信号人数（同人关注+发帖只计 1 人，不含普通转发）', 'Deduplicated independent signal count')
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-medium mono-num text-[var(--ink-2)] whitespace-nowrap"
                  >
                    <Radio size={11} className="text-[var(--brand)] shrink-0" />
                    <span>{pick(`${signalCount} 独立信号`, `${signalCount} signals`)}</span>
                  </span>
                )
              )}

              <InboxRowActions
                item={item}
                inboxMode={inboxMode}
                isTracked={isTracked}
                onToggleTrack={onToggleTrack}
                onInboxAction={onInboxAction}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
