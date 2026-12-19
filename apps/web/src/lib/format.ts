import type { LangCode } from '../types/api';

export function formatFollowers(n: number | null | undefined): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

export function formatGrowthPct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '—';
  if (pct > 999) return '+999%';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function formatRelativeTime(
  iso: string | null | undefined,
  lang: LangCode = 'zh',
  nowMs = Date.now()
): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '—';
  const rawDiffSec = Math.floor((nowMs - ms) / 1000);
  if (rawDiffSec < -60) return formatLocalDateTime(iso, lang);
  const diffSec = Math.max(0, rawDiffSec);
  if (diffSec < 60) return lang === 'en' ? 'just now' : '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return lang === 'en' ? `${diffMin}m ago` : `${diffMin}m前`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return lang === 'en' ? `${diffHr}h ago` : `${diffHr}h前`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return lang === 'en' ? `${diffDay}d ago` : `${diffDay}天前`;
  const diffMo = Math.floor(diffDay / 30);
  return lang === 'en' ? `${diffMo}mo ago` : `${diffMo}月前`;
}

export function formatLocalDateTime(iso: string | null | undefined, lang: LangCode = 'zh'): string {
  if (!iso) return lang === 'en' ? 'TBA' : '待公布';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return lang === 'en' ? 'TBA' : '待公布';
  const showYear = d.getFullYear() !== new Date().getFullYear();
  return new Intl.DateTimeFormat(lang === 'en' ? 'en-US' : 'zh-CN', {
    ...(showYear ? { year: 'numeric' } : {}),
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

const DOMAIN_LIKE_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+(?::\d+)?(?:[/?#].*)?$/i;

export function safeExternalUrl(raw?: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed) || /^0x[0-9a-fA-F]{16,}$/i.test(trimmed)) return null;
  const hasScheme = /^https?:\/\//i.test(trimmed);
  if (!hasScheme && !DOMAIN_LIKE_RE.test(trimmed)) return null;
  try {
    const parsed = new URL(hasScheme ? trimmed : `https://${trimmed}`);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (!parsed.hostname.includes('.') || /^\.|\.$/.test(parsed.hostname)) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function extractRootDomain(rawUrl?: string | null): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl.startsWith('http') ? rawUrl : `https://${rawUrl}`);
    return parsed.hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

const SECTOR_LABELS: Record<string, { zh: string; en: string }> = {
  new_chains_infra: { zh: '新公链与基建', en: 'New Chains & Infra' },
  meme_culture: { zh: 'Meme 与社区文化', en: 'Meme & Culture' },
  onchain_stocks: { zh: '链上美股与权益', en: 'On-Chain Equities' },
  ai_agent_compute: { zh: 'AI 算力代理', en: 'AI Agent & Compute' },
  gaming_entertainment: { zh: '链游与泛娱乐', en: 'Gaming & Entertainment' },
  gamefi: { zh: 'GameFi', en: 'GameFi' },
  tcg_pack_collect: { zh: '卡牌拆包收藏', en: 'TCG & Pack Collectibles' },
  defi_yield: { zh: 'DeFi 收益与生息', en: 'DeFi Yield' },
  defi_yield_stable: { zh: 'DeFi 收益与稳定币', en: 'DeFi Yield & Stablecoin' },
  defi_perps: { zh: 'DeFi 永续合约', en: 'DeFi Perps' },
  defi_dex: { zh: 'DeFi 去中心化交易', en: 'DeFi DEX' },
  prediction_market: { zh: '预测市场', en: 'Prediction Market' },
  prediction_options: { zh: '预测市场与期权', en: 'Prediction & Options' },
  tooling_abstraction: { zh: '工具与链抽象', en: 'Tooling & Abstraction' },
  depin: { zh: 'DePIN 硬件网络', en: 'DePIN' },
  rwa: { zh: 'RWA 现实资产', en: 'RWA' },
  rwa_payfi: { zh: 'RWA 与 PayFi', en: 'RWA & PayFi' },
  socialfi: { zh: 'SocialFi 社交金融', en: 'SocialFi' },
  meme_launchpad: { zh: 'Meme 发射台', en: 'Meme Launchpad' },
  launchpad: { zh: '发射台', en: 'Launchpad' },
  nft_collectibles: { zh: 'NFT 与藏品', en: 'NFT & Collectibles' },
  wallet_infra: { zh: '钱包与账户抽象', en: 'Wallet Infra' },
  privacy_zk: { zh: '隐私与零知识证明', en: 'Privacy & ZK' },
  privacy_security: { zh: '隐私与安全', en: 'Privacy & Security' },
  payments: { zh: '加密支付', en: 'Payments' },
  ecosystem_core: { zh: '生态核心协议', en: 'Ecosystem Core' },
  ecosystem_protocol: { zh: '生态协议', en: 'Ecosystem Protocol' },
  unannounced: { zh: '待披露', en: 'TBA' },
  pending: { zh: '待披露', en: 'TBA' },
  tba: { zh: '待披露', en: 'TBA' },
  ecosystem: { zh: '生态协议', en: 'Ecosystem' },
};

export function formatSectorLabel(raw?: string | null, lang: LangCode = 'zh'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return lang === 'en' ? 'TBA' : '待披露';
  const key = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
  const hit = SECTOR_LABELS[key];
  if (hit) return lang === 'en' ? hit.en : hit.zh;
  if (/[^\x00-\x7F]/.test(trimmed)) return trimmed;
  return trimmed
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

const MECHANISM_LABELS: Record<string, { zh: string; en: string }> = {
  points_testnet_quests: { zh: '测试网任务积分', en: 'Testnet Points & Quests' },
  points_season: { zh: '积分赛季', en: 'Points Season' },
  points_farming: { zh: '积分交互', en: 'Points Farming' },
  points: { zh: '积分激励', en: 'Points' },
  testnet_quests: { zh: '测试网交互', en: 'Testnet Quests' },
  testnet: { zh: '测试网体验', en: 'Testnet' },
  nft_mint: { zh: 'NFT 铸造', en: 'NFT Mint' },
  free_mint: { zh: '免费 Mint', en: 'Free Mint' },
  mint_wl: { zh: 'Mint / 白单', en: 'Mint / WL' },
  airdrop_claim: { zh: '空投申领', en: 'Airdrop Claim' },
  airdrop: { zh: '空投预期', en: 'Airdrop' },
  staking_yield: { zh: '质押生息', en: 'Staking Yield' },
  staking: { zh: '质押参与', en: 'Staking' },
  restaking: { zh: '再质押', en: 'Restaking' },
  liquidity_mining: { zh: '流动性挖矿', en: 'Liquidity Mining' },
  trading_competition: { zh: '交易竞赛', en: 'Trading Competition' },
  node_validator: { zh: '节点运行', en: 'Node / Validator' },
  waitlist: { zh: '早鸟候补', en: 'Early Waitlist' },
  social_quests: { zh: '社交任务', en: 'Social Quests' },
  launchpad: { zh: '打新发射台', en: 'Launchpad' },
};

export function localizeMechanismTag(raw?: string | null, lang: LangCode = 'zh'): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const key = trimmed.toLowerCase().replace(/[\s-]+/g, '_');
  const hit = MECHANISM_LABELS[key];
  if (hit) return lang === 'en' ? hit.en : hit.zh;
  if (/[^\x00-\x7F]/.test(trimmed)) return trimmed;
  if (lang === 'zh' && /^[a-z0-9]+(?:_[a-z0-9]+)+$/i.test(key)) return '多阶段交互';
  return trimmed.replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function formatGradeLabel(grade?: string | null, lang: LangCode = 'zh'): string {
  const g = String(grade || '').trim().toUpperCase();
  if (!g || g === 'PENDING') return lang === 'en' ? 'Pending' : '待评';
  if (g === 'REJECT' || g === 'REJECTED') return lang === 'en' ? 'Rejected' : '淘汰';
  return g;
}

export function gradeBadgeClass(grade?: string | null): string {
  const g = String(grade || '').trim().toUpperCase();
  if (g === 'S') return 'bg-[var(--grade-s-bg)] text-[var(--grade-s-fg)] border-[var(--grade-s-border)]';
  if (g === 'A') return 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]';
  if (g === 'B') return 'bg-[var(--grade-a-bg)] text-[var(--grade-a-fg)] border-[var(--grade-a-border)]';
  if (g === 'REJECT' || g === 'REJECTED') {
    return 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]';
  }
  return 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]';
}

const CHAIN_DISPLAY_MAP: Record<string, string> = {
  giwa: 'GIWA',
  xlayer: 'X Layer',
  x_layer: 'X Layer',
  'x layer': 'X Layer',
  bitcoin: 'Bitcoin',
  btc: 'Bitcoin',
  aptos: 'Aptos',
  multichain: '多链',
  multi: '多链',
  '多链': '多链',
  hyperevm: 'HyperEVM',
  hyperliquid: 'HyperEVM',
  monad: 'Monad',
  arbitrum: 'Arbitrum',
  arb: 'Arbitrum',
  ethereum: 'Ethereum',
  eth: 'Ethereum',
  solana: 'Solana',
  sol: 'Solana',
  bsc: 'BSC',
  bnb: 'BSC',
  base: 'Base',
  blast: 'Blast',
  rise: 'Rise',
  zero: 'Zero',
  robinhood: 'Robinhood',
  elysium: 'Elysium',
  ink: 'Ink',
  sui: 'Sui',
  canton: 'Canton',
  optimism: 'Optimism',
  op: 'Optimism',
  megaeth: 'MegaETH',
  berachain: 'Berachain',
  bera: 'Berachain',
  injective: 'Injective',
  sei: 'Sei',
  movement: 'Movement',
  polygon: 'Polygon',
  avalanche: 'Avalanche',
  cardano: 'Cardano',
  aztec: 'Aztec',
  abstract: 'Abstract',
  sonic: 'Sonic',
  ton: 'TON',
  tron: 'Tron',
};

export function cleanChainDisplayName(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/[（(]\s*(?:热门|冷门高赔率|中温|高赔率|垂直)\s*[）)]/g, '')
    .replace(/\s*(?:动态)?(?:\u6218\u533a|\u6218\u58d5)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatShortChain(chain?: string | null): string {
  if (!chain) return '';
  const cleaned = cleanChainDisplayName(chain);
  const key = cleaned.toLowerCase();
  if (CHAIN_DISPLAY_MAP[key]) return CHAIN_DISPLAY_MAP[key];
  const compact = key.replace(/[\s-]+/g, '_');
  if (CHAIN_DISPLAY_MAP[compact]) return CHAIN_DISPLAY_MAP[compact];
  if (key.includes('giwa')) return 'GIWA';
  if (key.includes('canton')) return 'Canton';
  if (key.includes('x layer') || key.includes('xlayer')) return 'X Layer';
  if (key.includes('hyperevm') || key.includes('hyperliquid')) return 'HyperEVM';
  if (key.includes('robinhood')) return 'Robinhood';
  if (key.includes('elysium')) return 'Elysium';
  if (key.includes('arbitrum')) return 'Arbitrum';
  if (key.includes('ethereum')) return 'Ethereum';
  if (key.includes('solana')) return 'Solana';
  if (key.includes('bitcoin')) return 'Bitcoin';
  if (key.includes('aptos')) return 'Aptos';
  if (key.includes('monad')) return 'Monad';
  if (key.includes('多链') || key.includes('multi')) return '多链';
  if (compact === 'chain_agnostic' || key.includes('链无关') || key.includes('offchain')) return '通用 / 链无关';
  if (compact === 'unannounced' || compact === 'unknown_chain' || compact === 'unknown' || compact === 'tba') return '待公布';
  if (key.includes('cosmos')) return 'Cosmos';
  if (key.includes('near')) return 'NEAR';
  if (key.includes('starknet')) return 'Starknet';
  if (key.includes('zksync')) return 'zkSync';
  if (key.includes('abstract')) return 'Abstract';
  if (/^[a-z][a-z0-9\s_-]*$/.test(cleaned)) {
    return cleaned.replace(/[_-]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  }
  return cleaned;
}

export function getLocalTimezoneLabel(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
    const offsetMin = -new Date().getTimezoneOffset();
    const sign = offsetMin >= 0 ? '+' : '-';
    const absH = Math.floor(Math.abs(offsetMin) / 60);
    const absM = Math.abs(offsetMin) % 60;
    const utc = `UTC${sign}${absH}${absM ? `:${String(absM).padStart(2, '0')}` : ''}`;
    return `${tz} (${utc})`;
  } catch {
    return 'Local Time';
  }
}

export async function copyTextSafe(text: string): Promise<boolean> {
  if (navigator.clipboard && window.isSecureContext) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fallback below
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
