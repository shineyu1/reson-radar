/**
 * Reson V3 Wave P1 — Launchpad 5-Tier Featured Eligibility Evaluator & DB Sync (`<= 145` lines).
 * Aggregates `endorsement_edges`, `scout_mentions`, `smart_accounts`, and official website/milestones
 * through `@reson/core`'s `aggregateIndependentEvidence` + `evaluateLaunchpadFeaturedEligibility`,
 * and persists `projects.v3_featured_status` & `projects.v3_evidence_summary_json`.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  aggregateIndependentEvidence,
  evaluateLaunchpadFeaturedEligibility,
  normalizeSignalRole,
  type LaunchpadFeaturedEligibilityDecision,
  type RawSignalEvidence,
} from '@reson/core';
import { normHandle } from './types.js';

export interface LaunchpadEligibilitySyncResult {
  handle: string;
  updated: boolean;
  decision: LaunchpadFeaturedEligibilityDecision;
}

export function syncLaunchpadFeaturedEligibilityForHandle(
  intelDb: DatabaseSync,
  rawHandle: string,
  nowIso = new Date().toISOString(),
): LaunchpadEligibilitySyncResult | null {
  const handle = normHandle(rawHandle);
  if (!handle) return null;

  let proj: { handle: string; website_url?: string; first_seen_at?: string; v3_featured_status?: string } | undefined;
  try {
    proj = intelDb
      .prepare(`SELECT handle, website_url, first_seen_at, v3_featured_status FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
      .get(handle) as typeof proj;
  } catch {
    return null;
  }
  if (!proj) return null;

  const accountMeta = new Map<string, { role: ReturnType<typeof normalizeSignalRole>; qualifiedAt: string | null; circle: string }>();
  try {
    const sRows = intelDb
      .prepare(`SELECT LOWER(handle) AS h, COALESCE(signal_role, 'standard') AS sr, trusted_qualified_at, COALESCE(entity_type, 'kol') AS et FROM smart_accounts`)
      .all() as Array<{ h?: string; sr?: string; trusted_qualified_at?: string | null; et?: string }>;
    for (const s of sRows) {
      if (s.h) {
        accountMeta.set(s.h, {
          role: normalizeSignalRole(s.sr),
          qualifiedAt: s.trusted_qualified_at || null,
          circle: String(s.et || 'kol').toLowerCase(),
        });
      }
    }
  } catch { /* minimal schema */ }

  const evidences: RawSignalEvidence[] = [];
  try {
    const edges = intelDb
      .prepare(`SELECT LOWER(entity_handle) AS eh, COALESCE(first_seen_at, last_seen_at, '') AS at FROM endorsement_edges WHERE LOWER(target_handle) = ?`)
      .all(handle) as Array<{ eh?: string; at?: string }>;
    for (const e of edges) {
      if (!e.eh || e.eh === handle) continue;
      const m = accountMeta.get(e.eh);
      evidences.push({
        actorHandle: e.eh,
        actorRole: m?.role ?? 'standard',
        trustedQualifiedAt: m?.qualifiedAt ?? null,
        circle: m?.circle ?? 'kol',
        action: 'follow',
        observedAt: e.at || nowIso,
        eventOccurredAt: e.at || nowIso,
      });
    }
  } catch { /* minimal schema */ }

  try {
    const mentions = intelDb
      .prepare(
        `SELECT LOWER(scout_handle) AS sh, COALESCE(posted_at, captured_at, '') AS at,
                tweet_id, origin_tweet_id, COALESCE(is_repost, 0) AS is_rt,
                COALESCE(has_referral_or_promo, 0) AS has_ref, COALESCE(promo_score, 0) AS ps,
                tweet_url
         FROM scout_mentions WHERE LOWER(target_handle) = ?`,
      )
      .all(handle) as Array<{
        sh?: string; at?: string; tweet_id?: string; origin_tweet_id?: string;
        is_rt?: number; has_ref?: number; ps?: number; tweet_url?: string;
      }>;
    for (const r of mentions) {
      if (!r.sh || r.sh === handle) continue;
      const m = accountMeta.get(r.sh);
      const isRepost = Number(r.is_rt || 0) === 1;
      const hasRef = Number(r.has_ref || 0) === 1 || Number(r.ps || 0) >= 35;
      evidences.push({
        actorHandle: r.sh,
        actorRole: m?.role ?? 'standard',
        trustedQualifiedAt: m?.qualifiedAt ?? null,
        circle: m?.circle ?? 'kol',
        action: isRepost ? 'repost' : 'original_post',
        observedAt: r.at || nowIso,
        eventOccurredAt: r.at || nowIso,
        tweetId: r.tweet_id || null,
        originTweetId: r.origin_tweet_id || null,
        isRepost,
        hasReferralOrPromo: hasRef,
        sourceUrl: r.tweet_url || null,
      });
    }
  } catch { /* minimal schema */ }

  const siteUrl = String(proj.website_url || '').trim();
  if (/^https?:\/\//i.test(siteUrl)) {
    let hasConcreteTime = false;
    let timeDisplayZh = '';
    try {
      const ms = intelDb
        .prepare(
          `SELECT starts_at, ends_at, time_label_zh FROM project_milestones
           WHERE LOWER(project_handle) = ? AND LOWER(COALESCE(status, '')) != 'ended'
             AND (COALESCE(starts_at, '') != '' OR COALESCE(ends_at, '') != '')
           ORDER BY starts_at ASC LIMIT 1`,
        )
        .get(handle) as { starts_at?: string; ends_at?: string; time_label_zh?: string } | undefined;
      if (ms && (ms.starts_at || ms.ends_at)) {
        hasConcreteTime = true;
        timeDisplayZh = String(ms.time_label_zh || ms.starts_at || ms.ends_at || '');
      }
    } catch { /* minimal schema */ }
    evidences.push({
      actorHandle: handle,
      actorRole: 'standard',
      action: 'official_website',
      observedAt: proj.first_seen_at || nowIso,
      websiteHasConcreteTime: hasConcreteTime,
      websiteHasEntryUrl: true,
      websiteEntryUrl: siteUrl,
      websiteTimeDisplayZh: timeDisplayZh,
      sourceUrl: siteUrl,
    });
  }

  const aggregated = aggregateIndependentEvidence(evidences);
  const decision = evaluateLaunchpadFeaturedEligibility(aggregated);
  const summaryJson = JSON.stringify({
    tier: decision.tier,
    status: decision.status,
    badge_zh: decision.badgeZh,
    independent_source_count: aggregated.independentSourceCount,
    independent_circle_count: aggregated.independentCircleCount,
    follower_signal_count: aggregated.followerSignalCount,
    propagation_count: aggregated.propagationCount,
    has_referral_or_promo: aggregated.hasReferralOrPromoOnly,
    awaiting_corroboration: decision.status === 'awaiting_corroboration',
    evaluated_at: nowIso,
  });

  let updated = false;
  try {
    const res = intelDb
      .prepare(`UPDATE projects SET v3_featured_status = ?, v3_evidence_summary_json = ?, updated_at = ? WHERE LOWER(handle) = ?`)
      .run(decision.status, summaryJson, nowIso, handle);
    updated = Number(res.changes || 0) > 0;
  } catch { /* minimal schema lacking v3_featured_status */ }

  return { handle: proj.handle, updated, decision };
}

export function syncAllLaunchpadFeaturedEligibility(
  intelDb: DatabaseSync,
  nowMs = Date.now(),
  limit = 120,
): { scanned: number; featured: number; awaiting: number } {
  const nowIso = new Date(nowMs).toISOString();
  let rows: Array<{ handle: string }> = [];
  try {
    rows = intelDb
      .prepare(
        `SELECT handle FROM projects
         WHERE pool_tier IN ('featured', 'tracked', 'observation')
           AND UPPER(COALESCE(grade, '')) != 'REJECT'
           AND (LOWER(COALESCE(sector_narrative, '')) = 'meme_launchpad' OR COALESCE(is_independent_launchpad, 0) = 1)
         ORDER BY updated_at DESC
         LIMIT ?`,
      )
      .all(limit) as Array<{ handle: string }>;
  } catch {
    return { scanned: 0, featured: 0, awaiting: 0 };
  }
  let featured = 0;
  let awaiting = 0;
  for (const r of rows) {
    const res = syncLaunchpadFeaturedEligibilityForHandle(intelDb, r.handle, nowIso);
    if (!res) continue;
    if (res.decision.status === 'featured') featured += 1;
    else awaiting += 1;
  }
  return { scanned: rows.length, featured, awaiting };
}

export function applyOptionalDossierAndV3Fields(
  intelDb: DatabaseSync,
  handle: string,
  fields: {
    stage?: string;
    launch_timing_status?: string;
    token_status?: string;
    window_text_zh?: string;
    cost_breakdown_json?: string;
    veto_badges_json?: string;
    last_researched_at?: string;
    sector_narrative?: string;
    is_independent_launchpad?: number | null;
  },
  nowIso: string,
): void {
  const ts = String(fields.token_status || '').trim().toLowerCase();
  const isPostTge = ts === 'post_tge' || ts === 'launched' || String(fields.stage || '').trim().toLowerCase() === 'post_tge';
  const effTiming = isPostTge ? 'post_tge' : (fields.launch_timing_status || '');
  const effStage = isPostTge && (!fields.stage || fields.stage === 'live' || fields.stage === 'live_open') ? 'post_tge' : (fields.stage || '');
  try {
    if (effStage || effTiming || fields.window_text_zh || fields.cost_breakdown_json || fields.veto_badges_json || fields.last_researched_at) {
      intelDb.prepare(
        `UPDATE projects SET
           stage = COALESCE(NULLIF(?, ''), stage),
           launch_timing_status = COALESCE(NULLIF(?, ''), launch_timing_status),
           window_text_zh = COALESCE(NULLIF(?, ''), window_text_zh),
           cost_breakdown_json = COALESCE(NULLIF(?, ''), cost_breakdown_json),
           veto_badges_json = COALESCE(NULLIF(?, ''), veto_badges_json),
           last_researched_at = COALESCE(NULLIF(?, ''), last_researched_at)
         WHERE LOWER(handle) = LOWER(?)`,
      ).run(
        effStage,
        effTiming,
        fields.window_text_zh || '',
        fields.cost_breakdown_json || '',
        fields.veto_badges_json || '',
        fields.last_researched_at || '',
        handle,
      );
    }
  } catch { /* minimal schema lacking optional columns */ }
  if (String(fields.sector_narrative || '').toLowerCase() === 'meme_launchpad' || fields.is_independent_launchpad === 1) {
    syncLaunchpadFeaturedEligibilityForHandle(intelDb, handle, nowIso);
  }
}
