import { Bookmark, Check, Clock, ExternalLink, Flame, Globe, Sparkles, Users, Zap } from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatMilestoneSummary } from '../../lib/board-helpers';
import {
  formatFollowers,
  formatGradeLabel,
  formatRelativeTime,
  formatShortChain,
  gradeBadgeClass,
  safeExternalUrl,
} from '../../lib/format';
import { buildLaunchpadXUrl } from '../../lib/launchpad-helpers';
import type { LaunchpadBoardBucket, LaunchpadBoardCardItem } from '../../types/board';

export interface LaunchpadBoardCardProps {
  item: LaunchpadBoardCardItem;
  bucket: LaunchpadBoardBucket;
  tracked: boolean;
  onSelectProject: (handle: string) => void;
  onToggleTrack: (handle: string) => void;
}

export function LaunchpadBoardCard({
  item,
  bucket,
  tracked,
  onSelectProject,
  onToggleTrack,
}: LaunchpadBoardCardProps) {
  const chainLabel = formatShortChain(item.ecosystem);
  const websiteHref = safeExternalUrl(item.website);
  const xHref = buildLaunchpadXUrl(item.handle);
  const milestoneText = formatMilestoneSummary(item.next_milestone);
  const modeEvent = item.latest_mode_event;
  const relTime = formatRelativeTime(item.first_seen_at, 'zh');
  const showHeat = item.playing_now_score >= 40;
  const gradeLabel = formatGradeLabel(item.grade, 'zh');

  return (
    <article
      role="button"
      tabIndex={0}
      data-testid={`launchpad-board-card-${item.handle || item.name}`}
      onClick={() => {
        if (item.handle) onSelectProject(item.handle);
      }}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && item.handle) {
          e.preventDefault();
          onSelectProject(item.handle);
        }
      }}
      className="group relative rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 cursor-pointer hover:border-[var(--brand-border)] hover:-translate-y-[1px] hover:shadow-[var(--shadow-sm)] active:translate-y-0 ar-ease space-y-2.5"
    >
      {/* Top row: Avatar + Name + Chain pill | Score / Heat / Time */}
      <div className="flex items-start justify-between gap-2.5 min-w-0">
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          <div className="relative shrink-0">
            <Avatar
              src={item.avatar_url || null}
              handle={item.handle || null}
              name={item.name}
              size={34}
              rounded="md"
            />
            {item.is_unread && (
              <span
                title="未读新动态"
                data-testid="launchpad-card-unread-dot"
                className="absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full bg-[var(--brand)] ring-2 ring-[var(--surface)]"
              />
            )}
          </div>

          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h3 className="text-[13.5px] font-semibold text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                {item.name}
              </h3>
              {chainLabel && (
                <span className="inline-flex items-center gap-1 rounded-md border border-[var(--border-soft)] bg-[var(--surface-sub)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--ink-2)] shrink-0 max-w-[96px]">
                  <ChainIcon slug={item.ecosystem} name={chainLabel} size={12} />
                  <span className="truncate">{chainLabel}</span>
                </span>
              )}
            </div>
            {item.handle && (
              <div className="text-[11px] text-[var(--muted)] truncate mono-num mt-0.5">
                @{item.handle}
              </div>
            )}
          </div>
        </div>

        {/* Right: Grade/Score or Heat/Relative time */}
        <div className="flex flex-col items-end gap-1 shrink-0">
          <div className="flex items-center gap-1">
            {item.grade && item.grade !== 'PENDING' && (
              <span
                className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold leading-none mono-num ${gradeBadgeClass(item.grade)}`}
              >
                {gradeLabel}
                {item.score > 0 ? ` ${Math.round(item.score)}` : ''}
              </span>
            )}
            {showHeat && (
              <span
                title="当前生态热度"
                className="inline-flex items-center gap-0.5 rounded-md border border-[var(--rose-border)] bg-[var(--rose-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none mono-num text-[var(--rose)]"
              >
                <Flame size={10} />
                {Math.round(item.playing_now_score)}
              </span>
            )}
          </div>
          {relTime !== '—' && (
            <span className="text-[10.5px] text-[var(--muted-2)] mono-num leading-none">
              {relTime}
            </span>
          )}
        </div>
      </div>

      {/* Middle: Max 2-line positioning */}
      {item.one_liner_zh && (
        <p className="text-[12.5px] leading-[1.5] text-[var(--ink-2)] line-clamp-2">
          {item.one_liner_zh}
        </p>
      )}

      {/* Middle-column highlight: Upcoming milestone */}
      {bucket === 'upcoming_launch' && milestoneText && (
        <div
          data-testid="launchpad-card-milestone"
          className="rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--amber-ink)] flex items-center gap-1.5 min-w-0"
        >
          <Clock size={12} className="shrink-0" />
          <span className="truncate font-medium">预告节点：{milestoneText}</span>
        </div>
      )}

      {/* Left-column highlight: Latest mode event */}
      {bucket === 'mature_live' && modeEvent && (
        <div
          data-testid="launchpad-card-mode-event"
          className="rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2.5 py-1.5 text-[11.5px] text-[var(--brand)] flex items-center gap-1.5 min-w-0"
        >
          <Zap size={12} className="shrink-0" />
          <span className="truncate font-medium">
            {modeEvent.mode_name ? `新模式 · ${modeEvent.mode_name}` : '最新异动'}
            {modeEvent.summary_zh ? `：${modeEvent.summary_zh}` : ''}
          </span>
        </div>
      )}

      {/* Bottom row: Smart money · Followers · Links · Track CTA */}
      <div className="pt-2 border-t border-[var(--border-soft)] flex items-center justify-between gap-2">
        <div className="flex items-center gap-2.5 text-[11px] text-[var(--muted)] mono-num min-w-0">
          <span
            title="聪明钱关注数"
            className="inline-flex items-center gap-1 text-[var(--ink-2)] font-medium shrink-0"
          >
            <Sparkles size={11.5} className="text-[var(--brand)] shrink-0" />
            {item.smart_followers_count}
          </span>
          <span className="text-[var(--border)]">·</span>
          <span title="官推粉丝数" className="inline-flex items-center gap-1 shrink-0">
            <Users size={11.5} className="text-[var(--muted-2)] shrink-0" />
            {formatFollowers(item.followers)}
          </span>
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {websiteHref && (
            <a
              href={websiteHref}
              target="_blank"
              rel="noopener noreferrer"
              title="访问官网"
              aria-label={`访问 ${item.name} 官网`}
              onClick={(e) => e.stopPropagation()}
              className="h-6.5 w-6.5 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--border)] inline-flex items-center justify-center ar-ease"
            >
              <Globe size={12} />
            </a>
          )}
          {xHref && (
            <a
              href={xHref}
              target="_blank"
              rel="noopener noreferrer"
              title="打开官推"
              aria-label={`打开 ${item.name} 官推`}
              onClick={(e) => e.stopPropagation()}
              className="h-6.5 w-6.5 rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] text-[var(--muted)] hover:text-[var(--ink)] hover:border-[var(--border)] inline-flex items-center justify-center ar-ease"
            >
              <ExternalLink size={12} />
            </a>
          )}
          {item.handle && (
            <button
              type="button"
              data-testid={`launchpad-card-track-${item.handle}`}
              onClick={(e) => {
                e.stopPropagation();
                onToggleTrack(item.handle);
              }}
              className={`h-6.5 px-2 rounded-lg border text-[11px] font-medium inline-flex items-center gap-1 ar-ease ${
                tracked
                  ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                  : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)] hover:border-[var(--brand-border)] hover:text-[var(--brand)]'
              }`}
            >
              {tracked ? <Check size={11} /> : <Bookmark size={11} />}
              <span>{tracked ? '已追踪' : '+追踪'}</span>
            </button>
          )}
        </div>
      </div>
    </article>
  );
}
