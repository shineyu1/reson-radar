import { Suspense, lazy } from 'react';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse, DiscoverHubMode, DiscoverNavigationIntent, NavTab, ProjectDetail, ProjectSummary } from '../types/api';
import type { ToastPushFn } from './Toast';
import CalendarView from '../views/CalendarView';
import DiscoverHubView from '../views/DiscoverHubView';
import FeedbackView from '../views/FeedbackView';
import OracleView from '../views/OracleView';
import PushCenterView from '../views/PushCenterView';
import RoadmapView from '../views/RoadmapView';
import TrackingView from '../views/TrackingView';

const AdminConsole = lazy(() => import('../views/AdminConsole'));

export interface AppMainContentProps {
  adminOpen: boolean;
  adminInitialTab: 'control' | 'chief' | 'status' | 'ai';
  activeTab: NavTab;
  focusHandle: string | null;
  discoverIntent?: DiscoverNavigationIntent | null;
  authMe: AuthMeResponse;
  isOwner: boolean;
  highlightPushId: number | null;
  onCloseAdmin: () => void;
  onOpenAdmin: () => void;
  onFocusHandled: () => void;
  onFocusProject: (handle: string) => void;
  onOpenDiscoverWithFilter?: (hubMode: DiscoverHubMode, chainSlug?: string | null) => void;
  onSelectTab: (tab: NavTab) => void;
  onSelectDelivery: () => void;
  onTrackingDelta: (delta: number) => void;
  onTrackingSynced: (count: number, hasAlerts?: boolean) => void;
  onChannelsSynced: (connected: boolean) => void;
  onTriggerBrowserTest?: (title: string, body: string, pushId?: number) => boolean;
  onMarkAllPushSeen: (maxId?: number) => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onToast: ToastPushFn;
}

export function AppMainContent({
  adminOpen, adminInitialTab, activeTab, focusHandle, discoverIntent, authMe, isOwner, highlightPushId,
  onCloseAdmin, onOpenAdmin, onFocusHandled, onFocusProject, onSelectTab, onSelectDelivery,
  onTrackingDelta, onTrackingSynced, onChannelsSynced, onTriggerBrowserTest, onMarkAllPushSeen,
  onOpenSharePoster, onOpenCuratorBrief, onOpenUpgrade, onOpenAuth, onToast,
}: AppMainContentProps) {
  const { pick } = useI18n();
  const isPro = authMe.plan_tier !== 'free';

  if (adminOpen) {
    return (
      <Suspense fallback={<div className="flex-1 flex items-center justify-center text-sm text-[var(--muted)]">{pick('正在加载站长后台…', 'Loading Admin…')}</div>}>
        <AdminConsole
          initialTab={adminInitialTab}
          onClose={onCloseAdmin}
          onFocusProject={onFocusProject}
          onOpenSharePoster={onOpenSharePoster}
          onOpenCuratorBrief={onOpenCuratorBrief}
          onToast={onToast}
        />
      </Suspense>
    );
  }

  if (
    activeTab === 'discover' ||
    activeTab === 'heavyweights' ||
    activeTab === 'meme' ||
    activeTab === 'launchpads' ||
    activeTab === 'radar' ||
    activeTab === 'warroom'
  ) {
    const initialMode: DiscoverHubMode =
      activeTab === 'heavyweights' ? 'funding' : activeTab === 'launchpads' ? 'meme_launchpad' : 'early';
    const initialSort = activeTab === 'radar' ? ('hunters_24h' as const) : undefined;
    return (
      <DiscoverHubView
        initialMode={initialMode}
        initialSort={initialSort}
        navigationIntent={discoverIntent}
        focusHandle={focusHandle}
        isPro={isPro}
        isOwner={isOwner}
        onFocusHandled={onFocusHandled}
        onTrackingDelta={onTrackingDelta}
        onOpenSharePoster={onOpenSharePoster}
        onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onToast={onToast}
      />
    );
  }

  if (activeTab === 'tracking') {
    return (
      <TrackingView
        authMe={authMe}
        onFocusProject={onFocusProject}
        onOpenDelivery={onSelectDelivery}
        onOpenSharePoster={onOpenSharePoster}
        onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onTrackingSynced={(count, hasAlerts) => onTrackingSynced(count, hasAlerts)}
        onToast={onToast}
      />
    );
  }

  if (activeTab === 'calendar') {
    return (
      <CalendarView
        authMe={authMe}
        onFocusProject={onFocusProject}
        onOpenSharePoster={onOpenSharePoster}
        onOpenCuratorBrief={onOpenCuratorBrief}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onTrackingSynced={(count) => onTrackingSynced(count)}
        onToast={onToast}
      />
    );
  }

  if (activeTab === 'delivery') {
    return (
      <PushCenterView
        authMe={authMe}
        highlightPushId={highlightPushId}
        onFocusProject={onFocusProject}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAuth={onOpenAuth}
        onChannelsSynced={onChannelsSynced}
        onTriggerBrowserTest={onTriggerBrowserTest}
        onMarkAllPushSeen={onMarkAllPushSeen}
        onToast={onToast}
      />
    );
  }

  if (activeTab === 'roadmap') {
    return (
      <RoadmapView
        authMe={authMe}
        onOpenAuth={onOpenAuth}
        onOpenAdmin={onOpenAdmin}
        onSelectTab={onSelectTab}
        onToast={onToast}
      />
    );
  }

  if (activeTab === 'feedback') {
    return (
      <FeedbackView
        authMe={authMe}
        onOpenAuth={onOpenAuth}
        onToast={onToast}
      />
    );
  }

  return <OracleView onFocusProject={onFocusProject} onOpenSharePoster={onOpenSharePoster} onToast={onToast} />;
}
