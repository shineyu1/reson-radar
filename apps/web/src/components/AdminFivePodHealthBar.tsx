import { useCallback, useEffect, useState } from 'react';
import { Activity, ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { fetchAdminRlHealth, type AdminPodHealthItem, type AdminRlHealthResponse } from '../lib/admin-rl-api';
import { useI18n } from '../lib/i18n';

interface AdminFivePodHealthBarProps {
  adminToken?: string;
}

const DEFAULT_POD_LABELS: Record<string, { zh: string; en: string }> = {
  pod1_catcher: { zh: '① 捕手舱', en: '1. Catcher' },
  pod2_analyst: { zh: '② 研判舱', en: '2. Analyst' },
  pod3_dossier: { zh: '③ 档案舱', en: '3. Dossier' },
  pod4_push: { zh: '④ 推送舱', en: '4. Push' },
  pod5_evolution: { zh: '⑤ RL进化中枢', en: '5. RL Evolution' },
};

const DOT_CLS: Record<AdminPodHealthItem['status'], string> = {
  ok: 'bg-[var(--green)]',
  warn: 'bg-[var(--amber)]',
  critical: 'bg-[var(--rose)]',
};

const CARD_CLS: Record<AdminPodHealthItem['status'], string> = {
  ok: 'border-[var(--border)] bg-[var(--surface)]',
  warn: 'border-[var(--amber-border)] bg-[var(--amber-soft)]/35',
  critical: 'border-[var(--rose-border)] bg-[var(--rose-soft)]/40',
};

export function AdminFivePodHealthBar({ adminToken }: AdminFivePodHealthBarProps) {
  const { lang, pick } = useI18n();
  const [health, setHealth] = useState<AdminRlHealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetchAdminRlHealth(adminToken);
      setHealth(res);
    } catch {
      // non-blocking health bar
    } finally {
      setLoading(false);
    }
  }, [adminToken]);

  useEffect(() => {
    void load();
  }, [load]);

  const pods = health?.pods || [];

  return (
    <section
      data-testid="admin-five-pod-health"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2.5"
    >
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-1.5 text-xs font-bold text-[var(--ink)]">
          <Activity size={13} className="text-[var(--brand)]" />
          <span>{pick('五舱联动实时体检灯', '5-Pod Unified Health Strip')}</span>
          {health && (
            <span
              className={`rounded-full border px-2 py-0 text-2xs font-bold ${
                health.overall_status === 'ok'
                  ? 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]'
                  : health.overall_status === 'warn'
                    ? 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]'
                    : 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]'
              }`}
            >
              {health.overall_status === 'ok'
                ? pick('全舱健康', 'All Healthy')
                : health.overall_status === 'warn'
                  ? pick('局部需关注', 'Attention Needed')
                  : pick('存在告警', 'Critical Alert')}
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="h-6 px-2 rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-2xs font-semibold text-[var(--ink-2)] inline-flex items-center gap-1 disabled:opacity-50"
        >
          <RefreshCw size={10} className={loading ? 'animate-spin' : ''} />
          <span>{pick('刷新体检', 'Refresh')}</span>
        </button>
      </div>

      {pods.length === 0 ? (
        <div className="text-2xs text-[var(--muted)] py-1">
          {loading
            ? pick('正在汇总 5 个业务舱实时体检状态…', 'Checking all 5 pods…')
            : pick('暂未获取到五舱体检数据。', '5-pod health status unavailable.')}
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
          {pods.map((pod) => {
            const label = DEFAULT_POD_LABELS[pod.id]
              ? lang === 'en'
                ? DEFAULT_POD_LABELS[pod.id].en
                : DEFAULT_POD_LABELS[pod.id].zh
              : pod.name_zh;
            const hasIssues = pod.issues.length > 0;
            const isOpen = expandedId === pod.id;
            return (
              <div
                key={pod.id}
                data-testid={`pod-health-card-${pod.id}`}
                className={`rounded-lg border p-2.5 space-y-1 transition-colors ${CARD_CLS[pod.status]}`}
              >
                <div className="flex items-center justify-between gap-1.5">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`h-2 w-2 rounded-full shrink-0 ${DOT_CLS[pod.status]}`} />
                    <span className="text-xs font-bold text-[var(--ink)] truncate">{label}</span>
                  </div>
                  {hasIssues && (
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : pod.id)}
                      className="shrink-0 text-2xs font-semibold text-[var(--brand)] inline-flex items-center gap-0.5"
                    >
                      <span>{pod.issues.length}</span>
                      {isOpen ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
                    </button>
                  )}
                </div>
                <div className="text-2xs text-[var(--ink-2)] leading-snug line-clamp-2">
                  {pod.headline_zh || pick('运行正常', 'Running smoothly')}
                </div>
                {isOpen && hasIssues && (
                  <ul className="mt-1 pt-1 border-t border-[var(--border-soft)] list-disc pl-3.5 m-0 space-y-0.5 text-2xs text-[var(--ink-2)]">
                    {pod.issues.map((iss, idx) => (
                      <li key={idx}>{iss}</li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
