/**
 * Wave 12C — Stage 5 Social Outcome Cross-Verification Scorer (<220L).
 * Cross-compares social posts from multiple independent non-shill scouts/players to
 * deterministically infer `crowd_win` (realized profit) vs `crowd_rekt` (rug/reverse-farm)
 * with paid-shill filtering, self-post exclusion, and sarcasm/negation protection.
 */

import { normHandle } from './types.js';

export type SocialOutcomePostSentiment = 'profit_claim' | 'rekt_complaint' | 'neutral';
export type SocialOutcomeVerdict = 'crowd_win' | 'crowd_rekt' | 'inconclusive';

export interface SocialOutcomePostInput {
  authorHandle: string; scoutPowerScore?: number | null; socialCircle?: string | null; roleAxis?: string | null;
  targetHandle: string; tweetId?: string | null; tweetUrl?: string | null;
  text: string; promoScore?: number | null; postedAt?: string | null;
}

export interface SocialOutcomeConsensusOptions {
  minAuthors?: number; minCircles?: number;
}

export interface SocialOutcomeConsensusResult {
  targetHandle: string; verdict: SocialOutcomeVerdict;
  winAuthorCount: number; rektAuthorCount: number; distinctCircles: number;
  confidence: number; sampleTweetUrls: string[]; summaryZh: string;
}

const MAX_NON_SHILL_PROMO_SCORE = 0.6;

/**
 * Checked FIRST so sarcastic/ironic complaints ("大毛个屁，被反撸麻了", "说好的吃肉结果连 gas 都不够")
 * always classify as `rekt_complaint` and NEVER leak into `profit_claim`.
 */
const REKT_COMPLAINT_RE =
  /(?:反撸|被反撸|亏麻|亏本|连\s*gas\s*都不够|猪脚饭都没|查女巫.{0,12}一刀切|误杀女巫|女巫误杀|狗庄跑路|项目方跑路|归零|砸盘割韭菜|割韭菜|维权|貔貅|大毛个屁|零毛|没吃肉|没到账|未到账|毛都没|白忙活|\b(?:rug\s*pull|rugged|honeypot|scam\s+project|exit\s+scam|sybil\s+purge|rekt\s+by|worthless\s+airdrop|dust\s+airdrop)\b)/i;

const PROFIT_CLAIM_RE =
  /(?:到账|吃肉|大毛|猪脚饭真香|领了\s*\d[\d,.]*\s*[uU刀\$kKwW万]?|卖了\s*\d[\d,.]*\s*[uU刀\$kKwW万]?|单号\s*\d[\d,.]*\s*[uU刀\$kKwW万]|翻倍出本|打新赚|空投到账|\b(?:claimed\s+\$?\d[\d,.]*|airdrop.{0,24}worth\s+\$?\d[\d,.]*|made\s+\$?\d[\d,.]*|booked\s+\d+x)\b)/i;

const UNREALIZED_WISH_RE = /(?:什么时候|何时|几时|多久|能不能|希望|期待|许愿).{0,8}(?:到账|吃肉|大毛)/;
const CONCRETE_PAYOUT_RE = /(?:领了|卖了|单号|翻倍出本|打新赚|猪脚饭真香|\b(?:claimed|worth\s+\$?\d|made\s+\$?\d|booked\s+\d+x)\b)/i;

export function classifySocialOutcomePost(rawText: string): SocialOutcomePostSentiment {
  const text = String(rawText || '').trim();
  if (!text) return 'neutral';
  if (REKT_COMPLAINT_RE.test(text)) return 'rekt_complaint';
  if (PROFIT_CLAIM_RE.test(text)) {
    if (UNREALIZED_WISH_RE.test(text) && !CONCRETE_PAYOUT_RE.test(text)) return 'neutral';
    return 'profit_claim';
  }
  return 'neutral';
}

interface AuthorRecord {
  author: string; sentiment: SocialOutcomePostSentiment; powerScore: number;
  socialCircle: string; roleAxis: string; tweetUrl: string;
}

const SENTIMENT_PRIORITY: Readonly<Record<SocialOutcomePostSentiment, number>> = {
  rekt_complaint: 3, profit_claim: 2, neutral: 1,
};

function resolveTweetUrl(post: SocialOutcomePostInput, author: string): string {
  const explicit = String(post.tweetUrl || '').trim();
  if (explicit) return explicit;
  const tid = String(post.tweetId || '').trim();
  return tid ? `https://x.com/${author}/status/${tid}` : '';
}

function measureIndependence(
  authors: ReadonlyArray<AuthorRecord>,
  minAuthors: number,
  minCircles: number,
): { distinctCircles: number; effectiveCircles: number; avgPower: number } {
  const circles = new Set<string>();
  const roles = new Set<string>();
  let powerSum = 0;
  for (const a of authors) {
    if (a.socialCircle) circles.add(a.socialCircle);
    if (a.roleAxis) roles.add(a.roleAxis);
    powerSum += a.powerScore;
  }
  const avgPower = authors.length > 0 ? powerSum / authors.length : 0;
  if (circles.size > 0) {
    return { distinctCircles: circles.size, effectiveCircles: circles.size, avgPower };
  }
  if (roles.size >= minCircles) {
    return { distinctCircles: roles.size, effectiveCircles: roles.size, avgPower };
  }
  if (authors.length >= Math.max(3, minAuthors) && avgPower >= 40) {
    const fallbackCircles = Math.max(minCircles, 2);
    return { distinctCircles: fallbackCircles, effectiveCircles: fallbackCircles, avgPower };
  }
  return { distinctCircles: authors.length > 0 ? 1 : 0, effectiveCircles: authors.length > 0 ? 1 : 0, avgPower };
}

export function evaluateSocialOutcomeConsensus(
  posts: ReadonlyArray<SocialOutcomePostInput>,
  opts: SocialOutcomeConsensusOptions = {},
): SocialOutcomeConsensusResult[] {
  const minAuthors = Math.max(2, Math.floor(Number(opts.minAuthors ?? 3)));
  const minCircles = Math.max(1, Math.floor(Number(opts.minCircles ?? 2)));

  const byTarget = new Map<string, Map<string, AuthorRecord>>();
  for (const p of Array.isArray(posts) ? posts : []) {
    const author = normHandle(p?.authorHandle);
    const target = normHandle(p?.targetHandle);
    if (!author || !target || author === target) continue;

    const promo = p?.promoScore !== undefined && p?.promoScore !== null ? Number(p.promoScore) : NaN;
    if (Number.isFinite(promo) && promo >= MAX_NON_SHILL_PROMO_SCORE) continue;

    const sentiment = classifySocialOutcomePost(p?.text || '');
    const powerScore = Math.max(0, Math.min(100, Number(p?.scoutPowerScore ?? 0) || 0));
    const socialCircle = String(p?.socialCircle || '').trim().toLowerCase();
    const roleAxis = String(p?.roleAxis || '').trim().toLowerCase();
    const tweetUrl = resolveTweetUrl(p, author);

    let targetMap = byTarget.get(target);
    if (!targetMap) {
      targetMap = new Map();
      byTarget.set(target, targetMap);
    }

    const prev = targetMap.get(author);
    if (
      !prev ||
      SENTIMENT_PRIORITY[sentiment] > SENTIMENT_PRIORITY[prev.sentiment] ||
      (sentiment === prev.sentiment && powerScore > prev.powerScore)
    ) {
      targetMap.set(author, {
        author,
        sentiment,
        powerScore,
        socialCircle: socialCircle || prev?.socialCircle || '',
        roleAxis: roleAxis || prev?.roleAxis || '',
        tweetUrl: tweetUrl || prev?.tweetUrl || '',
      });
    }
  }

  const results: SocialOutcomeConsensusResult[] = [];
  for (const [targetHandle, authorMap] of byTarget.entries()) {
    const all = Array.from(authorMap.values());
    const winAuthors = all.filter((a) => a.sentiment === 'profit_claim');
    const rektAuthors = all.filter((a) => a.sentiment === 'rekt_complaint');
    const winAuthorCount = winAuthors.length;
    const rektAuthorCount = rektAuthors.length;

    const winStats = measureIndependence(winAuthors, minAuthors, minCircles);
    const rektStats = measureIndependence(rektAuthors, minAuthors, minCircles);

    let verdict: SocialOutcomeVerdict = 'inconclusive';
    let distinctCircles = Math.max(winStats.distinctCircles, rektStats.distinctCircles);
    let confidence = Math.min(49, Math.round(12 + (winAuthorCount + rektAuthorCount) * 8));
    let supporting = [...winAuthors, ...rektAuthors];
    let summaryZh = `@${targetHandle} 暂未形成跨圈社交战果共识（盈利反馈 ${winAuthorCount} 人，反撸/亏损反馈 ${rektAuthorCount} 人）。`;

    if (winAuthorCount >= minAuthors && winStats.effectiveCircles >= minCircles && winAuthorCount >= rektAuthorCount * 2) {
      verdict = 'crowd_win';
      distinctCircles = winStats.distinctCircles;
      confidence = Math.max(
        60,
        Math.min(98, Math.round(52 + winAuthorCount * 8 + winStats.effectiveCircles * 6 + Math.min(12, winStats.avgPower * 0.15) - rektAuthorCount * 10)),
      );
      supporting = winAuthors;
      summaryZh = `社交交叉取证确认吃肉（crowd_win）：${winAuthorCount} 位跨 ${distinctCircles} 圈层非广告玩家实盘确认到账/盈利（负反馈仅 ${rektAuthorCount} 人）。`;
    } else if (rektAuthorCount >= minAuthors && rektAuthorCount > winAuthorCount) {
      verdict = 'crowd_rekt';
      distinctCircles = rektStats.distinctCircles;
      confidence = Math.max(
        60,
        Math.min(98, Math.round(55 + rektAuthorCount * 8 + rektStats.effectiveCircles * 6 + Math.min(12, rektStats.avgPower * 0.15) - winAuthorCount * 8)),
      );
      supporting = rektAuthors;
      summaryZh = `社交交叉取证确认反撸/雷盘（crowd_rekt）：${rektAuthorCount} 位独立玩家反馈反撸/亏损/女巫一刀切或跑路（正反馈仅 ${winAuthorCount} 人）。`;
    }

    const sampleTweetUrls: string[] = [];
    const seenUrls = new Set<string>();
    for (const a of supporting.sort((x, y) => y.powerScore - x.powerScore)) {
      if (a.tweetUrl && !seenUrls.has(a.tweetUrl) && sampleTweetUrls.length < 5) {
        seenUrls.add(a.tweetUrl);
        sampleTweetUrls.push(a.tweetUrl);
      }
    }

    results.push({
      targetHandle,
      verdict,
      winAuthorCount,
      rektAuthorCount,
      distinctCircles,
      confidence,
      sampleTweetUrls,
      summaryZh,
    });
  }

  return results.sort((a, b) => {
    const aDec = a.verdict === 'inconclusive' ? 0 : 1;
    const bDec = b.verdict === 'inconclusive' ? 0 : 1;
    return (
      bDec - aDec ||
      b.confidence - a.confidence ||
      b.winAuthorCount + b.rektAuthorCount - (a.winAuthorCount + a.rektAuthorCount) ||
      a.targetHandle.localeCompare(b.targetHandle)
    );
  });
}
