/**
 * Wave 8 `scout_mentions` Repository — Historical Scout/KOL Mention Ledger,
 * Deterministic Promo/Shill Scoring, FTS5 Sync, and Coordinated Shill Burst Detection.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { normalizeIsoTimestamp } from '@reson/core';
import { upsertFtsDocument } from './fts.js';

export interface ScoutMentionRecord {
  id: string; dedup_key: string; scout_handle: string; scout_tier: string;
  target_handle: string; mentioned_domain: string; cashtag: string;
  tweet_id: string; tweet_url: string; tweet_text: string; excerpt: string;
  promo_score: number; source_type: string; posted_at: string; captured_at: string;
  action_type: string; local_context: string; relevance_score: number;
  origin_tweet_id: string; is_repost: number; has_referral_or_promo: number;
  event_occurred_at: string; ingested_at: string; is_backfill: number;
}

export interface RecordScoutMentionInput {
  id?: string; dedupKey?: string; scoutHandle: string; scoutTier?: string;
  targetHandle?: string; mentionedDomain?: string; cashtag?: string;
  tweetId?: string; tweetUrl?: string; tweetText?: string; urls?: string[];
  promoScore?: number; sourceType?: string; postedAt?: string; capturedAt?: string;
  actionType?: 'direct_reply' | 'pure_retweet' | 'quote_endorse' | 'body_mention' | string;
  localContext?: string; relevanceScore?: number;
  originTweetId?: string; isRepost?: boolean | number; hasReferralOrPromo?: boolean | number;
  eventOccurredAt?: string; ingestedAt?: string; isBackfill?: boolean | number;
}

export interface QueryScoutMentionsInput {
  handle?: string; domain?: string; limit?: number;
}

export interface ShillBurstDetectionInput {
  targetHandle?: string; mentionedDomain?: string; windowMinutes?: number; minAccounts?: number; nowIso?: string;
}

export interface ShillBurstDetectionResult {
  detected: boolean; clusterId: string; memberHandles: string[];
  avgPromoScore: number; mainstreamOverlapRatio: number; sampleCount: number;
}

const REF_LINK_RE = /(?:\/r\/|[?&](?:ref|referral|invite|aff|code)=|\b(?:referral|invite|affiliate)\b)/i;
const AD_DISCLOSURE_RE = /(?:#ad\b|#sponsored\b|\bsponsored\b|\bpaid\s+promo\b|\bpartnered\s+with\b|\bin\s+partnership\s+with\b|商务合作|广告推广|付费推广|赞助)/i;
const GIVEAWAY_FARM_RE = /(?:\bgiveaway\b|\brt\s*\+\s*follow\b|\bfollow\s*\+\s*rt\b|\blike\s*(?:&|and|\+)\s*rt\b|\bdrop\s+your\s+wallet\b|体验金|返佣|手续费返还|抽奖|送\s*u\b|瓜分)/i;
const INVITE_CTA_RE = /(?:\binvite\s+code\b|\breferral\s+code\b|\buse\s+my\s+link\b|\bregister\s+via\b|邀请码|专属链接|注册领|点我链接)/i;

function cleanHandle(raw?: string): string {
  return String(raw ?? '').trim().replace(/^@+/, '').toLowerCase();
}

function cleanDomain(raw?: string): string {
  const s = String(raw ?? '').trim().toLowerCase();
  if (!s) return '';
  try {
    const u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
    return u.hostname.toLowerCase().replace(/^www\./, '').replace(/\.+$/, '');
  } catch {
    return s.replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');
  }
}

function mapMentionRow(row: Record<string, unknown>): ScoutMentionRecord {
  const tweetText = String(row.tweet_text || '');
  return {
    id: String(row.id),
    dedup_key: String(row.dedup_key),
    scout_handle: String(row.scout_handle),
    scout_tier: String(row.scout_tier || 'A'),
    target_handle: String(row.target_handle || ''),
    mentioned_domain: String(row.mentioned_domain || ''),
    cashtag: String(row.cashtag || ''),
    tweet_id: String(row.tweet_id || ''),
    tweet_url: String(row.tweet_url || ''),
    tweet_text: tweetText,
    excerpt: tweetText.slice(0, 220),
    promo_score: Number(row.promo_score || 0),
    source_type: String(row.source_type || 'scout_tweet'),
    posted_at: String(row.posted_at || ''),
    captured_at: String(row.captured_at || ''),
    action_type: String(row.action_type || 'body_mention'),
    local_context: String(row.local_context || ''),
    relevance_score: row.relevance_score !== undefined && row.relevance_score !== null ? Number(row.relevance_score) : 60,
    origin_tweet_id: String(row.origin_tweet_id || row.tweet_id || ''),
    is_repost: Number(row.is_repost || 0),
    has_referral_or_promo: Number(row.has_referral_or_promo || 0),
    event_occurred_at: String(row.event_occurred_at || row.posted_at || ''),
    ingested_at: String(row.ingested_at || row.captured_at || ''),
    is_backfill: Number(row.is_backfill || 0),
  };
}

/** Deterministic 0..100 promo/affiliate/shill likelihood scorer. */
export function computePromoScore(tweetText: string, urls: string[] = []): number {
  const text = String(tweetText || '');
  const joinedUrls = (urls || []).map((u) => String(u || '')).join(' ');
  const combined = `${text}\n${joinedUrls}`;
  let score = 0;
  if (REF_LINK_RE.test(joinedUrls) || REF_LINK_RE.test(text)) score += 35;
  if (AD_DISCLOSURE_RE.test(text)) score += 35;
  if (GIVEAWAY_FARM_RE.test(text)) score += 25;
  if (INVITE_CTA_RE.test(combined)) score += 20;
  return Math.max(0, Math.min(100, score));
}

export class ScoutMentionsRepository {
  constructor(private readonly db: DatabaseSync) {}

  computePromoScore(tweetText: string, urls: string[] = []): number {
    return computePromoScore(tweetText, urls);
  }

  recordMention(input: RecordScoutMentionInput): { record: ScoutMentionRecord; inserted: boolean } {
    const scoutHandle = cleanHandle(input.scoutHandle);
    if (!scoutHandle) throw new Error('scoutHandle is required for scout_mentions');

    const targetHandle = cleanHandle(input.targetHandle);
    const mentionedDomain = cleanDomain(input.mentionedDomain);
    const cashtag = String(input.cashtag || '').trim().replace(/^\$+/, '').toUpperCase();
    const tweetId = String(input.tweetId || '').trim();
    const tweetUrl = String(input.tweetUrl || '').trim();
    const tweetText = String(input.tweetText || '').trim().slice(0, 2000);
    const capturedAt = normalizeIsoTimestamp(input.capturedAt) || new Date().toISOString();
    const postedAt = normalizeIsoTimestamp(input.postedAt) || capturedAt;
    const dedupKey = input.dedupKey?.trim() || `${scoutHandle}:${tweetId}:${targetHandle || mentionedDomain || cashtag}`;
    const promoScore =
      input.promoScore !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(input.promoScore))))
        : computePromoScore(tweetText, input.urls ?? (tweetUrl ? [tweetUrl] : []));
    const id = input.id?.trim() || `sm_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const scoutTier = String(input.scoutTier || 'A').trim().toUpperCase();
    const sourceType = String(input.sourceType || 'scout_tweet').trim();
    const actionType = String(input.actionType || 'body_mention').trim() || 'body_mention';
    const localContext = String(input.localContext || '').trim().slice(0, 600);
    const relevanceScore = input.relevanceScore !== undefined
      ? Math.max(0, Math.min(100, Math.round(Number(input.relevanceScore))))
      : 60;

    const originTweetId = String(input.originTweetId || tweetId || '').trim();
    const isRepost = input.isRepost !== undefined
      ? (input.isRepost === true || Number(input.isRepost) === 1 ? 1 : 0)
      : (actionType === 'pure_retweet' ? 1 : 0);
    const hasReferralOrPromo = input.hasReferralOrPromo !== undefined
      ? (input.hasReferralOrPromo === true || Number(input.hasReferralOrPromo) === 1 ? 1 : 0)
      : (promoScore >= 35 ? 1 : 0);
    const eventOccurredAt = normalizeIsoTimestamp(input.eventOccurredAt) || postedAt;
    const ingestedAt = normalizeIsoTimestamp(input.ingestedAt) || capturedAt;
    const isBackfill = input.isBackfill === true || Number(input.isBackfill || 0) === 1 ? 1 : 0;

    let res: { changes?: number | bigint };
    try {
      res = this.db
        .prepare(
          `INSERT OR IGNORE INTO scout_mentions (
            id, dedup_key, scout_handle, scout_tier, target_handle, mentioned_domain,
            cashtag, tweet_id, tweet_url, tweet_text, promo_score, source_type, posted_at, captured_at,
            action_type, local_context, relevance_score,
            origin_tweet_id, is_repost, has_referral_or_promo, event_occurred_at, ingested_at, is_backfill
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id, dedupKey, scoutHandle, scoutTier, targetHandle, mentionedDomain,
          cashtag, tweetId, tweetUrl, tweetText, promoScore,
          sourceType, postedAt, capturedAt, actionType, localContext, relevanceScore,
          originTweetId, isRepost, hasReferralOrPromo, eventOccurredAt, ingestedAt, isBackfill,
        );
    } catch {
      try {
        res = this.db
          .prepare(
            `INSERT OR IGNORE INTO scout_mentions (
              id, dedup_key, scout_handle, scout_tier, target_handle, mentioned_domain,
              cashtag, tweet_id, tweet_url, tweet_text, promo_score, source_type, posted_at, captured_at,
              action_type, local_context, relevance_score
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id, dedupKey, scoutHandle, scoutTier, targetHandle, mentionedDomain,
            cashtag, tweetId, tweetUrl, tweetText, promoScore,
            sourceType, postedAt, capturedAt, actionType, localContext, relevanceScore,
          );
      } catch {
        res = this.db
          .prepare(
            `INSERT OR IGNORE INTO scout_mentions (
              id, dedup_key, scout_handle, scout_tier, target_handle, mentioned_domain,
              cashtag, tweet_id, tweet_url, tweet_text, promo_score, source_type, posted_at, captured_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            id, dedupKey, scoutHandle, scoutTier, targetHandle, mentionedDomain,
            cashtag, tweetId, tweetUrl, tweetText, promoScore,
            sourceType, postedAt, capturedAt,
          );
      }
    }

    const inserted = Number(res.changes || 0) > 0;
    const row = this.db.prepare('SELECT * FROM scout_mentions WHERE dedup_key = ? LIMIT 1').get(dedupKey) as Record<string, unknown>;
    const record = mapMentionRow(row);

    if (inserted) {
      try {
        const subject = targetHandle ? `@${targetHandle}` : mentionedDomain || cashtag || scoutHandle;
        upsertFtsDocument(this.db, {
          docId: `scout_mention:${record.id}`,
          docType: 'scout_mention',
          projectHandle: targetHandle || mentionedDomain || scoutHandle,
          title: `@${scoutHandle} (${scoutTier}) -> ${subject}`,
          body: `${tweetText.slice(0, 400)} ${mentionedDomain} ${cashtag}`.trim(),
        });
      } catch {
        // Non-fatal FTS5 sync guard
      }
    }
    return { record, inserted };
  }

  queryByHandleOrDomain(input: QueryScoutMentionsInput): ScoutMentionRecord[] {
    const handle = cleanHandle(input.handle);
    const domain = cleanDomain(input.domain);
    if (!handle && !domain) return [];
    const limit = Math.min(100, Math.max(1, input.limit ?? 12));
    if (handle && domain) {
      const byH = this.db
        .prepare(`SELECT * FROM scout_mentions WHERE target_handle = ? ORDER BY posted_at DESC, captured_at DESC LIMIT ?`)
        .all(handle, limit) as Record<string, unknown>[];
      const byD = this.db
        .prepare(`SELECT * FROM scout_mentions WHERE mentioned_domain = ? ORDER BY posted_at DESC, captured_at DESC LIMIT ?`)
        .all(domain, limit) as Record<string, unknown>[];
      const seen = new Set<string>();
      const merged: Record<string, unknown>[] = [];
      for (const r of [...byH, ...byD]) {
        const id = String(r.id || r.dedup_key || '');
        if (!id || seen.has(id)) continue;
        seen.add(id);
        merged.push(r);
      }
      merged.sort((a, b) => String(b.posted_at || '').localeCompare(String(a.posted_at || '')) || String(b.captured_at || '').localeCompare(String(a.captured_at || '')));
      return merged.slice(0, limit).map(mapMentionRow);
    }
    const col = handle ? 'target_handle' : 'mentioned_domain';
    const val = handle || domain;
    const rows = this.db
      .prepare(`SELECT * FROM scout_mentions WHERE ${col} = ? ORDER BY posted_at DESC, captured_at DESC LIMIT ?`)
      .all(val, limit) as Record<string, unknown>[];
    return rows.map(mapMentionRow);
  }

  detectAndRecordShillBurst(input: ShillBurstDetectionInput): ShillBurstDetectionResult {
    const targetHandle = cleanHandle(input.targetHandle);
    const mentionedDomain = cleanDomain(input.mentionedDomain);
    if (!targetHandle && !mentionedDomain) {
      return { detected: false, clusterId: '', memberHandles: [], avgPromoScore: 0, mainstreamOverlapRatio: 0, sampleCount: 0 };
    }

    const windowMinutes = Math.max(5, Math.min(1440, Math.round(input.windowMinutes ?? 60)));
    const minAccounts = Math.max(2, Math.round(input.minAccounts ?? 3));
    const nowIso = input.nowIso || new Date().toISOString();
    const nowMs = Date.parse(nowIso) || Date.now();
    const sinceIso = new Date(nowMs - windowMinutes * 60_000).toISOString();
    const since30mMs = nowMs - 30 * 60_000;

    // Split OR into separate indexed lookups on (target_handle, posted_at) & (mentioned_domain, posted_at)
    const rows: Array<{ scout_handle: string; scout_tier: string; promo_score: number; posted_at: string }> = [];
    if (targetHandle) {
      rows.push(
        ...(this.db
          .prepare(`SELECT scout_handle, scout_tier, promo_score, posted_at FROM scout_mentions WHERE target_handle = ? AND posted_at >= ? ORDER BY posted_at DESC LIMIT 200`)
          .all(targetHandle, sinceIso) as typeof rows),
      );
    }
    if (mentionedDomain) {
      rows.push(
        ...(this.db
          .prepare(`SELECT scout_handle, scout_tier, promo_score, posted_at FROM scout_mentions WHERE mentioned_domain = ? AND posted_at >= ? ORDER BY posted_at DESC LIMIT 200`)
          .all(mentionedDomain, sinceIso) as typeof rows),
      );
    }

    const perScout = new Map<string, { tier: string; maxPromo: number; latestMs: number }>();
    for (const r of rows) {
      const h = cleanHandle(r.scout_handle);
      if (!h) continue;
      const ms = Date.parse(r.posted_at) || nowMs;
      const prev = perScout.get(h);
      if (!prev) perScout.set(h, { tier: String(r.scout_tier || 'A').toUpperCase(), maxPromo: Number(r.promo_score || 0), latestMs: ms });
      else {
        prev.maxPromo = Math.max(prev.maxPromo, Number(r.promo_score || 0));
        prev.latestMs = Math.max(prev.latestMs, ms);
      }
    }

    const memberHandles = Array.from(perScout.keys()).sort();
    const sampleCount = memberHandles.length;
    let promoSum = 0;
    let sTierCount = 0;
    let nonS30mCount = 0;
    for (const info of perScout.values()) {
      promoSum += info.maxPromo;
      if (info.tier === 'S') sTierCount += 1;
      else if (info.latestMs >= since30mMs) nonS30mCount += 1;
    }

    const avgPromoScore = sampleCount > 0 ? Number((promoSum / sampleCount).toFixed(1)) : 0;
    const mainstreamOverlapRatio = sampleCount > 0 ? Number((sTierCount / sampleCount).toFixed(4)) : 0;
    const detected =
      (sampleCount >= minAccounts && avgPromoScore >= 25) ||
      nonS30mCount >= 4 ||
      (sampleCount >= Math.max(minAccounts, 4) && mainstreamOverlapRatio < 0.25);
    if (!detected) {
      return { detected: false, clusterId: '', memberHandles, avgPromoScore, mainstreamOverlapRatio, sampleCount };
    }

    const subjectKey = targetHandle || mentionedDomain;
    const clusterId = `shill_burst:${subjectKey}:${nowIso.slice(0, 10)}`;
    const confidence = Math.min(0.98, Number((0.55 + Math.min(0.3, avgPromoScore / 200) + Math.min(0.13, sampleCount * 0.03)).toFixed(2)));

    this.db
      .prepare(
        `INSERT INTO compounding_shill_clusters (
          cluster_id, member_handles_json, burst_window_minutes, mainstream_overlap_ratio,
          sample_projects_json, confidence, detected_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(cluster_id) DO UPDATE SET
          member_handles_json = excluded.member_handles_json,
          burst_window_minutes = excluded.burst_window_minutes,
          mainstream_overlap_ratio = excluded.mainstream_overlap_ratio,
          sample_projects_json = excluded.sample_projects_json,
          confidence = MAX(compounding_shill_clusters.confidence, excluded.confidence),
          updated_at = excluded.updated_at`,
      )
      .run(clusterId, JSON.stringify(memberHandles), windowMinutes, mainstreamOverlapRatio, JSON.stringify([subjectKey]), confidence, nowIso, nowIso);

    return { detected: true, clusterId, memberHandles, avgPromoScore, mainstreamOverlapRatio, sampleCount };
  }
}
