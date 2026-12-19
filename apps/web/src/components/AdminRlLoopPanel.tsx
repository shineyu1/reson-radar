import { useState } from 'react';
import { Check, Copy, Flame, RefreshCw, Sparkles, TrendingUp, X } from 'lucide-react';
import { getHypothesisStatusLabel, getRouteLabel } from '../lib/admin-labels';
import { formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { AdminRlDashboardResponse, AdminRlProposalItem } from '../types/api';
import { AdminFivePodHealthBar } from './AdminFivePodHealthBar';
import { AdminTeachRuleCard } from './AdminTeachRuleCard';

interface AdminRlLoopPanelProps {
  data: AdminRlDashboardResponse;
  windowDays: 7 | 30;
  busyId: string | null;
  adminToken?: string;
  onWindowChange: (days: 7 | 30) => void;
  onRunBacktest: () => void;
  onDecideProposal: (id: string, decision: 'approve' | 'reject') => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

const GREEN = 'border-[var(--green-border)] bg-[var(--green-soft)] text-[var(--green)]';
const AMBER = 'border-[var(--amber-border)] bg-[var(--amber-soft)] text-[var(--amber-ink)]';
const ROSE = 'border-[var(--rose-border)] bg-[var(--rose-soft)] text-[var(--rose)]';
const MUTED = 'border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)]';

const roiCls = (score: number) => (score >= 65 ? GREEN : score >= 35 ? AMBER : ROSE);
const hypCls = (st: string) => (st === 'validated' ? GREEN : st === 'rejected' ? ROSE : st === 'abandoned' ? MUTED : AMBER);

function proposalKindLabel(kind: string, pick: (zh: string, en: string) => string): string {
  if (kind === 'upgrade_chain_heat') return pick('热链升级', 'Chain Upgrade');
  if (kind === 'promote_hunter_s') return pick('猎手晋级', 'Hunter Upgrade');
  if (kind === 'promote_win') return pick('战绩收录', 'Win Showcase');
  return pick('进化提案', 'Proposal');
}

function formatStakeoutTiming(expiresAt: string, updatedAt: string, lang: 'zh' | 'en'): string {
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  if (Number.isFinite(expMs)) {
    const diffH = Math.round((expMs - Date.now()) / 3_600_000);
    if (diffH > 24) return lang === 'en' ? `${Math.ceil(diffH / 24)}d left` : `剩余 ${Math.ceil(diffH / 24)} 天`;
    if (diffH > 0) return lang === 'en' ? `${diffH}h left` : `剩余 ${diffH} 小时`;
  }
  return formatRelativeTime(updatedAt, lang);
}

export function AdminRlLoopPanel({
  data, windowDays, busyId, adminToken, onWindowChange, onRunBacktest, onDecideProposal, onToast,
}: AdminRlLoopPanelProps) {
  const { lang, pick } = useI18n();
  const [expandedDraft, setExpandedDraft] = useState<Record<string, boolean>>({});
  const { hypothesis_stats: hs, pending_proposals: proposals, route_roi: routes, recent_hypotheses: hyps, source_leaderboard: lb } = data;

  const handleCopyDraft = async (p: AdminRlProposalItem) => {
    if (!p.tweet_draft_zh) return;
    try {
      await navigator.clipboard.writeText(p.tweet_draft_zh);
      onToast(pick('已复制中文推文草稿', 'Copied tweet draft'), 'success');
    } catch {
      onToast(pick('复制失败，请手动选中复制', 'Copy failed'), 'error');
    }
  };

  const kpis = [
    { label: pick('待审批提案', 'Pending Approvals'), value: proposals.length, tone: proposals.length > 0 ? 'text-[var(--brand)]' : 'text-[var(--ink)]' },
    { label: pick('已亮牌转正', 'Revealed & Verified'), value: hs.validated, tone: 'text-[var(--green)]' },
    { label: pick('高频蹲点中', 'Active Stakeouts'), value: hs.active + hs.proposed, tone: 'text-[var(--amber-ink)]' },
    { label: pick('到期撤单 / 淘汰', 'Expired / Disproved'), value: hs.abandoned + hs.rejected, tone: 'text-[var(--muted)]' },
  ];

  return (
    <div data-testid="admin-rl-loop-panel" className="space-y-3.5">
      <AdminFivePodHealthBar adminToken={adminToken} />

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3.5 flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2 text-sm font-bold text-[var(--ink)]">
          <TrendingUp size={15} className="text-[var(--brand)]" />
          <span>{pick('进化闭环 · 强化学习与信噪比看板', 'Evolution Loop · RL & SNR Dashboard')}</span>
          {data.generated_at && (
            <span className="text-2xs font-normal text-[var(--muted)] mono-num">
              {pick('更新于', 'Updated')} {formatRelativeTime(data.generated_at, lang)}
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <div className="inline-flex items-center rounded-md border border-[var(--border)] bg-[var(--surface-sub)] p-0.5 text-xs font-semibold">
            {([7, 30] as const).map((d) => (
              <button key={d} type="button" data-testid={`rl-window-${d}`} onClick={() => onWindowChange(d)}
                className={`h-6 px-2.5 rounded ${windowDays === d ? 'bg-[var(--surface)] text-[var(--ink)] shadow-sm' : 'text-[var(--muted)]'}`}>
                {d === 7 ? pick('近 7 天', '7D') : pick('近 30 天', '30D')}
              </button>
            ))}
          </div>
          <button type="button" data-testid="rl-run-backtest-btn" disabled={busyId === 'rl-backtest'} onClick={onRunBacktest}
            className="h-7 px-2.5 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] hover:bg-[var(--brand)] hover:text-white text-xs font-semibold text-[var(--brand)] inline-flex items-center gap-1 transition-colors disabled:opacity-50">
            <RefreshCw size={11} className={busyId === 'rl-backtest' ? 'animate-spin' : ''} />
            <span>{pick('立即回测与扫描提案', 'Run Backtest & Scan')}</span>
          </button>
        </div>
      </section>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
        {kpis.map((k) => (
          <div key={k.label} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
            <div className="text-2xs font-medium text-[var(--muted)]">{k.label}</div>
            <div className={`text-lg font-extrabold mono-num mt-0.5 ${k.tone}`}>{k.value}</div>
          </div>
        ))}
      </div>

      <AdminTeachRuleCard adminToken={adminToken} onToast={onToast} />

      <section data-testid="rl-proposals-section" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between text-xs font-bold text-[var(--ink)]">
          <span className="inline-flex items-center gap-1.5">
            <Sparkles size={13} className="text-[var(--brand)]" />
            <span>{pick('待审批提案中心（一键批准 / 拒绝）', 'Pending Owner Approvals')}</span>
          </span>
          <span className="text-2xs mono-num text-[var(--muted)]">{proposals.length} {pick('条待审', 'pending')}</span>
        </div>
        {proposals.length === 0 ? (
          <div className="p-5 text-center text-xs text-[var(--muted)]">
            {pick('当前暂无待审批提案，系统每 6 小时自动扫描新热链、高胜率猎手与战绩案例。', 'No pending proposals. Auto-scans every 6h.')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-soft)]">
            {proposals.map((p) => {
              const isBusy = busyId === `rl-prop-${p.id}`;
              const openDraft = Boolean(expandedDraft[p.id]);
              return (
                <div key={p.id} data-testid={`rl-proposal-${p.id}`} className="p-3.5 space-y-2 text-xs">
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="rounded border border-[var(--brand-border)] bg-[var(--brand-soft)] px-1.5 py-0 text-2xs font-bold text-[var(--brand)]">
                          {proposalKindLabel(p.kind, pick)}
                        </span>
                        <span className="font-bold text-[var(--ink)]">{p.title_zh}</span>
                        {p.target_handle && <span className="text-2xs mono-num text-[var(--muted)]">@{p.target_handle}</span>}
                      </div>
                      <p className="m-0 text-xs text-[var(--ink-2)] leading-relaxed">{p.summary_zh}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button type="button" data-testid={`rl-approve-${p.id}`} disabled={isBusy} onClick={() => onDecideProposal(p.id, 'approve')}
                        className={`h-7 px-2.5 rounded-md border text-2xs font-bold inline-flex items-center gap-1 disabled:opacity-50 ${GREEN}`}>
                        <Check size={11} /><span>{pick('批准执行', 'Approve')}</span>
                      </button>
                      <button type="button" data-testid={`rl-reject-${p.id}`} disabled={isBusy} onClick={() => onDecideProposal(p.id, 'reject')}
                        className={`h-7 px-2 rounded-md border text-2xs font-bold inline-flex items-center gap-1 disabled:opacity-50 ${ROSE}`}>
                        <X size={11} /><span>{pick('拒绝', 'Reject')}</span>
                      </button>
                    </div>
                  </div>
                  {p.tweet_draft_zh && (
                    <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface-sub)] p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-2xs">
                        <button type="button" onClick={() => setExpandedDraft((prev) => ({ ...prev, [p.id]: !openDraft }))}
                          className="font-semibold text-[var(--brand)] hover:underline">
                          {openDraft ? pick('收起推文草稿', 'Hide Draft') : pick('展开可发推文草稿', 'Show Tweet Draft')}
                        </button>
                        <button type="button" onClick={() => void handleCopyDraft(p)}
                          className="inline-flex items-center gap-1 rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-0.5 font-semibold text-[var(--ink-2)] hover:text-[var(--ink)]">
                          <Copy size={10} /><span>{pick('复制推文草稿', 'Copy Draft')}</span>
                        </button>
                      </div>
                      {openDraft && <p className="m-0 text-xs text-[var(--ink-2)] whitespace-pre-wrap leading-relaxed">{p.tweet_draft_zh}</p>}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section data-testid="rl-route-roi-table" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
        <div className="px-3.5 py-2.5 border-b border-[var(--border-soft)] flex items-center justify-between text-xs font-bold text-[var(--ink)]">
          <span className="inline-flex items-center gap-1.5">
            <Flame size={13} className="text-[var(--amber-ink)]" />
            <span>{pick(`全发现路线信噪比 ROI 榜（近 ${windowDays} 天）`, `Discovery Route SNR ROI (${windowDays}D)`)}</span>
          </span>
          <span className="text-2xs mono-num text-[var(--muted)]">{routes.length} {pick('条路线', 'routes')}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[var(--surface-sub)] border-b border-[var(--border-soft)] text-2xs text-[var(--muted)]">
                <th className="py-2 px-3">{pick('路线名称', 'Route')}</th>
                <th className="py-2 px-2.5 text-right">{pick('新发现', 'Found')}</th>
                <th className="py-2 px-2.5 text-right">{pick('消耗研判', 'Analyzed')}</th>
                <th className="py-2 px-2.5 text-right">{pick('S/A 级产出', 'S/A Hits')}</th>
                <th className="py-2 px-2.5 text-right">{pick('噪音拦截', 'Noise')}</th>
                <th className="py-2 px-2.5 text-right">{pick('老板 👍/👎', 'Owner 👍/👎')}</th>
                <th className="py-2 px-3 text-right">{pick('信噪比 ROI', 'SNR ROI')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border-soft)]">
              {routes.length === 0 ? (
                <tr><td colSpan={7} className="py-5 text-center text-xs text-[var(--muted)]">{pick('暂无路线回测数据，点击上方「立即回测与扫描提案」生成。', 'No route ROI data yet.')}</td></tr>
              ) : routes.map((r) => (
                <tr key={r.route_key}>
                  <td className="py-2 px-3 font-semibold text-[var(--ink)]">{getRouteLabel(r.route_key, r.label_zh, lang)}</td>
                  <td className="py-2 px-2.5 text-right mono-num">{r.candidates_discovered}</td>
                  <td className="py-2 px-2.5 text-right mono-num text-[var(--muted)]">{r.analyst_tasks_consumed}</td>
                  <td className="py-2 px-2.5 text-right mono-num font-bold text-[var(--green)]">{r.promoted_sa_count}</td>
                  <td className="py-2 px-2.5 text-right mono-num text-[var(--muted)]">{r.rejected_noise_count}</td>
                  <td className="py-2 px-2.5 text-right mono-num">{r.owner_good_count} / {r.owner_noise_count}</td>
                  <td className="py-2 px-3 text-right">
                    <span className={`inline-block rounded border px-1.5 py-0 text-2xs font-bold mono-num ${roiCls(r.snr_roi_score)}`}>
                      {r.snr_roi_score.toFixed(1)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5 items-start">
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
          <div className="px-3.5 py-2 border-b border-[var(--border-soft)] text-xs font-bold text-[var(--ink)] flex items-center justify-between">
            <span>{pick('水下重点蹲点悬案（破案转正池）', 'Underwater Stakeout Pool')}</span>
            <span className="text-2xs mono-num text-[var(--muted)]">{hyps.length} / {hs.total}</span>
          </div>
          <div className="divide-y divide-[var(--border-soft)] max-h-[340px] overflow-y-auto">
            {hyps.length === 0 ? (
              <div className="p-5 text-center text-xs text-[var(--muted)]">{pick('暂无水下重点蹲点悬案。', 'No active stakeouts yet.')}</div>
            ) : hyps.slice(0, 12).map((h) => (
              <div key={h.id} className="px-3.5 py-2.5 space-y-1 text-xs">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold mono-num text-[var(--ink)]">@{h.project_handle}</span>
                    <span className="rounded bg-[var(--surface-sub)] px-1.5 py-0 text-2xs text-[var(--muted)]">
                      {getRouteLabel(h.source_route, h.route_label_zh, lang)}
                    </span>
                  </div>
                  <span className={`rounded border px-1.5 py-0 text-2xs font-semibold ${hypCls(h.status)}`}>
                    {getHypothesisStatusLabel(h.status, lang)}
                  </span>
                </div>
                <div className="text-xs text-[var(--ink-2)]">{h.hypothesis_text_zh}</div>
                <div className="text-2xs text-[var(--muted)] flex items-center justify-between gap-2 flex-wrap">
                  <span className="truncate">{h.outcome_note_zh || h.validation_criteria_zh}</span>
                  <span className="mono-num shrink-0">{formatStakeoutTiming(h.expires_at, h.updated_at, lang)}</span>
                </div>
              </div>
            ))}
          </div>
        </section>

        <div className="space-y-3">
          {([
            { title: pick('高胜率信源 Top 5', 'Top Winning Sources'), rows: lb.top_sources, tone: GREEN },
            { title: pick('高噪音观察信源 Top 5', 'High-Noise Watchlist'), rows: lb.noisy_sources, tone: ROSE },
          ] as const).map((grp) => (
            <section key={grp.title} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden">
              <div className="px-3.5 py-2 border-b border-[var(--border-soft)] text-xs font-bold text-[var(--ink)]">{grp.title}</div>
              <div className="divide-y divide-[var(--border-soft)]">
                {grp.rows.length === 0 ? (
                  <div className="p-4 text-center text-2xs text-[var(--muted)]">{pick('暂无样本数据', 'No source samples yet')}</div>
                ) : grp.rows.slice(0, 5).map((s) => (
                  <div key={s.handle} className="px-3.5 py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5 min-w-0">
                      <span className="font-semibold mono-num text-[var(--ink)] truncate">@{s.handle}</span>
                      {s.tier && <span className="rounded bg-[var(--surface-sub)] px-1 py-0 text-2xs font-bold text-[var(--muted)]">{s.tier}</span>}
                      {s.pinned_immune && <span className="text-2xs text-[var(--brand)]">{pick('核心免降权', 'Protected')}</span>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0 text-2xs mono-num">
                      <span className="text-[var(--muted)]">{pick('命中', 'Hits')} {s.early_hits}/{s.sample_count}</span>
                      <span className={`rounded border px-1.5 py-0 font-bold ${grp.tone}`}>{pick('噪音', 'Noise')} {Math.round(s.noise_ratio * 100)}%</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
