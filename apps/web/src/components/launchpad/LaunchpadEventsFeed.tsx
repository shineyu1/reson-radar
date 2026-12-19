import { ArrowUpRight, ExternalLink, Radio, Zap } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import {
  formatLaunchpadChainLabel,
  getEventStageMeta,
  getSourceChannelBadge,
  resolveLaunchpadEventTime,
} from '../../lib/launchpad-helpers';
import type {
  LaunchpadChainFacet,
  LaunchpadEventItem,
  LaunchpadEventsDays,
  LaunchpadEventStageFilter,
} from '../../types/launchpad';

export interface LaunchpadEventsFeedProps {
  events: LaunchpadEventItem[];
  selectedEventId: string | null;
  stage: LaunchpadEventStageFilter;
  days: LaunchpadEventsDays;
  chain: string;
  headOnly: boolean;
  chainFacets: LaunchpadChainFacet[];
  loading: boolean;
  onStageChange: (stage: LaunchpadEventStageFilter) => void;
  onDaysChange: (days: LaunchpadEventsDays) => void;
  onChainChange: (chain: string) => void;
  onToggleHeadOnly: () => void;
  onSelectEvent: (ev: LaunchpadEventItem) => void;
}

const STAGE_PILLS: Array<{ key: LaunchpadEventStageFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'live', label: '🆕 刚刚上线' },
  { key: 'teaser', label: '⏰ 提前预告' },
  { key: 'migration', label: '⚠️ 规则迁移' },
];

const DAYS_OPTIONS: Array<{ value: LaunchpadEventsDays; label: string }> = [
  { value: 1, label: '24h' },
  { value: 7, label: '7天' },
  { value: 14, label: '14天' },
];

export function LaunchpadEventsFeed({
  events,
  selectedEventId,
  stage,
  days,
  chain,
  headOnly,
  chainFacets,
  loading,
  onStageChange,
  onDaysChange,
  onChainChange,
  onToggleHeadOnly,
  onSelectEvent,
}: LaunchpadEventsFeedProps) {
  return (
    <section
      data-testid="launchpad-events-section"
      className="flex flex-col min-w-0 min-h-full"
    >
      {/* Minimalist Single-Row Filter Bar */}
      <div
        data-testid="launchpad-events-filter-bar"
        className="sticky top-0 z-10 border-b border-[var(--border-soft)] bg-[var(--surface)]/95 backdrop-blur-sm px-3.5 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2"
      >
        {/* Stage Pills */}
        <div
          role="tablist"
          aria-label="动态阶段筛选"
          className="inline-flex items-center rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5"
        >
          {STAGE_PILLS.map((pill) => {
            const active = stage === pill.key;
            return (
              <button
                key={pill.key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`launchpad-stage-tab-${pill.key}`}
                onClick={() => onStageChange(pill.key)}
                className={`h-7 px-2.5 rounded-lg text-[12px] whitespace-nowrap ar-ease ${
                  active
                    ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
        </div>

        {/* Right: Head-Only Switch + Days Window + Chain Dropdown */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 min-w-0">
          <button
            type="button"
            data-testid="launchpad-events-head-only-toggle"
            aria-pressed={headOnly}
            onClick={onToggleHeadOnly}
            title={headOnly ? '当前仅看头部发射台动态，点击恢复全量' : '点击仅看头部精细监控发射台动态'}
            className={`h-7 px-2.5 rounded-lg border text-[11.5px] font-semibold inline-flex items-center gap-1 whitespace-nowrap active:scale-[0.98] ar-ease shrink-0 ${
              headOnly
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)] shadow-[var(--shadow-sm)]'
                : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)] hover:bg-[var(--hover)]'
            }`}
          >
            <Zap size={11.5} strokeWidth={2.1} className={headOnly ? 'text-[var(--brand)]' : 'text-[var(--muted)]'} />
            <span>仅看头部</span>
          </button>

          <div
            role="group"
            aria-label="时间窗切换"
            data-testid="launchpad-days-switcher"
            className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 gap-0.5 shrink-0"
          >
            {DAYS_OPTIONS.map((opt) => {
              const active = days === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={active}
                  data-testid={`launchpad-days-btn-${opt.value}`}
                  onClick={() => onDaysChange(opt.value)}
                  className={`h-6 px-2 rounded-md text-[11.5px] mono-num whitespace-nowrap ar-ease ${
                    active
                      ? 'bg-[var(--surface)] text-[var(--ink)] font-semibold shadow-[var(--shadow-sm)]'
                      : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <select
            aria-label="按公链筛选动态"
            data-testid="launchpad-events-chain-select"
            value={chain}
            onChange={(e) => onChainChange(e.target.value)}
            className="h-7 px-2 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] font-medium text-[var(--ink-2)] focus:outline-none focus:border-[var(--brand-border)] max-w-[136px] truncate"
          >
            <option value="all">全部公链</option>
            {chain !== 'all' && !chainFacets.some((f) => f.slug.toLowerCase() === chain.toLowerCase()) && (
              <option value={chain}>{formatLaunchpadChainLabel(chain, chainFacets)}</option>
            )}
            {chainFacets.map((f) => (
              <option key={f.slug} value={f.slug}>
                {f.label}
                {f.events_7d_count > 0 ? ` (${f.events_7d_count})` : ''}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Intel Stream Body */}
      <div className="px-3.5 sm:px-5 py-3.5 space-y-2.5 flex-1">
        {loading && events.length === 0 ? (
          <div className="space-y-2.5">
            {[0, 1, 2, 3].map((i) => (
              <div
                key={i}
                className="h-[132px] rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 animate-pulse"
              />
            ))}
          </div>
        ) : events.length === 0 ? (
          <div
            data-testid="launchpad-events-empty"
            className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-sub)]/45 px-5 py-10 flex flex-col items-center justify-center gap-3 text-center"
          >
            <div className="relative h-11 w-11 rounded-full bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center">
              <Radio size={19} strokeWidth={1.8} />
              <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--green)] ring-2 ring-[var(--surface)]" />
            </div>
            <div className="space-y-1 max-w-md">
              <div className="text-[14px] font-semibold text-[var(--ink)]">
                全链雷达实时监控中 · 暂无新模式异动
              </div>
              <p className="text-[12px] text-[var(--muted)] leading-relaxed">
                头部精细探针与官推/创始人雷达持续巡检中。一旦捕获新发射机制上线或抢跑预告，将第一时间在此推送。
              </p>
            </div>
            {days < 14 && (
              <button
                type="button"
                onClick={() => onDaysChange(14)}
                className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--brand)] ar-ease"
              >
                切换查看近 14 天动态
              </button>
            )}
          </div>
        ) : (
          <div data-testid="launchpad-events-list" className="space-y-2.5">
            {events.map((ev) => {
              const selected = selectedEventId === ev.id;
              const isLive = ev.event_stage === 'live' && ev.event_kind !== 'rule_or_migration';
              const isFounder = ev.source_channel === 'x_founder';
              const stageMeta = getEventStageMeta(ev.event_stage, ev.event_kind, ev);
              const channelBadge = getSourceChannelBadge(ev.source_channel);
              const chainLabel = formatLaunchpadChainLabel(ev.chain, chainFacets);
              const webUrl = safeExternalUrl(ev.website);
              const sourceUrl = safeExternalUrl(ev.source_url);
              const relTime = formatRelativeTime(resolveLaunchpadEventTime(ev), 'zh');

              return (
                <article
                  key={ev.id}
                  role="button"
                  tabIndex={0}
                  data-testid={`launchpad-event-card-${ev.id}`}
                  data-stage={ev.event_stage}
                  onClick={() => onSelectEvent(ev)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectEvent(ev);
                    }
                  }}
                  className={`group relative rounded-xl border p-3.5 sm:p-4 cursor-pointer transition-colors ar-ease min-w-0 ${
                    selected
                      ? 'border-[var(--selected-border)] bg-[var(--selected)] shadow-[var(--shadow-sm)]'
                      : isLive
                        ? 'border-[var(--green-border)]/65 bg-[var(--surface)] hover:border-[var(--green-border)] hover:bg-[var(--hover)]'
                        : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--amber-border)] hover:bg-[var(--hover)]'
                  }`}
                >
                  {selected && (
                    <span
                      aria-hidden="true"
                      className="absolute left-0 top-3 bottom-3 w-[3px] rounded-r-full bg-[var(--selected-rail)]"
                    />
                  )}

                  {/* Top Meta Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <Avatar
                        src={ev.avatar_url}
                        handle={ev.x_handle}
                        name={ev.launchpad_name}
                        size={24}
                        rounded="full"
                      />
                      <span className="text-[13.5px] font-semibold text-[var(--ink)] truncate group-hover:text-[var(--brand)] ar-ease">
                        {ev.launchpad_name}
                      </span>
                      <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--muted)] shrink-0">
                        <ChainIcon slug={ev.chain} name={chainLabel} size={12} />
                        <span>{chainLabel}</span>
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                      <span
                        className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${stageMeta.badgeClass}`}
                      >
                        {stageMeta.badgeLabel}
                      </span>
                      {isFounder && (
                        <span
                          data-testid={`launchpad-founder-badge-${ev.id}`}
                          className="inline-flex items-center rounded-full border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--amber-ink)]"
                        >
                          🕵️ 创始人剧透
                        </span>
                      )}
                      <span className="text-[11px] text-[var(--muted)] mono-num">{relTime}</span>
                    </div>
                  </div>

                  {/* Mode Title + Core Summary (Live: 1-2 lines fast scan; Teaser: full breakdown) */}
                  <div className="mt-2.5 space-y-1.5 min-w-0">
                    <h3 className="text-[15px] font-bold tracking-[-0.015em] text-[var(--ink)] leading-snug break-words">
                      {ev.mode_name || '新发射模式'}
                    </h3>
                    <p
                      className={`text-[12.5px] text-[var(--ink-2)] leading-relaxed break-words ${
                        isLive ? 'line-clamp-2' : 'line-clamp-4'
                      }`}
                    >
                      {ev.summary_zh || '检测到发射台新模式结构或机制异动。'}
                    </p>
                  </div>

                  {/* Bottom Action Row */}
                  <div className="mt-3 pt-2.5 border-t border-[var(--border-soft)] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!isFounder && (
                        <span
                          className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-[10.5px] ${channelBadge.badgeClass}`}
                        >
                          {channelBadge.label}
                        </span>
                      )}
                      {ev.raw_text && (
                        <span className="text-[11px] text-[var(--muted)]">含原文对照</span>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      {sourceUrl && (
                        <a
                          href={sourceUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
                        >
                          <span>看原帖</span>
                          <ArrowUpRight size={11.5} />
                        </a>
                      )}

                      {isLive && webUrl ? (
                        <a
                          href={webUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`launchpad-snipe-cta-${ev.id}`}
                          onClick={(e) => e.stopPropagation()}
                          className="h-7 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] hover:opacity-92 text-[12px] font-semibold inline-flex items-center gap-1 shadow-[var(--shadow-sm)] active:scale-[0.98] ar-ease"
                        >
                          <span>🚀 直达官网</span>
                          <ExternalLink size={11.5} />
                        </a>
                      ) : webUrl ? (
                        <a
                          href={webUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[11.5px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1 ar-ease"
                        >
                          <span>官网</span>
                          <ExternalLink size={11} />
                        </a>
                      ) : null}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
