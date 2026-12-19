/**
 * Static taxonomy constants, regex patterns, and verified handle allowlists for Pod 1 Scout 5-Axis Taxonomy.
 * Kept in a dedicated pure module so `scout-power-profile.ts` stays concise and well below 400L.
 */

export const SCOUT_ROLE_AXES = [
  'roaming_hunter', 'founder_builder', 'vc_angel', 'eco_official',
  'launchpad_scout', 'alpha_kol', 'wire_sensor',
] as const;
export type ScoutRoleAxis = (typeof SCOUT_ROLE_AXES)[number];

export const SCOUT_HYGIENE_TIERS = ['sniper', 'normal', 'watery'] as const;
export type ScoutHygieneTier = (typeof SCOUT_HYGIENE_TIERS)[number];

export const SCOUT_CHAIN_TAGS = [
  'all_chain_roamer', 'hyperevm', 'monad', 'megaeth', 'berachain', 'solana',
  'base', 'eth_l2', 'sui_move', 'btc_rgb', 'giwa_kr', 'elysium', 'robinhood', 'zero', 'ton', 'bsc',
] as const;

export const SCOUT_PLAY_TAGS = [
  'launchpad_snipe', 'free_mint_wl', 'testnet_points',
  'defi_yield_vault', 'ai_agent_meme', 'seed_stealth',
] as const;

export const SCOUT_SOCIAL_CIRCLES = [
  'cn_hunter_circle', 'en_ct_alpha', 'kr_asia_circle',
  'tier1_vc_circle', 'founder_mafia', 'sensor_wire',
] as const;

export const CHAIN_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/\b(?:hyperevm|hyperliquid|hype)\b/i, 'hyperevm'],
  [/\bmonad\b/i, 'monad'],
  [/\bmegaeth\b/i, 'megaeth'],
  [/\b(?:berachain|bera)\b/i, 'berachain'],
  [/\b(?:solana|sol)\b/i, 'solana'],
  [/\bbase\b/i, 'base'],
  [/\b(?:ethereum|eth|arbitrum|optimism|starknet|zksync|linea|scroll|ink|l2|rollup)\b/i, 'eth_l2'],
  [/\b(?:sui|aptos|movement|move)\b/i, 'sui_move'],
  [/\b(?:bitcoin|btc|rgb|ordinals|runes)\b/i, 'btc_rgb'],
  [/\b(?:giwa|upbit|bithumb|korea|kr)\b|韩国|韩系/i, 'giwa_kr'],
  [/\belysium\b/i, 'elysium'],
  [/\brobinhood\b/i, 'robinhood'],
  [/\b(?:zero\s*chain|layerzero|zerointerop)\b|\bzero\b/i, 'zero'],
  [/\bton\b|telegram\s+open/i, 'ton'],
  [/\b(?:bsc|bnb)\b/i, 'bsc'],
];

export const PLAY_PATTERNS: ReadonlyArray<[RegExp, string]> = [
  [/launchpad|ido|ico|public\s*sale|presale|snipe|发射台|打新|公售|挂狙|首盘|开盘/i, 'launchpad_snipe'],
  [/free\s*mint|freemint|\bmint\b|whitelist|allowlist|\bwl\b|\bnft\b|ordinals?|inscription|白单|白名单|铸造|铭文|稀有聪/i, 'free_mint_wl'],
  [/testnet|airdrop|points?|quests?|farm|测试网|空投|积分|交互|零撸|撸毛/i, 'testnet_points'],
  [/defi|yield|vault|staking|lending|perps?|dex|clob|restaking|稳定币|借贷|质押|收益/i, 'defi_yield_vault'],
  [/ai\s*agent|agentic|meme|pump\.fun|four\.meme|degen|土狗|金狗|梗/i, 'ai_agent_meme'],
  [/stealth|pre-?seed|seed\s*round|angel|early\s*stage|vc|incubat|孵化|早期叙事|种子轮|潜伏/i, 'seed_stealth'],
];

export const SATIRICAL_OR_RETAIL_BIO_RE =
  /捡瓶|桥洞|归零|亏钱|接盘|破产|负债|要饭|乞丐|外卖|骑手|保安|保洁|麦当劳|肯德基|翻肉饼|搬砖|打狗|土狗|冲狗|韭菜|散户|野生|电子厂|精神病|(?<!链|账户|质押)抽象|纯属虚构|搞笑|纯属娱乐|仅供娱乐|交不起房租|\b(?:parody|satire\s+(?:account|vc|capital|fund)|mcdonald'?s?|wendy'?s|shitcoin|memecoin\s+degen|rekt\s+intern|broke\s+degen)\b/i;

export const VERIFIED_INSTITUTION_RE =
  /\b(?:a16z(?:crypto)?|andreessen|paradigm|dragonfly(?:_xyz)?|polychain|binance\s*labs|yzi\s*labs|yzilabs|coinbase\s*ventures|cbventures|pantera(?:capital)?|multicoin(?:cap)?|sequoia|lightspeed|founders\s*fund|electric\s*capital|electriccapital|(?:hi)?framework(?:\s*ventures)?|hack\s*vc|hackvc|delphi(?:_?digital|\s*digital|\s*ventures)?|alliance(?:\s*dao)?|animoca|hashkey|okx\s*ventures|spartan(?:\s*group)?|wintermute|jump\s*crypto|galaxy(?:\s*digital|\s*ventures)?|placeholder|variant(?:\s*fund|fund)?|1kx|robot\s*ventures|robotventures|maven\s*11|maven11|mechanism(?:\s*capital)?|defiance(?:\s*capital)?|cms\s*holdings|symbolic(?:\s*capital)?|archetype|iosg|sevenx|foresight(?:\s*ventures|ven)?|waterdrip|abcde|fenbushi|ngc(?:\s*ventures)?|mirana|upbit|dunamu|bithumb|consensys|alchemy|messari|nansen|lemniscap|parafi(?:\s*capital|capital)?|hashed(?:_official)?|mint[_\s]*ventures|bankless(?:\s*ventures|vc)|maelstrom(?:\s*fund|fund)?|fisher8(?:cap)?|big\s*brain(?:vc)?|liquid[_\s]*capital|gbv(?:\s*capital|official)?|colosseum|solana\s*ventures|solanaventures|bain\s*capital|haun\s*ventures|standard\s*crypto|blockchain\s*capital|ribbit(?:\s*capital)?|folius|primitive\s*ventures|amber\s*group|gsr|nascent|continue\s*capital|snz|geek[_\s]*cartel|20vc(?:fund)?|offline\s*ventures|offlineventures|inversion(?:_cap|\s*cap|\s*capital)?|nomad\s*capital|castle\s*island|true\s*ventures|coinlist|republic|hyperfoundation)\b/i;

export const UNVERIFIED_HUNTER_TITLE_RE =
  /资本|基金|风投|创始人|联创|合伙人|董事长|\b(?:ceo|cto|cfo|partner|ventures?|capital|founder|co-?founder|investor|angel|fund)\b/i;

export const CONCRETE_FOUNDER_REF_RE =
  /(?:founder|co-?founder|building|built|creator|core\s*dev|ceo|cto|创始人|联创|主理|核心开发)[^@\n|｜•]{0,44}@([a-z][a-z0-9_]{1,24})\b/gi;

export const KNOWN_ECOSYSTEM_FOUNDER_RE =
  /(?:以太坊|\b(?:ethereum|solana|monad|megaeth|arbitrum|optimism|base|sui|aptos|berachain|hyperliquid|hyperevm|layerzero|giwa|elysium|canton|robinhood|uniswap|aave|compound|binance|coinbase|okx|bitmex|nous\s*research|digital\s*asset|sonic|pendle|virtuals|rainbow|flashbots|worldcoin|lido|eigenlayer|celestia|starknet|zksync|polygon|avalanche|near|ton|abstract|ink|pudgy\s*penguins)\b)[^。\n]{0,24}(?:founder|co-?founder|ceo|cto|coo|lead|创始人|联创|主创|核心|总裁|掌门人)/i;

export const NFA_DISCLAIMER_RE = /(?:不|非|并非|均不|绝不)(?:构成|作为|属于)?投资建议/g;

export const PERSONAL_FOUNDER_TITLE_RE = /\b(?:co-?founder|founder|ceo|cto|creator)\b|创始人|联创|主创/i;

export const ORG_OFFICIAL_HANDLE_SUFFIX_RE = /(?:_labs|_core|_fndn|_foundation|_network|_official|foundation|protocol|chain)$/i;

export const OFFICIAL_EXCHANGE_OR_VC_HANDLES: ReadonlySet<string> = new Set([
  'official_upbit', 'upbitglobal', 'bithumbofficial', 'yzilabs', 'binancelabs',
  'okx_ventures', 'cbventures', 'coinbaseventures', 'a16zcrypto', 'paradigm',
  'dragonfly_xyz', 'polychaincap', 'panteracapital', 'multicoincap', 'hack_vc',
  'electriccapital', 'delphi_digital', 'hashed_official', 'galaxydigital',
]);

export const NON_INST_COMMUNITY_OR_DAPP_RE =
  /社区运营|资讯站|独立观察|观察号|中文台|中文站|中文社区|生态.{0,12}(?:发射台|meme|项目|dex|借贷|协议|资讯|追踪|社区|导航)|\b(?:unofficial|community\s+(?:hub|news|page|run|channel)|built\s+on|building\s+on|ecosystem\s+(?:launchpad|tracker|news|digest|hub))\b/i;

export const EXCHANGE_WALLET_BRAND_RE =
  /\b(?:okx|binance|bybit|bitget|coinbase|upbit|bithumb|kraken|gate|wallet)\b/i;

export const EXCHANGE_BD_CUE_RE =
  /\b(?:growth|bd|business\s*dev(?:elopment)?|ecosystem|devrel|developer\s*relations?|partnerships?|listing)\b|生态|增长|商务|上币/i;

export const KNOWN_CHAIN_BRAND_RE =
  /\b(?:ethereum|solana|monad|megaeth|arbitrum|optimism|base|sui|aptos|berachain|hyperliquid|hyperevm|layerzero|giwa|elysium|canton|sonic|starknet|zksync|polygon|avalanche|near|ton|abstract|ink|x\s*layer|xlayer|bnb\s*chain|bsc|scroll|linea|celestia|eigenlayer)\b/i;

export const OFFICIAL_CHAIN_BD_TITLE_RE =
  /\b(?:bd|business\s*dev(?:elopment)?|devrel|developer\s*relations?|head\s+of\s+(?:growth|bd|ecosystem|partnerships?)|ecosystem\s*(?:lead|head|bd|growth|manager|director)|growth\s*(?:lead|head|director|manager)|partnerships?\s*(?:lead|head|director))\b|生态(?:负责人|增长|商务|拓展|主管|总监)|增长(?:负责人|主管)|商务(?:负责人|主管)/i;
