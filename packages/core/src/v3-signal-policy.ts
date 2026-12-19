/**
 * Reson V3 — Signal Role Stratification, Deduplication & Propagation Isolation SSOT (`<= 280` lines).
 * Pure zero-dependency domain policy aligned with `docs/PRODUCT_CONSTITUTION_V3.md` Section 2 & 6.
 * - All unverified thresholds are explicitly parameterized via `V3SignalThresholds`.
 * - `pinned_immune = 1` or priority monitoring NEVER auto-grants solo surfacing qualification.
 * - Same-person follow + original post counts as 1 independent source (retaining all raw evidences).
 * - Same-origin reposts / quotes / copy-paste templates only increment `propagation_count`.
 * - Official website corroboration NEVER inflates `follower_signal_count`.
 */

export type SignalRole = 'trusted_hunter' | 'catchup_scout' | 'vc_institution' | 'standard';

export type SignalActionType = 'follow' | 'original_post' | 'repost' | 'official_website';

export interface V3SignalThresholds {
  /** Minimum distinct circles required for cross-circle independent discovery (default 2). */
  crossCircleMinCount: number;
  /** Minimum follow poll interval (ms) for VC/institution accounts (reduced frequency). */
  vcFollowPollIntervalMs: number;
  /** Priority follow poll interval (ms) for low-follower early finders. */
  lowFollowerEarlyFinderPollIntervalMs: number;
  /** Default follow poll interval (ms) for trusted hunters. */
  trustedHunterFollowPollIntervalMs: number;
  /** Default follow poll interval (ms) for catchup scouts. */
  catchupScoutFollowPollIntervalMs: number;
  /** Default follow poll interval (ms) for standard accounts. */
  standardFollowPollIntervalMs: number;
}

export const DEFAULT_V3_SIGNAL_THRESHOLDS: Readonly<V3SignalThresholds> = Object.freeze({
  crossCircleMinCount: 2,
  vcFollowPollIntervalMs: 30 * 60_000,
  lowFollowerEarlyFinderPollIntervalMs: 2 * 60_000,
  trustedHunterFollowPollIntervalMs: 2 * 60_000,
  catchupScoutFollowPollIntervalMs: 10 * 60_000,
  standardFollowPollIntervalMs: 15 * 60_000,
});

export interface SignalAccountPolicyInput {
  handle: string;
  signalRole?: string | null;
  trustedQualifiedAt?: string | null;
  isLowFollowerEarlyFinder?: boolean | number | null;
  pinnedImmune?: boolean | number | null;
  entityType?: string | null;
  roleAxis?: string | null;
}

export interface AccountPollPolicyResult {
  signalRole: SignalRole;
  canTriggerSoloSurface: boolean;
  prioritizeFollowDelta: boolean;
  reducedMonitoringFrequency: boolean;
  followPollIntervalMs: number;
  radarTierHint: 'elite_hunter' | 'vc_ecosystem' | 'probation_kol' | 'standard';
}

const VALID_SIGNAL_ROLES = new Set<SignalRole>([
  'trusted_hunter',
  'catchup_scout',
  'vc_institution',
  'standard',
]);

export function normalizeSignalRole(raw: unknown): SignalRole {
  const s = String(raw || '').trim().toLowerCase();
  return VALID_SIGNAL_ROLES.has(s as SignalRole) ? (s as SignalRole) : 'standard';
}

/**
 * Strictly checks if an account holds qualified `trusted_hunter` status at a given event time.
 * - `pinned_immune = 1` NEVER grants solo surfacing qualification.
 * - Qualification is NEVER retroactive: if `eventOccurredAtIso` precedes `trustedQualifiedAt`, returns false.
 */
export function isQualifiedTrustedHunter(
  account: Pick<SignalAccountPolicyInput, 'signalRole' | 'trustedQualifiedAt' | 'pinnedImmune'>,
  eventOccurredAtIso?: string | null,
): boolean {
  if (normalizeSignalRole(account.signalRole) !== 'trusted_hunter') return false;
  const qualIso = String(account.trustedQualifiedAt || '').trim();
  if (!qualIso) return false;
  const qualMs = Date.parse(qualIso);
  if (!Number.isFinite(qualMs)) return false;
  if (eventOccurredAtIso) {
    const evMs = Date.parse(String(eventOccurredAtIso).trim());
    if (Number.isFinite(evMs) && evMs < qualMs) return false;
  }
  return true;
}

export function resolveV3AccountPollPolicy(
  account: SignalAccountPolicyInput,
  thresholds: Partial<V3SignalThresholds> = {},
): AccountPollPolicyResult {
  const cfg = { ...DEFAULT_V3_SIGNAL_THRESHOLDS, ...thresholds };
  const explicitRole = normalizeSignalRole(account.signalRole);
  const et = String(account.entityType || '').trim().toLowerCase();
  const axis = String(account.roleAxis || '').trim().toLowerCase();
  const isVc = explicitRole === 'vc_institution' || et === 'vc_fund' || axis === 'vc_angel';
  const effectiveRole: SignalRole = isVc ? 'vc_institution' : explicitRole;
  const isLowFollowerEarly = Boolean(Number(account.isLowFollowerEarlyFinder || 0) === 1 || account.isLowFollowerEarlyFinder === true);
  const canSolo = isQualifiedTrustedHunter({
    signalRole: effectiveRole,
    trustedQualifiedAt: account.trustedQualifiedAt,
    pinnedImmune: account.pinnedImmune,
  });

  if (effectiveRole === 'vc_institution') {
    return {
      signalRole: 'vc_institution',
      canTriggerSoloSurface: false,
      prioritizeFollowDelta: false,
      reducedMonitoringFrequency: true,
      followPollIntervalMs: cfg.vcFollowPollIntervalMs,
      radarTierHint: 'vc_ecosystem',
    };
  }
  if (isLowFollowerEarly) {
    return {
      signalRole: effectiveRole,
      canTriggerSoloSurface: canSolo,
      prioritizeFollowDelta: true,
      reducedMonitoringFrequency: false,
      followPollIntervalMs: cfg.lowFollowerEarlyFinderPollIntervalMs,
      radarTierHint: 'elite_hunter',
    };
  }
  if (effectiveRole === 'trusted_hunter') {
    return {
      signalRole: 'trusted_hunter',
      canTriggerSoloSurface: canSolo,
      prioritizeFollowDelta: true,
      reducedMonitoringFrequency: false,
      followPollIntervalMs: cfg.trustedHunterFollowPollIntervalMs,
      radarTierHint: 'elite_hunter',
    };
  }
  if (effectiveRole === 'catchup_scout') {
    return {
      signalRole: 'catchup_scout',
      canTriggerSoloSurface: false,
      prioritizeFollowDelta: false,
      reducedMonitoringFrequency: false,
      followPollIntervalMs: cfg.catchupScoutFollowPollIntervalMs,
      radarTierHint: 'probation_kol',
    };
  }
  return {
    signalRole: 'standard',
    canTriggerSoloSurface: false,
    prioritizeFollowDelta: false,
    reducedMonitoringFrequency: false,
    followPollIntervalMs: cfg.standardFollowPollIntervalMs,
    radarTierHint: 'standard',
  };
}

export interface RawSignalEvidence {
  actorHandle: string;
  actorRole: SignalRole;
  trustedQualifiedAt?: string | null;
  circle?: string | null;
  action: SignalActionType;
  observedAt: string;
  eventOccurredAt?: string | null;
  tweetId?: string | null;
  originTweetId?: string | null;
  isRepost?: boolean;
  copyFingerprint?: string | null;
  hasReferralOrPromo?: boolean;
  explainsGameplay?: boolean;
  sourceUrl?: string | null;
  /** For `official_website` action: whether website specifies concrete launch/event time. */
  websiteHasConcreteTime?: boolean;
  /** For `official_website` action: whether website provides a verified participation entry URL. */
  websiteHasEntryUrl?: boolean;
  websiteTimeDisplayZh?: string | null;
  websiteEntryUrl?: string | null;
}

export interface IndependentSourceEntry {
  actorHandle: string;
  actorRole: SignalRole;
  isQualifiedTrusted: boolean;
  circle: string;
  actions: SignalActionType[];
  hasFollow: boolean;
  hasOrganicPost: boolean;
  hasReferralOrPromoPost: boolean;
  earliestObservedAt: string;
  sourceUrls: string[];
}

export interface AggregatedSignalEvidence {
  /** Deduplicated independent human/account sources (excludes reposts & official website). */
  independentSourceCount: number;
  /** Distinct circles among independent non-repost, non-referral-only sources. */
  independentCircleCount: number;
  distinctCircles: string[];
  /** Actual follow count (NEVER inflated by official website corroboration or posts). */
  followerSignalCount: number;
  /** Count of qualified trusted hunters who followed (post-qualification). */
  trustedFollowCount: number;
  /** Count of qualified trusted hunters with organic (non-referral/promo) gameplay posts. */
  trustedOrganicPostCount: number;
  /** Total same-origin reposts / quote-amplifications / copy-paste templates isolated. */
  propagationCount: number;
  /** True when the ONLY original post(s) carry referral/promo links (including trusted hunters). */
  hasReferralOrPromoOnly: boolean;
  /** True when clues come solely from catchup_scout accounts (no independent non-catchup corroboration). */
  hasCatchupOnly: boolean;
  /** Official website corroboration details (never increments followerSignalCount). */
  officialWebsiteCorroboration: {
    verified: boolean;
    hasConcreteTime: boolean;
    hasEntryUrl: boolean;
    timeDisplayZh: string;
    entryUrl: string;
    sourceUrl: string;
    observedAt: string;
  } | null;
  firstDiscovererHandle: string | null;
  firstObservedAt: string | null;
  sources: IndependentSourceEntry[];
  rawEvidenceCount: number;
}

function normKey(raw: string | null | undefined): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function aggregateIndependentEvidence(
  evidences: ReadonlyArray<RawSignalEvidence>,
): AggregatedSignalEvidence {
  const sorted = [...evidences].sort((a, b) =>
    String(a.observedAt || '').localeCompare(String(b.observedAt || '')),
  );

  const seenOriginTweetIds = new Set<string>();
  const seenCopyFingerprints = new Set<string>();
  const byActor = new Map<string, IndependentSourceEntry>();
  const followerActors = new Set<string>();
  let propagationCount = 0;
  let officialWebsiteCorroboration: AggregatedSignalEvidence['officialWebsiteCorroboration'] = null;
  let firstDiscovererHandle: string | null = null;
  let firstObservedAt: string | null = null;

  for (const ev of sorted) {
    const actor = normKey(ev.actorHandle);
    const observedAt = String(ev.observedAt || '').trim();
    const evTime = String(ev.eventOccurredAt || observedAt).trim();

    if (ev.action === 'official_website') {
      const hasTime = Boolean(ev.websiteHasConcreteTime);
      const hasEntry = Boolean(ev.websiteHasEntryUrl && String(ev.websiteEntryUrl || ev.sourceUrl || '').trim());
      if (!officialWebsiteCorroboration || (hasTime && hasEntry)) {
        officialWebsiteCorroboration = {
          verified: true,
          hasConcreteTime: hasTime,
          hasEntryUrl: hasEntry,
          timeDisplayZh: String(ev.websiteTimeDisplayZh || '').trim(),
          entryUrl: String(ev.websiteEntryUrl || ev.sourceUrl || '').trim(),
          sourceUrl: String(ev.sourceUrl || ev.websiteEntryUrl || '').trim(),
          observedAt,
        };
      }
      continue;
    }

    if (!actor) continue;

    const originId = String(ev.originTweetId || '').trim();
    const tweetId = String(ev.tweetId || '').trim();
    const copyFp = String(ev.copyFingerprint || '').trim().toLowerCase();
    const isDuplicateOrigin =
      ev.action === 'repost' ||
      Boolean(ev.isRepost) ||
      Boolean(originId && originId !== tweetId && seenOriginTweetIds.has(originId)) ||
      Boolean(originId && originId !== tweetId) ||
      Boolean(copyFp && seenCopyFingerprints.has(copyFp));

    if (isDuplicateOrigin) {
      propagationCount += 1;
      if (originId) seenOriginTweetIds.add(originId);
      continue;
    }

    if (tweetId) seenOriginTweetIds.add(tweetId);
    if (originId) seenOriginTweetIds.add(originId);
    if (copyFp) seenCopyFingerprints.add(copyFp);

    if (!firstDiscovererHandle) {
      firstDiscovererHandle = actor;
      firstObservedAt = observedAt || null;
    }

    const qualified = isQualifiedTrustedHunter(
      { signalRole: ev.actorRole, trustedQualifiedAt: ev.trustedQualifiedAt },
      evTime,
    );
    const circle = normKey(ev.circle) || `solo:${actor}`;
    const existing = byActor.get(actor);
    const isFollow = ev.action === 'follow';
    const isOrganicPost = ev.action === 'original_post' && !ev.hasReferralOrPromo;
    const isPromoPost = ev.action === 'original_post' && Boolean(ev.hasReferralOrPromo);

    if (isFollow) followerActors.add(actor);

    if (!existing) {
      byActor.set(actor, {
        actorHandle: actor,
        actorRole: ev.actorRole,
        isQualifiedTrusted: qualified,
        circle,
        actions: [ev.action],
        hasFollow: isFollow,
        hasOrganicPost: isOrganicPost,
        hasReferralOrPromoPost: isPromoPost,
        earliestObservedAt: observedAt,
        sourceUrls: ev.sourceUrl ? [ev.sourceUrl] : [],
      });
    } else {
      if (!existing.actions.includes(ev.action)) existing.actions.push(ev.action);
      if (isFollow) existing.hasFollow = true;
      if (isOrganicPost) existing.hasOrganicPost = true;
      if (isPromoPost) existing.hasReferralOrPromoPost = true;
      if (qualified) existing.isQualifiedTrusted = true;
      if (ev.sourceUrl && !existing.sourceUrls.includes(ev.sourceUrl)) {
        existing.sourceUrls.push(ev.sourceUrl);
      }
    }
  }

  const sources = Array.from(byActor.values());
  const nonPromoSources = sources.filter(
    (s) => s.hasFollow || s.hasOrganicPost,
  );
  const distinctCircles = Array.from(new Set(nonPromoSources.map((s) => s.circle)));
  const trustedFollowCount = sources.filter((s) => s.isQualifiedTrusted && s.hasFollow).length;
  const trustedOrganicPostCount = sources.filter((s) => s.isQualifiedTrusted && s.hasOrganicPost).length;
  const hasReferralOrPromoOnly =
    sources.length > 0 &&
    nonPromoSources.length === 0 &&
    sources.every((s) => s.hasReferralOrPromoPost);
  const hasCatchupOnly =
    sources.length > 0 &&
    sources.every((s) => s.actorRole === 'catchup_scout');

  return {
    independentSourceCount: sources.length,
    independentCircleCount: distinctCircles.length,
    distinctCircles,
    followerSignalCount: followerActors.size,
    trustedFollowCount,
    trustedOrganicPostCount,
    propagationCount,
    hasReferralOrPromoOnly,
    hasCatchupOnly,
    officialWebsiteCorroboration,
    firstDiscovererHandle,
    firstObservedAt,
    sources,
    rawEvidenceCount: evidences.length,
  };
}
