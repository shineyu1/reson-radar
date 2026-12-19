import { normHandle, safeJsonParse } from './types.js';
import { canonicalizeUrlForDiff, isCosmeticBioDiff } from './bio-diff-tracker.js';
import { extractBioClues, STRONG_BIO_RE } from './signal-rules.js';

export interface ProfileSnapshot {
  handle?: string;
  screenName?: string;
  screen_name?: string;
  restId?: string;
  rest_id?: string;
  name?: string;
  bio?: string;
  description?: string;
  website?: string;
  avatarUrl?: string;
  pinnedId?: string;
  pinnedText?: string;
  followers?: number;
  tweetsCount?: number;
  createdAt?: string;
  verified?: boolean;
}

export interface ProfileChangeItem {
  field: 'handle' | 'website' | 'bio' | 'name' | 'pinned';
  oldVal: string;
  newVal: string;
  isStrong: boolean;
}

export interface AgedAccountAnomalyInput {
  createdAt?: string;
  followers?: number;
  /** Lifetime tweet count (`statuses_count`). 0/null/undefined is treated as unknown, never as 0 wiped tweets. */
  tweetsCount?: number | null;
  /** Explicit alias for lifetime tweet count (`statuses_count`). */
  totalTweetsCount?: number | null;
  /** Count of recent tweets returned in a truncated timeline fetch window (e.g. <= 20). */
  fetchedTweetsWindowCount?: number | null;
  /** Alias for `fetchedTweetsWindowCount`. */
  tweetsWindowLength?: number | null;
  earliestVisibleTweetAt?: string;
  verified?: boolean;
  nameChangesCount?: number;
  handleChangesCount?: number;
  /** Combined handle/display-name rename count when caller does not split them. */
  renameCount?: number;
  /** Confirmed deleted tweets / artifacts count from deleted-artifacts watcher. */
  deletedArtifactsCount?: number;
  /** Number of vetted smart-account / KOL endorsements backing this account. */
  endorsementCount?: number;
  nowMs?: number;
}

export interface AgedAccountAnomalyResult {
  score: number;
  riskLevel: 'clean' | 'watch' | 'suspicious_rebrand' | 'likely_bought_washed';
  flags: string[];
  metrics: {
    accountAgeDays: number | null;
    accountAgeYears: number | null;
    ageFollowersProduct: number;
    tweetsCount: number;
    knownLifetimeTweets: number | null;
    historyGapDays: number | null;
    earliestTweetAgeDays: number | null;
    endorsementCredit: number;
  };
  summary_zh: string;
  summary_en: string;
}

/**
 * Pure profile diff detector (website, bio clues, display name, handle rename, pinned tweet).
 */
export function detectProfileChanges(params: {
  handle: string;
  prevProfile: ProfileSnapshot | string | null | undefined;
  newProfile: ProfileSnapshot | null | undefined;
  ownTweets?: Array<{ id?: string; text?: string; isPinned?: boolean }>;
}): {
  changes: ProfileChangeItem[];
  hasStrongChange: boolean;
  renamedFrom: string | null;
  renamedTo: string | null;
  restId: string;
} {
  const newP = params.newProfile;
  if (!newP || typeof newP !== 'object') {
    return { changes: [], hasStrongChange: false, renamedFrom: null, renamedTo: null, restId: '' };
  }

  const prev =
    typeof params.prevProfile === 'string'
      ? safeJsonParse<ProfileSnapshot | null>(params.prevProfile, null)
      : params.prevProfile || null;

  const restId = String(newP.restId || newP.rest_id || prev?.restId || prev?.rest_id || '');
  const newScreenName = normHandle(newP.screenName || newP.handle || newP.screen_name || params.handle);
  const oldScreenName = normHandle(prev?.screenName || prev?.handle || prev?.screen_name || params.handle);

  const pinnedTweet = (params.ownTweets || []).find((t) => t.isPinned);
  const nextPinnedId = String(pinnedTweet?.id || newP.pinnedId || '');
  const nextPinnedText = pinnedTweet?.text ? pinnedTweet.text.slice(0, 120) : String(newP.pinnedText || '');

  if (!prev || (!prev.handle && !prev.screenName && !prev.name && !prev.bio && !prev.website && !prev.pinnedId)) {
    return { changes: [], hasStrongChange: false, renamedFrom: null, renamedTo: null, restId };
  }

  const changes: ProfileChangeItem[] = [];
  let renamedFrom: string | null = null;
  let renamedTo: string | null = null;

  if (newScreenName && oldScreenName && newScreenName !== oldScreenName) {
    renamedFrom = oldScreenName;
    renamedTo = newScreenName;
    changes.push({ field: 'handle', oldVal: `@${oldScreenName}`, newVal: `@${newScreenName}`, isStrong: true });
  }

  const oldWeb = String(prev.website || '').trim();
  const newWeb = String(newP.website || '').trim();
  if (newWeb && canonicalizeUrlForDiff(newWeb) !== canonicalizeUrlForDiff(oldWeb)) {
    changes.push({ field: 'website', oldVal: oldWeb || '（无）', newVal: newWeb, isStrong: true });
  }

  const oldBio = String(prev.bio || prev.description || '').trim();
  const newBio = String(newP.bio || newP.description || '').trim();
  if (newBio && !isCosmeticBioDiff(oldBio, newBio)) {
    const oldClues = extractBioClues(oldBio);
    const newClues = extractBioClues(newBio);
    const oldCanonUrls = new Set(oldClues.urls.map((u) => canonicalizeUrlForDiff(u)).filter(Boolean));
    const hasTrulyNewUrl = newClues.urls.some((u) => {
      if (/^https?:\/\/t\.co\//i.test(u)) return false;
      const c = canonicalizeUrlForDiff(u);
      return Boolean(c && !oldCanonUrls.has(c));
    });
    const isStrong = Boolean(
      (STRONG_BIO_RE.test(newBio) && !STRONG_BIO_RE.test(oldBio)) ||
        (newClues.ticker && newClues.ticker !== oldClues.ticker) ||
        (newClues.ca && newClues.ca !== oldClues.ca) ||
        hasTrulyNewUrl ||
        (newClues.hasDate && !oldClues.hasDate)
    );
    changes.push({
      field: 'bio',
      oldVal: oldBio ? oldBio.slice(0, 180) : '（空）',
      newVal: newBio.slice(0, 180),
      isStrong,
    });
  }

  const oldName = String(prev.name || '').trim();
  const newName = String(newP.name || '').trim();
  if (newName && oldName && newName.toLowerCase() !== oldName.toLowerCase()) {
    changes.push({ field: 'name', oldVal: oldName, newVal: newName, isStrong: true });
  }

  if (nextPinnedId && nextPinnedId !== (prev.pinnedId || '')) {
    changes.push({
      field: 'pinned',
      oldVal: prev.pinnedText || prev.pinnedId || '（无置顶）',
      newVal: nextPinnedText || nextPinnedId,
      isStrong: true,
    });
  }

  return {
    changes,
    hasStrongChange: changes.some((c) => c.isStrong),
    renamedFrom,
    renamedTo,
    restId,
  };
}

/**
 * A2 Defense: Bought / rebranded aged-account wash-trading anomaly scorer.
 * Never treats a truncated recent-tweet window (<= 20 tweets) as wiped history when
 * lifetime `totalTweetsCount` (`statuses_count`) is >= 200 or unknown.
 * Combines `(accountAgeDays >= 365 && knownLowLifetimeTweets < 40)`, rename history,
 * confirmed deleted artifacts, and vetted smart-account endorsement credit.
 */
export function scoreAgedAccountAnomaly(input: AgedAccountAnomalyInput): AgedAccountAnomalyResult {
  const nowMs = input.nowMs ?? Date.now();
  const followers = Math.max(0, Number(input.followers || 0));
  const rawTotal = input.totalTweetsCount ?? input.tweetsCount;
  const parsedTotal = rawTotal !== undefined && rawTotal !== null ? Number(rawTotal) : NaN;
  const knownLifetimeTweets = Number.isFinite(parsedTotal) && parsedTotal > 0 ? Math.floor(parsedTotal) : null;
  const tweetsCount = knownLifetimeTweets ?? 0;

  const rawWindow = input.fetchedTweetsWindowCount ?? input.tweetsWindowLength;
  const parsedWindow = rawWindow !== undefined && rawWindow !== null ? Number(rawWindow) : NaN;
  const fetchedWindow = Number.isFinite(parsedWindow) && parsedWindow >= 0 ? Math.floor(parsedWindow) : null;

  const createdMs = input.createdAt ? Date.parse(input.createdAt) : NaN;
  const earliestMs = input.earliestVisibleTweetAt ? Date.parse(input.earliestVisibleTweetAt) : NaN;

  const accountAgeDays = Number.isFinite(createdMs) && createdMs <= nowMs ? Math.floor((nowMs - createdMs) / 86400_000) : null;
  const accountAgeYears = accountAgeDays !== null ? Number((accountAgeDays / 365).toFixed(2)) : null;
  const ageFollowersProduct = accountAgeYears !== null ? Math.round(accountAgeYears * followers) : 0;

  const earliestTweetAgeDays =
    Number.isFinite(earliestMs) && earliestMs <= nowMs ? Math.floor((nowMs - earliestMs) / 86400_000) : null;
  const historyGapDays =
    accountAgeDays !== null && earliestTweetAgeDays !== null ? Math.max(0, accountAgeDays - earliestTweetAgeDays) : null;

  const isKnownLowLifetime = knownLifetimeTweets !== null && knownLifetimeTweets < 40;
  const isTruncatedRecentWindow =
    knownLifetimeTweets === null ||
    knownLifetimeTweets >= 200 ||
    (fetchedWindow !== null && fetchedWindow <= 20 && knownLifetimeTweets > fetchedWindow);
  const canTrustTimelineGap = isKnownLowLifetime && !isTruncatedRecentWindow;

  let rawScore = 0;
  const flags: string[] = [];

  if (accountAgeDays !== null && accountAgeDays >= 365 && isKnownLowLifetime) {
    if (followers >= 1_000 && knownLifetimeTweets <= 25) {
      rawScore += 45;
      flags.push('aged_high_followers_wiped_tweets');
    } else if (followers >= 500 && knownLifetimeTweets <= 15) {
      rawScore += 35;
      flags.push('aged_account_near_zero_tweets');
    } else if (followers >= 1_000) {
      rawScore += 25;
      flags.push('aged_low_lifetime_tweets');
    }

    if (ageFollowersProduct >= 5_000) {
      rawScore += 20;
      flags.push('age_followers_tweet_mismatch');
    }

    if (canTrustTimelineGap && historyGapDays !== null && earliestTweetAgeDays !== null) {
      if (historyGapDays >= 365 && earliestTweetAgeDays <= 30) {
        rawScore += 30;
        flags.push('multi_year_history_wiped_recently');
      } else if (historyGapDays >= 180 && earliestTweetAgeDays <= 14) {
        rawScore += 20;
        flags.push('recent_timeline_reset');
      }
    }
  }

  const handleChanges = Math.max(0, Number(input.handleChangesCount || 0));
  const nameChanges = Math.max(0, Number(input.nameChangesCount || 0));
  const extraRenames = Math.max(0, Number(input.renameCount || 0) - handleChanges - nameChanges);
  if (handleChanges >= 1) {
    rawScore += 20;
    flags.push('handle_changed');
  }
  if (nameChanges >= 1) {
    rawScore += 10;
    flags.push('display_name_changed');
  }
  if (extraRenames >= 1) {
    rawScore += extraRenames >= 2 ? 25 : 15;
    flags.push('account_renamed');
  }

  const deletedCount = Math.max(0, Number(input.deletedArtifactsCount || 0));
  if (deletedCount >= 3) {
    rawScore += 25;
    flags.push('repeated_deleted_artifacts');
  } else if (deletedCount >= 1) {
    rawScore += 15;
    flags.push('deleted_artifacts_detected');
  }

  if (input.verified && rawScore >= 30) {
    rawScore += 10;
    flags.push('blue_verified_aged_rebrand');
  }

  const endorsements = Math.max(0, Number(input.endorsementCount || 0));
  const endorsementCredit = endorsements >= 4 ? 55 : endorsements >= 2 ? 40 : endorsements === 1 ? 15 : 0;
  if (endorsementCredit > 0 && rawScore > 0) {
    flags.push(endorsements >= 2 ? 'vetted_endorsements_credit' : 'single_endorsement_credit');
  }

  const finalScore = Math.max(0, Math.min(100, rawScore) - endorsementCredit);
  const riskLevel: AgedAccountAnomalyResult['riskLevel'] =
    finalScore >= 70
      ? 'likely_bought_washed'
      : finalScore >= 45
        ? 'suspicious_rebrand'
        : finalScore >= 20
          ? 'watch'
          : 'clean';

  const summary_zh =
    riskLevel === 'likely_bought_washed'
      ? `高危买老号洗白异常（评分 ${finalScore}/100）：建号 ${accountAgeYears ?? '?'} 年、${followers} 粉，总推文仅 ${knownLifetimeTweets ?? '?'} 条或存在多次换皮删推`
      : riskLevel === 'suspicious_rebrand'
        ? `疑似老号换皮/删推洗白（评分 ${finalScore}/100）：账号年限粉丝与现存推文历史明显不匹配`
        : riskLevel === 'watch'
          ? `轻度账号历史变动留意（评分 ${finalScore}/100）`
          : `账号历史正常（评分 ${finalScore}/100）`;

  const summary_en =
    riskLevel === 'likely_bought_washed'
      ? `High-risk bought/washed aged account (${finalScore}/100): ${accountAgeYears ?? '?'}y old, ${followers} followers, only ${knownLifetimeTweets ?? '?'} lifetime tweets or repeated rebrands`
      : riskLevel === 'suspicious_rebrand'
        ? `Suspicious aged-account rebrand (${finalScore}/100): age/followers mismatch surviving tweet history`
        : riskLevel === 'watch'
          ? `Minor account history changes noted (${finalScore}/100)`
          : `Account history appears consistent (${finalScore}/100)`;

  return {
    score: finalScore,
    riskLevel,
    flags,
    metrics: {
      accountAgeDays,
      accountAgeYears,
      ageFollowersProduct,
      tweetsCount,
      knownLifetimeTweets,
      historyGapDays: canTrustTimelineGap ? historyGapDays : null,
      earliestTweetAgeDays,
      endorsementCredit,
    },
    summary_zh,
    summary_en,
  };
}
