import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, ExternalLink, RefreshCw } from 'lucide-react';
import { OracleAvoidedRisksSection, OracleEarlyCaptureSection } from '../components/OracleProofSections';
import { Badge, MetricCard } from '../components/ui';
import { fetchOracle, fetchProjectDetail } from '../lib/api';
import { peekSwrCache } from '../lib/api-swr-cache';
import { formatFollowers, formatShortChain, safeExternalUrl } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { OracleResponse, ProjectDetail, ProjectSummary } from '../types/api';

interface OracleViewProps {
  onFocusProject: (handle: string) => void;
  onOpenSharePoster?: (item: ProjectDetail | ProjectSummary) => void;
  onToast: (text: string, tone?: 'success' | 'error' | 'info') => void;
}

export default function OracleView({ onFocusProject, onOpenSharePoster, onToast }: OracleViewProps) {
  const { lang, pick, t, bilingual } = useI18n();
  const [data, setData] = useState<OracleResponse | null>(() => peekSwrCache<OracleResponse>(`oracle:${lang}`) ?? null);
  const [loading, setLoading] = useState<boolean>(() => !peekSwrCache<OracleResponse>(`oracle:${lang}`));
  const [avoidedOpen, setAvoidedOpen] = useState(false);

  const load = useCallback(async () => {
    const cached = peekSwrCache<OracleResponse>(`oracle:${lang}`);
    if (!cached) setLoading(true);
    try {
      const res = await fetchOracle(lang);
      setData(res);
    } catch (err) {
      if (!cached) onToast(err instanceof Error ? err.message : pick('加载历史捕获失败', 'Failed to load captures'), 'error');
    } finally {
      setLoading(false);
    }
  }, [lang, onToast, pick]);

  useEffect(() => { void load(); }, [load]);

  if (loading && !data) {
    return (
      <div data-testid="oracle-view" className="flex-1 flex items-center justify-center text-sm text-[var(--muted)] gap-2 bg-[var(--surface)]">
        <RefreshCw size={14} className="animate-spin" />
        <span>{pick('正在加载历史捕获…', 'Loading Early Captures…')}</span>
      </div>
    );
  }

  const denom = data?.denominator;
  const denomNote = denom ? bilingual(denom.denominator_note_zh, denom.denominator_note_en) : '';
  const windowLabel = denom ? bilingual(denom.window_label_zh, denom.window_label_en) : '';
  const avoidedCases = data?.avoided_risk_cases || [];
  const earlyProofs = data?.early_capture_proofs || [];
  const wins = data?.wins || [];
  const leaderboard = data?.leaderboard || [];
  const peakMultiple = earlyProofs.reduce((max, p) => {
    const mult = p.first_seen_followers > 0 && p.current_followers > p.first_seen_followers
      ? p.current_followers / p.first_seen_followers
      : 0;
    return Math.max(max, mult);
  }, 0);
  const peakMultipleLabel = peakMultiple >= 10
    ? `↑${Math.round(peakMultiple)}x`
    : peakMultiple >= 1.3
      ? `↑${peakMultiple.toFixed(1)}x`
      : `${earlyProofs.length}`;

  const handleShareProof = useCallback(async (handle: string) => {
    if (!onOpenSharePoster) return;
    try {
      const detail = await fetchProjectDetail(handle, lang);
      onOpenSharePoster(detail);
    } catch {
      onToast(pick('暂无法生成该项目的战绩图', 'Unable to generate proof poster'), 'error');
    }
  }, [lang, onOpenSharePoster, onToast, pick]);

  const handleToggleAvoided = () => {
    setAvoidedOpen((prev) => {
      const next = !prev;
      if (next) {
        window.setTimeout(() => {
          document.getElementById('oracle-avoided-section')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }, 60);
      }
      return next;
    });
  };

  return (
    <div data-testid="oracle-view" className="flex-1 overflow-y-auto bg-[var(--bg)]/40 p-3.5 sm:p-6">
      <div className="max-w-6xl mx-auto space-y-4 sm:space-y-5">
        {/* Clean Editorial Header */}
        <div className="pb-4 border-b border-[var(--border-soft)] flex items-end justify-between gap-3 flex-wrap">
          <div className="space-y-1">
            <div className="flex items-center gap-2">
              <h1 className="ar-heading text-xl font-bold text-[var(--ink)] m-0">{t('oracle.title')}</h1>
              {windowLabel && <Badge tone="brand" className="mono-num">{windowLabel}</Badge>}
            </div>
            <p className="text-[13px] text-[var(--muted)] m-0">
              {pick(
                '真实记录 Reson 在几百粉早期就捕获的项目成长轨迹与高危避坑档案，全部带时间戳与可验真链接。',
                'Verified timeline of early low-follower captures and intercepted risk cases.'
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="h-8 px-3 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1.5 ar-ease"
          >
            <RefreshCw size={12.5} className={loading ? 'animate-spin' : ''} />
            <span>{pick('刷新数据', 'Refresh')}</span>
          </button>
        </div>

        {/* 3 High-Impact Proof KPI Cards */}
        {denom && (
          <div data-testid="oracle-denominator" className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
            <MetricCard
              label={pick('累计早期捕获', 'Early Captures')}
              value={denom.total_featured}
              caption={denomNote || pick('进入主精选池的早期项目总数', 'Total curated early projects')}
              accent="brand"
            />
            <MetricCard
              label={pick('最高粉丝增长', 'Top Organic Growth')}
              value={peakMultipleLabel}
              caption={pick(`当前展示 ${earlyProofs.length} 个低粉倍增实证`, `${earlyProofs.length} verified early-growth cases`)}
              accent="success"
            />
            <MetricCard
              testId="oracle-avoided-kpi-btn"
              label={pick('累计过滤噪音 / 高危', 'Noise & Risks Blocked')}
              value={denom.risks_avoided}
              accent="warning"
              active={avoidedOpen}
              onClick={handleToggleAvoided}
              rightSlot={avoidedOpen ? <ChevronUp size={14} className="text-[var(--muted)]" /> : <ChevronDown size={14} className="text-[var(--muted)]" />}
              caption={
                <span className="font-medium text-[var(--brand)]">
                  {avoidedOpen ? pick('收起避坑拦截档案', 'Hide archive') : pick('点击展开避坑拦截档案 →', 'Inspect intercepted archive →')}
                </span>
              }
            />
          </div>
        )}

        {avoidedOpen && (
          <OracleAvoidedRisksSection cases={avoidedCases} onClose={() => setAvoidedOpen(false)} />
        )}

        {/* Hero Proof Grid: Visual Before -> After Growth Trajectories */}
        <OracleEarlyCaptureSection
          proofs={earlyProofs}
          onFocusProject={onFocusProject}
          onShareProject={onOpenSharePoster ? handleShareProof : undefined}
        />

        {/* Verified Realized Payouts (Only rendered when real verified wins exist) */}
        {wins.length > 0 && (
        <section
          data-testid="oracle-wins-section"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2">
            <div className="inline-flex items-center gap-2">
              <span className="ar-dot bg-[var(--green)]" />
              <h2 className="ar-heading text-[14.5px] font-semibold text-[var(--ink)] m-0">
                {pick('已兑现收益案例', 'Verified Realized Returns')}
              </h2>
            </div>
            <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-xs font-medium mono-num text-[var(--muted)]">
              {wins.length}
            </span>
          </div>

          {wins.length === 0 ? (
            <div className="px-5 py-4 text-xs text-[var(--muted)] flex items-center justify-between gap-2 flex-wrap">
              <span>{pick('已兑现案例按 TGE / 空投发币核实后入账，均附首次捕获时间与粉丝基数。', 'Realized returns appear here once TGE/airdrop settles with verified capture baseline.')}</span>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5 p-5">
              {wins.map((w) => {
                const evHref = safeExternalUrl(w.evidence_url);
                return (
                  <div
                    key={w.id}
                    className="rounded-xl border border-[var(--border)] bg-[var(--bg)]/55 hover:border-[var(--brand-border)] p-4 flex flex-col justify-between gap-3 ar-ease"
                  >
                    <div className="space-y-2.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onFocusProject(w.handle)}
                            className="ar-heading font-semibold text-[14.5px] text-[var(--ink)] hover:text-[var(--brand)] inline-flex items-center gap-1 text-left ar-ease"
                          >
                            <span>{w.display_name}</span>
                            <ExternalLink size={11.5} className="text-[var(--muted)] shrink-0" />
                          </button>
                          <div className="text-[11.5px] mono-num text-[var(--muted)] mt-0.5 truncate">
                            @{w.handle}{w.chain ? ` · ${formatShortChain(w.chain)}` : ''}
                          </div>
                        </div>
                        <Badge tone="success" className="mono-num font-bold">{w.peak_multiple}</Badge>
                      </div>

                      <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 text-xs text-[var(--ink-2)] space-y-1">
                        <div className="mono-num">
                          <span className="text-[var(--muted)]">{pick('首次捕获 · ', 'Captured · ')}</span>
                          <span>
                            {w.first_seen_at.slice(0, 10)}
                            {w.first_seen_followers != null ? ` · ${formatFollowers(w.first_seen_followers)} ${pick('粉', 'fol.')}` : ''}
                          </span>
                        </div>
                      </div>

                      {(w.notes_zh || w.notes_en) && (
                        <p className="text-xs text-[var(--muted)] m-0 leading-relaxed">{bilingual(w.notes_zh, w.notes_en)}</p>
                      )}
                    </div>

                    {evHref && (
                      <a href={evHref} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-medium text-[var(--brand)] hover:underline">
                        <span>{pick('查看链上/官推实证', 'View Proof')}</span>
                        <ExternalLink size={11} />
                      </a>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
        )}

        {/* Source Accuracy Breakdown (Only rendered when real stats exist) */}
        {leaderboard.length > 0 && (
        <section
          data-testid="oracle-leaderboard-section"
          className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
        >
          <div className="px-5 py-3.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2 flex-wrap">
            <div className="inline-flex items-center gap-2">
              <span className="ar-dot bg-[var(--brand)]" />
              <h2 className="ar-heading text-[14.5px] font-semibold text-[var(--ink)] m-0">
                {pick('信源早期捕获复盘', 'Signal Source Accuracy')}
              </h2>
            </div>
            <span className="text-xs text-[var(--muted)]">
              {pick('按历史命中率与低粉领先度综合排序', 'Ranked by accuracy & early discovery lead')}
            </span>
          </div>

          {!data || data.leaderboard.length === 0 ? (
            <div className="p-6 text-center text-xs text-[var(--muted)]">{pick('统计数据整理中。', 'Statistics aggregating.')}</div>
          ) : (
            <>
              <div data-testid="oracle-leaderboard-mobile" className="md:hidden divide-y divide-[var(--border-soft)]">
                {data.leaderboard.map((row) => {
                  const barW = Math.max(4, Math.min(100, Math.round(row.hit_rate_pct)));
                  return (
                    <div key={row.rank} className="px-3.5 py-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-[11px] font-semibold mono-num text-[var(--muted)]">0{row.rank}</span>
                          <span className="ar-heading text-[13.5px] font-semibold text-[var(--ink)] truncate">{bilingual(row.label_zh, row.label_en)}</span>
                        </div>
                        <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-xs mono-num font-semibold text-[var(--ink)] shrink-0">{row.lead_score}</span>
                      </div>
                      <div className="flex items-center justify-between gap-3 text-xs">
                        <div className="flex items-center gap-2 flex-1 min-w-0">
                          <div className="w-20 h-1.5 rounded-full bg-[var(--surface-sub)] overflow-hidden shrink-0">
                            <div className="h-full rounded-full bg-[var(--green)]" style={{ width: `${barW}%` }} />
                          </div>
                          <span className="mono-num text-[var(--green)] font-semibold">
                            {row.hit_rate_pct.toFixed(1)}%
                            {row.sample_count != null && row.sample_count > 0 && (
                              <span className="ml-1 text-[10.5px] font-normal text-[var(--muted)]">({row.early_hits ?? 0}/{row.sample_count})</span>
                            )}
                          </span>
                        </div>
                        <span className="text-[11px] mono-num text-[var(--muted)] shrink-0">
                          {pick('中位粉', 'Med')} {row.median_followers > 0 ? formatFollowers(row.median_followers) : '—'}
                        </span>
                      </div>
                      {row.sample_hits.length > 0 && (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          {row.sample_hits.slice(0, 3).map((hit) => (
                            <button
                              key={hit.handle}
                              type="button"
                              onClick={() => onFocusProject(hit.handle)}
                              className="rounded-md border border-[var(--border)] bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)] mono-num"
                            >
                              {hit.display_name}{hit.multiple ? ` (${hit.multiple})` : ''}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/60 text-[11.5px] font-semibold text-[var(--muted)] whitespace-nowrap">
                    <th className="py-2.5 px-5 w-14">#</th>
                    <th className="py-2.5 px-3.5">{pick('信号圈层类型', 'Signal Circle')}</th>
                    <th className="py-2.5 px-3.5">{pick('综合得分', 'Score')}</th>
                    <th className="py-2.5 px-3.5 min-w-[175px]">{pick('历史命中率', 'Hit Rate')}</th>
                    <th className="py-2.5 px-3.5">{pick('捕获时中位粉丝', 'Median Followers')}</th>
                    <th className="py-2.5 px-5">{pick('代表性早期案例', 'Notable Captures')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-soft)] text-[13px]">
                  {data.leaderboard.map((row) => {
                    const barW = Math.max(4, Math.min(100, Math.round(row.hit_rate_pct)));
                    return (
                      <tr key={row.rank} className="hover:bg-[var(--hover)] ar-ease">
                        <td className="py-3 px-5 font-medium mono-num text-[var(--muted)]">0{row.rank}</td>
                        <td className="py-3 px-3.5 ar-heading font-semibold text-[var(--ink)]">{bilingual(row.label_zh, row.label_en)}</td>
                        <td className="py-3 px-3.5 mono-num font-semibold text-[var(--ink)]">{row.lead_score}</td>
                        <td className="py-3 px-3.5">
                          <div className="flex items-center gap-2.5">
                            <div className="w-20 h-1.5 rounded-full bg-[var(--surface-sub)] overflow-hidden shrink-0">
                              <div className="h-full rounded-full bg-[var(--green)]" style={{ width: `${barW}%` }} />
                            </div>
                            <span className="mono-num text-[var(--green)] font-semibold text-xs">
                              {row.hit_rate_pct.toFixed(1)}%
                              {row.sample_count != null && row.sample_count > 0 && (
                                <span className="ml-1 text-[11px] font-normal text-[var(--muted)]">({row.early_hits ?? 0}/{row.sample_count})</span>
                              )}
                            </span>
                          </div>
                        </td>
                        <td className="py-3 px-3.5 mono-num text-[var(--ink-2)]">
                          {row.median_followers > 0 ? formatFollowers(row.median_followers) : '—'}
                        </td>
                        <td className="py-3 px-5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {row.sample_hits.slice(0, 3).map((hit) => (
                              <button
                                key={hit.handle}
                                type="button"
                                onClick={() => onFocusProject(hit.handle)}
                                className="rounded-md border border-[var(--border)] bg-[var(--surface-sub)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--ink-2)] mono-num ar-ease"
                              >
                                {hit.display_name}{hit.multiple ? ` (${hit.multiple})` : ''}
                              </button>
                            ))}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            </>
          )}
        </section>
        )}
      </div>
    </div>
  );
}
