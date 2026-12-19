import { Activity, Clock, Flame, TrendingDown, TrendingUp } from 'lucide-react';
import { formatHumanCountdown } from '../lib/calendar-ics';
import { formatFollowers, formatRelativeTime } from '../lib/format';
import { useI18n } from '../lib/i18n';
import type { ProjectDetail, ProjectSummary } from '../types/api';
import { LiveCountdown } from './LiveCountdown';

interface TrackingTelemetryStripProps {
  item: ProjectSummary;
  detail: ProjectDetail | null;
}

export function MiniBarSparkline({ data, className = '' }: { data?: number[] | null; className?: string }) {
  const pts = (data || []).filter((n) => Number.isFinite(n) && n >= 0);
  if (pts.length < 2) return null;
  const min = Math.min(...pts);
  const max = Math.max(...pts);
  const span = Math.max(1, max - min);
  const rising = pts[pts.length - 1]! >= pts[0]!;
  return (
    <span
      className={`inline-flex items-end gap-[2px] h-4 shrink-0 ${className}`}
      aria-hidden="true"
      title={pts.map((v) => formatFollowers(v)).join(' → ')}
    >
      {pts.slice(-7).map((v, idx) => {
        const pct = max === min ? 55 : Math.round(25 + ((v - min) / span) * 75);
        return (
          <span
            key={idx}
            style={{ height: `${pct}%` }}
            className={`w-[3px] rounded-[1px] ${
              idx === pts.slice(-7).length - 1
                ? rising ? 'bg-[var(--green)]' : 'bg-[var(--amber)]'
                : rising ? 'bg-[var(--brand)] opacity-45' : 'bg-[var(--muted)] opacity-35'
            }`}
          />
        );
      })}
    </span>
  );
}

export function TrackingTelemetryStrip({ item, detail }: TrackingTelemetryStripProps) {
  const { lang, pick, bilingual } = useI18n();
  const tel = detail?.tracking_telemetry;
  if (!tel) return null;

  const heatBadge =
    tel.heat_status === 'heating'
      ? { Icon: Flame, cls: 'bg-[var(--green-soft)] text-[var(--green)]', text: bilingual(tel.heat_label_zh, tel.heat_label_en) }
      : tel.heat_status === 'cooling'
        ? { Icon: TrendingDown, cls: 'bg-[var(--amber-soft)] text-[var(--amber-ink)]', text: bilingual(tel.heat_label_zh, tel.heat_label_en) }
        : { Icon: Activity, cls: 'bg-[var(--surface)] text-[var(--ink-2)] border border-[var(--border-soft)]', text: bilingual(tel.heat_label_zh, tel.heat_label_en) };

  const folDelta = tel.followers_24h_delta !== 0 ? tel.followers_24h_delta : tel.followers_7d_delta;
  const folPct = tel.followers_24h_delta !== 0 ? tel.followers_24h_pct : tel.followers_7d_pct;
  const folWindow = tel.followers_24h_delta !== 0 ? '24h' : '7d';

  const nextMs = item.next_milestone && item.next_milestone.status !== 'ended' ? item.next_milestone : null;
  const targetIso =
    nextMs?.starts_at && Date.parse(nextMs.starts_at) > Date.now()
      ? nextMs.starts_at
      : nextMs?.ends_at && Date.parse(nextMs.ends_at) > Date.now()
        ? nextMs.ends_at
        : null;
  const inferredFirst = !nextMs ? tel.upcoming_inferred[0] || null : null;

  return (
    <section
      data-testid="tracking-telemetry-strip"
      className="shrink-0 px-4 sm:px-6 py-3 border-b border-[var(--border-soft)] bg-[var(--surface-sub)]/45 space-y-2"
    >
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {/* Cell 1: Followers + 7d sparkline */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 min-w-0">
          <div className="flex items-center justify-between gap-1 text-[10.5px] text-[var(--muted)]">
            <span>{pick(`粉丝 (${folWindow})`, `Followers (${folWindow})`)}</span>
            <MiniBarSparkline data={tel.sparkline_7d} />
          </div>
          <div className="mt-1 flex items-baseline gap-1.5 flex-wrap mono-num">
            <span className="text-[13.5px] font-semibold text-[var(--ink)]">{formatFollowers(tel.followers_now)}</span>
            {folDelta !== 0 && (
              <span className={`text-[11px] font-medium ${folDelta > 0 ? 'text-[var(--green)]' : 'text-[var(--rose)]'}`}>
                {folDelta > 0 ? `+${formatFollowers(folDelta)}` : formatFollowers(folDelta)}
                {folPct !== 0 ? ` (${folPct > 0 ? '+' : ''}${folPct.toFixed(1)}%)` : ''}
              </span>
            )}
          </div>
        </div>

        {/* Cell 2: Smart Money */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 min-w-0">
          <div className="text-[10.5px] text-[var(--muted)]">{pick('聪明钱关注', 'Smart Money')}</div>
          <div className="mt-1 flex items-baseline gap-1.5 flex-wrap mono-num">
            <span className="text-[13.5px] font-semibold text-[var(--ink)]">{tel.smart_total}{pick(' 位', '')}</span>
            {tel.smart_delta_7d > 0 ? (
              <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[var(--green)]">
                <TrendingUp size={10.5} />
                <span>+{tel.smart_delta_7d} {pick('近7天', '7d')}</span>
              </span>
            ) : (
              <span className="text-[11px] text-[var(--muted)]">{pick('近7天平稳', 'steady 7d')}</span>
            )}
          </div>
        </div>

        {/* Cell 3: Heat Status */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 min-w-0">
          <div className="text-[10.5px] text-[var(--muted)]">{pick('热度状态', 'Heat Status')}</div>
          <div className="mt-1 flex items-center gap-1.5">
            <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold ${heatBadge.cls}`}>
              <heatBadge.Icon size={11} />
              <span>{heatBadge.text}</span>
            </span>
          </div>
        </div>

        {/* Cell 4: Next Node / Stage */}
        <div className="rounded-xl border border-[var(--border-soft)] bg-[var(--surface)] px-3 py-2 min-w-0">
          <div className="text-[10.5px] text-[var(--muted)]">{pick('最近节点', 'Next Catalyst')}</div>
          <div className="mt-1 text-[12px] font-medium text-[var(--ink)] truncate mono-num">
            {targetIso ? (
              <span className="text-[var(--amber-ink)] font-semibold">
                <LiveCountdown target={targetIso} render={(_, rem) => formatHumanCountdown(rem, lang)} />
              </span>
            ) : inferredFirst ? (
              <span className="text-[var(--brand)]">{bilingual(inferredFirst.date_label_zh, inferredFirst.date_label_en)}</span>
            ) : (
              <span>{detail?.campaign?.phase || pick('持续巡检中', 'Monitoring')}</span>
            )}
          </div>
        </div>
      </div>

      {/* Trigger Explanation + Last Check Timestamp */}
      <div className="flex items-center justify-between gap-2 flex-wrap text-[11px] text-[var(--muted)] px-0.5">
        <span className="truncate">{bilingual(tel.heat_reason_zh, tel.heat_reason_en)}</span>
        {tel.last_checked_at && (
          <span className="inline-flex items-center gap-1 shrink-0 mono-num">
            <Clock size={10.5} />
            <span>{pick('上次巡检 ', 'Checked ')}{formatRelativeTime(tel.last_checked_at, lang)}</span>
          </span>
        )}
      </div>
    </section>
  );
}
