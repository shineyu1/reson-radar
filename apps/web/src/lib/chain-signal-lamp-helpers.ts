/**
 * Pure SSOT helpers for the Emerging-Chain Signal Lamp strip ("🔥 新链信号灯").
 * Zero DOM / React / network dependencies — fully testable in Node.
 */

import type { ChainOpportunityItem } from './chain-opportunities-api';

export const MAX_SIGNAL_LAMP_CHAINS = 6;

const CHAIN_SLUG_ALIAS: Record<string, string> = {
  'x-layer': 'xlayer',
  'robinhood-chain': 'robinhood',
  'elysium-kinetiq': 'elysium',
  'rise-chain': 'rise',
  risechain: 'rise',
};

export function normalizeSignalChainSlug(raw?: string | null): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  let candidate = trimmed;

  if (candidate.includes('chain=')) {
    const queryPart = candidate.includes('?') ? candidate.slice(candidate.indexOf('?') + 1) : candidate;
    const params = new URLSearchParams(queryPart);
    const fromParam = params.get('chain');
    if (fromParam) candidate = fromParam;
  }

  const normalized = candidate
    .trim()
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/[^a-z0-9-]/g, '');

  return CHAIN_SLUG_ALIAS[normalized] ?? normalized;
}

export function resolveChainFilterSlug(
  item: Pick<ChainOpportunityItem, 'slug' | 'filter_query'>,
): string {
  const fromQuery = item.filter_query ? normalizeSignalChainSlug(item.filter_query) : '';
  if (fromQuery && fromQuery !== 'all') return fromQuery;
  return normalizeSignalChainSlug(item.slug);
}

export function selectVisibleSignalLampChains(
  chains: readonly ChainOpportunityItem[] | null | undefined,
  maxCount = MAX_SIGNAL_LAMP_CHAINS,
): ChainOpportunityItem[] {
  if (!Array.isArray(chains) || chains.length === 0 || maxCount <= 0) return [];

  const seen = new Set<string>();
  const eligible: Array<{ item: ChainOpportunityItem; index: number }> = [];

  for (let i = 0; i < chains.length; i += 1) {
    const item = chains[i];
    if (!item) continue;
    if (item.signal_lamp !== 'hot' && item.signal_lamp !== 'warm') continue;
    const key = resolveChainFilterSlug(item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    eligible.push({ item, index: i });
  }

  eligible.sort((a, b) => {
    const lampRankA = a.item.signal_lamp === 'hot' ? 0 : 1;
    const lampRankB = b.item.signal_lamp === 'hot' ? 0 : 1;
    if (lampRankA !== lampRankB) return lampRankA - lampRankB;
    const scoreDiff = (b.item.ignition_score || 0) - (a.item.ignition_score || 0);
    if (scoreDiff !== 0) return scoreDiff;
    return a.index - b.index;
  });

  return eligible.slice(0, maxCount).map((entry) => entry.item);
}

export function formatSignalLampChainName(
  item: Pick<ChainOpportunityItem, 'display_name_zh' | 'display_name' | 'slug'>,
): string {
  const zh = String(item.display_name_zh || '').trim();
  if (zh) return zh;
  const en = String(item.display_name || '').trim();
  if (en) return en;
  return String(item.slug || '').trim();
}

export function formatSignalLampBadge(
  item: Pick<ChainOpportunityItem, 'new_launchpads_72h' | 'new_projects_72h' | 'ignition_score'>,
): string {
  const launchpads = Math.max(0, Math.floor(Number(item.new_launchpads_72h) || 0));
  if (launchpads > 0) return `72h +${launchpads} 新台`;

  const projects = Math.max(0, Math.floor(Number(item.new_projects_72h) || 0));
  if (projects > 0) return `72h +${projects} 新盘`;

  const score = Math.max(0, Math.min(100, Math.round(Number(item.ignition_score) || 0)));
  return `热度 ${score}`;
}

export function formatSignalLampTooltip(
  item: Pick<
    ChainOpportunityItem,
    'display_name_zh' | 'display_name' | 'slug' | 'ignition_reason_zh' | 'signal_lamp' | 'ignition_score'
  >,
): string {
  const reason = String(item.ignition_reason_zh || '').trim();
  if (reason) return reason;
  const name = formatSignalLampChainName(item);
  const score = Math.max(0, Math.min(100, Math.round(Number(item.ignition_score) || 0)));
  const stageLabel = item.signal_lamp === 'hot' ? '起风升温' : '持续升温';
  return `${name} · ${stageLabel}（热度 ${score}）`;
}

export function isSignalLampChainActive(
  activeChain: string | null | undefined,
  item: Pick<ChainOpportunityItem, 'slug' | 'filter_query'>,
): boolean {
  const current = normalizeSignalChainSlug(activeChain);
  if (!current || current === 'all') return false;
  const target = resolveChainFilterSlug(item);
  const rawSlug = normalizeSignalChainSlug(item.slug);
  return current === target || (rawSlug !== '' && current === rawSlug);
}

export function toggleSignalLampChain(
  activeChain: string | null | undefined,
  item: Pick<ChainOpportunityItem, 'slug' | 'filter_query'>,
): string {
  if (isSignalLampChainActive(activeChain, item)) return 'all';
  return resolveChainFilterSlug(item) || 'all';
}

export interface SignalLampToneMeta {
  isHot: boolean;
  dotClass: string;
  pingClass: string;
  idlePillClass: string;
  activePillClass: string;
  idleBadgeClass: string;
  activeBadgeClass: string;
}

export function getSignalLampToneMeta(lamp: 'hot' | 'warm'): SignalLampToneMeta {
  if (lamp === 'hot') {
    return {
      isHot: true,
      dotClass: 'bg-[var(--rose)]',
      pingClass: 'bg-[var(--rose)]',
      idlePillClass:
        'border-[var(--rose-border)]/75 bg-[var(--rose-soft)]/55 text-[var(--ink)] hover:border-[var(--rose-border)] hover:bg-[var(--rose-soft)]',
      activePillClass:
        'border-[var(--rose)] bg-[var(--rose-soft)] text-[var(--ink)] shadow-[var(--shadow-sm)] ring-1 ring-[var(--rose-border)]',
      idleBadgeClass: 'text-[var(--rose)]',
      activeBadgeClass: 'bg-[var(--rose)]/15 text-[var(--rose)]',
    };
  }
  return {
    isHot: false,
    dotClass: 'bg-[var(--amber)]',
    pingClass: '',
    idlePillClass:
      'border-[var(--amber-border)]/75 bg-[var(--amber-soft)]/50 text-[var(--ink-2)] hover:text-[var(--ink)] hover:border-[var(--amber-border)] hover:bg-[var(--amber-soft)]',
    activePillClass:
      'border-[var(--amber)] bg-[var(--amber-soft)] text-[var(--ink)] shadow-[var(--shadow-sm)] ring-1 ring-[var(--amber-border)]',
    idleBadgeClass: 'text-[var(--amber-ink)]',
    activeBadgeClass: 'bg-[var(--amber)]/15 text-[var(--amber-ink)]',
  };
}
