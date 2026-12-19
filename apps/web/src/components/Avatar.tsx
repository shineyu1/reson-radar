import { useEffect, useRef, useState } from 'react';
import { Lock, User } from 'lucide-react';
import type { SmartCircleMember, SmartCircleSummary } from '../types/api';

interface AvatarProps {
  src?: string | null;
  handle?: string | null;
  name: string;
  size?: number;
  rounded?: 'md' | 'full';
  locked?: boolean;
  className?: string;
}

function isUsableAvatarUrl(url?: string | null): url is string {
  return Boolean(url && !url.includes('locked_early_gem') && !url.includes('/api/avatar/role_'));
}

function buildXFallbackAvatarUrl(handle?: string | null): string | null {
  const clean = String(handle || '').replace(/^@+/, '').trim();
  if (!clean || !/^[a-zA-Z0-9_]{1,30}$/.test(clean)) return null;
  return `/api/avatar/x/${encodeURIComponent(clean)}`;
}

export function Avatar({
  src,
  handle,
  name,
  size = 28,
  rounded = 'md',
  locked = false,
  className = '',
}: AvatarProps) {
  const primarySrc = !locked && isUsableAvatarUrl(src) ? src : null;
  const fallbackXSrc = locked ? null : buildXFallbackAvatarUrl(handle);
  const [stage, setStage] = useState<'primary' | 'x_fallback' | 'initial'>(
    primarySrc ? 'primary' : fallbackXSrc ? 'x_fallback' : 'initial'
  );
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setStage(primarySrc ? 'primary' : fallbackXSrc ? 'x_fallback' : 'initial');
  }, [primarySrc, fallbackXSrc, locked]);

  const activeSrc = stage === 'primary' ? primarySrc : stage === 'x_fallback' ? fallbackXSrc : null;

  const advanceStage = () => {
    setStage((prev) => {
      if (prev === 'primary' && fallbackXSrc) return 'x_fallback';
      return 'initial';
    });
  };

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth === 0) {
      advanceStage();
    }
  }, [activeSrc]);

  const radiusCls = rounded === 'full' ? 'rounded-full' : 'rounded-xl';
  const frameCls = 'ring-1 ring-[var(--border)] bg-[var(--surface-sub)]';

  if (locked) {
    return (
      <span
        className={`inline-flex shrink-0 items-center justify-center ${radiusCls} ${frameCls} text-[var(--muted)] ${className}`}
        style={{ width: size, height: size }}
        aria-label="Locked"
      >
        <Lock size={Math.max(11, Math.round(size * 0.44))} strokeWidth={1.6} />
      </span>
    );
  }

  if (activeSrc) {
    return (
      <img
        ref={imgRef}
        src={activeSrc}
        alt={name}
        width={size}
        height={size}
        loading="lazy"
        referrerPolicy="no-referrer"
        onLoad={(e) => {
          if (e.currentTarget.naturalWidth === 0) advanceStage();
        }}
        onError={advanceStage}
        className={`shrink-0 object-cover ${radiusCls} ${frameCls} ${className}`}
        style={{ width: size, height: size }}
      />
    );
  }

  const initial = (name || '?').replace(/^@/, '').trim().slice(0, 1).toUpperCase() || '?';
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center ${radiusCls} ${frameCls} font-semibold text-[var(--ink-2)] select-none ${className}`}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(11, Math.round(size * 0.42)),
      }}
      aria-label={name}
    >
      {initial}
    </span>
  );
}

function CircleAvatarDot({ url }: { url?: string }) {
  const [failed, setFailed] = useState(false);
  const imgRef = useRef<HTMLImageElement>(null);

  useEffect(() => {
    setFailed(false);
  }, [url]);

  useEffect(() => {
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth === 0) {
      setFailed(true);
    }
  }, [url, failed]);

  if (url && !failed) {
    return (
      <img
        ref={imgRef}
        src={url}
        alt=""
        width={24}
        height={24}
        loading="lazy"
        referrerPolicy="no-referrer"
        onLoad={(e) => {
          if (e.currentTarget.naturalWidth === 0) setFailed(true);
        }}
        onError={() => setFailed(true)}
        className="h-6 w-6 rounded-full object-cover ring-2 ring-[var(--surface)] bg-[var(--surface-sub)]"
      />
    );
  }

  return (
    <span
      className="h-6 w-6 rounded-full ring-2 ring-[var(--surface)] border border-[var(--border)] bg-[var(--surface-sub)] text-[var(--muted)] inline-flex items-center justify-center"
      aria-hidden="true"
    >
      <User size={12} strokeWidth={1.6} />
    </span>
  );
}

const STACK_ROLE_FALLBACK: Record<string, string> = {
  vc_fund: '风投机构', chain_official: '公链官方', launchpad_exchange: '平台与孵化',
  founder_builder: '项目联创', community_hunter: '早期猎手', sensor: '情报信源',
};

/**
 * Interactive stacked smart-money avatars ("叠叠乐"):
 * Hovering each avatar gently lifts/scales it and opens a clean identity card.
 * Non-owners never see private hunter handles (enforced server-side).
 */
export function StackedCircleAvatars({
  summary,
  maxAvatars = 3,
  showCount = true,
}: {
  summary?: SmartCircleSummary | null;
  maxAvatars?: number;
  showCount?: boolean;
}) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const total = summary?.total_count ?? 0;
  if (total <= 0) {
    return <span className="text-xs text-[var(--muted-2)] mono-num">—</span>;
  }

  const rawMembers = (summary?.members || []).filter((m) => isUsableAvatarUrl(m.avatar_url) || Boolean(m.handle || m.display_name));
  const items: SmartCircleMember[] = rawMembers.length > 0
    ? rawMembers.slice(0, maxAvatars)
    : (summary?.avatar_urls || []).filter(isUsableAvatarUrl).slice(0, maxAvatars).map((url): SmartCircleMember => ({
        avatar_url: url,
        display_name: '聪明账号',
        role_label_zh: '聪明账号',
      }));

  const slotCount = items.length;
  const overflow = Math.max(0, total - slotCount);
  const active = hoveredIdx !== null ? items[hoveredIdx] ?? null : null;

  return (
    <div
      data-testid="stacked-circle-avatars"
      className="relative inline-flex items-center"
      onMouseLeave={() => setHoveredIdx(null)}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center -space-x-2">
        {slotCount > 0 ? (
          items.map((m, idx) => {
            const label = m.display_name || m.role_label_zh || '聪明账号';
            const cleanHandle = m.handle ? m.handle.replace(/^@+/, '') : null;
            return (
              <button
                key={`${cleanHandle || m.avatar_url || label}-${idx}`}
                type="button"
                onMouseEnter={() => setHoveredIdx(idx)}
                onFocus={() => setHoveredIdx(idx)}
                onClick={(e) => {
                  e.stopPropagation();
                  if (cleanHandle) {
                    window.open(`https://x.com/${encodeURIComponent(cleanHandle)}`, '_blank', 'noopener,noreferrer');
                  } else {
                    setHoveredIdx((prev) => (prev === idx ? null : idx));
                  }
                }}
                aria-label={label}
                className="relative rounded-full transition-transform duration-150 hover:scale-125 hover:-translate-y-0.5 hover:z-20 focus:outline-none"
              >
                {isUsableAvatarUrl(m.avatar_url) || cleanHandle ? (
                  <Avatar
                    src={m.avatar_url}
                    handle={cleanHandle}
                    name={label}
                    size={24}
                    rounded="full"
                    className="!ring-2 !ring-[var(--surface)]"
                  />
                ) : (
                  <CircleAvatarDot />
                )}
              </button>
            );
          })
        ) : (
          <CircleAvatarDot />
        )}
        {(slotCount === 0 || overflow > 0) && (
          <span className="h-6 min-w-[26px] px-1.5 rounded-full bg-[var(--surface-sub)] border border-[var(--border)] ring-2 ring-[var(--surface)] text-[11px] font-medium text-[var(--ink-2)] mono-num inline-flex items-center justify-center">
            {slotCount > 0 ? `+${overflow}` : total}
          </span>
        )}
      </div>
      {showCount && slotCount > 0 && overflow === 0 && (
        <span className="ml-1.5 text-xs font-medium text-[var(--ink-2)] mono-num">
          {total}
        </span>
      )}

      {active && (
        <div
          data-testid="smart-avatar-hover-card"
          className="absolute right-0 top-full mt-2 z-50 w-[228px] rounded-xl border border-[var(--border)] bg-[var(--surface-elev)]/95 backdrop-blur-md p-2.5 shadow-[var(--shadow-lg)] text-left pointer-events-auto"
        >
          <div className="flex items-center gap-2">
            <Avatar
              src={active.avatar_url}
              handle={active.handle || null}
              name={active.display_name || active.role_label_zh || 'S'}
              size={30}
              rounded="full"
            />
            <div className="min-w-0 flex-1 leading-tight">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className="text-[12.5px] font-semibold text-[var(--ink)] truncate">
                  {active.display_name || active.role_label_zh || '聪明账号'}
                </span>
                {active.tier && (
                  <span className="shrink-0 rounded bg-[var(--brand-soft)] text-[var(--brand)] px-1 py-0 text-[10px] font-semibold mono-num">
                    {active.tier}
                  </span>
                )}
              </div>
              {active.handle ? (
                <a
                  href={`https://x.com/${encodeURIComponent(active.handle)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[11px] text-[var(--brand)] hover:underline truncate block mono-num"
                >
                  @{active.handle}
                </a>
              ) : (
                <div className="text-[11px] text-[var(--muted)] truncate">
                  {active.role_label_zh || STACK_ROLE_FALLBACK[active.entity_type || ''] || '聪明钱观察源'}
                </div>
              )}
            </div>
          </div>
          {(active.org_or_title || active.role_label_zh) && (
            <div className="mt-1.5 pt-1.5 border-t border-[var(--border-soft)] text-[11px] text-[var(--ink-2)] truncate">
              {active.org_or_title || active.role_label_zh}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
