/**
 * Pure deterministic rules & formatters for Playing-Now real-time buzz scoring.
 */

export const HOUR_MS = 3_600_000;
export const DAY_MS = 86_400_000;
export const PLAYING_NOW_HALF_LIFE_HOURS = 24;
export const PLAYING_NOW_STALE_DECAY_DAYS = 7;
export const PLAYING_NOW_STALE_ZERO_DAYS = 12;
export const PLAYING_NOW_STALE_DECAY_FACTOR = 0.25;
export const SURGING_OBS_DARK_HORSE_MIN_SCORE = 35;

export interface PlayingNowMilestoneLike {
  status?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
}

export interface PlayingNowMetrics {
  mention_scouts_72h: number; mention_scouts_24h: number;
  core_mention_scouts_24h?: number;
  weighted_mentions_72h: number; decayed_mentions_72h?: number;
  follow_scouts_72h: number; follow_scouts_24h: number;
  weighted_follows_72h: number; decayed_follows_72h?: number;
  latest_activity_ms?: number; latest_activity_hours?: number | null;
}

export interface PlayingNowEvaluation {
  playing_now_score: number; playing_now_reason_zh: string;
  mention_scouts_72h: number; mention_scouts_24h: number;
  follow_scouts_72h: number; follow_scouts_24h: number;
  latest_activity_ms: number; latest_activity_hours: number | null;
  qualifies: boolean;
}

export interface PlayingNowTop3Item {
  handle: string; display_name: string; grade: string; pool_tier: string; chain_label: string;
  playing_now_score: number; playing_now_reason_zh: string;
  mention_scouts_72h: number; mention_scouts_24h: number; follow_scouts_72h: number;
  followers_now: number; one_liner_zh: string;
}

/**
 * Only exempts `staleDays` decay/zeroing when a non-ended/non-cancelled milestone has:
 * 1) an explicit future deadline `ends_at > nowMs`, OR
 * 2) an explicit `starts_at >= nowMs - 7d` (started within 7d or upcoming) without an expired `ends_at`.
 * Indefinite `ongoing` milestones with `ends_at = null` and `starts_at < nowMs - 7d` (or null) do NOT exempt.
 */
export function hasFreshBoundedMilestone(
  milestones: ReadonlyArray<PlayingNowMilestoneLike> | null | undefined,
  nowMs: number,
): boolean {
  if (!milestones || milestones.length === 0) return false;
  const recentStartFloorMs = nowMs - PLAYING_NOW_STALE_DECAY_DAYS * DAY_MS;
  for (const m of milestones) {
    const status = String(m.status || '').trim().toLowerCase();
    if (status === 'ended' || status === 'cancelled') continue;
    const endsRaw = String(m.ends_at || '').trim();
    if (endsRaw) {
      const endsMs = Date.parse(endsRaw);
      if (Number.isFinite(endsMs) && endsMs > nowMs) return true;
      if (Number.isFinite(endsMs) && endsMs <= nowMs) continue;
    }
    const startsRaw = String(m.starts_at || '').trim();
    if (startsRaw) {
      const startsMs = Date.parse(startsRaw);
      if (Number.isFinite(startsMs) && startsMs >= recentStartFloorMs) return true;
    }
  }
  return false;
}

export function computeHourlyDecay(ageHours: number, halfLifeHours = PLAYING_NOW_HALF_LIFE_HOURS): number {
  const h = Math.max(0, Number.isFinite(ageHours) ? ageHours : 72);
  return Math.pow(0.5, h / halfLifeHours);
}

export function formatPlayingNowReasonZh(
  mentionScouts72h: number,
  followScouts72h: number,
  opts?: { mentionScouts24h?: number; followScouts24h?: number; latestActivityHours?: number | null },
): string {
  const m = Math.max(0, Math.floor(mentionScouts72h));
  const f = Math.max(0, Math.floor(followScouts72h));
  if (m === 0 && f === 0) return '';
  const m24 = Math.max(0, Math.floor(opts?.mentionScouts24h ?? 0));
  const f24 = Math.max(0, Math.floor(opts?.followScouts24h ?? 0));
  const allWithin24h = opts !== undefined && m24 === m && f24 === f && (m24 > 0 || f24 > 0);
  const latestH = opts?.latestActivityHours;
  const prefix = allWithin24h && latestH !== null && latestH !== undefined && latestH <= 6
    ? '近6h'
    : allWithin24h
      ? '近24h'
      : '近72h';
  if (m > 0 && f > 0) return `${prefix} ${m}位博主讨论 · ${f}位新关注`;
  if (m > 0) return `${prefix} ${m}位博主讨论`;
  return `${prefix} ${f}位新关注`;
}

export function isSurgingObservationDarkHorse(input: {
  poolTier?: string | null;
  grade?: string | null;
  sybilStatus?: string | null;
  playingNowScore: number;
  mentionScouts24h: number;
  followScouts24h: number;
}): boolean {
  if (String(input.poolTier || '').trim().toLowerCase() !== 'observation') return false;
  const g = String(input.grade || '').trim().toUpperCase();
  if (g !== 'S' && g !== 'A' && g !== 'B') return false;
  if (String(input.sybilStatus || '').trim().toLowerCase() === 'suspected_farm') return false;
  if (input.playingNowScore < SURGING_OBS_DARK_HORSE_MIN_SCORE) return false;
  return input.mentionScouts24h >= 1 || input.followScouts24h >= 2;
}

export function formatPlayingNowTop3DigestLines(items: ReadonlyArray<PlayingNowTop3Item>, isEn = false): string[] {
  if (items.length === 0) return [];
  const header = isEn
    ? '🔥 Playing Now Top 3 (Untracked Dark Horses):'
    : '🔥 今日圈内最热 Top 3（未追踪黑马）：';
  const rows = items.map(
    (it, idx) =>
      `${idx + 1}. **${it.display_name}** (@${it.handle} · ${it.grade}) — ${it.playing_now_reason_zh}（热度 ${it.playing_now_score}）`,
  );
  return [header, ...rows];
}
