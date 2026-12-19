/**
 * Declarative 0-Token Mainnet Readiness Watchlist Config.
 * Adding a new pre-mainnet chain requires only adding one config entry here.
 * All user-facing copy is written in plain human language — zero raw DevOps jargon.
 */

export interface VerifiedBaselineSignal {
  step: 1 | 2 | 3 | 4 | 5;
  occurred_at: string;
  headline_zh: string;
  headline_en: string;
  evidence_label_zh: string;
  evidence_label_en: string;
  evidence_url: string;
  detail: string;
}

export interface DocsProbeTarget {
  url: string;
  keyword?: string;
  label_zh: string;
  label_en: string;
}

export interface WatchedChainReadinessConfig {
  slug: string;
  name: string;
  mainnet_chain_id: number | null;
  native_gas: string;
  website_url: string;
  explorer_url: string;
  bridge_url: string;
  faucet_url: string;
  testnet_rpc_urls: string[];
  testnet_web_urls: string[];
  restricted_mainnet_rpc_urls: string[];
  public_mainnet_rpc_urls: string[];
  crt_domains: string[];
  crt_mainnet_keywords: string[];
  docs_probes: DocsProbeTarget[];
  bridge_probe_urls: string[];
  bridge_one_way_until_public: boolean;
  layerzero_zero_scan?: boolean;
  caution_one_way_zh?: string;
  caution_one_way_en?: string;
  action_tips_pre_zh: string[];
  action_tips_pre_en: string[];
  verified_baselines: VerifiedBaselineSignal[];
}

export const WATCHED_PRE_MAINNET_CHAINS: readonly WatchedChainReadinessConfig[] = Object.freeze([
  {
    slug: 'zero',
    name: 'Zero',
    mainnet_chain_id: 33002,
    native_gas: 'ZRO',
    website_url: 'https://layerzero.network',
    explorer_url: 'https://layerzeroscan.com',
    bridge_url: 'https://staking.layerzero.network',
    faucet_url: '',
    testnet_rpc_urls: [],
    testnet_web_urls: ['https://layerzero.network'],
    restricted_mainnet_rpc_urls: [
      'https://mainnet.evm.zero.layerzero.network',
      'https://rpc.evm.zero.layerzero.network',
      'https://rpc-gateway.zero.layerzero.network',
      'https://rudolph.zero.layerzero.network',
    ],
    public_mainnet_rpc_urls: [
      'https://public.evm.zero.layerzero.network',
      'https://rpc.zero.layerzero.network',
      'https://mainnet.evm.zero.layerzero.network',
      'https://rpc.evm.zero.layerzero.network',
    ],
    crt_domains: ['zero.layerzero.network'],
    crt_mainnet_keywords: ['mainnet', 'public', 'rpc', 'prover', 'dashboard', 'explorer', 'rpc-gateway', 'rudolph'],
    docs_probes: [
      { url: 'https://docs.layerzero.network/llms.txt', keyword: 'zero', label_zh: '官方文档索引（Zero 章节）', label_en: 'Official Docs Index (Zero)' },
    ],
    bridge_probe_urls: ['https://staking.layerzero.network'],
    bridge_one_way_until_public: true,
    layerzero_zero_scan: true,
    caution_one_way_zh: '目前跨链入口仅支持单向转入且公共网络尚未开放，普通用户建议先观望，不必急着转入资金，避免资产暂时无法跨回。',
    caution_one_way_en: 'Bridge transfers are currently one-way while public network access remains closed. Everyday users should wait for public launch before moving funds.',
    action_tips_pre_zh: [
      '点击上方「开闸通知我」，公共网络一开放将第一时间推送提醒',
      '先浏览下方本链「早鸟应用」与「聪明钱动向」，提前锁定开链后重点关注的标的',
    ],
    action_tips_pre_en: [
      'Enable "Notify on Launch" above to get alerted the moment public access opens',
      'Review early apps and smart-money activity below to prepare your Day-1 shortlist',
    ],
    verified_baselines: [
      {
        step: 2,
        occurred_at: '2026-11-30T02:34:00.000Z',
        headline_zh: '监测到主网控制台与多个后台节点入口已提前搭建完成',
        headline_en: 'Mainnet dashboard and internal backend node infrastructure detected online',
        evidence_label_zh: '主网域名与安全证书记录',
        evidence_label_en: 'Mainnet domain & TLS records',
        evidence_url: 'https://crt.sh/?q=%25.zero.layerzero.network',
        detail: 'dashboard.mainnet.zero.layerzero.network / rpc-gateway.zero.layerzero.network',
      },
      {
        step: 3,
        occurred_at: '2026-11-30T02:34:00.000Z',
        headline_zh: '官方文档与多签基建已登记 Zero 主网参数（ChainID 33002）',
        headline_en: 'Official docs and core multisig tooling registered Zero mainnet parameters (ChainID 33002)',
        evidence_label_zh: 'LayerZero 官方文档',
        evidence_label_en: 'LayerZero Official Docs',
        evidence_url: 'https://docs.layerzero.network/llms.txt',
        detail: 'Zero ChainID 33002 & documentation pages live',
      },
      {
        step: 4,
        occurred_at: '2026-11-30T19:38:00.000Z',
        headline_zh: '官方 ZRO 质押与跨链入口已可访问，链上已有单向跨入记录',
        headline_en: 'Official ZRO staking/bridge portal is accessible with live one-way mainnet transfers',
        evidence_label_zh: 'LayerZero Scan 跨链记录',
        evidence_label_en: 'LayerZero Scan Transfers',
        evidence_url: 'https://layerzeroscan.com',
        detail: 'staking.layerzero.network online & ZRO OFT transfers delivered to Zero',
      },
    ],
  },
  {
    slug: 'giwa',
    name: 'GIWA',
    mainnet_chain_id: 9134,
    native_gas: 'ETH',
    website_url: 'https://giwa.io',
    explorer_url: 'https://sepolia-explorer.giwa.io',
    bridge_url: 'https://bridge.giwa.io',
    faucet_url: 'https://faucet.giwa.io',
    testnet_rpc_urls: ['https://sepolia-rpc.giwa.io'],
    testnet_web_urls: ['https://sepolia-explorer.giwa.io', 'https://giwa.io'],
    restricted_mainnet_rpc_urls: ['https://rpc.giwa.io', 'https://mainnet-rpc.giwa.io'],
    public_mainnet_rpc_urls: ['https://rpc.giwa.io', 'https://mainnet-rpc.giwa.io'],
    crt_domains: ['giwa.io'],
    crt_mainnet_keywords: ['mainnet', 'rpc.giwa', 'bridge.giwa', 'explorer.giwa'],
    docs_probes: [
      { url: 'https://docs.giwa.io', keyword: 'giwa', label_zh: 'GIWA 官方文档站', label_en: 'GIWA Official Docs' },
    ],
    bridge_probe_urls: ['https://bridge.giwa.io'],
    bridge_one_way_until_public: false,
    action_tips_pre_zh: [
      '主网 L1 合约刚刚就位，但公共网络尚未开闸，可继续在测试网免费交互头部早鸟应用',
      '点击「开闸通知我」，跨链桥通水或主网正式开放时第一时间提醒',
    ],
    action_tips_pre_en: [
      'Mainnet L1 contracts are in place while public mainnet is still pending — keep testing top early apps on Sepolia',
      'Turn on launch alerts to get notified as soon as the official bridge or mainnet RPC opens',
    ],
    verified_baselines: [
      {
        step: 1,
        occurred_at: '2026-11-15T00:00:00.000Z',
        headline_zh: 'GIWA Sepolia 测试网持续稳定运行，生态早鸟项目高度活跃',
        headline_en: 'GIWA Sepolia testnet is running smoothly with active pre-mainnet apps',
        evidence_label_zh: 'GIWA 测试网区块浏览器',
        evidence_label_en: 'GIWA Testnet Explorer',
        evidence_url: 'https://sepolia-explorer.giwa.io',
        detail: 'sepolia-rpc.giwa.io (ChainID 91342)',
      },
      {
        step: 3,
        occurred_at: '2026-12-01T12:00:35.000Z',
        headline_zh: '监测到 GIWA 主网核心合约已在以太坊主网完成部署（ChainID 9134）',
        headline_en: 'GIWA mainnet core L1 contracts deployed on Ethereum mainnet (ChainID 9134)',
        evidence_label_zh: '以太坊主网 SystemConfig 合约',
        evidence_label_en: 'Ethereum L1 SystemConfig Contract',
        evidence_url: 'https://etherscan.io/address/0x2b3d8b0fb4220a143216778bdbf00bc7b7e27731',
        detail: 'Ethereum L1 OP Stack SystemConfig 0x2b3d...7731 deployed for chainId 9134',
      },
    ],
  },
]);

export const WATCHED_READINESS_BY_SLUG: Readonly<Record<string, WatchedChainReadinessConfig>> = Object.freeze(
  Object.fromEntries(WATCHED_PRE_MAINNET_CHAINS.map((c) => [c.slug, c])),
);
