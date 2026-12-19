/**
 * Reson V3 — Three-Path Admission, Launchpad 5-Tier Evidence Gate & Campaign Hard Gate SSOT (`<= 280` lines).
 * Pure zero-dependency domain policy aligned with `docs/PRODUCT_CONSTITUTION_V3.md` Section 2 & 3.
 */

import {
  DEFAULT_V3_SIGNAL_THRESHOLDS,
  type AggregatedSignalEvidence,
  type V3SignalThresholds,
} from './v3-signal-policy.js';

export type LaunchTimingStatus =
  | 'confirmed_pre_launch'
  | 'launch_time_unknown'
  | 'live_open'
  | 'post_tge';

export type CampaignKind = 'nft' | 'whitelist' | 'points_sprint' | 'testnet_sprint' | 'other';

export type CampaignStatus =
  | 'teaser'
  | 'pending_confirm'
  | 'upcoming'
  | 'live'
  | 'ended'
  | 'full'
  | 'cancelled';

export interface LaunchTimingInput {
  tokenStatus?: string | null;
  stage?: string | null;
  launchTimingStatus?: string | null;
  hasConfirmedPreLaunchDate?: boolean;
  isLiveOpen?: boolean;
  isPostTge?: boolean;
}

const VALID_LAUNCH_TIMING = new Set<LaunchTimingStatus>([
  'confirmed_pre_launch',
  'launch_time_unknown',
  'live_open',
  'post_tge',
]);

export function resolveLaunchTimingStatus(input: LaunchTimingInput): LaunchTimingStatus {
  const ts = String(input.tokenStatus || '').trim().toLowerCase();
  const st = String(input.stage || '').trim().toLowerCase();
  // Post-TGE / launched token ALWAYS takes precedence over stale explicit `live_open`
  if (input.isPostTge || ts === 'launched' || ts === 'post_tge' || st === 'post_tge' || st === 'tge_live') {
    return 'post_tge';
  }
  const explicit = String(input.launchTimingStatus || '').trim().toLowerCase();
  if (VALID_LAUNCH_TIMING.has(explicit as LaunchTimingStatus)) {
    return explicit as LaunchTimingStatus;
  }
  if (input.isLiveOpen || st === 'live' || st === 'live_open' || st === 'mainnet_live') {
    return 'live_open';
  }
  if (input.hasConfirmedPreLaunchDate || st === 'confirmed_pre_launch' || st === 'upcoming_launch') {
    return 'confirmed_pre_launch';
  }
  return 'launch_time_unknown';
}

export interface RegularProjectAdmissionInput {
  verified: boolean;
  grade: string;
  hasStrongSignal?: boolean;
  hasOfficialAnnouncementTime?: boolean;
  hasSingleFollow?: boolean;
}

export interface RegularProjectAdmissionDecision {
  triggerAiAnalysis: boolean;
  publicVisibleInAll: boolean;
  featuredEligible: boolean;
  v3Status: 'featured' | 'catalog_only' | 'backend_pending';
  reasonZh: string;
}

/**
 * Path A: Regular projects.
 * - Weak clues stay backend.
 * - Verified projects (including qualified Grade B) are visible in category & "All" (`publicVisibleInAll = true`).
 * - ONLY Grade S or A enters "Featured" (`featuredEligible = true`).
 * - Announcement time or single follow NEVER substitutes for S/A grade.
 */
export function evaluateRegularProjectAdmission(
  input: RegularProjectAdmissionInput,
): RegularProjectAdmissionDecision {
  const grade = String(input.grade || '').trim().toUpperCase();
  if (!input.verified) {
    return {
      triggerAiAnalysis: Boolean(input.hasStrongSignal),
      publicVisibleInAll: false,
      featuredEligible: false,
      v3Status: 'backend_pending',
      reasonZh: input.hasStrongSignal ? '强信号待核验' : '弱线索留后台',
    };
  }
  if (grade === 'S' || grade === 'A') {
    return {
      triggerAiAnalysis: true,
      publicVisibleInAll: true,
      featuredEligible: true,
      v3Status: 'featured',
      reasonZh: `综合评级 ${grade} 级，进入精选早鸟与全部可查`,
    };
  }
  if (grade === 'B') {
    return {
      triggerAiAnalysis: true,
      publicVisibleInAll: true,
      featuredEligible: false,
      v3Status: 'catalog_only',
      reasonZh: '合格 B 级项目，进入对应分类及全部可查，不进精选',
    };
  }
  return {
    triggerAiAnalysis: false,
    publicVisibleInAll: false,
    featuredEligible: false,
    v3Status: 'backend_pending',
    reasonZh: `评级 ${grade || 'PENDING'} 未达前台展示门槛`,
  };
}

export interface LaunchpadFeaturedEligibilityDecision {
  eligible: boolean;
  tier: 1 | 2 | 3 | 4 | 5;
  status: 'featured' | 'awaiting_corroboration';
  badgeZh: string;
  detailLinesZh: string[];
  followerSignalCount: number;
  officialWebsiteEvidence: AggregatedSignalEvidence['officialWebsiteCorroboration'];
}

/**
 * Path B: 5-tier independent evidence gate for verified new independent launchpads entering Featured.
 * 1. Qualified trusted hunter follow (post-qualification) -> eligible
 * 2. Qualified trusted hunter organic post (no referral/promo) -> eligible (follower count not inflated)
 * 3. Two different circles independently discovering (deduped + repost-isolated) -> eligible
 * 4. Only catchup scout clue OR sole original post carries referral/promo (trusted hunter included!) -> awaiting_corroboration
 * 5. Awaiting clue receives verified official website corroboration with BOTH concrete time AND entry URL -> eligible (follower count not inflated)
 */
export function evaluateLaunchpadFeaturedEligibility(
  evidence: AggregatedSignalEvidence,
  thresholds: Partial<V3SignalThresholds> = {},
): LaunchpadFeaturedEligibilityDecision {
  const cfg = { ...DEFAULT_V3_SIGNAL_THRESHOLDS, ...thresholds };
  const actualFollowers = evidence.followerSignalCount;

  // Tier 1: Qualified trusted hunter new follow
  if (evidence.trustedFollowCount >= 1) {
    return {
      eligible: true,
      tier: 1,
      status: 'featured',
      badgeZh: `仅观测到 ${actualFollowers} 位聪明账号关注`,
      detailLinesZh: [`可信猎手新增关注（实际观测关注 ${actualFollowers} 人，关注不等于推荐）`],
      followerSignalCount: actualFollowers,
      officialWebsiteEvidence: evidence.officialWebsiteCorroboration,
    };
  }

  // Tier 2: Qualified trusted hunter organic gameplay post (no referral/promo)
  if (evidence.trustedOrganicPostCount >= 1) {
    return {
      eligible: true,
      tier: 2,
      status: 'featured',
      badgeZh: '由原创分析发现',
      detailLinesZh: [
        actualFollowers > 0
          ? `可信猎手无推广原创分析发现，同步观测到 ${actualFollowers} 位关注`
          : '由原创分析发现（未观测到关注，不计关注数）',
      ],
      followerSignalCount: actualFollowers,
      officialWebsiteEvidence: evidence.officialWebsiteCorroboration,
    };
  }

  // Tier 3: Cross-circle independent discovery (>= 2 circles after same-person dedup & repost isolation)
  if (evidence.independentCircleCount >= cfg.crossCircleMinCount) {
    const followCount = evidence.sources.filter((s) => s.hasFollow).length;
    const postCount = evidence.sources.filter((s) => s.hasOrganicPost).length;
    const parts: string[] = [];
    if (followCount > 0) parts.push(`${followCount} 人关注`);
    if (postCount > 0) parts.push(`${postCount} 人原创`);
    return {
      eligible: true,
      tier: 3,
      status: 'featured',
      badgeZh: `跨 ${evidence.independentCircleCount} 圈独立发现`,
      detailLinesZh: [`独立来源拆分：${parts.join('、') || `${evidence.independentSourceCount} 个独立来源`}`],
      followerSignalCount: actualFollowers,
      officialWebsiteEvidence: evidence.officialWebsiteCorroboration,
    };
  }

  // Tier 5: Awaiting clue (catchup or referral/promo) corroborated by verified official website with BOTH time AND entry URL
  const web = evidence.officialWebsiteCorroboration;
  if (web && web.verified && web.hasConcreteTime && web.hasEntryUrl) {
    return {
      eligible: true,
      tier: 5,
      status: 'featured',
      badgeZh: '官网核实佐证',
      detailLinesZh: [
        `官网依据：${web.entryUrl}`,
        `时间：${web.timeDisplayZh || '已公布具体时间'}`,
        `实际关注人数：${actualFollowers}`,
      ],
      followerSignalCount: actualFollowers,
      officialWebsiteEvidence: web,
    };
  }

  // Tier 4: Catchup-only or referral/promo-only (including trusted hunter referral!) -> awaiting_corroboration
  const reason = evidence.hasReferralOrPromoOnly
    ? '唯一原创带返佣/推广链接，保留首发现者与时间，等待独立佐证'
    : evidence.hasCatchupOnly
      ? '仅有补漏号线索，保留首发现者与时间，等待独立佐证'
      : '线索尚未满足独立佐证门槛，暂留待佐证';
  return {
    eligible: false,
    tier: 4,
    status: 'awaiting_corroboration',
    badgeZh: '等待独立佐证',
    detailLinesZh: [reason],
    followerSignalCount: actualFollowers,
    officialWebsiteEvidence: evidence.officialWebsiteCorroboration,
  };
}

export interface CampaignAdmissionInput {
  campaignKind: CampaignKind;
  status: CampaignStatus;
  titleZh: string;
  startsAt?: string | null;
  endsAt?: string | null;
  timeDisplayZh?: string | null;
  entryUrl?: string | null;
  eligibilityZh?: string | null;
  settlementRuleZh?: string | null;
  isNewUserCompletable?: boolean;
  isPointsOnlyUnclearUtility?: boolean;
  hasFundingBadge?: boolean;
}

export interface CampaignAdmissionDecision {
  admittedToFrontend: boolean;
  featuredEligible: boolean;
  calendarEligible: boolean;
  normalizedStatus: CampaignStatus;
  normalizedQuotaZh: string;
  normalizedTimeDisplayZh: string;
  reasonZh: string;
}

const WITHDRAWN_CAMPAIGN_STATUSES = new Set<CampaignStatus>(['ended', 'full', 'cancelled']);

/**
 * Path C: Hard admission gate for project campaigns (`project_campaigns`).
 * - Points / testnet sprints require: new user completable within round + clear settlement rule + clear eligibility.
 * - Points-only / unclear utility / unclear settlement stay backend even if a countdown exists!
 * - Teasers without exact timestamp & entry URL never enter countdown calendar (`calendarEligible = false`).
 * - Ended / full / cancelled rounds are automatically withdrawn from featured & calendar.
 */
export function evaluateCampaignAdmission(
  input: CampaignAdmissionInput,
  quotaTextZh?: string | null,
): CampaignAdmissionDecision {
  const normalizedQuotaZh = String(quotaTextZh || '').trim() || '名额未知';
  const normalizedTimeDisplayZh = String(input.timeDisplayZh || '').trim();
  const status = input.status;

  if (WITHDRAWN_CAMPAIGN_STATUSES.has(status)) {
    return {
      admittedToFrontend: true,
      featuredEligible: false,
      calendarEligible: false,
      normalizedStatus: status,
      normalizedQuotaZh,
      normalizedTimeDisplayZh,
      reasonZh: `该轮活动已${status === 'full' ? '满额' : status === 'cancelled' ? '取消' : '截止'}，从精选与日历待办撤下并保留历史`,
    };
  }

  const isPointsOrTestnet = input.campaignKind === 'points_sprint' || input.campaignKind === 'testnet_sprint';
  const hasSettlement = Boolean(String(input.settlementRuleZh || '').trim());
  const hasEligibility = Boolean(String(input.eligibilityZh || '').trim());
  const hasEntry = Boolean(String(input.entryUrl || '').trim());
  const hasExactTime = Boolean(String(input.startsAt || '').trim() || String(input.endsAt || '').trim());

  if (isPointsOrTestnet) {
    if (input.isPointsOnlyUnclearUtility || !hasSettlement || !hasEligibility || input.isNewUserCompletable === false) {
      return {
        admittedToFrontend: false,
        featuredEligible: false,
        calendarEligible: false,
        normalizedStatus: status,
        normalizedQuotaZh,
        normalizedTimeDisplayZh,
        reasonZh: '仅送积分或结算/资格规则不明确，留后台不进精选与日历',
      };
    }
  }

  if (status === 'teaser' || status === 'pending_confirm') {
    return {
      admittedToFrontend: true,
      featuredEligible: false,
      calendarEligible: false,
      normalizedStatus: status,
      normalizedQuotaZh,
      normalizedTimeDisplayZh: normalizedTimeDisplayZh || '具体时间和入口待定',
      reasonZh: status === 'pending_confirm' ? '已到预告期但无开放证据，状态待确认' : '已核实预告，不编造时刻与倒计时',
    };
  }

  const actionable = hasExactTime && hasEntry && hasEligibility;
  const isGenericElig = /^(?:按官方入口参与|official\s*entry|see\s*official\s*(?:link|entry))$/i.test(
    String(input.eligibilityZh || '').trim(),
  );
  const hasConcreteEnd = Boolean(String(input.endsAt || '').trim());
  const isUndatedGenericRound =
    (input.campaignKind === 'other' || input.campaignKind === 'whitelist') &&
    isGenericElig &&
    !hasConcreteEnd &&
    !input.hasFundingBadge;
  const featuredEligible = actionable && !isUndatedGenericRound;
  return {
    admittedToFrontend: true,
    featuredEligible,
    calendarEligible: actionable,
    normalizedStatus: status,
    normalizedQuotaZh,
    normalizedTimeDisplayZh: normalizedTimeDisplayZh || (input.startsAt ? String(input.startsAt) : '时间待定'),
    reasonZh: featuredEligible
      ? '时间、入口与资格均已核实，本轮活动进入精选与行动日历'
      : actionable
        ? '无明确截止时间且为兜底入口说明，仅进日历不破格进精选'
        : '缺少确切时间、入口或资格说明，暂不进精选与日历',
  };
}
