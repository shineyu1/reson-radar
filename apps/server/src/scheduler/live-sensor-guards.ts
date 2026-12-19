/**
 * Live Sensor Freshness & Identity Integrity Guards (`live-sensor-guards.ts`, <85 lines).
 * Enforces Iron Law 2:
 *  1. Hard 36h tweet freshness gate — historical tweets (2017/2024/etc.) or unparseable timestamps
 *     NEVER trigger fast-lane pushes or security circuit breakers.
 *  2. Polled identity anomaly guard — detects severe follower collapse (e.g. 30,959 -> 42) or
 *     dead/stale accounts (>180d silent) before overwriting profile metrics or routing fast-lane alerts.
 */

export const MAX_LIVE_TWEET_AGE_MS = 36 * 3_600_000;
export const DEAD_ACCOUNT_AGE_MS = 180 * 86_400_000;

export interface TweetFreshnessResult {
  fresh: boolean;
  occurredAtIso: string;
  ageHours: number | null;
}

export interface PolledIdentityAnomalyResult {
  anomalous: boolean;
  reason: string;
}

export function evaluateTweetFreshnessForFastLane(
  createdAt: string | undefined,
  nowMs: number,
): TweetFreshnessResult {
  const raw = String(createdAt || '').trim();
  if (!raw) return { fresh: false, occurredAtIso: '', ageHours: null };
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0) return { fresh: false, occurredAtIso: '', ageHours: null };
  const ageMs = nowMs - ms;
  const ageHours = Math.round((ageMs / 3_600_000) * 10) / 10;
  return {
    fresh: ageMs <= MAX_LIVE_TWEET_AGE_MS,
    occurredAtIso: new Date(ms).toISOString(),
    ageHours,
  };
}

export function detectPolledIdentityAnomaly(
  proj: { first_seen_followers?: number | null; current_followers?: number | null },
  profile: { followers?: number } | null,
  newestTweetAt: string,
  nowMs: number,
): PolledIdentityAnomalyResult {
  const first = Number(proj.first_seen_followers || 0) || 0;
  const prevCur = Number(proj.current_followers || 0) || 0;
  const polled = Number(profile?.followers || 0) || 0;
  const baseline = Math.max(first, prevCur);

  if (baseline >= 1000 && polled > 0 && polled * 5 < baseline) {
    return { anomalous: true, reason: `follower_collapse:${baseline}->${polled}` };
  }
  if (first >= 1000 && prevCur > 0 && prevCur * 5 < first) {
    return { anomalous: true, reason: `stored_follower_collapse:${first}->${prevCur}` };
  }

  const newestMs = Date.parse(String(newestTweetAt || '').trim());
  if (Number.isFinite(newestMs) && newestMs > 0 && nowMs - newestMs > DEAD_ACCOUNT_AGE_MS) {
    const days = Math.floor((nowMs - newestMs) / 86_400_000);
    return { anomalous: true, reason: `dead_account:${days}d` };
  }

  return { anomalous: false, reason: '' };
}

export function findNewestOwnTweet(
  ownTweets: ReadonlyArray<{ id: string; createdAt?: string }>,
  prevTweetId = '',
): { newestTweetId: string; newestTweetAt: string } {
  let newestTweetId = prevTweetId;
  let newestTweetAt = '';
  let newestMs = 0;
  for (const tw of ownTweets) {
    if (!newestTweetId || tw.id.length > newestTweetId.length || tw.id > newestTweetId) {
      newestTweetId = tw.id;
    }
    const ms = Date.parse(String(tw.createdAt || '').trim());
    if (Number.isFinite(ms) && ms > newestMs) {
      newestMs = ms;
      newestTweetAt = new Date(ms).toISOString();
    }
  }
  return { newestTweetId, newestTweetAt };
}
