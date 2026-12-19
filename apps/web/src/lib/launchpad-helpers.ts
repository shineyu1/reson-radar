/**
 * Pure presentation & filtering helpers for the Launchpad Monitor section.
 * Zero DOM / React / network dependencies — fully testable in Node.
 */

import type {
  LaunchpadChainFacet,
  LaunchpadDirectoryItem,
  LaunchpadEventItem,
  LaunchpadEventKind,
  LaunchpadEventStage,
  LaunchpadEventStageFilter,
  LaunchpadHealthStatus,
  LaunchpadSourceChannel,
  LaunchpadTier,
  LaunchpadTierFilter,
  LaunchpadWatchState,
} from '../types/launchpad';

const CHAIN_LABEL_FALLBACK: Record<string, string> = {
  solana: 'Solana',
  bsc: 'BNB Chain',
  elysium: 'Elysium',
  robinhood: 'Robinhood Chain',
  base: 'Base',
  ethereum: 'Ethereum',
  monad: 'Monad',
  xlayer: 'X Layer',
  arc: 'Arc',
  hyperevm: 'HyperEVM',
  megaeth: 'MegaETH',
  starknet: 'Starknet',
  rise: 'RISE',
  abstract: 'Abstract',
  sui: 'Sui',
  ton: 'TON',
  berachain: 'Berachain',
  aptos: 'Aptos',
  multi: '多链',
  unknown: '链待定',
  unannounced: '链待定',
  unknown_chain: '链待定',
};

export function formatLaunchpadChainLabel(slug: string, facets?: LaunchpadChainFacet[]): string {
  const key = String(slug || '').trim().toLowerCase();
  if (!key || key === 'all') return '全部公链';
  const hit = facets?.find((f) => f.slug.toLowerCase() === key);
  if (hit?.label) return hit.label;
  return CHAIN_LABEL_FALLBACK[key] ?? slug;
}

export function getEventStageMeta(
  stage: LaunchpadEventStage,
  eventKind?: LaunchpadEventKind | string,
  evLike?: Pick<LaunchpadEventItem, 'event_stage' | 'event_kind' | 'mode_name' | 'summary_zh' | 'raw_text'>,
): {
  label: string;
  badgeLabel: string;
  badgeClass: string;
  dotClass: string;
} {
  const isMig =
    eventKind === 'rule_or_migration' ||
    (evLike ? isLaunchpadRuleMigrationEvent(evLike) : false);
  if (isMig) {
    return {
      label: '规则迁移',
      badgeLabel: '⚠️ 规则迁移',
      badgeClass: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
      dotClass: 'bg-[var(--amber)]',
    };
  }
  if (stage === 'live') {
    return {
      label: '刚刚上线',
      badgeLabel: '🚀 刚刚上线',
      badgeClass: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
      dotClass: 'bg-[var(--green)]',
    };
  }
  return {
    label: '提前预告',
    badgeLabel: '⏰ 提前预告',
    badgeClass: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
    dotClass: 'bg-[var(--amber)]',
  };
}

export function getSourceChannelLabel(channel: LaunchpadSourceChannel | string): string {
  switch (String(channel || '').trim().toLowerCase()) {
    case 'x_founder':
      return '🕵️ 创始人剧透';
    case 'api_probe':
      return '精细探针';
    case 'x_official':
      return '官推';
    case 'github':
      return 'GitHub';
    case 'site_diff':
      return '官网变更';
    case 'endorsement_edges':
      return '聪明钱关注';
    case 'scout_mentions':
      return '猎手提及';
    case 'official_product':
      return '官方产品入口';
    case 'defillama':
      return 'DefiLlama 链上实绩';
    case 'official_docs':
      return '官方文档';
    case 'mainnet_explorer':
      return '主网浏览器';
    case 'watchlist':
      return '收录清单';
    case 'user_action':
      return '个人追踪';
    default:
      return '雷达捕获';
  }
}

export function getSourceChannelBadge(channel: LaunchpadSourceChannel | string): {
  label: string;
  badgeClass: string;
  isFounder: boolean;
} {
  switch (channel) {
    case 'x_founder':
      return {
        label: '🕵️ 创始人剧透',
        badgeClass: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)] font-semibold',
        isFounder: true,
      };
    case 'api_probe':
      return {
        label: '⚡ 精细探针',
        badgeClass: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)] font-medium',
        isFounder: false,
      };
    case 'x_official':
      return {
        label: '官推',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border-soft)] font-medium',
        isFounder: false,
      };
    case 'github':
      return {
        label: 'GitHub',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border-soft)] font-medium',
        isFounder: false,
      };
    case 'site_diff':
      return {
        label: '官网变更',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border-soft)] font-medium',
        isFounder: false,
      };
    default:
      return {
        label: '雷达捕获',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border-soft)] font-medium',
        isFounder: false,
      };
  }
}

export function getHealthStatusMeta(status: LaunchpadHealthStatus | string): {
  label: string;
  dotClass: string;
  textClass: string;
} {
  switch (status) {
    case 'ok':
      return {
        label: '正常巡检',
        dotClass: 'bg-[var(--green)]',
        textClass: 'text-[var(--green)]',
      };
    case 'degraded':
      return {
        label: '巡检波动',
        dotClass: 'bg-[var(--rose)]',
        textClass: 'text-[var(--rose)]',
      };
    case 'rate_limited':
      return {
        label: '限流降频',
        dotClass: 'bg-[var(--amber)]',
        textClass: 'text-[var(--amber-ink)]',
      };
    default:
      return {
        label: '待首次巡检',
        dotClass: 'bg-[var(--muted-2)]',
        textClass: 'text-[var(--muted)]',
      };
  }
}

export function getProbeStatusMeta(status: string): {
  label: string;
  dotClass: string;
  badgeClass: string;
} {
  switch (status) {
    case 'ok':
      return {
        label: '正常',
        dotClass: 'bg-[var(--green)]',
        badgeClass: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
      };
    case 'unsupported':
      return {
        label: '未支持/已跳过',
        dotClass: 'bg-[var(--muted-2)]',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]',
      };
    case 'error':
    case 'degraded':
      return {
        label: '异常',
        dotClass: 'bg-[var(--rose)]',
        badgeClass: 'bg-[var(--rose-soft)] text-[var(--rose)] border-[var(--rose-border)]',
      };
    default:
      return {
        label: '待巡检',
        dotClass: 'bg-[var(--muted-2)]',
        badgeClass: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]',
      };
  }
}

export function getTierMeta(tier: LaunchpadTier): {
  label: string;
  badgeClass: string;
} {
  if (tier === 'head') {
    return {
      label: '⚡ 头部精细',
      badgeClass: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
    };
  }
  if (tier === 'emerging') {
    return {
      label: '✨ 新链黑马',
      badgeClass: 'bg-[var(--btc-soft)] text-[var(--btc-ink)] border-[var(--btc-border)]',
    };
  }
  return {
    label: '📡 全链轻雷达',
    badgeClass: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]',
  };
}

export function buildLaunchpadXUrl(handle?: string | null): string | null {
  const clean = String(handle || '').trim().replace(/^@+/, '');
  if (!clean) return null;
  return `https://x.com/${encodeURIComponent(clean)}`;
}

export function buildLaunchpadGithubUrl(org?: string | null): string | null {
  const clean = String(org || '').trim().replace(/^@+/, '');
  if (!clean) return null;
  if (/^https?:\/\//i.test(clean)) return clean;
  return `https://github.com/${encodeURIComponent(clean)}`;
}

export function resolveLaunchpadEventTime(
  ev?: Pick<LaunchpadEventItem, 'published_at' | 'detected_at'> | null,
): string {
  if (!ev) return '';
  return String(ev.published_at || ev.detected_at || '').trim();
}

/**
 * Formats an ISO timestamp in the user's local timezone (annotated as 北京时间 when UTC+8).
 * Never displays raw UTC timestamps to end users.
 */
export function formatLaunchpadLocalTime(iso?: string | null): string {
  const raw = String(iso || '').trim();
  if (!raw) return '未知';
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms)) return '未知';
  const d = new Date(ms);
  const offsetMin = -d.getTimezoneOffset();
  const tzTag = offsetMin === 480
    ? '北京时间'
    : `GMT${offsetMin >= 0 ? '+' : '-'}${Math.floor(Math.abs(offsetMin) / 60)}`;
  const pad = (n: number) => String(n).padStart(2, '0');
  const text = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return `${tzTag} ${text}`;
}

export function resolveLatestPollTime(state?: LaunchpadWatchState | null): string | null {
  if (!state) return null;
  const candidates = [state.last_probe_polled_at, state.last_x_polled_at, state.updated_at]
    .map((iso) => ({ iso, ms: iso ? Date.parse(iso) : NaN }))
    .filter((entry) => Number.isFinite(entry.ms));
  if (candidates.length === 0) return null;
  candidates.sort((a, b) => b.ms - a.ms);
  return candidates[0].iso;
}

export function filterLaunchpadItems(
  items: LaunchpadDirectoryItem[],
  opts: { chain?: string; tier?: LaunchpadTierFilter; q?: string },
): LaunchpadDirectoryItem[] {
  const chain = String(opts.chain || 'all').trim().toLowerCase();
  const tier = opts.tier || 'all';
  const q = String(opts.q || '').trim().toLowerCase();

  return items.filter((item) => {
    if (chain && chain !== 'all') {
      const hasChain = item.chains.some((c) => c.toLowerCase() === chain);
      if (!hasChain) return false;
    }
    if (tier === 'head' || tier === 'standard' || tier === 'emerging') {
      if (item.tier !== tier) return false;
    }
    if (q) {
      const hay = [
        item.id,
        item.name,
        item.x_handle,
        item.one_liner_zh || '',
        ...item.chains,
        ...item.known_modes,
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

const RULE_MIGRATION_RE =
  /迁移|停工|停用|下线|弃用|规则迁移|工厂迁移|migrat|sunset|deprecat|clocks?\s*out|retir(?:e|ing|ed)|wind(?:ing)?\s+down|shut(?:ting)?\s+down\s+(?:v\d|old|legacy)/i;

export function isLaunchpadRuleMigrationEvent(
  ev: Pick<LaunchpadEventItem, 'event_stage' | 'event_kind' | 'mode_name' | 'summary_zh' | 'raw_text'>,
): boolean {
  if (ev.event_kind === 'rule_or_migration') return true;
  if ((ev.event_stage as string) === 'migration') return true;
  const text = `${ev.mode_name || ''} ${ev.summary_zh || ''} ${ev.raw_text || ''}`;
  return RULE_MIGRATION_RE.test(text);
}

export function filterLaunchpadEvents(
  events: LaunchpadEventItem[],
  opts: { chain?: string; stage?: LaunchpadEventStageFilter; tier?: LaunchpadTierFilter },
): LaunchpadEventItem[] {
  const chain = String(opts.chain || 'all').trim().toLowerCase();
  const stage = opts.stage || 'all';
  const tier = opts.tier || 'all';

  return events.filter((ev) => {
    if (chain && chain !== 'all' && ev.chain.toLowerCase() !== chain) return false;
    const isMig = isLaunchpadRuleMigrationEvent(ev);
    if (stage === 'migration') {
      if (!isMig) return false;
    } else if (stage === 'live') {
      if (isMig || ev.event_stage !== 'live') return false;
    } else if (stage === 'teaser') {
      if (isMig || ev.event_stage !== 'teaser') return false;
    }
    if ((tier === 'head' || tier === 'standard') && ev.tier !== tier) return false;
    return true;
  });
}
