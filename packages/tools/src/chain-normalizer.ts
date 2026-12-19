/**
 * Canonical Chain Normalizer SSOT (`chain-normalizer.ts`, <220 lines).
 * Constitution v1.0 Pod 3 single source of truth for chain slug/label canonicalization
 * and deterministic chain inference from project text/handles/bios/tweets.
 */

export interface CanonicalChainResult {
  chainSlug: string;
  chainLabel: string;
}

const PLACEHOLDER_SLUGS = new Set([
  '', 'unannounced', 'unknown', 'unknown_chain', 'tba', 'tbd', 'pending', '待公布', '暂未公布', '未公布', '待定', '未知',
]);

function buildChainMap(): Readonly<Record<string, { slug: string; label: string }>> {
  const m: Record<string, { slug: string; label: string }> = {};
  const add = (slug: string, label: string, aliases: string[] = []) => {
    for (const k of [slug, label.toLowerCase(), ...aliases]) m[k] = { slug, label };
  };
  add('chain_agnostic', '通用 / 链无关', ['chain-agnostic', 'offchain', 'off-chain', '通用', '链无关']);
  add('agnostic', '通用 / 链无关');
  add('multichain', '多链', ['multi-chain', 'multi_chain', 'omnichain']);
  add('multi', '多链');
  add('self_l1', '自研 L1', ['self-l1', 'self l1', '自研 l1', '自研layer1', '自研 layer 1', '独立 layer 1', '独立 l1', 'own l1']);
  add('unannounced', '待公布', ['unknown', 'unknown_chain', 'tba', 'tbd', '暂未公布', '未公布', '待定', '未知']);
  add('bsc', 'BSC', ['bnb', 'bnb chain', 'bnb smart chain', 'binance', 'binance smart chain']);
  add('ethereum', 'Ethereum', ['eth']);
  add('solana', 'Solana', ['sol']);
  add('base', 'Base');
  add('arbitrum', 'Arbitrum', ['arb', 'arbitrum one']);
  add('optimism', 'Optimism', ['op', 'op mainnet']);
  add('bitcoin', 'Bitcoin', ['btc', 'btc_rgb', 'bitcoin_eco', 'rgb', 'alkanes', 'ordinals', 'runes', 'crc20', 'crc-20', 'citrea', 'fractal', 'babylon', 'lightning', 'spark']);
  add('sui', 'Sui');
  add('monad', 'Monad');
  add('megaeth', 'MegaETH', ['mega eth']);
  add('hyperevm', 'HyperEVM', ['hyper evm', 'hyperliquid', 'hyperliquid l1']);
  add('abstract', 'Abstract');
  add('berachain', 'Berachain', ['bera']);
  add('aptos', 'Aptos');
  add('ton', 'TON', ['the open network']);
  add('polygon', 'Polygon', ['matic']);
  add('avalanche', 'Avalanche', ['avax']);
  add('cosmos', 'Cosmos');
  add('near', 'NEAR');
  add('starknet', 'Starknet');
  add('zksync', 'zkSync', ['zksync era']);
  add('linea', 'Linea');
  add('scroll', 'Scroll');
  add('mantle', 'Mantle');
  add('sonic', 'Sonic');
  add('sei', 'Sei');
  add('injective', 'Injective');
  add('movement', 'Movement');
  add('canton', 'Canton', ['canton network']);
  add('ink', 'Ink', ['inkonchain']);
  add('aztec', 'Aztec');
  add('zero', 'Zero', ['zero network', 'zero chain', 'zero链']);
  add('giwa', 'GIWA');
  add('elysium', 'Elysium');
  add('robinhood', 'Robinhood', ['robinhood chain']);
  add('pearl', 'Pearl', ['pearl chain', 'pearl链', 'prc-20', 'prc20']);
  add('xlayer', 'X Layer', ['x layer']);
  return m;
}

export const CHAIN_CANONICAL_MAP = buildChainMap();

const ZERO_NEGATION_RE =
  /(?:\b(?:not\s+(?:on|built\s+on|deployed\s+on)|no\s+longer\s+on)\s+zero(?:\s+(?:network|chain))?\b|并非\s*zero\s*链|不是\s*zero\s*链|非\s*zero\s*链)/i;

const SELF_L1_RE =
  /(?:自研\s*(?:layer\s*1|l1|公链|主链|底层链)|独立\s*(?:layer\s*1|l1|公链|主链)|自有\s*(?:layer\s*1|l1|公链)|\b(?:own\s+(?:layer\s*1|l1)|sovereign\s+(?:layer\s*1|l1)|custom\s+(?:layer\s*1|l1)|proprietary\s+(?:layer\s*1|l1)|dedicated\s+l1|txflow)\b)/i;

const MULTI_CHAIN_RE =
  /(?:多链|全链|跨链(?:协议|生态|部署|支持|流动性|桥)|\b(?:multi-?chain|omni-?chain|layerzero|cross-?chain\s+(?:protocol|dex|bridge|liquidity|ecosystem|yield))\b)/i;

const AGNOSTIC_RE =
  /(?:链无关|通用\s*\/\s*链无关|不限链|无特定公链|中心化交易所|独立\s*AI\s*(?:应用|助手|工具|平台|代理)|链下\s*(?:AI|工具|平台|应用)|\b(?:chain[- ]?agnostic|off-?chain\s+(?:ai|agent|app|platform|service|tool)|centralized\s+exchange|cex\s+(?:trading|app|platform|exchange)|standalone\s+ai\s+(?:app|agent|platform))\b)/i;

/**
 * Ordered concrete-chain matchers (emerging / L2 / appchains before parent L1s so
 * e.g. "Base (Ethereum L2)", "Ink (OP Stack)", "Zero Network (ZKsync)", "Robinhood (Arbitrum Orbit)"
 * resolve to their specific chain rather than the settlement layer).
 */
const CONCRETE_CHAIN_RULES: ReadonlyArray<{ slug: string; label: string; re: RegExp }> = [
  { slug: 'hyperevm', label: 'HyperEVM', re: /\b(?:hyperevm|hyper\s*evm|hyperliquid(?:\s*(?:l1|evm))?|hlp\s+vault)\b|hyperliquid\s*(?:链|生态)/i },
  { slug: 'megaeth', label: 'MegaETH', re: /\b(?:megaeth|mega\s*eth)\b/i },
  { slug: 'monad', label: 'Monad', re: /\bmonad\b|monad\s*(?:链|生态|测试网|主网)/i },
  { slug: 'berachain', label: 'Berachain', re: /\b(?:berachain|bera\s*chain)\b|熊链/i },
  { slug: 'giwa', label: 'GIWA', re: /\b(?:giwa|gama_giwa)\b|giwa\s*(?:链|生态|网络|公链)/i },
  { slug: 'pearl', label: 'Pearl', re: /pearl\s*(?:链|生态|网络)|\b(?:pearl\s+(?:chain|network|l1|l2|ecosystem)|prc-?20|pearlydotfun)\b/i },
  { slug: 'zero', label: 'Zero', re: /zero\s*(?:链|生态)|基于\s*layerzero\s*的\s*(?:新)?(?:发射台|打新|链游|nft|协议|应用)|\b(?:zero\s+(?:network|chain|l1|l2|nft|ecosystem|mainnet|testnet)|(?:on|built\s+on|launching\s+on|deployed\s+on)\s+zero|t0dotfun|t0\.fun|0padfun|0pad\.fun|addictedfamily_|0xzer0_0|zeronetwork)\b/i },
  { slug: 'elysium', label: 'Elysium', re: /\belysium\b(?:\s*(?:chain|network|l1|l2|ecosystem|testnet|mainnet))?|elysium\s*(?:链|生态)/i },
  { slug: 'robinhood', label: 'Robinhood', re: /\brobinhood\s+(?:chain|network|l2|rollup|testnet|mainnet|ecosystem)\b|robinhood\s*(?:链|公链|生态|测试网|主网)/i },
  { slug: 'canton', label: 'Canton', re: /\b(?:canton\s+(?:network|chain|ledger|ecosystem|mainnet|testnet)|cantonnetwork)\b|canton\s*(?:链|网络|生态)/i },
  { slug: 'ink', label: 'Ink', re: /\b(?:ink\s+(?:chain|network|l2|rollup|mainnet|testnet|ecosystem|by\s+kraken)|kraken(?:'s)?\s+ink|inkonchain)\b|ink\s*(?:链|公链|生态|测试网|主网)/i },
  { slug: 'sonic', label: 'Sonic', re: /\b(?:sonic\s+(?:chain|network|l1|svm|evm|mainnet|testnet|ecosystem|labs)|soniclabs)\b|sonic\s*(?:链|公链|生态|主网|测试网)/i },
  { slug: 'movement', label: 'Movement', re: /\b(?:movement\s+(?:network|labs|chain|l1|l2|mainnet|testnet|ecosystem)|movementlabsxyz)\b|movement\s*(?:链|生态|网络|测试网|主网)/i },
  { slug: 'abstract', label: 'Abstract', re: /\b(?:abstract\s+(?:chain|network|l2|mainnet|testnet|ecosystem)|abs\.xyz)\b|abstract\s*(?:链|生态)/i },
  { slug: 'xlayer', label: 'X Layer', re: /\b(?:x\s*layer|xlayer)\b|x\s*layer\s*(?:链|生态)/i },
  { slug: 'aztec', label: 'Aztec', re: /\b(?:aztec\s+(?:network|chain|l2|rollup|testnet|mainnet|ecosystem))\b|aztec\s*(?:链|生态)/i },
  { slug: 'sui', label: 'Sui', re: /\b(?:sui\s+(?:network|chain|blockchain|ecosystem|mainnet|testnet|move)|(?:on|built\s+on)\s+sui|mysten\s+labs)\b|sui\s*(?:链|生态|网络|公链)/i },
  { slug: 'aptos', label: 'Aptos', re: /\baptos\b|aptos\s*(?:链|生态)/i },
  { slug: 'solana', label: 'Solana', re: /\b(?:solana|sol\s+(?:chain|network|ecosystem|mainnet|devnet)|spl\s+token|pump\.fun|raydium|jito)\b|solana\s*(?:链|生态)|索拉纳/i },
  { slug: 'base', label: 'Base', re: /\b(?:base\s+(?:chain|network|l2|rollup|mainnet|sepolia|testnet|ecosystem|app)|(?:on|built\s+on|launching\s+on|deployed\s+on|live\s+on)\s+base|coinbase(?:'s)?\s+base|@base\b|base\.org)\b|base\s*(?:链|生态|公链|主网|测试网)/i },
  { slug: 'arbitrum', label: 'Arbitrum', re: /\barbitrum\b|arbitrum\s*(?:链|生态)/i },
  { slug: 'optimism', label: 'Optimism', re: /\b(?:optimism|op\s+(?:mainnet|stack|superchain))\b|optimism\s*(?:链|生态)/i },
  { slug: 'starknet', label: 'Starknet', re: /\bstarknet\b/i },
  { slug: 'zksync', label: 'zkSync', re: /\bzksync(?:\s+era)?\b/i },
  { slug: 'linea', label: 'Linea', re: /\blinea\s*(?:chain|network|mainnet|testnet|l2|ecosystem)?\b|linea\s*(?:链|生态)/i },
  { slug: 'scroll', label: 'Scroll', re: /\bscroll\s+(?:chain|network|mainnet|testnet|l2|zkevm|ecosystem)\b|scroll\s*(?:链|生态)/i },
  { slug: 'mantle', label: 'Mantle', re: /\bmantle\s+(?:network|chain|l2|mainnet|testnet|ecosystem)\b|mantle\s*(?:链|生态)/i },
  { slug: 'bsc', label: 'BSC', re: /\b(?:bnb\s*(?:smart\s*)?chain|bsc(?:\s*(?:chain|network|mainnet|testnet|ecosystem))?|(?:on|built\s+on)\s+bsc|bep-?20|four\.meme|pancakeswap)\b|币安链|bsc\s*(?:链|生态)/i },
  { slug: 'polygon', label: 'Polygon', re: /\bpolygon(?:\s+(?:pos|zkevm|chain|network|mainnet|ecosystem))?\b/i },
  { slug: 'avalanche', label: 'Avalanche', re: /\b(?:avalanche|avax\s+(?:c-?chain|subnet|ecosystem))\b/i },
  { slug: 'sei', label: 'Sei', re: /\bsei\s+(?:network|chain|v2|evm|mainnet|testnet|ecosystem)\b|sei\s*(?:链|生态)/i },
  { slug: 'injective', label: 'Injective', re: /\binjective\b/i },
  { slug: 'cosmos', label: 'Cosmos', re: /\bcosmos\s+(?:hub|sdk|ibc|ecosystem|chain)\b/i },
  { slug: 'near', label: 'NEAR', re: /\b(?:near\s+(?:protocol|chain|network|ecosystem|mainnet|testnet|intents)|(?:on|built\s+on|launching\s+on)\s+near)\b|near\s*(?:链|生态|公链|主网|测试网)/i },
  { slug: 'ton', label: 'TON', re: /\b(?:ton\s+(?:blockchain|chain|network|ecosystem|mainnet|testnet)|the\s+open\s+network|toncoin|(?:on|built\s+on)\s+ton)\b|ton\s*(?:链|生态|公链)/i },
  { slug: 'bitcoin', label: 'Bitcoin', re: /\b(?:bitcoin(?:\s+(?:l1|l2|network|ecosystem|mainnet|defi|btcfi))?|btcfi|brc-?20|crc-?20|runes(?:\s+protocol)?|ordinals|alkanes?|rgb(?:\s+(?:protocol|uda|asset|nft|wallet|dex|market|stone))?|citrea|fractal\s+bitcoin|babylon\s+(?:btc|bitcoin|vault|tbv)|bitvm|lightning\s+network|taproot\s+assets?|bitmap|satsea|bitmask|unisat|precop)\b|比特币(?:生态|二层|原生|l1|l2|链)?|铭文|符文|闪电网络/i },
  { slug: 'ethereum', label: 'Ethereum', re: /\b(?:ethereum|eth\s+mainnet|erc-?20|erc-?721|erc-?8004)\b|以太坊(?:主网|链|生态)?/i },
];

export function sanitizeProjectChainLabel(
  chainLabel: string,
  chainSlug = ''
): { chain_slug: string; chain_label: string } {
  const strippedLabel = String(chainLabel || '')
    .replace(/\s*(?:\([^)]*\)|（[^）]*）)\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const rawSlug = String(chainSlug || '').trim().toLowerCase();
  const isLabelPlaceholder = PLACEHOLDER_SLUGS.has(strippedLabel.toLowerCase());
  const bySlug = CHAIN_CANONICAL_MAP[rawSlug];
  if (bySlug && !PLACEHOLDER_SLUGS.has(bySlug.slug) && isLabelPlaceholder) {
    return { chain_slug: bySlug.slug, chain_label: bySlug.label };
  }
  const byLabel = CHAIN_CANONICAL_MAP[strippedLabel.toLowerCase()];
  if (bySlug && byLabel && bySlug.label === byLabel.label) {
    return { chain_slug: bySlug.slug, chain_label: bySlug.label };
  }
  if (byLabel) return { chain_slug: byLabel.slug, chain_label: byLabel.label };
  if (bySlug) return { chain_slug: bySlug.slug, chain_label: (isLabelPlaceholder ? '' : strippedLabel) || bySlug.label };
  return { chain_slug: rawSlug, chain_label: strippedLabel };
}

function normalizeExplicitCurrent(currentSlug?: string, currentLabel?: string): CanonicalChainResult | null {
  const slug = String(currentSlug || '').trim().toLowerCase();
  const label = String(currentLabel || '').trim();
  if (PLACEHOLDER_SLUGS.has(slug) && PLACEHOLDER_SLUGS.has(label.toLowerCase())) return null;
  const sanitized = sanitizeProjectChainLabel(label, slug);
  if (!sanitized.chain_slug || PLACEHOLDER_SLUGS.has(sanitized.chain_slug)) return null;
  if (sanitized.chain_slug === 'chain_agnostic') return { chainSlug: 'agnostic', chainLabel: '通用 / 链无关' };
  if (sanitized.chain_slug === 'multichain') return { chainSlug: 'multi', chainLabel: '多链' };
  return { chainSlug: sanitized.chain_slug, chainLabel: sanitized.chain_label };
}

/**
 * Deterministically infer the canonical chain slug & display label from raw text
 * (handle, display name, bio, tweets, summary, website metadata).
 * Returns `null` when no concrete chain (and no non-placeholder current chain) can be inferred.
 */
export function inferCanonicalChainFromText(
  rawText: string,
  currentSlug?: string,
  currentLabel?: string
): CanonicalChainResult | null {
  const text = String(rawText || '').trim();
  if (text) {
    if (SELF_L1_RE.test(text)) {
      return { chainSlug: 'self_l1', chainLabel: '自研 L1' };
    }

    const skipZero = ZERO_NEGATION_RE.test(text);
    const matches: CanonicalChainResult[] = [];
    for (const rule of CONCRETE_CHAIN_RULES) {
      if (rule.slug === 'zero' && skipZero) continue;
      if (rule.re.test(text)) {
        matches.push({ chainSlug: rule.slug, chainLabel: rule.label });
      }
    }

    const hasMulti = MULTI_CHAIN_RE.test(text);
    if (hasMulti && (matches.length === 0 || matches.length >= 2)) {
      return { chainSlug: 'multi', chainLabel: '多链' };
    }
    if (matches.length > 0) {
      return matches[0]!;
    }
    if (AGNOSTIC_RE.test(text)) {
      return { chainSlug: 'agnostic', chainLabel: '通用 / 链无关' };
    }
  }

  return normalizeExplicitCurrent(currentSlug, currentLabel);
}

/**
 * Multi-text convenience helper for batch/dossier chain resolution: joins non-empty
 * text clues (handle, bio, one-liner, tweets, docs) and resolves the canonical chain,
 * returning `null` when no clear chain or off-chain/agnostic cue exists.
 */
export function inferCanonicalChainFromTexts(
  texts: ReadonlyArray<string | null | undefined>,
  currentSlug?: string,
  currentLabel?: string
): CanonicalChainResult | null {
  const joined = (Array.isArray(texts) ? texts : [])
    .map((t) => String(t ?? '').trim())
    .filter(Boolean)
    .join('\n');
  return inferCanonicalChainFromText(joined, currentSlug, currentLabel);
}
