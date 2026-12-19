/**
 * Declarative Platform Manifests for Reson Launchpad Monitor Agent 2.0.
 * Adding a new BSC launchpad only requires adding a manifest entry here.
 * Zero private keys, zero write transactions.
 */

export type LaunchpadPlatformId = 'flap' | 'four' | 'gang' | 'bsc_other';

export interface ProxyWatchTarget {
  key: string;
  label: string;
  address: string;
  slot: string;
  actionUrl: string;
}

export interface MasterGateContract {
  key: string;
  label: string;
  address: string;
  /** Optional explicit high-signal event topic0 hashes (always alert). */
  priorityTopics?: string[];
  /** Optional human Chinese labels for priorityTopics (keyed by lowercase topic0). */
  priorityTopicLabels?: Record<string, string>;
  /** Topic0 hashes whose emitted address (topics[1] or first data slot) should be auto-armed into 1s Fast-Lane. */
  autoArmTopic0s?: string[];
  /** Routine event topic0 hashes or 10-char prefixes to silence. */
  routineTopics?: string[];
  /** Alias for high-frequency ignored event topic0 hashes. */
  ignored_topics?: string[];
  actionUrl: string;
}

export interface PlatformManifest {
  id: LaunchpadPlatformId;
  name: string;
  subtitle_zh: string;
  official_url: string;
  twitter_handles: string[];
  github_orgs: string[];
  github_repos: string[];
  crt_domains: string[];
  proxies: ProxyWatchTarget[];
  master_gates: MasterGateContract[];
}

export interface PreArmedWatchContract {
  caseKey: string;
  platform: LaunchpadPlatformId;
  address: string;
  labelZh: string;
  actionUrl: string;
  quotaMax: number;
}

export const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

/** Proven fast BSC RPCs separated by capability (`logs` vs `fastRead`). */
export const BSC_LOG_RPCS = [
  'https://bsc-rpc.publicnode.com',
  'https://bsc.publicnode.com',
  'https://1rpc.io/bnb',
  'https://bsc-dataseed.binance.org',
  'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoin.io',
];

export const BSC_READ_RPCS = [
  'https://bsc-dataseed.binance.org',
  'https://bsc-dataseed1.defibit.io',
  'https://bsc-dataseed1.ninicoin.io',
  'https://bsc-rpc.publicnode.com',
  'https://bsc.publicnode.com',
];

// Routine ERC-20 / swap / standard lifecycle topic0 hashes silenced by the 1s Fast-Lane
export const COMMON_ROUTINE_TOPICS = new Set<string>([
  '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', // Transfer
  '0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925', // Approval
  '0x8be0079c531659141344cd1fd0a4f28419497f9722a3daafe3b4186f6b6457e0', // OwnershipTransferred
]);

const FLAP_ROUTINE_PREFIXES = [
  '0x1a9fe01b', // FlapTaxVaultTokenCreated (routine newTokenV6WithVault creation)
];

const FLAP_DOCK_ROUTINE_PREFIXES = [
  '0x94001b74', // routine user claimTokens(uint256,uint256) on VerifiedTokenDock
  '0x2ac26c8029377021514c6036f86a1d756997e73c4670f0babb5e686c3f52a8d4', // routine tax claim/settlement (39x/2h)
  '0x2cf529b9d7176735ed95a7b16e426a4b8de673ddf709aa1182ec17eb3de21ae0', // routine vault dock operation
];

const FLAP_DLP_IGNORED_TOPICS = [
  '0x651864ac251162f944e07169d8a72d9ca844dbf785ceef3e5366cda1a685161d',
  '0xc48c8242f1e9c46ae922086165f1ba0375807eebb0cf6d8ce31b5793cae19cdf',
  '0xd1e8818b2d9da34c6537d2aa8e66a200caa79c8f3126365e8fd5b29ee28a766d',
  '0x301d739f32c0a5abc16438cfb2a882b68df88b55fab6f99e8afb54b62ed1b2be',
  '0x1cd955dcdd7a83382ee57896bcbc339565a84f9c8a35d2f70cf6c797bcce3aad',
  '0x69e9635a74da55d784516d1e0c93dd9dfe91eba420a75ece29b8743f399b0abc',
  '0x014a6a78d3ff3afa0122920e479d189f7ab46ff03d4fd16070f71274268403b7',
  '0xbb944f0b5089c35d5ebe47af0da7ec57311952c76c06cb7c598fd34aa08190fe',
];

const SAFE_ROUTINE_TOPICS = [
  '0x66753cd2356569ee081232e3be8909b950e0a76c1f8460c3a5e3c2be32b11bed', // SafeMultiSigTransaction
  '0x442e715f626346e8c54381002da614f62bee8d27386535b2521ec8540898556e', // ExecutionSuccess(bytes32,uint256)
];

const FOUR_ROUTINE_PREFIXES = [
  '0x7db52723', // TokenPurchase
  '0x48063b12', // routine Four trade/pool
  '0x0a5575b3', // TokenSale
  '0x741ffc46', // routine Four liquidity/stop
  '0x396d5e90', // standard TokenCreate
  '0x8728ba77', // routine OpenFour
  '0x860c0aa5', // FeesCollected(uint256) Fee Bot Pancake V3 LP collection
  '0xba80aa59',
  '0x7dae4dcd',
  '0x921889a4',
  '0x66753cd2', // routine Gnosis Safe exec
  '0x442e715f',
];

const GANG_ROUTINE_PREFIXES = [
  '0x995123f6', '0x8fe08cbd', '0x92cbbe3d', '0x416fe98c',
  '0x3bc87c2d', '0x618fb44f', '0x37502bf2', '0x6e59ac1e',
  '0x00055e00', '0xdf694fa9', '0x322a9fd6', '0x48ebcfe2', '0x69f8930b',
  '0x9828eaefd7a1f02e78ee10125bca3eeca7ad1b87907d03057742fac8f520dfe7',
  '0x6da2ac486174425e3bbc9aab3a6fd9ee8fb4d1c1e769a02af4a159b37c52eea9',
];

const FLAP_DLP_APPROVE_TOPIC0 = '0x371bbc4618382c3efbc6b1c8bc8f358ea7516bb78de30fe73d039bfd28801ef3';
const FOUR_QUOTE_ADDED_TOPIC0 = '0x70300ab95e22eebeda3bb99011e4ddcd4e3012b97e60bf47c6f4d547dbb8d47a';

export const PLATFORM_MANIFESTS: PlatformManifest[] = [
  {
    id: 'flap',
    name: 'Flap.sh',
    subtitle_zh: '模块化小程序发射台 · Vault 新玩法 & 龙一/二/三',
    official_url: 'https://flap.sh/apps',
    twitter_handles: ['flapdotsh', 'eth_cedric'],
    github_orgs: ['flap-sh'],
    github_repos: [
      'flap-sh/flap-vault-component-template',
      'flap-sh/FlapPoolLaunchVaultExample',
      'flap-sh/flap-skills',
    ],
    crt_domains: ['flap.sh'],
    proxies: [
      { key: 'flap:vault_mgr', label: 'Flap Vault 总管', address: '0x90497450f2a706f1951b5bdda52b4e5d16f34c06', slot: EIP1967_IMPL_SLOT, actionUrl: 'https://flap.sh/apps' },
    ],
    master_gates: [
      {
        key: 'flap:vault_registry',
        label: 'Flap Vault 注册总管',
        address: '0x90497450f2a706f1951b5bdda52b4e5d16f34c06',
        routineTopics: FLAP_ROUTINE_PREFIXES,
        actionUrl: 'https://flap.sh/apps',
      },
      {
        key: 'flap:presale_factory',
        label: 'Flap Pool Launch 直发总闸 (DLP)',
        address: '0x000042108465206185a077edc3f3fd2b49060000',
        priorityTopics: [FLAP_DLP_APPROVE_TOPIC0],
        priorityTopicLabels: {
          [FLAP_DLP_APPROVE_TOPIC0]: 'Flap PoolLaunchPortal 授权新工厂（提前 20+ 分钟预警）',
        },
        autoArmTopic0s: [FLAP_DLP_APPROVE_TOPIC0],
        ignored_topics: FLAP_DLP_IGNORED_TOPICS,
        actionUrl: 'https://flap.sh/apps',
      },
      {
        key: 'flap:verified_token_dock',
        label: 'Flap 官方认证 Vault Dock',
        address: '0x00004b06d90df7a39491264744bf187d90df0000',
        routineTopics: FLAP_DOCK_ROUTINE_PREFIXES,
        ignored_topics: FLAP_DOCK_ROUTINE_PREFIXES,
        actionUrl: 'https://flap.sh/apps',
      },
      {
        key: 'flap:safe',
        label: 'Flap 官方多签 Safe',
        address: '0xa04aa4575ba2327d28869cdd5f0e9165a8ec2cf5',
        routineTopics: SAFE_ROUTINE_TOPICS,
        actionUrl: 'https://flap.sh/apps',
      },
    ],
  },
  {
    id: 'four',
    name: 'Four.meme / OpenFour',
    subtitle_zh: 'BSC 主流发射台 · 新模板 / OpenFour 模块 / BAKE4',
    official_url: 'https://four.meme',
    twitter_handles: ['OpenFour_dev', 'fourdotmemezh'],
    github_orgs: ['four-meme-community'],
    github_repos: [
      'four-meme-community/openfour-docs',
      'four-meme-community/four-meme-ai',
      'four-meme-community/openfour-boost-launchpad',
    ],
    crt_domains: ['four.meme'],
    proxies: [
      { key: 'four:token_mgr2', label: 'Four TokenManager2', address: '0x5c952063c7fc8610ffdb798152d69f0b9550762b', slot: EIP1967_IMPL_SLOT, actionUrl: 'https://four.meme' },
      { key: 'four:openfour_core', label: 'OpenFour 核心引擎', address: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3', slot: EIP1967_IMPL_SLOT, actionUrl: 'https://openfour.dev' },
    ],
    master_gates: [
      {
        key: 'four:token_mgr2',
        label: 'Four TokenManager2 新模板总闸',
        address: '0x5c952063c7fc8610ffdb798152d69f0b9550762b',
        priorityTopics: [FOUR_QUOTE_ADDED_TOPIC0],
        priorityTopicLabels: {
          [FOUR_QUOTE_ADDED_TOPIC0]: 'Four TokenManager2 新增计价资产 (QuoteTokenAdded)',
        },
        routineTopics: FOUR_ROUTINE_PREFIXES,
        actionUrl: 'https://four.meme',
      },
      {
        key: 'four:module_registry',
        label: 'OpenFour 模块注册表',
        address: '0x912cef0c3ae9ab6eb3ec87cab69371cfb317ab94',
        priorityTopics: [
          '0xe6e3132397ab04a446801c3d252b66d1d2dff1f9dac5e4c23d5aa5b2da741265',
          '0xe01add7ea92cdc1ff7f43b128838a3ae79e76facca3bdb00310541f94e060495',
          '0x41205ecb1c70b360ba6120e11476b071d400c24a6e0cbdcbb2e4f68e23337192',
        ],
        routineTopics: FOUR_ROUTINE_PREFIXES,
        actionUrl: 'https://openfour.dev',
      },
      {
        key: 'four:openfour_core',
        label: 'OpenFour Core 主引擎',
        address: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3',
        routineTopics: FOUR_ROUTINE_PREFIXES,
        actionUrl: 'https://openfour.dev',
      },
    ],
  },
  {
    id: 'gang',
    name: 'Gang.fun',
    subtitle_zh: 'Pad 3.0 · Agent ID 专属发射台 / 周榜 / Arena',
    official_url: 'https://gang.fun',
    twitter_handles: ['gangdotfun'],
    github_orgs: ['gangfun'],
    github_repos: ['gangfun/gang-launchpad', 'gangfun/cli'],
    crt_domains: ['gang.fun'],
    proxies: [
      { key: 'gang:pad_v3', label: 'Gang Pad 3.0 主合约', address: '0x2bebed4be8c8f46c17776c71d7a6a45dbc5cab29', slot: EIP1967_IMPL_SLOT, actionUrl: 'https://gang.fun' },
    ],
    master_gates: [
      {
        key: 'gang:pad_v3',
        label: 'Gang Pad 3.0 总闸',
        address: '0x2bebed4be8c8f46c17776c71d7a6a45dbc5cab29',
        routineTopics: GANG_ROUTINE_PREFIXES,
        ignored_topics: GANG_ROUTINE_PREFIXES,
        actionUrl: 'https://gang.fun',
      },
      {
        key: 'gang:handler_admin',
        label: 'Gang HandlerAdmin 工厂授权总闸',
        address: '0xc833cec2b283759003945c0bf8c048ab1949af76',
        actionUrl: 'https://gang.fun',
      },
      {
        key: 'gang:safe',
        label: 'Gang 官方多签 Safe',
        address: '0x2866369f7acefc9760bde7779362fae5cd68b41e',
        routineTopics: SAFE_ROUTINE_TOPICS,
        actionUrl: 'https://gang.fun',
      },
    ],
  },
  {
    id: 'bsc_other',
    name: 'BSC 其他平台与跨平台雷达',
    subtitle_zh: '聚合监控 @_unisignal · @BNBCHAIN · @BinanceWallet 等新平台发现网',
    official_url: 'https://x.com/_unisignal',
    twitter_handles: ['_unisignal', 'BNBChain', 'BinanceWallet'],
    github_orgs: [],
    github_repos: [],
    crt_domains: [],
    proxies: [],
    master_gates: [],
  },
];

/** Returns all lowercase permanent platform master-gate and proxy contract addresses. */
export function getPlatformCoreContractAddresses(): Set<string> {
  const addrs = new Set<string>();
  for (const m of PLATFORM_MANIFESTS) {
    for (const g of m.master_gates) addrs.add(g.address.toLowerCase());
    for (const p of m.proxies) addrs.add(p.address.toLowerCase());
  }
  return addrs;
}

export const PRE_ARMED_WATCH_CONTRACTS: PreArmedWatchContract[] = [
  {
    caseKey: 'gang:mainnet:pregate_vault',
    platform: 'gang',
    address: '0x6756ef4ecc9865e63712ce5b5f4add91c1ec7386',
    labelZh: 'Gang 玻璃房开闸 (PreGateVault)',
    actionUrl: 'https://gang.fun',
    quotaMax: 3,
  },
  {
    caseKey: 'gang:mainnet:claim_module_factory',
    platform: 'gang',
    address: '0x7de1ab4f48eabc76845864011a46d0756753d7ab',
    labelZh: 'Gang 指名悬赏认领 (Claim-or-Burn)',
    actionUrl: 'https://gang.fun',
    quotaMax: 3,
  },
];

export const LAUNCHPAD_SIGNAL_KEYWORDS =
  /bake4|presale|pregate|claim.?or.?burn|arena|vault|tcg|mini.?app|launchpad|openfour|gangswap|weekly.?pick|fair.?mint|bond|curve|template|module|migrator|v2|v3|index|basket|bstock|stock4|lista|yield|royalty|boost|preset|bab|launcher|buyback|glasshouse|bounty|callout|desktop|meme.?mode|introducing|now.?live|new.?feature|upgrade|rollout|预售|新机制|新模式|新玩法|小程序|发射台|开包|金库|内盘|打新|建池|毕业|波次|玻璃房|悬赏|认领|开闸|指数|股票|桌面|升级|推出|上线|首发/i;
