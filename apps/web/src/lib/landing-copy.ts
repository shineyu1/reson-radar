import type { NavTab } from '../types/api';
import { LANDING_COPY_ZH } from './landing-copy-zh';
import { LANDING_COPY_EN } from './landing-copy-en';

export type LandingLang = 'zh' | 'en';

/**
 * Chinese-first beta lock: keeps `/landing` in Chinese by default without exposing
 * a topbar language toggle (`tests/06-2` asserts `zh-CN` and no `topbar-lang-toggle`).
 * Flip to `true` when launching overseas CT English mode.
 */
export const LANDING_LANG_SWITCH_ENABLED = false;

export function resolveLandingLang(requested?: LandingLang): LandingLang {
  if (!LANDING_LANG_SWITCH_ENABLED) return 'zh';
  return requested === 'en' ? 'en' : 'zh';
}

export interface LandingWorkflowStep {
  id: string;
  tab: NavTab;
  tag: string;
  title: string;
  actionHint: string;
  summary: string;
  points: string[];
  ctaLabel: string;
}

export interface LandingCharterRule {
  id: string;
  title: string;
  body: string;
}

export interface LandingBeamSource {
  id: string;
  title: string;
  detail: string;
}

export interface LandingCopyDict {
  nav: {
    ariaLabel: string;
    engine: string;
    proof: string;
    workflow: string;
    trust: string;
    faq: string;
    enterBtn: string;
    toLightTitle: string;
    toDarkTitle: string;
  };
  hero: {
    headlineLine1: string;
    headlineLine2: string;
    subtitle: string;
    primaryCta: string;
    tourCta: string;
  };
  marquee: {
    label: string;
  };
  stage: {
    ariaLabel: string;
    tabs: { discover: string; calendar: string; oracle: string };
    openFull: string;
    colProject: string;
    colMetric: string;
    syncing: string;
    emptyDiscover: string;
    emptyCalendar: string;
    emptyOracle: string;
    scoreLabel: string;
    defaultOneLiner: string;
    followersLabel: string;
    followersEarly: string;
    followersUnit: string;
    smartLabel: string;
    smartUnit: string;
    smartWatching: string;
    gradeLabel: string;
    gradeDefault: string;
    chainLabel: string;
    dossierHint: string;
    viewDossierBtn: string;
    selectHint: string;
    tba: string;
    oracleFallbackLine: string;
    growthPrefix: string;
    resonanceSuffix: string;
  };
  engine: {
    heading: string;
    subtitle: string;
    sourcesTitle: string;
    coreTitle: string;
    coreCaption: string;
    blockedPrefix: string;
    blockedSuffix: string;
    outputsTitle: string;
    clickHint: string;
    openProjectBtn: string;
    sources: LandingBeamSource[];
    noiseFilters: string[];
  };
  proof: {
    heading: string;
    subtitle: string;
    featuredStatLabel: string;
    risksStatLabel: string;
    viewFullLedgerBtn: string;
    firstSeenPrefix: string;
    thenLabel: string;
    nowLabel: string;
    followersSuffix: string;
    resonanceSuffix: string;
  };
  workflow: {
    heading: string;
    subtitle: string;
    startTourBtn: string;
    steps: LandingWorkflowStep[];
  };
  charter: {
    heading: string;
    subtitle: string;
    firewallNote: string;
    rules: LandingCharterRule[];
  };
  faq: {
    heading: string;
    items: Array<{ q: string; a: string }>;
  };
  closing: {
    heading: string;
    subtitle: string;
    primaryCta: string;
    tourCta: string;
  };
  footer: {
    tagline: string;
    discover: string;
    heavyweights: string;
    calendar: string;
    oracle: string;
    tour: string;
  };
}

export const LANDING_COPY: Record<LandingLang, LandingCopyDict> = {
  zh: LANDING_COPY_ZH,
  en: LANDING_COPY_EN,
};
