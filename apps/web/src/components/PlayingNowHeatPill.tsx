import { Flame } from 'lucide-react';

export interface PlayingNowHeatPillProps {
  reason?: string | null;
  score?: number | null;
  className?: string;
}

/**
 * Restrained heat capsule for projects with active 72h scout buzz (`playing_now_reason_zh`).
 * Uses Reson's warm ember tokens (`--btc-soft` / `--btc-border` / `--btc-ink`) for crisp
 * light & dark legibility without overpowering the project title.
 */
export function PlayingNowHeatPill({ reason, score, className = '' }: PlayingNowHeatPillProps) {
  const clean = String(reason || '').trim();
  if (!clean) return null;

  const titleText =
    typeof score === 'number' && score > 0
      ? `${clean}（热度指数 ${Math.round(score)}）`
      : clean;

  return (
    <span
      data-testid="row-playing-now-pill"
      title={titleText}
      className={`inline-flex items-center gap-1 rounded-md border border-[var(--btc-border)] bg-[var(--btc-soft)] px-1.5 py-0.5 text-[10.5px] font-semibold leading-none text-[var(--btc-ink)] max-w-full min-w-0 ${className}`}
    >
      <Flame size={10.5} strokeWidth={2.2} className="shrink-0 text-[var(--btc)]" aria-hidden="true" />
      <span className="truncate">{clean}</span>
    </span>
  );
}
