import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import { getRoleLabel } from '../lib/admin-labels';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AdminErrorCenterResponse, AgentIssueRow } from '../types/api';

interface AdminErrorCenterPanelProps {
  data: AdminErrorCenterResponse;
  busyId: string | null;
  onResolve: (id: string) => void;
  onResolveAll: () => void;
}

const AMBER_CLS = 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';
const ROSE_CLS = 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]';

const CATEGORY_META: Record<string, { zh: string; en: string; cls: string }> = {
  gateway_timeout: { zh: '网关超时', en: 'Gateway Timeout', cls: AMBER_CLS },
  translation_fallback: { zh: '翻译降级', en: 'Translation Fallback', cls: AMBER_CLS },
  sensor_error: { zh: '采集异常', en: 'Sensor Error', cls: ROSE_CLS },
  fast_lane_security_breaker: { zh: '安全熔断', en: 'Security Breaker', cls: ROSE_CLS },
  feedback_issue: { zh: '问题反馈', en: 'Feedback', cls: 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand)]' },
};

const CORE_CATEGORIES = ['gateway_timeout', 'translation_fallback', 'sensor_error', 'fast_lane_security_breaker', 'feedback_issue'];

export function AdminErrorCenterPanel({ data, busyId, onResolve, onResolveAll }: AdminErrorCenterPanelProps) {
  const { lang, pick } = useI18n();
  const [statusFilter, setStatusFilter] = useState<'all' | 'open' | 'resolved'>('open');
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [confirmClear, setConfirmClear] = useState(false);

  const statusItems = useMemo(() => {
    return data.items.filter((it) => {
      if (statusFilter === 'open') return !it.resolved;
      if (statusFilter === 'resolved') return it.resolved;
      return true;
    });
  }, [data.items, statusFilter]);

  const categoryKeys = useMemo(() => {
    const keys = new Set<string>(CORE_CATEGORIES);
    for (const it of statusItems) keys.add(it.code);
    return Array.from(keys);
  }, [statusItems]);

  const grouped = useMemo(() => {
    const map = new Map<string, AgentIssueRow[]>();
    for (const it of statusItems) {
      if (categoryFilter !== 'all' && it.code !== categoryFilter) continue;
      const list = map.get(it.code) || [];
      list.push(it);
      map.set(it.code, list);
    }
    return Array.from(map.entries());
  }, [statusItems, categoryFilter]);

  return (
    <div data-testid="admin-error-center" className="space-y-3">
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 space-y-2.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 text-sm font-bold text-[var(--ink)]">
            <AlertTriangle size={14} className="text-[var(--amber-ink)]" />
            <span>{pick('问题反馈与报错中心', 'Feedback & Error Center')}</span>
            <span className={`rounded-full border px-2 py-0 text-2xs font-bold mono-num ${ROSE_CLS}`}>
              {pick(`待处理 ${data.open_count}`, `${data.open_count} Open`)}
            </span>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {data.open_count > 0 && (
              confirmClear ? (
                <div className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    data-testid="error-center-confirm-clear-btn"
                    disabled={busyId === 'bulk-resolve'}
                    onClick={() => {
                      setConfirmClear(false);
                      onResolveAll();
                    }}
                    className="h-6 px-2 rounded-md bg-[var(--rose)] text-white text-2xs font-bold disabled:opacity-50"
                  >
                    {pick(`确认清空 (${data.open_count})`, `Confirm (${data.open_count})`)}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmClear(false)}
                    className="h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface)] text-2xs font-semibold text-[var(--muted)]"
                  >
                    {pick('取消', 'Cancel')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="error-center-resolve-all-btn"
                  disabled={busyId === 'bulk-resolve'}
                  onClick={() => setConfirmClear(true)}
                  className="h-6 px-2.5 rounded-md border border-[var(--rose-border)] bg-[var(--rose-soft)] hover:bg-[var(--rose)] hover:text-white text-2xs font-bold text-[var(--rose)] transition-colors disabled:opacity-50"
                >
                  {pick('一键清空全部未解报错', 'Clear All Open Errors')}
                </button>
              )
            )}
            <div className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 text-2xs font-semibold">
            {(
              [
                ['open', pick('待处理', 'Open')],
                ['all', pick('全部', 'All')],
                ['resolved', pick('已解决', 'Resolved')],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                data-testid={`error-status-${id}`}
                onClick={() => setStatusFilter(id)}
                className={`h-6 px-2 rounded ${statusFilter === id ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)]'}`}
              >
                {label}
              </button>
            ))}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          <button
            type="button"
            onClick={() => setCategoryFilter('all')}
            className={`h-6 px-2 rounded-full border text-2xs font-semibold ${
              categoryFilter === 'all' ? 'bg-[var(--ink)] text-[var(--surface)] border-transparent' : 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]'
            }`}
          >
            {pick('全部分类', 'All Categories')} ({statusItems.length})
          </button>
          {categoryKeys.map((cat) => {
            const meta = CATEGORY_META[cat];
            const count = statusItems.filter((i) => i.code === cat).length;
            return (
              <button
                key={cat}
                type="button"
                data-testid={`error-cat-${cat}`}
                onClick={() => setCategoryFilter(cat)}
                className={`h-6 px-2 rounded-full border text-2xs font-semibold inline-flex items-center gap-1 ${
                  categoryFilter === cat
                    ? 'bg-[var(--ink)] text-[var(--surface)] border-transparent'
                    : meta?.cls || 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--ink-2)]'
                }`}
              >
                <span>{meta ? pick(meta.zh, meta.en) : cat}</span>
                <span className="mono-num opacity-80">{count}</span>
              </button>
            );
          })}
        </div>
      </section>

      {grouped.length === 0 ? (
        <div className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-8 text-center text-xs text-[var(--muted)]">
          {pick('当前筛选下无异常记录，系统运行平稳。', 'No error incidents match this filter.')}
        </div>
      ) : (
        grouped.map(([cat, list]) => {
          const meta = CATEGORY_META[cat];
          return (
            <section key={cat} data-testid={`error-group-${cat}`} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[var(--border-soft)] bg-[var(--surface-sub)] flex items-center justify-between gap-2 text-xs font-bold">
                <span className={`rounded border px-1.5 py-0 text-2xs ${meta?.cls || 'border-[var(--border)] bg-[var(--surface)] text-[var(--ink)]'}`}>
                  {meta ? pick(meta.zh, meta.en) : cat}
                </span>
                <span className="text-2xs mono-num text-[var(--muted)]">{list.length}</span>
              </div>
              <div className="divide-y divide-[var(--border-soft)]">
                {list.map((issue) => (
                  <div key={issue.id} className="px-3.5 py-2.5 flex items-start justify-between gap-3 text-xs">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap text-2xs text-[var(--muted)]">
                        <span className="font-semibold text-[var(--ink-2)]" title={issue.source_agent}>
                          {getRoleLabel(issue.source_agent, lang)}
                        </span>
                        {issue.target_handle && (
                          <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0 font-semibold mono-num text-[var(--brand)]">
                            @{issue.target_handle}
                          </span>
                        )}
                        <span className="mono-num">{formatRelativeTime(issue.created_at, lang)}</span>
                        {issue.resolved && (
                          <span className="inline-flex items-center gap-0.5 text-[var(--green)] font-semibold">
                            <CheckCircle2 size={10} />
                            <span>{pick('已解决', 'Resolved')}</span>
                          </span>
                        )}
                      </div>
                      <p className="m-0 text-xs text-[var(--ink)] break-words">{issue.message || '—'}</p>
                    </div>
                    {!issue.resolved && (
                      <button
                        type="button"
                        data-testid={`error-center-resolve-${issue.id}`}
                        disabled={busyId === issue.id}
                        onClick={() => onResolve(issue.id)}
                        className="shrink-0 h-6 px-2 rounded-md border border-[var(--green-border)] bg-[var(--green-soft)] hover:bg-[var(--green)] hover:text-white text-2xs font-bold text-[var(--green)] transition-colors disabled:opacity-50"
                      >
                        {pick('标记已解决', 'Resolve')}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </section>
          );
        })
      )}
    </div>
  );
}
