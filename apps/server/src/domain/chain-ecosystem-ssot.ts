/**
 * Canonical Chain & BTC Ecosystem Classification SSOT (`<= 160` lines).
 * - Expands Bitcoin L2 / meta-protocol matchers (`mezo`, `stacks`, `botanix`, `merlin`,
 *   `brc-20`, `src-20`, `arc-20`, `taproot`, `op_net`, `midl`, `rgb++`, `arch_network`, `spark_btc`).
 * - Applies strict BTC-native phrase fallback ONLY when `chain_slug` is ambiguous
 *   (`multichain` / `chain_agnostic` / `unannounced` / empty / unknown), strictly
 *   rejecting bare `BTC` mentions in multi-chain wallets, Perp DEXs, quest apps, or Ethereum Spark.
 */

export interface CanonicalChainInfo {
  slug: string;
  name: string;
}

export interface ChainFacetItem {
  slug: string;
  name: string;
  count: number;
}

export interface ChainFallbackContext {
  sector_narrative?: string | null;
  one_liner_zh?: string | null;
  one_liner_en?: string | null;
}

export interface ProjectChainLike extends ChainFallbackContext {
  chain_slug?: string | null;
  chain_label?: string | null;
}

const BITCOIN_CHAIN_INFO: CanonicalChainInfo = Object.freeze({ slug: 'bitcoin', name: 'Bitcoin' });

const CHAIN_MATCHERS: ReadonlyArray<{ slug: string; name: string; re: RegExp }> = [
  { slug: 'giwa', name: 'GIWA', re: /\bgiwa\b/i },
  { slug: 'canton', name: 'Canton', re: /\bcanton\b/i },
  { slug: 'robinhood', name: 'Robinhood', re: /\brobinhood\b/i },
  { slug: 'elysium', name: 'Elysium', re: /\belysium\b/i },
  { slug: 'zero', name: 'Zero', re: /\b(?:zero\s*chain|zerointerop|layerzero)\b|^zero(?:\b|[\s（(/])/i },
  { slug: 'xlayer', name: 'X Layer', re: /\bx\s*layer\b|\bxlayer\b/i },
  { slug: 'hyperevm', name: 'HyperEVM', re: /\bhyperevm\b|\bhyperliquid\b/i },
  { slug: 'monad', name: 'Monad', re: /\bmonad\b/i },
  { slug: 'bsc', name: 'BSC', re: /\bbsc\b|\bbnb(?:\s*chain)?\b/i },
  { slug: 'solana', name: 'Solana', re: /\bsolana\b|\bsol\b/i },
  { slug: 'base', name: 'Base', re: /\bbase\b/i },
  { slug: 'arbitrum', name: 'Arbitrum', re: /\barbitrum\b|\barb\b/i },
  {
    slug: 'bitcoin',
    name: 'Bitcoin',
    re: /\b(?:bitcoin|btc|btc[\s_-]?rgb|bitcoin[\s_-]?eco|btcfi|rgb|alkanes?|ordinals|runes|brc-?20|crc-?20|src-?20|arc-?20|citrea|fractal|babylon|bitvm2?|lightning|mezo|stacks|botanix|merlin|taproot|op[\s_-]?net|midl|arch[\s_-]?network|spark[\s_-]?btc)\b|\brgb\+\+(?!\w)|比特币/i,
  },
  { slug: 'aptos', name: 'Aptos', re: /\baptos\b/i },
  { slug: 'ink', name: 'Ink', re: /\bink\b/i },
  { slug: 'sui', name: 'Sui', re: /\bsui\b/i },
  { slug: 'berachain', name: 'Berachain', re: /\bberachain\b/i },
  { slug: 'injective', name: 'Injective', re: /\binjective\b/i },
  { slug: 'sei', name: 'Sei', re: /\bsei\b/i },
  { slug: 'megaeth', name: 'MegaETH', re: /\bmegaeth\b/i },
  { slug: 'optimism', name: 'Optimism', re: /\boptimism\b|\bop\s*mainnet\b/i },
  { slug: 'movement', name: 'Movement', re: /\bmovement\b/i },
  { slug: 'polygon', name: 'Polygon', re: /\bpolygon\b/i },
  { slug: 'avalanche', name: 'Avalanche', re: /\bavalanche\b/i },
  { slug: 'cardano', name: 'Cardano', re: /\bcardano\b/i },
  { slug: 'aztec', name: 'Aztec', re: /\baztec\b/i },
  { slug: 'ethereum', name: 'Ethereum', re: /\bethereum\b|\beth\b/i },
  { slug: 'cosmos', name: 'Cosmos', re: /\bcosmos\b|\bibc\b/i },
  { slug: 'near', name: 'NEAR', re: /\bnear(?:\s+protocol|\s+intents)?\b/i },
  { slug: 'ton', name: 'TON', re: /\bton\b|\bthe open network\b/i },
  { slug: 'starknet', name: 'Starknet', re: /\bstarknet\b/i },
  { slug: 'zksync', name: 'zkSync', re: /\bzksync\b/i },
  { slug: 'abstract', name: 'Abstract', re: /\babstract\b/i },
  { slug: 'chain_agnostic', name: '通用 / 链无关', re: /通用|链无关|chain[\s_-]?agnostic|off[\s-]?chain/i },
  { slug: 'multichain', name: '多链', re: /多链|\bmulti[\s_-]?chain\b|\bomnichain\b/i },
];

const UNKNOWN_CHAIN_RE = /^(?:暂未公布.*|未公布.*|待公布.*|未知|tba|tbd|unknown|unknown_chain|unannounced|n\/a|-|—)$/i;
const AMBIGUOUS_FALLBACK_SLUGS = new Set(['multichain', 'multi', 'chain_agnostic', 'agnostic']);

const STRICT_BTC_NATIVE_PHRASE_RE = new RegExp(
  [
    '\\b(?:btcfi|bitcoin_eco|ordinals|runes|alkanes?|(?:brc|crc|src|arc)-?20|taproot\\s+assets?|2-of-2\\s+taproot)\\b',
    '\\bbitcoin[\\s-]*(?:l1|l2|layer[\\s-]*2|native|ecosystem|rgb|nfts?|launchpad|programmability|defi|staking|restaking|rollup|vm|covenants?|network|protocol)\\b',
    '\\bprogrammab(?:ility|le)\\s+(?:on|to|for)\\s+bitcoin\\b|\\bprogrammable\\s+bitcoin\\b',
    '\\bbtc[\\s-]*(?:l1|l2|layer[\\s-]*2|native|ecosystem|rgb|launchpad|staking|restaking|rollup|vm|defi|yield)\\b',
    '\\b(?:fractal\\s+bitcoin|citrea|babylon|bitvm2?|botanix|mezo|merlin\\s+chain|stacks\\s+(?:l2|bitcoin|blockchain|network|ecosystem)|op[\\s_-]?net|arch[\\s_-]?network|goat[\\s_-]?network|spark[\\s_-]?btc|lightning\\s+network)\\b',
    '\\brgb\\+\\+(?!\\w)',
    '\\brgb[\\s_-]*(?:protocol|market(?:place)?|assets?|uda|nfts?|dex|launchpad|wallet|network|ecosystem)\\b',
    '\\brgb\\s*(?:协议|资产|市场|生态|发射台|网络)',
    '比特币\\s*(?:生态|原生|二层|网络|协议|市场|发射台|铭文|符文|质押|再质押|rgb|l1|l2)',
    'btc\\s*(?:生态|原生|二层|网络|协议|市场|发射台|铭文|符文|质押|再质押|rgb)',
    '大饼生态|铭文|符文|闪电网络',
  ].join('|'),
  'i',
);

export function matchesStrictBtcEcosystemText(context?: ChainFallbackContext | null): boolean {
  if (!context) return false;
  const text = [context.sector_narrative, context.one_liner_zh, context.one_liner_en]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(' ');
  if (!text) return false;
  return STRICT_BTC_NATIVE_PHRASE_RE.test(text);
}

function matchCanonicalChainBase(rawSlug?: string | null, rawLabel?: string | null): CanonicalChainInfo | null {
  const slug = String(rawSlug || '').trim().toLowerCase();
  const slugForMatch = slug.replace(/_/g, ' ');
  const label = String(rawLabel || '').trim();
  // Strip parenthetical footnotes like `（测试网在 Base Sepolia）` so testnet/bridge mentions never hijack the primary chain
  const primaryLabel = label.replace(/[（(][^）)]*[）)]/g, '').trim();

  if (primaryLabel) {
    for (const m of CHAIN_MATCHERS) {
      if (m.re.test(primaryLabel)) return { slug: m.slug, name: m.name };
    }
  }
  if (slug === 'zero') return { slug: 'zero', name: 'Zero' };

  for (const m of CHAIN_MATCHERS) {
    if ((slug && (m.re.test(slug) || m.re.test(slugForMatch))) || (label && m.re.test(label))) {
      return { slug: m.slug, name: m.name };
    }
  }
  if (slug && !UNKNOWN_CHAIN_RE.test(slug)) {
    const fallbackName = label && !UNKNOWN_CHAIN_RE.test(label) ? label : slug;
    const titled = /^[a-z0-9-]+$/.test(fallbackName)
      ? fallbackName.replace(/(^|-)([a-z])/g, (_, sep: string, c: string) => `${sep ? ' ' : ''}${c.toUpperCase()}`)
      : fallbackName;
    return { slug, name: titled };
  }
  return null;
}

export function normalizeCanonicalChain(
  rawSlug?: string | null,
  rawLabel?: string | null,
  context?: ChainFallbackContext,
): CanonicalChainInfo | null {
  const base = matchCanonicalChainBase(rawSlug, rawLabel);
  if (base?.slug === 'bitcoin') return base;
  if (context && (base === null || AMBIGUOUS_FALLBACK_SLUGS.has(base.slug))) {
    if (matchesStrictBtcEcosystemText(context)) {
      return { slug: BITCOIN_CHAIN_INFO.slug, name: BITCOIN_CHAIN_INFO.name };
    }
  }
  return base;
}

export function resolveProjectCanonicalChain(project: ProjectChainLike): CanonicalChainInfo | null {
  return normalizeCanonicalChain(project.chain_slug, project.chain_label, {
    sector_narrative: project.sector_narrative,
    one_liner_zh: project.one_liner_zh,
    one_liner_en: project.one_liner_en,
  });
}

const EXPLICIT_MULTI_CHAIN_MATCHERS: ReadonlyArray<{ slug: string; name: string; re: RegExp }> = [
  { slug: 'giwa', name: 'GIWA', re: /\bGIWA\b/i },
  { slug: 'canton', name: 'Canton', re: /\bCanton\b/i },
  { slug: 'robinhood', name: 'Robinhood', re: /\bRobinhood\s*(?:Chain|L2|链|生态)?\b/i },
  { slug: 'elysium', name: 'Elysium', re: /\bElysium\b/i },
  { slug: 'zero', name: 'Zero', re: /\bZero\s*(?:Chain|L2|Network|Mainnet|主网|链|生态)\b|Zero\s*(?:主网|链|生态)/i },
  { slug: 'xlayer', name: 'X Layer', re: /\bX\s*Layer\b|\bXLayer\b/i },
  { slug: 'hyperevm', name: 'HyperEVM', re: /\bHyperEVM\b|\bHyperliquid\b/i },
  { slug: 'monad', name: 'Monad', re: /\bMonad\b/i },
  { slug: 'bsc', name: 'BSC', re: /\bBSC\b|\bBNB\s*Chain\b/i },
  { slug: 'solana', name: 'Solana', re: /\bSolana\b/i },
  { slug: 'base', name: 'Base', re: /(?:在|部署于|覆盖|支持|上|on)\s*Base\b|\bBase\s*(?:主网|测试网|Sepolia|链|生态|Chain|L2|Mainnet)\b|\bBase\b(?=\s*(?:打包|、|\/|和|与|及|&))/i },
  { slug: 'arbitrum', name: 'Arbitrum', re: /\bArbitrum\b/i },
  { slug: 'aptos', name: 'Aptos', re: /\bAptos\b/i },
  { slug: 'ink', name: 'Ink', re: /\bInk\s*(?:L2|Chain|链|主网|生态)\b|\bon\s+Ink\b/i },
  { slug: 'sui', name: 'Sui', re: /\bSui\s*(?:链|主网|生态|Network|Chain|上)\b|(?:在|部署于|on)\s+Sui\b/ },
  { slug: 'berachain', name: 'Berachain', re: /\bBerachain\b/i },
  { slug: 'injective', name: 'Injective', re: /\bInjective\b/i },
  { slug: 'sei', name: 'Sei', re: /\bSei\s*(?:Network|Chain|链|主网|生态)\b/i },
  { slug: 'megaeth', name: 'MegaETH', re: /\bMegaETH\b/i },
  { slug: 'optimism', name: 'Optimism', re: /\bOptimism\b|\bOP\s*Mainnet\b/i },
  { slug: 'movement', name: 'Movement', re: /\bMovement\s*(?:Network|Chain|Labs|链|主网)\b/i },
  { slug: 'polygon', name: 'Polygon', re: /\bPolygon\b/i },
  { slug: 'avalanche', name: 'Avalanche', re: /\bAvalanche\b/i },
  { slug: 'aztec', name: 'Aztec', re: /\bAztec\b/i },
  { slug: 'ethereum', name: 'Ethereum', re: /\bEthereum\b|以太坊/i },
  { slug: 'near', name: 'NEAR', re: /\bNEAR\s*(?:Protocol|Intents|链|主网)\b/i },
  { slug: 'ton', name: 'TON', re: /\bTON\s*(?:链|主网|生态|Blockchain|Network)\b/i },
  { slug: 'starknet', name: 'Starknet', re: /\bStarknet\b/i },
  { slug: 'zksync', name: 'zkSync', re: /\bzkSync\b/i },
  { slug: 'abstract', name: 'Abstract', re: /\bAbstract\s*(?:Chain|L2|链|主网|生态)\b/i },
];

const MULTICHAIN_TAG: CanonicalChainInfo = Object.freeze({ slug: 'multichain', name: '多链' });

/**
 * Multi-Chain Multi-Tag SSOT:
 * - Single chain -> `[chainA]`
 * - 2..4 explicit specific chains (e.g. De-Spell on Base + GIWA) -> `[Base, GIWA, 多链]` (3 filterable tags!)
 * - >=5 specific chains (broad omni-chain infra) -> `[多链]` to prevent noisy tag explosion
 */
export function resolveProjectChainTags(
  project: ProjectChainLike,
  primary?: CanonicalChainInfo | null,
): CanonicalChainInfo[] {
  const base = primary !== undefined ? primary : resolveProjectCanonicalChain(project);
  const specific: CanonicalChainInfo[] = [];
  const seen = new Set<string>();
  const add = (info: CanonicalChainInfo) => {
    if (!info.slug || AMBIGUOUS_FALLBACK_SLUGS.has(info.slug) || seen.has(info.slug)) return;
    seen.add(info.slug);
    specific.push(info);
  };
  if (base && !AMBIGUOUS_FALLBACK_SLUGS.has(base.slug)) add(base);
  const text = [project.chain_label, project.one_liner_zh, project.one_liner_en]
    .map((s) => String(s || '').trim())
    .filter(Boolean)
    .join(' ');
  if (text) {
    if (matchesStrictBtcEcosystemText(project)) add(BITCOIN_CHAIN_INFO);
    for (const m of EXPLICIT_MULTI_CHAIN_MATCHERS) {
      if (m.re.test(text)) add({ slug: m.slug, name: m.name });
    }
  }
  if (specific.length === 1) return [specific[0]!];
  if (specific.length >= 2 && specific.length <= 4) return [...specific, MULTICHAIN_TAG];
  if (specific.length >= 5) return [MULTICHAIN_TAG];
  return base ? [base] : [];
}

export function isBitcoinEcosystemProject(project: ProjectChainLike): boolean {
  return resolveProjectCanonicalChain(project)?.slug === 'bitcoin';
}

export function buildDiscoverChainFacets(
  rows: ReadonlyArray<{ chainInfo: CanonicalChainInfo | null; chainTags?: ReadonlyArray<CanonicalChainInfo> }>,
  opts?: { countOverrides?: Readonly<Record<string, { name: string; count: number }>> },
): ChainFacetItem[] {
  const map = new Map<string, ChainFacetItem>();
  for (const item of rows) {
    const tags = item.chainTags && item.chainTags.length > 0
      ? item.chainTags
      : item.chainInfo && item.chainInfo.slug
        ? [item.chainInfo]
        : [];
    const seen = new Set<string>();
    for (const tag of tags) {
      if (!tag.slug || seen.has(tag.slug)) continue;
      seen.add(tag.slug);
      const prev = map.get(tag.slug);
      if (prev) prev.count += 1;
      else map.set(tag.slug, { slug: tag.slug, name: tag.name, count: 1 });
    }
  }
  if (opts?.countOverrides) {
    for (const [slug, override] of Object.entries(opts.countOverrides)) {
      if (!slug) continue;
      if (override.count > 0) {
        map.set(slug, { slug, name: map.get(slug)?.name || override.name, count: override.count });
      } else {
        map.delete(slug);
      }
    }
  }
  return Array.from(map.values())
    .filter((c) => c.count > 0)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}
