/**
 * Multi-Chain Ecosystem Browser — Normalized 8-Category Taxonomy & Project Role Classifier.
 * Unlocks core infra & live-token protocols exclusively for Ecosystem Browser without altering Discover.
 */

export {
  CHAIN_PASSPORTS,
  resolveChainPassport,
  type ChainGroup,
  type ChainPassport,
  type ChainStage,
} from './chain-passports.js';

export type EcosystemCategoryId =
  | 'dex_trading'
  | 'lending_stable'
  | 'launchpad_meme'
  | 'rwa_stocks'
  | 'gaming_nft'
  | 'ai_compute'
  | 'infra_bridge'
  | 'tools_community';

export type EcosystemRole =
  | 'core_infra'
  | 'pre_tge_gem'
  | 'live_token'
  | 'observation_newcomer'
  | 'exclude';

export interface EcosystemCategoryMeta {
  id: EcosystemCategoryId;
  label_zh: string;
  label_en: string;
}

export const ECOSYSTEM_CATEGORIES: readonly EcosystemCategoryMeta[] = Object.freeze([
  { id: 'dex_trading', label_zh: 'DEX & 交易', label_en: 'DEX & Trading' },
  { id: 'lending_stable', label_zh: '借贷 & 稳定币', label_en: 'Lending & Stable' },
  { id: 'launchpad_meme', label_zh: '发射台 & 打新', label_en: 'Launchpads' },
  { id: 'rwa_stocks', label_zh: 'RWA & 链上美股', label_en: 'RWA & Stocks' },
  { id: 'gaming_nft', label_zh: '链游 & NFT', label_en: 'Gaming & NFT' },
  { id: 'ai_compute', label_zh: 'AI & 算力', label_en: 'AI & Agents' },
  { id: 'infra_bridge', label_zh: '跨链桥 & 基建', label_en: 'Infra & Bridges' },
  { id: 'tools_community', label_zh: '数据工具 & 生态', label_en: 'Tools & Ecosystem' },
]);

export const ECOSYSTEM_CATEGORY_MAP: Readonly<Record<EcosystemCategoryId, EcosystemCategoryMeta>> = Object.freeze(
  Object.fromEntries(ECOSYSTEM_CATEGORIES.map((c) => [c.id, c])) as Record<EcosystemCategoryId, EcosystemCategoryMeta>,
);

const EXACT_ENUM_CATEGORY: Readonly<Record<string, EcosystemCategoryId>> = Object.freeze({
  defi_dex: 'dex_trading', defi_perps: 'dex_trading', defi_dex_concentrated_liquidity: 'dex_trading',
  prediction_market: 'dex_trading', prediction_markets: 'dex_trading', prediction_options: 'dex_trading',
  dexs: 'dex_trading', derivatives: 'dex_trading', options: 'dex_trading',
  defi_yield: 'lending_stable', defi_yield_stable: 'lending_stable', lending: 'lending_stable',
  cdp: 'lending_stable', yield: 'lending_stable', 'liquid staking': 'lending_stable', restaking: 'lending_stable',
  launchpad: 'launchpad_meme', meme: 'launchpad_meme', meme_culture: 'launchpad_meme',
  rwa: 'rwa_stocks', rwa_payfi: 'rwa_stocks', onchain_stocks: 'rwa_stocks',
  gaming: 'gaming_nft', gaming_entertainment: 'gaming_nft', nft_collectibles: 'gaming_nft',
  tcg_pack_collect: 'gaming_nft', 'nft marketplace': 'gaming_nft',
  ai: 'ai_compute', ai_agents: 'ai_compute', ai_agent_compute: 'ai_compute', depin: 'ai_compute',
  infra: 'infra_bridge', new_chains_infra: 'infra_bridge', wallet_infra: 'infra_bridge',
  wallets_payments: 'infra_bridge', payments: 'infra_bridge', privacy_zk: 'infra_bridge',
  privacy_security: 'infra_bridge', bridge: 'infra_bridge', 'cross chain': 'infra_bridge',
  tooling_abstraction: 'tools_community', socialfi: 'tools_community', social_consumer: 'tools_community',
  ecosystem: 'tools_community', ecosystem_protocol: 'tools_community', ecosystem_core: 'tools_community',
});

export function normalizeEcosystemCategory(
  sectorNarrative?: string | null,
  oneLiner?: string | null,
  displayName?: string | null,
): EcosystemCategoryId {
  const secRaw = String(sectorNarrative || '').trim();
  const secKey = secRaw.toLowerCase().replace(/\s+/g, ' ');
  const secSnake = secKey.replace(/[\s-]+/g, '_');
  if (EXACT_ENUM_CATEGORY[secKey]) return EXACT_ENUM_CATEGORY[secKey]!;
  if (EXACT_ENUM_CATEGORY[secSnake]) return EXACT_ENUM_CATEGORY[secSnake]!;

  const primary = secRaw.toLowerCase();
  const full = `${primary} ${String(oneLiner || '').toLowerCase()} ${String(displayName || '').toLowerCase()}`;

  if (/(?:行情看板|数据看板|生态资讯|社区聚合|infofi\s*工具|媒体\/聚合|research\s*terminal|analytics\s*dashboard|block\s*explorer|scan\b)/i.test(primary)) {
    return 'tools_community';
  }
  if (/(?:抽卡|拆包|盲盒|oripa|gacha|\btcg\b|卡牌)/i.test(full)) {
    return 'gaming_nft';
  }
  if (/(?:launchpad|发射台|打新台|代币发射|资产发行平台|fair\s*launch|bonding\s*curve)/i.test(primary) && !/\bmeme\b.*(?:launchpad|nad\.fun|pump\.fun)/i.test(primary)) {
    return 'launchpad_meme';
  }
  if (/^[^/|（(]*?(?:借贷|\blending\b|信用基础设施)/i.test(primary)) {
    return 'lending_stable';
  }
  if (/(?:\brwa\b|链上美股|代币化美股|代币化股票|tokenized\s*(?:stock|equit|fund|treasur|asset)|real[\s-]*world\s*asset|onchain\s*stock|payfi)/i.test(primary)) {
    return 'rwa_stocks';
  }
  if (/(?:\blending\b|\bborrow\b|stablecoin|稳定币|借贷|信用基础设施|金库收益|yield\s*(?:vault|layer|farm)|liquid\s*stak|restak|\bcdp\b|流动性\s*质押|生息|新银行|neobank)/i.test(primary)) {
    return 'lending_stable';
  }
  if (/(?:\bdex\b|\bamm\b|\bclob\b|perp|永续|订单簿|交易引擎|交易基础设施|流动性层|流动性套件|流动性聚合|dex\s*聚合|swap|derivatives|prediction\s*market|预测市场|期权|options)/i.test(primary)) {
    return 'dex_trading';
  }
  if (/(?:\bai\b|agent|算力|depin|inference|llm|autonomous|physical\s*ai|gpu\s*compute|machine\s*learning)/i.test(primary)) {
    return 'ai_compute';
  }
  if (/(?:gaming|gamefi|链游|游戏|\bnft\b|\bpfp\b|\btcg\b|卡牌|藏品|collectible|metaverse|avatar)/i.test(primary)) {
    return 'gaming_nft';
  }
  if (/(?:bridge|跨链|oracle|预言机|wallet|钱包|privacy|\bzk\b|zero[-\s]*knowledge|rollup|layer\s*[12]|\bl1\b|\bl2\b|infra|基础设施|基建|paymaster|security|audit|rpc|sequencer|staking\s*infra|payment)/i.test(primary)) {
    return 'infra_bridge';
  }

  if (/(?:代币发射台|原生代币发射|launchpad\s*platform|一键发币平台|打新平台)/i.test(full)) return 'launchpad_meme';
  if (/(?:\brwa\b|代币化美股|链上美股|tokenized\s*(?:stock|equit|asset))/i.test(full)) return 'rwa_stocks';
  if (/(?:\blending\b|借贷|稳定币|stablecoin|liquid\s*stak|质押|金库|vault|yield|cdp)/i.test(full)) return 'lending_stable';
  if (/(?:\bdex\b|\bamm\b|\bclob\b|perp|永续|swap|交易|流动性|liquidity|预测市场|prediction)/i.test(full)) return 'dex_trading';
  if (/(?:ai\s*agent|人工智能|算力|depin|\bai\b\s*(?:framework|data|model|compute|network))/i.test(full)) return 'ai_compute';
  if (/(?:链游|游戏|gamefi|\bnft\b|\bpfp\b|免费\s*mint|卡牌|tcg|藏品)/i.test(full)) return 'gaming_nft';
  if (/(?:跨链桥|bridge|钱包|wallet|预言机|oracle|基础设施|基建|privacy|\bzk\b|rpc|节点|validator)/i.test(full)) return 'infra_bridge';
  return 'tools_community';
}

export interface EcosystemProjectRowInput {
  handle: string;
  display_name?: string | null;
  pool_tier?: string | null;
  grade?: string | null;
  token_status?: string | null;
  chain_slug?: string | null;
  chain_label?: string | null;
  sector_narrative?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
  risk_note_zh?: string | null;
  pool_reason_zh?: string | null;
  website_url?: string | null;
  followers?: number | null;
  bought_account_score?: number | null;
  smart_count?: number | null;
  tvl_usd?: number | null;
}

const CHAIN_SELF_HANDLES = new Set([
  'monad', 'monad_xyz', 'monad_eco', 'monad_dev', 'cantonnetwork', 'cantonfdn', 'canton',
  'megaeth', 'megaeth_labs', 'aztecnetwork', 'arc', 'inkonchain', 'enter_elysium',
  'giwa_by_upbit', 'giwachain', 'hyperliquidx', 'hyperfoundation', 'robinhoodapp', 'robinhoodcrypto',
  'layerzero_core', 'layerzero_labs', 'layerzero_fndn', 'berachain', 'abstractchain', 'soniclabs',
  'optimism', 'arbitrum', 'base', 'solana', 'ethereum', 'bnbchain', 'suinetwork', 'aptos', 'starknet',
]);

const HARD_EXCLUDE_REASON_RE =
  /(?:观察池孤儿|潜伏种子库留档|低粉克隆号|重复官网域名.*克隆号|账号与项目主体错配|同名账号错配|不是可验证项目|疑似错配死号|研判确认非加密\/媒体|单点弱信号或传感器捕获|后台冷缓冲等待共振|予以剔除|维持排除处理|已从项目候选池移除|非加密标的|无任何加密项目|跟随信号属误报|未发现.*生态关联|伪占位句柄|官方参考清单|不是可交易标的)/i;
const PERSONAL_ACCOUNT_RE =
  /(?:个人运营者|运营负责人|个人开发者|开发者个人|创始人(?:兼\s*\w+\s*)?(?:的)?个人|个人工程师|个人作品集|个人时政账号|个人观点账号|个人\s*X?\s*账号|新闻媒体账号|独立社区媒体与资讯|播客与内容媒体|非项目主体|非项目(?:账号|号)|并非(?:独立|可参与的)?项目|不是(?:独立)?项目|personal\s+account|individual\s+developer|日常晒机|官方开发者资讯号)/i;
const SCAM_SHELL_RE =
  /(?:空壳项目|纯空壳|疑似空壳|仿盘|诈骗|\bscam\b|\bphishing\b|假盘|蜜罐|\bhoneypot\b|买号改名|杀猪盘|跑路骗局)/i;
const DEAD_OR_MEMECOIN_NOISE_RE =
  /(?:近\s*\d+\s*个月无更新|长期停更|已停运|死号|趣味账号|恶搞\s*PFP|曾在\s*(?:nad\.fun|pump\.fun|four\.meme).*出现|代币曾在\s*nad\.fun)/i;
const MATURE_UNLOCK_REASON_RE =
  /(?:已成熟\/发币老协议|成熟公链官方号或蓝筹基础设施|主代币已完成\s*TGE|纯工具\/无发币预期|成熟品牌常规营销|超14天无新动态)/i;
const LIVE_TOKEN_SIGNAL_RE =
  /(?:主代币已完成\s*TGE|上线现货流通|代币已上线|代币已流通|主代币\s*[A-Z$]{2,10}\s*已流通|post[-\s]*tge)/i;
const NO_TOKEN_INFRA_RE =
  /(?:无主代币|无代币|纯工具\/无发币预期|蓝筹基础设施|借贷与信用基础设施|交易引擎与\s*DEX\s*聚合器|原生\s*DEX|统一流动性|原生流动性平台|数据聚合与行情看板|链上永续合约\s*\/\s*RWA\s*交易基础设施)/i;

export function classifyEcosystemRole(row: EcosystemProjectRowInput): EcosystemRole {
  const handle = String(row.handle || '').trim().toLowerCase();
  if (!handle || handle.length > 15 || handle.startsWith('xn--') || CHAIN_SELF_HANDLES.has(handle)) return 'exclude';
  if (/(?:official_anchor|_gap$|_debug$|_placeholder|_lgtm$)/i.test(handle)) return 'exclude';

  const tier = String(row.pool_tier || '').trim().toLowerCase();
  const grade = String(row.grade || '').trim().toUpperCase();
  const tokenStatus = String(row.token_status || '').trim().toLowerCase();
  const followers = Math.max(0, Number(row.followers ?? 0) || 0);
  const smartCount = Math.max(0, Number(row.smart_count ?? 0) || 0);
  const tvlUsd = Math.max(0, Number(row.tvl_usd ?? 0) || 0);
  const boughtScore = Number(row.bought_account_score ?? 0) || 0;
  const hasWebsite = /^https?:\/\/|^www\.|^[a-z0-9-]+\.[a-z]{2,}/i.test(String(row.website_url || '').trim());
  const reason = String(row.pool_reason_zh || '').trim();
  const risk = String(row.risk_note_zh || '').trim();
  const oneLiner = `${String(row.one_liner_zh || '')} ${String(row.one_liner_en || '')}`.trim();
  const sec = String(row.sector_narrative || '').trim();
  const coreText = `${reason} ${oneLiner} ${sec}`;
  const isFeaturedSA = (tier === 'featured' || tier === 'tracked') && (grade === 'S' || grade === 'A');

  if (HARD_EXCLUDE_REASON_RE.test(coreText)) return 'exclude';
  if (!isFeaturedSA && PERSONAL_ACCOUNT_RE.test(coreText)) return 'exclude';
  if (!isFeaturedSA && SCAM_SHELL_RE.test(`${reason} ${oneLiner}`)) return 'exclude';
  if (DEAD_OR_MEMECOIN_NOISE_RE.test(`${coreText} ${risk}`)) return 'exclude';
  if (/\bmeme\b.*(?:launchpad|nad\.fun|pump\.fun|ascend)/i.test(sec)) return 'exclude';

  const explicitMatureUnlock = MATURE_UNLOCK_REASON_RE.test(reason);
  const realLargeProtocolUnlock =
    hasWebsite && followers >= 10_000 && oneLiner.length >= 16 &&
    !/(?:个人|媒体|播客|智库|社区|大学|非加密|冒名|错配|克隆)/i.test(`${coreText} ${risk}`);
  const isRejectedOrDropped = grade === 'REJECT' || grade === 'PENDING' || tier === 'dropped' || tier === 'parked';
  if (isRejectedOrDropped && !explicitMatureUnlock && !realLargeProtocolUnlock) return 'exclude';

  // Enforce community / smart-money / TVL floor to keep micro spam out of chain directories
  if (tvlUsd < 25_000) {
    if (isFeaturedSA && followers < 100 && smartCount < 2) return 'exclude';
    if (!isFeaturedSA && followers < 300 && smartCount < 2) return 'exclude';
  }

  const isMatureUnlocked = explicitMatureUnlock || realLargeProtocolUnlock || (!isRejectedOrDropped && followers >= 40_000 && hasWebsite && oneLiner.length >= 12);
  if (boughtScore >= 70 && !isMatureUnlocked && !isFeaturedSA) return 'exclude';

  if (isFeaturedSA && tokenStatus !== 'post_tge' && !LIVE_TOKEN_SIGNAL_RE.test(reason)) return 'pre_tge_gem';
  const hasLiveToken = tokenStatus === 'post_tge' || LIVE_TOKEN_SIGNAL_RE.test(`${reason} ${oneLiner} ${sec}`);
  const isNoTokenInfra = tokenStatus === 'no_token' || NO_TOKEN_INFRA_RE.test(`${reason} ${oneLiner} ${sec}`);
  if (hasLiveToken && !isNoTokenInfra && (followers >= 500 || tvlUsd >= 50_000 || smartCount >= 2)) return 'live_token';

  const hasInfraScale = followers >= 3_000 || tvlUsd >= 250_000 || (smartCount >= 5 && followers >= 1_500);
  const looksLikeCoreInfra =
    hasInfraScale && (
      isNoTokenInfra ||
      /蓝筹基础设施|已成熟\/发币老协议|成熟品牌常规营销/.test(reason) ||
      (hasWebsite && (followers >= 10_000 || /(?:defi_dex|defi_perps|launchpad|ecosystem_protocol|dex|lending|bridge|explorer|aggregator|看板|基础设施|借贷|跨链)/i.test(`${sec} ${oneLiner}`)))
    );

  if (looksLikeCoreInfra) return 'core_infra';
  if (tier === 'featured' || tier === 'tracked' || tier === 'observation' || tier === 'archived' || isMatureUnlocked) {
    return 'observation_newcomer';
  }
  return 'exclude';
}

const PSEUDO_CHAIN_SET = new Set([
  '', 'unannounced', 'unknown', 'unknown_chain', 'tba', 'tbd',
  'multichain', 'multi', 'multi-chain', 'multi_chain',
  'agnostic', 'chain-agnostic', 'chain_agnostic', 'offchain',
]);

export function isNativeEcosystemProject(row: {
  chain_slug?: string | null;
  chain_label?: string | null;
  sector_narrative?: string | null;
  one_liner_zh?: string | null;
}): boolean {
  const slug = String(row.chain_slug || '').trim().toLowerCase();
  if (PSEUDO_CHAIN_SET.has(slug)) return false;
  const label = String(row.chain_label || '').toLowerCase();
  const sec = String(row.sector_narrative || '').toLowerCase();
  const one = String(row.one_liner_zh || '').toLowerCase();
  if (/多链|multi[\s-]?chain|omnichain|跨链聚合|chain[\s_-]?agnostic/i.test(`${label} ${sec}`)) return false;
  if (/^多链|覆盖以太坊生态.*跨链/i.test(one)) return false;
  return true;
}
