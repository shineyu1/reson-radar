/**
 * Initial 3-chain starter rosters (Zero [hot], Robinhood [warm], Elysium [cold])
 * seeded into the dynamic `chain_rosters` table.
 * ZERO hardcoded 3-chain cap: additional chains are added dynamically to `chain_rosters`.
 */

import type { UpsertChainRosterInput } from '../src/chain-roster-repo.js';

export interface PackSeedEntry {
  handle: string;
  pod_id?: string;
  pod_group?: string;
  ecosystem_slug?: string;
}

export function buildInitialChainRosters(
  packSeeds: PackSeedEntry[],
  tgChannels: Array<{ channel_handle: string; public_url: string; ecosystem_coverage?: string[] }>,
  nowIso: string,
): UpsertChainRosterInput[] {
  const handlesByPod = (podId: string, group: string): string[] =>
    packSeeds
      .filter((s) => s.pod_id === podId && s.pod_group === group)
      .map((s) => s.handle.replace(/^@+/, '').toLowerCase());

  const tgByKeyword = (keywords: string[]) =>
    tgChannels
      .filter((c) =>
        (c.ecosystem_coverage || []).some((e) =>
          keywords.some((kw) => e.toLowerCase().includes(kw)),
        ),
      )
      .map((c) => ({ type: 'tg_public', handle: c.channel_handle, url: c.public_url }));

  return [
    {
      slug: 'zero',
      displayName: 'Zero (LayerZero)',
      displayNameZh: 'Zero 生态战区（热门）',
      chainId: null,
      heatTier: 'hot',
      patrolIntervalHours: 6,
      status: 'active',
      skillFilePath: 'chains/zero.md',
      l1OfficialHandles: ['layerzero_core', 'layerzero_labs'],
      l2ProtocolHandles: ['0utdotfun', '000dotfun', '010101fun', '0rigindotfun', '0zero_fun', 'cyra_dex', 'bedrockzero'],
      l3HunterHandles: [],
      officialAnchors: {
        canonicalBridgeUrl: 'https://stargate.finance',
        officialRpcUrls: [],
        explorerUrls: ['https://layerzeroscan.com'],
        nativeGasSymbol: 'ETH',
        officialWrappedAssets: [
          { symbol: 'ZRO', note: 'LayerZero native governance token' },
          { symbol: 'USDC', note: 'Verify canonical OFT/bridged USDC on LayerZeroScan' },
        ],
        officialSiteUrl: 'https://layerzero.network',
        officialXHandle: 'layerzero_core',
      },
      externalFeeds: tgByKeyword(['zero', 'layerzero']),
      nowIso,
    },
    {
      slug: 'robinhood',
      displayName: 'Robinhood Chain',
      displayNameZh: 'Robinhood 生态战区（中温）',
      chainId: 4663,
      heatTier: 'warm',
      patrolIntervalHours: 12,
      status: 'active',
      skillFilePath: 'chains/robinhood.md',
      l1OfficialHandles: ['robinhoodcrypto', 'robinhoodapp'],
      l2ProtocolHandles: handlesByPod('robinhood_chain', 'hubs'),
      l3HunterHandles: handlesByPod('robinhood_chain', 'early_hunters'),
      officialAnchors: {
        canonicalBridgeUrl: 'https://ponsfamily.com',
        officialRpcUrls: [],
        explorerUrls: ['https://robinscanner.com'],
        nativeGasSymbol: 'ETH',
        officialWrappedAssets: [
          { symbol: 'USDG', note: 'Robinhood Chain canonical USD settlement pair' },
          { symbol: 'WETH', note: 'Wrapped ETH pair on Ramses V3 / Arcus' },
        ],
        officialSiteUrl: 'https://robinhood.com/crypto',
        officialXHandle: 'robinhoodcrypto',
      },
      externalFeeds: [
        { type: 'heyresearch_api', url: 'https://heyresearch.xyz/api/this-week', untrusted: true },
        { type: 'robinx_api', url: 'https://robinx.io/callers', untrusted: true },
        ...tgByKeyword(['robinhood']),
      ],
      nowIso,
    },
    {
      slug: 'elysium',
      displayName: 'Elysium (HyperEVM L2)',
      displayNameZh: 'Elysium 垂直生态战区（冷门高赔率）',
      chainId: 99901,
      heatTier: 'cold',
      patrolIntervalHours: 24,
      status: 'active',
      skillFilePath: 'chains/elysium.md',
      l1OfficialHandles: ['enter_elysium', 'kinetiq_xyz', 'hyperfoundation'],
      l2ProtocolHandles: handlesByPod('elysium_hyperevm', 'hubs'),
      l3HunterHandles: handlesByPod('elysium_hyperevm', 'early_hunters'),
      officialAnchors: {
        canonicalBridgeUrl: 'https://boxa.club',
        officialRpcUrls: [],
        explorerUrls: [],
        nativeGasSymbol: 'HYPE',
        officialWrappedAssets: [
          { symbol: 'HYPE', note: 'Native gas token settled to HyperEVM' },
          { symbol: 'kHYPE', note: 'Kinetiq staked HYPE used on AscendLaunch' },
          { symbol: 'USDC', note: 'Verify canonical HyperEVM -> Elysium bridge USDC' },
        ],
        officialSiteUrl: 'https://kalos.fun',
        officialXHandle: 'enter_elysium',
      },
      externalFeeds: tgByKeyword(['elysium', 'hyperevm', 'hyperliquid']),
      nowIso,
    },
  ];
}
