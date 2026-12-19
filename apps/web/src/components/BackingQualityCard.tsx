import { AlertCircle, Layers, ShieldCheck, Sparkles } from 'lucide-react';
import type { BackingQualitySummary } from '../types/api';

interface BackingQualityCardProps {
  quality: BackingQualitySummary;
  variant?: 'compact' | 'detailed';
}

function scoreToneClasses(score: number, wateryCapped?: boolean): {
  pill: string;
  bar: string;
  text: string;
} {
  if (wateryCapped) {
    return {
      pill: 'bg-[var(--amber-soft)] text-[var(--amber-ink)] border-[var(--amber-border)]',
      bar: 'bg-[var(--amber)]',
      text: 'text-[var(--amber-ink)]',
    };
  }
  if (score >= 80) {
    return {
      pill: 'bg-[var(--green-soft)] text-[var(--green)] border-[var(--green-border)]',
      bar: 'bg-[var(--green)]',
      text: 'text-[var(--green)]',
    };
  }
  if (score >= 60) {
    return {
      pill: 'bg-[var(--brand-soft)] text-[var(--brand)] border-[var(--brand-border)]',
      bar: 'bg-[var(--brand)]',
      text: 'text-[var(--brand)]',
    };
  }
  return {
    pill: 'bg-[var(--surface-sub)] text-[var(--ink-2)] border-[var(--border)]',
    bar: 'bg-[var(--muted)]',
    text: 'text-[var(--ink-2)]',
  };
}

export function BackingQualityRowPill({ quality }: { quality: BackingQualitySummary }) {
  const tone = scoreToneClasses(quality.backing_score, quality.watery_capped);
  const summary = quality.summary_zh.trim();
  return (
    <div
      data-testid="row-backing-quality-pill"
      title={`关注成色 ${quality.backing_score}（${quality.tier_label_zh}）${summary ? ` · ${summary}` : ''}`}
      className="inline-flex items-center gap-1 max-w-full min-w-0"
    >
      <span
        className={`shrink-0 inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10.5px] font-semibold mono-num leading-none whitespace-nowrap ${tone.pill}`}
      >
        <span>成色 {quality.backing_score}</span>
      </span>
      {summary && (
        <span className="text-[11px] text-[var(--muted)] truncate max-w-[155px] sm:max-w-[180px]">
          {summary}
        </span>
      )}
    </div>
  );
}

export function BackingQualityCard({ quality, variant = 'detailed' }: BackingQualityCardProps) {
  const tone = scoreToneClasses(quality.backing_score, quality.watery_capped);
  const vcCount = Math.max(0, quality.vc_founder_count);
  const sniperCount = Math.max(0, quality.sniper_hunter_count);
  const builderCount = Math.max(0, quality.builder_bd_count);
  const wateryCount = Math.max(0, quality.watery_count);
  const totalSegs = Math.max(1, vcCount + sniperCount + builderCount + wateryCount);

  const segments = [
    { key: 'vc', label: 'VC/联创', count: vcCount, color: 'bg-[var(--brand)]', dot: 'bg-[var(--brand)]' },
    { key: 'sniper', label: '狙击手', count: sniperCount, color: 'bg-[var(--green)]', dot: 'bg-[var(--green)]' },
    { key: 'builder', label: 'Builder/生态', count: builderCount, color: 'bg-[var(--violet)]', dot: 'bg-[var(--violet)]' },
    { key: 'watery', label: '广撒网号', count: wateryCount, color: 'bg-[var(--amber)]', dot: 'bg-[var(--amber)]' },
  ].filter((s) => s.count > 0);

  if (variant === 'compact') {
    return (
      <div
        data-testid="inspector-overview-backing-strip"
        className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface-sub)]/65 px-3.5 py-2.5 space-y-2"
      >
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-wrap">
            <span className="text-[11.5px] font-medium text-[var(--muted)]">关注人成色</span>
            <span
              className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] font-semibold mono-num ${tone.pill}`}
            >
              <span>成色 {quality.backing_score}</span>
              <span className="opacity-70">·</span>
              <span>{quality.tier_label_zh}</span>
            </span>
            {quality.cross_circle_count >= 2 && (
              <span className="inline-flex items-center gap-1 rounded-md bg-[var(--violet-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--violet)] whitespace-nowrap">
                <Layers size={10.5} />
                <span>跨圈共振 {quality.cross_circle_count}</span>
              </span>
            )}
          </div>
          {quality.summary_zh && (
            <span className="text-[11.5px] text-[var(--ink-2)] font-medium truncate max-w-full">
              {quality.summary_zh}
            </span>
          )}
        </div>

        {segments.length > 0 && (
          <div className="h-1.5 w-full rounded-full bg-[var(--border-soft)] overflow-hidden flex gap-0.5">
            {segments.map((seg) => (
              <div
                key={seg.key}
                style={{ width: `${Math.max(8, Math.round((seg.count / totalSegs) * 100))}%` }}
                className={`h-full rounded-full ${seg.color}`}
                title={`${seg.label} ${seg.count} 人`}
              />
            ))}
          </div>
        )}

        {(wateryCount > 0 || quality.watery_capped) && (
          <div className="flex items-center gap-1.5 text-[11px] text-[var(--amber-ink)]">
            <AlertCircle size={12} className="shrink-0" />
            <span>
              {quality.watery_capped
                ? `含 ${wateryCount} 个广撒网水号，系统已触发成色封顶保护`
                : `关注人中含 ${wateryCount} 个广撒网水号，已自动降权计分`}
            </span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-testid="inspector-backing-quality-card"
      className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] p-3.5 space-y-3"
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div className="space-y-1 min-w-0">
          <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--ink)]">
            <ShieldCheck size={14} className="text-[var(--brand)] shrink-0" />
            <span>关注成分构成卡</span>
          </div>
          {quality.summary_zh && (
            <p className="m-0 text-xs text-[var(--muted)] leading-relaxed">{quality.summary_zh}</p>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {quality.cross_circle_count >= 2 && (
            <span className="inline-flex items-center gap-1 rounded-lg border border-[var(--violet-border)] bg-[var(--violet-soft)] px-2 py-1 text-[11px] font-semibold text-[var(--violet)] whitespace-nowrap">
              <Sparkles size={11} />
              <span>跨圈共振 · {quality.cross_circle_count} 圈层</span>
            </span>
          )}
          <div
            className={`rounded-xl border px-2.5 py-1 text-right leading-tight mono-num ${tone.pill}`}
          >
            <div className="text-[15px] font-bold">{quality.backing_score}</div>
            <div className="text-[10px] font-medium opacity-85">{quality.tier_label_zh}</div>
          </div>
        </div>
      </div>

      {/* Distribution bar */}
      {segments.length > 0 && (
        <div className="space-y-2">
          <div className="h-2 w-full rounded-full bg-[var(--surface-sub)] overflow-hidden flex gap-0.5">
            {segments.map((seg) => (
              <div
                key={seg.key}
                style={{ width: `${Math.max(8, Math.round((seg.count / totalSegs) * 100))}%` }}
                className={`h-full first:rounded-l-full last:rounded-r-full ${seg.color}`}
              />
            ))}
          </div>
          <div className="grid grid-cols-2 gap-1.5">
            {[
              { key: 'vc', label: 'VC / 联创', count: vcCount, dot: 'bg-[var(--brand)]' },
              { key: 'sniper', label: '惜关狙击手', count: sniperCount, dot: 'bg-[var(--green)]' },
              { key: 'builder', label: 'Builder / 生态', count: builderCount, dot: 'bg-[var(--violet)]' },
              { key: 'watery', label: '广撒网水号', count: wateryCount, dot: 'bg-[var(--amber)]' },
            ].map((cell) => (
              <div
                key={cell.key}
                className="rounded-lg bg-[var(--surface-sub)]/75 px-2.5 py-1.5 flex items-center justify-between gap-1.5 text-[11px]"
              >
                <span className="inline-flex items-center gap-1.5 text-[var(--muted)] truncate">
                  <span className={`h-1.5 w-1.5 rounded-full shrink-0 ${cell.dot}`} />
                  <span className="truncate">{cell.label}</span>
                </span>
                <span className="font-semibold text-[var(--ink)] mono-num">{cell.count}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {(wateryCount > 0 || quality.watery_capped) && (
        <div
          data-testid="backing-watery-warning"
          className="rounded-lg border border-[var(--amber-border)] bg-[var(--amber-soft)] px-3 py-2 text-[11.5px] text-[var(--amber-ink)] flex items-start gap-2 leading-relaxed"
        >
          <AlertCircle size={13.5} className="shrink-0 mt-0.5" />
          <span>
            {quality.watery_capped
              ? `当前关注阵容含 ${wateryCount} 个广撒网水号且缺少核心 VC/狙击手共振，成色分已触发封顶限制。`
              : `检测到 ${wateryCount} 个广撒网水号关注，评分计算已自动降权去水，请重点参考上方核心圈层构成。`}
          </span>
        </div>
      )}
    </div>
  );
}
