import { useEffect, useState } from 'react';
import { motion, useReducedMotion } from 'framer-motion';
import { ArrowRight, Compass, LogOut, Moon, Sun } from 'lucide-react';
import { adaptCalendarResponse, adaptOracleResponse } from '../lib/adapters-domain';
import { adaptProjectSummary } from '../lib/api-adapters';
import { ResonMark } from '../components/ResonMark';
import { LandingChainMarquee } from '../components/landing/LandingChainMarquee';
import { LandingLiveStage } from '../components/landing/LandingLiveStage';
import { LandingProofAndFlow } from '../components/landing/LandingProofAndFlow';
import { LandingResonanceEngine } from '../components/landing/LandingResonanceEngine';
import { LandingTrustAndFaq } from '../components/landing/LandingTrustAndFaq';
import { LandingEarlyUsersWall } from '../components/landing/LandingEarlyUsersWall';
import { fetchLandingShowcase } from '../lib/campaign-api';
import { LANDING_COPY, resolveLandingLang, type LandingLang } from '../lib/landing-copy';
import type { CalendarResponse, NavTab, OracleResponse, ProjectSummary, ThemeMode } from '../types/api';

interface LandingPageProps {
  theme: ThemeMode;
  lang?: LandingLang;
  isAuthenticated?: boolean;
  hasAccess?: boolean;
  userHandle?: string | null;
  onToggleTheme: () => void;
  onEnterWorkspace: (tab?: NavTab, focus?: string | null) => void;
  onOpenAuth?: () => void;
  onLogout?: () => void;
  onStartTour: () => void;
}

export default function LandingPage({
  theme,
  lang: requestedLang,
  isAuthenticated = false,
  hasAccess = false,
  userHandle = null,
  onToggleTheme,
  onEnterWorkspace,
  onOpenAuth,
  onLogout,
  onStartTour,
}: LandingPageProps) {
  const reduced = useReducedMotion();
  const activeLang = resolveLandingLang(requestedLang);
  const copy = LANDING_COPY[activeLang];

  const [scrolled, setScrolled] = useState(false);
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [calendar, setCalendar] = useState<CalendarResponse | null>(null);
  const [oracle, setOracle] = useState<OracleResponse | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    fetchLandingShowcase(activeLang)
      .then((res) => {
        if (cancelled) return;
        const rawProjs = Array.isArray(res.projects) ? res.projects : [];
        setProjects(rawProjs.map((p) => adaptProjectSummary(p as Record<string, unknown>)));
        if (res.calendar && typeof res.calendar === 'object') {
          setCalendar(adaptCalendarResponse(res.calendar as Record<string, unknown>));
        }
        if (res.oracle && typeof res.oracle === 'object') {
          setOracle(adaptOracleResponse(res.oracle as Record<string, unknown>));
        }
        setLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLoading(false);
      });
    return () => { cancelled = true; };
  }, [activeLang]);

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrolled(e.currentTarget.scrollTop > 18);
  };

  const proofs = oracle?.early_capture_proofs ?? [];
  const risksAvoided = oracle?.denominator?.risks_avoided ?? 3509;
  const isDark = theme === 'dark';

  const navCtaLabel = isAuthenticated
    ? hasAccess
      ? activeLang === 'en' ? 'Enter Terminal' : '进入工作台'
      : activeLang === 'en' ? 'Complete Unlock' : '完成解锁'
    : copy.nav.enterBtn;
  const heroCtaLabel = isAuthenticated
    ? hasAccess
      ? activeLang === 'en' ? 'Enter Terminal' : '进入工作台'
      : activeLang === 'en' ? 'Complete Unlock' : '完成互动 · 免费解锁'
    : copy.hero.primaryCta;

  return (
    <div
      data-testid="landing-page"
      data-landing-lang={activeLang}
      onScroll={handleScroll}
      className="h-full w-full overflow-y-auto bg-[var(--bg)] text-[var(--ink)] relative scroll-smooth"
    >
      {/* Ambient Resonance Aperture Field: Architectural Dot Matrix + Concentric Rings + Horizon Wash */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 h-[780px] overflow-hidden">
        <div
          className="absolute inset-0"
          style={{
            backgroundImage: isDark
              ? 'radial-gradient(rgba(255, 255, 255, 0.065) 1px, transparent 1px)'
              : 'radial-gradient(rgba(15, 17, 23, 0.065) 1px, transparent 1px)',
            backgroundSize: '28px 28px',
            WebkitMaskImage: 'radial-gradient(ellipse 75% 65% at 50% 18%, #000 15%, transparent 100%)',
            maskImage: 'radial-gradient(ellipse 75% 65% at 50% 18%, #000 15%, transparent 100%)',
          }}
        />
        <div
          className="absolute inset-0"
          style={{
            background: isDark
              ? 'radial-gradient(62% 48% at 50% 0%, rgba(139, 116, 255, 0.22) 0%, rgba(52, 211, 153, 0.07) 44%, rgba(11, 12, 16, 0) 100%)'
              : 'radial-gradient(62% 48% at 50% 0%, rgba(110, 86, 207, 0.14) 0%, rgba(16, 185, 129, 0.05) 44%, rgba(247, 248, 250, 0) 100%)',
          }}
        />
        <svg
          viewBox="0 0 1200 600"
          fill="none"
          className="absolute left-1/2 -translate-x-1/2 -top-20 w-[1120px] max-w-none opacity-60"
          style={reduced ? undefined : { animation: 'ar-aperture-breathe 7.5s ease-in-out infinite' }}
        >
          <circle cx="600" cy="220" r="190" stroke={isDark ? 'rgba(139,116,255,0.16)' : 'rgba(110,86,207,0.14)'} strokeWidth="1" />
          <circle cx="600" cy="220" r="320" stroke={isDark ? 'rgba(139,116,255,0.10)' : 'rgba(110,86,207,0.09)'} strokeWidth="1" strokeDasharray="4 8" />
          <circle cx="600" cy="220" r="460" stroke={isDark ? 'rgba(52,211,153,0.08)' : 'rgba(5,150,105,0.08)'} strokeWidth="1" />
        </svg>
      </div>

      {/* Single-Line Top Navbar (borderless at rest, frosted separation on scroll) */}
      <header
        data-testid="landing-navbar"
        className={`sticky top-0 z-40 transition-[background-color,border-color] duration-200 ${
          scrolled
            ? 'bg-[var(--bg)]/85 backdrop-blur-md border-b border-[var(--border-soft)]'
            : 'bg-transparent border-b border-transparent'
        }`}
      >
        <div className="max-w-[1160px] mx-auto px-6 h-16 flex items-center justify-between gap-6">
          <a
            href="#top"
            className="flex items-center gap-2.5 text-[20px] font-bold tracking-[-0.035em] text-[var(--ink)] shrink-0"
          >
            <ResonMark size={28} />
            <span>Reson</span>
          </a>

          <nav aria-label={copy.nav.ariaLabel} className="hidden md:flex items-center gap-7 text-[14px] font-medium text-[var(--ink-2)]">
            <a href="#engine" className="hover:text-[var(--ink)] ar-ease">{copy.nav.engine}</a>
            <a href="#proof" className="hover:text-[var(--ink)] ar-ease">{copy.nav.proof}</a>
            <a href="#workflow" className="hover:text-[var(--ink)] ar-ease">{copy.nav.workflow}</a>
            <a href="#charter" className="hover:text-[var(--ink)] ar-ease">{copy.nav.trust}</a>
            <a href="#faq" className="hover:text-[var(--ink)] ar-ease">{copy.nav.faq}</a>
          </nav>

          <div className="flex items-center gap-2.5 shrink-0">
            <button
              type="button"
              data-testid="landing-theme-toggle"
              onClick={onToggleTheme}
              title={isDark ? copy.nav.toLightTitle : copy.nav.toDarkTitle}
              className="h-9 w-9 rounded-lg border border-[var(--border)] bg-[var(--surface)]/80 hover:bg-[var(--hover)] text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center justify-center ar-ease"
            >
              {isDark ? <Sun size={15} strokeWidth={1.7} /> : <Moon size={15} strokeWidth={1.7} />}
            </button>
            {isAuthenticated && onLogout ? (
              <button
                type="button"
                data-testid="landing-nav-logout-btn"
                onClick={onLogout}
                title={activeLang === 'en' ? 'Sign out / switch account' : '退出当前账号 / 切换账号'}
                className="h-9 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)]/85 hover:bg-[var(--hover)] text-[13px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease whitespace-nowrap"
              >
                {userHandle && <span className="max-w-[110px] truncate text-[var(--ink)]">@{userHandle.replace(/^@+/, '')}</span>}
                <LogOut size={13} strokeWidth={1.8} />
                <span>{activeLang === 'en' ? 'Sign out' : '退出'}</span>
              </button>
            ) : (
              !isAuthenticated && onOpenAuth && (
                <button
                  type="button"
                  data-testid="landing-nav-login-btn"
                  onClick={onOpenAuth}
                  className="h-9 px-3.5 rounded-lg border border-[var(--border)] bg-[var(--surface)]/85 hover:bg-[var(--hover)] text-[14px] font-medium text-[var(--ink)] ar-ease whitespace-nowrap"
                >
                  {activeLang === 'en' ? 'Sign In' : '登录'}
                </button>
              )
            )}
            <button
              type="button"
              data-testid="landing-nav-enter-btn"
              onClick={() => onEnterWorkspace('discover')}
              className="h-9 px-4 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[14px] font-medium hover:opacity-90 active:scale-[0.98] ar-ease whitespace-nowrap"
            >
              {navCtaLabel}
            </button>
          </div>
        </div>
      </header>

      {/* Main Storytelling Flow */}
      <main id="top" className="relative z-10">
        {/* Act 1: Monumental User-First Hero + Live Kinetic Terminal Stage + 48-Chain Marquee */}
        <section className="pt-14 sm:pt-20 pb-16 sm:pb-24 px-6">
          <div className="max-w-[960px] mx-auto text-center">
            <motion.h1
              initial={reduced ? false : { opacity: 0, y: 18 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
              className="ar-heading font-bold tracking-[-0.04em] text-[var(--ink)] m-0 leading-[1.08]"
              style={{ fontSize: 'clamp(2.15rem, 5.2vw, 4.35rem)' }}
            >
              <span className="inline-block">{copy.hero.headlineLine1}</span>
              <span
                className="inline-block bg-clip-text text-transparent"
                style={{
                  backgroundImage: isDark
                    ? 'linear-gradient(115deg, #F5F6FA 12%, #B8A9FF 62%, #34D399 100%)'
                    : 'linear-gradient(115deg, #0F1117 12%, #6E56CF 64%, #059669 100%)',
                }}
              >
                {copy.hero.headlineLine2}
              </span>
            </motion.h1>

            <motion.p
              initial={reduced ? false : { opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.48, delay: 0.08, ease: [0.22, 1, 0.36, 1] }}
              className="mt-6 max-w-[640px] mx-auto text-[16px] sm:text-[18px] leading-relaxed text-[var(--ink-2)] m-0"
            >
              {copy.hero.subtitle}
            </motion.p>

            <motion.div
              initial={reduced ? false : { opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.44, delay: 0.16, ease: [0.22, 1, 0.36, 1] }}
              className="mt-9 flex items-center justify-center gap-5 flex-wrap"
            >
              <button
                type="button"
                data-testid="landing-hero-enter-btn"
                onClick={() => onEnterWorkspace('discover')}
                className="ar-cta-sheen h-12 px-7 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[15px] font-semibold inline-flex items-center gap-2 hover:opacity-95 active:scale-[0.98] ar-ease shadow-[var(--shadow-lg)]"
              >
                <Compass size={17} strokeWidth={1.9} />
                <span>{heroCtaLabel}</span>
              </button>

              <button
                type="button"
                data-testid="landing-hero-tour-btn"
                onClick={onStartTour}
                className="h-12 px-2 text-[15px] font-medium text-[var(--ink-2)] hover:text-[var(--brand)] inline-flex items-center gap-1.5 ar-ease"
              >
                <span>{copy.hero.tourCta}</span>
                <ArrowRight size={16} />
              </button>
            </motion.div>
          </div>

          <motion.div
            initial={reduced ? false : { opacity: 0, y: 24 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.56, delay: 0.22, ease: [0.22, 1, 0.36, 1] }}
            className="mt-14 sm:mt-16"
          >
            <LandingLiveStage
              projects={projects}
              calendar={calendar}
              proofs={proofs}
              loading={loading}
              copy={copy.stage}
              onEnterWorkspace={onEnterWorkspace}
            />
          </motion.div>

          <LandingChainMarquee label={copy.marquee.label} onEnterWorkspace={onEnterWorkspace} />
        </section>

        {/* Act 2: Interactive Signal-to-Noise Animated Beam Engine */}
        <LandingResonanceEngine
          copy={copy.engine}
          proofs={proofs}
          risksAvoided={risksAvoided}
          onEnterWorkspace={onEnterWorkspace}
        />

        {/* Act 3 & 4: Real Verifiable Track Record + 5-Minute Daily Flow */}
        <LandingProofAndFlow
          oracle={oracle}
          proofs={proofs}
          copy={copy}
          onEnterWorkspace={onEnterWorkspace}
          onStartTour={onStartTour}
        />

        {/* Act 5 & 6: Four User-First Trust Principles + FAQ */}
        <LandingTrustAndFaq charter={copy.charter} faq={copy.faq} />

        {/* Early Supporter Avatar Bubble Wall */}
        <LandingEarlyUsersWall />

        {/* Closing Atmospheric CTA Band */}
        <section className="relative py-24 sm:py-28 border-t border-[var(--border-soft)] overflow-hidden">
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            style={{
              background: isDark
                ? 'radial-gradient(55% 75% at 50% 100%, rgba(139, 116, 255, 0.16) 0%, rgba(52, 211, 153, 0.05) 48%, transparent 100%)'
                : 'radial-gradient(55% 75% at 50% 100%, rgba(110, 86, 207, 0.11) 0%, rgba(16, 185, 129, 0.04) 48%, transparent 100%)',
            }}
          />
          <div className="relative z-10 max-w-[740px] mx-auto px-6 text-center space-y-6">
            <h2 className="ar-heading text-[30px] sm:text-[40px] font-bold tracking-[-0.035em] text-[var(--ink)] m-0 leading-[1.12]">
              {copy.closing.heading}
            </h2>
            <p className="text-[16px] leading-relaxed text-[var(--ink-2)] m-0">
              {copy.closing.subtitle}
            </p>
            <div className="pt-2 flex items-center justify-center gap-5 flex-wrap">
              <button
                type="button"
                data-testid="landing-footer-enter-btn"
                onClick={() => onEnterWorkspace('discover')}
                className="ar-cta-sheen h-12 px-7 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] text-[15px] font-semibold inline-flex items-center gap-2 hover:opacity-95 active:scale-[0.98] ar-ease shadow-[var(--shadow-lg)]"
              >
                <span>{heroCtaLabel}</span>
                <ArrowRight size={16} />
              </button>
              <button
                type="button"
                onClick={onStartTour}
                className="h-12 px-2 text-[15px] font-medium text-[var(--ink-2)] hover:text-[var(--brand)] ar-ease"
              >
                {copy.closing.tourCta}
              </button>
            </div>
          </div>
        </section>
      </main>

      {/* Clean Single-Line Footer */}
      <footer className="border-t border-[var(--border-soft)] py-8 px-6">
        <div className="max-w-[1140px] mx-auto flex flex-col sm:flex-row items-center justify-between gap-4 text-[13px] text-[var(--muted)]">
          <div className="flex items-center gap-2.5">
            <ResonMark size={24} />
            <span className="font-semibold text-[var(--ink)]">Reson</span>
            <span>· {copy.footer.tagline}</span>
          </div>
          <div className="flex items-center gap-5 flex-wrap">
            <button type="button" onClick={() => onEnterWorkspace('discover')} className="hover:text-[var(--ink)] ar-ease">
              {copy.footer.discover}
            </button>
            <button type="button" onClick={() => onEnterWorkspace('calendar')} className="hover:text-[var(--ink)] ar-ease">
              {copy.footer.calendar}
            </button>
            <button type="button" onClick={() => onEnterWorkspace('tracking')} className="hover:text-[var(--ink)] ar-ease">
              {copy.footer.heavyweights}
            </button>
            <button type="button" onClick={() => onEnterWorkspace('delivery')} className="hover:text-[var(--ink)] ar-ease">
              {copy.footer.oracle}
            </button>
            <button type="button" onClick={onStartTour} className="text-[var(--brand)] hover:opacity-80 ar-ease">
              {copy.footer.tour}
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}
