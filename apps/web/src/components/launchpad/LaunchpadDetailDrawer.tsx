import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  Clock,
  ExternalLink,
  Github,
  Globe,
  Radio,
  RefreshCw,
  X,
} from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import {
  buildLaunchpadGithubUrl,
  buildLaunchpadXUrl,
  formatLaunchpadChainLabel,
  getEventStageMeta,
  getHealthStatusMeta,
  getProbeStatusMeta,
  getSourceChannelBadge,
  getTierMeta,
  resolveLaunchpadEventTime,
  resolveLatestPollTime,
} from '../../lib/launchpad-helpers';
import type {
  LaunchpadChainFacet,
  LaunchpadDetailResponse,
  LaunchpadDirectoryItem,
} from '../../types/launchpad';

export interface LaunchpadDetailDrawerProps {
  selectedId: string | null;
  previewItem: LaunchpadDirectoryItem | null;
  detail: LaunchpadDetailResponse | null;
  loading: boolean;
  error: string | null;
  chainFacets: LaunchpadChainFacet[];
  onClose: () => void;
  onRetry: () => void;
}

export function LaunchpadDetailDrawer({
  selectedId,
  previewItem,
  detail,
  loading,
  error,
  chainFacets,
  onClose,
  onRetry,
}: LaunchpadDetailDrawerProps) {
  if (!selectedId) return null;

  const profile = detail?.launchpad ?? previewItem;
  const watchState = detail?.watch_state ?? previewItem?.watch_state ?? null;
  const probes = detail?.probes ?? [];
  const events = detail?.events ?? [];

  const tierMeta = profile ? getTierMeta(profile.tier) : null;
  const healthMeta = watchState ? getHealthStatusMeta(watchState.health_status) : null;
  const latestPoll = resolveLatestPollTime(watchState);
  const avatarUrl = detail?.launchpad.avatar_url || previewItem?.avatar_url;
  const xHandle = profile?.x_handle;
  const xUrl = buildLaunchpadXUrl(xHandle);
  const webUrl = safeExternalUrl(profile?.website);
  const githubUrl = buildLaunchpadGithubUrl(profile?.github_org);

  const panelContent = (
    <div
      data-testid="launchpad-detail-drawer"
      className="h-full flex flex-col bg-[var(--surface)] text-[var(--ink)] min-w-0"
    >
      {/* Top Sticky Header */}
      <div className="shrink-0 px-4 py-3.5 border-b border-[var(--border)] flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5 min-w-0">
          <Avatar
            src={avatarUrl}
            handle={xHandle}
            name={profile?.name || selectedId}
            size={36}
            rounded="full"
            className="mt-0.5"
          />
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-[16px] font-bold tracking-[-0.02em] text-[var(--ink)] truncate">
                {profile?.name || selectedId}
              </h3>
              {tierMeta && profile?.tier === 'head' && (
                <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold shrink-0 ${tierMeta.badgeClass}`}>
                  {tierMeta.label}
                </span>
              )}
            </div>

            {profile && (
              <div className="flex flex-wrap items-center gap-1.5">
                {profile.chains.map((slug) => {
                  const cLabel = formatLaunchpadChainLabel(slug, chainFacets);
                  return (
                    <span
                      key={slug}
                      className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)]"
                    >
                      <ChainIcon slug={slug} name={cLabel} size={12} />
                      <span>{cLabel}</span>
                    </span>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <button
          type="button"
          data-testid="launchpad-detail-close"
          aria-label="关闭详情面板"
          onClick={onClose}
          className="h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center shrink-0 ar-ease"
        >
          <X size={15} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
        {/* Quick External Links */}
        {profile && (
          <div className="flex flex-wrap items-center gap-2">
            {webUrl && (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-3 rounded-lg bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] hover:opacity-92 text-[12px] font-semibold inline-flex items-center gap-1.5 ar-ease"
              >
                <Globe size={13} />
                <span>访问官网</span>
                <ExternalLink size={11} />
              </a>
            )}
            {xUrl && (
              <a
                href={xUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[12px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1.5 ar-ease"
              >
                <span>𝕏 @{profile.x_handle.replace(/^@+/, '')}</span>
                <ExternalLink size={11} />
              </a>
            )}
            {githubUrl && (
              <a
                href={githubUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[12px] font-medium text-[var(--ink-2)] inline-flex items-center gap-1.5 ar-ease"
              >
                <Github size={13} />
                <span>GitHub</span>
              </a>
            )}
          </div>
        )}

        {/* Loading or Error */}
        {loading && !detail ? (
          <div className="space-y-2.5">
            <div className="h-20 rounded-xl bg-[var(--surface-sub)] animate-pulse" />
            <div className="h-24 rounded-xl bg-[var(--surface-sub)] animate-pulse" />
          </div>
        ) : error && !detail ? (
          <div className="rounded-xl border border-[var(--rose-border)] bg-[var(--rose-soft)] p-4 text-center space-y-2.5">
            <div className="text-[12.5px] font-semibold text-[var(--rose)]">{error}</div>
            <button
              type="button"
              onClick={onRetry}
              className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[12px] font-medium text-[var(--ink)] inline-flex items-center gap-1.5"
            >
              <RefreshCw size={12.5} />
              <span>重试加载</span>
            </button>
          </div>
        ) : (
          <>
            {/* Section 1: Known Historical Modes */}
            {profile && profile.known_modes.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-[13px] font-semibold text-[var(--ink)]">已知历史模式</h4>
                <div className="flex flex-wrap gap-1.5">
                  {profile.known_modes.map((mode) => (
                    <span
                      key={mode}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] px-2.5 py-1 text-[12px] font-medium text-[var(--ink-2)]"
                    >
                      {mode}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Section 2: Event Timeline */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <h4 className="text-[13px] font-semibold text-[var(--ink)]">新模式异动时间轴</h4>
                <span className="text-[11px] text-[var(--muted)] mono-num">{events.length} 条记录</span>
              </div>

              {events.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border)] bg-[var(--surface-sub)]/40 px-4 py-5 text-center text-[12px] text-[var(--muted)]">
                  暂无历史异动记录，全链雷达持续守候中。
                </div>
              ) : (
                <div
                  data-testid="launchpad-detail-timeline"
                  className="relative pl-4 space-y-3 before:content-[''] before:absolute before:left-[5px] before:top-2 before:bottom-2 before:w-px before:bg-[var(--border)]"
                >
                  {events.map((ev) => {
                    const sMeta = getEventStageMeta(ev.event_stage, ev.event_kind, ev);
                    const chBadge = getSourceChannelBadge(ev.source_channel);
                    const href = safeExternalUrl(ev.source_url);
                    return (
                      <div key={ev.id} className="relative rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/45 p-3 space-y-1.5">
                        <span
                          aria-hidden="true"
                          className={`absolute -left-[15px] top-4 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--surface)] ${sMeta.dotClass}`}
                        />
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[13px] font-bold text-[var(--ink)] truncate">
                            {ev.mode_name || '新模式异动'}
                          </span>
                          <span className={`rounded-full border px-2 py-0.5 text-[10.5px] font-semibold shrink-0 ${sMeta.badgeClass}`}>
                            {sMeta.badgeLabel}
                          </span>
                        </div>
                        <p className="text-[12px] text-[var(--ink-2)] leading-relaxed">{ev.summary_zh}</p>
                        {ev.raw_text && (
                          <blockquote className="rounded-lg bg-[var(--bg)]/60 border-l-2 border-[var(--border)] px-2.5 py-1.5 text-[11px] text-[var(--muted)] whitespace-pre-wrap break-words line-clamp-3">
                            {ev.raw_text}
                          </blockquote>
                        )}
                        <div className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[var(--muted)]">
                          <span className="inline-flex items-center gap-1.5">
                            <span>{chBadge.label}</span>
                            <span>·</span>
                            <span className="mono-num">{formatRelativeTime(resolveLaunchpadEventTime(ev), 'zh')}</span>
                          </span>
                          {href && (
                            <a
                              href={href}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-[var(--brand)] hover:underline shrink-0"
                            >
                              <span>看原帖</span>
                              <ArrowUpRight size={11} />
                            </a>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Section 3: Low-Contrast Collapsible Probes & Telemetry Footer */}
            <details
              data-testid="launchpad-detail-probes-footer"
              className="group rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/30 text-[12px] text-[var(--muted)]"
            >
              <summary className="cursor-pointer list-none px-3.5 py-2.5 flex items-center justify-between gap-2 select-none hover:text-[var(--ink-2)]">
                <span className="inline-flex items-center gap-1.5 font-medium">
                  <Activity size={13} />
                  <span>精细探针实时状态</span>
                  <span className="text-[11px] mono-num">({probes.length})</span>
                </span>
                <ChevronDown size={13.5} className="transition-transform group-open:rotate-180" />
              </summary>

              <div className="px-3.5 pb-3.5 pt-2 space-y-2.5 border-t border-[var(--border-soft)]">
                {healthMeta && (
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                    <span>巡检记录：{healthMeta.label}</span>
                    {latestPoll && (
                      <span className="inline-flex items-center gap-1 mono-num">
                        <Clock size={10.5} />
                        {formatRelativeTime(latestPoll, 'zh')}
                      </span>
                    )}
                  </div>
                )}

                {probes.length === 0 ? (
                  <div className="rounded-lg bg-[var(--surface)]/70 px-3 py-2 text-[11.5px] text-[var(--muted)] flex items-center gap-2">
                    <Radio size={13} className="shrink-0" />
                    <span>当前通过全链官推与创始人轻雷达持续追踪该台动态。</span>
                  </div>
                ) : (
                  <div data-testid="launchpad-detail-probes" className="space-y-2">
                    {probes.map((probe) => {
                      const pMeta = getProbeStatusMeta(probe.status);
                      const probeHref = safeExternalUrl(probe.url);
                      return (
                        <div
                          key={probe.key}
                          className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)]/75 p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-medium text-[var(--ink-2)] truncate">
                              {probe.label || probe.key}
                            </span>
                            <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${pMeta.badgeClass}`}>
                              {pMeta.label}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--muted)] mono-num">
                            <span>快照：{probe.item_count} 条</span>
                            <span>{probe.last_checked_at ? formatRelativeTime(probe.last_checked_at, 'zh') : '尚未巡检'}</span>
                          </div>
                          {probeHref && (
                            <a
                              href={probeHref}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 text-[10.5px] text-[var(--muted)] hover:text-[var(--brand)] truncate max-w-full"
                            >
                              <span className="truncate">{probe.url}</span>
                              <ArrowUpRight size={10} className="shrink-0" />
                            </a>
                          )}
                          {probe.last_error && probe.status !== 'unsupported' && (
                            <div className="text-[10.5px] text-[var(--muted)] break-words">
                              备注：{probe.last_error}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </details>
          </>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop Right Drawer */}
      <aside className="hidden lg:flex lg:w-[410px] xl:w-[440px] shrink-0 border-l border-[var(--border)] h-full min-h-0 flex-col overflow-hidden">
        {panelContent}
      </aside>

      {/* Mobile / Tablet Slide-over Overlay */}
      <div
        className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) onClose();
        }}
      >
        <div className="w-full max-w-[440px] h-full shadow-2xl border-l border-[var(--border)] overflow-hidden">
          {panelContent}
        </div>
      </div>
    </>
  );
}
