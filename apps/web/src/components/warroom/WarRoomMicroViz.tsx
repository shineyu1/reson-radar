import { useId, useState } from 'react';
import { Lock } from 'lucide-react';
import { useI18n } from '../../lib/i18n';
import type { SmartMoneyCircleKind, SmartMoneyScoutItem } from '../../types/warroom-pulse';
import { Avatar } from '../Avatar';

export function formatCompactCount(val: number | null | undefined, lang: 'zh' | 'en' = 'zh'): string {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return '—';
  if (lang === 'zh') {
    if (val >= 1e8) return `${(val / 1e8).toFixed(2)}亿`;
    if (val >= 1e4) return `${(val / 1e4).toFixed(val >= 1e6 ? 0 : 1)}万`;
    return Math.round(val).toLocaleString();
  }
  if (val >= 1e9) return `${(val / 1e9).toFixed(2)}B`;
  if (val >= 1e6) return `${(val / 1e6).toFixed(2)}M`;
  if (val >= 1e3) return `${(val / 1e3).toFixed(1)}K`;
  return Math.round(val).toLocaleString();
}

export function DeltaText({
  value,
  className = '',
}: {
  value: number | null | undefined;
  className?: string;
}) {
  if (value === null || value === undefined || !Number.isFinite(value) || Math.abs(value) < 0.05) {
    return null;
  }
  const pos = value > 0;
  return (
    <span
      className={`mono-num font-medium ${
        pos ? 'text-[var(--green)]' : 'text-[var(--rose)]'
      } ${className}`}
    >
      {pos ? '+' : ''}
      {value.toFixed(Math.abs(value) >= 100 ? 0 : 1)}%
    </span>
  );
}

interface MiniSparklineProps {
  data?: number[];
  width?: number;
  height?: number;
  tone?: 'auto' | 'emerald' | 'rose' | 'brand';
  className?: string;
}

export function MiniSparkline({
  data,
  width = 72,
  height = 24,
  tone = 'auto',
  className = '',
}: MiniSparklineProps) {
  const gradId = useId().replace(/:/g, '');
  const clean = (data || []).filter((n) => Number.isFinite(n));
  if (clean.length < 2) return null;

  const min = Math.min(...clean);
  const max = Math.max(...clean);
  const span = max - min || 1;
  const padX = 2.5;
  const padY = 3;
  const innerW = width - padX * 2;
  const innerH = height - padY * 2;

  const pts = clean.map((v, i) => ({
    x: padX + (i / (clean.length - 1)) * innerW,
    y: padY + innerH - ((v - min) / span) * innerH,
  }));

  let lineD = `M ${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(pts.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = Math.max(padY, Math.min(height - padY, p1.y + (p2.y - p0.y) / 6));
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = Math.max(padY, Math.min(height - padY, p2.y - (p3.y - p1.y) / 6));
    lineD += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }

  const last = pts[pts.length - 1];
  const areaD = `${lineD} L ${last.x.toFixed(1)} ${(height - 1).toFixed(1)} L ${pts[0].x.toFixed(1)} ${(height - 1).toFixed(1)} Z`;

  const delta = clean[clean.length - 1] - clean[0];
  const resolved =
    tone === 'auto' ? (delta > 0 ? 'emerald' : delta < 0 ? 'rose' : 'brand') : tone;
  const strokeVar =
    resolved === 'emerald'
      ? 'var(--green)'
      : resolved === 'rose'
        ? 'var(--rose)'
        : 'var(--brand)';

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      aria-hidden="true"
      className={`shrink-0 overflow-visible ${className}`}
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={strokeVar} stopOpacity="0.24" />
          <stop offset="100%" stopColor={strokeVar} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={areaD} fill={`url(#${gradId})`} />
      <path
        d={lineD}
        stroke={strokeVar}
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx={last.x} cy={last.y} r="2.1" fill={strokeVar} />
    </svg>
  );
}

export function circleRingClass(kind: SmartMoneyCircleKind): string {
  if (kind === 'vc_institution') return 'ring-[var(--brand)]';
  if (kind === 'protocol_core') return 'ring-[var(--green)]';
  return 'ring-[var(--border)]';
}

export function circleLabel(kind: SmartMoneyCircleKind, pick: (zh: string, en: string) => string): string {
  if (kind === 'vc_institution') return pick('机构 / VC', 'VC / Fund');
  if (kind === 'protocol_core') return pick('公链 / 协议核心', 'Core / Protocol');
  return pick('一线猎手', 'Top Hunter');
}

interface SmartAvatarStackProps {
  scouts: SmartMoneyScoutItem[];
  max?: number;
  size?: number;
  totalHint?: number;
  onOpenProject?: (handle: string) => void;
  onOpenUpgrade?: () => void;
}

export function SmartAvatarStack({
  scouts,
  max = 5,
  size = 24,
  totalHint,
  onOpenProject,
  onOpenUpgrade,
}: SmartAvatarStackProps) {
  const { pick } = useI18n();
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const shown = scouts.slice(0, max);
  if (shown.length === 0) return null;

  const extra = Math.max(0, (totalHint ?? scouts.length) - shown.length);
  const activeScout = hoveredIdx !== null ? shown[hoveredIdx] : null;

  return (
    <div
      className="relative inline-flex items-center"
      onMouseLeave={() => setHoveredIdx(null)}
    >
      <div className="flex items-center -space-x-1.5">
        {shown.map((s, idx) => (
          <button
            key={`${s.handle || s.display_name}-${idx}`}
            type="button"
            onMouseEnter={() => setHoveredIdx(idx)}
            onFocus={() => setHoveredIdx(idx)}
            onClick={(e) => {
              e.stopPropagation();
              if (s.locked) {
                onOpenUpgrade?.();
              } else {
                setHoveredIdx(hoveredIdx === idx ? null : idx);
              }
            }}
            style={{ width: size, height: size }}
            className="relative rounded-full ring-2 ring-[var(--surface)] bg-[var(--surface-sub)] overflow-hidden inline-flex items-center justify-center transition-transform duration-150 hover:scale-110 hover:z-20"
            title={s.locked ? pick('Pro 解锁聪明钱身份与关注动态', 'Pro unlocks scout dossier') : s.display_name}
          >
            {s.locked ? (
              <span className="w-full h-full bg-[var(--surface-elev)] flex items-center justify-center text-[var(--muted)]">
                <Lock size={Math.max(10, Math.round(size * 0.42))} />
              </span>
            ) : (
              <Avatar src={s.avatar_url} handle={s.handle} name={s.display_name} size={size} />
            )}
          </button>
        ))}
      </div>

      {extra > 0 && (
        <span className="ml-1.5 text-[11px] mono-num font-medium text-[var(--muted)]">
          +{extra}
        </span>
      )}

      {activeScout && (
        <div
          onClick={(e) => e.stopPropagation()}
          className="absolute left-0 top-full mt-2 z-50 w-[264px] rounded-xl border border-[var(--border)] bg-[var(--surface-elev)]/95 backdrop-blur-md p-3 shadow-[var(--shadow-lg)] text-left"
        >
          <div className="flex items-center gap-2.5">
            {activeScout.locked ? (
              <div className="h-8 w-8 rounded-full border border-[var(--border)] bg-[var(--surface-sub)] flex items-center justify-center text-[var(--muted)] shrink-0">
                <Lock size={13} />
              </div>
            ) : (
              <Avatar src={activeScout.avatar_url} handle={activeScout.handle} name={activeScout.display_name} size={32} />
            )}
            <div className="min-w-0 flex-1">
              <div className="text-[13px] font-semibold text-[var(--ink)] truncate">
                {activeScout.display_name}
              </div>
              <div className="text-[11px] text-[var(--muted)] truncate">
                {activeScout.org_or_title || pick('Web3 早期项目观察者', 'Early Web3 Observer')}
              </div>
            </div>
          </div>

          {activeScout.followed_projects.length > 0 && (
            <div className="mt-2.5 pt-2 border-t border-[var(--border-soft)] space-y-1">
              <div className="text-[11px] text-[var(--muted)]">
                {pick('近期关注项目', 'Recently followed')}
              </div>
              <div className="flex flex-wrap gap-1">
                {activeScout.followed_projects.slice(0, 4).map((fp, i) => (
                  <button
                    key={`${fp.handle || fp.display_name}-${i}`}
                    type="button"
                    onClick={() => {
                      if (fp.locked || !fp.handle) onOpenUpgrade?.();
                      else onOpenProject?.(fp.handle);
                    }}
                    className="h-6 px-2 rounded-md bg-[var(--surface-sub)] hover:bg-[var(--hover)] text-[11px] font-medium text-[var(--ink-2)] hover:text-[var(--ink)] inline-flex items-center gap-1 transition-colors duration-150"
                  >
                    <span className="max-w-[110px] truncate">{fp.display_name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {activeScout.locked && (
            <button
              type="button"
              onClick={() => onOpenUpgrade?.()}
              className="mt-2.5 w-full h-7 rounded-md bg-[var(--brand)] text-[var(--accent-btn-fg)] text-[11.5px] font-semibold hover:opacity-90 transition-opacity duration-150"
            >
              {pick('升级 Pro 查看聪明钱完整名单', 'Upgrade to unlock full roster')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
