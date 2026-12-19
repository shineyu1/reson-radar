export interface LaunchpadPlatformSpec {
  key: string;
  name: string;
  handles: readonly string[];
  domains: readonly string[];
  highFdvRisk: boolean;
}

export const LAUNCHPAD_PLATFORMS: readonly LaunchpadPlatformSpec[] = [
  { key: 'buidlpad', name: 'Buidlpad', handles: ['buidlpad'], domains: ['buidlpad.com'], highFdvRisk: false },
  { key: 'echo_sonar', name: 'Echo / Sonar', handles: ['echodotxyz', 'sonar_echo'], domains: ['echo.xyz', 'sonar.echo.xyz'], highFdvRisk: false },
  { key: 'legion', name: 'Legion', handles: ['legiondotcc'], domains: ['legion.cc', 'app.legion.cc'], highFdvRisk: false },
  { key: 'kraken_launch', name: 'Kraken Launch', handles: ['krakenfx', 'krakenpro'], domains: ['kraken.com', 'launchpad.kraken.com'], highFdvRisk: false },
  { key: 'kaito', name: 'Kaito Capital', handles: ['kaitoai', '_kaitoai', 'kaito_ai'], domains: ['kaito.ai', 'yaps.kaito.ai'], highFdvRisk: true },
  { key: 'premint', name: 'Premint', handles: ['premint_nft'], domains: ['premint.xyz'], highFdvRisk: false },
  { key: 'alphabot', name: 'Alphabot', handles: ['alphabotapp'], domains: ['alphabot.app'], highFdvRisk: false },
  { key: 'heymint', name: 'HeyMint', handles: ['heymintxyz'], domains: ['heymint.xyz'], highFdvRisk: false },
];

export const LAUNCHPAD_HANDLES = new Set(
  LAUNCHPAD_PLATFORMS.flatMap((p) => p.handles.map((h) => h.toLowerCase()))
);

export const LAUNCHPAD_DOMAINS = new Set(
  LAUNCHPAD_PLATFORMS.flatMap((p) => p.domains.map((d) => d.toLowerCase()))
);

export const HIGH_SNR_PUBLIC_SALE_RE =
  /\b(community\s*(?:sale|distribution)|public\s*sale|subscription(?:\s*period)?|kyc(?:\s*(?:open|opens|live|verification|registration))?|allocation(?:\s*calculation)?|priority\s*allocation|pre-?deposit|liquidity\s*bootstrap|boyco|oversubscribed|oversubscription|fdv\s*tier|tier\s*fdv|100%\s*unlock(?:\s*at\s*tge)?|merit-?based|legion\s*score|sonar(?:\s*by\s*echo)?|buidlpad|kraken\s*launch|launchpad|presale|pre-?sale|ipo|ico|ido|prorating)\b|公开募股|社区轮|公售|公开发售|预存|优先分配|超募|链上\s*ipo|首发募资|打新认购|认购|发射台|预售|首盘|打新/i;

export const HIGH_SNR_GENESIS_MINT_RE =
  /\b(genesis(?:\s*(?:mint|nft|event|pass))?|free\s*mint|fair\s*mint|whitelist|allowlist|wl\b|soulbound|sbts?\b|opt-?in|snapshot(?:\s*taken)?|gtd\b|fcfs\b|mint\s*portal(?:\s*live)?|mint(?:ing)?|early\s*access|fluffle|hypurr|x402|0x402|uniswap\s*v4\s*hooks?|2-of-2\s*taproot|stock\s*pairs?|stealth\s*mode)\b|#402|创世|免费铸造|免费领|免费\s*mint|公平铸造|白名单|限时白|开白|拿白|快照|铸造门户|铸造|灵魂绑定|开打|开放领取|分段\s*mint|限量\s*\d*\s*(?:个|张|枚)?\s*(?:土地|抢购|发售|名额|nft)|开启(?:了)?(?:售卖|抢购)/i;

export const HIGH_SNR_AIRDROP_CLAIM_RE =
  /\b(claim\s*portal(?:\s*live)?|eligibility\s*checker|eligibility|checker|airdrop(?:\s*claim(?:\s*open)?)?|tge(?:\s*date)?|token\s*generation\s*event|claim\s*window|claim\s*(?:is\s*)?(?:live|open)|claim\b|tracks\b)\b|资格查询|查资格|领币入口|空投申领|领空投|申领|空投/i;

export const HIGH_SNR_FLASH_WINDOW_RE =
  /\b(live\s+now|ends?\s+in\s+\d+\s*(?:h|hr|hrs|hour|hours|m|min|mins|minutes)|fcfs\s+while\s+supply\s+lasts|while\s+supply\s+lasts|first\s+come\s+first\s+served|mint\s+opens\s+at|opens\s+at\s+\d{1,2}:\d{2}\s*(?:utc|est|pst|cst|bj)?|limited\s+allocation(?:\s+remaining)?|\d+h\s+(?:window|only|flash))\b|先到先得|限时\s*\d+\s*小时|\d+\s*小时内?(?:截止|结束)|剩余额度|立即开抢|闪电窗口/i;

export const TRACKER_EXTRA_EVENT_RE =
  /\b(testnet|faucet|mainnet|postponed|delayed|rescheduled|moved\s+up|earlier|ca\b|contract\s+address|0x[a-fA-F0-9]{40}|launch(?:ing)?|apply)\b|测试网|领水|上线|主网|发射|延期|改期|提前|合约|发\s*ca/i;

export const HIGH_SNR_ACTION_RE = new RegExp(
  [
    HIGH_SNR_PUBLIC_SALE_RE.source,
    HIGH_SNR_GENESIS_MINT_RE.source,
    HIGH_SNR_AIRDROP_CLAIM_RE.source,
    HIGH_SNR_FLASH_WINDOW_RE.source,
    TRACKER_EXTRA_EVENT_RE.source,
  ].join('|'),
  'i'
);

export const HIGH_PROFILE_BYPASS_EVENT_RE = new RegExp(
  [
    HIGH_SNR_PUBLIC_SALE_RE.source,
    /\b(genesis(?:\s*(?:mint|nft|event|pass))?|free\s*mint|fair\s*mint|soulbound|sbts?\b|opt-?in|mint\s*portal(?:\s*live)?|gtd\b|fcfs\b|fluffle|hypurr|x402|0x402|uniswap\s*v4\s*hooks?|2-of-2\s*taproot)\b|#402|创世|免费铸造|免费领|免费\s*mint|公平铸造|灵魂绑定|铸造门户|开放领取|分段\s*mint|限量(?:土地|抢购)/i.source,
    /\b(claim\s*portal(?:\s*live)?|eligibility\s*checker|airdrop\s*claim(?:\s*open)?|claim\s*window|claim\s*(?:is\s*)?(?:live|open)|tge\s*date|token\s*generation\s*event)\b|资格查询|查资格|领币入口|空投申领|领空投/i.source,
    HIGH_SNR_FLASH_WINDOW_RE.source,
  ].join('|'),
  'i'
);

export const STRONG_BIO_RE =
  /\$[A-Z]{2,10}\b|0x[a-fA-F0-9]{40}|\b(whitelist|allowlist|mint|testnet|mainnet|tge|presale|pre-?sale|launchpad|airdrop|live|app\.|portal\.|claim|checker|kyc|public\s*sale|community\s*sale|pre-?deposit|boyco|genesis|soulbound|sbt|fcfs|gtd|sonar|buidlpad|legion)\b|(?:https?:\/\/)?(?:[a-z0-9-]+\.)+(?:xyz|io|app|fi|finance|fun|gg|ai|cc|com)\/(?:mint|claim|portal|sale|kyc|app|apply|whitelist|checker)|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+\d{1,2}\b|\b\d{1,2}\/\d{1,2}\b|\d{1,2}月\d{1,2}日|白名单|铸造|测试网|主网|空投|预售|公售|预存|申领|资格|门户|先到先得/i;

export const ENDED_STAGE_WIN_RE =
  /已结束|已截止|已售罄|已发币\/已结束|已铸完|mint\s*ended|sold\s*out|sale\s*ended|claim\s*closed|window\s*closed/i;

export const GIVEAWAY_FARMING_RE =
  /\b(tag\s+\d+\s+friends?|like\s*\+\s*rt\s*\+\s*follow|rt\s*\+\s*like\s*\+\s*follow|follow\s*\+\s*like\s*\+\s*rt|like,?\s*rt\s*(?:&|and)\s*follow|follow,?\s*like\s*(?:&|and)\s*(?:rt|retweet)|secret\s+whitelist|dm\s+for\s+(?:link|wl|whitelist|access)|guaranteed\s+\d+x)\b|邀请\s*\d+\s*位?朋友|点赞\s*\+\s*转发\s*\+\s*关注|秘密白名单|私信获取链接|保证(?:获得)?\s*\d+\s*倍/i;

export const MULTILINE_GIVEAWAY_HEAD_RE =
  /\b(giveaway|giving\s+away|wl\s+spots?|whitelist\s+spots?|spots?\s+for)\b|抽奖|抽白单|抽白名单|送白单/i;

export const MULTILINE_GIVEAWAY_TASK_PATTERNS: readonly RegExp[] = [
  /\bto\s+enter\b|参与方式|参与要求/i,
  /\bfollow\s+@|关注\s*@/i,
  /\blike\s*(?:&|and|\+|\/|、|并)\s*(?:repost|rt|retweet)\b|\b(?:repost|rt|retweet)\s*(?:&|and|\+|\/|、|并)\s*like\b|点赞\s*(?:并|&|\+|和)?\s*转发|转发\s*(?:并|&|\+|和)?\s*点赞/i,
  /\bdrop\s+(?:your\s+)?(?:(?:evm|sol|solana|btc|eth|taproot|sui|ton|base)\s+)?(?:wallet|address)\b/i,
  /\bcomment\b[^\n]{0,40}\b(?:wallet|address|evm|sol|btc)\b|留[^\n]{0,20}地址/i,
  /\btag\s+\d+\b|\btag\s+(?:a\s+)?friends?\b|邀请\s*\d+\s*位?朋友/i,
];

export const APP_REFERRAL_GIVEAWAY_RE =
  /(?:体验金|交易体验|返佣|邀请码|拉新|空投红包|现金红包|抽出\s*\d+\s*u|送出\s*\d+\s*u).*(?:转发|点赞|评论|关注|\/r\/|referral|\?ref=)|(?:转发点赞评论|点赞并转发|关注.*和).*(?:体验金|交易体验|抽出\s*\d+\s*u|\/r\/)/i;

export const SUBSTANTIVE_FIRST_MOVER_RE =
  /\b(first\s+(?:memecoin\s+)?launchpad|genesis\s*(?:event|activity|nft|partner|mint)|bitcoin\s*rgb|btc\s*rgb|canton\s*network|x\s*layer|taproot|uniswap\s*v4\s*hooks?|x402|0x402|fair\s*mint|brc-?20|runes|alkanes|bip-?110|spark\s*pad|liquidity\s*market|task\s*campaign\s*whitelist)\b|#402|#tapeout|首个\s*(?:launchpad|发射台|发射平台|隐私符文|协议|ai\s*自动|agent\s*发射台|绑定)|创世(?:活动|伙伴|nft|白名单)|比特币\s*rgb|一站式流动性市场|2-of-2\s*taproot|股票对/i;

export const WATER_POST_RE =
  /^\s*(?:kyc\s+done,?\s*waiting\s+for\s+allocation|done\s+kyc,?\s*waiting|waiting\s+for\s+allocation|wagmi[!.\s]*|gm[!.\s]*|gn[!.\s]*|to\s+the\s+moon[!.\s]*|ape\s+now[!.\s]*|lfg[!.\s]*|bullish[!.\s]*)\s*$/i;

export const PURE_HYPE_PHRASE_RE =
  /\b(huge\s+airdrop\s+incoming|guaranteed\s+\d+x|to\s+the\s+moon|ape\s+now|wagmi|last\s+chance|don'?t\s+miss|points\s+farming\s+season)\b|大量代币即将发放|保证获得\s*\d+\s*倍|最后的机会|别错过|三合一.*即将爆发/i;

export const PUMP_RUG_LINK_OR_HYPE_RE =
  /(?:https?:\/\/)?(?:www\.)?(?:pump\.fun\/(?:coin\/|[a-z0-9]{20,})|four\.meme\/token\/)|\b(100x\s*gem|dev\s*(?:bought|burned)|stealth\s*launch\s*meme|fair\s*launch\s*meme|solana\s*meme\s*coin|memecoin\s*gem)\b|冲土狗|百倍金狗|一键发币/i;

export const PUMP_METAPHOR_RE =
  /(?:理解为|堪称|相当于|号称|对标|become\s+the\s+pump\s+on|pump\s+on\s+bitcoin|生态的\s*(?:https?:\/\/)?pump\.fun)/i;

export const PHISHING_TLDS = new Set([
  'top', 'click', 'buzz', 'shop', 'cyou', 'monster', 'tk', 'ml', 'ga', 'cf', 'gq', 'xyz-claim', 'icu', 'work',
]);

export const PHISHING_DOMAIN_PATTERN_RE =
  /(?:^|[.-])(?:claim|airdrop|reward|rewards|bonus|eligibility|checker|mint-?live|free-?mint|connect-?wallet|verify-?wallet|drop-?claim|token-?claim)(?:[.-]|$)/i;

export const PHISHING_BRAND_SPOOF_RE =
  /(?:monad|hyperliquid|hypurr|megaeth|berachain|boyco|solayer|buidlpad|lombard|sahara|falcon|plasma|legion|kaito|beanz|azuki|layerzero|zero|elysium|robinhood)[a-z0-9-]*(?:claim|airdrop|drop|reward|bonus|checker|mint|portal|verify|connect|official)/i;

export const PHISHING_SPOOF_HANDLE_RE =
  /(?:_?(?:claim|airdrop|support|rewards?|bonus|helpdesk|verify|portal_?live|official_?claim))$/i;

export const PHISHING_URGENT_CLAIM_TEXT_RE =
  /\b(claim\s*(?:now|live|open|portal|your\s+(?:airdrop|tokens?|allocation))|airdrop\s*(?:is\s*)?(?:live|open|claim)|connect\s+(?:your\s+)?wallet|verify\s+(?:your\s+)?wallet|emergency\s+claim|limited\s+claim)\b|立即领(?:币|空投)|连接钱包领|空投申领/i;

export const PUBLIC_NON_BRAND_HOSTS = new Set([
  'x.com', 'twitter.com', 't.co', 't.me', 'telegram.me', 'discord.gg', 'discord.com',
  'linktr.ee', 'linktree.com', 'link3.to', 'bento.me', 'beacons.ai', 'bio.link', 'carrd.co',
  'bit.ly', 'tinyurl.com', 'cutt.ly', 'rb.gy', 'is.gd', 'ow.ly',
  'galxe.com', 'zealy.io', 'guild.xyz', 'intract.io', 'layer3.xyz', 'questn.com', 'taskon.xyz',
  'alphabot.app', 'premint.xyz', 'heymint.xyz', 'subber.xyz', 'atlas3.io', 'deform.cc',
  'snapshot.org', 'tally.xyz', 'tally.so', 'mirror.xyz', 'paragraph.xyz', 'medium.com', 'substack.com',
  'notion.so', 'notion.site', 'gitbook.io', 'github.com', 'docs.google.com', 'forms.gle', 'typeform.com', 'airtable.com',
  'luma.com', 'lu.ma', 'youtube.com', 'youtu.be', 'farcaster.xyz', 'warpcast.com',
  'opensea.io', 'pro.opensea.io', 'magiceden.io', 'magiceden.us', 'blur.io', 'tensor.trade',
  'element.market', 'zora.co', 'highlight.xyz', 'manifold.xyz', 'mint.fun', 'rarible.com', 'foundation.app',
  'uniswap.org', 'pancakeswap.finance', 'jup.ag', 'raydium.io', 'aerodrome.finance', 'stargate.finance',
  'jumper.exchange', 'relay.link', 'orbiter.finance', 'debridge.finance', 'pendle.finance', 'morpho.org', 'aave.com',
  'dune.com', 'tokenterminal.com', 'defillama.com', 'dexscreener.com', 'coingecko.com', 'coinmarketcap.com', 'rootdata.com',
  ...LAUNCHPAD_DOMAINS,
]);

export const NEGATED_LAUNCH_RE =
  /\b(?:mint|claim|sale|airdrop|whitelist|allowlist|launchpad|tge|contract|token|portal|checker|deposit|staking|launch)\b[^.!?\n]{0,48}\b(?:is\s+not|isn['’]t|are\s+not|aren['’]t|not\s+yet|not\s+live|not\s+open|never\s+live|won['’]t\s+be\s+live)\b|\b(?:not\s+live\s+yet|isn['’]t\s+live|is\s+not\s+live|not\s+open\s+yet|not\s+started\s+yet|no\s+live\s+(?:mint|claim|token|sale)|has\s+not\s+(?:launched|started|opened))\b|暂未开启|尚未开启|还没开|还未开放|并未上线|没有开放|暂未上线|尚未开放/i;

export const SCAM_WARNING_BLOCK_RE =
  /\b(?:do\s+not\s+click|don['’]t\s+click|do\s+not\s+connect|don['’]t\s+connect|beware\s+of\s+(?:scam|scammers|fake|phishing)|scam\s+alert|fake\s+(?:link|site|mint|claim|airdrop|contract|token|website)|phishing\s+(?:link|site|attack)|impersonat(?:or|ing)|account\s+(?:was\s+)?(?:hacked|compromised))\b|别点|不要点|切勿点击|谨防诈骗|谨防钓鱼|假链接|假网站|假合约|仿冒链接|骗子链接|勿点/i;

export const POSTPONED_LAUNCH_RE =
  /\b(?:postponed|rescheduled|delayed|pushed\s+back|moved\s+to\s+(?:tomorrow|next\s+week|later|monday|tuesday|wednesday|thursday|friday|saturday|sunday|\d{1,2}[:/.-]\d{1,2})|delayed\s+(?:until|to)|postponed\s+(?:until|to))\b|延期|推迟|改期|延后至|顺延|暂缓开启/i;

export const DEFERRED_FUTURE_TEASER_RE =
  /\b(?:coming\s+soon|launching\s+soon|mint(?:ing)?\s+(?:soon|tomorrow)|starts?\s+tomorrow|opens?\s+tomorrow|live\s+tomorrow|live\s+soon|opening\s+soon|drops?\s+tomorrow|next\s+week|soon™)\b|明日开启|明天开启|敬请期待/i;

export const EXPLICIT_NOW_LIVE_RE =
  /\b(?:is\s+live\s+now|now\s+live|live\s+now|open\s+now|mint\s+is\s+live(?!\s+(?:tomorrow|soon|next))|claim\s+is\s+live(?!\s+(?:tomorrow|soon|next)))\b|现已开启|立即铸造|开放领取中/i;
