/**
 * Reson V3 Wave 2B — Pure Response Adapters for Projects, 4-Question Inspector, and Calendar Campaigns.
 */

import { sanitizeUserCopy } from './copy-guard';
import { asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import type {
  V3ActiveCampaignSummaryDto,
  V3CalendarCampaignDto,
  V3DiscoverCountsContract,
  V3InspectorDto,
  V3LaunchTimingStatus,
  V3OpportunityFocusTag,
  V3ParticipationAccessStatus,
  V3ParticipationEffortLevel,
  V3ParticipationProfileDto,
  V3RiskBadgeDto,
  V3SourceGapItem,
} from '../types/v3-wave2b';

export function adaptV3ParticipationProfile(raw: unknown): V3ParticipationProfileDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const aRaw = asStr(r.access_status, 'unknown');
  const access_status: V3ParticipationAccessStatus =
    aRaw === 'public_open' || aRaw === 'gated' || aRaw === 'restricted' ? aRaw : 'unknown';
  const eRaw = asStr(r.effort_level, 'unknown');
  const effort_level: V3ParticipationEffortLevel =
    eRaw === 'instant' || eRaw === 'short_term' || eRaw === 'long_grind' ? eRaw : 'unknown';
  const fRaw = asStr(r.opportunity_focus_tag, 'early_watch');
  const opportunity_focus_tag: V3OpportunityFocusTag =
    fRaw === 'new_launchpad_open' || fRaw === 'post_tge_archive' || fRaw === 'routine' ? fRaw : 'early_watch';
  return {
    access_status,
    access_label_zh: sanitizeUserCopy(asStr(r.access_label_zh)) || '未公布',
    effort_level,
    effort_label_zh: sanitizeUserCopy(asStr(r.effort_label_zh)) || '未公布',
    hard_limits_zh: sanitizeUserCopy(asStr(r.hard_limits_zh)) || '未公布',
    opportunity_focus_tag,
    opportunity_focus_label_zh: sanitizeUserCopy(asStr(r.opportunity_focus_label_zh)) || '早期预热',
  };
}

function normTimingStatus(raw: unknown): V3LaunchTimingStatus {
  const s = asStr(raw).toLowerCase();
  if (s === 'confirmed_pre_launch' || s === 'live_open' || s === 'post_tge') return s;
  return 'launch_time_unknown';
}

export function adaptV3RiskBadges(raw: unknown): V3RiskBadgeDto[] {
  return asArr<AnyRec>(raw)
    .map((b) => {
      const code = asStr(b.code);
      if (code !== 'twitter_change' && code !== 'engagement_anomaly' && code !== 'promo_or_same_source') {
        return null;
      }
      const tone: 'neutral' | 'yellow' = b.tone === 'yellow' ? 'yellow' : 'neutral';
      const label_zh = sanitizeUserCopy(asStr(b.label_zh));
      return { code, tone, label_zh: label_zh || (code === 'twitter_change' ? '推特变更' : code === 'engagement_anomaly' ? '互动异常' : '推广/同源') };
    })
    .filter((b): b is V3RiskBadgeDto => b !== null);
}

export function adaptV3ActiveCampaign(raw: unknown): V3ActiveCampaignSummaryDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const id = asStr(r.id);
  const title_zh = sanitizeUserCopy(asStr(r.title_zh || r.title));
  if (!id && !title_zh) return null;
  return {
    id: id || 'campaign-active',
    campaign_kind: asStr(r.campaign_kind, 'other'),
    title_zh: title_zh || '限时活动',
    status: asStr(r.status, 'upcoming'),
    starts_at: asStr(r.starts_at) || null,
    ends_at: asStr(r.ends_at) || null,
    time_display_zh: sanitizeUserCopy(asStr(r.time_display_zh)) || '时间待定',
    quota_text_zh: sanitizeUserCopy(asStr(r.quota_text_zh)) || '名额未知',
    entry_url: asStr(r.entry_url),
    eligibility_zh: sanitizeUserCopy(asStr(r.eligibility_zh)),
    has_funding_badge: asBool(r.has_funding_badge),
    original_source_url: asStr(r.original_source_url),
  };
}

export function adaptV3SourceGaps(raw: unknown): V3SourceGapItem[] {
  return asArr<AnyRec>(raw)
    .map((g): V3SourceGapItem | null => {
      const source = asStr(g.source || g.channel);
      const label_zh = sanitizeUserCopy(asStr(g.label_zh || g.label || source));
      if (!source && !label_zh) return null;
      return {
        source: source || 'unknown',
        label_zh: label_zh || '部分采集源',
        last_updated_at: asStr(g.last_updated_at || g.updated_at) || null,
        reason_zh: sanitizeUserCopy(asStr(g.reason_zh)) || null,
      };
    })
    .filter((g): g is V3SourceGapItem => g !== null);
}

export function extractV3ListItemFields(raw: AnyRec, locked: boolean) {
  if (locked) return {};
  const independentCount = asNum(raw.independent_signal_count);
  const smartMoneyCount = asNum(raw.smart_money_count);
  const hunters24h = asNum(raw.hunters_24h_count);
  return {
    ...(independentCount !== null ? { independent_signal_count: Math.max(0, Math.floor(independentCount)) } : {}),
    ...(smartMoneyCount !== null ? { smart_money_count: Math.max(0, Math.floor(smartMoneyCount)) } : {}),
    ...(typeof raw.signal_breakdown_zh === 'string'
      ? { signal_breakdown_zh: sanitizeUserCopy(raw.signal_breakdown_zh) || null }
      : raw.signal_breakdown_zh === null
        ? { signal_breakdown_zh: null }
        : {}),
    ...(typeof raw.discovery_channel_label_zh === 'string'
      ? { discovery_channel_label_zh: sanitizeUserCopy(raw.discovery_channel_label_zh) || null }
      : raw.discovery_channel_label_zh === null
        ? { discovery_channel_label_zh: null }
        : {}),
    ...(raw.launch_timing_status ? { launch_timing_status: normTimingStatus(raw.launch_timing_status) } : {}),
    ...(typeof raw.beijing_time_text_zh === 'string' ? { beijing_time_text_zh: sanitizeUserCopy(raw.beijing_time_text_zh) } : {}),
    ...(Array.isArray(raw.risk_badges) ? { risk_badges: adaptV3RiskBadges(raw.risk_badges) } : {}),
    ...(raw.active_campaign !== undefined ? { active_campaign: adaptV3ActiveCampaign(raw.active_campaign) } : {}),
    ...(raw.has_funding_badge !== undefined ? { has_funding_badge: asBool(raw.has_funding_badge) } : {}),
    ...(typeof raw.first_observed_at === 'string' ? { first_observed_at: raw.first_observed_at } : {}),
    ...(typeof raw.surfaced_at === 'string' ? { surfaced_at: raw.surfaced_at } : {}),
    ...(hunters24h !== null ? { hunters_24h_count: Math.max(0, Math.floor(hunters24h)) } : {}),
    ...(raw.collection_gap_flag !== undefined ? { collection_gap_flag: asBool(raw.collection_gap_flag) } : {}),
    ...(Array.isArray(raw.active_source_gaps) ? { active_source_gaps: adaptV3SourceGaps(raw.active_source_gaps) } : {}),
    ...(Array.isArray(raw.chain_tags)
      ? {
          chain_tags: asArr<AnyRec>(raw.chain_tags)
            .map((t) => ({ slug: asStr(t.slug), name: sanitizeUserCopy(asStr(t.name || t.slug)) }))
            .filter((t) => Boolean(t.slug && t.name)),
        }
      : {}),
    ...(raw.participation_profile ? { participation_profile: adaptV3ParticipationProfile(raw.participation_profile) } : {}),
  };
}

export function extractV3DiscoverMeta(raw: AnyRec): Partial<V3DiscoverCountsContract> {
  const out: Partial<V3DiscoverCountsContract> = {};
  const sc = raw.scope_counts && typeof raw.scope_counts === 'object' ? (raw.scope_counts as AnyRec) : null;
  if (sc) {
    out.scope_counts = {
      selected: Math.max(0, asNum(sc.selected) ?? 0),
      all: Math.max(0, asNum(sc.all) ?? 0),
    };
  }
  const cc = raw.category_counts && typeof raw.category_counts === 'object' ? (raw.category_counts as AnyRec) : null;
  if (cc) {
    out.category_counts = {
      meme_launchpad: Math.max(0, asNum(cc.meme_launchpad) ?? 0),
      gamefi: Math.max(0, asNum(cc.gamefi) ?? 0),
      btc_eco: Math.max(0, asNum(cc.btc_eco ?? cc.btc_ecosystem) ?? 0),
      nft: Math.max(0, asNum(cc.nft) ?? 0),
      mechanism: Math.max(0, asNum(cc.mechanism) ?? 0),
      early_meme: Math.max(0, asNum(cc.early_meme) ?? 0),
    };
  }
  const stc = raw.stage_counts && typeof raw.stage_counts === 'object' ? (raw.stage_counts as AnyRec) : null;
  if (stc) {
    out.stage_counts = {
      confirmed_pre_launch: Math.max(0, asNum(stc.confirmed_pre_launch) ?? 0),
      launch_time_unknown: Math.max(0, asNum(stc.launch_time_unknown) ?? 0),
      live_open: Math.max(0, asNum(stc.live_open) ?? 0),
      post_tge: Math.max(0, asNum(stc.post_tge) ?? 0),
    };
  }
  const ac = raw.access_counts && typeof raw.access_counts === 'object' ? (raw.access_counts as AnyRec) : null;
  if (ac) {
    out.access_counts = {
      public_open: Math.max(0, asNum(ac.public_open) ?? 0),
      unknown: Math.max(0, asNum(ac.unknown) ?? 0),
      gated_or_restricted: Math.max(0, asNum(ac.gated_or_restricted) ?? 0),
    };
  }
  return out;
}

export function adaptV3Inspector(raw: unknown): V3InspectorDto | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const wp = (r.what_play && typeof r.what_play === 'object' ? r.what_play : {}) as AnyRec;
  const wf = (r.who_first_found && typeof r.who_first_found === 'object' ? r.who_first_found : {}) as AnyRec;
  const wa = (r.when_actionable && typeof r.when_actionable === 'object' ? r.when_actionable : {}) as AnyRec;
  const rs = (r.risk_signals && typeof r.risk_signals === 'object' ? r.risk_signals : {}) as AnyRec;
  const tc = (rs.twitter_change && typeof rs.twitter_change === 'object' ? rs.twitter_change : {}) as AnyRec;
  const ea = (rs.engagement_anomaly && typeof rs.engagement_anomaly === 'object' ? rs.engagement_anomaly : {}) as AnyRec;
  const ps = (rs.promo_or_same_source && typeof rs.promo_or_same_source === 'object' ? rs.promo_or_same_source : {}) as AnyRec;

  const eaStatus = asStr(ea.status, 'normal');
  const normEaStatus: 'normal' | 'yellow_flag' | 'insufficient_data' =
    eaStatus === 'yellow_flag' || eaStatus === 'insufficient_data' ? eaStatus : 'normal';

  const firstActionRaw = asStr(wf.first_action, 'unknown');
  const firstAction: 'follow' | 'original_post' | 'official_site' | 'unknown' =
    firstActionRaw === 'follow' || firstActionRaw === 'original_post' || firstActionRaw === 'official_site'
      ? firstActionRaw
      : 'unknown';

  const promoKindRaw = asStr(ps.kind);
  const promoKind: 'referral' | 'concentrated_promo' | 'same_source_rt' | null =
    promoKindRaw === 'referral' || promoKindRaw === 'concentrated_promo' || promoKindRaw === 'same_source_rt'
      ? promoKindRaw
      : null;

  const wfSmartMoney = asNum(wf.smart_money_count);
  const wpThreshold = typeof wp.threshold_zh === 'string' ? sanitizeUserCopy(wp.threshold_zh).trim() : '';
  const waEligibility = typeof wa.eligibility_zh === 'string' ? sanitizeUserCopy(wa.eligibility_zh).trim() : '';

  return {
    what_play: {
      one_liner_zh: sanitizeUserCopy(asStr(wp.one_liner_zh)),
      threshold_zh: wpThreshold || null,
      participation_profile: adaptV3ParticipationProfile(wp.participation_profile),
    },
    who_first_found: {
      first_hunter_handle: asStr(wf.first_hunter_handle).replace(/^@+/, '') || null,
      first_action: firstAction,
      first_observed_at: asStr(wf.first_observed_at) || null,
      evidence_url: asStr(wf.evidence_url) || null,
      evidence_note_zh: sanitizeUserCopy(asStr(wf.evidence_note_zh)),
      independent_signal_count: Math.max(0, asNum(wf.independent_signal_count) ?? 0),
      ...(wfSmartMoney !== null ? { smart_money_count: Math.max(0, Math.floor(wfSmartMoney)) } : {}),
      signal_breakdown_zh: typeof wf.signal_breakdown_zh === 'string' ? sanitizeUserCopy(wf.signal_breakdown_zh) || null : null,
      discovery_channel_label_zh: typeof wf.discovery_channel_label_zh === 'string' ? sanitizeUserCopy(wf.discovery_channel_label_zh) || null : null,
      propagation_count: Math.max(0, asNum(wf.propagation_count) ?? 0),
      items: asArr<AnyRec>(wf.items).map((it) => {
        const actRaw = asStr(it.action, 'follow');
        const action: 'follow' | 'original_post' | 'repost' | 'official_site' =
          actRaw === 'original_post' || actRaw === 'repost' || actRaw === 'official_site' ? actRaw : 'follow';
        return {
          handle: asStr(it.handle).replace(/^@+/, ''),
          action,
          observed_at: asStr(it.observed_at) || null,
          evidence_url: asStr(it.evidence_url) || null,
          is_independent: asBool(it.is_independent),
          label_zh: sanitizeUserCopy(asStr(it.label_zh)),
        };
      }),
    },
    when_actionable: {
      timing_status: normTimingStatus(wa.timing_status),
      beijing_time_text_zh: sanitizeUserCopy(asStr(wa.beijing_time_text_zh)) || '待定',
      eligibility_zh: waEligibility || null,
      official_entry_url: asStr(wa.official_entry_url) || null,
      original_post_url: asStr(wa.original_post_url) || null,
      is_live_confirmed: asBool(wa.is_live_confirmed),
    },
    risk_signals: {
      twitter_change: {
        changed: asBool(tc.changed),
        before_summary_zh: sanitizeUserCopy(asStr(tc.before_summary_zh)) || null,
        after_summary_zh: sanitizeUserCopy(asStr(tc.after_summary_zh)) || null,
        display_zh: sanitizeUserCopy(asStr(tc.display_zh)) || null,
        changed_at: asStr(tc.changed_at) || null,
      },
      engagement_anomaly: {
        flagged: asBool(ea.flagged),
        status: normEaStatus,
        account_age_days: asNum(ea.account_age_days),
        followers_count: asNum(ea.followers_count),
        observation_window_zh: sanitizeUserCopy(asStr(ea.observation_window_zh)),
        evidence_zh: sanitizeUserCopy(asStr(ea.evidence_zh)),
      },
      promo_or_same_source: {
        flagged: asBool(ps.flagged),
        kind: promoKind,
        evidence_zh: sanitizeUserCopy(asStr(ps.evidence_zh)) || null,
        awaiting_corroboration: asBool(ps.awaiting_corroboration),
      },
      verified_fake_blocked: asBool(rs.verified_fake_blocked),
    },
  };
}

export function extractV3DetailFields(raw: AnyRec) {
  return {
    ...(raw.v3_inspector ? { v3_inspector: adaptV3Inspector(raw.v3_inspector) } : {}),
    ...extractV3ListItemFields(raw, false),
  };
}

export function adaptV3CalendarCampaigns(raw: unknown): V3CalendarCampaignDto[] {
  return asArr<AnyRec>(raw)
    .map((c): V3CalendarCampaignDto | null => {
      const base = adaptV3ActiveCampaign(c);
      if (!base) return null;
      return {
        ...base,
        project_handle: asStr(c.project_handle || c.handle).replace(/^@+/, ''),
        display_name: sanitizeUserCopy(asStr(c.display_name || c.project_name)) || undefined,
        chain: asStr(c.chain || c.chain_slug) || null,
        grade: asStr(c.grade) || null,
        settlement_rule_zh: sanitizeUserCopy(asStr(c.settlement_rule_zh)) || null,
        previous_starts_at: asStr(c.previous_starts_at) || null,
        reschedule_note_zh: sanitizeUserCopy(asStr(c.reschedule_note_zh)) || null,
        is_tracked: asBool(c.is_tracked),
      };
    })
    .filter((c): c is V3CalendarCampaignDto => c !== null);
}
