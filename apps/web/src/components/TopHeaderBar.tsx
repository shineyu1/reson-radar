import { useEffect, useRef, useState } from 'react';
import {
  Bell, ChevronDown, Compass, HelpCircle, Home, Laptop, LogOut, Moon, Search, Shield, Sparkles, Sun, User,
} from 'lucide-react';
import { useI18n } from '../lib/i18n';
import type { AuthMeResponse, ThemeMode } from '../types/api';

export interface TopHeaderBarProps {
  authMe: AuthMeResponse;
  ownerHealth?: 'healthy' | 'warning' | 'degraded' | null;
  theme: ThemeMode;
  onToggleTheme: () => void;
  onOpenSearch: () => void;
  onOpenDelivery: () => void;
  onOpenAuth: () => void;
  onOpenUpgrade: () => void;
  onOpenAdmin: () => void;
  onStartTour: () => void;
  onOpenLanding: () => void;
  onLogout: () => void;
}

export function TopHeaderBar({
  authMe,
  ownerHealth,
  theme,
  onToggleTheme,
  onOpenSearch,
  onOpenDelivery,
  onOpenAuth,
  onOpenUpgrade,
  onOpenAdmin,
  onStartTour,
  onOpenLanding,
  onLogout,
}: TopHeaderBarProps) {
  const { t, pick } = useI18n();
  const [menuOpen, setMenuOpen] = useState(false);
  const [guideOpen, setGuideOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const guideRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuOpen && !guideOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (menuOpen && menuRef.current && !menuRef.current.contains(target)) setMenuOpen(false);
      if (guideOpen && guideRef.current && !guideRef.current.contains(target)) setGuideOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen, guideOpen]);

  const isPro = authMe.plan_tier !== 'free';
  const isOwner = authMe.authenticated && (authMe.user?.role === 'owner' || authMe.plan_tier === 'owner');
  const isAdmin = isOwner || (authMe.authenticated && authMe.user?.role === 'admin');
  const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || '');
  const shortcutLabel = isMac ? '⌘K' : 'Ctrl+K';

  const tierLabel = !authMe.authenticated && isPro
    ? pick('体验 Pro', 'Preview Pro')
    : isOwner ? t('topbar.tierOwner') : isPro ? t('topbar.tierPro') : t('topbar.tierFree');

  const accountLabel = authMe.authenticated
    ? (authMe.user?.x_username ? `@${authMe.user.x_username}` : null) ||
      authMe.user?.display_name ||
      authMe.user?.email ||
      (authMe.user?.tg_username ? `@${authMe.user.tg_username}` : isOwner ? pick('站长', 'Admin') : tierLabel)
    : pick('登录', 'Sign In');
  const showInlineTierBadge = authMe.authenticated && accountLabel.toLowerCase() !== tierLabel.toLowerCase();

  const deviceSessions = authMe.authenticated
    ? authMe.device_sessions ?? { active_count: 1, max_devices: isOwner ? 99 : 2 }
    : null;

  const healthDotCls =
    ownerHealth === 'degraded'
      ? 'bg-[var(--rose)]'
      : ownerHealth === 'warning'
        ? 'bg-[var(--amber)]'
        : 'bg-[var(--green)]';

  return (
    <header
      data-testid="top-header-bar"
      className="hidden md:flex h-12 shrink-0 items-center justify-between gap-4 pr-3 pl-0.5 bg-[var(--bg)] select-none"
    >
      {/* Left: Clean Global Search Bar (Moni / Linear style) */}
      <button
        type="button"
        data-testid="topbar-search-btn"
        onClick={onOpenSearch}
        title={pick('搜索项目 / @账号', 'Search projects')}
        className="w-[280px] lg:w-[340px] h-8 rounded-lg bg-[var(--surface)] border border-[var(--border)] hover:border-[var(--brand-border)] px-3 flex items-center justify-between gap-2 text-[12.5px] text-[var(--muted)] active:scale-[0.99] ar-ease"
      >
        <span className="inline-flex items-center gap-2 min-w-0">
          <Search size={13.5} strokeWidth={1.7} className="shrink-0 text-[var(--muted)]" />
          <span className="truncate">{pick('搜索项目、@账号或赛道…', 'Search projects or @handles…')}</span>
        </span>
        <kbd className="rounded bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] leading-none mono-num text-[var(--muted)] shrink-0">
          {shortcutLabel}
        </kbd>
      </button>

      {/* Right: Upgrade Pro + Theme Switch + Owner Admin + Account Dropdown */}
      <div className="flex items-center gap-2 shrink-0">
        {authMe.plan_tier === 'free' && (
          <button
            type="button"
            data-testid="topbar-upgrade-btn"
            onClick={onOpenUpgrade}
            className="h-8 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[12.5px] font-medium inline-flex items-center gap-1.5 hover:opacity-90 active:scale-[0.98] ar-ease"
          >
            <Sparkles size={13} strokeWidth={1.75} />
            <span>{t('topbar.upgrade')}</span>
          </button>
        )}

        <div className="relative" ref={guideRef}>
          <button
            type="button"
            data-testid="topbar-guide-btn"
            onClick={() => setGuideOpen((v) => !v)}
            title={pick('新手指引与产品首页', 'Onboarding guide & home')}
            aria-label={pick('新手指引与产品首页', 'Onboarding guide & home')}
            className={`h-8 w-8 rounded-lg border inline-flex items-center justify-center active:scale-[0.97] ar-ease ${
              guideOpen
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)]'
            }`}
          >
            <HelpCircle size={14.5} strokeWidth={1.75} />
          </button>

          {guideOpen && (
            <div
              data-testid="topbar-guide-dropdown"
              className="absolute top-full right-0 mt-1.5 w-72 rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-2 shadow-[var(--shadow-lg)] z-50 space-y-1.5"
            >
              <div className="px-2.5 py-2 rounded-lg bg-[var(--surface-sub)]/80 border border-[var(--border-soft)] space-y-1">
                <div className="text-[11px] font-semibold text-[var(--ink)]">
                  {pick('3 步上手工作台', '3-step quick start')}
                </div>
                <ol className="m-0 pl-4 space-y-1 text-[11px] leading-relaxed text-[var(--muted)]">
                  <li>{pick('在「项目发现」勾选「只看精选」扫早鸟', 'Enable Curated in Discover to scan early gems')}</li>
                  <li>{pick('看中项目点「+ 追踪」，在「我的跟进」管理', 'Click + Track to manage projects in Tracking')}</li>
                  <li>{pick('去「通知提醒」点「⚙ 通知设置」开桌面通知 / 飞书（TG 待开放）', 'Open Notification Settings for Browser / Feishu (TG soon)')}</li>
                </ol>
              </div>
              <div className="space-y-0.5">
                <button
                  type="button"
                  data-testid="guide-menu-start-tour"
                  onClick={() => { setGuideOpen(false); onStartTour(); }}
                  className="w-full h-9 px-2.5 rounded-lg text-xs font-medium text-[var(--ink)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand)] flex items-center gap-2 ar-ease"
                >
                  <Compass size={13.5} className="text-[var(--brand)] shrink-0" />
                  <span>{pick('交互式新手指引 (3 步)', 'Interactive Tour (3 steps)')}</span>
                </button>
                <button
                  type="button"
                  data-testid="guide-menu-open-landing"
                  onClick={() => { setGuideOpen(false); onOpenLanding(); }}
                  className="w-full h-9 px-2.5 rounded-lg text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] flex items-center gap-2 ar-ease"
                >
                  <Home size={13.5} className="text-[var(--muted)] shrink-0" />
                  <span>{pick('产品首页 (Landing)', 'Product Landing Page')}</span>
                </button>
              </div>
            </div>
          )}
        </div>

        <button
          type="button"
          data-testid="topbar-theme-toggle"
          onClick={onToggleTheme}
          title={theme === 'dark' ? pick('切换到浅色模式', 'Switch to Light') : pick('切换到深色模式', 'Switch to Dark')}
          aria-label={theme === 'dark' ? t('topbar.themeLight') : t('topbar.themeDark')}
          className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center justify-center active:scale-[0.97] ar-ease"
        >
          {theme === 'dark' ? <Sun size={14.5} strokeWidth={1.7} /> : <Moon size={14.5} strokeWidth={1.7} />}
        </button>

        {isOwner && (
          <button
            type="button"
            data-testid="topbar-admin-btn"
            onClick={onOpenAdmin}
            title={t('topbar.adminConsole')}
            className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 active:scale-[0.98] ar-ease"
          >
            <Shield size={13.5} strokeWidth={1.7} className="text-[var(--brand)] shrink-0" />
            <span>{pick('站长后台', 'Admin')}</span>
            <span className={`ar-dot ${healthDotCls}`} />
          </button>
        )}

        <div className="relative" ref={menuRef}>
          <button
            type="button"
            data-testid="topbar-auth-menu-btn"
            onClick={() => setMenuOpen((v) => !v)}
            className="h-8 pl-2 pr-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] inline-flex items-center gap-2 active:scale-[0.98] ar-ease"
          >
            {authMe.authenticated && authMe.user?.x_avatar_url ? (
              <img
                src={authMe.user.x_avatar_url}
                alt={accountLabel}
                className="h-5 w-5 rounded-full object-cover border border-[var(--border)] shrink-0"
              />
            ) : (
              <span className="h-5 w-5 rounded-full bg-[var(--surface-sub)] border border-[var(--border)] inline-flex items-center justify-center text-[var(--muted)] shrink-0">
                <User size={11.5} strokeWidth={1.75} />
              </span>
            )}
            <span className="text-[12.5px] font-medium text-[var(--ink)] max-w-[130px] truncate">{accountLabel}</span>
            {showInlineTierBadge && (
              <span
                data-testid="topbar-plan-badge"
                className="rounded bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] leading-none font-medium text-[var(--ink-2)]"
              >
                {tierLabel}
              </span>
            )}
            <ChevronDown size={12.5} strokeWidth={1.7} className="text-[var(--muted)] shrink-0" />
          </button>

          {menuOpen && (
            <div
              data-testid="topbar-account-dropdown"
              className="absolute top-full right-0 mt-1.5 w-56 rounded-xl border border-[var(--border)] bg-[var(--surface-elev)] p-1.5 shadow-[var(--shadow-lg)] z-50 space-y-0.5"
            >
              <div className="px-2.5 py-2 border-b border-[var(--border-soft)] space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[var(--ink)] truncate">
                    {authMe.authenticated ? accountLabel : pick('游客模式', 'Guest')}
                  </span>
                  <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-2)] shrink-0">
                    {tierLabel}
                  </span>
                </div>
                <div className="text-[11px] text-[var(--muted)]">
                  {authMe.user?.expires_at
                    ? `${t('topbar.expiresAt')}: ${authMe.user.expires_at.slice(0, 10)}`
                    : pick('免钱包安全浏览', 'Wallet-free access')}
                </div>
                {deviceSessions && (
                  <div
                    data-testid="account-device-sessions"
                    className="inline-flex items-center gap-1 text-[11px] mono-num text-[var(--muted)]"
                  >
                    <Laptop size={11} />
                    <span>
                      {pick(
                        `在线设备 ${deviceSessions.active_count}/${deviceSessions.max_devices}`,
                        `Devices ${deviceSessions.active_count}/${deviceSessions.max_devices}`,
                      )}
                    </span>
                  </div>
                )}
              </div>

              {!authMe.authenticated && (
                <button
                  type="button"
                  data-testid="menu-signin-btn"
                  onClick={() => { setMenuOpen(false); onOpenAuth(); }}
                  className="w-full h-8 px-2.5 rounded-lg text-xs font-medium text-[var(--brand)] hover:bg-[var(--brand-soft)] flex items-center gap-2 ar-ease"
                >
                  <User size={13} />
                  <span>{t('topbar.login')}</span>
                </button>
              )}

              <button
                type="button"
                onClick={() => { setMenuOpen(false); onOpenUpgrade(); }}
                className="w-full h-8 px-2.5 rounded-lg text-xs text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] flex items-center gap-2 ar-ease"
              >
                <Sparkles size={13} className="text-[var(--brand)]" />
                <span>{t('topbar.upgrade')}</span>
              </button>

              <button
                type="button"
                onClick={() => { setMenuOpen(false); onOpenDelivery(); }}
                className="w-full h-8 px-2.5 rounded-lg text-xs text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] flex items-center gap-2 ar-ease"
              >
                <Bell size={13} className="text-[var(--muted)]" />
                <span>{t('topbar.deliveryCenter')}</span>
              </button>

              {isAdmin && (
                <button
                  type="button"
                  data-testid="menu-admin-btn"
                  onClick={() => { setMenuOpen(false); onOpenAdmin(); }}
                  className="w-full h-8 px-2.5 rounded-lg text-xs text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)] flex items-center gap-2 ar-ease"
                >
                  <Shield size={13} className="text-[var(--brand)]" />
                  <span>{t('topbar.adminConsole')}</span>
                </button>
              )}

              {authMe.authenticated && (
                <button
                  type="button"
                  onClick={() => { setMenuOpen(false); onLogout(); }}
                  className="w-full h-8 px-2.5 rounded-lg text-xs text-[var(--rose)] hover:bg-[var(--rose-soft)] flex items-center gap-2 ar-ease"
                >
                  <LogOut size={13} />
                  <span>{t('topbar.logout')}</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
