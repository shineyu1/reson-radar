import { useEffect, useRef, useState } from 'react';
import { ArrowRight, ArrowUpRight, Lock, MoreHorizontal, Plus, RefreshCw, Share2, X } from 'lucide-react';
import { submitOwnerProjectVerdict, type OwnerProjectVerdict } from '../lib/api';
import { refreshProjectLivePulse } from '../lib/api-wave21';
import { extractRootDomain, formatFollowers, formatGradeLabel, formatShortChain, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { InboxAction, InboxMode, ProjectDetail, ProjectSummary, UserProjectState } from '../types/api';
import { Avatar, StackedCircleAvatars } from './Avatar';
import { InspectorInboxActions } from './InboxRowActions';
import { InspectorTimingActionSlot } from './InspectorTimingActionSlot';
import type { ToastPushFn } from './Toast';
import { TrackingQuickControls } from './TrackingQuickControls';

interface InspectorCompactHeaderProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
  isPro: boolean;
  isOwner?: boolean;
  isDrawer: boolean;
  isTracked: boolean;
  isViewed: boolean;
  inboxMode?: InboxMode;
  onCloseDrawer?: () => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  onMarkViewed: () => void;
  onStateUpdated: (handle: string, next: UserProjectState) => void;
  onDetailRefreshed?: (detail: ProjectDetail) => void;
  onProjectRemoved?: (handle: string) => void;
  onGuardedOpen: (url: string, label: string) => void;
  onOpenSharePoster: (target: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (target: ProjectDetail | ProjectSummary) => void;
  onOpenAuth?: () => void;
  onJumpToBacking?: () => void;
  onToast: ToastPushFn;
}

function headerGradeBadgeClass(grade?: string | null): string {
  const g = String(grade || '').trim().toUpperCase();
  if (g === 'S') return 'bg-[var(--green-soft)] text-[var(--green)]';
  if (g === 'REJECT' || g === 'REJECTED') return 'bg-[var(--rose-soft)] text-[var(--rose)]';
  return 'bg-[var(--surface-sub)] text-[var(--ink-2)]';
}

export function InspectorCompactHeader({
  item, detail, isPro, isOwner = false, isDrawer, isTracked, inboxMode = 'pending',
  onCloseDrawer, onToggleTrack, onInboxAction, onStateUpdated, onDetailRefreshed, onProjectRemoved,
  onGuardedOpen, onOpenSharePoster, onOpenAuth, onJumpToBacking, onToast,
}: InspectorCompactHeaderProps) {
  const { lang, pick, t, bilingual } = useI18n();
  const [moreOpen, setMoreOpen] = useState(false);
  const [verdictBusy, setVerdictBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const moreRef = useRef<HTMLDivElement>(null);

  useEffect(() => { setMoreOpen(false); setRefreshing(false); setCooldownSec(0); }, [item.handle]);

  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setInterval(() => setCooldownSec((s) => (s > 1 ? s - 1 : 0)), 1000);
    return () => window.clearInterval(timer);
  }, [cooldownSec]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setMoreOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [moreOpen]);

  const cleanHandle = item.handle ? item.handle.replace(/^@+/, '') : '';

  const handleRefreshPulse = async () => {
    if (!cleanHandle || refreshing) return;
    if (!isPro) {
      onOpenAuth?.();
      return;
    }
    setRefreshing(true);
    try {
      const res = await refreshProjectLivePulse(cleanHandle);
      if (res.detail) onDetailRefreshed?.(res.detail);
      if (res.cooldown_remaining_sec > 0) setCooldownSec(res.cooldown_remaining_sec);
      if (res.refreshed) {
        const bioNote = res.bio_changed ? pick(' · 捕获官推改简介', ' · Bio updated') : '';
        const folNote = res.followers_now != null ? ` (${formatFollowers(res.followers_now)} ${pick('粉丝', 'fol.')})` : '';
        onToast(`${pick('已同步实时数据', 'Live pulse synced')}${folNote}${bioNote}`, 'success');
      } else if (res.cooldown_remaining_sec > 0) {
        onToast(pick(`实时刷新冷却中（剩余 ${res.cooldown_remaining_sec}s）`, `Cooldown (${res.cooldown_remaining_sec}s)`), 'info');
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('实时刷新失败，请稍后重试', 'Live refresh failed'), 'error');
    } finally {
      setRefreshing(false);
    }
  };

  const handleOwnerVerdict = async (verdict: OwnerProjectVerdict) => {
    if (!isOwner || !cleanHandle || verdictBusy) return;
    setVerdictBusy(true);
    setMoreOpen(false);
    try {
      const res = await submitOwnerProjectVerdict(cleanHandle, verdict);
      const boosted = res.boosted_sources?.length ?? 0;
      const penalized = res.penalized_sources?.length ?? 0;
      const msg =
        res.summary_zh ||
        (verdict === 'profit'
          ? pick(`已记「已赚」· 强化 ${boosted} 个信源权重并更新战绩`, `Marked Profit · boosted ${boosted} sources`)
          : verdict === 'rekt'
            ? pick(`已标「反撸」· 降权 ${penalized} 个信源并下架`, `Marked Rekt · penalized ${penalized} sources`)
            : pick(`已判「噪音」· 降权 ${penalized} 个信源并下架`, `Marked Noise · penalized ${penalized} sources`));
      onToast(msg, 'success');
      if (verdict === 'rekt' || verdict === 'noise') {
        onProjectRemoved?.(cleanHandle);
        if (isDrawer) onCloseDrawer?.();
      }
    } catch (err) {
      onToast(err instanceof Error ? err.message : pick('站长裁决提交失败', 'Owner verdict failed'), 'error');
    } finally {
      setVerdictBusy(false);
    }
  };

  const xUrl = cleanHandle ? `https://x.com/${cleanHandle}` : null;
  const xLiveSearchUrl = cleanHandle ? `https://x.com/search?q=%40${encodeURIComponent(cleanHandle)}&f=live` : null;
  const risk = detail?.risk_check;
  const accountAge = risk?.account_age_days;
  const chainTags = detail?.chain_tags?.length ? detail.chain_tags : item.chain_tags;
  const chainLabel = chainTags && chainTags.length >= 2 ? chainTags.map((t) => t.name).join(' · ') : formatShortChain(item.chain);
  const vcBadge = bilingual(item.vc_badge_zh, item.vc_badge_en);
  const displayScore = item.recommend_score ?? item.signal_score;
  const verification = item.domain_verification;
  const rawSiteUrl = safeExternalUrl(verification?.current_url || detail?.website_url || item.website_url || undefined);
  const domainLabel = verification?.canonical_root_domain || extractRootDomain(rawSiteUrl || detail?.website_url || item.website_url);
  const domainStatus = verification?.status || (domainLabel ? 'unverified' : 'none');

  const fmtFirstFol = item.followers_first_seen != null ? formatFollowers(item.followers_first_seen) : null;
  const fmtNowFol = formatFollowers(item.followers_now);
  const followersText =
    fmtFirstFol && item.followers_now != null && fmtFirstFol !== fmtNowFol
      ? `${fmtFirstFol} → ${fmtNowFol} ${pick('粉丝', 'fol.')}`
      : `${fmtNowFol} ${pick('粉丝', 'fol.')}`;
  const firstCapturedLabel = (() => {
    const ms = item.first_discovered_at ? Date.parse(item.first_discovered_at) : NaN;
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    return pick(`收录于 ${d.getMonth() + 1}月${d.getDate()}日`, `Captured ${d.getMonth() + 1}/${d.getDate()}`);
  })();

  const hardWarningLabel =
    (risk?.deleted_artifacts_count ?? 0) > 0
      ? pick(`删推 ${risk?.deleted_artifacts_count} 条`, `Deleted ${risk?.deleted_artifacts_count}`)
      : null;

  const backing = detail?.smart_backing;
  const dewatered = detail?.endorsements_dewatered;
  const hasDewatered = Boolean(dewatered && dewatered.total > 0);
  const backendSmartCount = detail?.smart_money_count ?? detail?.v3_inspector?.who_first_found.smart_money_count ?? item.smart_money_count;
  const smartCount = typeof backendSmartCount === 'number'
    ? backendSmartCount
    : (backing?.total_count ?? (hasDewatered && dewatered ? dewatered.total : item.smart_circle?.total_count ?? 0));
  const gc = backing?.grouped_counts;
  const instFounderCount = gc
    ? gc.vc_count + gc.builder_official_count
    : hasDewatered && dewatered ? dewatered.insider_count : item.smart_circle?.institutional_count ?? 0;
  const sTierScoutCount = Math.min(smartCount, dewatered?.s_count ?? 0);

  const refreshTooltip = refreshing
    ? pick('正在同步最新数据…', 'Syncing live pulse…')
    : cooldownSec > 0
      ? pick(`实时刷新冷却中（剩余 ${cooldownSec}s）`, `Cooldown (${cooldownSec}s)`)
      : pick('同步最新粉丝、刷量验真与官推简介变更（3分钟冷却）', 'Refresh live pulse & bio diff (3m cooldown)');

  return (
    <section
      data-testid="inspector-zone-header"
      className="relative shrink-0 px-4 sm:px-6 pt-4 sm:pt-5 pb-3.5 sm:pb-4 border-b border-[var(--border-soft)] bg-[var(--surface)] space-y-2.5 sm:space-y-3"
    >
      {/* Top Row: Avatar + Title + Soft Grade + Clean Link | Primary Track CTA + Quiet Icon Actions */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2.5 sm:gap-3">
        <div className={`flex items-center gap-3 sm:gap-3.5 min-w-0 flex-1 ${isDrawer ? 'pr-9 sm:pr-0' : ''}`}>
          {xUrl ? (
            <a href={xUrl} target="_blank" rel="noopener noreferrer" title={pick('打开项目官方 X', 'Open official X')} className="shrink-0 hover:opacity-85 ar-ease">
              <Avatar src={item.avatar_url} handle={item.handle} name={item.display_name} size={42} />
            </a>
          ) : (
            <Avatar src={item.avatar_url} handle={item.handle} name={item.display_name} size={42} />
          )}

          <div className="min-w-0 flex-1 flex items-center gap-x-2 gap-y-1 flex-wrap">
            {xUrl ? (
              <a
                href={xUrl} target="_blank" rel="noopener noreferrer" title={pick('打开项目官方 X', 'Open official X')}
                className="text-[17px] sm:text-[18px] leading-snug font-semibold tracking-tight text-[var(--ink)] hover:text-[var(--brand)] truncate max-w-full sm:max-w-[230px] ar-ease"
              >
                {item.display_name}
              </a>
            ) : (
              <h3 className="text-[17px] sm:text-[18px] leading-snug font-semibold tracking-tight text-[var(--ink)] m-0 truncate max-w-full sm:max-w-[230px]">
                {item.display_name}
              </h3>
            )}

            <span className={`rounded-md px-2 py-0.5 text-[11.5px] font-medium mono-num whitespace-nowrap ${headerGradeBadgeClass(item.grade)}`}>
              {formatGradeLabel(item.grade, lang)}
              {Number(displayScore) > 0 ? ` · ${displayScore}` : ''}
            </span>

            {domainStatus !== 'none' && (domainLabel || rawSiteUrl) && (
              rawSiteUrl ? (
                <button
                  type="button"
                  data-testid="verified-domain-badge"
                  data-domain-status={domainStatus}
                  onClick={() => onGuardedOpen(rawSiteUrl, domainLabel || rawSiteUrl)}
                  title={domainStatus === 'changed_alert' ? pick('域名发生变更，请谨慎核对', 'Domain changed alert') : pick('访问项目官网', 'Open website')}
                  className={`inline-flex items-center gap-0.5 text-[12.5px] font-medium hover:underline truncate max-w-[190px] sm:max-w-[150px] ar-ease ${
                    domainStatus === 'changed_alert' ? 'text-[var(--rose)]' : 'text-[var(--brand)]'
                  }`}
                >
                  <span className="truncate">{domainStatus === 'changed_alert' ? pick('域名突变', 'Domain alert') : domainLabel}</span>
                  <ArrowUpRight size={13} strokeWidth={1.6} className="shrink-0" />
                </button>
              ) : (
                <span
                  data-testid="verified-domain-badge"
                  data-domain-status={domainStatus}
                  className="inline-flex items-center gap-0.5 text-[12.5px] font-normal text-[var(--muted)] truncate max-w-[180px] sm:max-w-[140px]"
                >
                  {domainLabel}
                </span>
              )
            )}

            {hardWarningLabel && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--rose-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--rose)] whitespace-nowrap">
                <span className="h-1.5 w-1.5 rounded-full bg-[rgb(248,113,113)] shrink-0" />
                <span>{hardWarningLabel}</span>
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5 w-full sm:w-auto sm:shrink-0 flex-wrap" ref={moreRef}>
          {onInboxAction && cleanHandle && <InspectorInboxActions item={item} inboxMode={inboxMode} onInboxAction={onInboxAction} />}

          <button
            type="button" data-testid="inspector-track-btn" aria-pressed={isTracked} onClick={() => onToggleTrack(item)}
            title={isTracked ? pick('点击取消追踪', 'Untrack') : pick('点击追踪', 'Track')}
            className={`h-8 px-3.5 rounded-xl text-xs font-medium inline-flex items-center justify-center gap-1.5 whitespace-nowrap select-none ar-ease active:scale-[0.98] ${
              isTracked
                ? 'border border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                : 'bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] shadow-[var(--shadow-sm)] hover:opacity-95'
            }`}
          >
            {!isPro && !isTracked ? <Lock size={12} strokeWidth={1.6} /> : !isTracked ? <Plus size={13} strokeWidth={1.8} /> : null}
            <span>{isTracked ? pick('已追踪', 'Tracked') : t('insp.track')}</span>
          </button>

          <button
            type="button" data-testid="inspector-refresh-pulse-btn" disabled={refreshing} onClick={() => void handleRefreshPulse()}
            title={refreshTooltip} aria-label={refreshTooltip}
            className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease active:scale-[0.98] disabled:opacity-50"
          >
            <RefreshCw size={14} strokeWidth={1.6} className={refreshing ? 'animate-spin text-[var(--brand)]' : cooldownSec > 0 ? 'opacity-50' : ''} />
          </button>

          {xLiveSearchUrl && (
            <a
              href={xLiveSearchUrl} target="_blank" rel="noopener noreferrer" data-testid="inspector-x-live-search"
              title={pick('在 X 实时搜索该项目讨论', 'Live X search')} aria-label="Live X search"
              className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease active:scale-[0.98]"
            >
              <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
              </svg>
            </a>
          )}

          <div className="relative">
            <button
              type="button" data-testid="inspector-more-menu" onClick={() => setMoreOpen((v) => !v)}
              title={pick('更多操作', 'More actions')} aria-label="More actions"
              className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease active:scale-[0.98]"
            >
              <MoreHorizontal size={15} strokeWidth={1.6} />
            </button>
            {moreOpen && (
              <div
                data-testid="inspector-more-dropdown"
                className={`absolute right-0 mt-1.5 ${isOwner ? 'w-44' : 'w-40'} rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] shadow-[var(--shadow-lg)] p-1.5 z-30`}
              >
                <button
                  type="button" data-testid="inspector-share-poster-btn"
                  onClick={() => { setMoreOpen(false); onOpenSharePoster(detail || item); }}
                  className="w-full rounded-lg px-2.5 py-2 text-left text-xs font-medium text-[var(--ink-2)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center gap-2 ar-ease"
                >
                  <Share2 size={13} strokeWidth={1.6} />
                  <span>{t('insp.sharePoster')}</span>
                </button>
                {isOwner && cleanHandle && (
                  <>
                    <div className="my-1 border-t border-[var(--border-soft)]" />
                    <div className="px-2.5 py-1 text-[11px] font-medium text-[var(--muted)]">{pick('站长裁决', 'Owner Verdict')}</div>
                    {(
                      [
                        { id: 'profit' as const, label: pick('记已赚', 'Profit'), cls: 'text-[var(--green)] hover:bg-[var(--green-soft)]' },
                        { id: 'rekt' as const, label: pick('标反撸', 'Rekt'), cls: 'text-[var(--rose)] hover:bg-[var(--rose-soft)]' },
                        { id: 'noise' as const, label: pick('判噪音', 'Noise'), cls: 'text-[var(--amber-ink)] hover:bg-[var(--amber-soft)]' },
                      ]
                    ).map((v) => (
                      <button
                        key={v.id} type="button" disabled={verdictBusy} data-testid={`owner-verdict-${v.id}`}
                        onClick={() => void handleOwnerVerdict(v.id)}
                        className={`w-full rounded-lg px-2.5 py-1.5 text-left text-xs font-medium disabled:opacity-50 ar-ease ${v.cls}`}
                      >
                        {v.label}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
          </div>

          {isDrawer && onCloseDrawer && (
            <button
              type="button" data-testid="inspector-drawer-close" onClick={onCloseDrawer}
              className="absolute top-3.5 right-3.5 sm:static h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center shrink-0 ar-ease"
            >
              <X size={15} strokeWidth={1.6} />
            </button>
          )}
        </div>
      </div>

      {/* Second Row: Calm Metadata + Inline Borderless Smart Backing Summary */}
      <div className="flex items-center justify-between gap-x-4 gap-y-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-[12.5px] text-[var(--muted)] mono-num flex-wrap">
          {xUrl && cleanHandle ? (
            <a href={xUrl} target="_blank" rel="noopener noreferrer" className="hover:text-[var(--ink)] hover:underline ar-ease">@{cleanHandle}</a>
          ) : (
            cleanHandle && <span>@{cleanHandle}</span>
          )}
          {chainLabel && chainLabel !== '待公布' && <><span>·</span><span className="text-[var(--ink-2)]">{chainLabel}</span></>}
          <span>·</span>
          <span>{followersText}</span>
          {firstCapturedLabel && <><span>·</span><span>{firstCapturedLabel}</span></>}
          {accountAge != null && <><span>·</span><span>{pick(`建号 ${accountAge}天`, `${accountAge}d old`)}</span></>}
          {vcBadge && <><span>·</span><span className="text-[var(--ink-2)] font-medium">{vcBadge}</span></>}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <InspectorTimingActionSlot item={item} detail={detail} onGuardedOpen={onGuardedOpen} />
          {smartCount > 0 && (
          <button
            type="button" data-testid="inspector-endorsements-dewatered" onClick={() => onJumpToBacking?.()}
            title={pick('查看关注阵容与背景', 'View smart backing & background')}
            className="group inline-flex items-center gap-2 text-[12.5px] text-[var(--ink-2)] hover:text-[var(--brand)] ar-ease cursor-pointer"
          >
            <StackedCircleAvatars
              summary={
                item.smart_circle
                  ? { ...item.smart_circle, total_count: smartCount }
                  : { total_count: smartCount, top_tier_count: sTierScoutCount, avatar_urls: [] }
              }
              maxAvatars={3}
              showCount={false}
            />
            <span className="inline-flex items-center gap-1 mono-num">
              <span className="font-medium text-[var(--ink)] group-hover:text-[var(--brand)] ar-ease">
                {pick(`${smartCount} 位聪明钱关注`, `${smartCount} smart`)}
              </span>
              {instFounderCount > 0 ? (
                <span className="text-[var(--muted)]">{pick(`· 含 ${instFounderCount} 位机构/联创`, `· ${instFounderCount} inst.`)}</span>
              ) : sTierScoutCount > 0 ? (
                <span className="text-[var(--muted)]">{pick(`· 含 ${sTierScoutCount} 位 S级`, `· ${sTierScoutCount} S-tier`)}</span>
              ) : null}
              <ArrowRight size={12} strokeWidth={1.6} className="text-[var(--muted)] group-hover:text-[var(--brand)] group-hover:translate-x-0.5 ar-ease" />
            </span>
          </button>
          )}
        </div>
      </div>

      {isTracked && item.handle && (
        <div className="pt-2.5 border-t border-[var(--border-soft)]">
          <TrackingQuickControls handle={item.handle} userState={item.user_state} compact collapsibleNote onStateUpdated={onStateUpdated} onToast={onToast} />
        </div>
      )}
    </section>
  );
}
