import { Activity, Cpu, Play, ShieldCheck, ShieldAlert } from 'lucide-react';
import { getJobLabel, getStatusLabel } from '../lib/admin-labels';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AdminRuntimeStatusResponse } from '../types/api';

interface AdminRuntimeStatusPanelProps {
  status: AdminRuntimeStatusResponse;
  busyId: string | null;
  onTriggerJob: (jobName: string) => void;
}

function formatDuration(ms: number, lang: 'zh' | 'en'): string {
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return lang === 'en' ? `${sec.toFixed(1)}s` : `${sec.toFixed(1)}秒`;
  const m = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return lang === 'en' ? `${m}m${rem}s` : `${m}分${rem}秒`;
}

function formatUptime(sec: number, lang: 'zh' | 'en'): string {
  const s = Math.max(0, Math.floor(sec));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return lang === 'en' ? `${d}d ${h}h` : `${d}天 ${h}小时`;
  if (h > 0) return lang === 'en' ? `${h}h ${m}m` : `${h}小时 ${m}分`;
  return lang === 'en' ? `${m}m ${s % 60}s` : `${m}分 ${s % 60}秒`;
}

export function AdminRuntimeStatusPanel({
  status,
  busyId,
  onTriggerJob,
}: AdminRuntimeStatusPanelProps) {
  const { lang, pick } = useI18n();
  const { server, scheduler, autonomous_loop: loop, error_center: ec } = status;

  const badge =
    status.overall_status === 'degraded'
      ? {
          label: pick('🔴 存在严重异常', '🔴 Degraded'),
          cls: 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]',
        }
      : status.overall_status === 'warning'
        ? {
            label: pick('🟡 有待处理告警', '🟡 Warnings Pending'),
            cls: 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]',
          }
        : {
            label: pick('🟢 运行正常', '🟢 Healthy'),
            cls: 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]',
          };

  const kpis = [
    {
      label: pick('自主任务在线', 'Autonomous Jobs'),
      value: `${scheduler.enabled} / ${scheduler.total}`,
      sub: pick(`待处理报错 ${ec.open_count}`, `${ec.open_count} open errors`),
    },
    {
      label: pick('活跃动态规则', 'Active Dynamic Rules'),
      value: String(loop.active_dynamic_rules),
      sub: pick('老板反馈沉淀规则', 'Owner-taught rules'),
    },
    {
      label: pick('目标唤醒队列', 'Goal Wakeup Queue'),
      value: String(loop.scheduled_goals),
      sub: pick(`24h 已完成 ${loop.completed_goals_24h}`, `${loop.completed_goals_24h} done / 24h`),
    },
    {
      label: pick('24h 老板反馈与推送', '24h Feedback & Push'),
      value: `${loop.owner_feedback_24h} / ${loop.outbox_sent_24h}`,
      sub: pick(`信号池 ${loop.signal_pool_held} 暂存 · ${loop.signal_pool_pushed} 已推`, `${loop.signal_pool_held} held · ${loop.signal_pool_pushed} pushed`),
    },
  ];

  return (
    <div data-testid="admin-runtime-status" className="space-y-3.5">
      {/* Live overall status banner */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-2.5 flex-wrap">
          <span
            data-testid="runtime-overall-badge"
            className={`rounded-full border px-2.5 py-0.5 text-xs font-bold ${badge.cls}`}
          >
            {badge.label}
          </span>
          <span className="inline-flex items-center gap-1 text-xs text-[var(--ink-2)] mono-num">
            <Cpu size={12} className="text-[var(--muted)]" />
            <span>{pick('已运行', 'Uptime')} {formatUptime(server.uptime_seconds, lang)}</span>
            <span className="text-[var(--muted-2)]">·</span>
            <span>{server.memory_rss_mb} MB</span>
          </span>
        </div>

        <div className="flex items-center gap-2 flex-wrap text-2xs font-semibold">
          <span className="rounded-md border border-[var(--border)] bg-[var(--surface-sub)] px-2 py-0.5 text-[var(--ink-2)] mono-num">
            {pick('引擎', 'Brain')}: {server.brain_engine}
          </span>
          <span
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 ${
              server.soul_verified
                ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                : 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
            }`}
          >
            {server.soul_verified ? <ShieldCheck size={11} /> : <ShieldAlert size={11} />}
            <span>{server.soul_verified ? pick('安全规则已核验', 'SOUL Verified') : pick('安全规则异常', 'SOUL Invalid')}</span>
          </span>
        </div>
      </section>

      {/* 4 Autonomous KPI Tiles */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-0.5">
            <div className="text-2xs font-medium text-[var(--muted)]">{k.label}</div>
            <div className="text-lg font-extrabold mono-num text-[var(--ink)]">{k.value}</div>
            <div className="text-2xs text-[var(--muted-2)] truncate">{k.sub}</div>
          </div>
        ))}
      </div>

      {/* All Scheduler Jobs List */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2 text-xs font-bold text-[var(--ink)]">
          <span className="inline-flex items-center gap-1.5">
            <Activity size={13} className="text-[var(--brand)]" />
            <span>{pick('内置自主调度任务', 'Autonomous Scheduler Jobs')}</span>
          </span>
          <span className="text-2xs font-semibold mono-num text-[var(--muted)]">
            {scheduler.jobs.length} {pick('项', 'jobs')}
          </span>
        </div>

        <div className="divide-y divide-[var(--border-soft)]">
          {scheduler.jobs.map((job) => {
            const jobMeta = getJobLabel(job.name, lang);
            const rawStatus = job.running ? 'running' : job.last_status;
            const stCls =
              job.running
                ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]'
                : job.last_status === 'error'
                  ? 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
                  : job.last_status === 'ok'
                    ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                    : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]';
            return (
              <div key={job.name} className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-[var(--ink)]" title={job.name}>
                      {jobMeta.title}
                    </span>
                    <span className={`rounded border px-1.5 py-0 text-2xs font-semibold ${stCls}`}>
                      {getStatusLabel(rawStatus, lang)}
                    </span>
                    <span className="text-2xs text-[var(--muted)] mono-num">
                      {job.run_count ? pick(`已执行 ${job.run_count} 次 · `, `${job.run_count} runs · `) : ''}
                      {job.last_run_at
                        ? formatRelativeTime(job.last_run_at, lang)
                        : pick('等待周期触发', 'awaiting schedule')}
                      {job.last_duration_ms != null ? ` · ${formatDuration(job.last_duration_ms, lang)}` : ''}
                    </span>
                  </div>
                  {jobMeta.desc && (
                    <div className="text-2xs text-[var(--muted)] truncate mt-0.5">{jobMeta.desc}</div>
                  )}
                  {job.last_error && (
                    <div className="text-2xs text-[var(--rose)] truncate mt-0.5" title={job.last_error}>
                      {job.last_error}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  data-testid={`runtime-run-job-${job.name}`}
                  disabled={busyId === job.name || job.running}
                  onClick={() => onTriggerJob(job.name)}
                  className="shrink-0 h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 disabled:opacity-50"
                >
                  <Play size={10} />
                  <span>{pick('立即执行', 'Run Now')}</span>
                </button>
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
