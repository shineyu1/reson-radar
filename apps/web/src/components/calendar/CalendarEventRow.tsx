import { ArrowUpRight, Clock, Lock } from 'lucide-react';
import { Avatar } from '../Avatar';
import { LiveCountdown } from '../LiveCountdown';
import { Badge } from '../ui';
import { prefetchProjectDetail } from '../../lib/api';
import { formatHumanCountdown } from '../../lib/calendar-ics';
import { formatGradeLabel, formatLocalDateTime, formatShortChain, safeExternalUrl } from '../../lib/format';
import { useI18n } from '../../lib/i18n';
import type { MilestoneItem } from '../../types/api';

interface CalendarEventRowProps {
  item: MilestoneItem;
  isPro: boolean;
  isTracked: boolean;
  isSelected?: boolean;
  urgent?: boolean;
  muted?: boolean;
  onSelectEvent: (item: MilestoneItem) => void;
  onToggleTrack: (handle: string) => void;
  onOpenUpgrade: () => void;
}

export function CalendarEventRow({
  item: m,
  isPro,
  isTracked,
  isSelected = false,
  urgent = false,
  muted = false,
  onSelectEvent,
  onToggleTrack,
  onOpenUpgrade,
}: CalendarEventRowProps) {
  const { lang, pick, bilingual } = useI18n();
  const displayName = m.locked
    ? pick('Pro 抢先看项目', 'Pro Early-Access Project')
    : m.project_name || (m.handle ? `@${m.handle}` : 'Project');

  const nowMs = Date.now();
  const startMs = m.starts_at ? Date.parse(m.starts_at) : NaN;
  const endMs = m.ends_at ? Date.parse(m.ends_at) : NaN;
  const isOngoingWindow = Number.isFinite(startMs) && startMs <= nowMs && Number.isFinite(endMs) && endMs > nowMs;

  const countdownTarget = isOngoingWindow ? m.ends_at : m.effective_at || m.starts_at || m.ends_at;
  const targetMs = countdownTarget ? Date.parse(countdownTarget) : NaN;
  const remMs = Number.isFinite(targetMs) ? targetMs - nowMs : -1;
  const showCountdown = !muted && Number.isFinite(targetMs) && (urgent || (remMs > 0 && remMs <= 14 * 86_400_000));
  const isUrgentCountdown = urgent || (remMs > 0 && remMs <= 48 * 3_600_000);

  const entryUrl = !m.locked && m.source_url && /^https?:\/\//i.test(m.source_url) ? safeExternalUrl(m.source_url) : null;
  const actionLabel = bilingual(m.action_label_zh, m.action_label_en);

  const hasTrueReschedule = Boolean(m.previous_starts_at && m.previous_starts_at !== m.starts_at);
  const startLabel = !(m.starts_at || m.effective_at) && (m.status === 'ongoing' || m.status === 'live')
    ? pick('持续开放中', 'Open Now')
    : formatLocalDateTime(m.starts_at || m.effective_at, lang);
  const endLabel = m.ends_at ? formatLocalDateTime(m.ends_at, lang) : '';

  const gradeUpper = String(m.grade || '').toUpperCase();
  const gradeTone = gradeUpper === 'S' ? 'success' : gradeUpper === 'REJECT' ? 'danger' : 'neutral';

  const handleRowClick = () => {
    if (m.locked) onOpenUpgrade();
    else onSelectEvent(m);
  };

  return (
    <div
      data-testid={`calendar-item-${m.id}`}
      data-selected={isSelected ? 'true' : 'false'}
      aria-selected={isSelected}
      onMouseEnter={() => { if (!m.locked && m.handle) prefetchProjectDetail(m.handle, lang); }}
      onClick={handleRowClick}
      className={`group border-l-[3px] px-3.5 sm:px-4 py-3 flex flex-col sm:flex-row xl:flex-col 2xl:flex-row sm:items-center xl:items-stretch 2xl:items-center justify-between gap-2.5 ar-ease ${
        isSelected
          ? 'border-l-[var(--selected-rail)] bg-[var(--selected)] ring-1 ring-inset ring-[var(--selected-border)]'
          : urgent
            ? 'border-l-[var(--rose)]/70 hover:bg-[var(--hover)]'
            : isTracked
              ? 'border-l-[var(--brand-border)] hover:bg-[var(--hover)]'
              : 'border-l-transparent hover:bg-[var(--hover)]'
      } ${m.handle || m.locked ? 'cursor-pointer' : ''} ${muted ? 'opacity-65' : ''}`}
    >
      <div className="flex items-start gap-3 min-w-0 flex-1">
        <Avatar src={m.avatar_url} handle={m.locked ? null : m.handle} name={displayName} size={34} locked={m.locked} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1 space-y-1">
          {/* Row 1: Identity + Grade + Action Category Pill */}
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className={`text-[13.5px] font-semibold tracking-[-0.01em] truncate max-w-[200px] sm:max-w-[240px] ${isSelected ? 'text-[var(--brand)]' : 'text-[var(--ink)]'}`}>
              {displayName}
            </span>
            {m.grade && (
              <Badge tone={gradeTone} className="mono-num font-semibold">
                {formatGradeLabel(m.grade, lang)}
              </Badge>
            )}
            {actionLabel && (
              <Badge tone="brand">{actionLabel}</Badge>
            )}
            {isUrgentCountdown && !muted && (
              <Badge tone="danger" dot>{pick('48h急件', '48h Urgent')}</Badge>
            )}
            {(m.status === 'ongoing' || m.status === 'live' || isOngoingWindow) && !muted && (
              <Badge tone="success" dot>{pick('进行中', 'Live')}</Badge>
            )}
          </div>

          {/* Row 2: Concrete Stage Action Headline */}
          <div className="text-[12.5px] font-medium text-[var(--ink-2)] leading-snug break-words">
            {bilingual(m.stage_name_zh, m.stage_name_en)}
          </div>

          {/* Row 3: Time Anchor + Chain + Reschedule Diff */}
          <div className="flex items-center gap-2 flex-wrap text-[11.5px] mono-num text-[var(--muted)]">
            <span className="inline-flex items-center gap-1">
              <Clock size={11} className="opacity-70 shrink-0" />
              {hasTrueReschedule && (
                <span data-testid="reschedule-strikethrough" className="line-through text-[var(--rose)] mr-1" title={pick('原定时间', 'Original time')}>
                  {formatLocalDateTime(m.previous_starts_at!, lang)}
                </span>
              )}
              {isOngoingWindow && endLabel ? (
                <span>{endLabel} {pick('截止', 'Ends')}</span>
              ) : (
                <>
                  <span className={hasTrueReschedule ? 'font-semibold text-[var(--ink)]' : ''}>{startLabel}</span>
                  {endLabel && endLabel !== startLabel && <span>→ {endLabel}</span>}
                </>
              )}
            </span>
            {m.chain && <span>· {formatShortChain(m.chain)}</span>}
            {(m.reschedule_note_zh || m.reschedule_note_en) && (
              <Badge tone="warning">{bilingual(m.reschedule_note_zh, m.reschedule_note_en)}</Badge>
            )}
          </div>
        </div>
      </div>

      {/* Right / Action Cluster: Live Countdown + Direct Actions */}
      <div className="shrink-0 flex items-center gap-1.5 flex-wrap sm:flex-nowrap pl-[46px] sm:pl-0 xl:pl-[46px] 2xl:pl-0">
        {showCountdown && countdownTarget && (
          <div
            className={`px-2 py-1 rounded-lg text-[11.5px] font-semibold mono-num whitespace-nowrap ${
              isUrgentCountdown
                ? 'bg-[var(--rose-soft)] text-[var(--rose)] border border-[var(--rose-border)]'
                : 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border border-[var(--amber-border)]'
            }`}
          >
            <LiveCountdown target={countdownTarget} render={(_, rem) => formatHumanCountdown(rem, lang)} />
          </div>
        )}

        {entryUrl && (
          <a
            href={entryUrl}
            target="_blank"
            rel="noopener noreferrer"
            onClick={(e) => e.stopPropagation()}
            className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink)] inline-flex items-center gap-1 whitespace-nowrap ar-ease active:scale-[0.98]"
          >
            <span>{pick('去参与', 'Join')}</span>
            <ArrowUpRight size={11.5} />
          </a>
        )}

        {!m.locked && m.handle ? (
          <button
            type="button"
            data-testid={`calendar-track-${m.handle}`}
            aria-pressed={isTracked}
            title={isTracked ? pick('点击取消追踪', 'Click to untrack') : pick('点击追踪', 'Click to track')}
            onClick={(e) => { e.stopPropagation(); onToggleTrack(m.handle!); }}
            className={`h-7 px-2.5 rounded-lg text-[11.5px] inline-flex items-center justify-center gap-1 whitespace-nowrap select-none ar-ease active:scale-[0.98] ${
              isTracked
                ? 'bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] font-semibold'
                : 'border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] font-medium hover:text-[var(--ink)] hover:bg-[var(--hover)]'
            }`}
          >
            {!isPro && !isTracked && <Lock size={10} />}
            <span>{isTracked ? pick('已追踪', 'Tracked') : pick('追踪', 'Track')}</span>
          </button>
        ) : m.locked ? (
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); onOpenUpgrade(); }}
            className="h-7 px-2.5 rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[11.5px] font-medium text-[var(--amber-ink)] inline-flex items-center justify-center gap-1"
          >
            <Lock size={10} />
            <span>Pro</span>
          </button>
        ) : null}
      </div>
    </div>
  );
}
