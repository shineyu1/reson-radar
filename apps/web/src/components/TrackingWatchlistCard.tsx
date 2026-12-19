import { StickyNote } from 'lucide-react';
import { prefetchProjectDetail } from '../lib/api';
import { formatHumanCountdown } from '../lib/calendar-ics';
import {
  formatGradeLabel,
  formatRelativeTime,
  formatShortChain,
  gradeBadgeClass,
} from '../lib/format';
import { useI18n } from '../lib/i18n';
import { isProjectTrulyInactive, resolveMonitoringStatePresentation } from '../lib/inspector-overview-helpers';
import type { ProjectSummary } from '../types/api';
import { Avatar } from './Avatar';
import { LiveCountdown } from './LiveCountdown';

interface TrackingWatchlistCardProps {
  item: ProjectSummary;
  selected: boolean;
  allReadAt?: number;
  onSelect: () => void;
  onUntrack: (item: ProjectSummary) => void;
}

export function isFreshSignal24h(iso?: string | null): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) && Date.now() - ms < 24 * 3600_000;
}

function cleanSignalSnippet(raw: string, displayName: string, handle: string): string {
  let s = String(raw || '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/^(?:[🚀⏰🔔🔥🟡⚡🟢⚠️🚨📌✨🎯💡]+\s*)+/gu, '')
    .replace(/^你追踪的\s*[^：:\n]+[：:]\s*/u, '')
    .replace(/^解锁新阶段[：:]\s*/u, '')
    .trim();
  if (handle) {
    const escapedH = handle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^@${escapedH}\\s*[·:：-]\\s*`, 'i'), '');
  }
  if (displayName) {
    const escapedN = displayName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^${escapedN}\\s*(?:\\([^)]*\\))?\\s*[·:：-]\\s*`, 'i'), '');
  }
  return s.trim();
}

export function TrackingWatchlistCard({
  item,
  selected,
  allReadAt = 0,
  onSelect,
  onUntrack,
}: TrackingWatchlistCardProps) {
  const { lang, pick, bilingual } = useI18n();
  const chainLabel = formatShortChain(item.chain);
  const sig = item.latest_signal;
  const sigMs = sig?.occurred_at ? Date.parse(sig.occurred_at) : NaN;
  const viewedMs = item.user_state?.last_viewed_at ? Date.parse(item.user_state.last_viewed_at) : 0;
  const readWatermark = Math.max(allReadAt, Number.isFinite(viewedMs) ? viewedMs : 0);
  const freshSig = isFreshSignal24h(sig?.occurred_at) && !(Number.isFinite(sigMs) && readWatermark >= sigMs);

  const trulyInactive = isProjectTrulyInactive(item);
  const monitoringPres = resolveMonitoringStatePresentation(item, null, lang, pick);
  const isFilteredArchive = monitoringPres?.mode === 'archived_filtered';
  const heatMeta = trulyInactive || item.heat_status === 'cooling'
    ? { label: pick('降温', 'Cool'), cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)]' }
    : item.heat_status === 'heating'
      ? { label: pick('升温', 'Hot'), cls: 'bg-[var(--green-soft)] text-[var(--green)]' }
      : { label: pick('平稳', 'Steady'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };

  const rawSigText = sig
    ? bilingual(sig.summary_zh, sig.summary_en) || bilingual(sig.title_zh, sig.title_en)
    : '';
  const cleanSigText = rawSigText ? cleanSignalSnippet(rawSigText, item.display_name || '', item.handle || '') : '';

  const rawMs = item.next_milestone && item.next_milestone.status !== 'ended' ? item.next_milestone : null;
  const endMs = rawMs?.ends_at ? Date.parse(rawMs.ends_at) : NaN;
  const ms = rawMs && !(Number.isFinite(endMs) && endMs < Date.now()) ? rawMs : null;
  const countdownTarget =
    ms?.starts_at && Date.parse(ms.starts_at) > Date.now()
      ? ms.starts_at
      : ms?.ends_at && Date.parse(ms.ends_at) > Date.now()
        ? ms.ends_at
        : null;
  const msUrgent48h = Boolean(
    countdownTarget && Date.parse(countdownTarget) - Date.now() <= 48 * 3_600_000,
  );

  const hasAlert = Boolean(
    item.user_state?.has_rule_change_alert ||
      item.user_state?.has_security_alert ||
      item.security_alert?.active ||
      item.domain_verification?.status === 'changed_alert',
  );
  const savedNote = (item.user_state?.user_note || '').trim();

  return (
    <div
      role="button"
      tabIndex={0}
      data-testid={`tracking-card-${item.handle}`}
      data-selected={selected ? 'true' : 'false'}
      onMouseEnter={() => { if (item.handle) prefetchProjectDetail(item.handle, lang); }}
      onClick={onSelect}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          onSelect();
        }
      }}
      className={`group border-b border-[var(--border-soft)] border-l-[2.5px] px-3.5 py-3 cursor-pointer ar-ease ${
        selected
          ? 'border-l-[var(--selected-rail)] bg-[var(--selected)]'
          : 'border-l-transparent bg-[var(--surface)] hover:bg-[var(--hover)]'
      }`}
    >
      <div className="flex items-start gap-2.5">
        <Avatar src={item.avatar_url} handle={item.handle} name={item.display_name} size={32} />
        <div className="min-w-0 flex-1 space-y-1">
          {/* Line 1: Clean Non-Overlapping Name + Grade + Chain | Heat Status + Untrack */}
          <div className="flex items-center justify-between gap-2 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
              <span className="ar-heading min-w-0 truncate font-semibold text-sm text-[var(--ink)]">
                {item.display_name}
              </span>
              <span className={`shrink-0 rounded border px-1.5 py-0 text-2xs font-semibold mono-num ${gradeBadgeClass(item.grade)}`}>
                {formatGradeLabel(item.grade, lang)}
              </span>
              {chainLabel && chainLabel !== '待公布' && (
                <span className="shrink-0 text-2xs text-[var(--muted)] whitespace-nowrap">
                  · {chainLabel}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <span className={`rounded px-1.5 py-0.5 text-[10.5px] leading-none font-medium whitespace-nowrap ${heatMeta.cls}`}>
                {heatMeta.label}
              </span>
              <button
                type="button"
                data-testid={`untrack-${item.handle}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onUntrack(item);
                }}
                className="shrink-0 h-6 px-2 rounded border border-[var(--border)] bg-[var(--bg)] hover:border-[var(--rose-border)] hover:bg-[var(--rose-soft)] hover:text-[var(--rose)] text-2xs font-medium text-[var(--muted)] whitespace-nowrap ar-ease"
              >
                {pick('取消追踪', 'Untrack')}
              </button>
            </div>
          </div>

          {/* Line 2: 1-Line Latest Update + Status Dot Countdowns */}
          <div className="flex items-center justify-between gap-2 text-xs min-w-0">
            <div className="flex items-center gap-1.5 min-w-0 flex-1">
              {freshSig && <span className="ar-dot bg-[var(--brand)] shrink-0" />}
              {cleanSigText ? (
                <span className="text-[var(--ink-2)] truncate">{cleanSigText}</span>
              ) : (
                <span className="text-[var(--muted)] truncate">{pick('近期暂无新动态', 'No recent updates')}</span>
              )}
              {sig?.occurred_at && (
                <span className="text-2xs text-[var(--muted)] mono-num shrink-0">
                  · {formatRelativeTime(sig.occurred_at, lang)}
                </span>
              )}
            </div>

            {(trulyInactive || isFilteredArchive || hasAlert || ms) && (
              <div className="flex items-center gap-1.5 shrink-0 justify-end text-2xs mono-num">
                {trulyInactive && (
                  <span
                    data-testid={`zombie-warning-${item.handle}`}
                    title={monitoringPres?.subHint || monitoringPres?.hint}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0 font-medium whitespace-nowrap ${
                      monitoringPres?.badgeCls || 'border border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                    }`}
                  >
                    {monitoringPres && <span className={`ar-dot ${monitoringPres.dotCls}`} />}
                    <span>{monitoringPres?.shortLabel || pick('长期未更新', 'Inactive')}</span>
                  </span>
                )}
                {isFilteredArchive && monitoringPres && (
                  <span
                    data-testid={`filtered-archive-badge-${item.handle}`}
                    title={monitoringPres.hint}
                    className={`inline-flex items-center gap-1 rounded px-1.5 py-0 font-medium whitespace-nowrap ${monitoringPres.badgeCls}`}
                  >
                    <span className={`ar-dot ${monitoringPres.dotCls}`} />
                    <span>{monitoringPres.shortLabel}</span>
                  </span>
                )}
                {hasAlert && (
                  <span
                    data-testid={`rule-security-dot-${item.handle}`}
                    className="inline-flex items-center gap-1 rounded border border-[var(--rose-border)] bg-[var(--rose-soft)] px-1.5 py-0 font-medium text-[var(--rose)] whitespace-nowrap"
                  >
                    <span className="ar-dot bg-[var(--rose)]" />
                    <span>{pick('风险', 'Alert')}</span>
                  </span>
                )}
                {ms && !trulyInactive && (
                  <span className="inline-flex items-center gap-1 text-[var(--ink-2)] whitespace-nowrap">
                    <span className={`ar-dot ${msUrgent48h ? 'bg-[var(--rose)]' : 'bg-[var(--amber)]'}`} />
                    <span className="max-w-[82px] truncate">{bilingual(ms.stage_name_zh, ms.stage_name_en)}</span>
                    {countdownTarget && (
                      <span className={msUrgent48h ? 'text-[var(--rose)] font-semibold' : 'text-[var(--amber-ink)]'}>
                        <LiveCountdown target={countdownTarget} render={(_, rem) => formatHumanCountdown(rem, lang)} />
                      </span>
                    )}
                  </span>
                )}
              </div>
            )}
          </div>

          {savedNote && (
            <div className="flex items-center gap-1 min-w-0 text-2xs text-[var(--muted)]" title={savedNote}>
              <StickyNote size={10} className="shrink-0 opacity-70" />
              <span className="truncate">{savedNote}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
