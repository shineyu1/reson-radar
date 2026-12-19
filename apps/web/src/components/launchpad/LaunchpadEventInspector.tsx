import {
  Activity,
  ArrowUpRight,
  ChevronDown,
  Clock,
  ExternalLink,
  FileText,
  Globe,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import { Avatar } from '../Avatar';
import { ChainIcon } from '../ChainIcon';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import {
  buildLaunchpadXUrl,
  formatLaunchpadChainLabel,
  getEventStageMeta,
  getHealthStatusMeta,
  getProbeStatusMeta,
  getSourceChannelBadge,
  resolveLaunchpadEventTime,
  resolveLatestPollTime,
} from '../../lib/launchpad-helpers';
import type {
  LaunchpadChainFacet,
  LaunchpadDetailResponse,
  LaunchpadEventItem,
} from '../../types/launchpad';

export interface LaunchpadEventInspectorProps {
  event: LaunchpadEventItem | null;
  detail: LaunchpadDetailResponse | null;
  detailLoading: boolean;
  detailError: string | null;
  chainFacets: LaunchpadChainFacet[];
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onRetryDetail: () => void;
}

export function LaunchpadEventInspector({
  event,
  detail,
  detailLoading,
  detailError,
  chainFacets,
  mobileOpen,
  onCloseMobile,
  onRetryDetail,
}: LaunchpadEventInspectorProps) {
  const renderBody = () => {
    if (!event) {
      return (
        <div
          data-testid="launchpad-inspector-empty"
          className="h-full flex flex-col items-center justify-center px-6 py-12 text-center space-y-2.5"
        >
          <span className="h-11 w-11 rounded-2xl border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center">
            <Sparkles size={18} />
          </span>
          <div className="text-[14px] font-semibold text-[var(--ink)]">点击左侧动态查看机制拆解</div>
          <p className="text-[12px] text-[var(--muted)] max-w-[280px] leading-relaxed">
            选中任意新模式动态后，这里将展示纯中文机制拆解、原始推文对照及该发射台历史玩法记录。
          </p>
        </div>
      );
    }

    const stageMeta = getEventStageMeta(event.event_stage, event.event_kind, event);
    const channelBadge = getSourceChannelBadge(event.source_channel);
    const chainLabel = formatLaunchpadChainLabel(event.chain, chainFacets);
    const webUrl = safeExternalUrl(event.website || detail?.launchpad.website);
    const sourceUrl = safeExternalUrl(event.source_url);
    const xHandle = event.x_handle || detail?.launchpad.x_handle;
    const avatarUrl = event.avatar_url || detail?.launchpad.avatar_url;
    const xUrl = buildLaunchpadXUrl(xHandle);
    const relTime = formatRelativeTime(resolveLaunchpadEventTime(event), 'zh');

    const knownModes = detail?.launchpad.known_modes ?? [];
    const historyEvents = (detail?.events ?? []).filter((e) => e.id !== event.id).slice(0, 8);
    const probes = detail?.probes ?? [];
    const watchState = detail?.watch_state ?? null;
    const healthMeta = watchState ? getHealthStatusMeta(watchState.health_status) : null;
    const latestPoll = resolveLatestPollTime(watchState);

    return (
      <div
        data-testid="launchpad-event-inspector"
        className="h-full flex flex-col bg-[var(--surface)] text-[var(--ink)] min-w-0"
      >
        {/* Top Sticky Header */}
        <div className="shrink-0 px-4 sm:px-5 py-3.5 border-b border-[var(--border)] space-y-3">
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <Avatar
                src={avatarUrl}
                handle={xHandle}
                name={event.launchpad_name}
                size={34}
                rounded="full"
                className="mt-0.5"
              />
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-[16px] font-bold tracking-[-0.02em] text-[var(--ink)] truncate">
                    {event.launchpad_name}
                  </h2>
                  <span className="inline-flex items-center gap-1 rounded-md bg-[var(--surface-sub)] border border-[var(--border-soft)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--ink-2)] shrink-0">
                    <ChainIcon slug={event.chain} name={chainLabel} size={12} />
                    <span>{chainLabel}</span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold ${stageMeta.badgeClass}`}
                  >
                    {stageMeta.badgeLabel}
                  </span>
                  <span
                    className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] ${channelBadge.badgeClass}`}
                  >
                    {channelBadge.label}
                  </span>
                  <span className="text-[11.5px] text-[var(--muted)] mono-num">{relTime}</span>
                </div>
              </div>
            </div>

            <button
              type="button"
              aria-label="关闭拆解面板"
              onClick={onCloseMobile}
              className="lg:hidden h-8 w-8 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[var(--muted)] hover:text-[var(--ink)] inline-flex items-center justify-center shrink-0"
            >
              <X size={15} />
            </button>
          </div>

          {/* Primary Action Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            {webUrl && (
              <a
                href={webUrl}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="launchpad-inspector-website-btn"
                className="flex-1 min-w-[130px] h-9 px-3.5 rounded-xl bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)] hover:opacity-92 text-[12.5px] font-semibold inline-flex items-center justify-center gap-1.5 shadow-[var(--shadow-sm)] ar-ease"
              >
                <Globe size={13.5} />
                <span>访问官网</span>
                <ExternalLink size={12} />
              </a>
            )}
            {(sourceUrl || xUrl) && (
              <a
                href={sourceUrl || xUrl || '#'}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="launchpad-inspector-source-btn"
                className="flex-1 min-w-[120px] h-9 px-3.5 rounded-xl border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] text-[12.5px] font-semibold text-[var(--ink-2)] inline-flex items-center justify-center gap-1.5 ar-ease"
              >
                <span>{sourceUrl ? '查看原推' : '访问官推'}</span>
                <ArrowUpRight size={13} />
              </a>
            )}
          </div>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4">
          {/* Mechanism Breakdown Card */}
          <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/55 p-3.5 space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11.5px] font-semibold text-[var(--brand)]">机制拆解</span>
              <span className="text-[11px] text-[var(--muted)]">通道：{channelBadge.label}</span>
            </div>
            <h3 className="text-[15.5px] font-bold tracking-[-0.015em] text-[var(--ink)] leading-snug break-words">
              {event.mode_name || '新发射模式'}
            </h3>
            <p className="text-[13px] text-[var(--ink-2)] leading-relaxed whitespace-pre-line break-words">
              {event.summary_zh || '检测到发射台新模式结构或机制异动。'}
            </p>
          </div>

          {/* Raw Intel Original Text Verification */}
          {event.raw_text && event.raw_text.trim().length > 0 && (
            <div
              data-testid="launchpad-inspector-raw-text"
              className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/70 p-3.5 space-y-2"
            >
              <div className="flex items-center justify-between gap-2 text-[11.5px] text-[var(--muted)]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--ink-2)]">
                  <FileText size={13} className="text-[var(--muted)]" />
                  <span>原始情报对照</span>
                </span>
                <span>1 秒核对原话</span>
              </div>
              <blockquote className="text-[12px] text-[var(--ink-2)] leading-relaxed whitespace-pre-wrap break-words border-l-2 border-[var(--brand-border)] pl-3">
                {event.raw_text}
              </blockquote>
            </div>
          )}

          {/* Launchpad Historical Modes & Past Events */}
          {detailLoading && !detail ? (
            <div className="space-y-2">
              <div className="h-14 rounded-xl bg-[var(--surface-sub)] animate-pulse" />
              <div className="h-20 rounded-xl bg-[var(--surface-sub)] animate-pulse" />
            </div>
          ) : detailError && !detail ? (
            <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/60 p-3.5 flex items-center justify-between gap-2 text-[12px] text-[var(--muted)]">
              <span>该台历史档案暂未加载成功</span>
              <button
                type="button"
                onClick={onRetryDetail}
                className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] text-[var(--ink)] inline-flex items-center gap-1"
              >
                <RefreshCw size={11.5} />
                <span>重试</span>
              </button>
            </div>
          ) : (
            <>
              {knownModes.length > 0 && (
                <div className="space-y-2">
                  <h4 className="text-[12.5px] font-semibold text-[var(--ink)]">该台已知历史模式</h4>
                  <div className="flex flex-wrap gap-1.5">
                    {knownModes.map((mode) => (
                      <span
                        key={mode}
                        className="rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-2)]"
                      >
                        {mode}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {historyEvents.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h4 className="text-[12.5px] font-semibold text-[var(--ink)]">该台其他历史动态</h4>
                    <span className="text-[11px] text-[var(--muted)] mono-num">{historyEvents.length} 条</span>
                  </div>
                  <div className="space-y-2">
                    {historyEvents.map((hev) => {
                      const hm = getEventStageMeta(hev.event_stage, hev.event_kind, hev);
                      const hLink = safeExternalUrl(hev.source_url);
                      return (
                        <div
                          key={hev.id}
                          className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/45 p-2.5 space-y-1"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[12.5px] font-semibold text-[var(--ink)] truncate">
                              {hev.mode_name || '新模式'}
                            </span>
                            <span className={`rounded-full border px-1.5 py-0.5 text-[10px] font-semibold shrink-0 ${hm.badgeClass}`}>
                              {hm.badgeLabel}
                            </span>
                          </div>
                          <p className="text-[11.5px] text-[var(--muted)] line-clamp-2 leading-relaxed">
                            {hev.summary_zh}
                          </p>
                          <div className="flex items-center justify-between text-[10.5px] text-[var(--muted)]">
                            <span className="mono-num">{formatRelativeTime(resolveLaunchpadEventTime(hev), 'zh')}</span>
                            {hLink && (
                              <a
                                href={hLink}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-[var(--brand)] hover:underline inline-flex items-center gap-0.5"
                              >
                                <span>原帖</span>
                                <ArrowUpRight size={10.5} />
                              </a>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quiet Collapsible Probe & Ops Telemetry Footer */}
              <details
                data-testid="launchpad-inspector-probe-footer"
                className="group rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/30 text-[11.5px] text-[var(--muted)]"
              >
                <summary className="cursor-pointer list-none px-3 py-2 flex items-center justify-between gap-2 select-none hover:text-[var(--ink-2)]">
                  <span className="inline-flex items-center gap-1.5">
                    <Activity size={12.5} />
                    <span>底层探针与巡检信息</span>
                    {probes.length > 0 && <span className="mono-num">({probes.length})</span>}
                  </span>
                  <ChevronDown size={13} className="transition-transform group-open:rotate-180" />
                </summary>
                <div className="px-3 pb-3 pt-1 space-y-2 border-t border-[var(--border-soft)]">
                  {healthMeta && (
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span>最近巡检状态：{healthMeta.label}</span>
                      {latestPoll && (
                        <span className="inline-flex items-center gap-1 mono-num">
                          <Clock size={10.5} />
                          {formatRelativeTime(latestPoll, 'zh')}
                        </span>
                      )}
                    </div>
                  )}
                  {probes.length === 0 ? (
                    <div className="text-[11px] text-[var(--muted)]">当前通过官推与创始人轻雷达持续追踪。</div>
                  ) : (
                    probes.map((probe) => {
                      const pMeta = getProbeStatusMeta(probe.status);
                      return (
                        <div
                          key={probe.key}
                          className="flex items-center justify-between gap-2 rounded-lg bg-[var(--surface)]/70 px-2.5 py-1.5 text-[11px]"
                        >
                          <span className="truncate text-[var(--ink-2)]">{probe.label || probe.key}</span>
                          <span className="shrink-0 text-[var(--muted)]">{pMeta.label}</span>
                        </div>
                      );
                    })
                  )}
                </div>
              </details>
            </>
          )}
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Fixed Right Breakdown Panel (~42%) */}
      <aside className="hidden lg:flex lg:w-[42%] lg:min-w-[380px] lg:max-w-[540px] shrink-0 border-l border-[var(--border)] h-full min-h-0 flex-col overflow-hidden">
        {renderBody()}
      </aside>

      {/* Mobile / Tablet Slide-Over Drawer */}
      {mobileOpen && event && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-[2px]"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) onCloseMobile();
          }}
        >
          <div className="w-full max-w-[440px] h-full shadow-2xl border-l border-[var(--border)] overflow-hidden">
            {renderBody()}
          </div>
        </div>
      )}
    </>
  );
}
