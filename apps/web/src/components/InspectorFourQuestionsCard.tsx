import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  CalendarClock,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  Info,
  Radio,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { formatFollowers, formatLocalDateTime, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProjectDetail, ProjectSummary } from '../types/api';
import { InspectorParticipationStrip } from './InspectorParticipationStrip';

interface InspectorFourQuestionsCardProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
  onGuardedOpen: (url: string, label: string) => void;
}

const ACTION_LABELS_ZH: Record<string, string> = {
  follow: '关注',
  original_post: '原创分析',
  official_site: '官网佐证',
  repost: '转发传播',
  unknown: '线索记录',
};

const PROMO_KIND_ZH: Record<string, string> = {
  referral: '含返佣链接',
  concentrated_promo: '集中推广',
  same_source_rt: '同源转发传播',
};

export function InspectorFourQuestionsCard({
  item,
  detail,
  onGuardedOpen,
}: InspectorFourQuestionsCardProps) {
  const { lang, pick, bilingual } = useI18n();
  const [engagementExpanded, setEngagementExpanded] = useState(false);

  useEffect(() => {
    setEngagementExpanded(false);
  }, [item.handle]);

  const v3 = detail?.v3_inspector;
  const campaign = detail?.active_campaign ?? item.active_campaign ?? null;
  const gaps = detail?.active_source_gaps ?? item.active_source_gaps ?? [];
  const hasGap = Boolean(detail?.collection_gap_flag || item.collection_gap_flag || gaps.length > 0);

  // Q1: What Play + Structured 3-Piece Participation Profile
  const playLine =
    v3?.what_play.one_liner_zh ||
    bilingual(item.one_liner_zh, item.one_liner_en) ||
    pick('玩法说明整理中…', 'Gameplay summary updating…');
  const thresholdLine = (
    v3
      ? (v3.what_play.threshold_zh ?? '')
      : (detail?.participation_gates?.display_zh || item.participation_gates?.display_zh || '')
  ).trim();
  const profile = v3?.what_play.participation_profile ?? detail?.participation_profile ?? item.participation_profile ?? null;

  // Q2: Who First Found
  const who = v3?.who_first_found;
  const independentCount =
    who?.independent_signal_count ?? item.independent_signal_count ?? item.smart_circle?.total_count ?? 0;
  const signalBreakdownZh = who?.signal_breakdown_zh ?? detail?.signal_breakdown_zh ?? item.signal_breakdown_zh ?? null;
  const discoveryChannelZh =
    who?.discovery_channel_label_zh ?? detail?.discovery_channel_label_zh ?? item.discovery_channel_label_zh ?? null;
  const propagationCount = who?.propagation_count ?? 0;
  const firstEvidenceUrl = safeExternalUrl(who?.evidence_url || undefined);

  // Q3: Official Entry & Concrete Dates (only display explicit dated schedules, hide guessed stage labels)
  const when = v3?.when_actionable;
  const rawTimeText = (when?.beijing_time_text_zh || detail?.beijing_time_text_zh || item.beijing_time_text_zh || '').trim();
  const concreteDateText = /\d{4}-\d{2}-\d{2}|\d{1,2}月\d{1,2}日/.test(rawTimeText) ? rawTimeText : '';
  const eligibilityText = (v3 ? (when?.eligibility_zh ?? '') : (campaign?.eligibility_zh || '')).trim();
  const officialEntryUrl = safeExternalUrl(
    when?.official_entry_url || campaign?.entry_url || detail?.website_url || item.website_url || undefined,
  );
  const originalPostUrl = safeExternalUrl(when?.original_post_url || campaign?.original_source_url || undefined);

  // Q4: Risk Signals (Restrained, factual, NEVER uses forbidden labels)
  const risk = v3?.risk_signals;
  const tc = risk?.twitter_change;
  const ea = risk?.engagement_anomaly;
  const ps = risk?.promo_or_same_source;

  const twitterChangeText =
    tc?.changed
      ? tc.display_zh ||
        (tc.before_summary_zh && tc.after_summary_zh
          ? `原为 ${tc.before_summary_zh} → 现为 ${tc.after_summary_zh}`
          : pick('检测到官推名称或简介变更', 'X profile change observed'))
      : null;

  const hasAnyRiskItem = Boolean(
    twitterChangeText ||
      (ea && (ea.status === 'yellow_flag' || ea.status === 'insufficient_data')) ||
      ps?.flagged,
  );

  return (
    <section
      data-testid="inspector-four-questions"
      className="shrink-0 px-4 sm:px-6 py-3.5 border-b border-[var(--border-soft)] bg-[var(--surface)] space-y-2.5"
    >
      {/* Q1: 玩什么 */}
      <div
        data-testid="inspector-q1-what-play"
        className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 px-3.5 py-2.5 space-y-1.5"
      >
        <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink)]">
          <Compass size={12.5} className="text-[var(--brand)] shrink-0" />
          <span>{pick('玩什么', 'What to Play')}</span>
        </div>
        <p className="text-[13px] leading-[1.6] text-[var(--ink-2)] m-0">{playLine}</p>
        {profile && <InspectorParticipationStrip profile={profile} />}
        {thresholdLine && (
          <div
            data-testid="inspector-q1-threshold"
            className="text-[11.5px] leading-relaxed text-[var(--muted)] pt-0.5 break-words whitespace-normal"
          >
            <span className="font-medium text-[var(--ink-2)]">{pick('门槛：', 'Gate: ')}</span>
            <span>{thresholdLine}</span>
          </div>
        )}

        {campaign && (
          <div
            data-testid="inspector-active-campaign-card"
            className="mt-1.5 rounded-lg border border-[var(--brand-border)]/60 bg-[var(--brand-soft)]/50 px-3 py-2 space-y-1"
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink)]">
                <Sparkles size={12} className="text-[var(--brand)] shrink-0" />
                <span>{campaign.title_zh}</span>
              </span>
              <div className="flex items-center gap-1.5 flex-wrap">
                {campaign.has_funding_badge && (
                  <span
                    data-testid="inspector-campaign-funding-badge"
                    className="rounded px-1.5 py-0.5 text-[10.5px] font-semibold bg-[var(--surface)] text-[var(--brand)] border border-[var(--brand-border)]/60"
                  >
                    {pick('有融资背景', 'Funded')}
                  </span>
                )}
                <span className="rounded px-1.5 py-0.5 text-[10.5px] font-medium bg-[var(--surface)] text-[var(--muted)]">
                  {pick('本轮限时活动 · 独立于项目评级', 'Campaign Round · Separate from Grade')}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-x-3 gap-y-1 flex-wrap text-[11.5px] text-[var(--ink-2)]">
              <span>{pick('时间：', 'Time: ')}{campaign.time_display_zh}</span>
              <span>{pick('名额：', 'Quota: ')}{campaign.quota_text_zh || pick('名额未知', 'Unknown')}</span>
              {campaign.eligibility_zh?.trim() && <span>{pick('资格：', 'Eligibility: ')}{campaign.eligibility_zh}</span>}
            </div>
          </div>
        )}
      </div>

      {/* Q2: 谁先发现 */}
      <div
        data-testid="inspector-q2-who-found"
        className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 px-3.5 py-2.5 space-y-1.5"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink)]">
            <Radio size={12.5} className="text-[var(--brand)] shrink-0" />
            <span>{pick('谁先发现', 'Who First Found')}</span>
          </span>
          <div className="flex items-center gap-2 text-[11px] mono-num">
            <span data-testid="inspector-independent-count" className="font-semibold text-[var(--ink)]">
              {independentCount === 0 && discoveryChannelZh
                ? discoveryChannelZh
                : signalBreakdownZh || pick(`独立信号 ${independentCount} 人`, `${independentCount} independent`)}
            </span>
            <span className="text-[var(--border)]">·</span>
            <span data-testid="inspector-propagation-count" className="text-[var(--muted)]">
              {pick(`转发传播 ${propagationCount} 次`, `${propagationCount} reposts`)}
            </span>
          </div>
        </div>

        <div className="text-[12px] leading-relaxed text-[var(--ink-2)] flex items-center gap-x-2 gap-y-1 flex-wrap">
          {who?.first_hunter_handle ? (
            <>
              <span className="font-semibold text-[var(--ink)]">@{who.first_hunter_handle}</span>
              <span className="rounded bg-[var(--surface)] border border-[var(--border-soft)] px-1.5 py-0 text-[10.5px] text-[var(--ink-2)]">
                {ACTION_LABELS_ZH[who.first_action] || who.first_action}
              </span>
              {who.first_observed_at && (
                <span className="text-[11px] text-[var(--muted)] mono-num">
                  {formatLocalDateTime(who.first_observed_at, lang)}
                </span>
              )}
              {firstEvidenceUrl && (
                <a
                  href={firstEvidenceUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--brand)] hover:underline"
                >
                  <span>{pick('查看依据', 'Evidence')}</span>
                  <ExternalLink size={10.5} />
                </a>
              )}
            </>
          ) : (
            <span className="text-[var(--muted)]">
              {who?.evidence_note_zh || pick('按系统首次观测记录归档', 'Recorded by initial radar observation')}
            </span>
          )}
        </div>

        {who?.evidence_note_zh && who.first_hunter_handle && (
          <div className="text-[11.5px] text-[var(--muted)]">{who.evidence_note_zh}</div>
        )}

        {hasGap && (
          <div
            data-testid="inspector-source-gap-note"
            className="flex items-center gap-1.5 text-[11px] text-[var(--amber-ink)] bg-[var(--amber-soft)]/70 rounded-lg px-2 py-1"
          >
            <Info size={11.5} className="shrink-0" />
            <span>
              {gaps.length > 0
                ? gaps
                    .map(
                      (g) =>
                        `${g.label_zh}存在采集缺口${g.last_updated_at ? `（最后更新 ${formatLocalDateTime(g.last_updated_at, lang)}）` : ''}`,
                    )
                    .join('；')
                : pick('部分采集源存在临时缺口，未知项不按 0 计', 'Partial collection gap; unknown metrics are not counted as 0')}
            </span>
          </div>
        )}
      </div>

      {/* Q3 + Q4 Grid: 何时能动 & 有没有雷 (Side-by-side on wide, stacked on mobile) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {/* Q3: 官方入口（仅展示明确日期与官方直达入口，不展示不准的项目阶段标签） */}
        <div
          data-testid="inspector-q3-when-actionable"
          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 px-3.5 py-2.5 space-y-1.5"
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink)]">
            <CalendarClock size={12.5} className="text-[var(--amber-ink)] shrink-0" />
            <span>{pick('官方入口', 'Official Entry')}</span>
          </div>
          {concreteDateText && (
            <div className="text-[12.5px] font-semibold text-[var(--ink)] mono-num">{concreteDateText}</div>
          )}
          {eligibilityText && (
            <div data-testid="inspector-q3-eligibility" className="text-[11.5px] text-[var(--muted)] leading-snug break-words">
              {pick('资格：', 'Eligibility: ')}{eligibilityText}
            </div>
          )}
          <div className="flex items-center gap-2 pt-0.5 flex-wrap">
            {officialEntryUrl && (
              <button
                type="button"
                data-testid="inspector-q3-entry-btn"
                onClick={() => onGuardedOpen(officialEntryUrl, pick('官网入口', 'Official Entry'))}
                className="h-7 px-2.5 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)]/70 text-[11.5px] font-semibold text-[var(--brand)] hover:opacity-90 inline-flex items-center gap-1 ar-ease"
              >
                <span>{pick('官网入口', 'Official Site')}</span>
                <ArrowUpRight size={11.5} />
              </button>
            )}
            {originalPostUrl && (
              <a
                href={originalPostUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="inspector-q3-post-link"
                className="text-[11.5px] font-medium text-[var(--muted)] hover:text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
              >
                <span>{pick('原帖链接', 'Original Post')}</span>
                <ExternalLink size={10.5} />
              </a>
            )}
          </div>
        </div>

        {/* Q4: 有没有雷 (Restrained, right beside official entry) */}
        <div
          data-testid="inspector-q4-risk-signals"
          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 px-3.5 py-2.5 space-y-1.5"
        >
          <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--ink)]">
            {hasAnyRiskItem ? (
              <AlertTriangle size={12.5} className="text-[var(--amber-ink)] shrink-0" />
            ) : (
              <ShieldCheck size={12.5} className="text-[var(--green)] shrink-0" />
            )}
            <span>{pick('有没有雷', 'Risk Check')}</span>
          </div>

          {!hasAnyRiskItem ? (
            <div data-testid="risk-clean-note" className="text-[12px] text-[var(--muted)]">
              {pick('暂未观测到推特变更或互动异常', 'No profile change or engagement anomaly observed')}
            </div>
          ) : (
            <div className="space-y-1.5 text-[11.5px]">
              {twitterChangeText && (
                <div
                  data-testid="risk-twitter-change"
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-[var(--ink-2)]"
                >
                  <span className="font-semibold text-[var(--ink)] mr-1">{pick('推特变更：', 'X Changed: ')}</span>
                  <span>{twitterChangeText}</span>
                </div>
              )}

              {ea && ea.status === 'yellow_flag' && (
                <div
                  data-testid="risk-engagement-anomaly"
                  className="rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)]/70 px-2.5 py-1.5 text-[var(--amber-ink)] space-y-1"
                >
                  <button
                    type="button"
                    data-testid="risk-engagement-expand-btn"
                    onClick={() => setEngagementExpanded((v) => !v)}
                    className="w-full flex items-center justify-between gap-1 font-semibold text-left"
                  >
                    <span>{pick('互动/粉丝异常（点击查看依据）', 'Engagement anomaly (view evidence)')}</span>
                    {engagementExpanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
                  </button>
                  {engagementExpanded && (
                    <div
                      data-testid="risk-engagement-details"
                      className="pt-1 border-t border-[var(--amber-border)]/50 space-y-0.5 text-[11px] leading-snug"
                    >
                      <div className="mono-num">
                        {pick('建号：', 'Age: ')}
                        {ea.account_age_days != null ? `${ea.account_age_days} 天` : pick('未知', 'Unknown')}
                        {' · '}
                        {pick('粉丝：', 'Followers: ')}
                        {ea.followers_count != null ? formatFollowers(ea.followers_count) : pick('未知', 'Unknown')}
                      </div>
                      {ea.observation_window_zh && (
                        <div>{pick('观测时段：', 'Window: ')}{ea.observation_window_zh}</div>
                      )}
                      {ea.evidence_zh && <div>{ea.evidence_zh}</div>}
                    </div>
                  )}
                </div>
              )}

              {ea && ea.status === 'insufficient_data' && (
                <div
                  data-testid="risk-engagement-insufficient"
                  className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-2.5 py-1 text-[var(--muted)]"
                >
                  {pick('互动核查：数据不足', 'Engagement check: Insufficient data')}
                </div>
              )}

              {ps?.flagged && (
                <div
                  data-testid="risk-promo-same-source"
                  className="rounded-lg border border-[var(--amber-border)]/70 bg-[var(--amber-soft)]/50 px-2.5 py-1.5 text-[var(--amber-ink)] space-y-0.5"
                >
                  <div className="font-semibold">
                    {ps.kind ? PROMO_KIND_ZH[ps.kind] || pick('推广/同源线索', 'Promo / Same Source') : pick('推广/同源线索', 'Promo / Same Source')}
                    {ps.awaiting_corroboration ? ` · ${pick('等待独立佐证', 'Awaiting independent corroboration')}` : ''}
                  </div>
                  {ps.evidence_zh && <div className="text-[11px] opacity-90">{ps.evidence_zh}</div>}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
