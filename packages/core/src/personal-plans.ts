/**
 * Wave 21 Personal Pro Billing Cycles & Canonical Discover Sector Taxonomy (`personal-plans.ts`, <130 lines).
 * All personal cycles map to DB `plan_code: 'pro_personal'` so SQLite CHECK constraints stay 100% intact.
 */

import { EXPLICIT_GAMEFI_SECTORS, isGameFiSectorCore } from './sector-gamefi.js';
import { EXPLICIT_NFT_SECTORS, isNftSectorCore } from './sector-nft.js';
import {
  hasExplicitLaunchpadNegation, hasRealAiSummary, isNonProjectOrNonLaunchpadUrl, isNonProtocolEntityKind,
  isPersonalOrNonPlayableAccount, isThirdPartyLaunchpadHostUrl, isZeroAiPlaceholderSummary, normalizeIndependentLaunchpadFlag,
} from './entity-purity-guard.js';
import { isWatchlistLaunchpadHandle } from './launchpad-board-policy.js';

export type PersonalBillingCycle = 'monthly' | 'quarterly' | 'yearly';

export const MAX_CONCURRENT_SESSIONS_PERSONAL = 2;
export const MAX_CONCURRENT_SESSIONS_OWNER = 99;

export interface PersonalCyclePlanItem {
  cycle: PersonalBillingCycle; plan_code: 'pro_personal'; label_zh: string; label_en: string;
  duration_days: number; price_usd: number; per_month_usd: number; discount_badge_zh: string; discount_badge_en: string;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
const positiveNum = (raw: string | undefined, fallback: number): number => {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? round2(n) : fallback;
};

export function resolvePersonalCycleCatalog(env?: Record<string, string | undefined>): PersonalCyclePlanItem[] {
  const e = env ?? process.env;
  const monthlyPrice = positiveNum(e.PRO_MONTHLY_PRICE_USD || e.PRO_PERSONAL_PRICE_USD, 29);
  const quarterlyPrice = positiveNum(e.PRO_QUARTERLY_PRICE_USD, 75);
  const yearlyPrice = positiveNum(e.PRO_YEARLY_PRICE_USD, 249);
  return [
    { cycle: 'monthly', plan_code: 'pro_personal', label_zh: '月付', label_en: 'Monthly', duration_days: 30, price_usd: monthlyPrice, per_month_usd: round2(monthlyPrice), discount_badge_zh: '灵活按月', discount_badge_en: 'Flexible' },
    { cycle: 'quarterly', plan_code: 'pro_personal', label_zh: '季付', label_en: 'Quarterly', duration_days: 90, price_usd: quarterlyPrice, per_month_usd: round2(quarterlyPrice / 3), discount_badge_zh: '约 86 折 · 省 $12', discount_badge_en: 'Save 14%' },
    { cycle: 'yearly', plan_code: 'pro_personal', label_zh: '年付', label_en: 'Yearly', duration_days: 365, price_usd: yearlyPrice, per_month_usd: round2(yearlyPrice / 12), discount_badge_zh: '约 71 折 · 省 $99', discount_badge_en: 'Save 28%' },
  ];
}

export function resolveRequestedBillingCycle(rawCycle?: unknown, rawPlanCode?: unknown): PersonalBillingCycle {
  for (const raw of [rawCycle, rawPlanCode]) {
    const clean = String(raw || '').trim().toLowerCase();
    if (clean === 'yearly' || clean === 'pro_yearly') return 'yearly';
    if (clean === 'quarterly' || clean === 'pro_quarterly') return 'quarterly';
    if (clean === 'monthly' || clean === 'pro_monthly') return 'monthly';
  }
  return 'monthly';
}

export type DiscoverSectorSlug =
  | 'all'
  | 'meme_launchpad'
  | 'gamefi'
  | 'nft'
  | 'perp_dex'
  | 'tcg_rwa'
  | 'stable_yield'
  | 'ai_agent'
  | 'prediction'
  | 'infra_chain';

export interface DiscoverSectorMeta {
  slug: DiscoverSectorSlug;
  label_zh: string;
  label_en: string;
}

export const DISCOVER_SECTOR_META: ReadonlyArray<DiscoverSectorMeta> = [
  { slug: 'all', label_zh: '全部赛道', label_en: 'All Sectors' },
  { slug: 'meme_launchpad', label_zh: 'Meme 发射台', label_en: 'Meme Launchpad' },
  { slug: 'gamefi', label_zh: 'GameFi', label_en: 'GameFi' },
  { slug: 'nft', label_zh: 'NFT', label_en: 'NFT' },
  { slug: 'perp_dex', label_zh: 'Perp & 交易', label_en: 'Perp & Trading' },
  { slug: 'tcg_rwa', label_zh: '链上抽卡 & 潮玩', label_en: 'TCG & Collectibles' },
  { slug: 'stable_yield', label_zh: '稳定币 & 生息', label_en: 'Stable & Yield' },
  { slug: 'ai_agent', label_zh: 'AI & Agent', label_en: 'AI & Agent' },
  { slug: 'prediction', label_zh: '预测市场', label_en: 'Prediction' },
  { slug: 'infra_chain', label_zh: '公链 & 基建', label_en: 'Infra & Chain' },
];

const DIRECT_SLUGS = new Set<Exclude<DiscoverSectorSlug, 'all'>>([
  'meme_launchpad', 'gamefi', 'nft', 'perp_dex', 'tcg_rwa', 'stable_yield', 'ai_agent', 'prediction', 'infra_chain',
]);

export interface SectorClassificationInput {
  handle?: string | null;
  display_name?: string | null;
  website_url?: string | null;
  sector_narrative?: string | null;
  mechanism_type?: string | null;
  sub_narrative?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  why_worth_zh?: string | null;
  why_worth_en?: string | null;
  bio?: string | null;
  risk_note_zh?: string | null;
  risk_note_en?: string | null;
  entity_kind?: string | null;
  is_independent_launchpad?: number | boolean | null;
}

/**
 * Strong negative SSOT gate rejecting personal streamers, traders, market commentators,
 * KOL personal accounts, referral-only accounts, and non-playable entities.
 * Delegates to unified `isPersonalOrNonPlayableAccount` in `entity-purity-guard.ts`.
 */
export function isPersonalCommentaryOrNonProjectAccount(
  input: SectorClassificationInput & { displayName?: string | null; text?: string | null },
): boolean {
  return isPersonalOrNonPlayableAccount(input);
}

const MEME_LAUNCHPAD_EXCLUDE_FUNDRAISING_RE =
  /(?<!no\s|zero\s|non-|anti-)\b(?:ico|ido|ieo|ifo|igo|ino)\b|\b(?:crowdfund(?:ing)?|fundrais(?:ing|er)|presale\s*(?:platform|launchpad)|fixed[\s-]*(?:allocation|price)\s*(?:sale|launchpad|fundrais\w*)|token\s*sale\s*(?:platform|launchpad)|capital\s*formation\s*(?:platform|launchpad)|venture\s*launchpad|angel\s*(?:launchpad|investing))\b|(?<!无|非|零|免|不搞|拒绝)(?:众筹|募资平台|公募平台|私募平台|公募发射台|私募发射台|固定份额)|(?:ICO|IDO|IEO)\s*(?:发射台|募资|平台)/i;

const MEME_LAUNCHPAD_EXCLUDE_AGENT_OR_TOOL_RE =
  /\b(?:ai\s*trading\s*agent|trading\s*agent|autonomous\s*trading|trading\s*terminal|sniper\s*bot|copy[\s-]*trading\s*(?:bot|terminal)|dex\s*aggregator|meme\s*trading\s*terminal|token\s*(?:generator|creator|minter|deployer)\s*tool|no[\s-]*code\s*(?:token|contract)\s*(?:deployer|creator|generator)|erc-?20\s*(?:generator|minter)|spl\s*token\s*(?:creator|minter)|launchpad\s*aggregator|multi[\s-]*launchpad\s*(?:tool|workbench|aggregator)|batch\s*(?:token\s*)?(?:launch|deploy)|(?:bitcoin|btc)\s*wallet|wallet\s*(?:\+|and|&)\s*(?:nft|dex|marketplace)|lending\s*protocol|borrowing\s*protocol|money\s*market|ai\s*(?:compute|inference|research)\s*(?:network|layer|platform)|decentralized\s*(?:compute|gpu)|vc\s*tracker|telegram\s*(?:trading\s*)?bot|tg\s*(?:trading\s*)?bot)\b|AI\s*交易代理|交易代理\s*DEX|交易终端|狙击机器人|跟单机器人|聚合交易终端|发币小工具|纯发币工具|一键发币工具|合约部署工具|无代码发币工具|聚合.{0,8}发射台|批量发币工作台|比特币钱包|钱包.{0,4}(?:市场|DEX|交易)|借贷协议|AI\s*(?:算力|推理|研究平台)|TG\s*机器人|VC\s*追踪工具/i;

const NON_MEME_VERTICAL_LAUNCHPAD_RE =
  /\b(?:nft|erc-?721|collectibles?|art|ordinals|inscriptions?|gamefi|gaming|rwa)\s*(?:launchpad|launch\s*platform|marketplace|mint(?:ing)?|collection|publisher)\b|\b(?:nft\s+minting,\s*launchpad|omnichain\s+nft\s+marketplace|inscription\s+launchpad|erc-?721\s+nft)\b|(?:NFT|藏品|艺术品|铭文|链游|游戏|RWA)\s*(?:发射台|发射平台|发行平台|市场与发射平台|市场与\s*Launchpad|铸造、?发售与二级交易市场|基础设施|合集)|比特币铭文（Ordinals|单个.{0,8}(?:Meme|迷因|模因)?币|公平铸造币/i;

const PASSIVE_LAUNCHED_ON_PAD_RE =
  /\b(?:launched|launching|launches|born|minted|created|migrated|graduated|deployed|debuting|debuts)\s+(?:on|from|via|through)\s+(?:the\s+)?(?:[a-z0-9._-]+\s+){0,3}(?:pump\.?\s*fun|four\.?\s*meme|pons|sentx|bonk\.?\s*fun|flap(?:\.sh)?|bags\.?\s*fm|clanker|launchpad|launch\s*pad)\b|\b(?:via|on)\s+(?:the\s+)?(?:[a-z0-9._-]+\s+){0,2}(?:pump\.?\s*fun|four\.?\s*meme|pons|sentx|bonk\.?\s*fun|flap(?:\.sh)?|bags\.?\s*fm|clanker)\s*(?:launchpad|launch\s*pad)?\b|\bpump\.?\s*fun\s+(?:meme\s*)?(?:token|coin)\b|(?:通过|经|经由|借助|依托|在|由)\s*[^，。；;\n]{0,28}?(?:发射台|发射平台|发币台|发币平台|启动台|pump\.?\s*fun|four\.?\s*meme|pons|sentx|bonk\.?\s*fun|flap(?:\.sh)?|bags\.?\s*fm|clanker)\s*(?:首发|发行|发射|上线|起盘|铸造|毕业|诞生|起步|起家|推出)|(?:源自|诞生于|起家于|毕业自|发行于|首发于)\s*[^，。；;\n]{0,20}?(?:pump\.?\s*fun|four\.?\s*meme|pons|sentx|bonk\.?\s*fun|flap(?:\.sh)?|bags\.?\s*fm|clanker|发射台|发射平台|发币台)|(?:通过|在|经|由)\s*[^，。；;\n]{0,20}?(?:pump\.?\s*fun|four\.?\s*meme|pons|sentx|bonk\.?\s*fun|flap(?:\.sh)?|bags\.?\s*fm|clanker|发射台)\s*(?:发行|发射|首发|上线|部署|创建)的?\s*[^，。；;\n]{0,16}?(?:梗币|代币|指数代币|模因币|meme\s*币|迷因币|nft|合集|预售应用|模式|活动)|(?:是|为)\s*[^，。；;\n]{0,24}?(?:flap\.?\s*sh|pump\.?\s*fun|four\.?\s*meme|bags\.?\s*fm|clanker|bonk\.?\s*fun|发射台)\s*(?:上|生态)的?\s*[^，。；;\n]{0,20}?(?:预售应用|代币|指数代币|迷因币|模因币|梗币|模式|活动|应用)/i;

const SELF_IS_LAUNCHPAD_RE =
  /\b(?:is\s+(?:a|an|the)\s+(?:[a-z0-9._-]+\s+){0,5}(?:meme(?:coin)?\s*|token\s*)?(?:launchpad|launch\s*platform)|bonding[\s_-]*curve(?:[\s_-]*fair)?)\b|(?:是|主打|定位为)[^，。；;\n通过经]{0,20}(?:发射台|发射平台|发币平台|发行平台|启动台|联合曲线)(?!\s*(?:首发|发行|发射|上线|铸造))/i;

const STRONG_MEME_LAUNCHPAD_RE =
  /\b(?:meme[\s_-]*(?:coin[\s_-]*)?(?:launchpad|launch\s*platform|launcher|factory|pad)|launchpad[\s_-]*meme|memecoin[\s_-]*(?:launchpad|launcher|platform)|bonding[\s_-]*curve(?:[\s_-]*fair)?|launch[\s_-]*curve|four\.?\s*meme|nad\.?\s*fun|sunpump|letsbonk|believe\.?\s*app|token[\s_-]*launchpad|fair[\s-]*launch\s*(?:pad|platform|protocol)|one[\s-]*click\s*(?:token\s*)?launch(?:pad|er)?|launch\s*meme\s*coins?)\b|meme\s*(?:币|资产)?(?:发射台|发射平台|发币平台|发行平台|启动台|打新台|公平发射)|联合曲线|发行曲线|资产发行台|内盘(?:发射|交易|联合曲线|打满|毕业)|发币内盘|公平发射(?:台|平台)|公平启动(?:台|平台)|发币平台|代币发射(?:台|平台)|一键发币(?:平台|发射台)?|泵盘发射台/i;

const GENERIC_LAUNCHPAD_RE = /\b(?:launchpad|launch\s*pad|memepad|launch\s*curve)\b|发射台|资产发行台/i;
const EXPLICIT_LAUNCHPAD_AI_SEMANTIC_RE =
  /发射台|发币平台|发射层|发行平台|启动(?:台|平台)|打新(?:台|平台)|联合曲线|一键发币|代币发行平台|公平发射(?:台|平台)|\b(?:launchpad|launch\s*pad|bonding[\s_-]*curve|fair[\s_-]*launch|memepad)\b/i;

const LEGACY_NON_LAUNCHPAD_EXCLUDE_RE =
  /(?:全链上|像素|头像|手绘|艺术|收藏品?|PFP)\s*NFT|NFT\s*(?:合集|头像|藏品|收藏品|项目)|\b(?:pfp|pixel\s*art|on-?chain)\s*nft\b|\b\d[\d,]*\s*(?:枚|个)?\s*(?:全链上)?[^\n，。；;]{0,12}NFT\b|\b(?:gamefi|on-?chain\s*game|web3\s*game|blockchain\s*game|play[\s-]*to[\s-]*earn|p2e|rpg)\b|链游|区块链游戏|链上游戏|质押节点(?:托管|服务)|节点托管(?:服务商?)?|非托管.{0,6}质押|\b(?:staking\s*node|node\s*hosting|validator\s*node|solo\s*staking)\b|行业协会|加密谷协会|区块链协会|非营利(?:协会|组织)|\b(?:crypto\s*valley\s*association|industry\s*association|non-?profit\s*association|trade\s*association)\b/i;

const PERSONAL_LAUNCHPAD_PROFILE_URL_RE =
  /(?:^|\/\/|\.)(?:pump\.fun\/(?:u|profile|coin|join)\/|four\.meme\/(?:user|profile)\/)/i;
const NON_LAUNCHPAD_FUN_HANDLES = new Set([
  'havefun', 'havingfun', 'justforfun', 'forfun', 'unfun', 'notfun', 'sofun', 'toofun', 'gofun',
  'notepad', 'thinkpad', 'ipad', 'trackpad', 'touchpad', 'gamepad', 'keypad', 'launchdarkly',
  'launchnodes', 'productlaunch', 'pumpdotfun', 'pumpfun',
]);
const DOT_FUN_HANDLE_RE = /(?:dotfun|_fun|\.fun|[a-z0-9]{2,}fun)(?:io|xyz|app|hq|_)?$/i;
const DOT_FUN_DOMAIN_RE = /(?:^|\/\/|\.)([a-z0-9-]{2,}\.fun)(?:[/?#]|$)/i;
const LAUNCHPAD_NAMING_HANDLE_RE =
  /(?:memepad|launchpad|[a-z0-9]{2,}pad(?:_[a-z0-9]{2,6})?|[a-z0-9]{2,}launch(?:y|er|pad|io|xyz)?|launch(?:pad|y|er|fun|dotfun|coin|meme|token|fi|dex|swap|app|hq|io|xyz|on|_)[a-z0-9_]*|[a-z0-9]{2,}pump(?:fun|pad|io)?)$/i;
const LAUNCHPAD_NAMING_DOMAIN_RE =
  /(?:^|\/\/|\.)([a-z0-9-]*(?:memepad|launchpad|launchy|[a-z0-9]{2,}pad|[a-z0-9]{2,}pump)\.[a-z]{2,10})(?:[/?#]|$)/i;
const LAUNCHPAD_BIO_OR_TWEET_CUE_RE =
  /\b(?:token\s*launchpad|meme(?:coin)?\s*launchpad|fair\s*launch(?:pad)?|bonding\s*curve|launch\s+(?:your|a|any)\s+(?:token|coin|meme)|graduat(?:es?|ing)\s+(?:to|on|from)\s+(?:raydium|uniswap|dex|amm|pancake)|memepad|one[\s-]*click\s+(?:token|coin)\s+launch)\b|发币平台|代币发射(?:台|平台)|公平发射|联合曲线|内盘(?:打满|毕业|发射)|发射台/i;
const DOT_FUN_SEMANTIC_CUE_RE =
  /\b(?:launch(?:pad|er|ing)?|token|meme(?:coin)?|bonding|curve|fair\s*launch|coin|graduat\w*|deploy|mint|pump|trade|dex)\b|代币|发币|发射|内盘|打新|联合曲线|公平/i;

export interface MemeLaunchpadCandidateInput extends SectorClassificationInput {
  handle?: string | null;
  displayName?: string | null;
  bio?: string | null;
  website?: string | null;
  text?: string | null;
}

/**
 * Checks whether a handle or website carries a `.fun` launchpad naming/domain shape
 * (strictly excluding personal trader profile links like `pump.fun/u/Mudo9453`).
 */
export function isDotFunHandleOrWebsite(
  handle?: string | null,
  website?: string | null,
): boolean {
  const site = String(website || '').trim();
  if (site && (PERSONAL_LAUNCHPAD_PROFILE_URL_RE.test(site) || isThirdPartyLaunchpadHostUrl(handle, site))) {
    return false;
  }

  if (site) {
    const domMatch = site.match(DOT_FUN_DOMAIN_RE);
    const dom = String(domMatch?.[1] || '').toLowerCase();
    if (dom && dom !== 'pump.fun') return true;
  }

  const h = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!h || NON_LAUNCHPAD_FUN_HANDLES.has(h)) return false;
  return DOT_FUN_HANDLE_RE.test(h);
}

/**
 * Checks whether a handle or website carries a strong launchpad naming/domain signal
 * (`.fun`, `pad`, `launch`, `memepad`, `pump`), strictly excluding personal trader/wallet links,
 * third-party launchpad host URLs, and generic non-launchpad words.
 */
export function isLaunchpadNamingHandleOrWebsite(
  handle?: string | null,
  website?: string | null,
): boolean {
  const site = String(website || '').trim();
  if (site && (PERSONAL_LAUNCHPAD_PROFILE_URL_RE.test(site) || isThirdPartyLaunchpadHostUrl(handle, site))) {
    return false;
  }
  if (isDotFunHandleOrWebsite(handle, site)) return true;
  if (site && LAUNCHPAD_NAMING_DOMAIN_RE.test(site)) return true;
  const h = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (!h || NON_LAUNCHPAD_FUN_HANDLES.has(h)) return false;
  return LAUNCHPAD_NAMING_HANDLE_RE.test(h);
}

/**
 * Single Source of Truth (SSOT) — Meme Launchpad Candidate Detector.
 * Shared across 0-Token hard rules, L1 Triage Gate, Pre-TGE Purity Gate, Pod 2 Guards,
 * X Keyword Scout, and Read-Only Scout Miner so zero duplicate regex sets diverge.
 */
export function isMemeLaunchpadCandidate(input: MemeLaunchpadCandidateInput): boolean {
  if (isNonProtocolEntityKind(input.entity_kind) || isPersonalOrNonPlayableAccount(input)) return false;
  const site = String(input.website || input.website_url || '').trim();
  if (site && (PERSONAL_LAUNCHPAD_PROFILE_URL_RE.test(site) || isThirdPartyLaunchpadHostUrl(input.handle, site))) {
    return false;
  }
  const indFlag = normalizeIndependentLaunchpadFlag(input.is_independent_launchpad);
  if (indFlag === 0) return false;
  if (indFlag === 1) return true;

  const extraText = [input.displayName, input.bio, input.text, site].filter(Boolean).join(' ');
  const fullText = [
    input.sector_narrative,
    input.mechanism_type,
    input.sub_narrative,
    input.one_liner_zh,
    input.one_liner_en,
    extraText,
  ]
    .filter(Boolean)
    .join(' ');
  if (!fullText.trim()) return false;

  if (MEME_LAUNCHPAD_EXCLUDE_FUNDRAISING_RE.test(fullText)) return false;
  if (MEME_LAUNCHPAD_EXCLUDE_AGENT_OR_TOOL_RE.test(fullText)) return false;
  if (PASSIVE_LAUNCHED_ON_PAD_RE.test(fullText) && !SELF_IS_LAUNCHPAD_RE.test(fullText)) return false;
  if (NON_MEME_VERTICAL_LAUNCHPAD_RE.test(fullText) && !STRONG_MEME_LAUNCHPAD_RE.test(fullText)) return false;

  if (
    isMemeLaunchpadSector({
      handle: input.handle,
      website_url: site,
      sector_narrative: input.sector_narrative,
      mechanism_type: input.mechanism_type,
      sub_narrative: input.sub_narrative,
      one_liner_zh: input.one_liner_zh || input.bio || input.text,
      one_liner_en: input.one_liner_en || extraText,
    })
  ) {
    return true;
  }

  if (LAUNCHPAD_BIO_OR_TWEET_CUE_RE.test(fullText)) return true;

  if (isDotFunHandleOrWebsite(input.handle, site) && DOT_FUN_SEMANTIC_CUE_RE.test(fullText)) {
    return true;
  }

  return false;
}

export function isMemeLaunchpadSector(input: SectorClassificationInput): boolean {
  if (isNonProtocolEntityKind(input.entity_kind) || isPersonalOrNonPlayableAccount(input) || hasExplicitLaunchpadNegation(input) || isNonProjectOrNonLaunchpadUrl(input.website_url)) return false;
  const cleanHandle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (isThirdPartyLaunchpadHostUrl(cleanHandle, input.website_url)) return false;
  const indFlag = normalizeIndependentLaunchpadFlag(input.is_independent_launchpad);
  if (indFlag === 0) return false;
  if (indFlag === 1) return true;
  if (!isWatchlistLaunchpadHandle(cleanHandle) && isZeroAiPlaceholderSummary(input.one_liner_zh)) return false;
  const rawSector = String(input.sector_narrative || '').trim().toLowerCase();
  const mech = String(input.mechanism_type || '').trim().toLowerCase();
  const desc = [input.sub_narrative, input.one_liner_zh, input.one_liner_en].filter(Boolean).join(' ');
  const full = [input.sector_narrative, input.mechanism_type, desc].filter(Boolean).join(' ');
  if (!full.trim()) return false;

  if (MEME_LAUNCHPAD_EXCLUDE_FUNDRAISING_RE.test(full)) return false;
  if (MEME_LAUNCHPAD_EXCLUDE_AGENT_OR_TOOL_RE.test(full)) return false;

  const isBondingCurveMech = mech === 'bonding_curve_fair' || /\bbonding[\s_-]*curve(?:[\s_-]*fair)?\b/i.test(mech);
  if (PASSIVE_LAUNCHED_ON_PAD_RE.test(full) && !SELF_IS_LAUNCHPAD_RE.test(full)) {
    return false;
  }

  const isStrongMemeDesc = STRONG_MEME_LAUNCHPAD_RE.test(desc);
  if (NON_MEME_VERTICAL_LAUNCHPAD_RE.test(full) && !isStrongMemeDesc) return false;

  const isOfficialPumpHandle = cleanHandle === 'pumpfun' || cleanHandle === 'pumpdotfun';
  const hasLegacyLaunchpadSector = rawSector === 'meme_launchpad' || STRONG_MEME_LAUNCHPAD_RE.test(rawSector);
  const isLegacyWithRealAi =
    indFlag === null && !isWatchlistLaunchpadHandle(cleanHandle) && hasRealAiSummary(input.one_liner_zh, input.one_liner_en);
  if (isLegacyWithRealAi) {
    if (LEGACY_NON_LAUNCHPAD_EXCLUDE_RE.test(desc) && !isStrongMemeDesc) return false;
    if (isStrongMemeDesc || isBondingCurveMech || isOfficialPumpHandle) return true;
    if (hasLegacyLaunchpadSector || /发射层/.test(desc)) {
      return EXPLICIT_LAUNCHPAD_AI_SEMANTIC_RE.test(desc);
    }
    return SELF_IS_LAUNCHPAD_RE.test(desc) && GENERIC_LAUNCHPAD_RE.test(desc);
  }

  if (hasLegacyLaunchpadSector || isStrongMemeDesc || isBondingCurveMech || isOfficialPumpHandle) {
    return true;
  }

  return SELF_IS_LAUNCHPAD_RE.test(full) && GENERIC_LAUNCHPAD_RE.test(full);
}

export function isGameFiSector(input: SectorClassificationInput): boolean {
  return isGameFiSectorCore(input, isMemeLaunchpadSector);
}

export function isNftSector(input: SectorClassificationInput): boolean {
  return isNftSectorCore(input, isMemeLaunchpadSector);
}

const SECTOR_RULES_HIGH_PRIORITY: ReadonlyArray<readonly [Exclude<DiscoverSectorSlug, 'all'>, RegExp]> = [
  ['prediction', /\b(?:prediction\s*market|polymarket|kalshi|forecasting|binary\s*options|event\s*contract|opinion\s*market|betting\s*market)\b|预测市场|事件合约/i],
  ['perp_dex', /\b(?:perp(?:etual)?s?|perp\s*dex|order\s*book|clob|derivatives?|leverage\s*trading|futures\s*dex|spot\s*dex|dex\s*aggregator|trading\s*terminal|hyperliquid|margin\s*trading|options\s*dex|amm\s*dex)\b|永续合约|合约交易|衍生品|订单簿|杠杆交易|交易终端/i],
];

const SECTOR_RULES_STANDARD: ReadonlyArray<readonly [Exclude<DiscoverSectorSlug, 'all'>, RegExp]> = [
  ['tcg_rwa', /\b(?:tcg|gacha|blind\s*box|collectibles?|trading\s*cards?|pokemon|graded\s*cards?|rwa\s*cards?|pack\s*opening|vaulted\s*cards?|phygitals?|courtyard|collector\s*crypt)\b|抽卡|盲盒|潮玩|卡牌|评级卡|实物卡/i],
  ['stable_yield', /\b(?:stablecoin|yield\s*bearing|yield\s*farming|lending|money\s*market|restaking|liquid\s*staking|lst|lrt|pendle|pt\/yt|usde|(?<!seed\s|parked\s)vault|apy|apr|rwa\s*yield|treasury\s*bill|t-bill|defi\s*yield|synthetic\s*dollar|credit\s*protocol)\b|稳定币|生息|收益协议|借贷|再质押|流动性质押|国债|机枪池/i],
  ['ai_agent', /\b(?:ai\s*agent|autonomous\s*agent|agentic|llm|inference|gpu\s*network|deai|ai\s*infra|machine\s*learning|compute\s*network|ai\s*companion|swarm\s*agent|verifiable\s*ai|zkml|tee\s*ai)\b|人工智能|智能体|算力网络|推理网络/i],
  ['infra_chain', /\b(?:layer\s*[123]|l1|l2|l3|rollup|zk-?rollup|zkvm|zk-?evm|blockchain|modular\s*chain|execution\s*layer|data\s*availability|bridge|interoperability|cross-?chain|rpc|oracle|indexer|validator|sequencer|wallet\s*infra|account\s*abstraction|chain\s*abstraction|depin|new_chains_infra)\b|公链|二层|扩容|跨链桥|预言机|基础设施|底层协议/i],
];

function extractPlaceholderStubHandle(oneLinerZh?: string | null, oneLinerEn?: string | null): string {
  const s = `${oneLinerZh || ''}\n${oneLinerEn || ''}`;
  const m = s.match(/(?:^|\n)\s*@([a-z0-9_]{3,24})\s+(?:单点关注留档|被核心信源|retained\s+in\s+parked|newly\s+followed)/i);
  return m?.[1]?.toLowerCase() || '';
}

export function classifyProjectSector(input: SectorClassificationInput): Exclude<DiscoverSectorSlug, 'all'> | 'other' {
  if (isNonProtocolEntityKind(input.entity_kind) || isPersonalOrNonPlayableAccount(input)) return 'other';
  const resolvedHandle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase()
    || extractPlaceholderStubHandle(input.one_liner_zh, input.one_liner_en);
  const resolvedSite = String(input.website_url || '').trim();
  const indFlag = normalizeIndependentLaunchpadFlag(input.is_independent_launchpad);
  if (indFlag === 1 && !isThirdPartyLaunchpadHostUrl(resolvedHandle, resolvedSite)) {
    return 'meme_launchpad';
  }
  const rawSlug = String(input.sector_narrative || '').trim().toLowerCase() as Exclude<DiscoverSectorSlug, 'all'>;
  if (rawSlug !== 'meme_launchpad' && rawSlug !== 'gamefi' && DIRECT_SLUGS.has(rawSlug)) return rawSlug;

  const isExplicitGameSector = EXPLICIT_GAMEFI_SECTORS.has(rawSlug);
  const desc = [input.sub_narrative, input.one_liner_zh, input.one_liner_en].filter(Boolean).join(' ');
  if (indFlag !== 0 && isMemeLaunchpadSector(input) && !(isExplicitGameSector && !STRONG_MEME_LAUNCHPAD_RE.test(desc))) {
    return 'meme_launchpad';
  }

  const haystack = [
    input.sector_narrative,
    input.mechanism_type,
    input.sub_narrative,
    input.one_liner_zh,
    input.one_liner_en,
  ].filter(Boolean).join(' ');

  if (haystack.trim()) {
    for (const [slug, pattern] of SECTOR_RULES_HIGH_PRIORITY) {
      if (pattern.test(haystack)) return slug;
    }

    if (isGameFiSector(input)) return 'gamefi';
    if (EXPLICIT_NFT_SECTORS.has(rawSlug) || isNftSector(input)) return 'nft';

    for (const [slug, pattern] of SECTOR_RULES_STANDARD) {
      if (pattern.test(haystack)) return slug;
    }
  }

  const hasRealAi = hasRealAiSummary(input.one_liner_zh, input.one_liner_en);
  const aiConfirmsLaunchpad = EXPLICIT_LAUNCHPAD_AI_SEMANTIC_RE.test(desc);
  if (
    indFlag !== 0 &&
    !isThirdPartyLaunchpadHostUrl(resolvedHandle, resolvedSite) &&
    isLaunchpadNamingHandleOrWebsite(resolvedHandle, resolvedSite) &&
    (!hasRealAi || aiConfirmsLaunchpad || isWatchlistLaunchpadHandle(resolvedHandle)) &&
    !MEME_LAUNCHPAD_EXCLUDE_FUNDRAISING_RE.test(haystack) &&
    !MEME_LAUNCHPAD_EXCLUDE_AGENT_OR_TOOL_RE.test(haystack) &&
    !NON_MEME_VERTICAL_LAUNCHPAD_RE.test(haystack) &&
    !(LEGACY_NON_LAUNCHPAD_EXCLUDE_RE.test(desc) && !STRONG_MEME_LAUNCHPAD_RE.test(desc)) &&
    !(PASSIVE_LAUNCHED_ON_PAD_RE.test(haystack) && !SELF_IS_LAUNCHPAD_RE.test(haystack))
  ) {
    return 'meme_launchpad';
  }

  return 'other';
}
