/**
 * Wave 12C — Stage 5 Social Outcome Harvester & Cross-Circle Scout Follow-On Counter (<150L).
 * Extracted from `rl-reward-backtester.ts` to keep every module cleanly under 400 lines.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateSocialOutcomeConsensus,
  type SocialOutcomeConsensusResult,
  type SocialOutcomePostInput,
} from '@reson/tools';
import { cleanFeedbackHandle } from './feedback-helpers.js';

interface JoinedOutcomeMentionRow {
  author_handle: string;
  scout_power_score: number | null;
  tier: string | null;
  social_circle: string | null;
  role_axis: string | null;
  target_handle: string;
  tweet_id: string | null;
  tweet_url: string | null;
  tweet_text: string;
  promo_score: number | null;
  posted_at: string;
}

const OUTCOME_SELECT_FULL = `
  SELECT m.scout_handle AS author_handle, s.scout_power_score, s.tier, s.social_circle, s.role_axis,
         m.target_handle, m.tweet_id, m.tweet_url, m.tweet_text, m.promo_score, m.posted_at
  FROM scout_mentions m
  LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
  WHERE COALESCE(TRIM(m.target_handle), '') != '' AND m.posted_at >= ?
  ORDER BY m.posted_at DESC LIMIT 2500`;

const OUTCOME_SELECT_FALLBACK = `
  SELECT m.scout_handle AS author_handle, NULL AS scout_power_score, s.tier,
         s.cluster_tag AS social_circle, s.entity_type AS role_axis,
         m.target_handle, m.tweet_id, m.tweet_url, m.tweet_text, m.promo_score, m.posted_at
  FROM scout_mentions m
  LEFT JOIN smart_accounts s ON LOWER(s.handle) = LOWER(m.scout_handle)
  WHERE COALESCE(TRIM(m.target_handle), '') != '' AND m.posted_at >= ?
  ORDER BY m.posted_at DESC LIMIT 2500`;

function resolvePower(score: number | null, tier: string | null): number {
  const n = Number(score ?? 0);
  if (Number.isFinite(n) && n > 0) return n;
  const t = String(tier || '').trim().toUpperCase();
  return t === 'S' ? 78 : t === 'A' ? 62 : 48;
}

function normalizePromo(raw: number | null): number {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n > 1 ? Math.min(1, n / 100) : n;
}

export function harvestSocialOutcomeVerdicts(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
): Map<string, SocialOutcomeConsensusResult> {
  const verdicts = new Map<string, SocialOutcomeConsensusResult>();
  const since45dIso = new Date(nowMs - 45 * 86_400_000).toISOString();

  let rows: JoinedOutcomeMentionRow[] = [];
  for (const sql of [OUTCOME_SELECT_FULL, OUTCOME_SELECT_FALLBACK]) {
    try {
      rows = intelDb.prepare(sql).all(since45dIso) as unknown as JoinedOutcomeMentionRow[];
      break;
    } catch { /* fall back to base smart_accounts columns */ }
  }
  if (rows.length === 0) return verdicts;

  const posts: SocialOutcomePostInput[] = rows.map((r) => ({
    authorHandle: r.author_handle,
    scoutPowerScore: resolvePower(r.scout_power_score, r.tier),
    socialCircle: r.social_circle,
    roleAxis: r.role_axis,
    targetHandle: r.target_handle,
    tweetId: r.tweet_id,
    tweetUrl: r.tweet_url,
    text: r.tweet_text,
    promoScore: normalizePromo(r.promo_score),
    postedAt: r.posted_at,
  }));

  for (const res of evaluateSocialOutcomeConsensus(posts)) {
    if (res.verdict === 'crowd_win' || res.verdict === 'crowd_rekt') {
      verdicts.set(res.targetHandle.toLowerCase(), res);
    }
  }
  return verdicts;
}

export function countCrossCircleFollowOnScouts(
  intelDb: DatabaseSync,
  handleLower: string,
  firstSeenIso: string,
  firstDiscoverer: string,
): { scouts: number; circles: number } {
  const discovererLower = cleanFeedbackHandle(firstDiscoverer);
  const baseMs = Date.parse(firstSeenIso || '');
  let rows: Array<{
    scout?: string; edge_seen_at?: string; power_score?: number;
    weight?: number; pinned_immune?: number; circle?: string;
  }> = [];

  const qFull = `
    SELECT LOWER(e.entity_handle) AS scout, COALESCE(e.first_seen_at, '') AS edge_seen_at,
           COALESCE(sa.scout_power_score, 0) AS power_score, COALESCE(sa.weight, 0) AS weight,
           COALESCE(sa.pinned_immune, 0) AS pinned_immune,
           COALESCE(NULLIF(TRIM(sa.social_circle), ''), NULLIF(TRIM(sa.cluster_tag), ''), NULLIF(TRIM(e.cluster_tag), ''), '') AS circle
    FROM endorsement_edges e
    INNER JOIN smart_accounts sa ON LOWER(sa.handle) = LOWER(e.entity_handle)
    WHERE LOWER(e.target_handle) = ? AND LOWER(COALESCE(sa.status, 'active')) IN ('active', 'probation')`;
  const qBase = `
    SELECT LOWER(e.entity_handle) AS scout, COALESCE(e.first_seen_at, '') AS edge_seen_at,
           0 AS power_score, COALESCE(sa.weight, 0) AS weight, COALESCE(sa.pinned_immune, 0) AS pinned_immune,
           COALESCE(NULLIF(TRIM(sa.cluster_tag), ''), NULLIF(TRIM(e.cluster_tag), ''), '') AS circle
    FROM endorsement_edges e
    INNER JOIN smart_accounts sa ON LOWER(sa.handle) = LOWER(e.entity_handle)
    WHERE LOWER(e.target_handle) = ? AND LOWER(COALESCE(sa.status, 'active')) IN ('active', 'probation')`;

  for (const sql of [qFull, qBase]) {
    try { rows = intelDb.prepare(sql).all(handleLower) as typeof rows; break; } catch { /* fallback */ }
  }

  const vettedScouts = new Set<string>();
  const circles = new Set<string>();
  for (const r of rows) {
    const scout = String(r.scout || '').trim().toLowerCase();
    if (!scout || (discovererLower && scout === discovererLower)) continue;
    const power = Number(r.power_score || 0);
    const weight = Number(r.weight || 0);
    const isVetted = power > 0 ? power >= 50 : Number(r.pinned_immune || 0) === 1 || weight >= 8;
    if (!isVetted) continue;
    const edgeMs = Date.parse(String(r.edge_seen_at || ''));
    if (Number.isFinite(baseMs) && Number.isFinite(edgeMs)) {
      if (edgeMs < baseMs || edgeMs > baseMs + 7 * 86_400_000) continue;
    }
    vettedScouts.add(scout);
    const c = String(r.circle || '').trim().toLowerCase();
    if (c) circles.add(c);
  }
  return { scouts: vettedScouts.size, circles: circles.size };
}
