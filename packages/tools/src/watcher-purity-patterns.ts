/**
 * Static Web3 Purity Blacklists & Noise Regex Patterns (`watcher-purity-patterns.ts`).
 * Extracted from `watcher-quality.ts` so every module stays strictly <= 400 lines.
 */

export const DIRTY_POLITICS_HANDLES = new Set([
  'stayouteu', 'potus', 'whitehouse', 'gop', 'thedemocrats', 'number10gov', 'ukparliament',
  'senategop', 'senatedems', 'housegop', 'housedems', 'conservatives', 'uklabour',
  'conhome', 'scotnational', 'tennesseestands', 'ilhanmn', 'lucympowell', 'lucyrigby',
  'govpressoffice', 'reploritrahan', 'jackposobiec', 'secrollins', 'theiranwatcher',
  'billgates', 'amuse', 'mayadavispress', 'ddindc', 'gbpolitcs', 'thenvindy', '10minutedrill',
  'the_coryv', 'joshferme', 'thefarahbdour', 'fuentesupdates', 'nihdirector_jay',
  'ukambukraine', 'gottschalkmdb', 'nietszcheanlib', 'nataliabower100',
]);

export const DIRTY_MASS_MEDIA_HANDLES = new Set([
  'cbsnews', 'usatoday', 'cnn', 'bbcnews', 'bbcbreaking', 'foxnews', 'nytimes', 'washingtonpost',
  'wsj', 'reuters', 'ap', 'apnews', 'nbcnews', 'abc', 'abcnews', 'msnbc', 'theguardian',
  'skynews', 'telegraph', 'dailymail', 'nypost', 'politico', 'thehill', 'forbes', 'time',
  'newsweek', 'latimes', 'chicagotribune', 'economist', 'ft',
  'conservativehome', 'marshallcohen', 'marianaa_alfaro', 'katie_robertson', 'brandyzadrozny',
  'teddyschleifer', 'anna_giaritelli', 'eriqgardner', 'harrisonhsmith', 'samantharollins',
  'hunterriggall', 'mrkevinrothrock', 'newsnation', 'sudantribune_en', 'baptistpress',
  'thecradlemedia', 'markkleinmansky', 'dcexaminer', 'news12li', 'torontotodayca',
  'contrailnews', 'kencollins1254', 'issielapowsky', 'tectonicdefense',
]);

export const DIRTY_SPORTS_ENT_HANDLES = new Set([
  'manutd', 'liverpoolfc', 'chelseafc', 'arsenal', 'realmadrid', 'fcbarcelona', 'mancity',
  'nba', 'nfl', 'mlb', 'nhl', 'fifa', 'espn', 'sportscenter', 'bleacherreport', 'lakers',
  'warriors', 'celtics', 'yankees', 'dodgers', 'ufc', 'wwe', 'f1', 'formula1',
  'sfgiants', 'rangers', 'skydance', 'fabianocaruana', 'atruckdrivers', 'melindagates',
  'jeffpassan', 'rafaelnadal', 'doctordatingadv', 'hollywoodhandle', 'annakhachiyan',
  'wikivictorian', 'worldcollectorp', 'harmdoctorsnow',
]);

export const DIRTY_NON_CRYPTO_AI_HANDLES = new Set([
  'pauseai_uk', 'alexmeinke', 'tomekkorbak', '_nathancalvin', 'googleaistudio',
]);

export const DIRTY_NON_CRYPTO_NGO_HANDLES = new Set([
  'speech_ngo',
]);

export const NGO_HANDLE_SUFFIX_RE = /(?:_ngo|-ngo)$/i;
export const NGO_DOMAIN_RE =
  /(?:^|[\s(（["'/])(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*\.ngo(?=$|[\s)）"'/?#.,;，。；])/i;
export const NON_CRYPTO_NGO_TEXT_RE =
  /\b(?:501\s*\(\s*c\s*\)\s*\(\s*[346]\s*\)|501c[346]|tax[- ]exempt\s+(?:non-?profit|organization|charity)|non-?profit\s+(?:organization|org|advocacy|foundation|coalition|initiative|charity)|not-?for-?profit\s+(?:organization|org|advocacy|foundation)|charitable\s+organization|policy\s+advocacy|free\s+(?:speech|expression)\s+(?:advocacy|organization|coalition|non-?profit)|defend(?:ing)?\s+free\s+(?:speech|expression)|civil\s+liberties\s+(?:organization|non-?profit|advocacy)|human\s+rights\s+(?:organization|ngo|advocacy|watch)|coalition\s+pledge)\b|501\s*\(\s*c\s*\)\s*\(\s*[346]\s*\)|非营利(?:组织|机构|基金会)|非盈利(?:组织|机构)|公益(?:组织|基金会)|慈善(?:组织|机构)|政策倡导|维护表达自由|言论自由(?:倡导|组织)/i;
const NON_CONCRETE_CHAIN_RE =
  /^(?:|unannounced|unknown|unknown_chain|none|n\/a|tba|zero|chain_agnostic|offchain|待公布|未知|多链\s*\/\s*待公布)$/i;

export const SPORTS_HANDLE_SUFFIX_RE =
  /(?:volleyball|vb|basketball|football|soccer|baseball|softball|athletics|fc|unitedfc)$/i;
export const POLITICS_HANDLE_RE =
  /^(?:rep|sen|gov)[a-z]{4,}$|(?:pressoffice|forcongress|forsenate|forgovernor|stands|polit(?:ics|cs)|press|mdb)$/i;
export const MEDIA_HANDLE_SUFFIX_RE =
  /(?:news|tribune|examiner|gazette|herald|chronicle|media)(?:_[a-z]{2})?$/i;
export const POLITICS_URL_OR_MEDIA_RE =
  /(?:\/news\/politics\/|(?:^|\/\/|\.)(?:conservativehome\.com|mirror\.co\.uk|freep\.com|politico\.com|thehill\.com|dailymail\.co\.uk|theguardian\.com|bbc\.co\.uk|nytimes\.com|washingtonpost\.com|washingtonexaminer\.com|newsnationnow\.com|lotuseaters\.com)\b)/i;
export const POLITICS_TEXT_RE =
  /\b(america\s+first|maga|brexit|leave\s+eu|stay\s+out\s+eu|senator|congressman|congresswoman|governor\s+of|state\s+rep(?:resentative)?|member\s+of\s+parliament|mp\s+for|democrat(?:ic)?\s+party|republican\s+party|gop|white\s+house|campaign\s+for\s+(?:senate|congress|governor)|vote\s+(?:blue|red)|conservative\s+party|labour\s+party|prime\s+minister|presidential\s+campaign|political\s+(?:commentator|analyst|news|correspondent|reporter|editor)|policy\s+(?:fellow|analyst|wonk)|border\s*&\s*immigration|immigration\s+wonk|ambassador\s+to|bundestag|geopolitics|middle\s+east\s+observer|jordan-?israel|nih\s+director|conservative\s+writer|restorebritain|nickjfuentes|nevada\s+politics|uk\s+political\s+news)\b/i;
export const MASS_MEDIA_TEXT_RE =
  /\b(cbs\s+news|usa\s+today|breaking\s+news\s+from|national\s+news|world\s+news\s+network|newspaper|television\s+network|evening\s+news|morning\s+show|pulitzer|wire\s+service|reporter\s+@|managing\s+editor|city\s+editor|journalism\s+awards|news\s+outlet|news\s+magazine|daily\s+news\s+service|hyper-?local\s+(?:breaking\s+)?news|unbiased\s+news|impartial\s+coverage|news\s+and\s+politics|citizen\s+times|washington\s+sun|sky\s+news|washington\s+examiner|meduza|wsj|wapo|npr|cnn|fox\s*news|newsnation|baptist\s+press|sudan\s+tribune|the\s+cradle|hollywood\s+handle|defense\s+technology|cybersecurity\s+and\s+technology\s+news|game\s+development\s+news|startup\s+news)\b/i;
export const SPORTS_ENT_TEXT_RE =
  /\b(manchester\s+united|premier\s+league|champions\s+league|official\s+account\s+of\s+.*\s+(?:volleyball|basketball|football|soccer|athletics|fc)|ncaa|division\s+i\s+volleyball|nba\s+champion|nfl\s+draft|hollywood\s+actor|grammy|oscar\s+winner|box\s+office|espn|tennis\s+player|grand\s+slam|atp\s+tour)\b/i;
export const LIFESTYLE_PET_TEXT_RE =
  /\b(cat\s+mom|dog\s+mom|pet\s+lover|daily\s+cats|daily\s+dogs|cute\s+pets|celebrity\s+gossip|beauty\s+blogger|makeup\s+artist|food\s+blogger|recipes?\s+daily|horoscope|astrology\s+readings|dating\s+app|dating\s+coach|dating\s+advice|get\s+women|great\s+commission|southern\s+baptist|contact\s+with\s+god)\b|吃瓜|八卦|萌宠|宠物日常|美食博主|美妆博主/i;
export const NON_CRYPTO_AI_ACADEMIC_RE =
  /\b(ai\s+(?:safety|alignment|standards|fairness|ethics)|superhuman\s+(?:artificial\s+intelligence|ai)|apollo\s+research|miri\b|encode\s+ai|pause\s*ai|googledeepmind|deepmind|msftresearch|microsoft\s+research|meta\s+superintelligence|aiatmeta|berkeley_ai|pytorch\s+@?nvidia|phd\s+(?:student|researcher)|undergraduate\s+researcher|stats\s+phd|princetonpli|dir\s+of\s+exhibitions|somersethouse|lacma)\b/i;
export const NON_PROJECT_DISCLAIMER_RE =
  /不是可参与的空投或测试网项目|不是可参与.*项目|非可参与.*项目/g;
export const FAKE_INST_CLAIM_RE =
  /\b(capital|ventures|vc|labs|partners|fund|holdings)\b/i;
export const WEB3_PURITY_CUE_RE =
  /\b(crypto|cryptocurrency|web3|defi|dex|perp|perps|perpetual|blockchain|l1|l2|zk|zkp|rollup|protocol|testnet|mainnet|token|tokenomics|tge|airdrop|nft|nfts|onchain|on-chain|wallet|solana|solanafndn|ethereum|evm|monad|arbitrum|optimism|bsc|bnb|sui|aptos|berachain|hyperliquid|hyperevm|starknet|zksync|canton|giwa|bitcoin|btc|eth|sol|usdc|usdt|staking|restaking|launchpad|dao|dapp|ordinal|ordinals|runes?|brc-?20|memecoin|memecoins|degen|solidity|foundry|smart\s+contract|opensea|uniswap|binance|coinbase|okx|bybit|kraken|a16z|paradigm|polychain|multicoin|metamask|phantom|ledger|taproot|lightning|paxos|superteam|layerzero|eigenlayer|celestia|polymarket|kalshi|pump\.fun|four\.meme|freemint|free\s*mint|allowlist|whitelist|satoshi|wagmi|depin|rwa|payfi|stablecoin|altcoin|mev|validator|multisig|cosmos|polkadot|avalanche|avax|polygon|matic|fantom|near|ton|tron|trx|xrp|cardano|doge|dogecoin|jupiter|raydium|orca|meteora|drift|kamino|jito|pendle|ethena|morpho|aave|compound|makerdao|curve|lido|gmx|dydx|chainlink|pyth|wormhole|hyperlane|axelar|scroll|linea|taiko|mantle|blast|zora|farcaster|blur|magiceden|tensor|unisat|bitget|kucoin|htx|mexc|deribit|wintermute|dragonfly|pantera|hashkey|animoca|delphi|messari|nansen|arkham|dune|defillama|coingecko|theblock|coindesk|cointelegraph|blockworks|bankless|panews|blockbeats|odaily)\b|\.eth\b|\.sol\b|\$(?:btc|eth|sol|ton|bnb|sui|avax|arb|op|hype|usdc|usdt)\b|加密|区块链|链上|公链|测试网|主网|空投|代币|发币|合约|钱包|质押|铸造|白名单|白单|打新|撸毛|铭文|符文|以太坊|比特币|币安|交易所|发射台|土狗|金狗|币圈|链游|投研|联创|猎手/i;
export const CORE_TRUSTED_ROLES = new Set(['core_hunter', 'official', 'seed', 'owner_added', 'founder_auto']);

export interface PureNonCryptoNgoInput {
  handle?: string | null;
  displayName?: string | null;
  bio?: string | null;
  oneLinerZh?: string | null;
  oneLinerEn?: string | null;
  websiteUrl?: string | null;
  chainSlug?: string | null;
  chainLabel?: string | null;
  contractAddress?: string | null;
  extraText?: string | null;
}

export interface PureNonCryptoNgoResult {
  isPureNgo: boolean;
  reason: string;
}

/**
 * Deterministic SSOT detector for pure non-crypto NGO / 501(c)(3) nonprofit / policy advocacy orgs.
 * Strictly preserves genuine Web3 Foundations, DAOs, and Crypto Policy Advocacy orgs that carry
 * any concrete chain, contract address, or Web3/Crypto/on-chain evidence.
 */
export function isPureNonCryptoNgoEntity(input: PureNonCryptoNgoInput): PureNonCryptoNgoResult {
  const handle = String(input.handle || '').trim().replace(/^@+/, '').toLowerCase();
  if (handle && DIRTY_NON_CRYPTO_NGO_HANDLES.has(handle)) {
    return { isPureNgo: true, reason: 'non_crypto_ngo_handle_blacklist' };
  }
  if (String(input.contractAddress || '').trim()) {
    return { isPureNgo: false, reason: '' };
  }
  const chainSlug = String(input.chainSlug || '').trim();
  const chainLabel = String(input.chainLabel || '').trim();
  if (
    (chainSlug && !NON_CONCRETE_CHAIN_RE.test(chainSlug)) ||
    (chainLabel && !NON_CONCRETE_CHAIN_RE.test(chainLabel))
  ) {
    return { isPureNgo: false, reason: '' };
  }

  const website = String(input.websiteUrl || '').trim();
  const corpus = [
    handle,
    String(input.displayName || '').trim(),
    String(input.bio || '').trim(),
    String(input.oneLinerZh || '').trim(),
    String(input.oneLinerEn || '').trim(),
    website,
    String(input.extraText || '').trim(),
  ]
    .filter(Boolean)
    .join(' ');
  if (!corpus) return { isPureNgo: false, reason: '' };
  if (WEB3_PURITY_CUE_RE.test(corpus)) return { isPureNgo: false, reason: '' };

  if (handle && NGO_HANDLE_SUFFIX_RE.test(handle)) {
    return { isPureNgo: true, reason: 'non_crypto_ngo_handle_suffix' };
  }
  if (NGO_DOMAIN_RE.test(`${website} ${corpus}`)) {
    return { isPureNgo: true, reason: 'non_crypto_ngo_domain' };
  }
  if (NON_CRYPTO_NGO_TEXT_RE.test(corpus)) {
    return { isPureNgo: true, reason: 'non_crypto_ngo_text' };
  }
  return { isPureNgo: false, reason: '' };
}
