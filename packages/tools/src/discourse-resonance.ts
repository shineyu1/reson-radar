/**
 * Wave 12A — L0/L3 Scout Discourse Noise Filter & Cross-Circle Resonance Clusterer (<240L).
 * Pure, side-effect-free engine for clustering vetted scout tweet mentions around canonical X handles
 * while filtering out L0 fluff, giveaway farming, >72h stale tweets, paid shills, and infra noise.
 */

import { HARD_INFRA_HANDLES, INFRA_HANDLES } from '@reson/core';
import { normHandle } from './types.js';

export interface L0DiscourseNoiseInput {
  text: string;
  promoScore?: number | null;
  postedAt?: string | null;
  nowMs?: number;
}

export interface L0DiscourseNoiseResult {
  drop: boolean;
  reason?: string;
}

export interface ScoutDiscourseMentionInput {
  scoutHandle: string;
  scoutPowerScore?: number | null;
  roleAxis?: string | null;
  socialCircle?: string | null;
  targetHandle?: string | null;
  mentionedDomain?: string | null;
  tweetId?: string | null;
  tweetUrl?: string | null;
  tweetText: string;
  promoScore?: number | null;
  postedAt?: string | null;
  actionType?: string | null;
  relevanceScore?: number | null;
}

export interface ScoutDiscourseTopScout {
  handle: string;
  powerScore: number;
  roleAxis: string;
  socialCircle: string;
}

export interface ScoutDiscourseActionBreakdown {
  directReplies: number;
  retweetsAndQuotes: number;
  mentions: number;
}

export interface ScoutDiscourseCluster {
  targetHandle: string;
  mentionedDomains: string[];
  resonanceScore: number;
  scoutCount: number;
  distinctCircles: number;
  distinctRoles: number;
  topScouts: ScoutDiscourseTopScout[];
  sampleTweetUrls: string[];
  actionBreakdown: ScoutDiscourseActionBreakdown;
  summaryZh: string;
  hypothesisZh: string;
}

const MAX_DISCOURSE_AGE_MS = 72 * 3_600_000;
const CIRCLE_DECAY = [1.0, 0.5, 0.25] as const;
const VALID_TARGET_HANDLE_RE = /^[a-z0-9_]{3,20}$/;
const BUILDER_OR_VC_ROLES = new Set(['founder_builder', 'vc_angel', 'eco_official']);
const HUNTER_ROLES = new Set(['roaming_hunter', 'launchpad_scout']);

const PROTOCOL_SUBSTANCE_RE =
  /\b(?:testnet|mainnet|points?|airdrop|vault|dex|perps?|lending|yield|staking|restaking|launchpad|tge|tokenomics|github|docs|contract|audit|whitelist|waitlist|rpc|rollup|l1|l2|zk|evm|svm|defi|rwa|bridge|protocol|infra|ai\s+agent|pre-?deposit|liquidity|orderbook|clob|amm|sdk|api|funding|raised|seed\s+round|tvl|alpha|beta|mint|claim|ordinal|ordinals|inscription|runes?|brc-?20|rare\s*sat|nft|free\s*mint|freemint)\b|测试网|主网|积分|空投|质押|借贷|永续|发射台|白单|白名单|候补|合约|审计|融资|领投|机制|协议|底层|流动性|预存|交互|打新|公售|快照|铭文|符文|铸造|稀有聪|免费\s*mint/i;

const L0_GREETING_FLUFF_RE =
  /^\s*(?:(?:gm|gn|gmgm|good\s+morning|good\s+night|wagmi|lfg|ser|fren)\b|早安|晚安|早上好|晚上好)/i;

const GIVEAWAY_RAFFLE_RE =
  /(?:转发.{0,18}抽|rt.{0,24}(?:drop|leave).{0,16}(?:wallet|address|eth|sol)|giveaway.{0,30}(?:follow|rt|retweet)|(?:follow|rt).{0,30}giveaway|留地址.{0,14}抽|评论区.{0,14}(?:留地址|抽)|点赞.{0,10}转发.{0,10}抽)/i;

export function isL0DiscourseNoise(input: L0DiscourseNoiseInput): L0DiscourseNoiseResult {
  const raw = String(input?.text || '').trim();
  const stripped = raw.replace(/https?:\/\/\S+/gi, '').replace(/\s+/g, ' ').trim();
  if (!raw || stripped.length < 6) {
    return { drop: true, reason: 'empty_or_tiny_text' };
  }

  const nowMs = Number.isFinite(Number(input?.nowMs)) ? Number(input.nowMs) : Date.now();
  if (input?.postedAt) {
    const postedMs = Date.parse(String(input.postedAt));
    if (Number.isFinite(postedMs) && nowMs - postedMs > MAX_DISCOURSE_AGE_MS) {
      return { drop: true, reason: 'stale_over_72h' };
    }
  }

  const promo = input?.promoScore !== undefined && input?.promoScore !== null ? Number(input.promoScore) : NaN;
  if (Number.isFinite(promo) && promo >= 0.75) {
    return { drop: true, reason: 'paid_shill_promo' };
  }

  const hasSubstance = PROTOCOL_SUBSTANCE_RE.test(raw);
  if (L0_GREETING_FLUFF_RE.test(raw) && !hasSubstance) {
    return { drop: true, reason: 'l0_greeting_fluff' };
  }
  if (GIVEAWAY_RAFFLE_RE.test(raw) && !hasSubstance) {
    return { drop: true, reason: 'pure_giveaway_raffle' };
  }
  return { drop: false };
}

function buildTweetUrl(m: ScoutDiscourseMentionInput, scoutHandle: string): string {
  const explicit = String(m.tweetUrl || '').trim();
  if (explicit) return explicit;
  const tid = String(m.tweetId || '').trim();
  return tid ? `https://x.com/${scoutHandle}/status/${tid}` : '';
}

const ACTION_MULTIPLIERS: Readonly<Record<string, number>> = {
  direct_reply: 1.35,
  quote_endorse: 1.3,
  pure_retweet: 1.25,
};

function resolveActionMultiplier(actionType?: string | null): number {
  const key = String(actionType || '').trim().toLowerCase();
  return ACTION_MULTIPLIERS[key] ?? 1.0;
}

export function scoreScoutDiscourseClusters(
  mentions: ReadonlyArray<ScoutDiscourseMentionInput>,
  opts: { minScouts?: number; nowMs?: number } = {},
): ScoutDiscourseCluster[] {
  const minScouts = Math.max(1, Math.floor(Number(opts.minScouts ?? 2)));
  const nowMs = opts.nowMs ?? Date.now();

  interface ScoutEntry extends ScoutDiscourseTopScout {
    actionMultiplier: number;
    actionType: string;
  }
  interface Bucket {
    byScout: Map<string, ScoutEntry>;
    domains: Set<string>;
    urls: string[];
    urlSet: Set<string>;
    actionBreakdown: ScoutDiscourseActionBreakdown;
  }
  const buckets = new Map<string, Bucket>();

  for (const m of Array.isArray(mentions) ? mentions : []) {
    const scout = normHandle(m?.scoutHandle);
    const target = normHandle(m?.targetHandle);
    if (!scout || !target || scout === target) continue;
    if (!VALID_TARGET_HANDLE_RE.test(target) || /^\d+$/.test(target) || HARD_INFRA_HANDLES.has(target) || INFRA_HANDLES.has(target)) continue;

    if (m.relevanceScore !== undefined && m.relevanceScore !== null) {
      const rel = Number(m.relevanceScore);
      if (Number.isFinite(rel) && rel < 45) continue;
    }

    const noise = isL0DiscourseNoise({ text: m.tweetText, promoScore: m.promoScore, postedAt: m.postedAt, nowMs });
    if (noise.drop) continue;

    const powerScore = Math.max(0, Math.min(100, Number(m.scoutPowerScore ?? 0) || 0));
    if (powerScore < 45) continue;

    const roleAxis = String(m.roleAxis || 'roaming_hunter').trim().toLowerCase() || 'roaming_hunter';
    const socialCircle = String(m.socialCircle || 'en_ct_alpha').trim().toLowerCase() || 'en_ct_alpha';
    const actionType = String(m.actionType || 'body_mention').trim().toLowerCase() || 'body_mention';
    const actionMultiplier = resolveActionMultiplier(actionType);

    let bucket = buckets.get(target);
    if (!bucket) {
      bucket = {
        byScout: new Map(), domains: new Set(), urls: [], urlSet: new Set(),
        actionBreakdown: { directReplies: 0, retweetsAndQuotes: 0, mentions: 0 },
      };
      buckets.set(target, bucket);
    }

    if (actionType === 'direct_reply') bucket.actionBreakdown.directReplies += 1;
    else if (actionType === 'pure_retweet' || actionType === 'quote_endorse') bucket.actionBreakdown.retweetsAndQuotes += 1;
    else bucket.actionBreakdown.mentions += 1;

    const prev = bucket.byScout.get(scout);
    if (!prev || powerScore * actionMultiplier > prev.powerScore * prev.actionMultiplier) {
      bucket.byScout.set(scout, { handle: scout, powerScore, roleAxis, socialCircle, actionMultiplier, actionType });
    }

    const domain = String(m.mentionedDomain || '').trim().toLowerCase().replace(/^www\./, '');
    if (domain && domain.includes('.')) bucket.domains.add(domain);

    const url = buildTweetUrl(m, scout);
    if (url && !bucket.urlSet.has(url) && bucket.urls.length < 5) {
      bucket.urlSet.add(url);
      bucket.urls.push(url);
    }
  }

  const clusters: ScoutDiscourseCluster[] = [];
  for (const [targetHandle, bucket] of buckets.entries()) {
    const scouts = Array.from(bucket.byScout.values()).sort(
      (a, b) => b.powerScore * b.actionMultiplier - a.powerScore * a.actionMultiplier || a.handle.localeCompare(b.handle),
    );
    if (scouts.length < minScouts) continue;
    const maxPower = Math.max(...scouts.map((s) => s.powerScore));
    if (maxPower < 55) continue;

    const byCircle = new Map<string, number[]>();
    const roles = new Set<string>();
    let hasBuilderOrVc = false;
    let hasHunter = false;

    for (const s of scouts) {
      const arr = byCircle.get(s.socialCircle) ?? [];
      arr.push(s.powerScore * s.actionMultiplier);
      byCircle.set(s.socialCircle, arr);
      roles.add(s.roleAxis);
      if (BUILDER_OR_VC_ROLES.has(s.roleAxis)) hasBuilderOrVc = true;
      if (HUNTER_ROLES.has(s.roleAxis)) hasHunter = true;
    }

    let basePoints = 0;
    for (const scores of byCircle.values()) {
      scores.sort((a, b) => b - a);
      for (let i = 0; i < scores.length; i += 1) {
        const decay = i < CIRCLE_DECAY.length ? CIRCLE_DECAY[i]! : 0.1;
        basePoints += scores[i]! * 0.42 * decay;
      }
    }

    const distinctCircles = byCircle.size;
    const distinctRoles = roles.size;
    const circleBonus = distinctCircles >= 2 ? 14 * Math.min(2, distinctCircles - 1) : 0;
    const crossRoleCombo = hasBuilderOrVc && hasHunter;
    const roleBonus = crossRoleCombo ? 16 : distinctRoles >= 2 ? 10 : 0;
    const resonanceScore = Math.max(0, Math.min(100, Math.round(basePoints + circleBonus + roleBonus)));

    const circleNote = distinctCircles >= 2 ? `跨 ${distinctCircles} 个独立圈层` : '同圈层';
    const roleNote = crossRoleCombo ? '，且获机构/建设者与一线猎手交叉验证' : '';
    const endorseActions = bucket.actionBreakdown.directReplies + bucket.actionBreakdown.retweetsAndQuotes;
    const actionNote = endorseActions > 0 ? `，含 ${endorseActions} 次直接回复/转推背书` : '';
    const summaryZh = `近 72h 获 ${scouts.length} 位高权信源${circleNote}讨论 @${targetHandle}（讨论共振 ${resonanceScore} 分${roleNote}${actionNote}）。`;
    const hypothesisZh = `@${targetHandle} 在 ${distinctCircles} 个圈层引发实质讨论共振，疑似进入早期曝光或测试网/打新预热期，建议优先核验官网与未发币状态。`;

    clusters.push({
      targetHandle,
      mentionedDomains: Array.from(bucket.domains).slice(0, 5),
      resonanceScore,
      scoutCount: scouts.length,
      distinctCircles,
      distinctRoles,
      topScouts: scouts.slice(0, 5).map(({ handle, powerScore, roleAxis, socialCircle }) => ({
        handle, powerScore, roleAxis, socialCircle,
      })),
      sampleTweetUrls: bucket.urls,
      actionBreakdown: bucket.actionBreakdown,
      summaryZh,
      hypothesisZh,
    });
  }

  return clusters.sort(
    (a, b) =>
      b.resonanceScore - a.resonanceScore ||
      b.scoutCount - a.scoutCount ||
      b.distinctCircles - a.distinctCircles ||
      a.targetHandle.localeCompare(b.targetHandle),
  );
}
