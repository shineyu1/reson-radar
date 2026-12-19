/**
 * Pure presentation, sorting, filtering & navigation helpers for Reson V2.1
 * 3-Column Boards (Launchpads + Chains).
 * Zero DOM / React / network dependencies — fully testable in Node.
 */

import type {
  BoardSortKey,
  ChainBoardBucket,
  ChainBoardCardItem,
  ChainBoardColumns,
  ChainSignalLamp,
  LaunchpadBoardBucket,
  LaunchpadBoardCardItem,
  LaunchpadBoardColumns,
  LaunchpadBoardMilestone,
} from '../types/board';

export type BoardColumnTone = 'live' | 'upcoming' | 'new';

export interface BoardColumnMeta<K extends string> {
  key: K;
  title: string;
  shortTitle: string;
  emoji: string;
  tone: BoardColumnTone;
  emptyText: string;
}

/**
 * Strictly locked left-to-right column order:
 * Left = Mature / Active, Middle = Upcoming, Right = Newly Discovered
 */
export const LAUNCHPAD_BOARD_COLUMN_ORDER: readonly LaunchpadBoardBucket[] = [
  'mature_live',
  'upcoming_launch',
  'newly_discovered',
] as const;

export const CHAIN_BOARD_COLUMN_ORDER: readonly ChainBoardBucket[] = [
  'mature_active',
  'upcoming_mainnet',
  'newly_discovered',
] as const;

export const LAUNCHPAD_BOARD_COLUMNS_META: readonly BoardColumnMeta<LaunchpadBoardBucket>[] = [
  {
    key: 'mature_live',
    title: '成熟 / 已上线',
    shortTitle: '已上线',
    emoji: '🔥',
    tone: 'live',
    emptyText: '当前筛选下暂无已上线发射台',
  },
  {
    key: 'upcoming_launch',
    title: '近期预告上线',
    shortTitle: '预告上线',
    emoji: '⏰',
    tone: 'upcoming',
    emptyText: '当前筛选下暂无近期预告上线发射台',
  },
  {
    key: 'newly_discovered',
    title: '新发现',
    shortTitle: '新发现',
    emoji: '🆕',
    tone: 'new',
    emptyText: '当前筛选下暂无新发现发射台',
  },
] as const;

export const CHAIN_BOARD_COLUMNS_META: readonly BoardColumnMeta<ChainBoardBucket>[] = [
  {
    key: 'mature_active',
    title: '成熟 / 异动公链',
    shortTitle: '成熟异动',
    emoji: '🔥',
    tone: 'live',
    emptyText: '当前筛选下暂无成熟或异动公链',
  },
  {
    key: 'upcoming_mainnet',
    title: '近期预告上主网',
    shortTitle: '预告主网',
    emoji: '⏰',
    tone: 'upcoming',
    emptyText: '当前筛选下暂无近期预告上主网公链',
  },
  {
    key: 'newly_discovered',
    title: '新发现公链',
    shortTitle: '新发现',
    emoji: '🆕',
    tone: 'new',
    emptyText: '当前筛选下暂无新发现公链',
  },
] as const;

export const BOARD_SORT_OPTIONS: readonly { key: BoardSortKey; label: string }[] = [
  { key: 'default', label: '默认' },
  { key: 'heat', label: '热度' },
  { key: 'latest', label: '最新' },
] as const;

function parseTimeMs(iso?: string | null): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function sortLaunchpadBoardCards(
  items: readonly LaunchpadBoardCardItem[],
  sortKey: BoardSortKey,
): LaunchpadBoardCardItem[] {
  const copy = [...items];
  if (sortKey === 'default') return copy;
  if (sortKey === 'heat') {
    return copy.sort((a, b) => {
      if (b.playing_now_score !== a.playing_now_score) return b.playing_now_score - a.playing_now_score;
      if (b.score !== a.score) return b.score - a.score;
      if (b.smart_followers_count !== a.smart_followers_count) {
        return b.smart_followers_count - a.smart_followers_count;
      }
      return b.followers - a.followers;
    });
  }
  return copy.sort((a, b) => {
    const ta = Math.max(parseTimeMs(a.latest_mode_event?.published_at), parseTimeMs(a.first_seen_at));
    const tb = Math.max(parseTimeMs(b.latest_mode_event?.published_at), parseTimeMs(b.first_seen_at));
    if (tb !== ta) return tb - ta;
    return b.score - a.score;
  });
}

function signalLampRank(lamp: ChainSignalLamp): number {
  if (lamp === 'hot') return 2;
  if (lamp === 'warm') return 1;
  return 0;
}

export function sortChainBoardCards(
  items: readonly ChainBoardCardItem[],
  sortKey: BoardSortKey,
): ChainBoardCardItem[] {
  const copy = [...items];
  if (sortKey === 'default') return copy;
  if (sortKey === 'heat') {
    return copy.sort((a, b) => {
      const lampDiff = signalLampRank(b.signal_lamp) - signalLampRank(a.signal_lamp);
      if (lampDiff !== 0) return lampDiff;
      if (b.ignition_score !== a.ignition_score) return b.ignition_score - a.ignition_score;
      if (b.new_launchpads_72h !== a.new_launchpads_72h) return b.new_launchpads_72h - a.new_launchpads_72h;
      return b.tvl_usd - a.tvl_usd;
    });
  }
  return copy.sort((a, b) => {
    const ta = parseTimeMs(a.first_seen_at);
    const tb = parseTimeMs(b.first_seen_at);
    if (tb !== ta) return tb - ta;
    if (b.new_launchpads_72h !== a.new_launchpads_72h) return b.new_launchpads_72h - a.new_launchpads_72h;
    return b.ignition_score - a.ignition_score;
  });
}

export function isChainHeating(item: Pick<ChainBoardCardItem, 'signal_lamp'>): boolean {
  return item.signal_lamp === 'hot' || item.signal_lamp === 'warm';
}

export function filterChainBoardColumns(
  columns: ChainBoardColumns,
  opts: { q?: string; heatingOnly?: boolean } = {},
): ChainBoardColumns {
  const q = String(opts.q || '').trim().toLowerCase();
  const heatingOnly = Boolean(opts.heatingOnly);
  const match = (item: ChainBoardCardItem): boolean => {
    if (heatingOnly && !isChainHeating(item)) return false;
    if (!q) return true;
    const hay = [
      item.slug,
      item.display_name,
      item.display_name_zh,
      item.chain_type,
      item.handle,
      item.one_liner_zh,
      item.ignition_reason_zh,
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  };
  return {
    mature_active: columns.mature_active.filter(match),
    upcoming_mainnet: columns.upcoming_mainnet.filter(match),
    newly_discovered: columns.newly_discovered.filter(match),
  };
}

export function filterLaunchpadBoardColumns(
  columns: LaunchpadBoardColumns,
  opts: { chain?: string; q?: string; unreadOnly?: boolean } = {},
): LaunchpadBoardColumns {
  const chain = String(opts.chain || 'all').trim().toLowerCase();
  const q = String(opts.q || '').trim().toLowerCase();
  const unreadOnly = Boolean(opts.unreadOnly);
  const match = (item: LaunchpadBoardCardItem): boolean => {
    if (unreadOnly && !item.is_unread) return false;
    if (chain && chain !== 'all' && item.ecosystem.trim().toLowerCase() !== chain) return false;
    if (!q) return true;
    const hay = [
      item.handle,
      item.name,
      item.ecosystem,
      item.one_liner_zh,
      item.latest_mode_event?.mode_name || '',
      item.latest_mode_event?.summary_zh || '',
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  };
  return {
    mature_live: columns.mature_live.filter(match),
    upcoming_launch: columns.upcoming_launch.filter(match),
    newly_discovered: columns.newly_discovered.filter(match),
  };
}

export function formatMilestoneSummary(
  milestone: string | LaunchpadBoardMilestone | null | undefined,
): string {
  if (!milestone) return '';
  if (typeof milestone === 'string') return milestone.trim();
  const parts = [milestone.title || milestone.label || '', milestone.date || '']
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.join(' · ');
}

export function formatTvlUsd(usd: number | null | undefined): string {
  if (usd === null || usd === undefined || !Number.isFinite(usd) || usd <= 0) return '—';
  if (usd >= 1_000_000_000) return `$${(usd / 1_000_000_000).toFixed(2)}B`;
  if (usd >= 1_000_000) return `$${(usd / 1_000_000).toFixed(1)}M`;
  if (usd >= 1_000) return `$${(usd / 1_000).toFixed(0)}K`;
  return `$${Math.round(usd)}`;
}

export function formatTvlChangePct(pct: number | null | undefined): string {
  if (pct === null || pct === undefined || !Number.isFinite(pct)) return '';
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}

export function resolveChainLaunchpadSlug(
  item: Pick<ChainBoardCardItem, 'slug' | 'filter_query'>,
): string {
  const fq = String(item.filter_query || '').trim();
  if (fq) {
    const clean = fq.startsWith('?') ? fq.slice(1) : fq;
    const params = new URLSearchParams(clean);
    const fromQuery = (params.get('chain') || '').trim().toLowerCase();
    if (fromQuery) return fromQuery;
  }
  return String(item.slug || '').trim().toLowerCase();
}

export function buildChainLaunchpadsHref(
  item: Pick<ChainBoardCardItem, 'slug' | 'filter_query'>,
): string {
  const slug = resolveChainLaunchpadSlug(item);
  return slug ? `/?tab=launchpads&chain=${encodeURIComponent(slug)}` : '/?tab=launchpads';
}

export function getChainSignalLampMeta(lamp: ChainSignalLamp): {
  label: string;
  isHot: boolean;
  isActive: boolean;
  dotClass: string;
  badgeClass: string;
} {
  if (lamp === 'hot') {
    return {
      label: '爆发升温',
      isHot: true,
      isActive: true,
      dotClass: 'bg-[var(--rose)]',
      badgeClass: 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]',
    };
  }
  if (lamp === 'warm') {
    return {
      label: '温和升温',
      isHot: false,
      isActive: true,
      dotClass: 'bg-[var(--amber)]',
      badgeClass: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
    };
  }
  return {
    label: '平稳',
    isHot: false,
    isActive: false,
    dotClass: 'bg-[var(--muted-2)]',
    badgeClass: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border-soft)]',
  };
}

export function getChainTypeLabel(chainType?: string | null): string {
  const raw = String(chainType || '').trim();
  if (!raw) return '生态';
  const low = raw.toLowerCase();
  if (low === 'l1') return 'L1';
  if (low === 'l2') return 'L2';
  if (low === 'appchain') return 'AppChain';
  if (low === 'ecosystem') return '生态';
  return raw;
}
