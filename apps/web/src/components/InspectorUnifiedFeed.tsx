import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUpRight, CalendarClock, ChevronDown, ChevronUp } from 'lucide-react';
import { formatHumanCountdown } from '../lib/calendar-ics';
import { formatLocalDateTime, formatRelativeTime, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import { buildUnifiedInspectorFeed, dedupeInspectorBioDiffs, partitionInspectorMilestones, resolveInspectorEmptyFeedGuide, type NormalizedMilestone, type UnifiedFeedRow } from '../lib/inspector-feed-helpers';
import { resolveBackingQuality } from '../lib/reson-v21-helpers';
import { sanitizeRawTweetText } from '../lib/signal-helpers';
import type { LangCode, ProjectBioDiffItem, ProjectDetail, ProjectSummary, SignalCertainty } from '../types/api';
import { InspectorDeepBackgroundCard } from './InspectorDeepBackgroundCard';
import { InspectorEmptyFeedGuideCard } from './InspectorEmptyFeedGuideCard';
import { InspectorGrowthLedger, UpcomingInferredBlock } from './InspectorGrowthLedger';
import { InspectorMemorySection } from './InspectorMemorySection';
import { InspectorSmartBackingSection } from './InspectorSmartBackingSection';
import { InspectorTeamSection } from './InspectorTeamSection';
import { LiveCountdown } from './LiveCountdown';

interface InspectorUnifiedFeedProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
  loading: boolean;
  loadError?: string | null;
  onRetryDetail?: () => void;
  isPro: boolean;
  isOwner?: boolean;
  jumpToDeepSignal?: number;
  onToggleTrack?: (item: ProjectSummary) => void | Promise<void>;
  onOpenAuth: () => void;
  onFocusHandle?: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

type TimelineItem =
  | { kind: 'bio_diff'; atMs: number; diff: ProjectBioDiffItem }
  | { kind: 'feed'; atMs: number; row: UnifiedFeedRow };

const BANNED_UI_EMOJI_RE = /[\u{1F525}\u{1F331}\u{2705}\u{26A0}\u{FE0F}\u{1F6AB}\u{1F4C5}\u{1F514}\u{1F440}]/gu;
function cleanFeedCopy(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(BANNED_UI_EMOJI_RE, '')
    .replace(/^(?:\[[^\]]{1,28}\]|【[^】]{1,28}】)\s*/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function resolveMilestoneDisplay(m: NormalizedMilestone, lang: LangCode, pick: (zh: string, en: string) => string, nowMs = Date.now()) {
  const isCond = m.milestone_kind === 'condition';
  const sMs = m.starts_at ? Date.parse(m.starts_at) : NaN;
  const eMs = m.ends_at ? Date.parse(m.ends_at) : NaN;
  const futureStart = !isCond && Number.isFinite(sMs) && sMs > nowMs;
  const started = Number.isFinite(sMs) && sMs <= nowMs;
  const futureEnd = !isCond && Number.isFinite(eMs) && eMs > nowMs;

  if (futureEnd && (!Number.isFinite(sMs) || started)) {
    const endFmt = formatLocalDateTime(m.ends_at, lang);
    return { statusText: pick('进行中', 'Ongoing'), countdownTarget: m.ends_at, rescheduledFromText: null, timeText: lang === 'en' ? `Ends ${endFmt}` : `${endFmt} 截止` };
  }
  if (futureStart) {
    const startFmt = formatLocalDateTime(m.starts_at, lang);
    const prevFmt = m.previous_starts_at && m.previous_starts_at !== m.starts_at ? formatLocalDateTime(m.previous_starts_at, lang) : null;
    return {
      statusText: pick('即将开启', 'Upcoming'), countdownTarget: m.starts_at,
      rescheduledFromText: prevFmt && prevFmt !== startFmt ? prevFmt : null,
      timeText: futureEnd ? `${startFmt} → ${formatLocalDateTime(m.ends_at, lang)}` : startFmt,
    };
  }
  if (started) return { statusText: pick('进行中', 'Ongoing'), countdownTarget: null, rescheduledFromText: null, timeText: `${formatLocalDateTime(m.starts_at, lang)} ${pick('起', 'onward')}` };
  return { statusText: m.status === 'upcoming' ? pick('即将开启', 'Upcoming') : pick('进行中', 'Ongoing'), countdownTarget: null, rescheduledFromText: null, timeText: m.time_label || pick('时间待公布', 'TBA') };
}

function humanizeFeedBadge(raw: string, pick: (zh: string, en: string) => string): string {
  const cleaned = cleanFeedCopy(raw).replace(/^已推送\s*[·•-]\s*/i, '').trim();
  if (!cleaned || cleaned === '已推送提醒' || cleaned === '圈层信号') return pick('动态提醒', 'Update');
  if (/节点预告/.test(cleaned)) return pick('活动预告', 'Preview');
  if (/节点日程/.test(cleaned)) return pick('时间提醒', 'Schedule');
  if (/节点改期/.test(cleaned)) return pick('时间变更', 'Rescheduled');
  if (/DDL\s*闹钟|截止提醒/i.test(cleaned)) return pick('截止提醒', 'Deadline');
  if (/安全熔断|安全预警/.test(cleaned)) return pick('风险提醒', 'Risk Alert');
  if (/追踪变动/.test(cleaned)) return pick('项目进展', 'Progress');
  if (/实时情报/.test(cleaned)) return pick('重点快讯', 'Alert');
  if (/每日清单/.test(cleaned)) return pick('每日汇总', 'Daily Digest');
  return cleaned;
}

function getMercuryCertaintyTag(certainty: SignalCertainty | undefined, fallbackBadge: string, pick: (zh: string, en: string) => string): { label: string; cls: string } {
  switch (certainty) {
    case 'security_alert':
      return { label: pick('风险提醒', 'Risk Alert'), cls: 'bg-[var(--rose-soft)] text-[var(--rose)]' };
    case 'confirmed_actionable':
      return { label: pick('官方进展', 'Official Progress'), cls: 'bg-[var(--green-soft)] text-[var(--green)]' };
    case 'uncertain_teaser':
      return { label: pick('常规动态', 'Routine'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };
    case 'routine_engagement':
      return { label: pick('常规动态', 'Routine'), cls: 'bg-[var(--surface-sub)] text-[var(--muted)]' };
    default:
      return { label: humanizeFeedBadge(fallbackBadge, pick), cls: 'bg-[var(--surface-sub)] text-[var(--ink-2)]' };
  }
}

export function InspectorUnifiedFeed({
  item, detail, loading, loadError = null, onRetryDetail, isPro, isOwner = false, jumpToDeepSignal, onToggleTrack, onOpenAuth, onFocusHandle, onToast,
}: InspectorUnifiedFeedProps) {
  const { lang, pick, bilingual } = useI18n();
  const [activeTab, setActiveTab] = useState<'feed' | 'ledger' | 'ended' | 'deep'>('feed');
  const [openRawMap, setOpenRawMap] = useState<Record<string, boolean>>({});
  const sectionRef = useRef<HTMLElement>(null);
  const cleanHandle = item.handle ? item.handle.replace(/^@+/, '') : '';

  useEffect(() => { setActiveTab('feed'); setOpenRawMap({}); }, [item.handle]);
  useEffect(() => {
    if (jumpToDeepSignal && jumpToDeepSignal > 0) {
      setActiveTab('deep');
      sectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [jumpToDeepSignal]);
  const handleSelectTab = (next: 'feed' | 'ledger' | 'ended' | 'deep') => {
    setActiveTab(next);
    const sec = sectionRef.current;
    const scroller = sec?.closest('[data-testid="inspector-scroll-body"]') as HTMLElement | null;
    if (!sec || !scroller) return;
    const pinTop = Math.max(0, Math.round(scroller.scrollTop + sec.getBoundingClientRect().top - scroller.getBoundingClientRect().top));
    if (scroller.scrollTop > pinTop) scroller.scrollTop = pinTop;
  };
  const { activeMilestones, endedMilestones } = useMemo(
    () => partitionInspectorMilestones(item, detail, bilingual),
    [item, detail, bilingual],
  );
  const feedRows = useMemo(
    () => buildUnifiedInspectorFeed(detail, bilingual, pick, item),
    [detail, bilingual, pick, item],
  );
  const mergedTimeline = useMemo<TimelineItem[]>(() => {
    const cleanDiffs = dedupeInspectorBioDiffs(detail?.bio_diffs || []);
    const diffs: TimelineItem[] = cleanDiffs.map((diff) => ({
      kind: 'bio_diff', atMs: Date.parse(diff.detected_at || '') || 0, diff,
    }));
    const feeds: TimelineItem[] = feedRows.map((row) => ({
      kind: 'feed', atMs: Date.parse(row.occurred_at || '') || 0, row,
    }));
    return [...diffs, ...feeds].sort((a, b) => b.atMs - a.atMs);
  }, [detail?.bio_diffs, feedRows]);
  const growthLedger = detail?.tracking_telemetry?.growth_ledger || [];
  const upcomingInferred = detail?.tracking_telemetry?.upcoming_inferred || [];
  const totalFeedCount = activeMilestones.length + upcomingInferred.length + mergedTimeline.length;
  const emptyFeedGuide = useMemo(
    () => resolveInspectorEmptyFeedGuide(item, detail, totalFeedCount, lang, pick),
    [item, detail, totalFeedCount, lang, pick],
  );
  const tabCls = (active: boolean) =>
    `h-10 px-0.5 border-b-2 text-[13px] inline-flex items-center gap-1.5 ar-ease whitespace-nowrap ${
      active
        ? 'border-[var(--brand)] text-[var(--ink)] font-semibold'
        : 'border-transparent text-[var(--muted)] hover:text-[var(--ink-2)] font-medium'
    }`;

  return (
    <section ref={sectionRef} data-testid="inspector-zone-signals" className="min-h-full bg-[var(--surface)] flex flex-col">
      <div data-testid="inspector-feed-tabs" className="sticky top-0 z-10 shrink-0 px-4 sm:px-6 border-b border-[var(--border-soft)] flex items-center gap-5 sm:gap-6 bg-[var(--surface)]/95 backdrop-blur-sm overflow-x-auto no-scrollbar">
        <button type="button" data-testid="inspector-tab-feed" onClick={() => handleSelectTab('feed')} className={tabCls(activeTab === 'feed')}>
          <span className="mono-num">{pick(`最新动态 (${totalFeedCount})`, `Updates (${totalFeedCount})`)}</span>
        </button>
        <button type="button" data-testid="inspector-tab-ledger" onClick={() => handleSelectTab('ledger')} className={tabCls(activeTab === 'ledger')}>
          <span className="mono-num">
            {pick('成长与变动', 'Growth & Changes')}
            {growthLedger.length > 0 ? ` (${growthLedger.length})` : ''}
          </span>
        </button>
        {endedMilestones.length > 0 && (
          <button type="button" data-testid="inspector-tab-ended" onClick={() => handleSelectTab('ended')} className={tabCls(activeTab === 'ended')}>
            <span className="mono-num">{pick(`历史节点 (${endedMilestones.length})`, `Past Stages (${endedMilestones.length})`)}</span>
          </button>
        )}
        <button type="button" data-testid="inspector-tab-deep" onClick={() => handleSelectTab('deep')} className={tabCls(activeTab === 'deep')}>
          <span>{pick('聪明钱与背景', 'Smart Accounts & Team')}</span>
        </button>
      </div>

      <div className="px-4 sm:px-6 py-4">
        {loading && !detail ? (
          <div className="py-12 text-center text-xs text-[var(--muted)]">{pick('正在加载最新动态…', 'Loading updates…')}</div>
        ) : loadError && !detail ? (
          <div data-testid="inspector-feed-error" className="py-10 text-center space-y-2.5">
            <div className="text-xs text-[var(--rose)]">{loadError}</div>
            {onRetryDetail && (
              <button type="button" data-testid="inspector-retry-btn" onClick={onRetryDetail} className="h-7 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink)]">
                {pick('重新加载动态', 'Retry')}
              </button>
            )}
          </div>
        ) : activeTab === 'feed' ? (
          <div>
            {activeMilestones.length > 0 && (
              <div className="space-y-2 pb-3.5 mb-1 border-b border-[var(--border-soft)]">
                {activeMilestones.map((m) => {
                  const entryUrl = safeExternalUrl(m.source_url);
                  const disp = resolveMilestoneDisplay(m, lang, pick);
                  return (
                    <div
                      key={`ms-${m.id}`}
                      data-testid={`campaign-milestone-${m.id}`}
                      className="rounded-xl bg-[var(--surface-sub)] border border-[var(--border-soft)] px-3.5 py-2.5 flex items-center justify-between gap-3 text-xs"
                    >
                      <div className="min-w-0 space-y-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--ink)]">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--amber)] shrink-0" />
                            <span>{cleanFeedCopy(m.stage_name)}</span>
                          </span>
                          <span className="rounded bg-[var(--surface)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-[var(--ink-2)]">
                            {disp.statusText}
                          </span>
                          {disp.countdownTarget && (
                            <LiveCountdown
                              target={disp.countdownTarget}
                              render={(_, rem) => formatHumanCountdown(rem, lang)}
                              className="text-[11px] font-semibold text-[var(--amber-ink)] mono-num"
                            />
                          )}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11.5px] text-[var(--muted)] mono-num pl-3">
                          <CalendarClock size={11.5} strokeWidth={1.6} className="shrink-0 opacity-70" />
                          {disp.rescheduledFromText && (
                            <>
                              <span className="line-through text-[var(--rose)] opacity-80">{disp.rescheduledFromText}</span>
                              <span>→</span>
                            </>
                          )}
                          <span>{disp.timeText}</span>
                        </div>
                      </div>
                      {entryUrl && (
                        <a
                          href={entryUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="shrink-0 h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink-2)] inline-flex items-center gap-0.5 whitespace-nowrap ar-ease active:scale-[0.98]"
                        >
                          <span>{pick('去参与', 'Join')}</span>
                          <ArrowUpRight size={11.5} strokeWidth={1.7} />
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <UpcomingInferredBlock items={upcomingInferred} />

            <div className="divide-y divide-[var(--border-soft)]">
              {mergedTimeline.map((entry) => {
                if (entry.kind === 'bio_diff') {
                  const d = entry.diff;
                  const isUrlField = /url|domain|link|website/i.test(d.field_name);
                  const summary = cleanFeedCopy(bilingual(d.summary_zh, d.summary_en));
                  return (
                    <div key={`bd-${d.id}`} data-testid="inspector-bio-diff-row" className="py-3.5 first:pt-1 last:pb-1 space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded-md bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--brand)]">
                          {isUrlField ? pick('官链变更', 'URL Diff') : pick('官推改简介', 'Bio Diff')}
                        </span>
                        <span className="text-[11.5px] text-[var(--muted)] mono-num">{formatRelativeTime(d.detected_at, lang)}</span>
                      </div>
                      {summary && <div className="text-[13px] font-medium text-[var(--ink)] leading-snug">{summary}</div>}
                      <div className="rounded-xl bg-[var(--surface-sub)] px-3.5 py-2.5 text-xs mono-num space-y-1">
                        {d.old_value && <div className="text-[var(--muted)] line-through break-words leading-relaxed">{d.old_value}</div>}
                        <div className="text-[var(--ink)] font-medium break-words leading-relaxed">
                          → {d.new_value || pick('（已清空）', '(cleared)')}
                        </div>
                      </div>
                    </div>
                  );
                }

                const row = entry.row;
                const isTrack = row.kind === 'tracking_change';
                const href = safeExternalUrl(row.evidence_url);
                const tagMeta = isTrack
                  ? { label: humanizeFeedBadge(row.badge, pick), cls: 'bg-[var(--brand-soft)] text-[var(--brand)]' }
                  : getMercuryCertaintyTag(row.certainty, row.badge, pick);
                const cleanTitle = cleanFeedCopy(row.title);
                const cleanSummary = cleanFeedCopy(row.summary);
                const showTitle = Boolean(cleanTitle && cleanTitle !== cleanSummary && !cleanSummary.startsWith(cleanTitle.slice(0, 14)));
                const cleanRaw = sanitizeRawTweetText(row.raw_text);
                const cleanParent = sanitizeRawTweetText(row.parent_context_text);
                const hasOriginal = Boolean(cleanRaw || cleanParent);
                const isRawOpen = Boolean(openRawMap[row.id]);

                return (
                  <div key={row.id} data-testid={`inspector-feed-${row.id}`} className="py-3.5 first:pt-1 last:pb-1 space-y-1.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className={`rounded-md px-2 py-0.5 text-[11px] font-medium whitespace-nowrap ${tagMeta.cls}`}>{tagMeta.label}</span>
                        {row.is_new && (
                          <span className="rounded-md bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] px-1.5 py-0.5 text-[10.5px] font-medium">
                            {pick('新', 'NEW')}
                          </span>
                        )}
                        <span className="text-[11.5px] text-[var(--muted)] mono-num">{formatRelativeTime(row.occurred_at, lang)}</span>
                      </div>
                      {href && (
                        <a href={href} target="_blank" rel="noopener noreferrer" className="shrink-0 inline-flex items-center gap-0.5 text-xs font-medium text-[var(--muted)] hover:text-[var(--brand)] ar-ease">
                          <span>{pick('原推文', 'Tweet')}</span>
                          <ArrowUpRight size={11} strokeWidth={1.6} />
                        </a>
                      )}
                    </div>

                    {showTitle && <div className="text-[13px] font-semibold text-[var(--ink)] leading-snug">{cleanTitle}</div>}
                    {cleanSummary && <div className="text-[13px] text-[var(--ink-2)] leading-[1.62]">{cleanSummary}</div>}

                    {hasOriginal && (
                      <div className="pt-0.5">
                        <button type="button" onClick={() => setOpenRawMap((prev) => ({ ...prev, [row.id]: !prev[row.id] }))} className="inline-flex items-center gap-1 text-xs font-medium text-[var(--muted)] hover:text-[var(--ink)] ar-ease">
                          <span>{isRawOpen ? pick('收起原推文', 'Hide tweet') : pick('查看原推文', 'View tweet')}</span>
                          {isRawOpen ? <ChevronUp size={12} strokeWidth={1.6} /> : <ChevronDown size={12} strokeWidth={1.6} />}
                        </button>
                        {isRawOpen && (
                          <div className="mt-2 rounded-xl bg-[var(--surface-sub)] px-3.5 py-2.5 space-y-1.5">
                            {cleanParent && (
                              <p className="m-0 text-xs text-[var(--muted)] whitespace-pre-wrap break-words leading-relaxed">
                                <span className="font-medium text-[var(--ink-2)]">{pick('上下文：', 'Context: ')}</span>
                                {cleanParent}
                              </p>
                            )}
                            {cleanRaw && <p className="m-0 text-xs text-[var(--ink-2)] whitespace-pre-wrap break-words leading-relaxed">{cleanRaw}</p>}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            {totalFeedCount === 0 &&
              (emptyFeedGuide && (onToggleTrack || !emptyFeedGuide.showTrackCta) ? (
                <InspectorEmptyFeedGuideCard
                  guide={emptyFeedGuide}
                  isPro={isPro}
                  onTrack={onToggleTrack ? () => onToggleTrack(item) : undefined}
                />
              ) : (
                <div className="py-12 text-center text-xs text-[var(--muted)]">
                  {pick('暂无新增动态，有新进展会自动更新。', 'No new updates captured yet; monitoring continuously.')}
                </div>
              ))}
          </div>
        ) : activeTab === 'ledger' ? (
          <InspectorGrowthLedger entries={growthLedger} />
        ) : activeTab === 'ended' ? (
          endedMilestones.length > 0 ? (
            <div className="divide-y divide-[var(--border-soft)]">
              {endedMilestones.map((m) => (
                <div key={`ended-${m.id}`} className="py-3 flex items-center justify-between gap-3 text-xs text-[var(--muted)]">
                  <div className="min-w-0 flex items-center gap-2 flex-wrap">
                    <span className="line-through text-[var(--ink-2)]">{cleanFeedCopy(m.stage_name)}</span>
                    <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-medium text-[var(--muted)]">
                      {pick('已结束', 'Ended')}
                    </span>
                  </div>
                  {(m.ends_at || m.starts_at) && (
                    <span className="shrink-0 mono-num text-xs text-[var(--muted)]">{formatLocalDateTime(m.ends_at || m.starts_at, lang)}</span>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <div className="py-12 text-center text-xs text-[var(--muted)]">{pick('暂无已结束的历史节点。', 'No ended stages recorded.')}</div>
          )
        ) : (
          <div className="py-1 space-y-3.5">
            <InspectorSmartBackingSection
              smartBacking={detail?.smart_backing}
              backingQuality={resolveBackingQuality(item, detail)}
              inboundElites={detail?.inbound_elites || item.inbound_elites}
              renameHistory={detail?.rename_history || item.rename_history || detail?.risk_check?.rename_history?.map((r) => ({ old_handle: r.from, new_handle: r.to, detected_at: r.at }))}
              currentHandle={cleanHandle}
              isOwner={isOwner}
            />
            {cleanHandle && (
              <InspectorDeepBackgroundCard
                handle={cleanHandle}
                initialDossier={detail?.deep_research}
                isPro={isPro}
                onOpenAuth={onOpenAuth}
                onToast={onToast}
              />
            )}
            {detail && <InspectorTeamSection members={detail.team_members || []} onFocusHandle={onFocusHandle} />}
            {detail && <InspectorMemorySection detail={detail} onFocusHandle={onFocusHandle} />}
          </div>
        )}
      </div>
    </section>
  );
}
