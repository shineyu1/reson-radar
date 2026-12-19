/**
 * Wave 19 Quick Trade Deep-Link Builder (`trade-links.ts`, <120 lines).
 * Builds verified one-click trade links for GMGN, OKX DEX, and fomo with
 * optional referral codes from env. NEVER fabricates contract addresses.
 */

export interface QuickTradeLink {
  id: 'gmgn' | 'okx_dex' | 'fomo';
  label_zh: string;
  label_en: string;
  url: string;
  has_referral: boolean;
}

export interface BuildQuickTradeLinksInput {
  contractAddress?: string | null;
  chainSlug?: string | null;
  cashtag?: string | null;
  env?: Record<string, string | undefined>;
}

const EVM_ADDRESS_RE = /^0x[a-fA-F0-9]{40}$/;
const SOLANA_ADDRESS_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

interface ChainRouteMap {
  gmgn: string;
  okx: string;
}

const CHAIN_MAP: Record<string, ChainRouteMap> = {
  solana: { gmgn: 'sol', okx: 'solana' },
  sol: { gmgn: 'sol', okx: 'solana' },
  bsc: { gmgn: 'bsc', okx: 'bsc' },
  bnb: { gmgn: 'bsc', okx: 'bsc' },
  base: { gmgn: 'base', okx: 'base' },
  ethereum: { gmgn: 'eth', okx: 'ethereum' },
  eth: { gmgn: 'eth', okx: 'ethereum' },
  arbitrum: { gmgn: 'arb', okx: 'arbitrum' },
  arb: { gmgn: 'arb', okx: 'arbitrum' },
  monad: { gmgn: 'monad', okx: 'monad' },
};

export function isValidEvmAddress(address: string): boolean {
  return EVM_ADDRESS_RE.test(address.trim());
}

export function isValidSolanaAddress(address: string): boolean {
  return SOLANA_ADDRESS_RE.test(address.trim());
}

function resolveChainRoute(chainSlug: string | null | undefined, isSolana: boolean): ChainRouteMap {
  const normalized = String(chainSlug || '').trim().toLowerCase();
  if (normalized && CHAIN_MAP[normalized]) return CHAIN_MAP[normalized];
  return isSolana ? { gmgn: 'sol', okx: 'solana' } : { gmgn: 'eth', okx: 'ethereum' };
}

export function buildQuickTradeLinks(input: BuildQuickTradeLinksInput): QuickTradeLink[] {
  const ca = String(input.contractAddress || '').trim();
  const isEvm = isValidEvmAddress(ca);
  const isSolana = !isEvm && isValidSolanaAddress(ca);
  if (!isEvm && !isSolana) return [];

  const route = resolveChainRoute(input.chainSlug, isSolana);
  const env = input.env ?? process.env;
  const gmgnRef = String(env.GMGN_REF_CODE || '').trim();
  const okxRef = String(env.OKX_REF_CODE || '').trim();
  const fomoRef = String(env.FOMO_REF_CODE || '').trim();

  const gmgnTokenPath = gmgnRef ? `${encodeURIComponent(gmgnRef)}_${ca}` : ca;
  const okxQuery = okxRef ? `?ref=${encodeURIComponent(okxRef)}` : '';
  const fomoQuery = fomoRef ? `?ref=${encodeURIComponent(fomoRef)}` : '';

  return [
    {
      id: 'gmgn',
      label_zh: 'GMGN 闪买',
      label_en: 'GMGN Trade',
      url: `https://gmgn.ai/${route.gmgn}/token/${gmgnTokenPath}`,
      has_referral: Boolean(gmgnRef),
    },
    {
      id: 'okx_dex',
      label_zh: 'OKX DEX',
      label_en: 'OKX DEX',
      url: `https://web3.okx.com/token/${route.okx}/${ca}${okxQuery}`,
      has_referral: Boolean(okxRef),
    },
    {
      id: 'fomo',
      label_zh: 'fomo 交易',
      label_en: 'fomo',
      url: `https://fomo.family/token/${ca}${fomoQuery}`,
      has_referral: Boolean(fomoRef),
    },
  ];
}
