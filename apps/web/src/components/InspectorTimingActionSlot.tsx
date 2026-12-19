import { ArrowUpRight, ExternalLink } from 'lucide-react';
import { safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProjectDetail, ProjectSummary } from '../types/api';

interface InspectorTimingActionSlotProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
  onGuardedOpen: (url: string, label: string) => void;
}

/**
 * Direct factual action slot in Project Inspector Header (Official Site + Original Post).
 * Project stage pills are intentionally hidden until stage inference reaches high precision.
 */
export function InspectorTimingActionSlot({
  item,
  detail,
  onGuardedOpen,
}: InspectorTimingActionSlotProps) {
  const { pick } = useI18n();
  const wa = detail?.v3_inspector?.when_actionable;
  const entryUrl = safeExternalUrl(
    wa?.official_entry_url ||
      detail?.active_campaign?.entry_url ||
      item.active_campaign?.entry_url ||
      detail?.website_url ||
      item.website_url ||
      undefined,
  );
  const postUrl = safeExternalUrl(
    wa?.original_post_url ||
      detail?.active_campaign?.original_source_url ||
      item.active_campaign?.original_source_url ||
      undefined,
  );

  if (!entryUrl && !postUrl) {
    return null;
  }

  return (
    <div
      data-testid="inspector-action-links-slot"
      className="flex items-center gap-1.5 flex-wrap rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/80 px-2.5 py-1.5 text-xs"
    >
      {entryUrl && (
        <button
          type="button"
          data-testid="inspector-live-enter-site"
          onClick={() => onGuardedOpen(entryUrl, pick('进入官网', 'Official Site'))}
          className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--brand)] text-white px-2 py-0.5 text-[11.5px] font-semibold hover:opacity-90 ar-ease"
        >
          <span>{pick('进入官网', 'Official Site')}</span>
          <ArrowUpRight size={11.5} />
        </button>
      )}

      {postUrl && (
        <a
          href={postUrl}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="inspector-live-original-post"
          className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[var(--brand)] hover:underline whitespace-nowrap"
        >
          <span>{pick('查看原帖', 'Original Post')}</span>
          <ExternalLink size={11} />
        </a>
      )}
    </div>
  );
}
