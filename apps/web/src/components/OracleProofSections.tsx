import { useMemo, useState } from 'react';
import { ArrowUpRight, Share2, ShieldAlert, TrendingUp } from 'lucide-react';
import { formatFollowers, formatGradeLabel, formatShortChain } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { OracleAvoidedRiskCase, OracleEarlyCaptureProof } from '../types/api';
import { Avatar } from './Avatar';
import { ChainIcon } from './ChainIcon';
import { Badge } from './ui';

type ProofSortKey = 'multiple' | 'earliest' | 'smart';

interface OracleEarlyCaptureSectionProps {
  proofs: OracleEarlyCaptureProof[];
  onFocusProject: (handle: string) => void;
  onShareProject?: (handle: string) => void;
}

function getFollowerMult(c: OracleEarlyCaptureProof): number {
  return c.first_seen_followers > 0 && c.current_followers > c.first_seen_followers
    ? c.current_followers / c.first_seen_followers
    : 0;
}

function getTrackedDays(iso?: string): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 0;
  return Math.max(1, Math.floor((Date.now() - ms) / 86_400_000));
}

function buildShortPitch(raw: string): string {
  const clean = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= 54) return clean;
  const firstSentence = clean.split(/[。！？!?\n]/)[0]?.trim() || '';
  if (firstSentence.length >= 16 && firstSentence.length <= 62) {
    return `${firstSentence}。`;
  }
  return clean;
}

export function OracleEarlyCaptureSection({ proofs, onFocusProject, onShareProject }: OracleEarlyCaptureSectionProps) {
  const { lang, pick, bilingual } = useI18n();
  const [sortBy, setSortBy] = useState<ProofSortKey>('multiple');

  const sortedProofs = useMemo(() => {
    const arr = [...proofs];
    if (sortBy === 'multiple') {
      arr.sort((a, b) => getFollowerMult(b) - getFollowerMult(a) || b.smart_scout_count - a.smart_scout_count);
    } else if (sortBy === 'earliest') {
      arr.sort((a, b) => (Date.parse(a.first_seen_at || '') || 0) - (Date.parse(b.first_seen_at || '') || 0));
    } else {
      arr.sort((a, b) => b.smart_scout_count - a.smart_scout_count || getFollowerMult(b) - getFollowerMult(a));
    }
    return arr;
  }, [proofs, sortBy]);

  if (proofs.length === 0) return null;

  const sortOptions: Array<{ key: ProofSortKey; label: string }> = [
    { key: 'multiple', label: pick('涨幅最高', 'Top Growth') },
    { key: 'earliest', label: pick('捕获最早', 'Earliest') },
    { key: 'smart', label: pick('聪明钱最多', 'Most Smart Money') },
  ];

  return (
    <section
      data-testid="oracle-early-capture-section"
      className="rounded-xl border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-[var(--border-soft)] flex items-center justify-between gap-2.5 flex-wrap">
        <div className="flex items-center gap-2">
          <TrendingUp size={15} className="text-[var(--green)]" />
          <h2 className="ar-heading text-[14.5px] font-semibold text-[var(--ink)] m-0">
            {pick('早期捕获战绩墙', 'Early Capture Proof Wall')}
          </h2>
          <span className="rounded-md bg-[var(--surface-sub)] px-2 py-0.5 text-[11px] font-medium mono-num text-[var(--muted)]">
            {proofs.length}
          </span>
        </div>
        <div className="inline-flex items-center rounded-lg border border-[var(--border)] bg-[var(--surface-sub)] p-0.5">
          {sortOptions.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setSortBy(opt.key)}
              className={`h-7 px-2.5 rounded-md text-xs font-medium ar-ease ${
                sortBy === opt.key
                  ? 'bg-[var(--surface)] text-[var(--ink)] shadow-xs'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 p-5">
        {sortedProofs.map((c) => {
          const hasGrowth = c.first_seen_followers > 0 && c.current_followers > 0;
          const realFollowerMult = getFollowerMult(c);
          const trackedDays = getTrackedDays(c.first_seen_at);
          const multText =
            realFollowerMult >= 1.3
              ? `${realFollowerMult >= 10 ? Math.round(realFollowerMult) : realFollowerMult.toFixed(1)}x`
              : '';
          const initialRatioPct = hasGrowth
            ? Math.max(8, Math.min(92, Math.round((c.first_seen_followers / Math.max(c.current_followers, 1)) * 100)))
            : 25;
          const gradeUpper = String(c.grade || '').toUpperCase();
          const gradeTone = gradeUpper === 'S' ? 'success' : 'neutral';
          const chainLabel = c.chain ? formatShortChain(c.chain) : '';
          const showChainCorner = Boolean(c.chain_slug && c.chain_slug !== 'multichain' && c.chain_slug !== 'multi');
          const hookParts = [
            c.sub_narrative || '',
            c.funding_label_zh || '',
            c.cashtag ? (c.cashtag.startsWith('$') ? c.cashtag : `$${c.cashtag}`) : '',
          ].filter(Boolean);
          const pitch = buildShortPitch(bilingual(c.one_liner_zh, c.one_liner_en));

          return (
            <div
              key={c.handle}
              role="button"
              tabIndex={0}
              data-testid={`early-capture-card-${c.handle}`}
              onClick={() => onFocusProject(c.handle)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onFocusProject(c.handle);
                }
              }}
              className="group cursor-pointer text-left rounded-xl border border-[var(--border)] bg-[var(--bg)]/50 hover:border-[var(--brand-border)] hover:bg-[var(--surface-sub)]/75 p-4 flex flex-col justify-between gap-3.5 ar-ease"
            >
              <div className="space-y-3 w-full">
                {/* 1. Strong Visual Identity Anchor: 44px Avatar + Corner Chain Badge + Name + Growth Pill */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div className="relative shrink-0 mt-0.5">
                      <Avatar src={c.avatar_url} handle={c.handle} name={c.display_name} size={42} />
                      {showChainCorner && (
                        <span
                          title={chainLabel}
                          className="absolute -bottom-1 -right-1 rounded-full ring-2 ring-[var(--surface)]"
                        >
                          <ChainIcon slug={c.chain_slug} name={chainLabel} size={17} />
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 min-w-0">
                        <span className="ar-heading font-semibold text-[14.5px] text-[var(--ink)] group-hover:text-[var(--brand)] truncate ar-ease">
                          {c.display_name}
                        </span>
                        <Badge tone={gradeTone} className="mono-num font-semibold shrink-0">
                          {formatGradeLabel(c.grade, lang)}
                        </Badge>
                      </div>
                      <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-[var(--muted)] min-w-0">
                        <span className="mono-num truncate">@{c.handle}</span>
                        {chainLabel && <span className="shrink-0">· {chainLabel}</span>}
                      </div>
                    </div>
                  </div>

                  {multText ? (
                    <span className="shrink-0 rounded-lg bg-[var(--green-soft)] border border-[var(--green-border)] px-2 py-1 text-[12.5px] font-bold mono-num text-[var(--green)]">
                      ↑{multText}
                    </span>
                  ) : c.smart_scout_count > 0 ? (
                    <span className="shrink-0 rounded-lg bg-[var(--brand-soft)] border border-[var(--brand-border)] px-2 py-1 text-[11.5px] font-semibold mono-num text-[var(--brand)] whitespace-nowrap">
                      {pick(`${c.smart_scout_count} 聪明钱`, `${c.smart_scout_count} Smart`)}
                    </span>
                  ) : null}
                </div>

                {/* 2. Memorable Hook Tag + Crisp One-Sentence Pitch */}
                <div className="space-y-1.5">
                  {hookParts.length > 0 && (
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {hookParts.slice(0, 2).map((tag) => (
                        <span
                          key={tag}
                          className="inline-flex items-center rounded-md bg-[var(--surface)] border border-[var(--border-soft)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)]"
                        >
                          {tag}
                        </span>
                      ))}
                    </div>
                  )}
                  {pitch && (
                    <p className="text-[12.5px] text-[var(--ink-2)] m-0 line-clamp-2 leading-relaxed">
                      {pitch}
                    </p>
                  )}
                </div>

                {/* 3. Before -> After Capture Trajectory Strip */}
                <div className="rounded-lg border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 space-y-1.5">
                  <div className="flex items-center justify-between text-[11.5px] mono-num">
                    <span className="text-[var(--muted)]">
                      {c.first_seen_followers > 0
                        ? pick(`捕获时 ${formatFollowers(c.first_seen_followers)} 粉`, `Caught @ ${formatFollowers(c.first_seen_followers)}`)
                        : pick('早期收录', 'Early index')}
                    </span>
                    <span className="font-semibold text-[var(--ink)]">
                      {hasGrowth
                        ? pick(`现 ${formatFollowers(c.current_followers)} 粉`, `Now ${formatFollowers(c.current_followers)}`)
                        : '—'}
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-[var(--surface-sub)] overflow-hidden flex">
                    <div
                      className="h-full bg-[var(--muted-2)]/45 rounded-l-full"
                      style={{ width: `${initialRatioPct}%` }}
                    />
                    <div
                      className={`h-full rounded-r-full flex-1 ${multText ? 'bg-[var(--green)]' : 'bg-[var(--brand)]'}`}
                    />
                  </div>
                </div>
              </div>

              {/* 4. Clean Proof Footer */}
              <div className="w-full pt-2.5 border-t border-[var(--border-soft)] flex items-center justify-between gap-2 text-[11.5px]">
                <span className="mono-num text-[var(--muted)] truncate">
                  {trackedDays > 0 ? pick(`已追踪 ${trackedDays} 天`, `${trackedDays}d ago`) : (c.first_seen_at ? c.first_seen_at.slice(0, 10) : '—')}
                  {c.smart_scout_count > 0 ? pick(` · ${c.smart_scout_count} 聪明钱`, ` · ${c.smart_scout_count} smart`) : ''}
                </span>
                <div className="inline-flex items-center gap-2 shrink-0">
                  {onShareProject && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onShareProject(c.handle);
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--brand-border)] hover:text-[var(--brand)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-2)] ar-ease"
                    >
                      <Share2 size={11} />
                      <span>{pick('晒战绩', 'Share')}</span>
                    </button>
                  )}
                  <span className="font-medium text-[var(--brand)] inline-flex items-center gap-0.5 group-hover:translate-x-0.5 ar-ease">
                    <span>{pick('详情', 'View')}</span>
                    <ArrowUpRight size={12} />
                  </span>
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

interface OracleAvoidedRisksSectionProps {
  cases: OracleAvoidedRiskCase[];
  onClose?: () => void;
}

export function OracleAvoidedRisksSection({ cases, onClose }: OracleAvoidedRisksSectionProps) {
  const { pick, bilingual } = useI18n();

  return (
    <section
      id="oracle-avoided-section"
      data-testid="oracle-avoided-cases-section"
      className="rounded-xl border border-[var(--rose-border)] bg-[var(--surface)] overflow-hidden"
    >
      <div className="px-5 py-3.5 border-b border-[var(--border-soft)] bg-[var(--rose-soft)]/35 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert size={15} className="text-[var(--rose)]" />
          <h2 className="ar-heading text-[14.5px] font-semibold text-[var(--ink)] m-0">
            {pick('高危避坑拦截档案', 'Intercepted Risk Archive')}
          </h2>
          <span className="rounded-md bg-[var(--surface)] px-2 py-0.5 text-xs font-medium mono-num text-[var(--muted)]">{cases.length}</span>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-2.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--hover)] text-xs font-medium text-[var(--ink-2)] ar-ease"
          >
            {pick('收起', 'Hide')}
          </button>
        )}
      </div>

      {cases.length === 0 ? (
        <div className="p-6 text-center text-xs text-[var(--muted)]">
          {pick('暂无风险拦截记录，发现高风险项目后将在此公示原因。', 'No intercepted risk cases logged yet.')}
        </div>
      ) : (
        <div className="divide-y divide-[var(--border-soft)]">
          {cases.map((c, idx) => (
            <div
              key={`${c.handle}-${idx}`}
              className="border-l-[3px] border-l-[var(--rose)]/75 px-5 py-3.5 flex items-start justify-between gap-3 flex-wrap hover:bg-[var(--hover)] ar-ease"
            >
              <div className="min-w-0 flex-1 flex items-start gap-3">
                <Avatar src={c.avatar_url} handle={c.handle} name={c.display_name || c.handle} size={32} className="mt-0.5" />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="ar-heading font-semibold text-[13.5px] text-[var(--ink)]">
                      {c.display_name || `@${c.handle}`}
                    </span>
                    <Badge tone="danger">{pick('已拦截', 'Blocked')}</Badge>
                    <span className="text-[11.5px] text-[var(--muted)] mono-num">
                      {[c.handle ? `@${c.handle}` : '', c.chain ? formatShortChain(c.chain) : '']
                        .filter(Boolean)
                        .map((part) => `· ${part}`)
                        .join(' ')}
                    </span>
                  </div>
                  <div className="text-[12.5px] text-[var(--ink-2)] leading-relaxed">
                    {bilingual(c.risk_reason_zh, c.risk_reason_en)}
                  </div>
                </div>
              </div>
              {c.first_seen_at && (
                <span className="shrink-0 text-[11.5px] mono-num text-[var(--muted)]">
                  {c.first_seen_at.slice(0, 10)}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
