import { useEffect, useState } from 'react';
import { ProjectInspector } from '../ProjectInspector';
import {
  fetchProjectDetail,
  peekProjectDetailCache,
  setProjectDetailCache,
} from '../../lib/api';
import { useI18n } from '../../lib/i18n';
import type { ProjectDetail, ProjectSummary, UserProjectState } from '../../types/api';

export interface ProjectInspectorDrawerProps {
  handle: string | null;
  isPro: boolean;
  isOwner: boolean;
  onClose: () => void;
  onToggleTrack: (item: ProjectDetail | ProjectSummary) => void;
  onStateUpdated?: (handle: string, next: UserProjectState) => void;
  onFocusHandle?: (handle: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenCuratorBrief?: (item: ProjectDetail | ProjectSummary) => void;
  onOpenUpgrade?: () => void;
  onOpenAuth?: () => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export function ProjectInspectorDrawer({
  handle,
  isPro,
  isOwner,
  onClose,
  onToggleTrack,
  onStateUpdated,
  onFocusHandle,
  onOpenSharePoster,
  onOpenCuratorBrief,
  onOpenUpgrade,
  onOpenAuth,
  onToast,
}: ProjectInspectorDrawerProps) {
  const { lang } = useI18n();
  const [detail, setDetail] = useState<ProjectDetail | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!handle) {
      setDetail(null);
      setLoading(false);
      return;
    }
    const clean = handle.replace(/^@+/, '').trim();
    if (!clean) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    const cached = peekProjectDetailCache(clean, lang);
    if (cached) {
      setDetail(cached);
      setLoading(false);
    } else {
      setDetail(null);
      setLoading(true);
    }
    fetchProjectDetail(clean, lang)
      .then((res) => {
        if (!cancelled) setDetail(res);
      })
      .catch((err) => {
        if (!cancelled) {
          onToast(err instanceof Error ? err.message : '加载项目详情失败', 'error');
          onClose();
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [handle, lang, onClose, onToast]);

  useEffect(() => {
    if (!handle) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handle, onClose]);

  if (!handle) return null;

  return (
    <div
      data-testid="board-project-inspector-drawer"
      className="fixed inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-[1.5px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl h-full bg-[var(--surface)] border-l border-[var(--border)] shadow-[var(--shadow-lg)] overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <ProjectInspector
          preview={null}
          detail={detail}
          loading={loading}
          isPro={isPro}
          isOwner={isOwner}
          isDrawer
          onCloseDrawer={onClose}
          onToggleTrack={onToggleTrack}
          onStateUpdated={(h, next) => {
            setDetail((prev) =>
              prev && prev.handle.toLowerCase() === h.toLowerCase()
                ? { ...prev, user_state: next }
                : prev,
            );
            onStateUpdated?.(h, next);
          }}
          onDetailRefreshed={(nextDetail) => {
            setProjectDetailCache(nextDetail, lang);
            setDetail(nextDetail);
          }}
          onProjectRemoved={onClose}
          onOpenSharePoster={(it) => onOpenSharePoster?.(it)}
          onOpenCuratorBrief={(it) => onOpenCuratorBrief?.(it)}
          onOpenUpgrade={() => onOpenUpgrade?.()}
          onOpenAuth={() => onOpenAuth?.()}
          onFocusHandle={onFocusHandle}
          onToast={onToast}
        />
      </div>
    </div>
  );
}
