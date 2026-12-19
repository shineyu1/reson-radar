import { AlertTriangle, Bell, BellRing, ChevronLeft, ChevronRight, Clock, ExternalLink, Sparkles } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { formatLaunchpadChainLabel, formatLaunchpadLocalTime, getEventStageMeta, getSourceChannelLabel } from '../../lib/launchpad-helpers';
import { LaunchpadOverviewSections } from './LaunchpadOverviewSections';
import type {
  LaunchpadWorkbenchItemDto,
  LaunchpadWorkbenchResponse,
  LaunchpadWorkbenchTab,
} from '../../types/launchpad-workbench';

export interface LaunchpadWorkbenchListProps {
  activeTab: LaunchpadWorkbenchTab;
  items: LaunchpadWorkbenchItemDto[];
  recommended: LaunchpadWorkbenchItemDto[];
  overviewSections?: LaunchpadWorkbenchResponse['overview_sections'];
  newGroups?: LaunchpadWorkbenchResponse['new_groups'];
  selectedId: string | null;
  pagination: LaunchpadWorkbenchResponse['pagination'];
  loading: boolean;
  hasActiveFilters: boolean;
  onSelect: (item: LaunchpadWorkbenchItemDto) => void;
  onJumpTab: (tab: LaunchpadWorkbenchTab) => void;
  onToggleTrack: (item: LaunchpadWorkbenchItemDto) => void;
  onPageChange: (page: number) => void;
  onResetFilters: () => void;
}

function getReadinessBadge(it: LaunchpadWorkbenchItemDto): { label: string; cls: string } {
  const s = it.readiness.public_open_status;
  if (s === 'public_open') return { label: '主网已开放', cls: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]' };
  if (it.readiness.open_time_group === 'overdue_pending') return { label: '已过预告·待核', cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]' };
  if (s === 'waitlist_only') return { label: '仅邮箱候补', cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]' };
  if (s === 'testnet_only') return { label: '仅测试网', cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]' };
  if (s === 'announced_date') return { label: '已公布时间', cls: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]' };
  if (s === 'announced_window') return { label: '临近窗口线索', cls: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]' };
  return { label: '开放状态未知', cls: 'bg-[var(--surface-sub)] text-[var(--muted)] border-[var(--border)]' };
}

function getUpcomingGroupLabel(group: LaunchpadWorkbenchItemDto['readiness']['open_time_group']): string {
  if (group === 'exact_time') return '确定开放时间（升序）';
  if (group === 'window_clue') return '官方开放窗口线索';
  if (group === 'waitlist_only') return '候补 / 预约（开放日未定）';
  if (group === 'overdue_pending') return '已过预告时间 · 待核实';
  return '开放时间未知';
}

export function LaunchpadWorkbenchList({
  activeTab,
  items,
  recommended,
  overviewSections,
  newGroups,
  selectedId,
  pagination,
  loading,
  hasActiveFilters,
  onSelect,
  onJumpTab,
  onToggleTrack,
  onPageChange,
  onResetFilters,
}: LaunchpadWorkbenchListProps) {
  const showRecommended = pagination.page === 1 && recommended.length > 0 && activeTab !== 'tracked';
  const showOverviewLanes = activeTab === 'overview' && pagination.page === 1 && Boolean(overviewSections);

  const renderCard = (it: LaunchpadWorkbenchItemDto, compact = false) => {
    const selected = selectedId === it.id;
    const badge = getReadinessBadge(it);
    const webUrl = safeExternalUrl(it.website);
    const latestChange = it.recent_changes[0] ?? null;
    const evBadge = it.latest_event
      ? getEventStageMeta(
          it.latest_event.event_stage === 'teaser' ? 'teaser' : 'live',
          it.latest_event.event_kind,
        )
      : null;

    return (
      <article
        key={it.id}
        role="button"
        tabIndex={0}
        data-testid={`launchpad-card-${it.id}`}
        data-handle={it.x_handle}
        data-open-status={it.readiness.public_open_status}
        onClick={() => onSelect(it)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onSelect(it);
          }
        }}
        className={`group relative rounded-xl border p-3 cursor-pointer transition-colors ar-ease min-w-0 ${
          selected
            ? 'border-[var(--selected-border)] bg-[var(--selected)] shadow-[var(--shadow-sm)]'
            : 'border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)]'
        }`}
      >
        {selected && (
          <span aria-hidden="true" className="absolute left-0 top-2.5 bottom-2.5 w-[3px] rounded-r-full bg-[var(--selected-rail)]" />
        )}

        <div className="flex items-start justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <Avatar src={it.avatar_url} handle={it.x_handle} name={it.name} size={26} rounded="full" />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 flex-wrap">
                <span className="text-[13.5px] font-semibold text-[var(--ink)] truncate">{it.name}</span>
                {it.x_handle && (
                  <span className="text-[11px] text-[var(--muted)] truncate">@{it.x_handle}</span>
                )}
                <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                  <ChainIcon slug={it.primary_chain} name={it.primary_chain} size={11} />
                  <span>{formatLaunchpadChainLabel(it.primary_chain)}</span>
                </span>
                {it.is_historical_backfill && activeTab === 'new' && (
                  <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border)] px-1.5 py-0.5 text-[10px] text-[var(--muted)]">
                    历史补录
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${badge.cls}`}>
              {badge.label}
            </span>
            <button
              type="button"
              data-testid={`launchpad-track-btn-${it.id}`}
              aria-pressed={it.is_tracked}
              onClick={(e) => {
                e.stopPropagation();
                onToggleTrack(it);
              }}
              className={`h-6.5 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 transition-colors ${
                it.is_tracked
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)]'
              }`}
            >
              {it.is_tracked ? <BellRing size={11} /> : <Bell size={11} />}
              <span>{it.is_tracked ? '已追踪' : '特别追踪'}</span>
            </button>
          </div>
        </div>

        {/* Readiness / Exact time / Imminent Clue */}
        {!compact && (
          <div className="mt-2 text-[12px] text-[var(--ink-2)] line-clamp-2 leading-relaxed">
            {it.readiness.exact_open_at ? (
              <span className="inline-flex items-center gap-1 text-[var(--brand)] font-medium mr-1.5">
                <Clock size={11.5} />
                <span>预告时间：{formatLaunchpadLocalTime(it.readiness.exact_open_at)}</span>
              </span>
            ) : it.readiness.imminent_clue_zh ? (
              <span className="text-[var(--amber-ink)] font-medium mr-1.5">{it.readiness.imminent_clue_zh} ·</span>
            ) : null}
            <span>{it.one_liner_zh || it.readiness.readiness_summary_zh}</span>
          </div>
        )}

        {/* Concrete Recent Material Change & Monitoring Row */}
        <div className="mt-2 pt-2 border-t border-[var(--border-soft)] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {evBadge && it.latest_event && (
              <span className={`inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${evBadge.badgeClass}`}>
                {evBadge.badgeLabel}
              </span>
            )}
            {latestChange ? (
              <span className="truncate max-w-[260px] text-[var(--ink-2)]">
                最近变化：{latestChange.label_zh}
                {latestChange.source_channel ? `（${getSourceChannelLabel(latestChange.source_channel)}）` : ''}
              </span>
            ) : (
              <span>首次收录：{it.first_recorded_at ? formatRelativeTime(it.first_recorded_at, 'zh') : '未知'}</span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {(it.monitoring.health_status === 'rate_limited' || it.monitoring.health_status === 'degraded' || /403|429/i.test(it.monitoring.last_error || '')) && (
              <span className="inline-flex items-center gap-0.5 text-[var(--amber-ink)]">
                <AlertTriangle size={10.5} />
                <span>{/403/.test(it.monitoring.last_error || '') ? '403受限' : it.monitoring.health_status === 'rate_limited' ? '限流' : '巡检波动'}</span>
              </span>
            )}
            {webUrl && (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={(e) => e.stopPropagation()}
                className="inline-flex items-center gap-0.5 text-[var(--muted)] hover:text-[var(--brand)]"
              >
                <span>官网</span>
                <ExternalLink size={10.5} />
              </a>
            )}
          </div>
        </div>
      </article>
    );
  };

  let lastUpcomingGroup: string | null = null;
  let lastNewBackfillGroup: string | null = null;

  return (
    <div className="px-3.5 sm:px-5 py-3 space-y-3">
      {/* Filter-Linked Evidence-Backed Spotlight Strip */}
      {showRecommended && (
        <section
          data-testid="launchpad-recommended-strip"
          className="rounded-xl border border-[var(--brand-border)]/70 bg-[var(--brand-soft)]/35 p-3 space-y-2"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[12px] font-semibold text-[var(--brand)]">
              <Sparkles size={13} />
              <span>重点关注</span>
            </div>
            <span className="text-[11px] text-[var(--muted)]">{recommended.length} 项有实证线索</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {recommended.map((rec) => (
              <div
                key={`rec-${rec.id}`}
                role="button"
                tabIndex={0}
                onClick={() => onSelect(rec)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelect(rec);
                  }
                }}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 hover:border-[var(--brand-border)] cursor-pointer flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="text-[12.5px] font-semibold text-[var(--ink)] truncate">
                    {rec.name} · {formatLaunchpadChainLabel(rec.primary_chain)}
                  </div>
                  <div className="text-[11px] text-[var(--muted)] truncate">
                    {rec.recommendation_evidence_zh.slice(0, 2).join(' · ')}
                  </div>
                </div>
                <span className="text-[10.5px] px-1.5 py-0.5 rounded-md bg-[var(--surface-sub)] text-[var(--ink-2)] shrink-0">
                  {getReadinessBadge(rec).label}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 3-Lane Overview Snapshot (Upcoming / New / Mature Changes) */}
      {showOverviewLanes && overviewSections && (
        <LaunchpadOverviewSections
          sections={overviewSections}
          onSelect={onSelect}
          onJumpTab={onJumpTab}
        />
      )}

      {activeTab === 'overview' && items.length > 0 && (
        <div className="pt-1 text-[11.5px] font-semibold text-[var(--muted)] flex items-center gap-2">
          <span>全量发射台</span>
          <span className="flex-1 h-px bg-[var(--border-soft)]" />
        </div>
      )}

      {/* Main List Body */}
      {loading && items.length === 0 ? (
        <div className="space-y-2.5">
          {[0, 1, 2, 3].map((i) => (
            <div key={i} className="h-[104px] rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/60 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div
          data-testid="launchpad-workbench-empty"
          className="rounded-2xl border border-dashed border-[var(--border)] bg-[var(--surface-sub)]/45 px-5 py-10 flex flex-col items-center justify-center gap-2.5 text-center"
        >
          <div className="text-[14px] font-semibold text-[var(--ink)]">
            {activeTab === 'tracked' ? '暂未特别追踪任何发射台' : '当前筛选条件下暂无匹配发射台'}
          </div>
          <p className="text-[12px] text-[var(--muted)] max-w-md">
            {activeTab === 'tracked'
              ? '在任意发射台卡片或右侧详情点击「特别追踪」，即可开启高频监测并按偏好接收飞书或 Telegram 提醒。'
              : '尝试清空搜索关键词、切换公链或重置全部筛选条件查看全量发射台。'}
          </p>
          {hasActiveFilters && (
            <button
              type="button"
              data-testid="launchpad-empty-reset-btn"
              onClick={onResetFilters}
              className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--brand)]"
            >
              重置筛选条件
            </button>
          )}
        </div>
      ) : (
        <div data-testid="launchpad-workbench-list" className="space-y-2">
          {items.map((it) => {
            let groupHeader: JSX.Element | null = null;
            if (activeTab === 'upcoming' && it.readiness.open_time_group !== lastUpcomingGroup) {
              lastUpcomingGroup = it.readiness.open_time_group;
              groupHeader = (
                <div
                  key={`grp-${it.readiness.open_time_group}`}
                  data-testid={`launchpad-upcoming-group-${it.readiness.open_time_group}`}
                  className="pt-2 pb-1 text-[11.5px] font-semibold text-[var(--muted)] uppercase tracking-wide flex items-center gap-2"
                >
                  <span>{getUpcomingGroupLabel(it.readiness.open_time_group)}</span>
                  <span className="flex-1 h-px bg-[var(--border-soft)]" />
                </div>
              );
            }
            if (activeTab === 'new') {
              const bucket = it.is_historical_backfill ? 'backfill' : 'fresh';
              if (bucket !== lastNewBackfillGroup) {
                lastNewBackfillGroup = bucket;
                const grpLabel =
                  bucket === 'fresh'
                    ? `新收录（${newGroups?.fresh_count ?? 0}）`
                    : `历史补录（${newGroups?.backfill_count ?? 0}）`;
                groupHeader = (
                  <div
                    key={`grp-new-${bucket}`}
                    data-testid={`launchpad-new-group-${bucket}`}
                    className="pt-2 pb-1 text-[11.5px] font-semibold text-[var(--muted)] tracking-wide flex items-center gap-2"
                  >
                    <span>{grpLabel}</span>
                    <span className="flex-1 h-px bg-[var(--border-soft)]" />
                  </div>
                );
              }
            }
            return (
              <div key={it.id} className="space-y-2">
                {groupHeader}
                {renderCard(it)}
              </div>
            );
          })}
        </div>
      )}

      {/* Pagination Controls */}
      {pagination.total_pages > 1 && (
        <div
          data-testid="launchpad-pagination"
          className="pt-2 flex items-center justify-between gap-2 text-[12px] text-[var(--muted)]"
        >
          <span className="mono-num">
            第 {pagination.page} / {pagination.total_pages} 页（共 {pagination.total} 项）
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              data-testid="launchpad-page-prev"
              disabled={pagination.page <= 1}
              onClick={() => onPageChange(pagination.page - 1)}
              className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] disabled:opacity-40 inline-flex items-center gap-1 text-[var(--ink-2)]"
            >
              <ChevronLeft size={13} />
              <span>上一页</span>
            </button>
            <button
              type="button"
              data-testid="launchpad-page-next"
              disabled={pagination.page >= pagination.total_pages}
              onClick={() => onPageChange(pagination.page + 1)}
              className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] disabled:opacity-40 inline-flex items-center gap-1 text-[var(--ink-2)]"
            >
              <span>下一页</span>
              <ChevronRight size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
