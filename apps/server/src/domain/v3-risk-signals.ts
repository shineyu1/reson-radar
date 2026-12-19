/**
 * Reson V3 Wave 2A — Restrained Risk Signals Evaluator SSOT (`<= 210` lines).
 * Extracted from `v3-inspector-presenter.ts` so every module stays strictly `<= 400` lines.
 * - Zero arbitrary "bought account" labels; twitter rename/bio shift only states before -> after and NEVER blocks featured/push.
 * - Engagement anomaly shows yellow flag with full age/followers/window/evidence, or `insufficient_data` ("数据不足"); never throttles.
 * - Only verified fake / impersonation sets `verified_fake_blocked = true`.
 */

import { canonicalizeUrlForDiff, isCosmeticBioDiff } from '@reson/tools';
import type { ProjectRow } from './project-types.js';
import { safeJsonParse } from './tracking-export.js';

export interface V3ProfileChangeLike {
  field_name?: string;
  old_val?: string;
  new_val?: string;
  detected_at?: string;
  is_strong?: number;
}

export interface V3TwitterChangeRiskDto {
  changed: boolean;
  before_summary_zh: string | null;
  after_summary_zh: string | null;
  display_zh: string | null;
  changed_at: string | null;
  account_missing?: boolean;
}

export interface V3EngagementAnomalyRiskDto {
  flagged: boolean;
  status: 'normal' | 'yellow_flag' | 'insufficient_data';
  account_age_days: number | null;
  followers_count: number | null;
  observation_window_zh: string;
  evidence_zh: string;
}

export interface V3PromoOrSameSourceRiskDto {
  flagged: boolean;
  kind: 'referral' | 'concentrated_promo' | 'same_source_rt' | null;
  evidence_zh: string | null;
  awaiting_corroboration: boolean;
}

export interface V3RiskSignalsDto {
  twitter_change: V3TwitterChangeRiskDto;
  engagement_anomaly: V3EngagementAnomalyRiskDto;
  promo_or_same_source: V3PromoOrSameSourceRiskDto;
  verified_fake_blocked: boolean;
}

export interface V3RiskBadgeDto {
  code: 'twitter_change' | 'engagement_anomaly' | 'promo_or_same_source';
  tone: 'neutral' | 'yellow';
  label_zh: string;
}

const DAY_MS = 86_400_000;

export function evaluateV3RiskSignals(
  row: ProjectRow,
  opts: {
    nowMs: number;
    bioDiffs?: Array<{ old_bio?: string; new_bio?: string; detected_at?: string }>;
    profileChanges?: V3ProfileChangeLike[];
    hasReferralMention?: boolean;
    hasConcentratedPromo?: boolean;
    hasSameSourceRtOnly?: boolean;
  },
): V3RiskSignalsDto {
  const renameHist = safeJsonParse<Array<Record<string, unknown>>>(row.rename_history_json, []);
  const latestRename = renameHist.length > 0 ? renameHist[renameHist.length - 1] : null;
  const profileChanges = opts.profileChanges ?? [];
  const missingChange = profileChanges.find((c) => String(c.field_name || '').toLowerCase() === 'account_missing');
  const isMeaningfulProfChange = (c: V3ProfileChangeLike): boolean => {
    const f = String(c.field_name || '').toLowerCase();
    if (!['name', 'display_name', 'handle', 'bio', 'website', 'website_url'].includes(f)) return false;
    const o = String(c.old_val || '').trim();
    const n = String(c.new_val || '').trim();
    if ((!o && !n) || o === n) return false;
    if (f === 'bio') return !isCosmeticBioDiff(o, n);
    if (f === 'website' || f === 'website_url') {
      const oEmpty = !o || o === '（无）' || o === '(无)' || o === '空';
      const nCanon = canonicalizeUrlForDiff(n);
      if (!nCanon) return false;
      if (oEmpty && row.website_url && canonicalizeUrlForDiff(row.website_url) === nCanon) return false;
      return canonicalizeUrlForDiff(o) !== nCanon;
    }
    return true;
  };
  const latestProfChange = profileChanges.find(isMeaningfulProfChange);
  const meaningfulBioDiff = (opts.bioDiffs ?? []).find(
    (d) => d.old_bio && d.new_bio && !isCosmeticBioDiff(d.old_bio, d.new_bio),
  ) ?? null;

  let twitterChange: V3TwitterChangeRiskDto = {
    changed: false, before_summary_zh: null, after_summary_zh: null, display_zh: null, changed_at: null,
  };
  if (missingChange || String(row.health_status || '').toLowerCase() === 'confirmed_gone') {
    twitterChange = {
      changed: true,
      before_summary_zh: `@${row.handle}（正常）`,
      after_summary_zh: '官推账号已确认不存在/注销',
      display_zh: `官推异常：@${row.handle} 经跨源确认不存在或已注销`,
      changed_at: missingChange?.detected_at || row.updated_at || null,
      account_missing: true,
    };
  } else if (latestRename) {
    const before = String(latestRename.before || latestRename.old_handle || latestRename.from || '').trim();
    const after = String(latestRename.after || latestRename.new_handle || latestRename.to || row.display_name || row.handle).trim();
    const changedAt = String(latestRename.changed_at || latestRename.detected_at || '') || null;
    if (before && after && before.toLowerCase() !== after.toLowerCase()) {
      twitterChange = {
        changed: true,
        before_summary_zh: before,
        after_summary_zh: after,
        display_zh: `推特变更：原为 ${before} → 现为 ${after}`,
        changed_at: changedAt,
      };
    }
  } else if (latestProfChange && (latestProfChange.old_val || latestProfChange.new_val) && latestProfChange.old_val !== latestProfChange.new_val) {
    const field = String(latestProfChange.field_name || '').toLowerCase();
    const label = field === 'website' || field === 'website_url' ? '官网' : field === 'bio' ? '简介' : '名称';
    const bShort = String(latestProfChange.old_val || '空').slice(0, 48);
    const aShort = String(latestProfChange.new_val || '空').slice(0, 48);
    if (bShort !== aShort) {
      twitterChange = {
        changed: true,
        before_summary_zh: bShort,
        after_summary_zh: aShort,
        display_zh: `推特${label}变更：原为 ${bShort} → 现为 ${aShort}`,
        changed_at: latestProfChange.detected_at || null,
      };
    }
  } else if (meaningfulBioDiff && meaningfulBioDiff.old_bio && meaningfulBioDiff.new_bio) {
    const bShort = String(meaningfulBioDiff.old_bio).slice(0, 48);
    const aShort = String(meaningfulBioDiff.new_bio).slice(0, 48);
    if (bShort !== aShort) {
      twitterChange = {
        changed: true,
        before_summary_zh: bShort,
        after_summary_zh: aShort,
        display_zh: `推特变更：原为 ${bShort} → 现为 ${aShort}`,
        changed_at: meaningfulBioDiff.detected_at || null,
      };
    }
  }

  const createdMs = row.account_created_at ? Date.parse(row.account_created_at) : NaN;
  const accountAgeDays = Number.isFinite(createdMs) && createdMs <= opts.nowMs
    ? Math.max(0, Math.floor((opts.nowMs - createdMs) / DAY_MS))
    : null;
  const followersCount = row.current_followers ?? row.first_seen_followers ?? null;
  const botEvidence = safeJsonParse<Array<unknown>>(row.bot_evidence_json, []);
  const botRatio = row.bot_ratio !== null && row.bot_ratio !== undefined && Number.isFinite(Number(row.bot_ratio))
    ? Number(row.bot_ratio)
    : null;
  const botGrade = String(row.bot_grade || '').trim().toUpperCase();

  let engagementAnomaly: V3EngagementAnomalyRiskDto;
  const hasSample = (accountAgeDays !== null && followersCount !== null) || botRatio !== null || botEvidence.length > 0;
  const youngHugeFollowers = accountAgeDays !== null && followersCount !== null && accountAgeDays <= 30 && followersCount >= 50_000;
  const highBotRatio = botRatio !== null && botRatio >= 0.45;
  const poorBotGrade = botGrade === 'D' || botGrade === 'F' || botGrade === 'HIGH' || botGrade === 'SUSPECTED';

  if (!hasSample || (accountAgeDays === null && botRatio === null && botEvidence.length === 0)) {
    engagementAnomaly = {
      flagged: false, status: 'insufficient_data',
      account_age_days: accountAgeDays, followers_count: followersCount,
      observation_window_zh: '暂无完整观测窗口', evidence_zh: '数据不足',
    };
  } else if (youngHugeFollowers || highBotRatio || poorBotGrade) {
    const parts: string[] = [];
    if (accountAgeDays !== null) parts.push(`建号 ${accountAgeDays} 天`);
    if (followersCount !== null) parts.push(`粉丝 ${followersCount}`);
    if (botRatio !== null) parts.push(`异常互动占比 ${Math.round(botRatio * 100)}%`);
    if (botEvidence.length > 0) parts.push(String(botEvidence[0]).slice(0, 80));
    engagementAnomaly = {
      flagged: true, status: 'yellow_flag',
      account_age_days: accountAgeDays, followers_count: followersCount,
      observation_window_zh: '近 7 天互动观测',
      evidence_zh: parts.join(' · ') || '账号年龄、粉丝数与原创互动存在明显不匹配',
    };
  } else {
    engagementAnomaly = {
      flagged: false, status: 'normal',
      account_age_days: accountAgeDays, followers_count: followersCount,
      observation_window_zh: '近 7 天互动观测',
      evidence_zh: '建号时长、粉丝体量与互动表现基本匹配',
    };
  }

  const evSummary = safeJsonParse<Record<string, unknown>>(row.v3_evidence_summary_json, {});
  const awaitingCorrob = String(row.v3_featured_status || '').toLowerCase() === 'awaiting_corroboration'
    || Boolean(evSummary.awaiting_corroboration);
  const hasRef = Boolean(opts.hasReferralMention || evSummary.has_referral_or_promo || evSummary.hasReferralOrPromoOnly);
  const hasPromo = Boolean(opts.hasConcentratedPromo || evSummary.concentrated_promo);
  const hasSameRt = Boolean(opts.hasSameSourceRtOnly || evSummary.same_source_rt_only);
  const promoKind: V3PromoOrSameSourceRiskDto['kind'] = hasRef
    ? 'referral' : hasPromo ? 'concentrated_promo' : hasSameRt ? 'same_source_rt' : null;
  const promoOrSameSource: V3PromoOrSameSourceRiskDto = {
    flagged: promoKind !== null,
    kind: promoKind,
    evidence_zh: promoKind === 'referral'
      ? '观测到带返佣或邀请链接的推广线索，已与独立发现区分'
      : promoKind === 'concentrated_promo'
        ? '观测到集中推广迹象，已单独列出供核对'
        : promoKind === 'same_source_rt'
          ? '多条传播源自同一原帖转发，仅计传播不计跨圈独立发现'
          : null,
    awaiting_corroboration: awaitingCorrob,
  };

  const secAlert = safeJsonParse<Record<string, unknown>>(row.security_alert_json, {});
  const verifiedFakeBlocked =
    String(row.health_status || '').toLowerCase() === 'scam' ||
    secAlert.verified_fake === true ||
    (String(row.grade || '').toUpperCase() === 'REJECT' && /冒名|虚假|fake|impersonat/i.test(`${row.pool_reason_zh || ''} ${row.risk_note_zh || ''}`));

  return {
    twitter_change: twitterChange,
    engagement_anomaly: engagementAnomaly,
    promo_or_same_source: promoOrSameSource,
    verified_fake_blocked: verifiedFakeBlocked,
  };
}

export function buildProjectRiskBadges(risk: V3RiskSignalsDto): V3RiskBadgeDto[] {
  const badges: V3RiskBadgeDto[] = [];
  if (risk.twitter_change.changed) {
    badges.push({
      code: 'twitter_change',
      tone: risk.twitter_change.account_missing ? 'yellow' : 'neutral',
      label_zh: risk.twitter_change.account_missing ? '官推异常/不存在' : '推特变更',
    });
  }
  if (risk.engagement_anomaly.flagged) {
    badges.push({ code: 'engagement_anomaly', tone: 'yellow', label_zh: '互动异常' });
  }
  if (risk.promo_or_same_source.flagged) {
    badges.push({
      code: 'promo_or_same_source', tone: 'yellow',
      label_zh: risk.promo_or_same_source.kind === 'referral' ? '返佣线索' : '同源传播',
    });
  }
  return badges;
}
