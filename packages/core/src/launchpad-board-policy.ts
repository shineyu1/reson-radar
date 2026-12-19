/**
 * Single Source of Truth (SSOT) — Launchpad 3-Column Board MECE Policy (`<= 120L`).
 * Buckets every launchpad candidate into strictly one of 3 mutually exclusive, collectively
 * exhaustive columns:
 *   - `'mature_live'`:      Live/operating/post-TGE or in the 69-venue watchlist (non-teaser)
 *   - `'upcoming_launch'`:  Pre-launch with active unexpired milestone or explicit upcoming cues
 *   - `'newly_discovered'`: Ultra-early pre-launch newly captured launchpads
 */

import { LAUNCHPAD_WATCHLIST } from './launchpad-watchlist.js';
import {
  resolveProjectLaunchStage,
  type ProjectLaunchStage,
  type ProjectPreLaunchInput,
} from './project-prelaunch.js';

export type LaunchpadBoardColumn = 'mature_live' | 'upcoming_launch' | 'newly_discovered';

export const UPCOMING_LAUNCH_CUE_RE =
  /(?:即将上线|明日开盘|开盘|公测|倒计时|白名单|候补|开放预约)|\b(?:launching|beta\s+soon|coming\s+soon|opens|whitelist|mint|waitlist|testnet)\b/i;

const PURE_PRELAUNCH_TEASER_RE =
  /(?:尚未上线|还未上线|暂未上线|未开盘|即将于|即将上线|明日开盘|倒计时|敬请期待)|\b(?:not\s+yet\s+live|coming\s+soon|launching\s+soon|opens\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)|waitlist\s+open)\b/i;

const WATCHLIST_HANDLE_SET: ReadonlySet<string> = new Set(
  LAUNCHPAD_WATCHLIST
    .map((lp) => String(lp.x_handle || '').trim().replace(/^@+/, '').toLowerCase())
    .filter(Boolean),
);

export function isWatchlistLaunchpadHandle(handle?: string | null): boolean {
  const clean = String(handle || '').trim().replace(/^@+/, '').toLowerCase();
  return Boolean(clean && WATCHLIST_HANDLE_SET.has(clean));
}

export interface LaunchpadBoardColumnInput extends ProjectPreLaunchInput {
  launch_stage?: ProjectLaunchStage | null;
  in_watchlist?: boolean;
  has_upcoming_milestone?: boolean;
  recent_activity_text?: string | null;
}

/**
 * Deterministic MECE 3-column bucketing for Launchpads.
 * Guarantees every input lands in exactly one of:
 *   `'mature_live' | 'upcoming_launch' | 'newly_discovered'`.
 */
export function resolveLaunchpadBoardColumn(
  input: LaunchpadBoardColumnInput,
): LaunchpadBoardColumn {
  const stage: ProjectLaunchStage = input.launch_stage ?? resolveProjectLaunchStage(input);

  const upcomingHaystack = [
    input.one_liner_zh ?? input.oneLinerZh,
    input.one_liner_en ?? input.oneLinerEn,
    input.why_worth_zh,
    input.why_worth_en,
    input.stage,
    input.campaign_phase_zh,
    input.campaign_phase_en,
    input.recent_activity_text,
  ]
    .filter(Boolean)
    .join(' ');

  if (stage === 'live_operating' || stage === 'post_tge') {
    return 'mature_live';
  }

  const inWatchlist = input.in_watchlist ?? isWatchlistLaunchpadHandle(input.handle);
  if (inWatchlist && !PURE_PRELAUNCH_TEASER_RE.test(upcomingHaystack)) {
    return 'mature_live';
  }

  if (input.has_upcoming_milestone || UPCOMING_LAUNCH_CUE_RE.test(upcomingHaystack)) {
    return 'upcoming_launch';
  }

  return 'newly_discovered';
}
