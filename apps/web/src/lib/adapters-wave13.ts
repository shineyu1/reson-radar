import { sanitizeUserCopy } from './copy-guard';
import { asArr, asBool, asNum, asStr, type AnyRec } from './adapters-domain';
import type {
  CampaignMilestoneItem,
  CampaignRecentUpdate,
  DeepResearchDossier,
  DetectiveVerdictBadge,
  DewateredEndorsements,
  DigestCounts,
  InboundEliteItem,
  ProfileChangeItem,
  ProjectCampaignState,
  ProjectDetail,
  ProjectSummary,
  ProjectTrackingUpdateItem,
  ProjectTransitionItem,
  QuickTradeLink,
  RenameHistoryItem,
  SmartBackingBreakdown,
  SmartBackingOwnerScout,
  SmartBackingPublicEntity,
  StructuredCostDisplay,
  UserProjectFeedback,
  UserProjectFeedbackKind,
} from '../types/api';

export function adaptDeepResearchDossier(raw: unknown): DeepResearchDossier | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const handle = asStr(r.handle).replace(/^@+/, '');
  const summaryZh = sanitizeUserCopy(asStr(r.summary_zh));
  const summaryEn = sanitizeUserCopy(asStr(r.summary_en));
  if (!handle && !summaryZh && !summaryEn) return null;
  const vbRaw = asStr(r.verdict_badge, 'cautious_watch');
  const verdict_badge: DetectiveVerdictBadge =
    vbRaw === 'verified_alpha' || vbRaw === 'pua_warning' || vbRaw === 'high_risk'
      ? vbRaw
      : 'cautious_watch';
  const puaRaw = asStr(r.pua_risk_level, 'medium');
  const pua_risk_level: 'low' | 'medium' | 'high' =
    puaRaw === 'low' || puaRaw === 'high' ? puaRaw : 'medium';
  return {
    handle,
    verdict_badge,
    pua_risk_level,
    summary_zh: summaryZh,
    summary_en: summaryEn || summaryZh,
    docs_findings_zh: sanitizeUserCopy(asStr(r.docs_findings_zh)),
    docs_findings_en: sanitizeUserCopy(asStr(r.docs_findings_en || r.docs_findings_zh)),
    onchain_check_zh: sanitizeUserCopy(asStr(r.onchain_check_zh)),
    onchain_check_en: sanitizeUserCopy(asStr(r.onchain_check_en || r.onchain_check_zh)),
    team_check_zh: sanitizeUserCopy(asStr(r.team_check_zh)),
    team_check_en: sanitizeUserCopy(asStr(r.team_check_en || r.team_check_zh)),
    anti_pua_zh: sanitizeUserCopy(asStr(r.anti_pua_zh)),
    anti_pua_en: sanitizeUserCopy(asStr(r.anti_pua_en || r.anti_pua_zh)),
    red_flags_zh: asArr<string>(r.red_flags_zh).map(sanitizeUserCopy).filter(Boolean),
    red_flags_en: asArr<string>(r.red_flags_en).map(sanitizeUserCopy).filter(Boolean),
    green_flags_zh: asArr<string>(r.green_flags_zh).map(sanitizeUserCopy).filter(Boolean),
    green_flags_en: asArr<string>(r.green_flags_en).map(sanitizeUserCopy).filter(Boolean),
    sources: asArr<AnyRec>(r.sources)
      .map((s) => ({ label: sanitizeUserCopy(asStr(s.label, 'Source')), url: asStr(s.url) }))
      .filter((s) => Boolean(s.url)),
    verified_at: asStr(r.verified_at),
    used_llm: asBool(r.used_llm),
  };
}

function adaptCostDisplay(raw: unknown): StructuredCostDisplay | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const modeRaw = asStr(r.mode, 'undisclosed');
  const mode = (['free', 'gas_only', 'fixed_price', 'flexible_capital', 'paid_tba', 'undisclosed'].includes(modeRaw)
    ? modeRaw
    : 'undisclosed') as StructuredCostDisplay['mode'];
  return {
    mode,
    badge_zh: sanitizeUserCopy(asStr(r.badge_zh)),
    badge_en: sanitizeUserCopy(asStr(r.badge_en)),
    headline_zh: sanitizeUserCopy(asStr(r.headline_zh)),
    headline_en: sanitizeUserCopy(asStr(r.headline_en)),
    detail_zh: sanitizeUserCopy(asStr(r.detail_zh)),
    detail_en: sanitizeUserCopy(asStr(r.detail_en)),
    unit_price_text: sanitizeUserCopy(asStr(r.unit_price_text)),
    is_locked_capital: asBool(r.is_locked_capital),
  };
}

function adaptTransitions(raw: unknown): ProjectTransitionItem[] {
  return asArr<AnyRec>(raw).map((t, idx) => ({
    id: (t.id as string | number) ?? `tr-${idx}`,
    project_handle: asStr(t.project_handle),
    transition_type: asStr(t.transition_type, 'update'),
    from_value: sanitizeUserCopy(asStr(t.from_value)),
    to_value: sanitizeUserCopy(asStr(t.to_value)),
    reason_zh: sanitizeUserCopy(asStr(t.reason_zh || t.reason)),
    reason_en: sanitizeUserCopy(asStr(t.reason_en || t.reason_zh)),
    source_ref: asStr(t.source_ref) || undefined,
    source_url: asStr(t.source_url) || undefined,
    created_at: asStr(t.created_at),
  }));
}

function adaptTrackingUpdates(raw: unknown): ProjectTrackingUpdateItem[] {
  return asArr<AnyRec>(raw).map((u, idx) => ({
    id: asStr(u.id, `tu-${idx}`),
    kind: asStr(u.kind, 'push_alert'),
    badge_zh: sanitizeUserCopy(asStr(u.badge_zh || u.badge)),
    badge_en: sanitizeUserCopy(asStr(u.badge_en || u.badge_zh)),
    title_zh: sanitizeUserCopy(asStr(u.title_zh || u.title)),
    title_en: sanitizeUserCopy(asStr(u.title_en || u.title_zh)),
    summary_zh: sanitizeUserCopy(asStr(u.summary_zh || u.summary)),
    summary_en: sanitizeUserCopy(asStr(u.summary_en || u.summary_zh)),
    source_url: asStr(u.source_url),
    occurred_at: asStr(u.occurred_at),
    was_pushed: asBool(u.was_pushed),
  }));
}

function adaptInboundElites(raw: unknown): InboundEliteItem[] {
  return asArr<AnyRec>(raw)
    .map((e) => {
      const handle = asStr(e.handle).replace(/^@+/, '');
      if (!handle) return null;
      return {
        handle,
        display_name: sanitizeUserCopy(asStr(e.display_name || e.displayName || handle)),
        avatar_url: asStr(e.avatar_url || e.avatarUrl) || null,
        followers: asNum(e.followers) ?? 0,
        elite_kind: asStr(e.elite_kind || e.eliteKind, 'external_tech_vc_elite'),
        authority_score: asNum(e.authority_score ?? e.authorityScore) ?? 0,
        badge_zh: sanitizeUserCopy(asStr(e.badge_zh || e.badgeZh)),
        badge_en: sanitizeUserCopy(asStr(e.badge_en || e.badgeEn)),
        credentials: asArr<string>(e.credentials).map((c) => sanitizeUserCopy(String(c || ''))).filter(Boolean),
        bio_excerpt: sanitizeUserCopy(asStr(e.bio_excerpt || e.bioExcerpt)) || undefined,
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
}

function adaptRenameHistory(raw: unknown): RenameHistoryItem[] {
  return asArr<AnyRec>(raw)
    .map((r) => {
      const oldH = asStr(r.old_handle || r.from).replace(/^@+/, '');
      const newH = asStr(r.new_handle || r.to).replace(/^@+/, '');
      if (!oldH && !newH) return null;
      return { old_handle: oldH, new_handle: newH, detected_at: asStr(r.detected_at || r.at) || undefined };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
}

function adaptTradeLinks(raw: unknown): QuickTradeLink[] {
  return asArr<AnyRec>(raw)
    .map((t) => {
      const url = asStr(t.url);
      if (!url) return null;
      return {
        id: asStr(t.id, 'gmgn'),
        label_zh: sanitizeUserCopy(asStr(t.label_zh || t.id)),
        label_en: sanitizeUserCopy(asStr(t.label_en || t.label_zh || t.id)),
        url,
        has_referral: asBool(t.has_referral),
      };
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
}

export function extractSummaryWave13Fields(raw: AnyRec, locked: boolean): Partial<ProjectSummary> {
  const rawBucket = asStr(raw.user_bucket);
  const user_bucket =
    rawBucket === 'joined_needs_action' || rawBucket === 'unacted' || rawBucket === 'joined_waiting'
      ? rawBucket
      : undefined;
  return {
    signal_layer: asStr(raw.signal_layer) || undefined,
    pool_reason: locked ? null : sanitizeUserCopy(asStr(raw.pool_reason || raw.pool_reason_zh)) || null,
    campaign_phase: locked ? null : sanitizeUserCopy(asStr(raw.campaign_phase || raw.campaign_phase_zh)) || null,
    cost_display: locked ? null : adaptCostDisplay(raw.cost_display),
    recommend_score: locked ? undefined : asNum(raw.recommend_score) ?? undefined,
    momentum_score: locked ? undefined : asNum(raw.momentum_score) ?? undefined,
    playing_now_score: locked ? undefined : asNum(raw.playing_now_score) ?? undefined,
    playing_now_reason_zh: locked ? undefined : sanitizeUserCopy(asStr(raw.playing_now_reason_zh)) || '',
    mention_scouts_72h: locked ? undefined : asNum(raw.mention_scouts_72h) ?? undefined,
    funding_amount_usd: locked ? null : asNum(raw.funding_amount_usd),
    funding_label_zh: locked ? undefined : sanitizeUserCopy(asStr(raw.funding_label_zh)) || undefined,
    lead_investors: locked ? undefined : asArr<string>(raw.lead_investors).map((s) => sanitizeUserCopy(String(s || ''))).filter(Boolean),
    entry_play_tag_zh: locked ? undefined : sanitizeUserCopy(asStr(raw.entry_play_tag_zh)) || undefined,
    evergreen_score: locked ? undefined : asNum(raw.evergreen_score) ?? undefined,
    play_category: asStr(raw.play_category) || undefined,
    stage_pulse_active: asBool(raw.stage_pulse_active),
    pulse_locked_for_free: asBool(raw.pulse_locked_for_free),
    is_official_icm: asBool(raw.is_official_icm),
    icm_score: locked ? undefined : asNum(raw.icm_score) ?? undefined,
    cashtag: locked ? undefined : asStr(raw.cashtag) || undefined,
    contract_address: locked ? undefined : asStr(raw.contract_address) || undefined,
    contract_chain: locked ? undefined : asStr(raw.contract_chain) || undefined,
    inbound_elites: locked ? undefined : adaptInboundElites(raw.inbound_elites),
    rename_history: locked ? undefined : adaptRenameHistory(raw.rename_history),
    trade_links: locked ? undefined : adaptTradeLinks(raw.trade_links),
    user_bucket,
    just_promoted: asBool(raw.just_promoted),
    just_rewaked: asBool(raw.just_rewaked),
    has_unread_update: asBool(raw.has_unread_update),
    zombie_warning: asBool(raw.zombie_warning),
  };
}

function adaptCampaignMilestone(u: AnyRec, idx: number, defaultStatus: string): CampaignMilestoneItem {
  return {
    id: (u.id as string | number) ?? `${defaultStatus}-${idx}`,
    stage_key: asStr(u.stage_key),
    stage_name: sanitizeUserCopy(asStr(u.stage_name)),
    milestone_kind: asStr(u.milestone_kind, 'dated'),
    progress_text: sanitizeUserCopy(asStr(u.progress_text)),
    change_note: sanitizeUserCopy(asStr(u.change_note)),
    stage_order: asNum(u.stage_order) ?? idx,
    starts_at: asStr(u.starts_at) || null,
    ends_at: asStr(u.ends_at) || null,
    previous_starts_at: asStr(u.previous_starts_at) || null,
    time_label: sanitizeUserCopy(asStr(u.time_label)),
    status: asStr(u.status, defaultStatus),
    source_url: asStr(u.source_url),
  };
}

function adaptSmartBacking(raw: unknown): SmartBackingBreakdown | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as AnyRec;
  const public_entities: SmartBackingPublicEntity[] = asArr<AnyRec>(r.public_entities)
    .map((e) => ({
      display_name: sanitizeUserCopy(asStr(e.display_name || e.name)),
      avatar_url: asStr(e.avatar_url) || null,
      entity_type: asStr(e.entity_type, 'vc_fund'),
      tier: asStr(e.tier) || undefined,
      short_intro_zh: sanitizeUserCopy(asStr(e.short_intro_zh || e.intro_zh || e.role_label_zh)),
      short_intro_en: sanitizeUserCopy(asStr(e.short_intro_en || e.intro_en || e.short_intro_zh)) || undefined,
      handle: asStr(e.handle).replace(/^@+/, '') || null,
      twitter_url: asStr(e.twitter_url || e.x_url) || null,
    }))
    .filter((e) => Boolean(e.display_name));

  const ownerRaw = Array.isArray(r.owner_scouts) ? asArr<AnyRec>(r.owner_scouts) : null;
  const owner_scouts: SmartBackingOwnerScout[] | null = ownerRaw
    ? ownerRaw
        .map((s) => {
          const handle = asStr(s.handle).replace(/^@+/, '');
          return {
            handle,
            display_name: sanitizeUserCopy(asStr(s.display_name || s.name || handle)),
            avatar_url: asStr(s.avatar_url) || null,
            tier: asStr(s.tier) || undefined,
            entity_type: asStr(s.entity_type, 'community_hunter'),
            short_intro_zh: sanitizeUserCopy(asStr(s.short_intro_zh || s.intro_zh || s.role_label_zh)),
            short_intro_en: sanitizeUserCopy(asStr(s.short_intro_en || s.intro_en || s.short_intro_zh)) || undefined,
            twitter_url:
              asStr(s.twitter_url || s.x_url) || (handle ? `https://x.com/${encodeURIComponent(handle)}` : null),
          };
        })
        .filter((s) => Boolean(s.handle || s.display_name))
    : null;

  const private_hunter_count = asNum(r.private_hunter_count ?? r.private_count ?? r.anonymous_hunter_count) ?? 0;
  const total_count =
    asNum(r.total_count ?? r.total) ??
    (owner_scouts ? owner_scouts.length : public_entities.length + private_hunter_count);

  const gcRaw = r.grouped_counts && typeof r.grouped_counts === 'object' ? (r.grouped_counts as AnyRec) : null;
  const grouped_counts = gcRaw
    ? {
        vc_count: asNum(gcRaw.vc_count) ?? 0,
        builder_official_count: asNum(gcRaw.builder_official_count) ?? 0,
        hunter_count: asNum(gcRaw.hunter_count) ?? 0,
        external_elite_count: asNum(gcRaw.external_elite_count) ?? 0,
      }
    : undefined;

  const rcRaw = r.role_counts && typeof r.role_counts === 'object' ? (r.role_counts as AnyRec) : null;
  const role_counts = rcRaw
    ? {
        vc_fund: asNum(rcRaw.vc_fund) ?? 0,
        founder_builder: asNum(rcRaw.founder_builder) ?? 0,
        chain_official: asNum(rcRaw.chain_official) ?? 0,
        launchpad_exchange: asNum(rcRaw.launchpad_exchange) ?? 0,
        community_hunter: asNum(rcRaw.community_hunter) ?? 0,
        sensor: asNum(rcRaw.sensor) ?? 0,
      }
    : undefined;

  return { total_count, private_hunter_count, public_entities, owner_scouts, grouped_counts, role_counts };
}

export function extractDetailWave13Fields(raw: AnyRec): Partial<ProjectDetail> {
  const campRaw = raw.campaign && typeof raw.campaign === 'object' ? (raw.campaign as AnyRec) : null;
  const campaign: ProjectCampaignState | null = campRaw
    ? {
        phase: sanitizeUserCopy(asStr(campRaw.phase)),
        summary: sanitizeUserCopy(asStr(campRaw.summary)),
        upcoming: asArr<AnyRec>(campRaw.upcoming).map((u, idx) => adaptCampaignMilestone(u, idx, 'upcoming')),
        ended: asArr<AnyRec>(campRaw.ended).map((u, idx) => adaptCampaignMilestone(u, idx, 'ended')),
        recent_updates: asArr<AnyRec>(campRaw.recent_updates).map((u, idx): CampaignRecentUpdate => ({
          id: asStr(u.id, `ru-${idx}`),
          occurred_at: asStr(u.occurred_at),
          title: sanitizeUserCopy(asStr(u.title)),
          summary: sanitizeUserCopy(asStr(u.summary)),
          source_url: asStr(u.source_url),
          certainty: asStr(u.certainty),
          is_campaign_update: asBool(u.is_campaign_update),
          is_new: asBool(u.is_new),
        })),
      }
    : null;

  const pc: ProfileChangeItem[] = asArr<AnyRec>(raw.profile_changes).map((c, idx) => ({
    id: (c.id as string | number) ?? `pc-${idx}`,
    project_handle: asStr(c.project_handle) || undefined,
    field_name: asStr(c.field_name || c.field, 'profile'),
    old_value: sanitizeUserCopy(asStr(c.old_value)),
    new_value: sanitizeUserCopy(asStr(c.new_value)),
    is_strong: asBool(c.is_strong),
    detected_at: asStr(c.detected_at || c.created_at),
  }));

  const edRaw = raw.endorsements_dewatered && typeof raw.endorsements_dewatered === 'object'
    ? (raw.endorsements_dewatered as AnyRec)
    : null;
  const endorsements_dewatered: DewateredEndorsements | null = edRaw
    ? {
        total: asNum(edRaw.total) ?? 0,
        s_count: asNum(edRaw.s_count) ?? 0,
        a_count: asNum(edRaw.a_count) ?? 0,
        b_count: asNum(edRaw.b_count) ?? 0,
        insider_count: asNum(edRaw.insider_count) ?? 0,
        watery_filtered_count: asNum(edRaw.watery_filtered_count) ?? 0,
        new_7d_count: asNum(edRaw.new_7d_count) ?? 0,
        summary_zh: sanitizeUserCopy(asStr(edRaw.summary_zh)),
        summary_en: sanitizeUserCopy(asStr(edRaw.summary_en)),
      }
    : null;

  const fbRaw = raw.user_feedback && typeof raw.user_feedback === 'object' ? (raw.user_feedback as AnyRec) : null;
  const fbKind = asStr(fbRaw?.feedback_kind || fbRaw?.feedbackKind) as UserProjectFeedbackKind;
  const user_feedback: UserProjectFeedback | null = fbRaw && fbKind
    ? {
        id: fbRaw.id as string | number | undefined,
        project_handle: asStr(fbRaw.project_handle || fbRaw.projectHandle) || undefined,
        feedback_kind: fbKind,
        note: asStr(fbRaw.note) || undefined,
        updated_at: asStr(fbRaw.updated_at || fbRaw.updatedAt) || undefined,
      }
    : null;

  return {
    ...extractSummaryWave13Fields(raw, false),
    campaign,
    transitions: adaptTransitions(raw.transitions),
    tracking_updates: adaptTrackingUpdates(raw.tracking_updates),
    updates_since_last_view: adaptTransitions(raw.updates_since_last_view),
    profile_changes: pc,
    has_strong_profile_change: asBool(raw.has_strong_profile_change) || pc.some((c) => c.is_strong),
    endorsements_dewatered,
    smart_backing: adaptSmartBacking(raw.smart_backing),
    user_feedback,
    deep_research: adaptDeepResearchDossier(raw.deep_research),
  };
}

export function extractDigestCounts(facets: AnyRec | null): DigestCounts | undefined {
  const dc = facets?.digest_counts && typeof facets.digest_counts === 'object'
    ? (facets.digest_counts as AnyRec)
    : null;
  if (!dc) return undefined;
  return {
    today_new: asNum(dc.today_new) ?? 0,
    updated: asNum(dc.updated) ?? 0,
    unread: asNum(dc.unread) ?? 0,
    observation_count: asNum(dc.observation_count) ?? 0,
    parked_count: asNum(dc.parked_count) ?? 0,
    removed_7d_count: asNum(dc.removed_7d_count) ?? 0,
  };
}
