import { useEffect, useState, type ReactNode } from 'react';

export const DEFAULT_LIVE_THRESHOLD_MS = 48 * 3600 * 1000;

type TickListener = (nowMs: number) => void;

const secondSubscribers = new Set<TickListener>();
let secondTimerId: number | null = null;

function subscribeSecondTick(listener: TickListener): () => void {
  secondSubscribers.add(listener);
  if (secondTimerId === null && typeof window !== 'undefined') {
    secondTimerId = window.setInterval(() => {
      const now = Date.now();
      secondSubscribers.forEach((fn) => fn(now));
    }, 1000);
  }
  return () => {
    secondSubscribers.delete(listener);
    if (secondSubscribers.size === 0 && secondTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(secondTimerId);
      secondTimerId = null;
    }
  };
}

const minuteSubscribers = new Set<TickListener>();
let minuteTimerId: number | null = null;

function subscribeMinuteTick(listener: TickListener): () => void {
  minuteSubscribers.add(listener);
  if (minuteTimerId === null && typeof window !== 'undefined') {
    minuteTimerId = window.setInterval(() => {
      const now = Date.now();
      minuteSubscribers.forEach((fn) => fn(now));
    }, 60_000);
  }
  return () => {
    minuteSubscribers.delete(listener);
    if (minuteSubscribers.size === 0 && minuteTimerId !== null && typeof window !== 'undefined') {
      window.clearInterval(minuteTimerId);
      minuteTimerId = null;
    }
  };
}

export function parseCountdownTargetMs(target?: number | string | null): number | null {
  if (target === null || target === undefined || target === '') return null;
  if (typeof target === 'number') return Number.isFinite(target) ? target : null;
  const parsed = Date.parse(target);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatLiveCountdown(
  remainingMs: number,
  liveThresholdMs = DEFAULT_LIVE_THRESHOLD_MS
): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) return '已到达';
  const dayMs = 24 * 3_600_000;
  if (remainingMs < dayMs && remainingMs <= liveThresholdMs) {
    const totalSec = Math.floor(remainingMs / 1000);
    const hrs = Math.floor(totalSec / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (v: number) => String(v).padStart(2, '0');
    return `剩 ${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
  }
  const totalHours = Math.floor(remainingMs / 3_600_000);
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `剩 ${days}天${hours}时` : `剩 ${days}天`;
}

export function getLiveCountdownSubscriberCount(): number {
  return secondSubscribers.size;
}

export interface LiveCountdownProps {
  target?: number | string | null;
  render?: (nowMs: number, remainingMs: number) => ReactNode;
  liveThresholdMs?: number;
  fallback?: ReactNode;
  className?: string;
}

/**
 * Independent leaf countdown component.
 * Shares a single module-level interval only while <48h instances are mounted;
 * ZERO root-level 1s React re-renders.
 */
export function LiveCountdown({
  target,
  render,
  liveThresholdMs = DEFAULT_LIVE_THRESHOLD_MS,
  fallback = null,
  className = '',
}: LiveCountdownProps) {
  const targetMs = parseCountdownTargetMs(target);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  const diff = targetMs !== null ? targetMs - nowMs : -1;
  const shouldTickSecond = diff > 0 && diff <= liveThresholdMs;
  const shouldTickMinute = diff > liveThresholdMs;

  useEffect(() => {
    if (shouldTickSecond) return subscribeSecondTick(setNowMs);
    if (shouldTickMinute) return subscribeMinuteTick(setNowMs);
    return undefined;
  }, [shouldTickSecond, shouldTickMinute]);

  if (targetMs === null) return <>{fallback}</>;
  const remaining = targetMs - nowMs;

  if (render) {
    return (
      <span data-testid="live-countdown" className={`mono-num ${className}`.trim()}>
        {render(nowMs, remaining)}
      </span>
    );
  }

  if (remaining <= 0) return <>{fallback ?? <span className={`mono-num ${className}`.trim()}>00:00:00</span>}</>;

  return (
    <span data-testid="live-countdown" className={`mono-num ${className}`.trim()}>
      {formatLiveCountdown(remaining, liveThresholdMs)}
    </span>
  );
}
