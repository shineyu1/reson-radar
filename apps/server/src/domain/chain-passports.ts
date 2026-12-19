/**
 * Top-25 Active Chain Passports Registry & DB Official-Anchors Merger.
 * DB `chain_rosters.official_anchors_json` overrides fallback passport metadata whenever present.
 */

export type ChainStage = 'testnet' | 'early_mainnet' | 'mainnet';
export type ChainGroup = 'emerging' | 'major';

export interface ChainPassport {
  slug: string;
  chain_id: number | null;
  stage: ChainStage;
  group: ChainGroup;
  native_gas: string;
  rpc_url: string;
  bridge_url: string;
  explorer_url: string;
  faucet_url: string;
  website_url: string;
  official_x: string;
  tagline_zh: string;
  tagline_en: string;
}

type PassportSeed = Omit<ChainPassport, 'slug'>;

export const CHAIN_PASSPORTS: Readonly<Record<string, PassportSeed>> = Object.freeze({
  robinhood: {
    chain_id: 4663, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://rpc.testnet.chain.robinhood.com', bridge_url: 'https://ponsfamily.com',
    explorer_url: 'https://robinhoodchain.blockscout.com', faucet_url: 'https://faucet.testnet.chain.robinhood.com',
    website_url: 'https://robinhood.com/crypto', official_x: 'RobinhoodApp',
    tagline_zh: 'Robinhood 推出的合规链上美股与零售 DeFi 生态 L2', tagline_en: 'Compliant on-chain equities and retail DeFi L2 by Robinhood',
  },
  base: {
    chain_id: 8453, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://mainnet.base.org', bridge_url: 'https://bridge.base.org',
    explorer_url: 'https://basescan.org', faucet_url: '', website_url: 'https://base.org', official_x: 'base',
    tagline_zh: 'Coinbase 孵化的头部消费级与 AI Agent 生态 L2', tagline_en: 'Coinbase-incubated consumer, DeFi, and AI agent L2',
  },
  solana: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'SOL',
    rpc_url: 'https://api.mainnet-beta.solana.com', bridge_url: 'https://portalbridge.com',
    explorer_url: 'https://solscan.io', faucet_url: '', website_url: 'https://solana.com', official_x: 'solana',
    tagline_zh: '高性能单体公链，Meme、DEX 与消费级链上交易中心', tagline_en: 'High-throughput L1 hub for DeFi, DEXs, and consumer apps',
  },
  ethereum: {
    chain_id: 1, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://ethereum-rpc.publicnode.com', bridge_url: 'https://ethereum.org/bridges',
    explorer_url: 'https://etherscan.io', faucet_url: '', website_url: 'https://ethereum.org', official_x: 'ethereum',
    tagline_zh: '核心去中心化结算层，DeFi、RWA 与再质押主阵地', tagline_en: 'Core decentralized settlement layer for DeFi, RWA, and restaking',
  },
  hyperevm: {
    chain_id: 999, stage: 'early_mainnet', group: 'emerging', native_gas: 'HYPE',
    rpc_url: 'https://rpc.hyperliquid.xyz/evm', bridge_url: 'https://app.hyperliquid.xyz',
    explorer_url: 'https://hyperevmscan.io', faucet_url: '', website_url: 'https://hyperfoundation.org', official_x: 'HyperliquidX',
    tagline_zh: 'Hyperliquid 原生 EVM 执行层，直连顶级链上订单簿流动性', tagline_en: 'Hyperliquid native EVM connected directly to on-chain orderbook liquidity',
  },
  monad: {
    chain_id: 143, stage: 'early_mainnet', group: 'emerging', native_gas: 'MON',
    rpc_url: 'https://rpc.monad.xyz', bridge_url: 'https://bridge.monad.xyz',
    explorer_url: 'https://monadexplorer.com', faucet_url: 'https://faucet.monad.xyz', website_url: 'https://monad.xyz', official_x: 'monad_xyz',
    tagline_zh: '高并发并行 EVM L1，原生 DeFi 与高密度社区生态云集', tagline_en: 'High-throughput parallel EVM L1 with native DeFi and community apps',
  },
  bsc: {
    chain_id: 56, stage: 'mainnet', group: 'major', native_gas: 'BNB',
    rpc_url: 'https://bsc-dataseed.binance.org', bridge_url: 'https://www.bnbchain.org/en/bnb-chain-bridge',
    explorer_url: 'https://bscscan.com', faucet_url: '', website_url: 'https://www.bnbchain.org', official_x: 'BNBCHAIN',
    tagline_zh: '币安生态高活跃 EVM 公链，稳定币、发射台与零售交易密集', tagline_en: 'High-activity EVM chain for stablecoins, launchpads, and retail DeFi',
  },
  arbitrum: {
    chain_id: 42161, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://arb1.arbitrum.io/rpc', bridge_url: 'https://bridge.arbitrum.io',
    explorer_url: 'https://arbiscan.io', faucet_url: '', website_url: 'https://arbitrum.io', official_x: 'arbitrum',
    tagline_zh: '以太坊旗舰 Optimistic Rollup，永续合约与机构 DeFi 重镇', tagline_en: 'Flagship Ethereum L2 for perpetual DEXs and institutional DeFi',
  },
  sui: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'SUI',
    rpc_url: 'https://fullnode.mainnet.sui.io:443', bridge_url: 'https://bridge.sui.io',
    explorer_url: 'https://suivision.xyz', faucet_url: '', website_url: 'https://sui.io', official_x: 'SuiNetwork',
    tagline_zh: 'Move 语言并行对象公链，DeFi、存储与链游增长迅速', tagline_en: 'Object-centric Move L1 powering high-speed DeFi, storage, and gaming',
  },
  zero: {
    chain_id: 33002, stage: 'testnet', group: 'emerging', native_gas: 'ZRO',
    rpc_url: '', bridge_url: 'https://staking.layerzero.network',
    explorer_url: 'https://layerzeroscan.com', faucet_url: '', website_url: 'https://layerzero.network', official_x: 'LayerZero_Core',
    tagline_zh: 'LayerZero 全链互操作新生态，原生发射台与早期 DeFi 密集蓄力', tagline_en: 'LayerZero omnichain ecosystem with emerging native launchpads and DeFi',
  },
  giwa: {
    chain_id: 91342, stage: 'testnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://sepolia-rpc.giwa.io', bridge_url: '',
    explorer_url: 'https://sepolia-explorer.giwa.io', faucet_url: 'https://faucet.giwa.io', website_url: 'https://giwa.io', official_x: 'GIWA_by_Upbit',
    tagline_zh: 'Upbit 推出的韩国本土 L2 生态，主网前测试网与打新高度活跃', tagline_en: 'Upbit-backed L2 ecosystem with active pre-mainnet testnet apps',
  },
  elysium: {
    chain_id: 99901, stage: 'early_mainnet', group: 'emerging', native_gas: 'HYPE',
    rpc_url: 'https://rpc.elysium.kinetiq.xyz', bridge_url: 'https://boxa.club',
    explorer_url: 'https://elyscan.live', faucet_url: '', website_url: 'https://elysium.kinetiq.xyz', official_x: 'enter_elysium',
    tagline_zh: 'Kinetiq 打造的 HYPE 流动性扩展链，主打原生发射台与收益协议', tagline_en: 'Kinetiq HYPE liquidity extension chain for native launchpads and yield',
  },
  canton: {
    chain_id: null, stage: 'early_mainnet', group: 'emerging', native_gas: 'CC',
    rpc_url: '', bridge_url: '', explorer_url: 'https://cantonscan.com', faucet_url: '',
    website_url: 'https://www.canton.network', official_x: 'CantonNetwork',
    tagline_zh: '华尔街机构级隐私互联网络，聚焦合规 RWA 与资产结算', tagline_en: 'Institutional privacy-enabled network for regulated RWA and settlement',
  },
  bitcoin: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'BTC',
    rpc_url: '', bridge_url: '', explorer_url: 'https://mempool.space', faucet_url: '',
    website_url: 'https://bitcoin.org', official_x: 'Bitcoin',
    tagline_zh: '数字黄金底层网络与 BTCFi、RGB 及 L2 生态延伸', tagline_en: 'Foundational settlement layer with BTCFi, RGB, and L2 ecosystems',
  },
  starknet: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'STRK',
    rpc_url: 'https://starknet-mainnet.public.blastapi.io', bridge_url: 'https://starkgate.starknet.io',
    explorer_url: 'https://starkscan.co', faucet_url: '', website_url: 'https://www.starknet.io', official_x: 'Starknet',
    tagline_zh: 'STARK 零知识证明 Rollup，主打链上游戏、原生 AA 与 DeFi', tagline_en: 'STARK validity rollup focused on on-chain gaming, native AA, and DeFi',
  },
  ink: {
    chain_id: 57073, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://rpc-gel.inkonchain.com', bridge_url: 'https://inkonchain.com/bridge',
    explorer_url: 'https://explorer.inkonchain.com', faucet_url: '', website_url: 'https://inkonchain.com', official_x: 'inkonchain',
    tagline_zh: 'Kraken 推出的 OP Stack Superchain DeFi 生态 L2', tagline_en: 'Kraken-built OP Stack Superchain L2 tailored for DeFi',
  },
  xlayer: {
    chain_id: 196, stage: 'early_mainnet', group: 'emerging', native_gas: 'OKB',
    rpc_url: 'https://rpc.xlayer.tech', bridge_url: 'https://www.okx.com/xlayer/bridge',
    explorer_url: 'https://www.okx.com/web3/explorer/xlayer', faucet_url: '', website_url: 'https://www.okx.com/xlayer', official_x: 'XLayerOfficial',
    tagline_zh: 'OKX 打造的 ZK L2 网络，无缝衔接交易所流量与链上应用', tagline_en: 'OKX ZK L2 network bridging exchange liquidity with on-chain apps',
  },
  ton: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'TON',
    rpc_url: '', bridge_url: 'https://bridge.ton.org', explorer_url: 'https://tonviewer.com', faucet_url: '',
    website_url: 'https://ton.org', official_x: 'ton_blockchain',
    tagline_zh: '背靠 Telegram 超级入口的消费级小程序、支付与 DEX 生态', tagline_en: 'Telegram-integrated consumer mini-app, payments, and DEX network',
  },
  berachain: {
    chain_id: 80094, stage: 'early_mainnet', group: 'emerging', native_gas: 'BERA',
    rpc_url: 'https://rpc.berachain.com', bridge_url: 'https://bridge.berachain.com',
    explorer_url: 'https://berascan.com', faucet_url: '', website_url: 'https://www.berachain.com', official_x: 'berachain',
    tagline_zh: '流动性证明（PoL）共识 EVM L1，围绕原生流动性飞轮构建', tagline_en: 'Proof-of-Liquidity EVM L1 designed around native liquidity flywheels',
  },
  optimism: {
    chain_id: 10, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://mainnet.optimism.io', bridge_url: 'https://app.optimism.io/bridge',
    explorer_url: 'https://optimistic.etherscan.io', faucet_url: '', website_url: 'https://www.optimism.io', official_x: 'Optimism',
    tagline_zh: 'OP Stack Superchain 核心主网，DeFi 与公共物品治理枢纽', tagline_en: 'Core OP Stack Superchain mainnet for DeFi and public goods',
  },
  avalanche: {
    chain_id: 43114, stage: 'mainnet', group: 'major', native_gas: 'AVAX',
    rpc_url: 'https://api.avax.network/ext/bc/C/rpc', bridge_url: 'https://core.app/bridge',
    explorer_url: 'https://snowtrace.io', faucet_url: '', website_url: 'https://www.avax.network', official_x: 'avax',
    tagline_zh: '子网架构高性能 L1，覆盖机构 RWA、链游与 DeFi 生态', tagline_en: 'Subnet-powered L1 spanning institutional RWA, gaming, and DeFi',
  },
  polygon: {
    chain_id: 137, stage: 'mainnet', group: 'major', native_gas: 'POL',
    rpc_url: 'https://polygon-rpc.com', bridge_url: 'https://portal.polygon.technology/bridge',
    explorer_url: 'https://polygonscan.com', faucet_url: '', website_url: 'https://polygon.technology', official_x: '0xPolygon',
    tagline_zh: '成熟低费率 EVM 生态，预测市场、支付与稳定币应用领先', tagline_en: 'Established low-fee EVM network leading in prediction markets and payments',
  },
  sonic: {
    chain_id: 146, stage: 'early_mainnet', group: 'emerging', native_gas: 'S',
    rpc_url: 'https://rpc.soniclabs.com', bridge_url: 'https://gateway.soniclabs.com',
    explorer_url: 'https://sonicscan.org', faucet_url: '', website_url: 'https://www.soniclabs.com', official_x: 'SonicLabs',
    tagline_zh: '亚秒级确认的高速 EVM L1，主打开发者手续费分成激励', tagline_en: 'Sub-second EVM L1 featuring fee monetization for DeFi builders',
  },
  abstract: {
    chain_id: 2741, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://api.mainnet.abs.xyz', bridge_url: 'https://portal.abs.xyz/bridge',
    explorer_url: 'https://abscan.org', faucet_url: '', website_url: 'https://www.abs.xyz', official_x: 'AbstractChain',
    tagline_zh: 'Igloo / Pudgy 团队打造的消费级链上娱乐与直播 ZK L2', tagline_en: 'Consumer crypto, streaming, and gaming ZK L2 by Igloo / Pudgy Penguins',
  },
  linea: {
    chain_id: 59144, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://rpc.linea.build', bridge_url: 'https://bridge.linea.build',
    explorer_url: 'https://lineascan.build', faucet_url: '', website_url: 'https://linea.build', official_x: 'LineaBuild',
    tagline_zh: 'Consensys 打造的以太坊等效 zkEVM L2，原生集成 MetaMask', tagline_en: 'Consensys Ethereum-equivalent zkEVM L2 integrated with MetaMask',
  },
  aptos: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'APT',
    rpc_url: 'https://fullnode.mainnet.aptoslabs.com/v1', bridge_url: 'https://theaptosbridge.com',
    explorer_url: 'https://explorer.aptoslabs.com', faucet_url: '', website_url: 'https://aptosfoundation.org', official_x: 'Aptos',
    tagline_zh: 'Move 语言高性能并行 L1，原生永续订单簿与机构 RWA 活跃', tagline_en: 'High-throughput Move L1 powering native CLOB perps and institutional RWA',
  },
  movement: {
    chain_id: 3073, stage: 'early_mainnet', group: 'emerging', native_gas: 'MOVE',
    rpc_url: 'https://mainnet.movementnetwork.xyz/v1', bridge_url: 'https://bridge.movementnetwork.xyz',
    explorer_url: 'https://explorer.movementnetwork.xyz', faucet_url: '', website_url: 'https://movementnetwork.xyz', official_x: 'movementlabsxyz',
    tagline_zh: '以太坊结算的 MoveVM 模块化 L2，聚焦跨生态 DeFi 与社区激励', tagline_en: 'Ethereum-settled MoveVM modular L2 for cross-ecosystem DeFi',
  },
  megaeth: {
    chain_id: 4326, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://mainnet.megaeth.com/rpc', bridge_url: 'https://bridge.megaeth.com',
    explorer_url: 'https://megaexplorer.xyz', faucet_url: 'https://testnet.megaeth.com', website_url: 'https://megaeth.com', official_x: 'megaeth_labs',
    tagline_zh: '毫秒级实时区块链以太坊 L2，主打高频交易、全链游与实时应用', tagline_en: 'Real-time sub-millisecond Ethereum L2 for high-frequency trading and apps',
  },
  aztec: {
    chain_id: null, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: '', bridge_url: '', explorer_url: 'https://aztecscan.xyz', faucet_url: '',
    website_url: 'https://aztec.network', official_x: 'aztecnetwork',
    tagline_zh: '以太坊原生可编程隐私 ZK Layer 2，主网已上线并基于 Noir 打造隐私状态应用', tagline_en: 'Programmable privacy ZK Layer 2 live on Ethereum powered by Noir',
  },
  arc: {
    chain_id: null, stage: 'early_mainnet', group: 'emerging', native_gas: 'USDC',
    rpc_url: '', bridge_url: '', explorer_url: '', faucet_url: '',
    website_url: 'https://arc.io', official_x: 'arc',
    tagline_zh: 'Circle 推出的稳定币原生结算层 L1 公链，主网已上线并以 USDC 作为原生 Gas', tagline_en: 'Circle stablecoin-native L1 live on mainnet with USDC as native gas',
  },
  zksync: {
    chain_id: 324, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://mainnet.era.zksync.io', bridge_url: 'https://portal.zksync.io/bridge',
    explorer_url: 'https://explorer.zksync.io', faucet_url: '', website_url: 'https://zksync.io', official_x: 'zksync',
    tagline_zh: 'Matter Labs 打造的 ZK Stack 弹性链生态，原生支持账户抽象', tagline_en: 'ZK Stack Elastic Chain network with native account abstraction',
  },
  scroll: {
    chain_id: 534352, stage: 'mainnet', group: 'major', native_gas: 'ETH',
    rpc_url: 'https://rpc.scroll.io', bridge_url: 'https://scroll.io/bridge',
    explorer_url: 'https://scrollscan.com', faucet_url: '', website_url: 'https://scroll.io', official_x: 'Scroll_ZKP',
    tagline_zh: '字节码级兼容以太坊的原生 zkEVM L2，深耕全球 DeFi 与稳定币', tagline_en: 'Bytecode-equivalent Ethereum zkEVM L2 focused on global DeFi',
  },
  mantle: {
    chain_id: 5000, stage: 'mainnet', group: 'major', native_gas: 'MNT',
    rpc_url: 'https://rpc.mantle.xyz', bridge_url: 'https://app.mantle.xyz/bridge',
    explorer_url: 'https://mantlescan.xyz', faucet_url: '', website_url: 'https://www.mantle.xyz', official_x: 'Mantle_Official',
    tagline_zh: '模块化以太坊 L2 与国库收益生态，深度联动交易所与 mETH/FBTC', tagline_en: 'Modular Ethereum L2 with deep treasury yield and mETH/FBTC liquidity',
  },
  sei: {
    chain_id: 1329, stage: 'mainnet', group: 'major', native_gas: 'SEI',
    rpc_url: 'https://evm-rpc.sei-apis.com', bridge_url: 'https://app.sei.io/bridge',
    explorer_url: 'https://seitrace.com', faucet_url: '', website_url: 'https://www.sei.io', official_x: 'SeiNetwork',
    tagline_zh: '并行化高速 EVM L1，面向链上高频 DEX、游戏与消费级应用', tagline_en: 'Parallelized high-speed EVM L1 built for trading and consumer apps',
  },
  unichain: {
    chain_id: 130, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://mainnet.unichain.org', bridge_url: 'https://app.uniswap.org',
    explorer_url: 'https://uniscan.xyz', faucet_url: '', website_url: 'https://www.unichain.org', official_x: 'unichain',
    tagline_zh: 'Uniswap 推出的 DeFi 专用 Superchain L2，主打极速出块与跨链流动性', tagline_en: 'DeFi-native Superchain L2 by Uniswap for fast blocks and deep liquidity',
  },
  soneium: {
    chain_id: 1868, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: 'https://rpc.soneium.org', bridge_url: 'https://bridge.soneium.org',
    explorer_url: 'https://soneium.blockscout.com', faucet_url: '', website_url: 'https://soneium.org', official_x: 'soneium',
    tagline_zh: 'Sony Block Solutions Labs 推出的 OP Stack L2，聚焦泛娱乐与创作者生态', tagline_en: 'OP Stack L2 by Sony Block Solutions Labs for entertainment and creators',
  },
  cardano: {
    chain_id: null, stage: 'mainnet', group: 'major', native_gas: 'ADA',
    rpc_url: '', bridge_url: '', explorer_url: 'https://cardanoscan.io', faucet_url: '',
    website_url: 'https://cardano.org', official_x: 'Cardano',
    tagline_zh: '基于 eUTXO 与形式化验证的成熟 L1，覆盖质押、原生 DEX 与治理', tagline_en: 'Peer-reviewed eUTXO L1 spanning liquid staking, DEXs, and governance',
  },
  plasma: {
    chain_id: 9745, stage: 'early_mainnet', group: 'emerging', native_gas: 'XPL',
    rpc_url: 'https://rpc.plasma.to', bridge_url: '', explorer_url: 'https://plasmascan.to', faucet_url: '',
    website_url: 'https://www.plasma.to', official_x: 'PlasmaFDN',
    tagline_zh: '零手续费 USDT 结算导向高性能公链，主打稳定币支付与链上生息', tagline_en: 'Zero-fee USDT settlement L1 focused on global stablecoin rails and yield',
  },
  lighter: {
    chain_id: null, stage: 'early_mainnet', group: 'emerging', native_gas: 'ETH',
    rpc_url: '', bridge_url: '', explorer_url: '', faucet_url: '',
    website_url: 'https://lighter.xyz', official_x: 'Lighter_xyz',
    tagline_zh: '基于以太坊的可验证零知识永续合约 Rollup，主网与移动端已全面运营', tagline_en: 'Verifiable ZK Rollup orderbook exchange live on Ethereum mainnet',
  },
});

const EMERGING_FALLBACK_SLUGS = new Set([
  'robinhood', 'hyperevm', 'monad', 'zero', 'giwa', 'elysium', 'canton',
  'ink', 'xlayer', 'berachain', 'sonic', 'abstract', 'megaeth', 'aztec',
  'movement', 'rise', 'arc', 'unichain', 'soneium', 'plasma', 'lighter', 'deai-chains',
]);

function firstStr(val: unknown): string {
  if (typeof val === 'string' && val.trim()) return val.trim();
  if (Array.isArray(val)) {
    const hit = val.find((x) => typeof x === 'string' && x.trim());
    if (typeof hit === 'string') return hit.trim();
  }
  return '';
}

export function resolveChainPassport(
  slug: string,
  opts: { chainId?: number | null; officialAnchors?: Record<string, unknown> | null } = {},
): ChainPassport {
  const key = String(slug || '').trim().toLowerCase();
  const seed = CHAIN_PASSPORTS[key];
  const a = opts.officialAnchors ?? {};
  const isEmerging = seed ? seed.group === 'emerging' : EMERGING_FALLBACK_SLUGS.has(key);
  const rawX = firstStr(a.officialXHandle) || seed?.official_x || '';
  return {
    slug: key,
    chain_id: opts.chainId ?? seed?.chain_id ?? null,
    stage: seed?.stage ?? (isEmerging ? 'early_mainnet' : 'mainnet'),
    group: isEmerging ? 'emerging' : 'major',
    native_gas: firstStr(a.nativeGasSymbol) || seed?.native_gas || 'ETH',
    rpc_url: firstStr(a.officialRpcUrls) || firstStr(a.rpcUrl) || seed?.rpc_url || '',
    bridge_url: firstStr(a.canonicalBridgeUrl) || firstStr(a.bridgeUrl) || seed?.bridge_url || '',
    explorer_url: firstStr(a.explorerUrls) || firstStr(a.explorerUrl) || seed?.explorer_url || '',
    faucet_url: firstStr(a.faucetUrl) || seed?.faucet_url || '',
    website_url: firstStr(a.officialSiteUrl) || firstStr(a.websiteUrl) || seed?.website_url || '',
    official_x: rawX.replace(/^@+/, ''),
    tagline_zh: seed?.tagline_zh ?? '',
    tagline_en: seed?.tagline_en ?? '',
  };
}
