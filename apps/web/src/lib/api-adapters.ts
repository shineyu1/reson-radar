import { sanitizeUserCopy } from './copy-guard';
import { extractDetailWave13Fields, extractDigestCounts, extractSummaryWave13Fields } from './adapters-wave13';
import { extractDetailWave21Fields, extractDiscoverWave21Meta, extractSummaryWave21Fields } from './api-wave21';
import { extractV3DetailFields, extractV3DiscoverMeta, extractV3ListItemFields } from './v3-adapters';
import { adaptBackingQualityFromRaw } from './reson-v21-helpers';
import { adaptLatestSignal, adaptSignalEventItem } from './signal-helpers';
import { adaptMilestone, adaptUserState, asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import {
  adaptActivityStatus,
  adaptAffiliatedFounders,
  adaptMonitoringMode,
  adaptMonitoringState,
  adaptParticipationGates,
  adaptTeamMembers,
  adaptVetoBadges,
  LINK_TYPE_LABELS,
} from './adapters-project-meta';
import type { DiscoverResponse, ProjectDetail, ProjectSummary } from '../types/api';

export {
  adaptAuthMe, adaptBillingOrder, adaptCalendarResponse, adaptMilestone,
  adaptOracleResponse, adaptUserState, adaptWarRoomDetail, normalizeAnchors, normalizePlanTier,
} from './adapters-domain';

export function adaptProjectSummary(raw: AnyRec, idx = 0): ProjectSummary {
  const locked = asBool(raw.paywall_locked || raw.locked);
  const lockedMeta =
    raw.locked_meta && typeof raw.locked_meta === 'object' ? (raw.locked_meta as AnyRec) : null;
  const endObj =
    raw.endorsements && typeof raw.endorsements === 'object' ? (raw.endorsements as AnyRec) : null;
  const smartObj =
    raw.smart_circle && typeof raw.smart_circle === 'object' ? (raw.smart_circle as AnyRec) : endObj;
  const handle = asStr(raw.handle || raw.project_handle);

  const oppType = asStr(raw.opportunity_kind || raw.opportunity_type, 'new_project');
  const opportunity_kind: ProjectSummary['opportunity_kind'] =
    oppType === 'old_protocol_play' || oppType === 'fast_alert' ? oppType : 'new_project';

  const poolRaw = asStr(raw.pool_tier || raw.pool, 'featured');
  const pool_tier = (['observation', 'featured', 'tracked', 'archived', 'dropped', 'parked'].includes(poolRaw)
    ? poolRaw
    : 'featured') as ProjectSummary['pool_tier'];

  const nextMsRaw =
    raw.next_milestone && typeof raw.next_milestone === 'object'
      ? adaptMilestone(raw.next_milestone as AnyRec)
      : null;
  const latestSignal = adaptLatestSignal(raw.latest_signal);

  const avatarStackUrls = smartObj
    ? [
        ...asArr<string>(smartObj.avatar_urls || smartObj.avatars),
        ...asArr<AnyRec>(smartObj.avatar_stack)
          .map((a) => asStr(a.avatar_url))
          .filter(Boolean),
      ]
    : [];

  return {
    id: asStr(raw.id, handle || `locked-${idx}`),
    handle: locked ? '' : handle,
    display_name: locked
      ? asStr(raw.display_name, `Early Opportunity #${idx + 1}`)
      : sanitizeUserCopy(asStr(raw.display_name || raw.name || handle, 'Unnamed')),
    avatar_url: locked ? null : asStr(raw.avatar_url) || null,
    website_url: locked ? null : asStr(raw.website_url) || null,
    chain: asStr(raw.chain || raw.chain_slug || raw.ecosystem) || null,
    sector: asStr(raw.sector || raw.sector_narrative || raw.narrative) || null,
    pool_tier,
    opportunity_kind,
    grade: asStr(raw.grade, 'A').toUpperCase(),
    signal_score: asNum(raw.signal_score ?? raw.score ?? raw.resonance_score) ?? 0,
    one_liner_zh: locked
      ? ''
      : sanitizeUserCopy(asStr(raw.one_liner_zh || raw.one_liner || raw.summary_zh || raw.headline)),
    one_liner_en: locked ? null : sanitizeUserCopy(asStr(raw.one_liner_en || raw.one_liner || raw.summary_en)) || null,
    memory_summary_zh: locked ? null : sanitizeUserCopy(asStr(raw.memory_summary_zh)) || null,
    reject_reason: locked ? null : sanitizeUserCopy(asStr(raw.reject_reason)) || null,
    followers_now: locked ? null : asNum(raw.followers_now ?? raw.followers ?? raw.current_followers ?? raw.followers_count),
    followers_first_seen: locked ? null : asNum(raw.followers_first_seen ?? raw.first_seen_followers),
    followers_24h_delta: locked ? null : asNum(raw.followers_24h_delta),
    followers_7d_growth_pct: asNum(raw.followers_7d_growth_pct ?? raw.followers_24h_pct ?? raw.growth_pct),
    follower_sparkline: asArr<number>(raw.follower_sparkline),
    first_discovered_at: asStr(raw.first_discovered_at || raw.first_seen_at || raw.created_at) || null,
    latest_activity_at: asStr(raw.latest_activity_at || raw.updated_at) || null,
    latest_signal: locked ? null : latestSignal,
    next_milestone: nextMsRaw,
    veto_badges: adaptVetoBadges(raw.veto_badges),
    participation_gates: locked ? null : adaptParticipationGates(raw.participation_gates),
    activity_status: locked ? null : adaptActivityStatus(raw.activity_status),
    monitoring_mode: locked
      ? null
      : adaptMonitoringMode(raw.monitoring_mode ?? (raw.monitoring_state as AnyRec | undefined)?.mode),
    monitoring_state: locked ? null : adaptMonitoringState(raw.monitoring_state),
    security_alert: (raw.security_alert as ProjectSummary['security_alert']) || null,
    domain_verification: (raw.domain_verification as ProjectSummary['domain_verification']) || null,
    smart_circle: smartObj
      ? {
          total_count:
            asNum(smartObj.total_count ?? smartObj.total ?? smartObj.count ?? smartObj.smart_endorser_count) ??
            asNum(lockedMeta?.smart_endorser_count) ??
            0,
          top_tier_count:
            asNum(smartObj.top_tier_count ?? smartObj.institutional_count) ??
            asNum(lockedMeta?.institutional_count) ??
            0,
          institutional_count:
            asNum(smartObj.institutional_count) ?? asNum(lockedMeta?.institutional_count) ?? undefined,
          circle_labels_zh: asArr<string>(smartObj.circle_labels_zh || smartObj.circles_zh),
          circle_labels_en: asArr<string>(smartObj.circle_labels_en || smartObj.circles_en),
          avatar_urls: avatarStackUrls,
          members: asArr<AnyRec>(smartObj.avatar_stack).map((m) => ({
            avatar_url: asStr(m.avatar_url) || undefined,
            display_name: sanitizeUserCopy(asStr(m.display_name)) || undefined,
            role_label_zh: sanitizeUserCopy(asStr(m.role_label_zh)) || undefined,
            org_or_title: sanitizeUserCopy(asStr(m.org_or_title)) || undefined,
            entity_type: asStr(m.entity_type) || undefined,
            tier: asStr(m.tier) || undefined,
            handle: asStr(m.handle).replace(/^@+/, '') || undefined,
          })),
          signal_count: asNum(smartObj.signal_count) ?? undefined,
          latest_signal_at: asStr(smartObj.latest_signal_at) || null,
          latest_signal_type: asStr(smartObj.latest_signal_type) || null,
        }
      : lockedMeta
        ? {
            total_count: asNum(lockedMeta.smart_endorser_count) ?? 0,
            top_tier_count: asNum(lockedMeta.institutional_count) ?? 0,
            avatar_urls: [],
          }
        : asNum(raw.smart_followers) != null && (asNum(raw.smart_followers) ?? 0) > 0
          ? {
              total_count: asNum(raw.smart_followers) ?? 0,
              top_tier_count: 0,
              avatar_urls: [],
            }
          : null,
    vc_badge_zh: sanitizeUserCopy(asStr(raw.vc_badge_zh || raw.vc_badge)) || null,
    vc_badge_en: sanitizeUserCopy(asStr(raw.vc_badge_en || raw.vc_badge)) || null,
    has_official_eco_endorsement: asBool(raw.has_official_eco_endorsement),
    has_launchpad_endorsement: asBool(raw.has_launchpad_endorsement),
    cost_tier: asStr(raw.cost_tier, 'unknown') as ProjectSummary['cost_tier'],
    mechanism_tag: asStr(raw.mechanism_tag || raw.mechanism_type) || null,
    locked,
    lock_reason: asStr(raw.lock_reason || lockedMeta?.followers_band) || null,
    unlocks_at: asStr(raw.unlocks_at || lockedMeta?.available_for_free_at) || null,
    user_state: adaptUserState(raw.user_state),
    backing_quality: locked ? null : adaptBackingQualityFromRaw(raw),
    pool_level: (() => {
      const lv = asNum(raw.pool_level);
      return lv === 1 || lv === 2 || lv === 3 || lv === 4 ? lv : null;
    })(),
    rejection_category: (asStr(raw.rejection_category) || null) as ProjectSummary['rejection_category'],
    rejection_category_label_zh: sanitizeUserCopy(asStr(raw.rejection_category_label_zh)) || null,
    gate_reason: sanitizeUserCopy(asStr(raw.gate_reason)) || null,
    intercept_reason: sanitizeUserCopy(asStr(raw.intercept_reason)) || null,
    ...extractSummaryWave13Fields(raw, locked),
    ...extractSummaryWave21Fields(raw, locked),
    ...extractV3ListItemFields(raw, locked),
  };
}

export function adaptDiscoverResponse(raw: AnyRec): DiscoverResponse {
  const items = asArr<AnyRec>(raw.items).map((it, idx) => adaptProjectSummary(it, idx));
  const facets = raw.facets && typeof raw.facets === 'object' ? (raw.facets as AnyRec) : null;
  const rawChains = asArr<unknown>(raw.chains || facets?.chains || facets?.ecosystems);
  const chains = rawChains
    .map((c) => {
      if (typeof c === 'string') {
        return { slug: c.toLowerCase(), name: c, count: items.filter((i) => (i.chain || '').toLowerCase() === c.toLowerCase()).length };
      }
      const obj = (c || {}) as AnyRec;
      return {
        slug: asStr(obj.slug || obj.id || obj.name).toLowerCase(),
        name: asStr(obj.name || obj.label || obj.slug),
        count: asNum(obj.count) ?? 0,
      };
    })
    .filter((c) => Boolean(c.slug));

  const total = asNum(raw.total) ?? items.length;
  return {
    items,
    total,
    has_more: typeof raw.has_more === 'boolean' ? raw.has_more : items.length < total,
    chains,
    counts: {
      featured: asNum((raw.counts as AnyRec | undefined)?.featured ?? facets?.featured_count) ?? items.length,
      surging: asNum((raw.counts as AnyRec | undefined)?.surging) ?? 0,
      latest: asNum((raw.counts as AnyRec | undefined)?.latest) ?? 0,
      urgent48h: asNum((raw.counts as AnyRec | undefined)?.urgent48h ?? facets?.urgent_48h_count) ?? 0,
      early1k: asNum((raw.counts as AnyRec | undefined)?.early1k ?? facets?.early_1k_count) ?? 0,
      skipped: asNum((raw.counts as AnyRec | undefined)?.skipped) ?? 0,
    },
    digest_counts: extractDigestCounts(facets),
    ...extractDiscoverWave21Meta(raw),
    ...extractV3DiscoverMeta(raw),
  };
}

export function adaptProjectDetail(raw: AnyRec): ProjectDetail {
  const base = adaptProjectSummary(raw);
  const mem = raw.memory && typeof raw.memory === 'object' ? (raw.memory as AnyRec) : null;
  const rawDiffs = asArr<AnyRec>(raw.memory_diffs || mem?.diff_timeline);
  const rawLinks = asArr<AnyRec>(raw.entity_links);
  const rawSignals = asArr<AnyRec>(raw.signal_timeline || raw.signal_triggers_summary || raw.opportunities);
  const rawMilestones = asArr<AnyRec>(raw.milestones);
  const gp = raw.gameplay && typeof raw.gameplay === 'object' ? (raw.gameplay as AnyRec) : null;
  const costObj = raw.cost_breakdown && typeof raw.cost_breakdown === 'object' ? (raw.cost_breakdown as AnyRec) : null;
  const rc = (raw.risk_check || raw.risk_evidence) && typeof (raw.risk_check || raw.risk_evidence) === 'object'
    ? ((raw.risk_check || raw.risk_evidence) as AnyRec)
    : null;

  const howToPlay = sanitizeUserCopy(asStr(raw.how_to_play));
  const whyWorth = sanitizeUserCopy(asStr(raw.why_worth));
  const riskNote = sanitizeUserCopy(asStr(raw.risk_note));

  const createdMs = Date.parse(asStr(raw.account_created_at));
  const derivedAgeDays = Number.isFinite(createdMs)
    ? Math.max(0, Math.floor((Date.now() - createdMs) / 86_400_000))
    : null;

  return {
    ...base,
    website_url: asStr(raw.website_url) || null,
    github_url: asStr(raw.github_url) || null,
    docs_url: asStr(raw.docs_url) || null,
    tg_channel_url: asStr(raw.tg_channel_url) || null,
    memory_version: asNum(raw.memory_version ?? mem?.version) ?? undefined,
    gameplay:
      gp || howToPlay || costObj
        ? {
            narrative_zh: howToPlay || null,
            entry_and_cost_zh:
              sanitizeUserCopy(asStr(gp?.entry_and_cost_zh || gp?.entry_and_cost || costObj?.label || costObj?.summary_zh)) || null,
            entry_and_cost_en:
              sanitizeUserCopy(asStr(gp?.entry_and_cost_en || costObj?.summary_en || costObj?.label)) || null,
            hidden_fees_zh: sanitizeUserCopy(asStr(gp?.hidden_fees_zh || gp?.hidden_fees || costObj?.hidden_fee_note)) || null,
            hidden_fees_en: sanitizeUserCopy(asStr(gp?.hidden_fees_en)) || null,
            steps_zh: (() => {
              const splitSteps = (text: string) =>
                text
                  .split(/(?:^|[;；。\n])\s*(?:步骤\s*)?(?:\d+[、)）]|\d+\.(?!\d)\s*|[①②③④⑤⑥⑦⑧⑨⑩])\s*|\s+(?:步骤\s*)?(?:\d+[、)）]|\d+\.(?!\d)\s+|[①②③④⑤⑥⑦⑧⑨⑩])\s*/)
                  .map((s) => s.replace(/^(?:步骤\s*)?(?:\d+[、)）]|\d+\.(?!\d)\s*|[①②③④⑤⑥⑦⑧⑨⑩])\s*/, '').replace(/[;；]\s*$/, '').trim())
                  .filter(Boolean);
              const rawList = asArr<string>(gp?.steps_zh || gp?.loop_steps);
              if (rawList.length) return rawList.flatMap((s) => splitSteps(sanitizeUserCopy(s)));
              return howToPlay ? splitSteps(howToPlay) : [];
            })(),
            steps_en: asArr<string>(gp?.steps_en).map(sanitizeUserCopy),
            profit_logic_zh: sanitizeUserCopy(asStr(gp?.profit_logic_zh || gp?.profit_logic || whyWorth)) || null,
            profit_logic_en: sanitizeUserCopy(asStr(gp?.profit_logic_en || whyWorth)) || null,
            risk_warning_zh: sanitizeUserCopy(asStr(gp?.risk_warning_zh || gp?.risk_warning || riskNote)) || null,
            risk_warning_en: sanitizeUserCopy(asStr(gp?.risk_warning_en || riskNote)) || null,
            cost_tier: asStr(gp?.cost_tier || costObj?.tier, 'unknown') as ProjectDetail['cost_tier'],
            mechanism_tag: asStr(gp?.mechanism_tag || raw.mechanism_type) || null,
          }
        : null,
    milestones: rawMilestones.map((m, i) => adaptMilestone(m, i)),
    risk_check: rc
      ? {
          account_age_days: asNum(rc.account_age_days) ?? derivedAgeDays,
          aged_rebrand_flag: asBool(rc.aged_rebrand_flag) || (asNum(raw.bought_account_score) ?? 0) >= 60,
          rename_count: asNum(rc.rename_count) ?? asArr(rc.rename_history).length,
          rename_history: asArr<{ from: string; to: string; at?: string }>(rc.rename_history),
          deleted_artifacts_count: asNum(rc.deleted_artifacts_count) ?? asArr(rc.deleted_artifacts).length,
          bot_shill_risk: asStr(rc.bot_shill_risk || rc.bot_grade, 'unknown') as 'low' | 'medium' | 'high' | 'unknown',
          funding_status: asStr(rc.funding_status || raw.funding_verification_status, 'unannounced') as
            | 'verified'
            | 'self_claimed'
            | 'unannounced',
          funding_summary_zh: sanitizeUserCopy(asStr(rc.funding_summary_zh)) || null,
          funding_summary_en: sanitizeUserCopy(asStr(rc.funding_summary_en)) || null,
          founder_trace_zh: sanitizeUserCopy(asStr(rc.founder_trace_zh)) || null,
          founder_trace_en: sanitizeUserCopy(asStr(rc.founder_trace_en)) || null,
          contract_risk_flags: asArr<string>(rc.contract_risk_flags),
          bull_points_zh: asArr<string>(rc.bull_points_zh).length
            ? asArr<string>(rc.bull_points_zh).map(sanitizeUserCopy)
            : whyWorth
              ? [whyWorth]
              : [],
          bull_points_en: asArr<string>(rc.bull_points_en).map(sanitizeUserCopy),
          bear_points_zh: asArr<string>(rc.bear_points_zh).length
            ? asArr<string>(rc.bear_points_zh).map(sanitizeUserCopy)
            : riskNote
              ? [riskNote]
              : [],
          bear_points_en: asArr<string>(rc.bear_points_en).map(sanitizeUserCopy),
        }
      : null,
    team_members: adaptTeamMembers(raw.team_members),
    affiliated_founders: adaptAffiliatedFounders(raw.affiliated_founders),
    memory_diffs: rawDiffs.map((d, i) => ({
      version: asNum(d.version) ?? i + 1,
      updated_at: asStr(d.updated_at || d.at || d.timestamp),
      updated_by: asStr(d.updated_by || d.agent || d.updated_by_agent || mem?.updated_by_agent) || undefined,
      summary_zh: sanitizeUserCopy(asStr(d.summary_zh || d.summary || d.note || d.diff_summary)),
      summary_en: sanitizeUserCopy(asStr(d.summary_en)) || null,
      changed_fields: asArr<string>(d.changed_fields || d.fields),
      evidence_refs: asArr<string>(d.evidence_refs || d.evidence_ref),
    })),
    entity_links: rawLinks.map((l, i) => {
      const srcH = asStr(l.source_handle).replace(/^@+/, '');
      const tgtH = asStr(l.target_handle).replace(/^@+/, '');
      const baseH = base.handle.toLowerCase();
      const relatedH =
        asStr(l.related_handle).replace(/^@+/, '') ||
        (srcH && srcH.toLowerCase() === baseH && tgtH ? tgtH : tgtH && tgtH.toLowerCase() === baseH && srcH ? srcH : tgtH || srcH || asStr(l.handle));
      const relKey = asStr(l.relation_type || l.link_type, 'related').toLowerCase();
      const mapped = LINK_TYPE_LABELS[relKey];
      return {
        id: asStr(l.id, `link-${i}`),
        related_handle: relatedH,
        related_name: asStr(l.related_name || l.target_name) || null,
        relation_type: relKey,
        relation_label_zh: sanitizeUserCopy(asStr(l.relation_label_zh || l.label_zh) || mapped?.zh || relKey || '关联实体'),
        relation_label_en: sanitizeUserCopy(asStr(l.relation_label_en || l.label_en) || mapped?.en || relKey) || null,
        confidence: asNum(l.confidence) ?? undefined,
        risk_flag: asBool(l.risk_flag) || Boolean(mapped?.risk),
        evidence_ref: asStr(l.evidence_ref) || null,
      };
    }),
    signal_timeline: rawSignals.map((s, i) => adaptSignalEventItem(s, i)),
    verification_evidence: asArr<unknown>(raw.verification_evidence || mem?.evidence_refs || mem?.provenance).map((ev, idx) => {
      if (typeof ev === 'string') {
        return { label_zh: `核验来源 #${idx + 1}`, label_en: `Evidence #${idx + 1}`, ref: ev, status: 'verified' as const };
      }
      const obj = (ev || {}) as AnyRec;
      return {
        label_zh: sanitizeUserCopy(asStr(obj.label_zh || obj.source || obj.field, `核验来源 #${idx + 1}`)),
        label_en: sanitizeUserCopy(asStr(obj.label_en)) || null,
        ref: asStr(obj.ref || obj.evidence_ref || obj.url),
        status: asStr(obj.status, 'verified') as 'verified' | 'warning' | 'unverified',
      };
    }),
    ...extractDetailWave13Fields(raw),
    ...extractDetailWave21Fields(raw),
    ...extractV3DetailFields(raw),
  };
}
