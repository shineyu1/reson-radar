import { AlertTriangle, Bell, BellRing, Check, Clock, ExternalLink, ShieldCheck, X } from 'lucide-react';
import { Avatar } from '../Avatar';
import { formatRelativeTime, safeExternalUrl } from '../../lib/format';
import { buildLaunchpadXUrl, formatLaunchpadChainLabel, formatLaunchpadLocalTime } from '../../lib/launchpad-helpers';
import type {
  LaunchpadUnifiedDetailResponse,
  LaunchpadWorkbenchItemDto,
} from '../../types/launchpad-workbench';

export interface LaunchpadWorkbenchInspectorProps {
  selectedItem: LaunchpadWorkbenchItemDto | null;
  detail: LaunchpadUnifiedDetailResponse | null;
  loading: boolean;
  error: string | null;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  onRetry: () => void;
  onToggleTrack: (item: LaunchpadWorkbenchItemDto) => void;
  onToggleRead: (item: LaunchpadWorkbenchItemDto) => void;
}

const STATUS_LABELS: Record<string, string> = {
  verified: '已核实',
  unverified: '待核实',
  conflict: '存在冲突',
  open: '已开放',
  closed: '已关闭',
  none: '无',
  active: '进行中',
  ended: '已结束',
  public_open: '主网已开放',
  announced_date: '已公布日期',
  announced_window: '有窗口线索',
  waitlist_only: '仅候补',
  testnet_only: '仅测试网',
  not_open: '未开放',
  verified_open: '可公开创建',
  first_observed: '首个观测',
  not_yet: '未知',
  live: '已发币',
  pre_tge: '未知',
  unknown: '未知',
};

function labelStatus(v?: string): string {
  return STATUS_LABELS[String(v || 'unknown')] ?? String(v || '未知');
}

export function LaunchpadWorkbenchInspector({
  selectedItem,
  detail,
  loading,
  error,
  mobileOpen,
  onCloseMobile,
  onRetry,
  onToggleTrack,
  onToggleRead,
}: LaunchpadWorkbenchInspectorProps) {
  if (!selectedItem && !detail) {
    return (
      <aside
        data-testid="launchpad-workbench-inspector"
        className="hidden lg:flex w-[380px] xl:w-[420px] shrink-0 border-l border-[var(--border)] bg-[var(--surface)] items-center justify-center p-6 text-center text-[12.5px] text-[var(--muted)]"
      >
        点击左侧任意发射台，查看身份别名、7 维就绪状态、探针留痕与完整证据时间线。
      </aside>
    );
  }

  const lp = detail?.launchpad;
  const readiness = detail?.readiness ?? selectedItem?.readiness;
  const ws = detail?.watch_state;
  const name = lp?.name ?? selectedItem?.name ?? '';
  const handle = lp?.x_handle ?? selectedItem?.x_handle ?? '';
  const website = safeExternalUrl(lp?.website ?? selectedItem?.website);
  const xUrl = buildLaunchpadXUrl(handle);
  const isTracked = detail?.is_tracked ?? selectedItem?.is_tracked ?? false;
  const isUnread = detail?.is_unread ?? selectedItem?.is_unread ?? false;

  return (
    <aside
      data-testid="launchpad-workbench-inspector"
      className={`${
        mobileOpen ? 'fixed inset-0 z-40 flex' : 'hidden lg:flex'
      } lg:static lg:w-[390px] xl:w-[430px] shrink-0 flex-col border-l border-[var(--border)] bg-[var(--surface)] overflow-hidden`}
    >
      {/* Top Identity Header */}
      <div className="shrink-0 px-4 py-3 border-b border-[var(--border-soft)] flex items-start justify-between gap-2">
        <div className="flex items-center gap-2.5 min-w-0">
          <Avatar src={lp?.avatar_url ?? selectedItem?.avatar_url} handle={handle} name={name} size={32} rounded="full" />
          <div className="min-w-0">
            <h2 data-testid="launchpad-inspector-title" className="text-[15px] font-bold text-[var(--ink)] truncate">
              {name}
            </h2>
            <div className="text-[11.5px] text-[var(--muted)] truncate">
              {handle ? `@${handle}` : '暂无官推账号'} · {(lp?.chains ?? selectedItem?.chains ?? []).map((c) => formatLaunchpadChainLabel(c)).join(' / ')}
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="关闭详情"
          className="lg:hidden h-7 w-7 rounded-lg border border-[var(--border)] inline-flex items-center justify-center text-[var(--muted)]"
        >
          <X size={14} />
        </button>
      </div>

      {/* Scrollable Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
        {error && (
          <div className="rounded-lg border border-[var(--rose-border)] bg-[var(--rose-soft)] p-2.5 text-[12px] text-[var(--rose)] flex items-center justify-between gap-2">
            <span>{error}</span>
            <button type="button" onClick={onRetry} className="underline font-medium">
              重试
            </button>
          </div>
        )}

        {/* Action Row: Special Track + Mark Read + External Links */}
        {selectedItem && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="launchpad-inspector-track-btn"
              onClick={() => onToggleTrack(selectedItem)}
              className={`h-8 px-3 rounded-lg border text-[12px] font-semibold inline-flex items-center gap-1.5 ${
                isTracked
                  ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                  : 'border-[var(--border)] bg-[var(--accent-btn-bg)] text-[var(--accent-btn-fg)]'
              }`}
            >
              {isTracked ? <BellRing size={13} /> : <Bell size={13} />}
              <span>{isTracked ? '已特别追踪（点击取消）' : '开启特别追踪'}</span>
            </button>

            <button
              type="button"
              data-testid="launchpad-inspector-read-btn"
              onClick={() => onToggleRead(selectedItem)}
              className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1"
            >
              <Check size={12.5} />
              <span>{isUnread ? '标为已阅' : '标为未阅'}</span>
            </button>

            {website && (
              <a
                href={website}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink-2)] hover:text-[var(--brand)] inline-flex items-center gap-1"
              >
                <span>官网</span>
                <ExternalLink size={11.5} />
              </a>
            )}
            {xUrl && (
              <a
                href={xUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="h-8 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] text-[12px] text-[var(--ink-2)] hover:text-[var(--brand)] inline-flex items-center gap-1"
              >
                <span>X 官推</span>
                <ExternalLink size={11.5} />
              </a>
            )}
          </div>
        )}

        {/* Independent 7-Dimension Readiness Matrix */}
        {readiness && (
          <section data-testid="launchpad-inspector-readiness" className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/50 p-3 space-y-2">
            <div className="flex items-center justify-between text-[12px] font-semibold text-[var(--ink)]">
              <span className="inline-flex items-center gap-1.5">
                <ShieldCheck size={13.5} className="text-[var(--brand)]" />
                <span>开放与发行状态</span>
              </span>
              <span className="text-[11px] font-normal text-[var(--muted)]">{readiness.readiness_summary_zh}</span>
            </div>
            <div className="grid grid-cols-2 gap-1.5 text-[11.5px]">
              {[
                ['主体身份', labelStatus(readiness.identity_status)],
                ['候补名单', labelStatus(readiness.waitlist_status)],
                ['测试网', labelStatus(readiness.testnet_status)],
                [
                  '公众开放',
                  readiness.public_open_status === 'public_open' && !readiness.first_open_at
                    ? '当前可用（首开未知）'
                    : !readiness.is_public_open_confirmed && readiness.open_time_group === 'overdue_pending'
                      ? '已过预告·待核'
                      : labelStatus(readiness.public_open_status),
                ],
                ['公众创建', labelStatus(readiness.public_create_status)],
                ['首个公众币', labelStatus(readiness.first_public_token_status)],
                ['平台币', labelStatus(readiness.platform_token_status)],
              ].map(([k, v]) => (
                <div key={k} className="rounded-lg bg-[var(--surface)] border border-[var(--border-soft)] px-2 py-1.5 flex items-center justify-between gap-1">
                  <span className="text-[var(--muted)]">{k}</span>
                  <span className="font-medium text-[var(--ink)]">{v}</span>
                </div>
              ))}
            </div>
            {readiness.deployment_readiness && readiness.deployment_readiness.length > 1 && (
              <div data-testid="launchpad-inspector-deployments" className="pt-1.5 border-t border-[var(--border-soft)] space-y-1">
                <div className="text-[11px] font-medium text-[var(--muted)]">分链部署状态（单链不推全链）</div>
                <div className="flex flex-wrap gap-1.5">
                  {readiness.deployment_readiness.map((dep) => (
                    <span
                      key={dep.chain}
                      className="rounded-md bg-[var(--surface)] border border-[var(--border-soft)] px-2 py-0.5 text-[11px] text-[var(--ink-2)]"
                    >
                      {formatLaunchpadChainLabel(dep.chain)}：{labelStatus(dep.public_open_status)}
                    </span>
                  ))}
                </div>
              </div>
            )}
            <div className="text-[11px] text-[var(--muted)] pt-0.5">
              {isTracked ? '已开启特别追踪：将按个人偏好通过飞书或 TG 提醒。' : '点击上方「开启特别追踪」后，才会按个人偏好接收提醒。'}
            </div>
          </section>
        )}

        {/* Probe Directory Diff History (e.g. FLAP Miniapps) */}
        {detail && detail.probe_history.length > 0 && (
          <section data-testid="launchpad-inspector-probe-history" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
            <div className="text-[12px] font-semibold text-[var(--ink)]">目录探针变更记录</div>
            <div className="space-y-1.5">
              {detail.probe_history.slice(0, 5).map((ph, idx) => (
                <div key={`${ph.snapshot_hash}-${idx}`} className="rounded-lg bg-[var(--surface-sub)]/60 px-2.5 py-1.5 text-[11.5px] text-[var(--ink-2)]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[var(--ink)]">{ph.probe_key} · {ph.kind === 'baseline' ? '基线快照' : '目录变更'}</span>
                    <span className="text-[10.5px] text-[var(--muted)] mono-num">{formatLaunchpadLocalTime(ph.received_at)}</span>
                  </div>
                  <div className="text-[11px] text-[var(--muted)]">
                    条目数 {ph.item_count ?? 0}
                    {ph.added && ph.added.length > 0 ? ` · 新增：${ph.added.join(', ')}` : ''}
                    {ph.unlocked && ph.unlocked.length > 0 ? ` · 解锁：${ph.unlocked.join(', ')}` : ''}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Chronological Evidence Timeline */}
        <section data-testid="launchpad-inspector-timeline" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[12px] font-semibold text-[var(--ink)]">证据时间线</span>
            {loading && <span className="text-[11px] text-[var(--muted)]">同步中…</span>}
          </div>
          <ol className="space-y-2.5 border-l border-[var(--border)] ml-1.5 pl-3">
            {(detail?.evidence_timeline ?? []).map((node) => (
              <li key={node.id} className="relative text-[11.5px]">
                <span
                  className={`absolute -left-[16.5px] top-1.5 h-2 w-2 rounded-full ${
                    node.is_unknown ? 'bg-[var(--muted-2)]' : 'bg-[var(--brand)]'
                  }`}
                />
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[var(--ink)]">
                    {node.label_zh}
                    {node.is_historical_backfill && (
                      <span className="ml-1.5 rounded bg-[var(--surface-sub)] px-1 py-0.5 text-[10px] font-normal text-[var(--muted)]">
                        历史补录
                      </span>
                    )}
                  </span>
                  <span className="text-[10.5px] text-[var(--muted)] mono-num inline-flex items-center gap-0.5">
                    <Clock size={10} />
                    <span>{node.occurred_at ? formatLaunchpadLocalTime(node.occurred_at) : node.received_at ? `收到 ${formatLaunchpadLocalTime(node.received_at)}` : '未知'}</span>
                  </span>
                </div>
                <p className="mt-0.5 text-[var(--ink-2)] leading-relaxed">{node.summary_zh}</p>
                {node.occurred_at && node.received_at && node.occurred_at !== node.received_at && (
                  <div className="text-[10.5px] text-[var(--muted)]">
                    发布：{formatLaunchpadLocalTime(node.occurred_at)} · 收到：{formatLaunchpadLocalTime(node.received_at)}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </section>

        {/* Collapsible Technical & Monitoring Details */}
        <details
          data-testid="launchpad-tech-details"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface-sub)]/30 p-3 text-[11.5px] text-[var(--ink-2)]"
        >
          <summary className="cursor-pointer font-semibold text-[var(--muted)] hover:text-[var(--ink)] select-none">
            技术与监控详情
          </summary>
          <div className="mt-2 space-y-1 pt-2 border-t border-[var(--border-soft)]">
            <div>规范 ID：<span className="mono-num text-[var(--ink)]">{lp?.canonical_id ?? selectedItem?.canonical_id}</span></div>
            {(lp?.aliases?.length ?? 0) > 0 && (
              <div>已归并别名：{lp!.aliases.map((a) => `@${a}`).join('、')}</div>
            )}
            <div>
              监控分级：<strong className="text-[var(--ink)]">{ws?.monitoring_tier ?? selectedItem?.monitoring.tier ?? 'standard'}</strong>
              {detail?.core_nomination && (
                <span className="ml-1.5 text-[var(--muted)]">（核心确认：{detail.core_nomination.status}）</span>
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {ws?.is_stale && <AlertTriangle size={12} className="text-[var(--amber-ink)] shrink-0" />}
              <span>
                最近成功巡检：{ws?.last_success_at ? `${formatLaunchpadLocalTime(ws.last_success_at)}（${formatRelativeTime(ws.last_success_at, 'zh')}）` : '暂无成功记录'}
              </span>
            </div>
            {(ws?.health_status === 'rate_limited' || ws?.health_status === 'degraded' || ws?.last_error) && (
              <div className="text-[var(--amber-ink)]">
                巡检异常：{ws.last_error || (ws.health_status === 'rate_limited' ? '触发限流退避' : '源站波动/受限')}
                {ws.rate_limit_until ? `（退避至 ${formatLaunchpadLocalTime(ws.rate_limit_until)}）` : ''}
              </div>
            )}
            {(detail?.probes ?? []).some((p) => p.last_error) && (
              <div className="text-[var(--amber-ink)]">
                探针状态：
                {(detail?.probes ?? [])
                  .filter((p) => p.last_error)
                  .map((p) => `${p.key}: ${p.last_error}`)
                  .join('；')}
              </div>
            )}
          </div>
        </details>
      </div>
    </aside>
  );
}
