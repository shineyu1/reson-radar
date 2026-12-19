import { ArrowRight } from 'lucide-react';
import { formatLaunchpadChainLabel, formatLaunchpadLocalTime } from '../../lib/launchpad-helpers';
import type {
  LaunchpadWorkbenchItemDto,
  LaunchpadWorkbenchResponse,
  LaunchpadWorkbenchTab,
} from '../../types/launchpad-workbench';

export interface LaunchpadOverviewSectionsProps {
  sections: NonNullable<LaunchpadWorkbenchResponse['overview_sections']>;
  onSelect: (item: LaunchpadWorkbenchItemDto) => void;
  onJumpTab: (tab: LaunchpadWorkbenchTab) => void;
}

export function LaunchpadOverviewSections({
  sections,
  onSelect,
  onJumpTab,
}: LaunchpadOverviewSectionsProps) {
  const lanes: Array<{
    key: string;
    title: string;
    targetTab: LaunchpadWorkbenchTab;
    items: LaunchpadWorkbenchItemDto[];
    emptyText: string;
  }> = [
    {
      key: 'upcoming',
      title: '近期开放',
      targetTab: 'upcoming',
      items: sections.upcoming_preview,
      emptyText: '暂无确认预告或临近线索',
    },
    {
      key: 'new',
      title: '最新发现',
      targetTab: 'new',
      items: sections.new_preview,
      emptyText: '近 14 天暂无非补录新台',
    },
    {
      key: 'mature',
      title: '成熟台重要变化',
      targetTab: 'mature',
      items: sections.mature_changes_preview,
      emptyText: '近 7 天暂无成熟台新玩法或迁移',
    },
  ];

  const overdueItems = sections.overdue_preview ?? [];

  return (
    <div className="space-y-2.5">
      <section
        data-testid="launchpad-overview-sections"
        className="grid grid-cols-1 xl:grid-cols-3 gap-2.5"
      >
        {lanes.map((lane) => (
          <div
            key={lane.key}
            data-testid={`launchpad-overview-lane-${lane.key}`}
            className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/35 p-3 flex flex-col gap-2"
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-[12.5px] font-semibold text-[var(--ink)]">{lane.title}</h2>
              <button
                type="button"
                data-testid={`launchpad-overview-jump-${lane.key}`}
                onClick={() => onJumpTab(lane.targetTab)}
                className="text-[11px] font-medium text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
              >
                <span>查看全部</span>
                <ArrowRight size={11} />
              </button>
            </div>

            {lane.items.length === 0 ? (
              <div className="text-[11.5px] text-[var(--muted)] py-3 text-center">{lane.emptyText}</div>
            ) : (
              <div className="space-y-1.5">
                {lane.items.map((it) => (
                  <button
                    key={`${lane.key}-${it.id}`}
                    type="button"
                    onClick={() => onSelect(it)}
                    className="w-full text-left rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] hover:border-[var(--brand-border)] px-2.5 py-2 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="text-[12.5px] font-semibold text-[var(--ink)] truncate">{it.name}</span>
                      <span className="text-[10.5px] text-[var(--muted)] shrink-0">
                        {formatLaunchpadChainLabel(it.primary_chain)}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[11px] text-[var(--ink-2)] truncate">
                      {lane.key === 'mature' && it.latest_event
                        ? it.latest_event.mode_name
                        : lane.key === 'upcoming' && it.readiness.exact_open_at
                          ? formatLaunchpadLocalTime(it.readiness.exact_open_at)
                          : it.recent_changes[0]?.label_zh || it.readiness.readiness_summary_zh}
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        ))}
      </section>

      {overdueItems.length > 0 && (
        <section
          data-testid="launchpad-overview-overdue"
          className="rounded-xl border border-[var(--amber-border)]/70 bg-[var(--amber-soft)]/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px]"
        >
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span className="font-semibold text-[var(--amber-ink)] shrink-0">过期待核（不占近期开放名额）：</span>
            {overdueItems.map((it) => (
              <button
                key={`ov-${it.id}`}
                type="button"
                onClick={() => onSelect(it)}
                className="rounded-md border border-[var(--amber-border)] bg-[var(--surface)] px-2 py-0.5 text-[11px] text-[var(--ink)] hover:border-[var(--brand-border)]"
              >
                {it.name}（原预告 {formatLaunchpadLocalTime(it.readiness.exact_open_at)}）
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => onJumpTab('upcoming')}
            className="text-[11px] font-medium text-[var(--amber-ink)] hover:underline shrink-0"
          >
            去核实 →
          </button>
        </section>
      )}
    </div>
  );
}
