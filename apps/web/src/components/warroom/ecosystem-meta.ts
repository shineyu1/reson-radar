import type { ChainPulseFeedItem, ChainPulseFeedKind, EcosystemCategoryId, EcosystemRole } from '../../types/warroom-pulse';

export const PRE_MAINNET_CHAIN_SLUGS = ['zero', 'giwa'] as const;
export const EMERGING_NEW_CHAIN_SLUGS = ['robinhood', 'hyperevm', 'monad', 'megaeth', 'arc', 'canton', 'ink', 'elysium', 'aztec', 'lighter'] as const;
export const FOCUS_NEW_CHAIN_SLUGS = [...PRE_MAINNET_CHAIN_SLUGS, ...EMERGING_NEW_CHAIN_SLUGS] as const;
export const PRE_MAINNET_CHAIN_SET = new Set<string>(PRE_MAINNET_CHAIN_SLUGS);
export const FOCUS_NEW_CHAIN_SET = new Set<string>(FOCUS_NEW_CHAIN_SLUGS);

export const ECOSYSTEM_CATEGORIES: ReadonlyArray<{ id: EcosystemCategoryId; zh: string; en: string }> = [
  { id: 'dex_trading', zh: 'DEX & 交易', en: 'DEX & Trading' },
  { id: 'lending_stable', zh: '借贷 & 稳定币', en: 'Lending & Stable' },
  { id: 'launchpad_meme', zh: '发射台 & 打新', en: 'Launchpads' },
  { id: 'rwa_stocks', zh: 'RWA & 链上美股', en: 'RWA & Stocks' },
  { id: 'gaming_nft', zh: '链游 & NFT', en: 'Gaming & NFT' },
  { id: 'ai_compute', zh: 'AI & 算力', en: 'AI & Agents' },
  { id: 'infra_bridge', zh: '跨链桥 & 基建', en: 'Infra & Bridges' },
  { id: 'tools_community', zh: '数据工具 & 生态', en: 'Tools & Ecosystem' },
];

export const CAT_LABEL: Record<EcosystemCategoryId, { zh: string; en: string }> = {
  dex_trading: { zh: 'DEX & 交易', en: 'DEX & Trading' },
  lending_stable: { zh: '借贷 & 稳定币', en: 'Lending & Stable' },
  launchpad_meme: { zh: '发射台 & 打新', en: 'Launchpads' },
  rwa_stocks: { zh: 'RWA & 链上美股', en: 'RWA & Stocks' },
  gaming_nft: { zh: '链游 & NFT', en: 'Gaming & NFT' },
  ai_compute: { zh: 'AI & 算力', en: 'AI & Agents' },
  infra_bridge: { zh: '跨链桥 & 基建', en: 'Infra & Bridges' },
  tools_community: { zh: '数据工具 & 生态', en: 'Tools & Ecosystem' },
};

export const ROLE_META: Record<EcosystemRole, { zh: string; en: string; cls: string }> = {
  core_infra: { zh: '核心基建', en: 'Core Infra', cls: 'border-[var(--cyan)]/30 bg-[var(--cyan-soft)] text-[var(--cyan)]' },
  pre_tge_gem: { zh: 'Pre-TGE 早鸟', en: 'Pre-TGE', cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]' },
  live_token: { zh: '已发币', en: 'Live Token', cls: 'border-[var(--violet-border)] bg-[var(--violet-soft)] text-[var(--violet)]' },
  observation_newcomer: { zh: '早期应用', en: 'Early App', cls: 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]' },
};

export const FEED_KIND_META: Record<ChainPulseFeedKind, { zh: string; en: string; dotCls: string }> = {
  official_signal: { zh: '官方动态', en: 'Official', dotCls: 'bg-[var(--brand)]' },
  smart_money: { zh: '聪明钱', en: 'Smart Money', dotCls: 'bg-[var(--green)]' },
  funding_or_dev: { zh: '融资与开源', en: 'Funding & Dev', dotCls: 'bg-[var(--violet)]' },
};

export function readinessPillClass(level?: string): string {
  if (level === 'live') return 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]';
  if (level === 'imminent') return 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]';
  if (level === 'warming') return 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]';
  return 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border-soft)]';
}

export function fmtCompactUsd(usd: number | null | undefined): string {
  if (!usd || !Number.isFinite(usd) || usd <= 0) return '—';
  if (usd >= 1e9) return `$${(usd / 1e9).toFixed(2)}B`;
  if (usd >= 1e6) return `$${(usd / 1e6).toFixed(usd >= 100e6 ? 0 : 1)}M`;
  if (usd >= 1e3) return `$${(usd / 1e3).toFixed(0)}K`;
  return `$${Math.round(usd)}`;
}

export function cleanWarroomFeedCopy(raw: string, item: ChainPulseFeedItem): string {
  let s = String(raw || '')
    .replace(/^(?:[🟡🔥🚀⏰🔔⚡🟢⚠️🚨📌✨🎯💡]+\s*)+/gu, '')
    .replace(/节点预告/g, '活动预告')
    .replace(/节点日程/g, '时间提醒')
    .replace(/高权观察源/g, '聪明钱')
    .trim();
  if (item.project_handle) {
    const eh = item.project_handle.replace(/^@+/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    s = s.replace(new RegExp(`^@${eh}\\s*[·｜|:：-]\\s*`, 'i'), '').replace(new RegExp(`\\s*\\(@?${eh}\\)`, 'gi'), '').trim();
  }
  if (item.display_name) {
    const en = item.display_name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (en) s = s.replace(new RegExp(`^${en}\\s*[·｜|:：-]\\s*`, 'i'), '').trim();
  }
  return s.replace(/^(?:[🟡🔥🚀⏰🔔⚡🟢]+\s*)+/gu, '').trim();
}
