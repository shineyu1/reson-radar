import { useEffect, useRef, useState } from 'react';
import {
  Bell,
  Bookmark,
  CalendarDays,
  Compass,
  HelpCircle,
  Lock,
  LogOut,
  MessageSquarePlus,
  Moon,
  MoreHorizontal,
  Search,
  Shield,
  Sparkles,
  Sun,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse, NavTab, ThemeMode } from '../types/api';
import { ResonMark } from './ResonMark';

export interface MobileNavHeaderProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  trackingAlertDot: boolean;
  unreadPushCount: number;
  authMe: AuthMeResponse;
  isPro: boolean;
  isOwner: boolean;
  tierLabel: string;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenSearch: () => void;
  onOpenAuth: () => void;
  onOpenUpgrade: () => void;
  onOpenAdmin: () => void;
  onStartTour?: () => void;
  onLogout?: () => void;
}

interface MobileTabDef {
  id: NavTab;
  matchTabs: NavTab[];
  shortZh: string;
  shortEn: string;
  fullZh: string;
  fullEn: string;
  Icon: LucideIcon;
  proOnly?: boolean;
}

const MOBILE_PRIMARY_TABS: MobileTabDef[] = [
  { id: 'discover', matchTabs: ['discover', 'heavyweights', 'meme', 'launchpads', 'radar', 'warroom'], shortZh: '发现', shortEn: 'Discover', fullZh: '项目发现', fullEn: 'Discover', Icon: Compass },
  { id: 'calendar', matchTabs: ['calendar'], shortZh: '日历', shortEn: 'Cal', fullZh: '行动日历', fullEn: 'Calendar', Icon: CalendarDays },
  { id: 'tracking', matchTabs: ['tracking'], shortZh: '跟进', shortEn: 'Track', fullZh: '我的跟进', fullEn: 'Tracking', Icon: Bookmark, proOnly: true },
];

const MOBILE_MORE_TABS: MobileTabDef[] = [
  { id: 'delivery', matchTabs: ['delivery'], shortZh: '提醒', shortEn: 'Alerts', fullZh: '通知提醒', fullEn: 'Alerts', Icon: Bell, proOnly: true },
  { id: 'feedback', matchTabs: ['feedback'], shortZh: '反馈建议', shortEn: 'Feedback', fullZh: '反馈建议', fullEn: 'Feedback', Icon: MessageSquarePlus },
];

export function MobileNavHeader({
  activeTab,
  onSelectTab,
  trackingAlertDot,
  unreadPushCount,
  authMe,
  isPro,
  isOwner,
  tierLabel,
  theme,
  onToggleTheme,
  onOpenSearch,
  onOpenAuth,
  onOpenUpgrade,
  onOpenAdmin,
  onStartTour,
  onLogout,
}: MobileNavHeaderProps) {
  const { pick } = useI18n();
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);
  const [moreDrawerOpen, setMoreDrawerOpen] = useState(false);
  const accountMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!accountMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [accountMenuOpen]);

  const isMoreActive = MOBILE_MORE_TABS.some((item) => item.matchTabs.includes(activeTab));

  return (
    <>
      <header className="md:hidden sticky top-0 z-40 shrink-0 bg-[var(--surface)] border-b border-[var(--border)]">
        <div className="h-12 px-3 flex items-center justify-between gap-2">
          <button type="button" onClick={() => onSelectTab('discover')} className="flex items-center gap-2 shrink-0">
            <ResonMark size={26} />
            <span className="text-[16px] font-bold tracking-[-0.03em] text-[var(--ink)]">Reson</span>
          </button>
          <div className="flex items-center gap-1.5 shrink-0">
            {onStartTour && (
              <button
                type="button"
                onClick={onStartTour}
                aria-label={pick('新手指引', 'Guide')}
                className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center"
              >
                <HelpCircle size={14} />
              </button>
            )}
            <button type="button" onClick={onOpenSearch} aria-label={pick('搜索', 'Search')} className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center">
              <Search size={14} />
            </button>
            <button type="button" onClick={onToggleTheme} aria-label={pick('切换主题', 'Toggle theme')} className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] inline-flex items-center justify-center">
              {theme === 'dark' ? <Sun size={14} /> : <Moon size={14} />}
            </button>
            {isOwner && (
              <button type="button" onClick={onOpenAdmin} aria-label={pick('管理后台', 'Admin')} className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--brand)] inline-flex items-center justify-center">
                <Shield size={14} />
              </button>
            )}
            {authMe.plan_tier === 'free' ? (
              <button type="button" onClick={onOpenUpgrade} className="h-8 px-2.5 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-xs font-semibold inline-flex items-center gap-1">
                <Sparkles size={12} />
                <span>Pro</span>
              </button>
            ) : (
              <div ref={accountMenuRef} className="relative">
                <button
                  type="button"
                  data-testid="mobile-account-btn"
                  onClick={() => (authMe.authenticated ? setAccountMenuOpen((v) => !v) : onOpenAuth())}
                  className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-xs font-medium text-[var(--ink)] inline-flex items-center gap-1"
                >
                  <span>{tierLabel}</span>
                </button>
                {accountMenuOpen && authMe.authenticated && (
                  <div className="absolute right-0 top-9 w-44 rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-xl py-1.5 z-50 text-xs">
                    {authMe.user?.email && (
                      <div className="px-3 py-1.5 text-[11px] text-[var(--muted)] truncate border-b border-[var(--border-soft)]">
                        {authMe.user.email}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => { setAccountMenuOpen(false); onOpenUpgrade(); }}
                      className="w-full px-3 py-2 text-left text-[var(--ink)] hover:bg-[var(--hover)] flex items-center gap-2"
                    >
                      <Sparkles size={13} className="text-[var(--brand)]" />
                      <span>{pick('会员与权益', 'Plan & Billing')}</span>
                    </button>
                    {onLogout && (
                      <button
                        type="button"
                        onClick={() => { setAccountMenuOpen(false); onLogout(); }}
                        className="w-full px-3 py-2 text-left text-[var(--rose)] hover:bg-[var(--hover)] flex items-center gap-2"
                      >
                        <LogOut size={13} />
                        <span>{pick('退出登录', 'Sign out')}</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Clean 4-slot bar: 3 primary tabs + 1 More drawer trigger (0 overflow at 375px) */}
        <nav
          aria-label={pick('移动端主导航', 'Mobile navigation')}
          data-testid="mobile-nav-bar"
          className="h-11 border-t border-[var(--border-soft)] px-1.5 grid grid-cols-4 items-center gap-1"
        >
          {MOBILE_PRIMARY_TABS.map(({ id, matchTabs, shortZh, shortEn }) => {
            const active = matchTabs.includes(activeTab);
            return (
              <button
                key={id}
                type="button"
                data-testid={`mobile-nav-tab-${id}`}
                onClick={() => { setMoreDrawerOpen(false); onSelectTab(id); }}
                className={`relative h-8 px-1 rounded-lg min-w-0 inline-flex items-center justify-center text-xs whitespace-nowrap ar-ease ${
                  active ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold' : 'text-[var(--ink-2)] font-medium'
                }`}
              >
                <span className="truncate">{pick(shortZh, shortEn)}</span>
                {id === 'tracking' && isPro && trackingAlertDot && (
                  <span className="absolute top-1 right-1.5 h-1.5 w-1.5 rounded-full bg-[var(--rose)]" />
                )}
              </button>
            );
          })}

          <button
            type="button"
            data-testid="mobile-nav-more-btn"
            aria-expanded={moreDrawerOpen}
            onClick={() => setMoreDrawerOpen((v) => !v)}
            className={`relative h-8 px-1 rounded-lg min-w-0 inline-flex items-center justify-center gap-0.5 text-xs whitespace-nowrap ar-ease ${
              isMoreActive || moreDrawerOpen
                ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                : 'text-[var(--ink-2)] font-medium'
            }`}
          >
            <MoreHorizontal size={13} className="shrink-0" />
            <span className="truncate">{pick('更多', 'More')}</span>
            {isPro && unreadPushCount > 0 && (
              <span
                data-testid="mobile-delivery-unread-badge"
                className="absolute top-0.5 right-1 rounded-full bg-[var(--rose)] px-1 text-[8.5px] leading-[13px] font-semibold mono-num text-white"
              >
                {unreadPushCount > 9 ? '9+' : unreadPushCount}
              </span>
            )}
          </button>
        </nav>
      </header>

      {/* Mobile Bottom Sheet Drawer for Secondary Tabs (Alerts / Lab / Oracle / Feedback) */}
      {moreDrawerOpen && (
        <div
          className="md:hidden fixed inset-0 z-50 flex flex-col justify-end bg-black/50 backdrop-blur-[2px]"
          onMouseDown={(e) => { if (e.target === e.currentTarget) setMoreDrawerOpen(false); }}
        >
          <div
            data-testid="mobile-more-drawer"
            className="rounded-t-2xl border-t border-[var(--border)] bg-[var(--surface-elev)] p-4 pb-6 space-y-3 shadow-2xl"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[var(--muted)]">更多功能与入口</span>
              <button
                type="button"
                aria-label="关闭菜单"
                onClick={() => setMoreDrawerOpen(false)}
                className="h-7 w-7 rounded-lg text-[var(--muted)] hover:bg-[var(--hover)] inline-flex items-center justify-center"
              >
                <X size={15} />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {MOBILE_MORE_TABS.map(({ id, matchTabs, fullZh, fullEn, Icon, proOnly }) => {
                const active = matchTabs.includes(activeTab);
                return (
                  <button
                    key={id}
                    type="button"
                    data-testid={`mobile-nav-tab-${id}`}
                    onClick={() => {
                      setMoreDrawerOpen(false);
                      onSelectTab(id);
                    }}
                    className={`h-11 px-3 rounded-xl border flex items-center justify-between gap-2 text-[13px] ar-ease ${
                      active
                        ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                        : 'border-[var(--border-soft)] bg-[var(--surface)] text-[var(--ink)] font-medium hover:bg-[var(--hover)]'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Icon size={15} className="shrink-0" />
                      <span className="truncate">{pick(fullZh, fullEn)}</span>
                    </span>
                    {proOnly && !isPro && <Lock size={12} className="text-[var(--muted-2)] shrink-0" />}
                    {id === 'delivery' && isPro && unreadPushCount > 0 && (
                      <span className="rounded-full bg-[var(--rose)] px-1.5 py-0.5 text-[10px] leading-none font-semibold mono-num text-white shrink-0">
                        {unreadPushCount > 99 ? '99+' : unreadPushCount}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
