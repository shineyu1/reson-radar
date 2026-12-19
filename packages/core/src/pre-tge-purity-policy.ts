/**
 * Single Source of Truth (SSOT) — Ironclad Pre-TGE Purity Gate & Verified Partner Extractor.
 * Wave 10 ("AI 当侦探填 3 道客观题 + 硬代码当法官一刀切分流 + 剥壳抓新核"):
 *  - Combines structured AI facts (`tokenStatus`, `campaignGen`) with deterministic text &
 *    mega-follower brand promo cross-checks so Post-TGE / Season 2+ / routine promos NEVER enter `发现`.
 *  - Red Line #1 (ZERO handle guessing): `extractVerifiedPartnerHandles` only returns `@handle`
 *    or `x.com/<handle>` / `twitter.com/<handle>` literally present in raw evidence text.
 */

import {
  MATURE_INFRA_AND_CHAIN_HANDLES,
  MATURE_PROTOCOL_FOLLOWER_FLOOR,
  isMajorInfraOrChainHandle,
  normalizePolicyHandle,
  parseAccountAgeDays,
  resolveEffectiveFollowers,
} from './project-maturity-policy.js';
import { isLaunchpadNamingHandleOrWebsite, isMemeLaunchpadCandidate } from './personal-plans.js';
import { LAUNCHPAD_WATCHLIST } from './launchpad-watchlist.js';

const MATURE_GIANT_LAUNCHPAD_HANDLES = new Set([
  'pumpdotfun', 'pumpfun', 'four_meme_', 'fourdotmemezh', 'flapdotsh',
  'bonk_fun', 'bagsapp', 'believeapp', 'clankeronbase', 'clanker_world',
  'virtuals_io', 'raydiumprotocol', 'meteoraag', 'pancakefi', 'pinkecosystem',
]);

const NON_GIANT_WATCHLIST_LAUNCHPAD_HANDLES = new Set(
  LAUNCHPAD_WATCHLIST
    .map((entry) => normalizePolicyHandle(entry.x_handle || ''))
    .filter((h) => Boolean(h) && !MATURE_GIANT_LAUNCHPAD_HANDLES.has(h)),
);

export const TOKEN_STATUSES = ['pre_tge', 'post_tge', 'new_sub_token', 'no_token'] as const;
export type TokenStatus = (typeof TOKEN_STATUSES)[number];

export const CAMPAIGN_GENS = ['genesis_s1', 'season_2_plus', 'routine_promo'] as const;
export type CampaignGen = (typeof CAMPAIGN_GENS)[number];

export const MEGA_MATURE_BRAND_FOLLOWER_FLOOR = 100_000;

export const POST_TGE_LIVE_TOKEN_RE =
  /\$(?!USD[CT]?\b|DAI\b|ETH\b|SOL\b|BNB\b|BTC\b|WETH\b|WBTC\b)[A-Z0-9]{2,12}\s*(?:已上线|已在|(?<!即将|预计|计划|拟于|尚未|还未)上线\s*(?:Hyperliquid|Binance|OKX|Bybit|Upbit|Coinbase|Uniswap|Raydium|Pancake|现货|主网交易))|原生代币.{0,14}已(?:上线|流通)|代币.{0,12}已(?:上线现货|上线流通|完成\s*TGE|开放交易)|\b(?:token\s+is\s+live\s+on|already\s+listed\s+on|spot\s+trading\s+live)\b/i;

export const SEASON_2_PLUS_RE =
  /Season\s*1\s*已(?:向|封盘|结束|快照|分发)|第[一1]季\s*已(?:向|封盘|结束|快照|分发)|第二季空投进行中|第[二三四五2-9]季(?:空投|挖矿|积分).{0,20}(?:进行中|开启)|\bSeason\s*[2-9]\s*(?:airdrop|mining|points)\s+(?:is\s+)?live\b/i;

const MEGA_MATURE_BRAND_PROMO_RE =
  /硬件钱包|老牌|成熟(?:钱包|应用|交易所|品牌)|钱包(?:应用|联合|活动)|联合(?:活动|盲盒|空投|抽奖|推广)|盲盒(?:活动|抽奖)|交易(?:挑战)?赛|交易竞赛|现货交易|品牌合作|常规(?:营销|推广|运营)|联名(?:活动|盲盒|卡)|partner\s+(?:promo|campaign|giveaway|blindbox)|co-?host|blind\s*box|mystery\s*box|giveaway|raffle|trading\s+comp|hardware\s+wallet|wallet\s+app|\b(?:wallet|exchange)\b.{0,28}\b(?:campaign|event|promo|collab|blind\s*box|giveaway)\b/i;

const RESERVED_X_PATH_SEGMENTS = new Set([
  'home', 'explore', 'notifications', 'messages', 'intent', 'search', 'settings',
  'share', 'status', 'hashtag', 'compose', 'login', 'signup', 'tos', 'privacy', 'about',
]);

export interface PreTgePurityGateInput {
  handle?: string; tokenStatus?: TokenStatus | string | null; campaignGen?: CampaignGen | string | null;
  sectorNarrative?: string | null; mechanismType?: string | null;
  extractedNewHandles?: string[]; poolTier?: string | null; opportunityKind?: string | null;
  followers?: number | null; firstSeenFollowers?: number | null;
  accountCreatedAt?: string | null; firstSeenAt?: string | null; nowMs?: number;
  isOldProtocolWhitelist?: boolean; extraInfraHandles?: ReadonlySet<string>;
  text?: string | null; oneLinerZh?: string | null; oneLinerEn?: string | null;
  whyWorthZh?: string | null; whyWorthEn?: string | null; howToPlayZh?: string | null; howToPlayEn?: string | null;
  riskNoteZh?: string | null; riskNoteEn?: string | null; campaignPhaseZh?: string | null; campaignSummaryZh?: string | null;
}

export interface PreTgePurityGateResult {
  effectiveTokenStatus: TokenStatus; effectiveCampaignGen: CampaignGen;
  postTgeTextHit: boolean; season2TextHit: boolean; isMegaMatureBrandPromo: boolean;
  allowInMainDiscover: boolean; enforcedPoolTier: string; enforcedOpportunityKind?: 'old_protocol_play';
  reasonZh: string; reasonEn: string;
}

function parseTokenStatus(raw: unknown): TokenStatus | null {
  const s = String(raw ?? '').trim().toLowerCase();
  return (TOKEN_STATUSES as readonly string[]).includes(s) ? (s as TokenStatus) : null;
}

function parseCampaignGen(raw: unknown): CampaignGen | null {
  const s = String(raw ?? '').trim().toLowerCase();
  return (CAMPAIGN_GENS as readonly string[]).includes(s) ? (s as CampaignGen) : null;
}

export function evaluatePreTgePurityGate(input: PreTgePurityGateInput): PreTgePurityGateResult {
  const explicitToken = parseTokenStatus(input.tokenStatus);
  const explicitGen = parseCampaignGen(input.campaignGen);
  const corpus = [
    input.text, input.oneLinerZh, input.oneLinerEn, input.whyWorthZh, input.whyWorthEn,
    input.howToPlayZh, input.howToPlayEn, input.riskNoteZh, input.riskNoteEn,
    input.campaignPhaseZh, input.campaignSummaryZh,
  ].filter(Boolean).join('\n');

  const postTgeTextHit = Boolean(corpus && POST_TGE_LIVE_TOKEN_RE.test(corpus));
  const season2TextHit = Boolean(corpus && SEASON_2_PLUS_RE.test(corpus));
  const effectiveFollowers = resolveEffectiveFollowers(input.followers ?? null, input.firstSeenFollowers ?? null);
  const isMegaMatureBrandPromo =
    effectiveFollowers >= MEGA_MATURE_BRAND_FOLLOWER_FLOOR &&
    (MEGA_MATURE_BRAND_PROMO_RE.test(corpus) || isMajorInfraOrChainHandle(input.handle || '', input.extraInfraHandles));

  let effectiveTokenStatus: TokenStatus = 'pre_tge';
  if (explicitToken === 'new_sub_token') effectiveTokenStatus = 'new_sub_token';
  else if (explicitToken === 'post_tge' || postTgeTextHit) effectiveTokenStatus = 'post_tge';
  else if (explicitToken === 'no_token') effectiveTokenStatus = 'no_token';

  let effectiveCampaignGen: CampaignGen = 'genesis_s1';
  if (explicitGen === 'season_2_plus' || season2TextHit) effectiveCampaignGen = 'season_2_plus';
  else if (explicitGen === 'routine_promo' || (isMegaMatureBrandPromo && effectiveTokenStatus !== 'new_sub_token')) {
    effectiveCampaignGen = 'routine_promo';
  }

  const rawTier = String(input.poolTier || 'observation').trim().toLowerCase();
  const cleanHandle = normalizePolicyHandle(input.handle || '');
  const isNewSubToken = effectiveTokenStatus === 'new_sub_token';
  const whitelisted = Boolean(input.isOldProtocolWhitelist);
  const isMatureGiantLaunchpad = MATURE_GIANT_LAUNCHPAD_HANDLES.has(cleanHandle);
  const normSector = String(input.sectorNarrative || '').trim().toLowerCase();
  const isExplicitLaunchpadSector = normSector === 'meme_launchpad' || normSector === 'meme launchpad';
  const isMemeLaunchpad =
    !isMajorInfraOrChainHandle(cleanHandle, input.extraInfraHandles) &&
    (isExplicitLaunchpadSector ||
      NON_GIANT_WATCHLIST_LAUNCHPAD_HANDLES.has(cleanHandle) ||
      isLaunchpadNamingHandleOrWebsite(cleanHandle) ||
      isMemeLaunchpadCandidate({
        handle: cleanHandle,
        sector_narrative: input.sectorNarrative,
        mechanism_type: input.mechanismType,
        one_liner_zh: input.oneLinerZh,
        one_liner_en: input.oneLinerEn,
        text: corpus,
      }));
  const ageDays = parseAccountAgeDays(input.firstSeenAt || input.accountCreatedAt, input.nowMs ?? Date.now());
  const isYoungOrSmallLaunchpad =
    isMemeLaunchpad &&
    !isMatureGiantLaunchpad &&
    (effectiveFollowers < MATURE_PROTOCOL_FOLLOWER_FLOOR || (ageDays !== null && ageDays <= 30));
  const memeLaunchpadNoTokenExempt =
    effectiveTokenStatus === 'no_token' &&
    isMemeLaunchpad &&
    effectiveCampaignGen !== 'season_2_plus' &&
    effectiveCampaignGen !== 'routine_promo' &&
    !isMegaMatureBrandPromo;
  const memeLaunchpadFirstWaveExempt =
    effectiveTokenStatus === 'post_tge' &&
    isYoungOrSmallLaunchpad &&
    effectiveCampaignGen !== 'season_2_plus' &&
    effectiveCampaignGen !== 'routine_promo' &&
    !isMegaMatureBrandPromo;
  const blocked =
    !isNewSubToken &&
    !whitelisted &&
    !memeLaunchpadNoTokenExempt &&
    !memeLaunchpadFirstWaveExempt &&
    (effectiveTokenStatus === 'post_tge' ||
      effectiveTokenStatus === 'no_token' ||
      effectiveCampaignGen === 'season_2_plus' ||
      effectiveCampaignGen === 'routine_promo' ||
      isMegaMatureBrandPromo);

  if (!blocked) {
    return {
      effectiveTokenStatus,
      effectiveCampaignGen,
      postTgeTextHit,
      season2TextHit,
      isMegaMatureBrandPromo,
      allowInMainDiscover: true,
      enforcedPoolTier: rawTier,
      ...(isNewSubToken ? { enforcedOpportunityKind: 'old_protocol_play' as const } : {}),
      reasonZh: isNewSubToken
        ? '老团队官宣全新未上线子代币，标记老团队新盘放行发现页'
        : memeLaunchpadFirstWaveExempt
          ? '新发射台首波豁免（低粉/30天内新台自发平台币不按普通 Post-TGE 红线淘汰）'
          : memeLaunchpadNoTokenExempt
            ? 'Meme 发射台专属放行（供散户发射/打新代币，不要求自有平台币）'
            : '',
      reasonEn: isNewSubToken
        ? 'Established team launching brand-new unlaunched sub-token; allowed as old_protocol_play'
        : memeLaunchpadFirstWaveExempt
          ? 'New launchpad first-wave exemption (early launchpad token preserved in active pool)'
          : memeLaunchpadNoTokenExempt
            ? 'Meme launchpad retail-launch venue exception (no platform token required)'
            : '',
    };
  }

  const enforcedPoolTier = rawTier === 'featured' || rawTier === 'tracked' ? 'archived' : rawTier;
  let reasonZh = '成熟品牌常规营销/联合活动（非未发币头矿），按纯 Pre-TGE 红线归档';
  let reasonEn = 'Mature brand routine promo (not an unlaunched Pre-TGE genesis campaign); archived out of Discover.';
  if (effectiveTokenStatus === 'post_tge' && effectiveCampaignGen === 'season_2_plus') {
    reasonZh = '主代币已上线流通且属第二季及以后续命活动，按纯 Pre-TGE 红线归档';
    reasonEn = 'Token already live post-TGE with Season 2+ continuation campaign; archived out of Discover.';
  } else if (effectiveTokenStatus === 'post_tge') {
    reasonZh = '主代币已完成 TGE / 上线现货流通，按纯 Pre-TGE 红线归档';
    reasonEn = 'Primary token already live post-TGE; archived out of Discover.';
  } else if (effectiveTokenStatus === 'no_token') {
    reasonZh = '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档';
    reasonEn = 'No-token utility product; archived out of Discover.';
  } else if (effectiveCampaignGen === 'season_2_plus') {
    reasonZh = '发币后第二季及以后续命空投/积分活动，按纯 Pre-TGE 红线归档';
    reasonEn = 'Season 2+ post-snapshot continuation campaign; archived out of Discover.';
  }

  return {
    effectiveTokenStatus,
    effectiveCampaignGen,
    postTgeTextHit,
    season2TextHit,
    isMegaMatureBrandPromo,
    allowInMainDiscover: false,
    enforcedPoolTier,
    reasonZh,
    reasonEn,
  };
}

/**
 * Red Line #1 (ZERO handle guessing):
 * Extracts ONLY literal `@handle` or `x.com/<handle>` / `twitter.com/<handle>` mentions
 * verbatim from `rawCorpus`, filtering out `selfHandle`, known infra/chains, and short/invalid tokens.
 */
export function extractVerifiedPartnerHandles(
  rawCorpus: string,
  selfHandle?: string,
  extraInfraSet?: ReadonlySet<string>,
): string[] {
  const text = String(rawCorpus || '');
  if (!text.trim()) return [];
  const self = normalizePolicyHandle(selfHandle || '');
  const out: string[] = [];
  const seen = new Set<string>();

  const consider = (raw: string) => {
    const clean = normalizePolicyHandle(raw);
    if (!clean || clean.length < 3 || clean.length > 20 || /^\d+$/.test(clean)) return;
    if (clean === self || seen.has(clean) || RESERVED_X_PATH_SEGMENTS.has(clean)) return;
    if (MATURE_INFRA_AND_CHAIN_HANDLES.has(clean) || extraInfraSet?.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  for (const m of text.matchAll(/(?:^|[^a-zA-Z0-9_])@([a-zA-Z0-9_]{3,20})\b/g)) {
    consider(m[1] || '');
  }
  for (const m of text.matchAll(/(?:https?:\/\/)?(?:www\.)?(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{3,20})(?=[/?#\s"'<>.,!?;:)）]|$)/gi)) {
    consider(m[1] || '');
  }
  return out;
}
