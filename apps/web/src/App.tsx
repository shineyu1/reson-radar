import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import { AppMainContent } from './components/AppMainContent';
import { AuthModal } from './components/AuthModal';
import { CampaignUnlockModal } from './components/landing/LandingEarlyUsersWall';
import { OnboardingTour } from './components/onboarding/OnboardingTour';
import { OnboardingWelcomePill } from './components/onboarding/OnboardingWelcomePill';
import { isTourCompleted, markTourCompleted } from './components/onboarding/tour-steps';
import { PushAlertBanner } from './components/PushAlertBanner';
import { SearchModal } from './components/SearchModal';
import { SidebarNav } from './components/SidebarNav';
import { ToastStack, type ToastMessage, type ToastOptions } from './components/Toast';
import { TopHeaderBar } from './components/TopHeaderBar';
import { usePushNotifications } from './hooks/usePushNotifications';
import { clearSwrCache, fetchAdminRuntimeStatus, fetchAuthMe, fetchCalendar, fetchDeliveryChannels, fetchDeliveryHistory, fetchDiscoverProjects, fetchSignalPool, fetchTrackingList, logoutAuth } from './lib/api';
import { fetchHeavyweights } from './lib/api-heavyweights';
import { bindAffiliateReferrer } from './lib/api-wave19';
import { GUEST_FREE_AUTH, buildDiscoverIntentUrl, clearStoredReferralCode, getInitialTheme, getStoredReferralCode, parseInitialRoute, scheduleIdle, syncAppUrlParams } from './lib/app-bootstrap';
import { useI18n } from './lib/i18n';
import { fetchWarRoomOverview } from './lib/warroom-pulse-api';
import type { AuthMeResponse, DiscoverHubMode, DiscoverNavigationIntent, NavTab, ProjectDetail, ProjectSummary, ThemeMode } from './types/api';

const LandingPage = lazy(() => import('./views/LandingPage'));
const UpgradeModal = lazy(() => import('./components/UpgradeModal').then((m) => ({ default: m.UpgradeModal })));
const SharePosterModal = lazy(() => import('./components/SharePosterModal').then((m) => ({ default: m.SharePosterModal })));

export default function App() {
  const { pick } = useI18n();
  const initial = parseInitialRoute();

  // Guest default strictly `free` — ZERO Pro->Free flash
  const [authMe, setAuthMe] = useState<AuthMeResponse>(GUEST_FREE_AUTH);
  const [authLoaded, setAuthLoaded] = useState<boolean>(false);
  const [showLanding, setShowLanding] = useState<boolean>(true);
  const [activeTab, setActiveTab] = useState<NavTab>(initial.tab);
  const [focusHandle, setFocusHandle] = useState<string | null>(initial.focus);
  const [discoverIntent, setDiscoverIntent] = useState<DiscoverNavigationIntent | null>(null);
  const [adminOpen, setAdminOpen] = useState<boolean>(false);
  const [adminInitialTab, setAdminInitialTab] = useState<'control' | 'chief' | 'status' | 'ai'>('control');
  const [unlockOpen, setUnlockOpen] = useState<boolean>(false);
  const [ownerHealth, setOwnerHealth] = useState<'healthy' | 'warning' | 'degraded' | null>(null);
  const [tourOpen, setTourOpen] = useState<boolean>(initial.tour);
  const [tourDone, setTourDone] = useState<boolean>(() => isTourCompleted());

  const [theme, setTheme] = useState<ThemeMode>(getInitialTheme);
  const [trackingCount, setTrackingCount] = useState(0);
  const [trackingAlertDot, setTrackingAlertDot] = useState(false);
  const [deliveryConnected, setDeliveryConnected] = useState(false);
  const [highlightPushId, setHighlightPushId] = useState<number | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [posterTarget, setPosterTarget] = useState<ProjectDetail | ProjectSummary | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const prevAuthKeyRef = useRef<string>('false:free');
  const bareRootRef = useRef<boolean>(initial.bareRoot);
  const resumeUpgradeAfterAuthRef = useRef<boolean>(false);

  const pushToast = useCallback((text: string, tone: 'success' | 'error' | 'info' = 'info', opts?: ToastOptions) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    setToasts((prev) => [...prev.slice(-3), { id, text, tone, action: opts?.action }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), opts?.durationMs ?? 3600);
  }, []);

  const refreshAuth = useCallback(async () => {
    const me = await fetchAuthMe();
    setAuthMe(me);
    setAuthLoaded(true);
    const hasAccess = me.access ? me.access.has_access : (me.authenticated && (me.user?.role === 'owner' || me.plan_tier !== 'free'));
    if (hasAccess) {
      if (bareRootRef.current || !initial.landing) {
        bareRootRef.current = false;
        setShowLanding(false);
      }
      if (initial.admin && (me.user?.role === 'owner' || me.plan_tier === 'owner')) setAdminOpen(true);
    } else {
      setShowLanding(true);
      setAdminOpen(false);
      if (me.authenticated) setUnlockOpen(true);
    }
  }, [initial.admin, initial.landing]);

  useEffect(() => { void refreshAuth(); }, [refreshAuth]);

  useEffect(() => {
    if (!authMe.authenticated) return;
    const refCode = getStoredReferralCode();
    if (!refCode) return;
    bindAffiliateReferrer(refCode).catch(() => {}).finally(() => clearStoredReferralCode());
  }, [authMe.authenticated]);

  const hasTerminalAccess = authMe.access ? authMe.access.has_access : (authMe.authenticated && (authMe.user?.role === 'owner' || authMe.plan_tier !== 'free'));

  useEffect(() => {
    const nextKey = `${authMe.authenticated}:${authMe.plan_tier}:${hasTerminalAccess}`;
    if (prevAuthKeyRef.current !== nextKey) {
      prevAuthKeyRef.current = nextKey;
      clearSwrCache();
    }
    if (!authLoaded || !hasTerminalAccess) return;
    return scheduleIdle(() => {
      void fetchDiscoverProjects({ subtab: 'featured', pool: 'selected' }, 'zh').catch(() => {});
      void fetchDiscoverProjects({ subtab: 'featured', pool: 'observation' }, 'zh').catch(() => {});
      void fetchHeavyweights({ play_category: 'all', chain: 'all', sort: 'evergreen' }, 'zh').catch(() => {});
      void fetchWarRoomOverview('zh').catch(() => {});
      void fetchCalendar({ chain: 'all', trackedOnly: false }, 'zh').catch(() => {});
      void fetchSignalPool({ certainty: 'all', status: 'all', limit: 60 }).catch(() => {});
      if (authMe.authenticated) {
        void fetchDeliveryChannels().catch(() => {});
        void fetchDeliveryHistory({ event_type: 'all', limit: 50 }).catch(() => {});
      }
      if (authMe.plan_tier !== 'free') {
        void fetchTrackingList('zh').catch(() => {});
      }
    }, 350);
  }, [authLoaded, authMe.authenticated, authMe.plan_tier, hasTerminalAccess]);

  useEffect(() => {
    if (!authLoaded || !authMe.authenticated || !hasTerminalAccess) { setDeliveryConnected(false); return; }
    let cancelled = false;
    fetchDeliveryChannels()
      .then((res) => { if (!cancelled) setDeliveryConnected(res.channels.some((c) => c.enabled)); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [authLoaded, authMe.plan_tier, authMe.authenticated, hasTerminalAccess]);

  const isOwner = Boolean(
    authMe.authenticated && (authMe.plan_tier === 'owner' || authMe.user?.role === 'owner' || authMe.user?.role === 'admin')
  );

  useEffect(() => {
    if (!isOwner) { setOwnerHealth(null); return; }
    let cancelled = false;
    fetchAdminRuntimeStatus().then((res) => { if (!cancelled) setOwnerHealth(res.overall_status); }).catch(() => {});
    return () => { cancelled = true; };
  }, [isOwner]);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.classList.toggle('dark', theme === 'dark');
    root.setAttribute('data-font-scale', 'md');
    root.setAttribute('data-scale', 'md');
    try { localStorage.setItem('ar_theme', theme); localStorage.setItem('ar_font_scale', 'md'); } catch { /* ignore */ }
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const syncUrlParams = useCallback((tab: NavTab, focus?: string | null, push = false) => {
    syncAppUrlParams(tab, focus, push);
  }, []);

  useEffect(() => {
    const onPop = () => {
      const next = parseInitialRoute();
      setShowLanding(next.landing);
      setAdminOpen(next.admin);
      setActiveTab(next.tab);
      setFocusHandle(next.focus);
      setTourOpen(next.tour);
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const handleOpenPushRow = useCallback((pushId?: number) => {
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab('delivery');
    if (pushId) setHighlightPushId(pushId);
    syncUrlParams('delivery', null);
  }, [syncUrlParams]);

  const handleFocusProject = useCallback((handle: string) => {
    const clean = handle.replace(/^@+/, '');
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab('discover');
    setFocusHandle(clean);
    syncUrlParams('discover', clean);
  }, [syncUrlParams]);

  const pushNotifs = usePushNotifications({
    enabled: authLoaded && hasTerminalAccess && authMe.authenticated,
    activeTab: adminOpen ? 'discover' : activeTab,
    onOpenPushRow: handleOpenPushRow,
    onFocusProject: handleFocusProject,
  });

  const handleSelectTab = useCallback((tab: NavTab) => {
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab(tab);
    if (tab === 'delivery') pushNotifs.markAllPushSeen();
    syncUrlParams(tab, null);
  }, [pushNotifs, syncUrlParams]);

  const handleOpenDiscoverWithFilter = useCallback((hubMode: DiscoverHubMode, chainSlug?: string | null) => {
    const cleanSlug = String(chainSlug || '').trim().toLowerCase() || null;
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab(hubMode === 'funding' ? 'heavyweights' : 'discover');
    setFocusHandle(null);
    setDiscoverIntent({ hubMode, chainSlug: cleanSlug, nonce: Date.now() });
    window.history.replaceState({}, '', buildDiscoverIntentUrl(hubMode, cleanSlug));
  }, []);

  const handleEnterWorkspace = useCallback((tab: NavTab = 'discover', focus: string | null = null) => {
    if (!hasTerminalAccess) {
      if (!authMe.authenticated) setAuthOpen(true);
      else setUnlockOpen(true);
      return;
    }
    const clean = focus ? focus.replace(/^@+/, '') : null;
    bareRootRef.current = false;
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab(tab);
    setFocusHandle(clean);
    syncUrlParams(tab, clean, true);
  }, [authMe.authenticated, hasTerminalAccess, syncUrlParams]);

  const handleOpenLanding = useCallback(() => {
    bareRootRef.current = false;
    setTourOpen(false);
    setAdminOpen(false);
    setShowLanding(true);
    window.history.pushState({}, '', '/landing');
  }, []);

  const handleStartTour = useCallback(() => {
    if (!hasTerminalAccess) {
      if (!authMe.authenticated) setAuthOpen(true);
      else setUnlockOpen(true);
      return;
    }
    setShowLanding(false);
    setAdminOpen(false);
    setActiveTab('discover');
    setTourOpen(true);
    syncUrlParams('discover', null, showLanding);
  }, [authMe.authenticated, hasTerminalAccess, showLanding, syncUrlParams]);

  const handleFinishTour = useCallback(() => {
    setTourOpen(false);
    setTourDone(true);
    markTourCompleted('1');
    setActiveTab('discover');
    syncUrlParams('discover', null);
    pushToast(pick('已完成新手指引，祝你早捕大毛！', 'Tour completed!'), 'success');
  }, [pick, pushToast, syncUrlParams]);

  const handleDismissTour = useCallback(() => {
    setTourOpen(false);
    setTourDone(true);
    markTourCompleted('dismissed');
  }, []);

  const handleLogout = async () => {
    try { await logoutAuth(); } catch { /* ignore */ }
    setAuthMe(GUEST_FREE_AUTH);
    setTrackingCount(0);
    setTrackingAlertDot(false);
    setAdminOpen(false);
    setTourOpen(false);
    bareRootRef.current = true;
    setShowLanding(true);
    try { window.history.pushState({}, '', '/'); } catch { /* ignore */ }
    pushToast(pick('已退出登录', 'Signed out'), 'info');
  };

  if (!authLoaded || showLanding || !hasTerminalAccess) {
    return (
      <>
        <Suspense fallback={<div className="h-full w-full flex items-center justify-center bg-[var(--bg)] text-sm text-[var(--muted)]">正在进入 Reson…</div>}>
          <LandingPage
            theme={theme}
            isAuthenticated={authMe.authenticated}
            hasAccess={hasTerminalAccess}
            userHandle={authMe.user?.x_username || authMe.user?.email || null}
            onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
            onEnterWorkspace={handleEnterWorkspace}
            onOpenAuth={() => (authMe.authenticated ? setUnlockOpen(true) : setAuthOpen(true))}
            onLogout={() => { setUnlockOpen(false); void handleLogout(); }}
            onStartTour={handleStartTour}
          />
        </Suspense>
        <AuthModal open={authOpen} onClose={() => setAuthOpen(false)} onAuthenticated={() => { void refreshAuth(); }} onToast={pushToast} />
        <CampaignUnlockModal
          open={unlockOpen}
          authenticated={authMe.authenticated}
          xUsername={authMe.user?.x_username}
          revokeReason={authMe.access?.revoke_reason}
          settings={authMe.access}
          onClose={() => setUnlockOpen(false)}
          onOpenXLogin={() => setAuthOpen(true)}
          onOpenUpgrade={() => setUpgradeOpen(true)}
          onLogout={() => { setUnlockOpen(false); void handleLogout(); }}
          onUnlocked={() => { pushToast('验证通过，欢迎进入 Reson！', 'success'); void refreshAuth().then(() => setShowLanding(false)); }}
        />
        <Suspense fallback={null}>
          {upgradeOpen && <UpgradeModal open={upgradeOpen} isAuthenticated={authMe.authenticated} onClose={() => setUpgradeOpen(false)} onRequireAuth={() => setAuthOpen(true)} onPaid={() => { void refreshAuth().then(() => setShowLanding(false)); }} onToast={pushToast} />}
        </Suspense>
        <ToastStack toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
      </>
    );
  }

  return (
    <div className="h-full flex flex-col md:flex-row overflow-hidden bg-[var(--bg)] text-[var(--ink)]">
      <SidebarNav
        activeTab={activeTab} onSelectTab={handleSelectTab}
        trackingCount={trackingCount} trackingAlertDot={trackingAlertDot}
        deliveryConnected={deliveryConnected} unreadPushCount={pushNotifs.unreadPushCount}
        authMe={authMe} theme={theme}
        onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
        onOpenSearch={() => setSearchOpen(true)} onOpenAuth={() => setAuthOpen(true)}
        onOpenUpgrade={() => setUpgradeOpen(true)}
        onOpenAdmin={() => { if (isOwner) { setAdminInitialTab('control'); setAdminOpen(true); } }}
        onStartTour={handleStartTour} onLogout={handleLogout}
      />

      <div className="flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden">
        <TopHeaderBar
          authMe={authMe} ownerHealth={ownerHealth} theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          onOpenSearch={() => setSearchOpen(true)} onOpenDelivery={() => handleSelectTab('delivery')}
          onOpenAuth={() => setAuthOpen(true)} onOpenUpgrade={() => setUpgradeOpen(true)}
          onOpenAdmin={() => { if (isOwner) { setAdminInitialTab('control'); setAdminOpen(true); } }}
          onStartTour={handleStartTour} onOpenLanding={handleOpenLanding} onLogout={handleLogout}
        />

        <div className="flex-1 min-w-0 min-h-0 flex flex-col md:pr-2.5 md:pb-2.5 overflow-hidden">
          <main className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--surface)] md:rounded-xl md:border md:border-[var(--border)] md:shadow-[var(--shadow-sm)]">
            <AppMainContent
              adminOpen={adminOpen}
              adminInitialTab={adminInitialTab}
              activeTab={activeTab}
              focusHandle={focusHandle}
              discoverIntent={discoverIntent}
              authMe={authMe}
              isOwner={isOwner}
              highlightPushId={highlightPushId}
              onCloseAdmin={() => setAdminOpen(false)}
              onOpenAdmin={() => { if (isOwner) { setAdminInitialTab('control'); setAdminOpen(true); } }}
              onFocusHandled={() => setFocusHandle(null)} onFocusProject={handleFocusProject}
              onOpenDiscoverWithFilter={handleOpenDiscoverWithFilter}
              onSelectTab={handleSelectTab} onSelectDelivery={() => handleSelectTab('delivery')}
              onTrackingDelta={(d) => setTrackingCount((c) => Math.max(0, c + d))}
              onTrackingSynced={(count, hasAlerts) => {
                setTrackingCount(count);
                if (typeof hasAlerts === 'boolean') setTrackingAlertDot(hasAlerts);
              }}
              onChannelsSynced={setDeliveryConnected} onTriggerBrowserTest={pushNotifs.triggerBrowserTestNotification}
              onMarkAllPushSeen={pushNotifs.markAllPushSeen}
              onOpenSharePoster={(it) => setPosterTarget(it)}
              onOpenCuratorBrief={() => {}}
              onOpenUpgrade={() => setUpgradeOpen(true)}
              onOpenAuth={() => setAuthOpen(true)}
              onToast={pushToast}
            />
          </main>
        </div>
      </div>

      <SearchModal open={searchOpen} onClose={() => setSearchOpen(false)} onSelectProject={handleFocusProject} onToast={pushToast} />
      <AuthModal open={authOpen} onClose={() => { resumeUpgradeAfterAuthRef.current = false; setAuthOpen(false); }} onAuthenticated={(auth) => { setAuthMe(auth); if (resumeUpgradeAfterAuthRef.current) { resumeUpgradeAfterAuthRef.current = false; if (auth.plan_tier === 'free') setUpgradeOpen(true); } }} onToast={pushToast} />
      <Suspense fallback={null}>
        {upgradeOpen && <UpgradeModal open={upgradeOpen} isAuthenticated={authMe.authenticated} onClose={() => setUpgradeOpen(false)} onRequireAuth={() => { resumeUpgradeAfterAuthRef.current = true; setAuthOpen(true); }} onPaid={() => void refreshAuth()} onToast={pushToast} />}
        {posterTarget && <SharePosterModal open item={posterTarget} onClose={() => setPosterTarget(null)} onToast={pushToast} />}
      </Suspense>
      <OnboardingTour open={tourOpen} onNavigateTab={handleSelectTab} onFinish={handleFinishTour} onDismiss={handleDismissTour} />
      <OnboardingWelcomePill
        visible={!isOwner && !tourDone && !tourOpen && !adminOpen && !searchOpen && !authOpen && !upgradeOpen && !posterTarget}
        onStartTour={handleStartTour}
        onOpenLanding={handleOpenLanding}
        onDismiss={handleDismissTour}
      />
      <PushAlertBanner
        item={!adminOpen && activeTab === 'delivery' ? null : pushNotifs.latestAlertBanner}
        v3Alert={pushNotifs.activeInAppAlert}
        onOpen={(id) => { handleOpenPushRow(id); pushNotifs.markAllPushSeen(); }}
        onDismiss={pushNotifs.dismissAlertBanner}
        onFocusProject={handleFocusProject}
        onAckV3Alert={pushNotifs.dismissInAppAlert}
      />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
