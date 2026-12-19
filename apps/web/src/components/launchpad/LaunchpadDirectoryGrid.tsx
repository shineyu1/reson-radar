import { ArrowUpRight, ExternalLink, Flame, Globe, RotateCcw, Search, Sparkles, X, Zap } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import {
  buildLaunchpadXUrl,
  formatLaunchpadChainLabel,
  getEventStageMeta,
  getTierMeta,
  resolveLaunchpadEventTime,
} from '../../lib/launchpad-helpers';
import type { LaunchpadChainFacet, LaunchpadDirectoryItem } from '../../types/launchpad';
import { LaunchpadChainFilterBar } from './LaunchpadChainFilterBar';

export interface LaunchpadDirectoryGridProps {
  items: LaunchpadDirectoryItem[];
  totalCount: number;
  headCount: number;
  emergingCount?: number;
  chainFacets: LaunchpadChainFacet[];
  selectedChain: string;
  selectedId: string | null;
  searchQuery: string;
  headOnly: boolean;
  loading: boolean;
  hasActiveFilter: boolean;
  onSelectChain: (chain: string) => void;
  onSearchChange: (q: string) => void;
  onToggleHeadOnly: () => void;
  onSelectLaunchpad: (id: string) => void;
  onResetFilters: () => void;
}

export function LaunchpadDirectoryGrid({
  items,
  totalCount,
  headCount,
  emergingCount,
  chainFacets,
  selectedChain,
  selectedId,
  searchQuery,
  headOnly,
  loading,
  hasActiveFilter,
  onSelectChain,
  onSearchChange,
  onToggleHeadOnly,
  onSelectLaunchpad,
  onResetFilters,
}: LaunchpadDirectoryGridProps) {
  const emergingItems = headOnly
    ? []
    : items.filter((it) => Boolean(it.is_emerging || it.tier === 'emerging'));
  const watchlistItems = items.filter((it) => !(it.is_emerging || it.tier === 'emerging'));
  const resolvedEmergingCount =
    typeof emergingCount === 'number' && emergingCount > 0 ? emergingCount : emergingItems.length;

  const renderCard = (item: LaunchpadDirectoryItem) => {
    const active = selectedId === item.id;
    const isEmerging = Boolean(item.is_emerging || item.tier === 'emerging');
    const tierMeta = getTierMeta(isEmerging ? 'emerging' : item.tier);
    const xUrl = buildLaunchpadXUrl(item.x_handle);
    const webUrl = safeExternalUrl(item.website);
    const visibleModes = item.known_modes.slice(0, 4);
    const extraModes = Math.max(0, item.known_modes.length - visibleModes.length);
    const latest = item.latest_event;
    const hasRecentActivity = item.events_7d_count > 0 && latest;
    const latestStage = latest ? getEventStageMeta(latest.event_stage, latest.event_kind, latest) : null;
    const mentions72h = item.mentions_72h_scouts ?? 0;

    return (
      <article
        key={item.id}
        role="button"
        tabIndex={0}
        data-testid={`launchpad-row-${item.id}`}
        data-emerging={isEmerging ? 'true' : 'false'}
        onClick={() => onSelectLaunchpad(item.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelectLaunchpad(item.id);
          }
        }}
        className={`group relative rounded-xl border p-3.5 flex flex-col justify-between gap-3 cursor-pointer transition-colors ar-ease min-w-0 ${
          active
            ? 'border-[var(--selected-border)] bg-[var(--selected)] shadow-[var(--shadow-sm)]'
            : isEmerging
              ? 'border-[var(--btc-border)]/75 bg-[var(--surface)] hover:border-[var(--btc-border)] hover:bg-[var(--btc-hover)]'
              : hasRecentActivity
                ? 'border-[var(--green-border)]/70 bg-[var(--surface)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)]'
                : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)]/80 hover:bg-[var(--hover)]'
        }`}
      >
        <div className="space-y-2.5 min-w-0">
          <div className="flex items-start justify-between gap-2 min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <Avatar
                src={item.avatar_url}
                handle={item.x_handle}
                name={item.name}
                size={30}
                rounded="full"
              />
              <h3 className="text-[14.5px] font-bold tracking-[-0.015em] text-[var(--ink)] group-hover:text-[var(--brand)] ar-ease truncate">
                {item.name}
              </h3>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {isEmerging && item.grade && (
                <span className="inline-flex items-center rounded-md border border-[var(--green-border)] bg-[var(--green-soft)] px-1.5 py-0.5 text-[10px] font-bold mono-num text-[var(--green)] leading-none">
                  {item.grade}
                </span>
              )}
              {isEmerging ? (
                <span
                  data-testid={`launchpad-emerging-badge-${item.id}`}
                  className="inline-flex items-center gap-1 rounded-full border border-[var(--btc-border)] bg-[var(--btc-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--btc-ink)]"
                >
                  <Sparkles size={10} strokeWidth={2.2} className="shrink-0 text-[var(--btc)]" />
                  <span>新链黑马</span>
                </span>
              ) : item.tier === 'head' ? (
                <span
                  className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold shrink-0 ${tierMeta.badgeClass}`}
                >
                  {tierMeta.label}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {item.chains.slice(0, 3).map((slug) => {
              const cLabel = formatLaunchpadChainLabel(slug, chainFacets);
              return (
                <span
                  key={slug}
                  className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-2)]"
                >
                  <ChainIcon slug={slug} name={cLabel} size={12} />
                  <span>{cLabel}</span>
                </span>
              );
            })}
            {item.chains.length > 3 && (
              <span className="text-[10.5px] text-[var(--muted)] mono-num">
                +{item.chains.length - 3}
              </span>
            )}
            {mentions72h > 0 && (
              <span
                data-testid={`launchpad-mentions-badge-${item.id}`}
                title={item.playing_now_reason_zh || `近 72h 有 ${mentions72h} 位博主讨论`}
                className="inline-flex items-center gap-1 rounded-full border border-[var(--btc-border)] bg-[var(--btc-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--btc-ink)] max-w-full"
              >
                <Flame size={10.5} strokeWidth={2.2} className="shrink-0 text-[var(--btc)]" aria-hidden="true" />
                <span className="truncate">
                  <span className="mono-num">{mentions72h}</span> 位博主近72h在聊
                </span>
              </span>
            )}
          </div>

          {isEmerging && item.one_liner_zh && (
            <p className="text-[12px] text-[var(--ink-2)] leading-relaxed line-clamp-2 break-words">
              {item.one_liner_zh}
            </p>
          )}

          {hasRecentActivity && latest && latestStage && (
            <div
              data-testid={`launchpad-card-activity-${item.id}`}
              className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)]/75 px-2.5 py-2 space-y-1 min-w-0"
            >
              <div className="flex items-center justify-between gap-1.5 min-w-0">
                <span className="text-[12px] font-semibold text-[var(--ink)] truncate">
                  {latest.mode_name || '新模式异动'}
                </span>
                <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${latestStage.badgeClass}`}>
                  {latestStage.badgeLabel}
                </span>
              </div>
              <p className="text-[11.5px] text-[var(--ink-2)] truncate">
                {latest.summary_zh || '捕获新发射机制动态'}
              </p>
              <div className="text-[10.5px] text-[var(--muted)] mono-num">
                {formatRelativeTime(resolveLaunchpadEventTime(latest), 'zh')}
                {item.events_7d_count > 1 ? ` · 近7日 ${item.events_7d_count} 条` : ''}
              </div>
            </div>
          )}

          {visibleModes.length > 0 && (
            <div className="flex flex-wrap items-center gap-1">
              {visibleModes.map((mode) => (
                <span
                  key={mode}
                  className="rounded-md bg-[var(--surface-sub)]/90 border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]"
                >
                  {mode}
                </span>
              ))}
              {extraModes > 0 && (
                <span className="text-[10.5px] text-[var(--muted)] mono-num">+{extraModes}</span>
              )}
            </div>
          )}
        </div>

        <div className="pt-2.5 border-t border-[var(--border-soft)] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {xUrl && (
              <a
                href={xUrl}
                target="_blank"
                rel="noopener noreferrer"
                title={`访问 @${item.x_handle.replace(/^@+/, '')} 官推`}
                onClick={(e) => e.stopPropagation()}
                className="h-7 px-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
              >
                <span>𝕏</span>
                <ExternalLink size={10} />
              </a>
            )}
            {webUrl && (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                title="访问官网"
                onClick={(e) => e.stopPropagation()}
                className="h-7 px-2 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
              >
                <Globe size={11} />
                <span>官网</span>
              </a>
            )}
          </div>

          <span className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--muted)] group-hover:text-[var(--brand)] ar-ease">
            <span>查看档案</span>
            <ArrowUpRight size={12} />
          </span>
        </div>
      </article>
    );
  };

  return (
    <section
      data-testid="launchpad-directory-section"
      className="px-3.5 sm:px-5 pt-3.5 pb-8 space-y-4 min-w-0"
    >
      {/* Top Filter Bar: Search + Head-Only Switch + Scrollable Chain Pills */}
      <div className="space-y-2.5 min-w-0">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="relative flex-1 min-w-0">
            <Search
              size={14}
              strokeWidth={1.8}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-[var(--muted)]"
            />
            <input
              type="text"
              value={searchQuery}
              data-testid="launchpad-search-input"
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="搜索发射台名称、公链、@官推或已知历史模式…"
              className="w-full h-9 pl-9 pr-8 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/65 focus:bg-[var(--surface)] focus:border-[var(--brand-border)] focus:outline-none text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] ar-ease"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => onSearchChange('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 rounded-md text-[var(--muted)] hover:text-[var(--ink)] hover:bg-[var(--hover)] inline-flex items-center justify-center"
              >
                <X size={13} />
              </button>
            )}
          </div>

          <button
            type="button"
            data-testid="launchpad-head-only-toggle"
            aria-pressed={headOnly}
            onClick={onToggleHeadOnly}
            className={`h-9 px-3 rounded-xl border text-[12px] font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap active:scale-[0.98] ar-ease shrink-0 ${
              headOnly
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] shadow-[0_0_0_1px_var(--brand-border)]'
                : 'border-[var(--border)] bg-[var(--surface-sub)]/65 text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)]'
            }`}
          >
            <Zap size={13} strokeWidth={2} className={headOnly ? 'text-[var(--brand)]' : 'text-[var(--muted)]'} />
            <span>只看头部精细台 ({headCount})</span>
          </button>
        </div>

        {/* Scrollable Chain Pills (overflow-x-auto) */}
        <div className="overflow-x-auto no-scrollbar">
          <LaunchpadChainFilterBar
            chainFacets={chainFacets}
            selectedChain={selectedChain}
            totalCount={totalCount}
            onSelectChain={onSelectChain}
          />
        </div>
      </div>

      {/* 3-Column High-Craft Card Grid */}
      {loading && items.length === 0 ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            <div
              key={i}
              className="h-[164px] rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 animate-pulse"
            />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="launchpad-directory-empty"
          className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-sub)]/40 py-10 px-4 text-center space-y-2.5"
        >
          <div className="text-[13.5px] font-semibold text-[var(--ink)]">未找到匹配的发射台</div>
          <p className="text-[12px] text-[var(--muted)]">
            尝试切换其他公链、关闭「只看头部精细台」或清空关键词。
          </p>
          {hasActiveFilter && (
            <button
              type="button"
              onClick={onResetFilters}
              className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1.5 ar-ease"
            >
              <RotateCcw size={12.5} />
              <span>重置筛选条件</span>
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-5 min-w-0">
          {emergingItems.length > 0 && (
            <div data-testid="launchpad-emerging-section" className="space-y-2.5 min-w-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 min-w-0">
                  <span className="h-6 w-6 rounded-lg border border-[var(--btc-border)] bg-[var(--btc-soft)] text-[var(--btc)] inline-flex items-center justify-center shrink-0">
                    <Sparkles size={13} strokeWidth={2.1} />
                  </span>
                  <h2 className="text-[13.5px] font-bold tracking-[-0.01em] text-[var(--ink)]">
                    新链黑马发射台
                  </h2>
                  <span
                    data-testid="launchpad-emerging-count"
                    className="rounded-full border border-[var(--btc-border)] bg-[var(--btc-soft)] px-2 py-0.5 text-[10.5px] font-semibold mono-num text-[var(--btc-ink)] leading-none"
                  >
                    {resolvedEmergingCount}
                  </span>
                </div>
                <span className="text-[11.5px] text-[var(--muted)]">
                  雷达从新链生态实时发现的 S/A 级新兴发射台
                </span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                {emergingItems.map(renderCard)}
              </div>
            </div>
          )}

          {watchlistItems.length > 0 && (
            <div className="space-y-2.5 min-w-0">
              {emergingItems.length > 0 && (
                <div className="flex items-center justify-between gap-2 pt-1 border-t border-[var(--border-soft)]">
                  <h2 className="text-[12.5px] font-semibold text-[var(--muted)]">
                    全链监控清单 ({watchlistItems.length})
                  </h2>
                </div>
              )}

              <div
                data-testid="launchpad-directory-list"
                className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3"
              >
                {watchlistItems.map(renderCard)}
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
