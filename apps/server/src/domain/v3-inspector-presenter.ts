/**
 * Reson V3 Wave 2A — List 2-Line Summary + Right-Pane Four-Questions Inspector Presenter (`<= 270` lines).
 * Strictly aligned with `docs/PRODUCT_CONSTITUTION_V3.md` Section 1 & 4.
 */

import type { DatabaseSync } from 'node:sqlite';
import { classifyProjectSector, isDisabledSmartAccountHandle, isWatchlistLaunchpadHandle, isZeroAiPlaceholderSummary, sanitizeUserFacingText, type LaunchTimingStatus } from '@reson/core';
import type { ProjectCampaignRow } from './project-campaigns.js';
import type { ProjectRow } from './project-types.js';
import { safeJsonParse } from './tracking-export.js';
import { deriveV3ParticipationProfile, type V3ParticipationProfileDto } from './v3-participation-profile.js';
import {
  formatBeijingTimeZh,
  normalizeUtcToBeijingCopy,
  resolveEarliestValidIso,
  resolveProjectTimingAndActionable,
  type ActiveMilestoneTimingLike,
} from './v3-timing-ssot.js';
import {
  buildProjectRiskBadges,
  evaluateV3RiskSignals,
  type V3EngagementAnomalyRiskDto,
  type V3PromoOrSameSourceRiskDto,
  type V3RiskBadgeDto,
  type V3RiskSignalsDto,
  type V3TwitterChangeRiskDto,
} from './v3-risk-signals.js';

export {
  buildProjectRiskBadges,
  evaluateV3RiskSignals,
  formatBeijingTimeZh,
  type V3EngagementAnomalyRiskDto,
  type V3PromoOrSameSourceRiskDto,
  type V3RiskBadgeDto,
  type V3RiskSignalsDto,
  type V3TwitterChangeRiskDto,
};

export interface V3WhatPlayDto {
  one_liner_zh: string;
  threshold_zh: string | null;
  participation_profile?: V3ParticipationProfileDto;
}

export interface V3WhoFirstFoundItemDto {
  handle: string;
  action: 'follow' | 'original_post' | 'repost' | 'official_site';
  observed_at: string | null;
  evidence_url: string | null;
  is_independent: boolean;
  label_zh: string;
}

export interface V3WhoFirstFoundDto {
  first_hunter_handle: string | null;
  first_action: 'follow' | 'original_post' | 'official_site' | 'unknown';
  first_observed_at: string | null;
  evidence_url: string | null;
  evidence_note_zh: string;
  independent_signal_count: number;
  smart_money_count: number;
  signal_breakdown_zh: string | null;
  discovery_channel_label_zh: string | null;
  propagation_count: number;
  items: V3WhoFirstFoundItemDto[];
}

export interface V3WhenActionableDto {
  timing_status: LaunchTimingStatus;
  beijing_time_text_zh: string;
  eligibility_zh: string | null;
  official_entry_url: string | null;
  original_post_url: string | null;
  is_live_confirmed: boolean;
}

export interface V3InspectorDto {
  what_play: V3WhatPlayDto;
  who_first_found: V3WhoFirstFoundDto;
  when_actionable: V3WhenActionableDto;
  risk_signals: V3RiskSignalsDto;
}

export interface V3ActiveCampaignSummaryDto {
  id: string;
  campaign_kind: string;
  title_zh: string;
  status: string;
  starts_at: string | null;
  ends_at: string | null;
  time_display_zh: string;
  quota_text_zh: string;
  entry_url: string;
  eligibility_zh: string;
  has_funding_badge: boolean;
  original_source_url: string;
}

export function toActiveCampaignSummary(c: ProjectCampaignRow | null | undefined): V3ActiveCampaignSummaryDto | null {
  if (!c) return null;
  return {
    id: c.id,
    campaign_kind: c.campaign_kind,
    title_zh: c.title_zh,
    status: c.status,
    starts_at: c.starts_at,
    ends_at: c.ends_at,
    time_display_zh: normalizeUtcToBeijingCopy(c.time_display_zh) || formatBeijingTimeZh(c.starts_at) || '时间待定',
    quota_text_zh: c.quota_text_zh || '名额未知',
    entry_url: c.entry_url || '',
    eligibility_zh: c.eligibility_zh || '',
    has_funding_badge: Number(c.has_funding_badge || 0) === 1,
    original_source_url: c.original_source_url || '',
  };
}

const PLACEHOLDER_COPY_RE =
  /^(?:资格条件待官方公布|门槛待核实|待官方公布|待公布|待补充|待核实|暂无|无|tbd|unknown|n\/a)$/i;

const THRESHOLD_ACTION_RE =
  /门槛|资格|要求|参与|申请|白名单|测试网|钱包|质押|邀请码|KYC|积分|注册|登录|领取|铸造|报名|免费|零撸|无需|开放|公测|内测|候补|入金|抵押|持仓|持有|创建|发币|交易|交互|\b(?:mint|waitlist|whitelist|testnet|beta|kyc|stake|deposit|claim|free|open|wallet|invite)\b/i;

const DANGLING_TAIL_RE =
  /(?:[，,、；;：:\s]|并公开征集|并支持|并提供|以及|并且|同时|包括|包含|其中|支持|面向|用于|通过|基于|并|且|与|及|和|或)\s*[A-Za-z0-9]{0,5}$/;

export function extractCleanEligibilityZh(...candidates: Array<string | null | undefined>): string | null {
  for (const raw of candidates) {
    const cleaned = sanitizeUserFacingText(String(raw || ''), { lang: 'zh' }).trim();
    if (!cleaned || PLACEHOLDER_COPY_RE.test(cleaned)) continue;
    return cleaned;
  }
  return null;
}

export function extractCleanThresholdZh(
  candidates: Array<string | null | undefined>,
  maxLen = 88,
): string | null {
  for (const raw of candidates) {
    const cleaned = sanitizeUserFacingText(String(raw || ''), { lang: 'zh' }).trim();
    if (!cleaned || PLACEHOLDER_COPY_RE.test(cleaned)) continue;

    const sentences = cleaned
      .split(/(?<=[。！？；.!?;])\s*/)
      .map((s) => s.trim())
      .filter(Boolean);

    const actionSentence = sentences.find((s) => THRESHOLD_ACTION_RE.test(s));
    const isLongBackgroundWithoutAction =
      !actionSentence && (cleaned.length > 48 || /^(?:这是一个|该协议|该项目|定位为|致力于|旨在)/.test(cleaned));
    if (isLongBackgroundWithoutAction) continue;
    const chosen = actionSentence ?? (cleaned.length <= maxLen ? cleaned : null);
    if (!chosen) continue;

    if (chosen.length <= maxLen) return chosen;

    // Cut strictly at clause boundary (never mid-word or dangling connector)
    const slice = chosen.slice(0, maxLen);
    let cutIdx = -1;
    for (const sep of ['。', '；', '！', '？', '.', ';', '!', '，', ',', '、']) {
      const idx = slice.lastIndexOf(sep);
      if (idx >= 12) cutIdx = Math.max(cutIdx, idx);
    }
    if (cutIdx < 12) continue;
    const trimmed = slice.slice(0, cutIdx).replace(DANGLING_TAIL_RE, '').replace(/[，,、；;：:\s]+$/, '').trim();
    if (trimmed.length >= 10) return `${trimmed}。`;
  }
  return null;
}

export function buildV3InspectorDto(
  intelDb: DatabaseSync,
  row: ProjectRow,
  opts: {
    nowMs: number;
    isOwner?: boolean;
    activeCampaign?: ProjectCampaignRow | null;
    nextMilestone?: ActiveMilestoneTimingLike | null;
    launchStage?: 'pre_launch' | 'live_operating' | 'post_tge' | null;
    smartMoneyCount?: number;
    bioDiffs?: Array<{ old_bio?: string; new_bio?: string; detected_at?: string }>;
  },
): V3InspectorDto {
  const hLower = row.handle.toLowerCase();
  const items: V3WhoFirstFoundItemDto[] = [];
  const independentPeople = new Set<string>();
  let propagationCount = 0;
  let hasReferralMention = false;
  let hasSameSourceRtOnly = false;

  const excludedScouts = new Set<string>();
  try {
    const disabledRows = intelDb.prepare(
      `SELECT LOWER(handle) AS h FROM smart_accounts WHERE LOWER(COALESCE(status, 'active')) IN ('paused', 'rejected', 'demoted')`,
    ).all() as Array<{ h?: string }>;
    for (const r of disabledRows) if (r.h) excludedScouts.add(r.h);
  } catch { /* minimal schema */ }
  const isScoutExcluded = (raw: string | null | undefined): boolean => {
    const clean = String(raw || '').trim().replace(/^@+/, '').toLowerCase();
    return !clean || isDisabledSmartAccountHandle(clean) || excludedScouts.has(clean);
  };

  try {
    const follows = intelDb.prepare(
      `SELECT LOWER(entity_handle) AS eh, first_seen_at FROM endorsement_edges WHERE LOWER(target_handle) = ? ORDER BY first_seen_at ASC LIMIT 20`,
    ).all(hLower) as Array<{ eh?: string; first_seen_at?: string }>;
    for (const f of follows) {
      if (!f.eh || f.eh === hLower || isScoutExcluded(f.eh)) continue;
      const isInd = !independentPeople.has(f.eh);
      independentPeople.add(f.eh);
      items.push({
        handle: f.eh, action: 'follow', observed_at: f.first_seen_at || null,
        evidence_url: `https://x.com/${f.eh}`, is_independent: isInd, label_zh: '新增关注',
      });
    }
  } catch { /* minimal schema */ }

  let organicMentions = 0;
  let repostMentions = 0;
  try {
    const mentions = intelDb.prepare(
      `SELECT LOWER(scout_handle) AS sh, tweet_url, posted_at, COALESCE(is_repost, 0) AS is_repost, COALESCE(has_referral_or_promo, 0) AS has_ref, origin_tweet_id
       FROM scout_mentions WHERE LOWER(target_handle) = ? ORDER BY posted_at ASC LIMIT 30`,
    ).all(hLower) as Array<{ sh?: string; tweet_url?: string; posted_at?: string; is_repost?: number; has_ref?: number; origin_tweet_id?: string }>;
    const seenOrigins = new Set<string>();
    for (const m of mentions) {
      if (!m.sh || isScoutExcluded(m.sh)) continue;
      if (Number(m.has_ref || 0) === 1) hasReferralMention = true;
      const originId = String(m.origin_tweet_id || '').trim();
      const isRt = Number(m.is_repost || 0) === 1 || (Boolean(originId) && seenOrigins.has(originId));
      if (originId) seenOrigins.add(originId);
      if (isRt) {
        repostMentions += 1;
        propagationCount += 1;
        items.push({
          handle: m.sh, action: 'repost', observed_at: m.posted_at || null,
          evidence_url: m.tweet_url || null, is_independent: false, label_zh: '同源转发',
        });
      } else {
        organicMentions += 1;
        const isInd = !independentPeople.has(m.sh);
        independentPeople.add(m.sh);
        items.push({
          handle: m.sh, action: 'original_post', observed_at: m.posted_at || null,
          evidence_url: m.tweet_url || null, is_independent: isInd,
          label_zh: Number(m.has_ref || 0) === 1 ? '原创（含返佣/推广）' : '原创分析',
        });
      }
    }
  } catch { /* minimal schema */ }

  if (repostMentions > 0 && organicMentions === 0 && independentPeople.size === 0) hasSameSourceRtOnly = true;

  // Official website corroboration NEVER inflates independent_signal_count
  if (row.website_url && /^https?:\/\//i.test(row.website_url)) {
    items.push({
      handle: row.handle, action: 'official_site', observed_at: row.first_seen_at || null,
      evidence_url: row.website_url, is_independent: false, label_zh: '官网佐证（不计关注人数）',
    });
  }

  items.sort((a, b) => (Date.parse(a.observed_at || '') || 9e15) - (Date.parse(b.observed_at || '') || 9e15));
  const earliest = items.find((i) => i.action !== 'repost') ?? null;

  let auditFirstAt: string | null = null;
  let auditHunter: string | null = null;
  try {
    const a = intelDb.prepare(
      `SELECT hunter_handle, first_observed_at FROM discovery_audit_records WHERE LOWER(project_handle) = ? ORDER BY first_observed_at ASC LIMIT 1`,
    ).get(hLower) as { hunter_handle?: string; first_observed_at?: string } | undefined;
    if (a?.first_observed_at) auditFirstAt = a.first_observed_at;
    if (a?.hunter_handle && !isScoutExcluded(a.hunter_handle)) auditHunter = a.hunter_handle;
  } catch { /* optional table */ }

  const cmp = opts.activeCampaign ?? null;
  const resolvedTiming = resolveProjectTimingAndActionable({
    row,
    activeCampaign: cmp,
    nextMilestone: opts.nextMilestone ?? null,
    launchStage: opts.launchStage ?? null,
    nowMs: opts.nowMs,
  });
  const timingStatus = resolvedTiming.timing_status;
  const bjText = resolvedTiming.beijing_time_text_zh;
  let profileChanges: Array<{ field_name?: string; old_val?: string; new_val?: string; detected_at?: string; is_strong?: number }> = [];
  try {
    profileChanges = intelDb
      .prepare(
        `SELECT field_name, old_val, new_val, detected_at, is_strong
         FROM profile_changes
         WHERE LOWER(project_handle) = ?
         ORDER BY detected_at DESC
         LIMIT 10`,
      )
      .all(hLower) as typeof profileChanges;
  } catch { /* optional table */ }

  const riskSignals = evaluateV3RiskSignals(row, {
    nowMs: opts.nowMs, bioDiffs: opts.bioDiffs, profileChanges, hasReferralMention, hasSameSourceRtOnly,
  });

  const indCount = independentPeople.size;
  const smCount = Math.max(0, Math.floor(Number(opts.smartMoneyCount ?? 0)));
  const signalBreakdownZh =
    indCount > 0 && smCount > 0 && indCount !== smCount
      ? (indCount > smCount ? `独立信号 ${indCount} 人（含 ${smCount} 位聪明钱）` : `独立信号 ${indCount} 人（聪明钱记录 ${smCount} 位）`)
      : null;
  const discoverer = String((row as unknown as Record<string, unknown>).first_discoverer || '').trim().toLowerCase();
  const hasSite = Boolean(row.website_url && /^https?:\/\//i.test(row.website_url));
  const discoveryChannelLabelZh =
    indCount === 0
      ? (isWatchlistLaunchpadHandle(row.handle) || discoverer === 'chain_portal_radar' || discoverer === 'github_web3_radar'
          ? '生态直录'
          : hasSite || discoverer === 'ct_log_radar'
            ? '官网收录'
            : '生态直录')
      : null;

  const evidenceNoteZh =
    indCount > 0
      ? `${signalBreakdownZh || `独立信号 ${indCount} 人`}${propagationCount > 0 ? ` · 同源传播 ${propagationCount} 次` : ''}（关注不等于推荐）`
      : `${discoveryChannelLabelZh} · 暂无独立猎手关注记录，以官方或线索记录为准`;

  const isLaunchpad = classifyProjectSector(row) === 'meme_launchpad' || Number(row.is_independent_launchpad || 0) === 1;
  const participationProfile = deriveV3ParticipationProfile({
    row,
    activeCampaign: cmp,
    timingStatus,
    isLaunchpad,
    nowMs: opts.nowMs,
  });

  // Fallback for earliest hunter when endorsement_edges/scout_mentions/audit had no row (e.g. tech.fun legacy endorsements)
  let fallbackHunter: string | null = null;
  if (!auditHunter && !earliest?.handle) {
    const endSum = safeJsonParse<{ top_endorsers?: Array<{ handle?: string }>; items?: Array<{ handle?: string }> }>(row.endorsement_summary_json, {});
    const cand = endSum.top_endorsers?.[0]?.handle || endSum.items?.[0]?.handle || '';
    const cleanCand = cand.replace(/^@+/, '').toLowerCase();
    if (cleanCand && cleanCand !== hLower && !isScoutExcluded(cleanCand)) {
      fallbackHunter = cleanCand;
    }
  }
  const resolvedFirstHunter = auditHunter || earliest?.handle || fallbackHunter || null;
  const resolvedFirstObservedAt = resolveEarliestValidIso(
    opts.nowMs,
    row.first_seen_at,
    row.created_at,
    earliest?.observed_at,
    auditFirstAt,
  );
  const resolvedEvidenceUrl =
    earliest?.evidence_url ||
    (resolvedFirstHunter ? `https://x.com/${resolvedFirstHunter}` : null) ||
    row.best_tweet_url ||
    row.website_url ||
    null;

  const isOwner = Boolean(opts.isOwner);
  const publicItems = items.filter((i) => i.action === 'official_site');
  const publicEvidenceUrl = row.best_tweet_url || row.website_url || null;

  return {
    what_play: {
      one_liner_zh: sanitizeUserFacingText(row.one_liner_zh || row.one_liner_en || '待补充玩法说明', { lang: 'zh' }),
      threshold_zh: extractCleanThresholdZh([
        cmp?.eligibility_zh,
        row.entry_play_tag_zh,
        row.how_to_play_zh && !isZeroAiPlaceholderSummary(row.how_to_play_zh) ? row.how_to_play_zh : null,
      ]),
      participation_profile: participationProfile,
    },
    who_first_found: {
      first_hunter_handle: isOwner ? resolvedFirstHunter : null,
      first_action: earliest ? (earliest.action === 'repost' ? 'unknown' : earliest.action) : (resolvedFirstHunter ? 'follow' : (hasSite ? 'official_site' : 'unknown')),
      first_observed_at: resolvedFirstObservedAt,
      evidence_url: isOwner ? resolvedEvidenceUrl : publicEvidenceUrl,
      evidence_note_zh: evidenceNoteZh,
      independent_signal_count: indCount,
      smart_money_count: smCount,
      signal_breakdown_zh: signalBreakdownZh,
      discovery_channel_label_zh: discoveryChannelLabelZh,
      propagation_count: propagationCount,
      items: isOwner ? items.slice(0, 12) : publicItems.slice(0, 4),
    },
    when_actionable: {
      timing_status: timingStatus,
      beijing_time_text_zh: bjText,
      eligibility_zh: extractCleanEligibilityZh(cmp?.eligibility_zh, row.entry_play_tag_zh),
      official_entry_url: cmp?.entry_url || opts.nextMilestone?.action_url || row.website_url || null,
      original_post_url: cmp?.original_source_url || row.best_tweet_url || null,
      is_live_confirmed: resolvedTiming.is_live_confirmed,
    },
    risk_signals: riskSignals,
  };
}
