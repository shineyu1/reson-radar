/**
 * Reson V3 — Single Source of Truth for `launch_timing_status` & `when_actionable` (`<= 140` lines).
 *
 * Strictly enforces 4 mutually exclusive timing states:
 * - `confirmed_pre_launch`: explicit FUTURE open/start time (`starts_at > nowMs`), not yet open.
 * - `live_open`: confirmed live/ongoing (active live/ongoing campaign or milestone, or `starts_at <= nowMs` not ended, or `live_operating` stage).
 * - `post_tge`: token already launched on secondary market with no active/upcoming round.
 * - `launch_time_unknown`: no explicit open/campaign time and not live/post_tge.
 *
 * NEVER uses `first_observed_at`, `first_seen_at`, or historical post timestamps as open time.
 */

import { type LaunchTimingStatus } from '@reson/core';
import type { ProjectCampaignRow } from './project-campaigns.js';
import type { ProjectRow } from './project-types.js';

const BJ_OFFSET_MS = 8 * 3_600_000;
const MIN_VALID_TS_MS = Date.UTC(2020, 0, 1);
const CLOCK_SKEW_MS = 5 * 60_000;

export interface ActiveMilestoneTimingLike {
  status?: string | null;
  starts_at?: string | null;
  ends_at?: string | null;
  time_label_zh?: string | null;
  stage_name_zh?: string | null;
  action_url?: string | null;
}

export interface ResolvedLaunchTiming {
  timing_status: LaunchTimingStatus;
  beijing_time_text_zh: string;
  is_live_confirmed: boolean;
  upcoming_open_ms: number | null;
}

export function formatBeijingTimeZh(iso: string | null | undefined): string | null {
  if (!iso || !String(iso).trim()) return null;
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return null;
  const d = new Date(ms + BJ_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `北京时间 ${y}-${m}-${day} ${hh}:${mm}`;
}

export function normalizeUtcToBeijingCopy(raw: string | null | undefined): string {
  let s = String(raw || '').trim();
  if (!s || !/\bUTC\b/i.test(s)) return s;
  // Remove redundant parenthesized raw UTC mirror when Beijing time is already shown
  s = s.replace(/[（(]\s*(?:原\s*)?\d{1,2}:\d{2}\s*UTC\s*[）)]/gi, '');
  s = s.replace(/[（(]\s*UTC\+8\s*[,，]\s*原[^）)]*UTC[^）)]*[）)]/gi, '（北京时间）');
  // Convert explicit ISO/date-time UTC strings into Beijing Time
  s = s.replace(
    /(\d{4}-\d{2}-\d{2})[T\s](\d{2}:\d{2})(?::\d{2})?\s*(?:\(\s*UTC\s*\)|UTC)/gi,
    (_m, datePart: string, timePart: string) => formatBeijingTimeZh(`${datePart}T${timePart}:00Z`) || `${datePart} ${timePart}`,
  );
  // Convert date-only UTC tags like "2026-12-22 (UTC)" or "(2026-12-22 UTC)"
  s = s.replace(/(\d{4}-\d{2}-\d{2})\s*[（(]?\s*UTC\s*[）)]?/gi, '北京时间 $1');
  s = s.replace(/[（(]\s*UTC\s*[）)]/gi, '（北京时间）');
  s = s.replace(/\bUTC(?!\s*[+-]\d)\b/gi, '北京时间');
  return s.replace(/\s{2,}/g, ' ').trim();
}

export function resolveEarliestValidIso(
  nowMs: number,
  ...candidates: Array<string | null | undefined>
): string | null {
  const capMs = nowMs + CLOCK_SKEW_MS;
  let bestMs = Infinity;
  let bestIso: string | null = null;
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms) || ms < MIN_VALID_TS_MS || ms > capMs) continue;
    if (ms < bestMs) {
      bestMs = ms;
      bestIso = s;
    }
  }
  return bestIso;
}

export function resolveLatestValidIso(
  nowMs: number,
  ...candidates: Array<string | null | undefined>
): string | null {
  const capMs = nowMs + CLOCK_SKEW_MS;
  let bestMs = -Infinity;
  let bestIso: string | null = null;
  for (const raw of candidates) {
    const s = String(raw || '').trim();
    if (!s) continue;
    const ms = Date.parse(s);
    if (!Number.isFinite(ms) || ms < MIN_VALID_TS_MS || ms > capMs) continue;
    if (ms > bestMs) {
      bestMs = ms;
      bestIso = s;
    }
  }
  return bestIso;
}

function parseFiniteMs(iso: string | null | undefined): number | null {
  if (!iso || !String(iso).trim()) return null;
  const ms = Date.parse(String(iso));
  return Number.isFinite(ms) ? ms : null;
}

function formatLiveWindowTextZh(endsAtIso: string | null | undefined, nowMs: number): string {
  const endsMs = parseFiniteMs(endsAtIso);
  if (endsMs !== null && endsMs > nowMs) {
    const endBj = formatBeijingTimeZh(endsAtIso);
    if (endBj) return `进行中，截止${endBj}`;
  }
  return '已开放（进行中）';
}

const WITHDRAWN_CAMPAIGN_STATUSES = new Set(['ended', 'full', 'cancelled']);
const LIVE_STAGES = new Set(['live', 'live_open', 'mainnet_live', 'beta_live']);
const POST_TGE_TOKENS = new Set(['launched', 'post_tge']);
const POST_TGE_STAGES = new Set(['post_tge', 'tge_live']);

const WAITLIST_OR_ANCILLARY_RE =
  /邮箱等待名单|邮箱候补|等待名单|候补名单|阿尔法候补|白名单(?:开放)?申请|抽白|贴纸(?:创作)?挑战|视频(?:创作)?挑战|创作者?挑战|征文挑战|Sepolia|测试网(?:运行|开放|阶段)|仅限\s*KOL|定向内测|内测邀请码|日期未公布|文档[、,，\s]*合约[、,，\s]*(?:参与)?入口(?:均)?未公布|\b(?:email\s+waitlist|alpha\s+waitlist|waitlist\s+open|whitelist\s+(?:application|raffle|open)|sticker\s+challenge|video\s+challenge|creator\s+challenge|sepolia|testnet|kol[\s-]*only|invite[\s-]*only|opening\s+soon|date\s+unannounced)\b/i;

const CONFIRMED_PUBLIC_MAINNET_RE =
  /主网已(?:正式)?上线|主网公测已开放|已开放公开(?:发币|创建|交易|参与)|主网(?:做市|交易|协议)已上线|\b(?:mainnet\s+(?:is\s+)?(?:now\s+)?live|public\s+(?:token\s+creation|launch|trading)\s+(?:is\s+)?live)\b/i;

function isWaitlistOrAncillaryText(text: string): boolean {
  if (!text.trim()) return false;
  return WAITLIST_OR_ANCILLARY_RE.test(text) && !CONFIRMED_PUBLIC_MAINNET_RE.test(text);
}

export function resolveProjectTimingAndActionable(input: {
  row: Pick<ProjectRow, 'launch_timing_status' | 'token_status' | 'stage'>;
  activeCampaign?: ProjectCampaignRow | null;
  nextMilestone?: ActiveMilestoneTimingLike | null;
  launchStage?: 'pre_launch' | 'live_operating' | 'post_tge' | null;
  nowMs: number;
}): ResolvedLaunchTiming {
  const { row, activeCampaign, nextMilestone, launchStage, nowMs } = input;

  // 0. Strict Post-TGE Precedence: token_status='post_tge'/'launched' or stage='post_tge' NEVER reports `live_open`!
  const ts = String(row.token_status || '').trim().toLowerCase();
  const st = String(row.stage || '').trim().toLowerCase();
  if (POST_TGE_TOKENS.has(ts) || POST_TGE_STAGES.has(st)) {
    return { timing_status: 'post_tge', beijing_time_text_zh: '已发币', is_live_confirmed: false, upcoming_open_ms: null };
  }

  // 0.5 Waitlist / testnet / sticker-video contest / unverified guard (prevents Madang/Loaf/GIWA/Nylum false `live_open`)
  const rowAny = row as Record<string, unknown>;
  const guardCopy = `${rowAny.one_liner_zh || ''} ${rowAny.one_liner_en || ''} ${rowAny.campaign_phase_zh || ''} ${rowAny.window_text_zh || ''}`;
  const isWaitlistOrUnverified = isWaitlistOrAncillaryText(guardCopy);
  const campaignCopy = activeCampaign ? `${activeCampaign.title_zh || ''} ${activeCampaign.eligibility_zh || ''}` : '';
  const isCampaignAncillary = Boolean(
    activeCampaign &&
      (isWaitlistOrAncillaryText(campaignCopy) ||
        String(activeCampaign.campaign_kind || '').toLowerCase() === 'testnet_sprint'),
  );
  const milestoneCopy = nextMilestone ? `${nextMilestone.stage_name_zh || ''} ${nextMilestone.time_label_zh || ''}` : '';
  const isMilestoneAncillary = Boolean(nextMilestone && isWaitlistOrAncillaryText(milestoneCopy));

  // 1. Active decoupled campaign takes precedence when genuinely live or scheduled in the future
  if (activeCampaign) {
    const cmpStatus = String(activeCampaign.status || '').trim().toLowerCase();
    if (!WITHDRAWN_CAMPAIGN_STATUSES.has(cmpStatus)) {
      const cmpStartsMs = parseFiniteMs(activeCampaign.starts_at);
      const cmpEndsMs = parseFiniteMs(activeCampaign.ends_at);
      const isOngoingByClock =
        cmpStartsMs !== null && cmpStartsMs <= nowMs && (cmpEndsMs === null || cmpEndsMs > nowMs);
      if ((cmpStatus === 'live' || isOngoingByClock) && !isWaitlistOrUnverified && !isCampaignAncillary) {
        return {
          timing_status: 'live_open',
          beijing_time_text_zh: formatLiveWindowTextZh(activeCampaign.ends_at, nowMs),
          is_live_confirmed: true,
          upcoming_open_ms: null,
        };
      }
      if (cmpStartsMs !== null && cmpStartsMs > nowMs) {
        return {
          timing_status: 'confirmed_pre_launch',
          beijing_time_text_zh:
            formatBeijingTimeZh(activeCampaign.starts_at) ||
            normalizeUtcToBeijingCopy(activeCampaign.time_display_zh) ||
            '时间待定',
          is_live_confirmed: false,
          upcoming_open_ms: cmpStartsMs,
        };
      }
    }
  }

  // 2. Active (non-ended) milestone window
  if (nextMilestone) {
    const msStatus = String(nextMilestone.status || '').trim().toLowerCase();
    const msStartsMs = parseFiniteMs(nextMilestone.starts_at);
    const msEndsMs = parseFiniteMs(nextMilestone.ends_at);
    const msIsEnded = msStatus === 'ended' || (msEndsMs !== null && msEndsMs <= nowMs);
    if (!msIsEnded) {
      const msIsLive =
        msStatus === 'live' ||
        msStatus === 'ongoing' ||
        (msStartsMs !== null && msStartsMs <= nowMs && (msEndsMs === null || msEndsMs > nowMs));
      if (msIsLive && !isWaitlistOrUnverified && !isMilestoneAncillary) {
        return {
          timing_status: 'live_open',
          beijing_time_text_zh: formatLiveWindowTextZh(nextMilestone.ends_at, nowMs),
          is_live_confirmed: true,
          upcoming_open_ms: null,
        };
      }
      if (msStartsMs !== null && msStartsMs > nowMs) {
        return {
          timing_status: 'confirmed_pre_launch',
          beijing_time_text_zh: formatBeijingTimeZh(nextMilestone.starts_at) || '时间待定',
          is_live_confirmed: false,
          upcoming_open_ms: msStartsMs,
        };
      }
    }
  }

  // 3. Explicit persisted launch_timing_status (e.g. curator/verdict override)
  const explicit = String(row.launch_timing_status || '').trim().toLowerCase();
  if (explicit === 'live_open' && !isWaitlistOrUnverified && !isCampaignAncillary) {
    return { timing_status: 'live_open', beijing_time_text_zh: '已确认开放', is_live_confirmed: true, upcoming_open_ms: null };
  }
  if (explicit === 'confirmed_pre_launch') {
    return { timing_status: 'confirmed_pre_launch', beijing_time_text_zh: '开盘时间待同步', is_live_confirmed: false, upcoming_open_ms: null };
  }
  if (explicit === 'post_tge') {
    return { timing_status: 'post_tge', beijing_time_text_zh: '已发币', is_live_confirmed: false, upcoming_open_ms: null };
  }
  if (explicit === 'launch_time_unknown') {
    return { timing_status: 'launch_time_unknown', beijing_time_text_zh: '时间待定', is_live_confirmed: false, upcoming_open_ms: null };
  }

  // 4. Deterministic fallback from launchStage / stage
  if (launchStage === 'post_tge') {
    return { timing_status: 'post_tge', beijing_time_text_zh: '已发币', is_live_confirmed: false, upcoming_open_ms: null };
  }
  if ((launchStage === 'live_operating' || LIVE_STAGES.has(st)) && !isWaitlistOrUnverified && !isCampaignAncillary) {
    return { timing_status: 'live_open', beijing_time_text_zh: '已开放（进行中）', is_live_confirmed: true, upcoming_open_ms: null };
  }
  return { timing_status: 'launch_time_unknown', beijing_time_text_zh: '时间待定', is_live_confirmed: false, upcoming_open_ms: null };
}
