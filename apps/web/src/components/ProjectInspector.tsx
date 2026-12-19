import { useEffect, useRef, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import { fetchProjectDetail, markProjectViewed } from '../lib/api';
import { useI18n } from '../lib/i18n';
import { isItemResurfaced } from '../lib/inbox-v22-helpers';
import type { InboxAction, InboxMode, ProjectDetail, ProjectSummary, SharePreviewDto, UserProjectState } from '../types/api';
import type { ToastPushFn } from './Toast';
import { FreePlanGate } from './FreePlanGate';
import { InspectorAffiliatedFoundersStrip } from './InspectorAffiliatedFoundersStrip';
import { InspectorCompactHeader } from './InspectorCompactHeader';
import { InspectorFourQuestionsCard } from './InspectorFourQuestionsCard';
import { InspectorUnifiedFeed } from './InspectorUnifiedFeed';
import { ExternalLinkGuardModal, SecurityAlertBanner } from './SecurityAlertBanner';
import { TrackingTelemetryStrip } from './TrackingTelemetryStrip';

interface ProjectInspectorProps {
  preview: ProjectSummary | null;
  detail: ProjectDetail | null;
  sharePreview?: SharePreviewDto | null;
  loading: boolean;
  loadError?: string | null;
  onRetryDetail?: () => void;
  isPro?: boolean;
  isOwner?: boolean;
  isDrawer?: boolean;
  showTrackingTelemetry?: boolean;
  inboxMode?: InboxMode;
  onCloseDrawer?: () => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onInboxAction?: (item: ProjectSummary, action: InboxAction) => void;
  onStateUpdated: (handle: string, next: UserProjectState) => void;
  onDetailRefreshed?: (detail: ProjectDetail) => void;
  onProjectRemoved?: (handle: string) => void;
  onOpenSharePoster: (detail: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (detail: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onFocusHandle?: (handle: string) => void;
  onToast: ToastPushFn;
}

export function ProjectInspector({
  preview,
  detail,
  sharePreview = null,
  loading,
  loadError = null,
  onRetryDetail,
  isPro = true,
  isOwner = false,
  isDrawer = false,
  showTrackingTelemetry = false,
  inboxMode = 'pending',
  onCloseDrawer,
  onToggleTrack,
  onInboxAction,
  onStateUpdated,
  onDetailRefreshed,
  onProjectRemoved,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onFocusHandle,
  onToast,
}: ProjectInspectorProps) {
  const { lang, pick } = useI18n();
  const [guardedLink, setGuardedLink] = useState<{ url: string; label: string } | null>(null);
  const [viewedHandles, setViewedHandles] = useState<Set<string>>(() => new Set());
  const [jumpToDeepSeq, setJumpToDeepSeq] = useState(0);
  const prevTrackRef = useRef<{ handle: string; tracked: boolean }>({ handle: '', tracked: false });
  const scrollBodyRef = useRef<HTMLDivElement>(null);

  const item = detail || preview;
  const activeHandle = item?.handle ? item.handle.toLowerCase() : '';
  const currentTracked = Boolean(item?.user_state?.is_tracked);
  const currentMonitoringMode = detail?.monitoring_state?.mode ?? item?.monitoring_state?.mode ?? null;

  useEffect(() => {
    scrollBodyRef.current?.scrollTo({ top: 0 });
  }, [activeHandle]);

  useEffect(() => {
    const prev = prevTrackRef.current;
    prevTrackRef.current = { handle: activeHandle, tracked: currentTracked };
    if (
      activeHandle &&
      prev.handle === activeHandle &&
      !prev.tracked &&
      currentTracked &&
      onDetailRefreshed &&
      (currentMonitoringMode === 'observation_tiered' || currentMonitoringMode === 'archived_silent')
    ) {
      fetchProjectDetail(activeHandle, lang)
        .then((fresh) => onDetailRefreshed(fresh))
        .catch(() => {
          /* ignore non-blocking post-track refresh */
        });
    }
  }, [activeHandle, currentTracked, currentMonitoringMode, lang, onDetailRefreshed]);

  if (item?.locked || (!item && sharePreview)) {
    return (
      <div className="h-full overflow-y-auto bg-[var(--surface)]">
        {isDrawer && onCloseDrawer && (
          <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--border-soft)] bg-[var(--surface)] px-6 py-3">
            <span className="text-sm font-semibold text-[var(--ink)]">{pick('项目详情', 'Details')}</span>
            <button
              type="button"
              data-testid="inspector-drawer-close"
              onClick={onCloseDrawer}
              className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              <X size={15} strokeWidth={1.6} />
            </button>
          </div>
        )}
        <FreePlanGate
          scene="locked_project"
          sharePreview={sharePreview}
          onUpgradeToPro={onOpenUpgrade}
          onSignIn={onOpenAuth}
        />
      </div>
    );
  }

  if (!item) {
    return (
      <div className="h-full flex items-center justify-center p-8 text-xs text-[var(--muted)] bg-[var(--surface)]">
        {pick('在左侧选择任意项目查看详情', 'Select any project from the list to view details.')}
      </div>
    );
  }

  const isCritical = Boolean(
    (item.security_alert?.active && item.security_alert.level === 'critical') ||
      item.domain_verification?.status === 'changed_alert',
  );
  const isTracked = Boolean(item.user_state?.is_tracked);
  const isViewed = Boolean(viewedHandles.has(activeHandle) || item.user_state?.last_viewed_at);

  const handleGuardedOpen = (url: string, label: string) => {
    if (isCritical) {
      setGuardedLink({ url, label });
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleManualMarkViewed = () => {
    if (!item.handle) return;
    if (!isPro) {
      onOpenAuth();
      return;
    }
    const h = item.handle.toLowerCase();
    markProjectViewed(item.handle)
      .then(() => {
        setViewedHandles((prev) => new Set(prev).add(h));
        onToast(pick('已标记为已阅', 'Marked as read'), 'info');
      })
      .catch(() => onToast(pick('请先登录后标记已阅', 'Sign in to mark read'), 'info'));
  };

  const hasMaterialUpdate = isItemResurfaced(item);
  const materialUpdateReason =
    detail?.material_update_reason_zh || preview?.material_update_reason_zh || item.material_update_reason_zh;

  return (
    <div data-testid="project-inspector" className="h-full flex flex-col bg-[var(--surface)] overflow-hidden">
      <SecurityAlertBanner alert={item.security_alert} domainVerification={item.domain_verification} />

      {hasMaterialUpdate && (
        <div
          data-testid="inspector-material-update-banner"
          title={materialUpdateReason || pick('检测到重大新动态', 'Important project update detected')}
          className="shrink-0 px-4 sm:px-6 py-2 border-b border-[var(--amber-border)] bg-[var(--amber-soft)] text-[12px] font-medium text-[var(--amber-ink)] flex items-start gap-2"
        >
          <Sparkles size={13} strokeWidth={2} className="shrink-0 mt-0.5" />
          <span className="leading-snug line-clamp-2 break-words">
            {pick('✨ 重大动态更新：', '✨ Material Update: ')}
            {materialUpdateReason || pick('检测到重要项目进展更新', 'Important project update detected')}
          </span>
        </div>
      )}

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <InspectorCompactHeader
          item={item}
          detail={detail}
          isPro={isPro}
          isOwner={isOwner}
          isDrawer={isDrawer}
          isTracked={isTracked}
          isViewed={isViewed}
          inboxMode={inboxMode}
          onCloseDrawer={onCloseDrawer}
          onToggleTrack={onToggleTrack}
          onInboxAction={onInboxAction}
          onMarkViewed={handleManualMarkViewed}
          onStateUpdated={onStateUpdated}
          onDetailRefreshed={onDetailRefreshed}
          onProjectRemoved={onProjectRemoved}
          onGuardedOpen={handleGuardedOpen}
          onOpenSharePoster={onOpenSharePoster}
          onOpenCuratorBrief={onOpenCuratorBrief}
          onOpenAuth={onOpenAuth}
          onJumpToBacking={() => setJumpToDeepSeq((n) => n + 1)}
          onToast={onToast}
        />

        <div ref={scrollBodyRef} data-testid="inspector-scroll-body" className="relative flex-1 min-h-0 overflow-y-auto [overflow-anchor:none]">
          {(showTrackingTelemetry || isTracked) && (
            <TrackingTelemetryStrip item={item} detail={detail} />
          )}

          <InspectorFourQuestionsCard item={item} detail={detail} onGuardedOpen={handleGuardedOpen} />

          <InspectorAffiliatedFoundersStrip founders={detail?.affiliated_founders} />

          <InspectorUnifiedFeed
            item={item}
            detail={detail}
            loading={loading}
            loadError={loadError}
            onRetryDetail={onRetryDetail}
            isPro={isPro}
            isOwner={isOwner}
            jumpToDeepSignal={jumpToDeepSeq}
            onToggleTrack={onToggleTrack}
            onOpenAuth={onOpenAuth}
            onFocusHandle={onFocusHandle}
            onToast={onToast}
          />
        </div>
      </div>

      <ExternalLinkGuardModal
        pending={guardedLink}
        alert={item.security_alert}
        domainVerification={item.domain_verification}
        onCancel={() => setGuardedLink(null)}
        onProceed={(url) => {
          setGuardedLink(null);
          window.open(url, '_blank', 'noopener,noreferrer');
        }}
      />
    </div>
  );
}
