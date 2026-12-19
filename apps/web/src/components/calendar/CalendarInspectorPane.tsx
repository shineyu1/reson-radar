import { CalendarDays } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import type { CalendarLayoutMode } from '../../lib/calendar-layout-helpers';
import type { ProjectDetail, ProjectSummary, UserProjectState } from '../../types/api';
import { ProjectInspector } from '../ProjectInspector';

interface CalendarInspectorPaneProps {
  selectedHandle: string | null;
  detail: ProjectDetail | null;
  detailLoading: boolean;
  calendarLoading: boolean;
  isLockedMineGate: boolean;
  isPro: boolean;
  isOwner: boolean;
  layoutMode: CalendarLayoutMode;
  mobileDrawerOpen: boolean;
  onCloseMobileDrawer: () => void;
  onToggleTrack: (item: ProjectSummary) => void;
  onStateUpdated: (handle: string, next: UserProjectState) => void;
  onDetailRefreshed: (nextDetail: ProjectDetail) => void;
  onProjectRemoved: () => void;
  onOpenSharePoster: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade: () => void;
  onOpenAuth: () => void;
  onFocusHandle: (handle: string) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function CalendarInspectorPane({
  selectedHandle,
  detail,
  detailLoading,
  calendarLoading,
  isLockedMineGate,
  isPro,
  isOwner,
  layoutMode,
  mobileDrawerOpen,
  onCloseMobileDrawer,
  onToggleTrack,
  onStateUpdated,
  onDetailRefreshed,
  onProjectRemoved,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onFocusHandle,
  onToast,
}: CalendarInspectorPaneProps) {
  const { pick } = useI18n();

  const sharedInspectorProps = {
    preview: null,
    detail,
    loading: detailLoading,
    isPro,
    isOwner,
    onToggleTrack,
    onStateUpdated,
    onDetailRefreshed,
    onProjectRemoved,
    onOpenSharePoster,
    onOpenCuratorBrief,
    onOpenUpgrade,
    onOpenAuth,
    onFocusHandle,
    onToast,
  };

  return (
    <>
      {/* Column 3: Permanent Embedded Project Inspector on Desktop (>= 1280px / xl) */}
      <aside
        data-testid="calendar-desktop-inspector"
        className="hidden xl:flex xl:flex-col w-[420px] 2xl:w-[456px] shrink-0 h-full min-h-0 overflow-hidden bg-[var(--surface)]"
      >
        {selectedHandle && !isLockedMineGate ? (
          <ProjectInspector {...sharedInspectorProps} isDrawer={false} />
        ) : (
          <div
            data-testid="calendar-inspector-empty"
            className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-2.5 bg-[var(--surface)]"
          >
            <div className="h-10 w-10 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] flex items-center justify-center text-[var(--muted)]">
              <CalendarDays size={18} strokeWidth={1.6} />
            </div>
            <div className="text-[13.5px] font-semibold text-[var(--ink)]">
              {calendarLoading ? pick('正在加载项目详情…', 'Loading calendar…') : pick('暂无选中的行动项目', 'No Event Selected')}
            </div>
            <div className="text-xs text-[var(--muted)] max-w-[260px] leading-relaxed">
              {pick(
                '点击中间列表任意行动事件，即可在此联动查看完整投研档案与实时动态。',
                'Click any calendar event in the middle column to inspect project details here.',
              )}
            </div>
          </div>
        )}
      </aside>

      {/* Narrow Screen & Mobile (< 1280px) Slide-Over Inspector Drawer */}
      {mobileDrawerOpen && selectedHandle && layoutMode === 'compact_drawer' && (
        <div
          data-testid="calendar-inspector-drawer"
          className="xl:hidden fixed inset-0 z-50 flex justify-end bg-black/50 backdrop-blur-sm"
          onClick={onCloseMobileDrawer}
        >
          <div
            className="w-full max-w-2xl h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <ProjectInspector {...sharedInspectorProps} isDrawer onCloseDrawer={onCloseMobileDrawer} />
          </div>
        </div>
      )}
    </>
  );
}
