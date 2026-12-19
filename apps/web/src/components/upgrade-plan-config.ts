import type { BillingOrder, PersonalBillingCycle } from '../types/api';

export interface BillingCycleOption {
  cycle: PersonalBillingCycle;
  labelZh: string;
  labelEn: string;
  priceUsd: number;
  days: number;
  perMonth: string;
  saveUsd?: number;
  pillZh?: string;
  pillEn?: string;
  billedZh: string;
  billedEn: string;
}

export interface PaymentRailOption {
  code: BillingOrder['chain_code'];
  iconSlug: 'base' | 'arbitrum' | 'solana' | 'bsc' | 'tron';
  name: string;
  networkLabel: string;
  token: 'USDC' | 'USDT';
  hintZh: string;
  hintEn: string;
  recommended?: boolean;
}

export const PERSONAL_CYCLES: ReadonlyArray<BillingCycleOption> = [
  {
    cycle: 'monthly',
    labelZh: '月付',
    labelEn: 'Monthly',
    priceUsd: 29,
    days: 30,
    perMonth: '$29',
    billedZh: '按月结算 · $29 / 30 天',
    billedEn: 'Billed monthly · $29 / 30 days',
  },
  {
    cycle: 'quarterly',
    labelZh: '季付',
    labelEn: 'Quarterly',
    priceUsd: 75,
    days: 90,
    perMonth: '$25',
    saveUsd: 12,
    pillZh: '省 14%',
    pillEn: 'Save 14%',
    billedZh: '按季支付 · $75 / 90 天',
    billedEn: 'Billed quarterly · $75 / 90 days',
  },
  {
    cycle: 'yearly',
    labelZh: '年付',
    labelEn: 'Yearly',
    priceUsd: 249,
    days: 365,
    perMonth: '$20.75',
    saveUsd: 99,
    pillZh: '省 28% · 最划算',
    pillEn: 'Save 28% · Best',
    billedZh: '按年支付 · $249 / 365 天',
    billedEn: 'Billed yearly · $249 / 365 days',
  },
];

export const FREE_FEATURES: ReadonlyArray<{ zh: string; en: string }> = [
  { zh: '48h 延迟公开精选', en: '48h-delayed public featured feed' },
  { zh: '新链前沿主网进度与生态浏览', en: 'New-chain readiness & ecosystem explorer' },
  { zh: '公开行动日历与历史捕获留档', en: 'Public calendar & early capture proofs' },
];

export const PRO_FEATURES: ReadonlyArray<{
  titleZh: string;
  descZh: string;
  titleEn: string;
  descEn: string;
}> = [
  {
    titleZh: '48 小时零延迟抢先看 + 大额融资精选',
    descZh: '推特聪明钱共振早鸟与头部融资新阶段实时可见',
    titleEn: 'Zero-delay 48h early access + Top Funding',
    descEn: 'Real-time smart-money projects & major funded catalysts',
  },
  {
    titleZh: '150 个追踪席位 + 实时状态监控',
    descZh: '从早期发现到 TGE 全程跟进',
    titleEn: '150 tracking slots + live monitoring',
    descEn: 'Follow every phase from discovery to TGE',
  },
  {
    titleZh: '浏览器桌面通知 / 飞书群秒级推送（TG 待开放）',
    descZh: '追踪项目新阶段、截止倒计时与精选项目提醒即时触达',
    titleEn: 'Instant Browser Desktop / Feishu alerts (TG soon)',
    descEn: 'Tracked project stages, deadlines & opt-in featured alerts in seconds',
  },
  {
    titleZh: '完整推特聪明钱阵容与主网抢跑监控',
    descZh: '聪明钱关注名单、关注轨迹与 5 步主网就绪信号全透明',
    titleEn: 'Full Twitter smart-money graph & mainnet radar',
    descEn: 'Verified smart-money backing & 5-step mainnet launch probes',
  },
  {
    titleZh: '2 台设备同时在线（电脑 + 手机）',
    descZh: '无自动续费，提前续费天数自动顺延',
    titleEn: '2 concurrent devices (Desktop + Mobile)',
    descEn: 'No auto-renew · early renewals stack days',
  },
];

export const PAYMENT_RAILS: ReadonlyArray<PaymentRailOption> = [
  {
    code: 'usdc.base',
    iconSlug: 'base',
    name: 'Base',
    networkLabel: 'Base',
    token: 'USDC',
    hintZh: '推荐 <$0.01',
    hintEn: 'Best <$0.01',
    recommended: true,
  },
  {
    code: 'usdc.arbitrum',
    iconSlug: 'arbitrum',
    name: 'Arbitrum',
    networkLabel: 'Arbitrum One',
    token: 'USDC',
    hintZh: '低费高速',
    hintEn: 'Low fee',
  },
  {
    code: 'usdc.solana',
    iconSlug: 'solana',
    name: 'Solana',
    networkLabel: 'Solana',
    token: 'USDC',
    hintZh: '秒级确认',
    hintEn: 'Instant',
  },
  {
    code: 'usdt.bep20',
    iconSlug: 'bsc',
    name: 'BSC',
    networkLabel: 'BNB Smart Chain (BEP20)',
    token: 'USDT',
    hintZh: 'BEP20',
    hintEn: 'BEP20',
  },
  {
    code: 'usdt.trc20',
    iconSlug: 'tron',
    name: 'Tron',
    networkLabel: 'Tron (TRC20)',
    token: 'USDT',
    hintZh: 'TRC20',
    hintEn: 'TRC20',
  },
];

export function getPaymentRail(code: BillingOrder['chain_code']): PaymentRailOption {
  return PAYMENT_RAILS.find((r) => r.code === code) || PAYMENT_RAILS[0];
}
