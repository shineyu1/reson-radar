import type { AuthMeResponse, FontScale, NavTab, ThemeMode } from '../types/api';

const REF_STORAGE_KEY = 'ar_ref_code';
const REF_CODE_RE = /^[A-Za-z0-9_-]{3,32}$/;

export const GUEST_FREE_AUTH: AuthMeResponse = {
  authenticated: false,
  plan_tier: 'free',
  user: null,
};

export function sanitizeReferralCode(raw: string | null | undefined): string {
  const clean = String(raw || '').trim().replace(/^[@#]+/, '');
  return REF_CODE_RE.test(clean) ? clean.toUpperCase() : '';
}

export function getStoredReferralCode(): string {
  try {
    return sanitizeReferralCode(localStorage.getItem(REF_STORAGE_KEY));
  } catch {
    return '';
  }
}

export function setStoredReferralCode(code: string): void {
  const clean = sanitizeReferralCode(code);
  if (!clean) return;
  try {
    localStorage.setItem(REF_STORAGE_KEY, clean);
  } catch {
    /* ignore storage errors */
  }
}

export function clearStoredReferralCode(): void {
  try {
    localStorage.removeItem(REF_STORAGE_KEY);
  } catch {
    /* ignore storage errors */
  }
}

export function parseInitialRoute(): {
  tab: NavTab;
  focus: string | null;
  admin: boolean;
  landing: boolean;
  bareRoot: boolean;
  tour: boolean;
} {
  const params = new URLSearchParams(window.location.search);
  const rawTab = (params.get('tab') || '').toLowerCase();
  const rawView = (params.get('view') || '').toLowerCase();
  const pathname = window.location.pathname.toLowerCase().replace(/\/+$/, '') || '/';
  const focus = (params.get('project') || params.get('focus'))?.replace(/^@+/, '').trim() || null;
  const refParam = sanitizeReferralCode(params.get('ref'));
  if (refParam) setStoredReferralCode(refParam);

  const admin =
    rawTab === 'admin' ||
    params.get('admin') === '1' ||
    pathname.startsWith('/admin');

  const explicitLanding =
    !admin &&
    !focus &&
    (pathname === '/landing' ||
      pathname === '/welcome' ||
      pathname === '/home' ||
      rawView === 'landing' ||
      params.get('landing') === '1');

  const tour = !admin && !explicitLanding && (params.get('tour') === '1' || params.get('guide') === '1');
  const explicitApp = Boolean(admin || focus || rawTab || tour);
  const bareRoot = !explicitLanding && !explicitApp;
  const landing = explicitLanding || bareRoot;

  let tab: NavTab = 'discover';
  if (rawTab === 'heavyweights' || rawTab === 'vc') {
    tab = 'heavyweights';
  } else if (rawTab === 'radar' || rawTab === 'resonance') {
    tab = 'radar';
  } else if (rawTab === 'launchpads' || rawTab === 'launchpad') {
    tab = 'launchpads';
  } else if (rawTab === 'tracking' || rawTab === 'warroom' || rawTab === 'calendar' || rawTab === 'delivery' || rawTab === 'oracle' || rawTab === 'roadmap' || rawTab === 'feedback') {
    tab = rawTab;
  } else if (rawTab === 'push' || rawTab === 'alerts') {
    tab = 'delivery';
  } else if (rawTab === 'trends') {
    tab = 'warroom';
  }
  return { tab, focus, admin, landing, bareRoot, tour };
}

export function scheduleIdle(fn: () => void, delayMs = 500): () => void {
  let idleId: number | null = null;
  const timer = window.setTimeout(() => {
    const ric = (window as unknown as { requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number }).requestIdleCallback;
    if (typeof ric === 'function') idleId = ric(fn, { timeout: 1200 });
    else fn();
  }, delayMs);
  return () => {
    window.clearTimeout(timer);
    const cic = (window as unknown as { cancelIdleCallback?: (id: number) => void }).cancelIdleCallback;
    if (idleId !== null && typeof cic === 'function') cic(idleId);
  };
}

export function getInitialTheme(): ThemeMode {
  try {
    return localStorage.getItem('ar_theme') === 'light' ? 'light' : 'dark';
  } catch {
    return 'dark';
  }
}

export function getInitialFontScale(): FontScale {
  try {
    localStorage.setItem('ar_font_scale', 'md');
  } catch {
    /* ignore */
  }
  return 'md';
}

export function syncAppUrlParams(tab: NavTab, focus?: string | null, push = false): void {
  const params = new URLSearchParams(window.location.search);
  params.set('tab', tab);
  if (focus) params.set('focus', focus);
  else params.delete('focus');
  if (tab !== 'warroom' && tab !== 'launchpads') params.delete('chain');
  if (tab !== 'discover' && tab !== 'heavyweights') {
    params.delete('quick_view');
    params.delete('ecosystem');
  }
  if (tab !== 'launchpads') params.delete('launchpad');
  params.delete('admin');
  params.delete('view');
  params.delete('landing');
  params.delete('tour');
  params.delete('guide');
  const nextUrl = `/?${params.toString()}`;
  if (push) window.history.pushState({}, '', nextUrl);
  else window.history.replaceState({}, '', nextUrl);
}

export function buildDiscoverIntentUrl(
  hubMode: 'early' | 'funding' | 'meme_launchpad' | 'gamefi' | 'btc_ecosystem',
  chainSlug?: string | null,
): string {
  const cleanSlug = String(chainSlug || '').trim().toLowerCase() || null;
  const params = new URLSearchParams();
  params.set('tab', hubMode === 'funding' ? 'heavyweights' : 'discover');
  if (hubMode === 'meme_launchpad' || hubMode === 'gamefi' || hubMode === 'btc_ecosystem') {
    params.set('quick_view', hubMode);
  }
  if (cleanSlug) params.set(hubMode === 'funding' ? 'chain' : 'ecosystem', cleanSlug);
  return `/?${params.toString()}`;
}
