import { AlertTriangle, CheckCircle2, Clock, RefreshCw, Sparkles, Zap } from 'lucide-react';
import { formatRelativeTime } from '../../lib/format';
import type { LaunchpadWorkbenchResponse, LaunchpadWorkbenchTab } from '../../types/launchpad-workbench';

export interface LaunchpadWorkbenchHeaderProps {
  activeTab: LaunchpadWorkbenchTab;
  summary: LaunchpadWorkbenchResponse['summary'];
  tabCounts: LaunchpadWorkbenchResponse['tab_counts'];
  loading: boolean;
  showMatureEvents: boolean;
  onTabChange: (tab: LaunchpadWorkbenchTab) => void;
  onToggleMatureEvents: () => void;
  onRefresh: () => void;
}

const TABS: Array<{ key: LaunchpadWorkbenchTab; label: string }> = [
  { key: 'overview', label: '总览' },
  { key: 'upcoming', label: '即将发射' },
  { key: 'new', label: '最新发现' },
  { key: 'open', label: '已开放' },
  { key: 'mature', label: '成熟平台' },
  { key: 'tracked', label: '我的跟踪' },
];

export function LaunchpadWorkbenchHeader({
  activeTab,
  summary,
  tabCounts,
  loading,
  showMatureEvents,
  onTabChange,
  onToggleMatureEvents,
  onRefresh,
}: LaunchpadWorkbenchHeaderProps) {
  const health = summary.patrol_health;
  const healthMeta =
    health.status === 'rate_limited'
      ? {
          label: `限流降频 (${health.rate_limited_count})`,
          cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
          Icon: AlertTriangle,
        }
      : health.status === 'degraded'
        ? {
            label: `巡检波动 (${health.degraded_count})`,
            cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]',
            Icon: AlertTriangle,
          }
        : health.is_realtime
          ? {
              label: '巡检正常',
              cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]',
              Icon: CheckCircle2,
            }
          : {
              label: health.last_success_at
                ? `已过期 · ${formatRelativeTime(health.last_success_at, 'zh')}`
                : health.stale_count > 0
                  ? `数据过期 (${health.stale_count})`
                  : '巡检待核',
              cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)]/50 text-[var(--amber-ink)]',
              Icon: Clock,
            };

  const HealthIcon = healthMeta.Icon;

  return (
    <header
      data-testid="launchpad-workbench-header"
      className="shrink-0 border-b border-[var(--border)] bg-[var(--surface)] px-3.5 sm:px-5 pt-3 pb-0 flex flex-col gap-2.5"
    >
      {/* Top 30-Second Summary Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 shrink-0">
            <span className="h-7 w-7 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] text-[var(--brand)] inline-flex items-center justify-center shrink-0">
              <Zap size={14} strokeWidth={2.1} />
            </span>
            <h1 className="text-[15.5px] sm:text-[16.5px] font-bold tracking-[-0.02em] text-[var(--ink)] whitespace-nowrap">
              发射台
            </h1>
          </div>

          <div
            data-testid="launchpad-30s-metrics"
            className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--muted)]"
          >
            <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-2 py-0.5 mono-num">
              近 24h 新发现 <strong className="text-[var(--ink)]">{summary.new_24h_count}</strong>
            </span>
            <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-2 py-0.5 mono-num">
              临近开放线索 <strong className="text-[var(--ink)]">{summary.upcoming_confirmed_count}</strong>
            </span>
            <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-2 py-0.5 mono-num">
              成熟台 7d 玩法 <strong className="text-[var(--ink)]">{summary.mature_events_7d_count}</strong>
            </span>
            <span className="rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-2 py-0.5 mono-num">
              我的追踪变动 <strong className="text-[var(--brand)]">{summary.tracked_changes_count}</strong>
            </span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <span
            data-testid="launchpad-patrol-health-badge"
            title={
              health.last_success_at
                ? `最近成功巡检：${health.last_success_at}；过期：${health.stale_count}`
                : '尚无最近成功巡检回执，不宣称实时'
            }
            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium ${healthMeta.cls}`}
          >
            <HealthIcon size={11.5} />
            <span>{healthMeta.label}</span>
          </span>

          <button
            type="button"
            data-testid="launchpad-refresh-btn"
            onClick={onRefresh}
            disabled={loading}
            className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[12px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 disabled:opacity-60 ar-ease"
          >
            <RefreshCw size={12} className={loading ? 'animate-spin text-[var(--brand)]' : 'text-[var(--muted)]'} />
            <span className="hidden sm:inline">刷新</span>
          </button>
        </div>
      </div>

      {/* 5-Tab Underline Navigation */}
      <div className="flex items-center justify-between gap-2 overflow-x-auto no-scrollbar">
        <div
          role="tablist"
          aria-label="发射台主视图"
          data-testid="launchpad-workbench-tabs"
          className="flex items-center gap-1 sm:gap-2 min-w-0"
        >
          {TABS.map((t) => {
            const active = activeTab === t.key;
            const count = tabCounts[t.key] ?? 0;
            return (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`launchpad-tab-${t.key}`}
                data-active={active ? 'true' : 'false'}
                onClick={() => onTabChange(t.key)}
                className={`relative pb-2.5 pt-1 px-2 sm:px-2.5 text-[13px] inline-flex items-center gap-1.5 whitespace-nowrap transition-colors ${
                  active
                    ? 'text-[var(--ink)] font-semibold'
                    : 'text-[var(--muted)] hover:text-[var(--ink)] font-medium'
                }`}
              >
                <span>{t.label}</span>
                <span
                  data-testid={`launchpad-tab-count-${t.key}`}
                  className={`rounded-full px-1.5 py-0.5 text-[10.5px] leading-none mono-num ${
                    active
                      ? 'bg-[var(--brand-soft)] text-[var(--brand)] font-semibold'
                      : 'bg-[var(--surface-sub)] text-[var(--muted)]'
                  }`}
                >
                  {count}
                </span>
                {active && (
                  <span
                    data-testid={`launchpad-tab-underline-${t.key}`}
                    className="absolute left-1 right-1 bottom-0 h-[2px] rounded-full bg-[var(--brand)]"
                  />
                )}
              </button>
            );
          })}
        </div>

        {activeTab === 'mature' && (
          <button
            type="button"
            data-testid="launchpad-toggle-mature-events"
            onClick={onToggleMatureEvents}
            className={`mb-2 h-7 px-2.5 rounded-lg border text-[11.5px] font-medium inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
              showMatureEvents
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:text-[var(--ink)]'
            }`}
          >
            <Sparkles size={11.5} />
            <span>{showMatureEvents ? '返回成熟台目录' : '看新玩法与规则迁移流'}</span>
          </button>
        )}
      </div>
    </header>
  );
}
