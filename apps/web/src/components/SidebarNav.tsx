import { useEffect, useState } from 'react';
import {
  Bell, Bookmark, CalendarDays, Compass, Lock,
  MessageSquarePlus, PanelLeftClose, PanelLeftOpen, type LucideIcon,
} from 'lucide-react';
import { useI18n, type DictKey } from '../lib/i18n';
import type { AuthMeResponse, NavTab, ThemeMode } from '../types/api';
import { MobileNavHeader } from './MobileNavHeader';
import { ResonMark } from './ResonMark';

export interface SidebarNavProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  trackingCount: number;
  trackingAlertDot: boolean;
  deliveryConnected?: boolean;
  unreadPushCount?: number;
  authMe: AuthMeResponse;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenSearch: () => void;
  onOpenAuth: () => void;
  onOpenUpgrade: () => void;
  onOpenAdmin: () => void;
  onStartTour?: () => void;
  onLogout?: () => void;
}

interface SidebarNavItem {
  id: NavTab;
  matchTabs: NavTab[];
  labelKey: DictKey;
  Icon: LucideIcon;
}

const COLLAPSE_KEY = 'ar_sidebar_collapsed';

const DISCOVERY_ITEMS: SidebarNavItem[] = [
  { id: 'discover', matchTabs: ['discover', 'heavyweights', 'meme', 'launchpads', 'radar', 'warroom'], labelKey: 'nav.discover', Icon: Compass },
  { id: 'calendar', matchTabs: ['calendar'], labelKey: 'nav.calendar', Icon: CalendarDays },
];

const TOOL_ITEMS: SidebarNavItem[] = [
  { id: 'tracking', matchTabs: ['tracking'], labelKey: 'nav.tracking', Icon: Bookmark },
  { id: 'delivery', matchTabs: ['delivery'], labelKey: 'nav.delivery', Icon: Bell },
];

const FOOTER_ITEMS: SidebarNavItem[] = [
  { id: 'feedback', matchTabs: ['feedback'], labelKey: 'nav.feedback', Icon: MessageSquarePlus },
];

export function SidebarNav({
  activeTab,
  onSelectTab,
  trackingCount,
  trackingAlertDot,
  deliveryConnected = false,
  unreadPushCount = 0,
  authMe,
  theme,
  onToggleTheme,
  onOpenSearch,
  onOpenAuth,
  onOpenUpgrade,
  onOpenAdmin,
  onStartTour,
  onLogout,
}: SidebarNavProps) {
  const { t, pick } = useI18n();
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(COLLAPSE_KEY) === '1';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0');
    } catch {
      /* ignore */
    }
  }, [collapsed]);

  const isPro = authMe.plan_tier !== 'free';
  const isOwner = authMe.authenticated && (authMe.user?.role === 'owner' || authMe.plan_tier === 'owner');
  const tierLabel = !authMe.authenticated && isPro
    ? pick('体验 Pro', 'Preview Pro')
    : isOwner ? t('topbar.tierOwner') : isPro ? t('topbar.tierPro') : t('topbar.tierFree');

  const renderNavBtn = ({ id, matchTabs, labelKey, Icon }: SidebarNavItem) => {
    const active = matchTabs.includes(activeTab);
    return (
      <button
        key={id}
        type="button"
        data-testid={`nav-tab-${id}`}
        title={collapsed ? t(labelKey) : undefined}
        onClick={() => onSelectTab(id)}
        className={`w-full h-10 rounded-xl border flex items-center text-[14.5px] tracking-[-0.01em] active:scale-[0.985] ar-ease ${
          collapsed ? 'justify-center px-0' : 'justify-between px-3 gap-2'
        } ${
          active
            ? 'bg-[var(--brand-soft)] border-[var(--brand-border)]/60 text-[var(--brand)] font-semibold'
            : 'border-transparent text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
        }`}
      >
        <span className="inline-flex items-center gap-3 min-w-0">
          <Icon
            size={17}
            strokeWidth={active ? 2 : 1.75}
            className={active ? 'text-[var(--brand)] shrink-0' : 'text-[var(--muted)] shrink-0'}
          />
          {!collapsed && <span className="truncate">{t(labelKey)}</span>}
        </span>

        {!collapsed && id === 'tracking' && !isPro && <Lock size={12} className="text-[var(--muted-2)] shrink-0" />}
        {!collapsed && id === 'tracking' && isPro && (trackingCount > 0 || trackingAlertDot) && (
          <span className="inline-flex items-center gap-1 shrink-0">
            {trackingCount > 0 && (
              <span className="rounded-md bg-[var(--surface-sub)] px-1.5 py-0.5 text-[11px] leading-none font-semibold mono-num text-[var(--ink-2)]">
                {trackingCount}
              </span>
            )}
            {trackingAlertDot && <span data-testid="tracking-alert-dot" className="ar-dot bg-[var(--rose)]" />}
          </span>
        )}

        {!collapsed && id === 'delivery' && !isPro && <Lock size={12} className="text-[var(--muted-2)] shrink-0" />}
        {!collapsed && id === 'delivery' && isPro && unreadPushCount > 0 && (
          <span
            data-testid="delivery-unread-badge"
            className="rounded-full bg-[var(--rose)] px-1.5 py-0.5 text-[10px] leading-none font-semibold mono-num text-white shrink-0"
          >
            {unreadPushCount > 99 ? '99+' : unreadPushCount}
          </span>
        )}
        {!collapsed && id === 'delivery' && isPro && unreadPushCount === 0 && deliveryConnected && (
          <span data-testid="delivery-connected-dot" className="ar-dot bg-[var(--green)] shrink-0" />
        )}
      </button>
    );
  };

  return (
    <>
      <aside
        data-testid="sidebar-nav"
        className={`hidden md:flex flex-col shrink-0 bg-[var(--bg)] select-none transition-[width] duration-200 ease-out ${
          collapsed ? 'w-[64px]' : 'w-[212px]'
        }`}
      >
        <div className={`h-12 flex items-center shrink-0 ${collapsed ? 'justify-center px-2' : 'justify-between px-3.5'}`}>
          <button
            type="button"
            onClick={() => onSelectTab('discover')}
            className="flex items-center gap-2.5 min-w-0 hover:opacity-90 ar-ease"
            title="Reson"
          >
            <ResonMark size={28} />
            {!collapsed && (
              <span className="text-[17px] font-bold tracking-[-0.03em] text-[var(--ink)] truncate">
                Reson
              </span>
            )}
          </button>
          {!collapsed && (
            <button
              type="button"
              data-testid="sidebar-collapse-btn"
              onClick={() => setCollapsed(true)}
              title={pick('收起侧边栏', 'Collapse')}
              className="h-7 w-7 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              <PanelLeftClose size={15} strokeWidth={1.7} />
            </button>
          )}
        </div>

        {collapsed && (
          <div className="px-2 pb-2 flex justify-center">
            <button
              type="button"
              data-testid="sidebar-collapse-btn"
              onClick={() => setCollapsed(false)}
              title={pick('展开侧边栏', 'Expand')}
              className="h-8 w-8 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              <PanelLeftOpen size={15} strokeWidth={1.7} />
            </button>
          </div>
        )}

        <nav aria-label={pick('主导航', 'Main navigation')} className="flex-1 overflow-y-auto px-2.5 pt-3 pb-3 flex flex-col justify-between gap-4">
          <div className="space-y-4">
            <div className="space-y-1">
              {!collapsed && (
                <div className="px-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted-2)]">
                  {pick('发现', 'Discover')}
                </div>
              )}
              {DISCOVERY_ITEMS.map(renderNavBtn)}
            </div>

            <div className="space-y-1 pt-2 border-t border-[var(--border-soft)]">
              {!collapsed && (
                <div className="px-3 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--muted-2)]">
                  {pick('工具', 'Workspace')}
                </div>
              )}
              {TOOL_ITEMS.map(renderNavBtn)}
            </div>
          </div>

          <div className="pt-2.5 border-t border-[var(--border-soft)] space-y-1">
            {FOOTER_ITEMS.map(({ id, matchTabs, labelKey, Icon }) => {
              const active = matchTabs.includes(activeTab);
              return (
                <button
                  key={id}
                  type="button"
                  data-testid={`nav-tab-${id}`}
                  title={collapsed ? t(labelKey) : undefined}
                  onClick={() => onSelectTab(id)}
                  className={`w-full h-9 rounded-lg flex items-center text-[13px] ar-ease ${
                    collapsed ? 'justify-center px-0' : 'px-3 gap-2.5'
                  } ${
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                      : 'text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] font-medium'
                  }`}
                >
                  <Icon size={15} strokeWidth={active ? 2 : 1.75} className="shrink-0" />
                  {!collapsed && <span className="truncate">{t(labelKey)}</span>}
                </button>
              );
            })}
          </div>
        </nav>
      </aside>

      <MobileNavHeader
        activeTab={activeTab}
        onSelectTab={onSelectTab}
        trackingAlertDot={trackingAlertDot}
        unreadPushCount={unreadPushCount}
        authMe={authMe}
        isPro={isPro}
        isOwner={isOwner}
        tierLabel={tierLabel}
        theme={theme}
        onToggleTheme={onToggleTheme}
        onOpenSearch={onOpenSearch}
        onOpenAuth={onOpenAuth}
        onOpenUpgrade={onOpenUpgrade}
        onOpenAdmin={onOpenAdmin}
        onStartTour={onStartTour}
        onLogout={onLogout}
      />
    </>
  );
}
