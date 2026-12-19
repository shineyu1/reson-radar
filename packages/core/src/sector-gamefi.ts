/**
 * Deterministic 0-Token SSOT GameFi Classifier (`sector-gamefi.ts`, <= 120L).
 * Extracted from `personal-plans.ts` to keep every file strictly `<= 400` lines.
 * High recall on playable on-chain games / P2E / tycoon / RPG / strategy / gaming chains,
 * while strictly rejecting meme launchpads, prediction/gambling, pure DeFi/Perp/infra,
 * RWA / tokenized stocks & commodities / fee-buyback asset platforms (e.g. ChipWorks / BasedNouns),
 * pure PFP/art NFTs, and meme coins borrowing gaming memes without playable gameplay.
 */

export interface GameFiSectorInput {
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
}

export const EXPLICIT_GAMEFI_SECTORS = new Set(['gaming_entertainment', 'gamefi', 'onchain_game', 'gaming']);

const GAMEFI_EXCLUDE_GAMBLING_PREDICTION_RE =
  /\b(?:prediction\s*market|polymarket|kalshi|opinion\s*market|sportsbook|casino|gambling|roulette|slot\s*machine|betting\s*(?:market|platform|protocol|exchange)|wager(?:ing)?)\b|预测市场|事件合约|体育博彩|博彩平台|赌场|轮盘赌|赌博/i;

const GAMEFI_EXCLUDE_DEFI_INFRA_RE =
  /\b(?:perp(?:etual)?\s*dex|perpetual\s*contracts?|derivatives?\s*(?:exchange|platform|protocol|infrastructure)|order\s*book\s*dex|dex\s*aggregator|trading\s*terminal|lending\s*protocol|borrowing\s*protocol|money\s*market|stablecoin\s*(?:protocol|yield)|defi\s*yield\s*(?:automation|protocol|aggregator)|tokenized\s*funds?|mutual\s*fund|cross-?chain\s*bridge|rpc\s*provider|node\s*provider|update\s*aggregator|release\s*monitor|web3\s*product\s*lab)\b|永续合约(?:交易平台|交易所|协议)?|聚合交易终端|借贷协议|DeFi\s*收益自动化|收益自动化工具|链上共同基金|多链\s*RPC|节点服务商|更新监控工具|信息聚合|产品实验室/i;

const GAMEFI_HARD_EXCLUDE_RWA_RE =
  /\b(?:rwa|real[\s-]*world\s*assets?|tokenized\s*(?:stocks?|equit(?:y|ies)|assets?|treasur(?:y|ies))|getchipped\.xyz|chipworks(?:rwa)?)\b|代币化美股|链上指数代币|现实世界资产/i;

const GAMEFI_EXCLUDE_RWA_RE =
  /\b(?:rwa|real[\s-]*world\s*assets?|tokenized\s*(?:stocks?|equit(?:y|ies)|shares?|commodit(?:y|ies)|real[\s-]*world\s*assets?|index(?:es)?|etfs?|goods|products?)|on[\s-]*chain\s*equit(?:y|ies)|stock\s*index|fee[\s-]*buyback|revenue[\s-]*buyback|getchipped\.xyz|chipworks(?:rwa)?)\b|代币化(?:美股|股票|股权|商品|指数|实物资产)|链上美股|美股指数|实物资产(?:协议|平台|交易|代币化|RWA)?|交易手续费回购|手续费回购|实物商品代币化/i;

const GAMEFI_EXCLUDE_PURE_PFP_OR_MEME_RE =
  /\b(?:pfp\s*(?:nft|collection)|art\s*nft\s*collection|nft\s*launchpad|memecoin|meme\s*coin|meme\s*token)\b|(?:纯|小型)?\s*PFP\s*(?:NFT|头像)|头像\s*NFT\s*合集|纯艺术\s*NFT|NFT\s*发射台|纯\s*Meme\s*币|迷因币|梗币|模因币/i;

const GAMEFI_STRONG_CORE_RE =
  /\b(?:game[\s-]*fi|on[\s-]*chain\s*gam(?:e|ing)|web3\s*gam(?:e|ing)|fully[\s-]*onchain\s*(?:strategy\s*)?gam(?:e|ing)|play[\s-]*to[\s-]*earn|p2e|crypto\s*gam(?:e|ing)|blockchain\s*gam(?:e|ing))\b|链游|全链(?:上)?游戏|全链上策略游戏/i;

const GAMEFI_PLAYABLE_GENRE_RE =
  /\b(?:idle\s*game|browser\s*game|mmorpg|roguelike|tycoon(?:\s*game)?|tower\s*defense|strategy\s*gam(?:e|ing)|card\s*gam(?:e|ing)|battle\s*royale|pvp\s*game|pve\s*game|action\s*rpg|farming\s*game|simulation\s*game|survival\s*game|arcade\s*game|fantasy[\s-]*sports\s*.*game|game\s*studio|gaming\s*studio|on-?chain\s*arena)\b|链上(?:经营游戏|经营模拟|模拟经营|农场|卡牌(?:游戏|对战|RPG)|策略(?:游戏|对战)|对战游戏|放置|挂机|生存游戏|小游戏|挖矿游戏|打金|桌游|游戏)|(?:经营模拟|模拟经营|放置经营|放置打金|放置战斗|发电厂经营|农场经营|农场打金|烧矿挖矿|烧瓦链游)|(?:卡牌|策略|生存|放置|像素|街机|浏览器|大逃杀|爬塔|地牢|赛马|做饭|射击|冒险|养成|挖矿|竞技)[\u4e00-\u9fa5A-Za-z0-9\s]{0,8}游戏|游戏工作室|浏览器版.{0,12}游戏|可玩.{0,8}链上游戏/i;

const GAMEFI_CHAIN_RE =
  /\b(?:gaming\s*(?:chain|l1|l2|l3|layer\s*[123]|rollup|blockchain|network))\b|游戏(?:公链|专用链|二层|L1|L2|L3)/i;

export function isGameFiSectorCore(
  input: GameFiSectorInput,
  isMemeLaunchpad: (i: GameFiSectorInput) => boolean,
): boolean {
  const normHandle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (normHandle === 'chipworksrwa' || normHandle === 'chipworks') return false;

  const rawSector = String(input.sector_narrative || '').trim().toLowerCase();
  const mech = String(input.mechanism_type || '').trim().toLowerCase();
  const desc = [
    input.sub_narrative,
    input.one_liner_zh,
    input.one_liner_en,
    input.why_worth_zh,
    input.why_worth_en,
  ]
    .filter(Boolean)
    .join(' ');
  const full = [
    input.display_name,
    input.website_url,
    input.sector_narrative,
    input.mechanism_type,
    desc,
  ]
    .filter(Boolean)
    .join(' ');
  if (!full.trim()) return false;

  const isExplicitGameSector = EXPLICIT_GAMEFI_SECTORS.has(rawSector);
  if (!isExplicitGameSector && isMemeLaunchpad(input)) return false;
  if (GAMEFI_EXCLUDE_GAMBLING_PREDICTION_RE.test(full)) return false;
  if (GAMEFI_EXCLUDE_DEFI_INFRA_RE.test(full) && !GAMEFI_CHAIN_RE.test(full)) return false;
  // Unconditional hard-reject for core RWA / tokenized equities / on-chain index tokens
  // and ChipWorks / getchipped.xyz — never exempted by side-feature cues like "链上游戏".
  if (GAMEFI_HARD_EXCLUDE_RWA_RE.test(full)) return false;

  const hasPlayableCue = GAMEFI_PLAYABLE_GENRE_RE.test(full) || GAMEFI_CHAIN_RE.test(full);
  const hasStrongCoreCue = GAMEFI_STRONG_CORE_RE.test(full);

  // Soft-exclude secondary RWA / tokenized-commodity / fee-buyback asset platforms unless a playable game is clear.
  if (GAMEFI_EXCLUDE_RWA_RE.test(full) && !hasPlayableCue) return false;

  if (GAMEFI_EXCLUDE_PURE_PFP_OR_MEME_RE.test(full) && !hasPlayableCue && !isExplicitGameSector) {
    return false;
  }

  if (isExplicitGameSector) return true;
  if (mech === 'gaming_p2e_climb') return true;
  if (GAMEFI_CHAIN_RE.test(full)) return true;
  if (hasStrongCoreCue) return true;
  return hasPlayableCue;
}
