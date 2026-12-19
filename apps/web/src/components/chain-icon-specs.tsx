import type { ReactNode } from 'react';

export interface ChainSpec {
  bg: string;
  ring?: string;
  logoUrl?: string;
  render: () => ReactNode;
}

const EXACT_ALIASES: Readonly<Record<string, string>> = {
  eth: 'ethereum',
  sol: 'solana',
  bnb: 'bsc',
  'bnb-chain': 'bsc',
  arb: 'arbitrum',
  op: 'optimism',
  'op-mainnet': 'optimism',
  btc: 'bitcoin',
  avax: 'avalanche',
  matic: 'polygon',
  pol: 'polygon',
  hyper: 'hyperevm',
  hyperliquid: 'hyperevm',
  'robinhood-chain': 'robinhood',
  'x-layer': 'xlayer',
  'x layer': 'xlayer',
  bera: 'berachain',
  'canton-network': 'canton',
  cantonnetwork: 'canton',
  'elysium-kinetiq': 'elysium',
  'ton-blockchain': 'ton',
  'the open network': 'ton',
  xrp: 'xrpl',
};

export function normalizeChainKey(slug?: string | null, name?: string | null): string {
  const raw = String(slug || name || '').trim().toLowerCase();
  if (!raw) return 'unknown';
  if (EXACT_ALIASES[raw]) return EXACT_ALIASES[raw];
  if (CHAIN_SPECS[raw]) return raw;

  if (raw.includes('canton')) return 'canton';
  if (raw.includes('elysium')) return 'elysium';
  if (raw.includes('hyperevm') || raw.includes('hyperliquid')) return 'hyperevm';
  if (raw.includes('robinhood')) return 'robinhood';
  if (raw.includes('xlayer') || raw.includes('x layer') || raw.includes('x-layer')) return 'xlayer';
  if (raw.includes('megaeth')) return 'megaeth';
  if (raw.includes('berachain') || raw.includes('bera')) return 'berachain';
  if (raw.includes('starknet')) return 'starknet';
  if (raw.includes('arbitrum')) return 'arbitrum';
  if (raw.includes('optimism')) return 'optimism';
  if (raw.includes('ethereum')) return 'ethereum';
  if (raw.includes('avalanche')) return 'avalanche';
  if (raw.includes('polygon')) return 'polygon';
  if (raw.includes('solana')) return 'solana';
  if (raw.includes('bitcoin')) return 'bitcoin';
  if (raw.includes('bnb')) return 'bsc';
  if (raw.includes('aptos')) return 'aptos';
  if (raw.includes('monad')) return 'monad';
  if (raw.includes('unichain')) return 'unichain';
  if (raw.includes('soneium')) return 'soneium';
  if (raw.includes('zksync')) return 'zksync';
  if (raw.includes('mantle')) return 'mantle';
  if (raw.includes('lighter')) return 'lighter';
  if (raw.includes('aztec')) return 'aztec';
  if (raw.includes('giwa')) return 'giwa';
  if (raw.includes('zero')) return 'zero';
  if (raw.includes('base')) return 'base';
  if (raw.includes('sui')) return 'sui';
  if (raw.includes('ink')) return 'ink';
  if (raw.includes('near')) return 'near';
  if (raw.includes('sonic')) return 'sonic';
  if (raw.includes('linea')) return 'linea';
  if (raw.includes('scroll')) return 'scroll';
  if (raw.includes('tron')) return 'tron';
  if (raw.includes('abstract')) return 'abstract';
  if (raw.includes('movement')) return 'movement';
  if (raw.includes('injective')) return 'injective';
  if (raw.includes('sei')) return 'sei';
  if (raw.includes('cardano')) return 'cardano';
  if (raw.includes('stellar')) return 'stellar';
  if (raw.includes('xrpl')) return 'xrpl';
  if (raw.includes('bittensor')) return 'bittensor';
  if (raw.includes('cosmos')) return 'cosmos';
  if (raw.includes('rise')) return 'rise';
  if (/\barc\b/.test(raw)) return 'arc';
  if (/\bton\b/.test(raw)) return 'ton';
  return raw;
}

export const CHAIN_SPECS: Record<string, ChainSpec> = {
  ethereum: {
    bg: '#627EEA',
    logoUrl: 'https://pbs.twimg.com/profile_images/1878738447067652096/tXQbWfpf.jpg',
    render: () => <g fill="#FFFFFF"><polygon points="12,4.2 7.4,12 12,14.8 16.6,12" opacity="0.96" /><polygon points="12,15.9 7.4,13.1 12,19.8 16.6,13.1" opacity="0.78" /></g>,
  },
  solana: {
    bg: '#101422', ring: 'rgba(20, 241, 149, 0.35)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2122975201021267968/NEf1JcXR_200x200.jpg',
    render: () => <g><path d="M7.2 8.8h9.2l1.2-1.8H8.4L7.2 8.8z" fill="#14F195" /><path d="M6.4 12.9h9.2l1.2-1.8H7.6l-1.2 1.8z" fill="#4FD1C5" /><path d="M7.2 17h9.2l1.2-1.8H8.4L7.2 17z" fill="#9945FF" /></g>,
  },
  bsc: {
    bg: '#F0B90B',
    logoUrl: 'https://pbs.twimg.com/profile_images/2059175505979416576/zXDKN1CA_200x200.jpg',
    render: () => <g fill="#181A20"><polygon points="12,5.6 14.3,7.9 12,10.2 9.7,7.9" /><polygon points="12,13.8 14.3,16.1 12,18.4 9.7,16.1" /><polygon points="7.9,9.7 10.2,12 7.9,14.3 5.6,12" /><polygon points="16.1,9.7 18.4,12 16.1,14.3 13.8,12" /><polygon points="12,10.3 13.7,12 12,13.7 10.3,12" /></g>,
  },
  base: {
    bg: '#0052FF',
    logoUrl: 'https://pbs.twimg.com/profile_images/2118656474154926080/PJ0X-BZ6_200x200.jpg',
    render: () => <g><circle cx="12" cy="12" r="6.2" fill="none" stroke="#FFFFFF" strokeWidth="2.4" /><rect x="4.5" y="10.8" width="7.8" height="2.4" fill="#0052FF" /><rect x="6" y="11" width="6.2" height="2" rx="1" fill="#FFFFFF" /></g>,
  },
  arbitrum: {
    bg: '#213147', ring: 'rgba(40, 160, 240, 0.45)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1952411676621295616/KUOmiy3l_200x200.jpg',
    render: () => <g><polygon points="12,4.5 18.2,8.1 18.2,15.9 12,19.5 5.8,15.9 5.8,8.1" fill="none" stroke="#96BEDC" strokeWidth="1.2" /><path d="M9.4 16.2L12.6 8.2h1.9l-3.2 8H9.4z" fill="#FFFFFF" /><path d="M12.7 16.2l2.1-5.1 1.5 3.6-.9 1.5h-2.7z" fill="#28A0F0" /></g>,
  },
  optimism: {
    bg: '#FF0420',
    logoUrl: 'https://pbs.twimg.com/profile_images/2003410448197062656/Wb6_emPm_200x200.jpg',
    render: () => <text x="12" y="15.2" textAnchor="middle" fill="#FFFFFF" fontSize="9.2" fontWeight="800" fontFamily="Inter, sans-serif">OP</text>,
  },
  monad: {
    bg: '#836EF9',
    logoUrl: 'https://pbs.twimg.com/profile_images/1967693862559698944/XTfCXXGa_200x200.jpg',
    render: () => <path d="M12 5.4c2.1 0 6.6 4.5 6.6 6.6s-4.5 6.6-6.6 6.6-6.6-4.5-6.6-6.6 4.5-6.6 6.6-6.6zm0 3.2c-1.1 0-3.4 2.3-3.4 3.4s2.3 3.4 3.4 3.4 3.4-2.3 3.4-3.4-2.3-3.4-3.4-3.4z" fill="#FFFFFF" />,
  },
  hyperevm: {
    bg: '#081F1E', ring: 'rgba(151, 252, 228, 0.4)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2001260078352285697/f5cl2Syx_200x200.jpg',
    render: () => <path d="M7.6 15.2c-1.5 0-2.4-1.3-2.4-3.2s1-3.2 2.5-3.2c1.8 0 2.3 1.7 3.7 1.7 1.4 0 2-2.6 4.1-2.6 1.8 0 3.1 1.7 3.1 4.1s-1.3 4.1-3.1 4.1c-2.1 0-2.7-2.4-4.1-2.4-1.4 0-1.9 1.5-3.8 1.5z" fill="#97FCE4" />,
  },
  bitcoin: {
    bg: '#F7931A',
    render: () => <text x="12" y="16" textAnchor="middle" fill="#FFFFFF" fontSize="12.5" fontWeight="800" fontFamily="Inter, sans-serif">₿</text>,
  },
  sui: {
    bg: '#4DA2FF',
    logoUrl: 'https://pbs.twimg.com/profile_images/2109510639106551808/rgEuX5N0_200x200.jpg',
    render: () => <path d="M12 5.2s4.7 5.3 4.7 8.4a4.7 4.7 0 1 1-9.4 0C7.3 10.5 12 5.2 12 5.2z" fill="#FFFFFF" />,
  },
  aptos: {
    bg: '#0F172A', ring: 'rgba(255, 255, 255, 0.2)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1847315245431496704/XlK5TPa2_400x400.jpg',
    render: () => <g stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round"><path d="M5.5 8.8h6.2l1.6-1.6h5.2" /><path d="M5.5 12h9l1.4-1.4h2.6" /><path d="M5.5 15.2h4.2l1.6 1.6h7.2" /></g>,
  },
  ink: {
    bg: '#7132F5',
    logoUrl: 'https://pbs.twimg.com/profile_images/2123537610182197248/JDdT4yLe_200x200.jpg',
    render: () => <g fill="none" stroke="#FFFFFF" strokeWidth="2.1"><circle cx="12" cy="12" r="5.2" /><circle cx="12" cy="12" r="1.7" fill="#FFFFFF" stroke="none" /></g>,
  },
  zero: {
    bg: '#131520', ring: 'rgba(139, 116, 255, 0.5)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1779646801605242880/FrFssPAQ_200x200.jpg',
    render: () => <g stroke="#F4F5FA" strokeWidth="2" fill="none" strokeLinecap="round"><circle cx="12" cy="12" r="5.4" /><line x1="7.8" y1="16.2" x2="16.2" y2="7.8" stroke="#8B74FF" strokeWidth="2.2" /></g>,
  },
  giwa: {
    bg: '#1D4ED8', ring: 'rgba(96, 165, 250, 0.45)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2049664633032859648/49SgxDl3_200x200.png',
    render: () => <g fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round"><path d="M5.8 10.8c2-2.8 4.4-2.8 6.2 0s4.2 2.8 6.2 0" /><path d="M5.8 14.8c2-2.8 4.4-2.8 6.2 0s4.2 2.8 6.2 0" stroke="#93C5FD" /></g>,
  },
  elysium: {
    bg: '#0E241E', ring: 'rgba(52, 211, 153, 0.45)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2098468037234130945/gzLFY_uf_200x200.jpg',
    render: () => <g><polygon points="12,5.2 17.8,12 12,18.8 6.2,12" fill="none" stroke="#34D399" strokeWidth="1.9" /><polygon points="12,8.8 14.7,12 12,15.2 9.3,12" fill="#34D399" /></g>,
  },
  robinhood: {
    bg: '#00C805',
    logoUrl: 'https://pbs.twimg.com/profile_images/1844399977482813442/1fTlYz2c.png',
    render: () => <path d="M8.2 17.5c.6-4.7 3.2-9 8.2-11.2-.5 4.2-2.6 7.5-6.2 9.2l1.8-3.2-3.8 5.2z" fill="#0B0C10" />,
  },
  xlayer: {
    bg: '#09090B', ring: 'rgba(255, 255, 255, 0.22)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1961107616374865920/k_dCk5Vm_200x200.jpg',
    render: () => <g fill="#FFFFFF"><rect x="6.5" y="6.5" width="3.5" height="3.5" rx="0.6" /><rect x="14" y="6.5" width="3.5" height="3.5" rx="0.6" /><rect x="10.25" y="10.25" width="3.5" height="3.5" rx="0.6" /><rect x="6.5" y="14" width="3.5" height="3.5" rx="0.6" /><rect x="14" y="14" width="3.5" height="3.5" rx="0.6" /></g>,
  },
  near: {
    bg: '#00EC97',
    logoUrl: 'https://pbs.twimg.com/profile_images/1970880320103985152/SAMA6Vh0_200x200.jpg',
    render: () => <path d="M7.5 16.5V7.5l9 9V7.5" fill="none" stroke="#0B0C10" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  avalanche: {
    bg: '#E84142',
    logoUrl: 'https://pbs.twimg.com/profile_images/2120199524090077184/nRqv0L2g_200x200.jpg',
    render: () => <g fill="#FFFFFF"><polygon points="12,5.6 6.2,16.6 9.5,16.6 12,11.6 13.7,14.9 15.6,14.9" /><polygon points="15.3,12.5 13.2,16.6 17.6,16.6" /></g>,
  },
  polygon: {
    bg: '#8247E5',
    render: () => <path d="M15.4 9.5l-2.4-1.4-2.4 1.4v2.8l2.4 1.4 2.4-1.4V9.5zm-4.8 2.2l-2.4-1.4-2.4 1.4v2.8l2.4 1.4 2.4-1.4v-2.8z" fill="none" stroke="#FFFFFF" strokeWidth="1.6" strokeLinejoin="round" />,
  },
  starknet: {
    bg: '#0C0C4F', ring: 'rgba(236, 121, 107, 0.45)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1965745082080075776/Qp4TZoKl_200x200.png',
    render: () => <g><path d="M6.8 14.8c2.2-5 6.8-7.4 10.6-5.4" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" /><circle cx="16.4" cy="9.4" r="1.9" fill="#EC796B" /></g>,
  },
  berachain: {
    bg: '#8B4513',
    logoUrl: 'https://pbs.twimg.com/profile_images/2033663021805957120/XE-z1ykX_200x200.png',
    render: () => <g fill="#FFF7ED"><circle cx="8.6" cy="8.5" r="2.1" /><circle cx="15.4" cy="8.5" r="2.1" /><ellipse cx="12" cy="13.2" rx="5.2" ry="4.4" /><circle cx="10.2" cy="12.5" r="0.9" fill="#431407" /><circle cx="13.8" cy="12.5" r="0.9" fill="#431407" /><ellipse cx="12" cy="14.5" rx="1.4" ry="1" fill="#431407" /></g>,
  },
  sonic: {
    bg: '#111827', ring: 'rgba(255, 255, 255, 0.25)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2008238199450333188/grMgbTJy_200x200.jpg',
    render: () => <g fill="none" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M6.5 8.5l10.5 3.5-10.5 3.5" /><path d="M6.5 12h8.2" stroke="#60A5FA" /></g>,
  },
  linea: {
    bg: '#121212', ring: 'rgba(255, 255, 255, 0.22)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1882602161378373632/xbIeaav1_200x200.png',
    render: () => <g fill="#FFFFFF"><path d="M8.5 7.2v9.4h7.4v-2.1h-5.2V7.2H8.5z" /><circle cx="15.6" cy="8.1" r="1.7" /></g>,
  },
  megaeth: {
    bg: '#18181B', ring: 'rgba(255, 255, 255, 0.26)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1861751545790070784/KvlxTzAq_200x200.jpg',
    render: () => <g><circle cx="12" cy="12" r="7.2" fill="none" stroke="#E4E4E7" strokeWidth="1.3" /><path d="M8.4 15.4V8.8l3.6 3.7 3.6-3.7v6.6" fill="none" stroke="#FFFFFF" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" /></g>,
  },
  scroll: {
    bg: '#FDE8CD',
    logoUrl: 'https://pbs.twimg.com/profile_images/1696531511519150080/Fq5O0LeN_200x200.jpg',
    render: () => <path d="M8.2 8.2h7.6v2.2h-5.4v2.6h5.4v2.8H8.2v-2.2h5.4v-1H8.2V8.2z" fill="#18181B" />,
  },
  tron: { bg: '#EB0029', render: () => <polygon points="6.6,7.2 17.8,9.8 11.4,18.2" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinejoin="round" /> },
  ton: {
    bg: '#0098EA',
    logoUrl: 'https://pbs.twimg.com/profile_images/2026326755145887744/xJ-8AETS_200x200.jpg',
    render: () => <path d="M7.2 8.2h9.6L12 17.4 7.2 8.2zm4.8 0v9.2" fill="none" stroke="#FFFFFF" strokeWidth="1.8" strokeLinejoin="round" />,
  },
  abstract: {
    bg: '#00DE73',
    logoUrl: 'https://pbs.twimg.com/profile_images/1947751080705630208/0OQFUJxI_200x200.jpg',
    render: () => <g stroke="#062817" strokeWidth="2.1" strokeLinecap="round"><line x1="12" y1="6.4" x2="12" y2="17.6" /><line x1="7.2" y1="9.2" x2="16.8" y2="14.8" /><line x1="16.8" y1="9.2" x2="7.2" y2="14.8" /></g>,
  },
  movement: {
    bg: '#FFDA00',
    logoUrl: 'https://pbs.twimg.com/profile_images/2061504708926152704/ZJD708yg_200x200.jpg',
    render: () => <path d="M7.4 15.8V8.4l4.6 4.4 4.6-4.4v7.4" fill="none" stroke="#111111" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  injective: {
    bg: '#00A3FF',
    logoUrl: 'https://pbs.twimg.com/profile_images/2117004577400647680/xXq6BfMx_200x200.jpg',
    render: () => <path d="M8.8 15.5a5 5 0 0 1 0-7m6.4 0a5 5 0 0 1 0 7" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" />,
  },
  sei: {
    bg: '#9B1C2E',
    logoUrl: 'https://pbs.twimg.com/profile_images/2057489971444109312/DAhpWfgZ_200x200.jpg',
    render: () => <path d="M7.5 10.2c2.5-1.8 6.5-1.8 9 0m-9 3.6c2.5 1.8 6.5 1.8 9 0" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" />,
  },
  cardano: {
    bg: '#0033AD',
    logoUrl: 'https://pbs.twimg.com/profile_images/1728114482772340736/6CToA6BZ_200x200.jpg',
    render: () => <g fill="#FFFFFF"><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="7.4" r="1.1" /><circle cx="12" cy="16.6" r="1.1" /><circle cx="8" cy="9.7" r="1.1" /><circle cx="16" cy="9.7" r="1.1" /><circle cx="8" cy="14.3" r="1.1" /><circle cx="16" cy="14.3" r="1.1" /></g>,
  },
  stellar: {
    bg: '#141418', ring: 'rgba(255, 255, 255, 0.24)',
    render: () => <g fill="none" stroke="#FFFFFF" strokeWidth="1.7" strokeLinecap="round"><circle cx="12" cy="12" r="4.2" /><line x1="6.4" y1="15.2" x2="17.6" y2="8.8" /></g>,
  },
  xrpl: { bg: '#16161B', ring: 'rgba(255, 255, 255, 0.24)', render: () => <path d="M7.4 7.8l4.6 4 4.6-4m-9.2 8.4l4.6-4 4.6 4" fill="none" stroke="#FFFFFF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /> },
  canton: {
    bg: '#0F172A', ring: 'rgba(148, 163, 184, 0.4)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1957589819074158594/Wgh-q50O_200x200.jpg',
    render: () => <path d="M15.8 9a5 5 0 1 0 0 6" fill="none" stroke="#F8FAFC" strokeWidth="2.2" strokeLinecap="round" />,
  },
  arc: {
    bg: '#0F172A',
    logoUrl: 'https://pbs.twimg.com/profile_images/1955238194443849732/sHyVRItm_200x200.jpg',
    render: () => <path d="M7.2 15.6a5.4 5.4 0 0 1 9.6 0" fill="none" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" />,
  },
  bittensor: { bg: '#111114', ring: 'rgba(255, 255, 255, 0.24)', render: () => <path d="M7.8 9h8.4M12 9v6.5c0 1.2.8 1.8 2 1.8" fill="none" stroke="#FFFFFF" strokeWidth="2.1" strokeLinecap="round" /> },
  cosmos: {
    bg: '#2E3148', ring: 'rgba(165, 180, 252, 0.4)',
    render: () => <g fill="none" stroke="#E0E7FF" strokeWidth="1.3"><ellipse cx="12" cy="12" rx="6.4" ry="2.6" transform="rotate(30 12 12)" /><ellipse cx="12" cy="12" rx="6.4" ry="2.6" transform="rotate(-30 12 12)" /><circle cx="12" cy="12" r="1.5" fill="#FFFFFF" stroke="none" /></g>,
  },
  aztec: {
    bg: '#2B1B54', ring: 'rgba(167, 139, 250, 0.45)',
    logoUrl: 'https://pbs.twimg.com/profile_images/2117619703371939840/fCQrfNoC_200x200.jpg',
    render: () => <path d="M7.5 16L12 7l4.5 9M9.5 13h5" fill="none" stroke="#E9D5FF" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  lighter: {
    bg: '#0B0F19', ring: 'rgba(148, 163, 184, 0.35)',
    logoUrl: 'https://pbs.twimg.com/profile_images/1968693128002412544/mH8iX9SN_200x200.jpg',
    render: () => <path d="M8.5 7.5v9h7" fill="none" stroke="#FFFFFF" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />,
  },
  unichain: {
    bg: '#FC72FF',
    logoUrl: 'https://pbs.twimg.com/profile_images/1844360745649057798/iwEWAS02_200x200.jpg',
    render: () => <circle cx="12" cy="12" r="5" fill="#FFFFFF" />,
  },
  soneium: {
    bg: '#111827',
    logoUrl: 'https://pbs.twimg.com/profile_images/2121154537226645504/VmtbIiFn_200x200.jpg',
    render: () => <circle cx="12" cy="12" r="5" fill="none" stroke="#FFFFFF" strokeWidth="2" />,
  },
  zksync: {
    bg: '#1E293B',
    logoUrl: 'https://pbs.twimg.com/profile_images/2118785841845702658/Nvh7uhnO_200x200.jpg',
    render: () => <path d="M6.5 12l4-3.5v2.5h4.5l-2 2h-2.5v2.5L6.5 12z" fill="#FFFFFF" />,
  },
  mantle: {
    bg: '#09090B',
    logoUrl: 'https://pbs.twimg.com/profile_images/2008551276523798529/qdvZ-_Bt_200x200.jpg',
    render: () => <circle cx="12" cy="12" r="5" fill="#65B3AE" />,
  },
  rise: { bg: '#4F46E5', render: () => <path d="M7.5 14.5L12 9.5l4.5 5" fill="none" stroke="#FFFFFF" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" /> },
};
