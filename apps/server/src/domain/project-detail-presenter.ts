/**
 * Project Detail Presenter (`<= 230` lines).
 * Extracted from `project-presenter.ts` so every module stays strictly `<= 400` lines.
 */

import type { DatabaseSync } from 'node:sqlite';
import { resolveProjectLaunchStage, sanitizeDisplayName, sanitizeUserFacingText } from '@reson/core';
import { IntelMemoryRepository, UserProjectStateRepository } from '@reson/db';
import {
  deriveVetoBadges,
  isMilestoneExpiredByTextOrDate,
  stripExpiredActivityClauses,
  stripFeedOverlapFromNarrative,
} from '@reson/tools';
import { classifyCalendarBucket, resolveMilestoneStatus, type CalendarMilestoneLike } from './calendar-utils.js';
import { resolveProjectChainTags } from './chain-ecosystem-ssot.js';
import {
  cleanInternalDbArtifacts,
  cleanInternalDbArtifactsDeep,
  cleanMilestoneCopy,
  deduplicateProjectMilestones,
  resolveDisplaySignalScore,
  sanitizeCostBreakdownForProject,
} from './copy-hygiene.js';
import { extractHeavyweightFields } from './heavyweights-presenter.js';
import { loadAffiliatedFoundersForProject } from './founder-entity-binding.js';
import { extractWave19ProjectExtras } from './icm-presenter.js';
import { buildLockedDetailErrorPayload, evaluateProjectPaywall } from './paywall.js';
import { resolveProjectPoolLevel } from './pool-level-resolver.js';
import { assessProjectVitality } from './project-vitality.js';
import {
  loadPaywallSafeEntityLinks,
  loadPaywallSafeTeamMembers,
  loadProjectSignalTimeline,
  resolveProjectCanonicalChain,
} from './project-detail-helpers.js';
import type { ProjectRow } from './project-types.js';
import { buildWave13DetailExtras } from './project-wave13-enrichment.js';
import { evaluateProjectInboxState, loadSingleProjectCatalystMs } from './project-inbox-policy.js';
import { loadSingleProjectMaterialUpdate } from './project-material-update.js';
import { withDbReadCache } from './read-cache.js';
import {
  loadLiveEndorsementsByHandles,
  projectUserStateDto,
  safeJsonParse,
  sanitizeEndorsementsSummary,
} from './tracking-export.js';
import { computeWave21ProjectExtras, loadProjectBioDiffs } from './wave21-discover-extras.js';
import { listProjectCampaigns } from './project-campaigns.js';
import { buildProjectRiskBadges, buildV3InspectorDto, toActiveCampaignSummary } from './v3-inspector-presenter.js';

export function getProjectDetailProjected(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  handleRaw: string,
  opts: { lang: 'zh' | 'en'; isPro: boolean; isOwner?: boolean; userId: string | null; nowMs?: number; env?: Record<string, string | undefined> },
): { locked: true; status: 402; error: ReturnType<typeof buildLockedDetailErrorPayload> } | { locked: false; detail: Record<string, unknown> } | null {
  const handle = String(handleRaw || '').trim().replace(/^@+/, '').toLowerCase();
  const key = `detail:${handle}:${opts.lang}:${opts.isPro ? 1 : 0}:${opts.isOwner ? 1 : 0}:${opts.userId || ''}`;
  return withDbReadCache(intelDb, key, 45_000, opts.nowMs ?? Date.now(), () => getProjectDetailProjectedUncached(appDb, intelDb, handle, opts));
}

function getProjectDetailProjectedUncached(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  handle: string,
  opts: { lang: 'zh' | 'en'; isPro: boolean; isOwner?: boolean; userId: string | null; nowMs?: number; env?: Record<string, string | undefined> },
): { locked: true; status: 402; error: ReturnType<typeof buildLockedDetailErrorPayload> } | { locked: false; detail: Record<string, unknown> } | null {
  const row = intelDb.prepare(`SELECT * FROM projects WHERE LOWER(handle) = ?`).get(handle) as unknown as ProjectRow | undefined;
  if (!row) return null;

  const nowMs = opts.nowMs ?? Date.now();
  const endorsements = loadLiveEndorsementsByHandles(intelDb, [row]).get(row.handle.toLowerCase()) ?? sanitizeEndorsementsSummary(row.endorsement_summary_json);
  const paywall = evaluateProjectPaywall(
    {
      first_seen_at: row.first_seen_at, created_at: row.created_at, grade: row.grade,
      pool_tier: row.pool_tier, followers: row.current_followers, first_seen_followers: row.first_seen_followers,
    },
    { isPro: opts.isPro, nowMs },
  );

  if (paywall.locked) {
    return {
      locked: true,
      status: 402,
      error: buildLockedDetailErrorPayload(
        { followers: row.current_followers, first_seen_followers: row.first_seen_followers },
        {
          smartEndorserCount: endorsements.total,
          institutionalCount: endorsements.institutional_count,
          availableForFreeAt: paywall.available_for_free_at || new Date(nowMs + 48 * 3600 * 1000).toISOString(),
        },
      ),
    };
  }

  const isEn = opts.lang === 'en';
  const memory = new IntelMemoryRepository(intelDb).getProjectMemory(row.handle);
  const milestones = deduplicateProjectMilestones(
    (intelDb.prepare(`SELECT * FROM project_milestones WHERE project_handle = ? ORDER BY starts_at ASC, id ASC`).all(row.handle) as unknown as Array<Record<string, unknown>>).map((m) => {
      const stageName = cleanMilestoneCopy(String(isEn ? (m.stage_name_en || m.stage_name_zh) : m.stage_name_zh), nowMs);
      const timeLabel = cleanMilestoneCopy(String(isEn ? (m.time_label_en || m.time_label_zh) : m.time_label_zh), nowMs);
      const resolvedStatus = resolveMilestoneStatus(m as CalendarMilestoneLike, nowMs);
      const computedStatus =
        resolvedStatus === 'ended' ||
        isMilestoneExpiredByTextOrDate(
          {
            status: resolvedStatus,
            starts_at: m.starts_at ? String(m.starts_at) : null,
            ends_at: m.ends_at ? String(m.ends_at) : null,
            stage_name: stageName,
            time_label: timeLabel,
          },
          nowMs,
        )
          ? 'ended'
          : resolvedStatus;
      return {
        ...cleanInternalDbArtifactsDeep(m),
        stage_name: stageName,
        time_label: timeLabel,
        computed_status: computedStatus,
      };
    }),
  );
  const entityLinks = loadPaywallSafeEntityLinks(intelDb, row.handle, { isPro: opts.isPro, nowMs });
  const opportunities = intelDb.prepare(`SELECT id, kind, title_zh, title_en, summary_zh, summary_en, action_url, is_security_alert, published_at FROM opportunities WHERE project_handle = ? ORDER BY published_at DESC LIMIT 15`).all(row.handle);
  const signalPoolItems = loadProjectSignalTimeline(intelDb, row.handle, 12);
  const userState = opts.userId ? new UserProjectStateRepository(appDb).getByUserAndHandle(opts.userId, row.handle) : null;
  const calBucket = classifyCalendarBucket({ handle: row.handle, pool_tier: row.pool_tier, grade: row.grade, stage: row.stage, window_text: row.window_text_zh }, nowMs, milestones as unknown as CalendarMilestoneLike[]);
  const teamMembers = loadPaywallSafeTeamMembers(intelDb, row.handle, { lang: opts.lang, isPro: opts.isPro, nowMs });
  const affiliatedFounders = loadAffiliatedFoundersForProject(intelDb, row.handle);
  const chainNorm = resolveProjectCanonicalChain(row);
  const howToPlayClean = cleanInternalDbArtifacts(sanitizeUserFacingText(isEn ? (row.how_to_play_en || row.how_to_play_zh) : row.how_to_play_zh, { lang: opts.lang }));
  const whyWorthRaw = cleanInternalDbArtifacts(sanitizeUserFacingText(isEn ? (row.why_worth_en || row.why_worth_zh) : row.why_worth_zh, { lang: opts.lang }));
  const whyWorthClean = whyWorthRaw && whyWorthRaw.trim() === howToPlayClean.trim() ? '' : whyWorthRaw;
  const costObjRaw = safeJsonParse<Record<string, unknown>>(row.cost_breakdown_json, {});
  const costBreakdown = sanitizeCostBreakdownForProject(costObjRaw, howToPlayClean);
  const vitality = assessProjectVitality(intelDb, row, nowMs);
  const latestCatalystMs = loadSingleProjectCatalystMs(intelDb, row, nowMs);
  const materialUpdate = loadSingleProjectMaterialUpdate(intelDb, row, nowMs);
  const inboxState = evaluateProjectInboxState(userState, latestCatalystMs, materialUpdate, nowMs);
  const launchStage = resolveProjectLaunchStage({ ...row, milestones: milestones as Array<Record<string, unknown>> });
  const isPreLaunch = launchStage === 'pre_launch';
  const w13Detail = buildWave13DetailExtras(appDb, intelDb, row, userState, { lang: opts.lang, userId: opts.userId, isOwner: Boolean(opts.isOwner), nowMs, costObj: costObjRaw, milestones, signalTimeline: signalPoolItems, vitality });
  const detailFeedTexts: string[] = [
    ...signalPoolItems.flatMap((s) => [String(s.summary_zh || ''), String(s.summary_en || ''), String(s.title_zh || ''), String(s.title_en || '')]),
    ...w13Detail.campaign.recent_updates.flatMap((u) => [u.summary, u.title]),
    ...w13Detail.tracking_updates.filter((u) => u.was_pushed).flatMap((u) => [u.summary_zh, u.summary_en, u.title_zh, u.title_en]),
  ].filter(Boolean);
  const persistedDetailVeto = safeJsonParse<Record<string, unknown>>(row.veto_badges_json, {});
  const derivedDetailVeto = deriveVetoBadges({
    veto_badges_json: row.veto_badges_json,
    how_to_play: row.how_to_play_zh || row.how_to_play_en,
    one_liner: row.one_liner_zh || row.one_liner_en,
    risk_note: row.risk_note_zh || row.risk_note_en,
    cost_breakdown_json: row.cost_breakdown_json,
  });
  const mergedDetailVeto: Record<string, unknown> = { ...persistedDetailVeto };
  for (const v of derivedDetailVeto.all) {
    if (v.state === 'yes' && !mergedDetailVeto[v.key]) mergedDetailVeto[v.key] = 'yes';
  }
  const poolResolved = resolveProjectPoolLevel({
    poolTier: row.pool_tier,
    grade: row.grade,
    isUrgent48h: calBucket.isUrgent48h,
    backingScore: endorsements.backing_quality?.backing_score,
    milestones: milestones as unknown as CalendarMilestoneLike[],
    lastVitalityAt: vitality.last_vitality_at,
    firstSeenAt: row.first_seen_at || row.created_at,
    nowMs,
  });
  const bioDiffs = loadProjectBioDiffs(intelDb, row.handle, 10);
  const activeCampaign = (() => {
    try { return listProjectCampaigns(intelDb, { projectHandle: row.handle, limit: 1, nowMs })[0] ?? null; }
    catch { return null; }
  })();
  const nextActiveMs = (milestones as Array<Record<string, unknown>>).find((m) => String(m.computed_status || '') !== 'ended') ?? null;
  const v3Inspector = buildV3InspectorDto(intelDb, row, {
    nowMs,
    isOwner: Boolean(opts.isOwner),
    activeCampaign,
    launchStage,
    smartMoneyCount: endorsements.total,
    nextMilestone: nextActiveMs ? {
      status: nextActiveMs.computed_status ? String(nextActiveMs.computed_status) : (nextActiveMs.status ? String(nextActiveMs.status) : null),
      starts_at: nextActiveMs.starts_at ? String(nextActiveMs.starts_at) : null,
      ends_at: nextActiveMs.ends_at ? String(nextActiveMs.ends_at) : null,
      stage_name_zh: nextActiveMs.stage_name_zh ? String(nextActiveMs.stage_name_zh) : (nextActiveMs.stage_name ? String(nextActiveMs.stage_name) : null),
      time_label_zh: nextActiveMs.time_label_zh ? String(nextActiveMs.time_label_zh) : null,
      action_url: nextActiveMs.action_url ? String(nextActiveMs.action_url) : null,
    } : null,
    bioDiffs: bioDiffs
      .filter((d) => String(d.field_name || '').toLowerCase() === 'bio')
      .map((d) => ({ old_bio: d.old_value, new_bio: d.new_value, detected_at: d.detected_at })),
  });

  return {
    locked: false,
    detail: {
      handle: row.handle,
      display_name: sanitizeDisplayName(row.display_name, row.handle),
      avatar_url: row.avatar_url,
      pool_tier: row.pool_tier,
      pool_level: poolResolved.pool_level,
      pool_sub_tag: poolResolved.pool_sub_tag,
      grade: row.grade,
      opportunity_type: row.opportunity_kind,
      chain: chainNorm?.slug || row.chain_slug,
      chain_label: chainNorm?.name || row.chain_label || row.chain_slug,
      sector_narrative: row.sector_narrative,
      mechanism_type: row.mechanism_type,
      stage: row.stage,
      one_liner: (() => {
        const rawOl = cleanInternalDbArtifacts(sanitizeUserFacingText(isEn ? (row.one_liner_en || row.one_liner_zh) : row.one_liner_zh, { lang: opts.lang }));
        if (/(?:待(?:进一步|深度|共振)?(?:核验|研判)|等待跨圈共振唤醒|潜伏种子库|自动重定向发现|pending\s+(?:analyst|resonance|verification))/i.test(rawOl)) {
          return isEn ? 'Newly captured project with real-time smart-account resonance; full dossier is being compiled.' : '近期多位聪明账号集中异动的新捕获标的，详细档案正在自动补全中。';
        }
        const decoupled = stripFeedOverlapFromNarrative(rawOl, detailFeedTexts, {
          handle: row.handle, displayName: row.display_name || row.handle, lang: opts.lang,
        });
        const exp = stripExpiredActivityClauses(decoupled, nowMs, opts.lang);
        if (exp.strippedCount > 0) {
          if (exp.cleaned) return exp.cleaned;
          if (exp.latestExpired) {
            return isEn
              ? `Previous campaign ended on ${exp.latestExpired.labelEn}; awaiting official update on the next stage.`
              : `前期活动已于 ${exp.latestExpired.labelZh} 截止，暂无新的可参与进展，等待官方更新。`;
          }
        }
        return decoupled;
      })(),
      why_worth: whyWorthClean,
      how_to_play: howToPlayClean,
      risk_note: cleanInternalDbArtifacts(sanitizeUserFacingText(isEn ? (row.risk_note_en || row.risk_note_zh) : row.risk_note_zh, { lang: opts.lang })),
      window_text: cleanInternalDbArtifacts(sanitizeUserFacingText(isEn ? (row.window_text_en || row.window_text_zh) : row.window_text_zh, { lang: opts.lang })),
      website_url: row.website_url,
      canonical_root_domain: row.canonical_root_domain,
      docs_url: row.docs_url,
      github_url: row.github_url,
      tg_channel_url: row.tg_channel_url,
      best_tweet_url: row.best_tweet_url,
      health_status: row.health_status,
      signal_score: resolveDisplaySignalScore(row.signal_score, row.grade),
      confidence: row.confidence,
      followers: row.current_followers ?? row.first_seen_followers ?? 0,
      first_seen_followers: row.first_seen_followers ?? 0,
      first_seen_at: row.first_seen_at,
      surfaced_at: row.surfaced_at || row.first_seen_at || row.created_at || null,
      account_created_at: row.account_created_at,
      bought_account_score: row.bought_account_score,
      veto_badges: mergedDetailVeto,
      cost_breakdown: costBreakdown,
      domain_verification: safeJsonParse<unknown>(row.domain_verification_json, null),
      security_alert: safeJsonParse<unknown>(row.security_alert_json, null),
      funding_verification_status: row.funding_verification_status,
      ...extractHeavyweightFields(row), ...extractWave19ProjectExtras(row, opts.env), ...computeWave21ProjectExtras(row, nowMs),
      bio_diffs: bioDiffs,
      v3_inspector: v3Inspector,
      first_observed_at: v3Inspector.who_first_found.first_observed_at,
      chain_tags: resolveProjectChainTags(row),
      participation_profile: v3Inspector.what_play.participation_profile,
      independent_signal_count: v3Inspector.who_first_found.independent_signal_count,
      smart_money_count: v3Inspector.who_first_found.smart_money_count,
      signal_breakdown_zh: v3Inspector.who_first_found.signal_breakdown_zh,
      discovery_channel_label_zh: v3Inspector.who_first_found.discovery_channel_label_zh,
      active_campaign: toActiveCampaignSummary(activeCampaign),
      risk_badges: buildProjectRiskBadges(v3Inspector.risk_signals),
      launch_timing_status: v3Inspector.when_actionable.timing_status,
      beijing_time_text_zh: v3Inspector.when_actionable.beijing_time_text_zh,
      endorsements,
      risk_evidence: {
        rename_history: safeJsonParse<unknown[]>(row.rename_history_json, []), deleted_artifacts: safeJsonParse<unknown[]>(row.deleted_artifacts_json, []),
        bot_grade: row.bot_grade, bot_ratio: row.bot_ratio, bot_evidence: safeJsonParse<unknown[]>(row.bot_evidence_json, []),
      },
      milestones,
      calendar_bucket: calBucket.bucket,
      opportunities,
      signal_timeline: signalPoolItems.length > 0 ? signalPoolItems : undefined,
      entity_links: entityLinks,
      team_members: teamMembers,
      affiliated_founders: affiliatedFounders,
      memory: memory
        ? {
            version: memory.version,
            summary: cleanInternalDbArtifacts(isEn ? (memory.summaryEn || memory.summaryZh) : memory.summaryZh),
            summary_zh: cleanInternalDbArtifacts(memory.summaryZh),
            summary_en: cleanInternalDbArtifacts(memory.summaryEn),
            living_doc: cleanInternalDbArtifactsDeep(memory.livingDoc),
            diff_timeline: cleanInternalDbArtifactsDeep(memory.diffHistory),
            provenance: cleanInternalDbArtifactsDeep(memory.provenance),
            evidence_refs: cleanInternalDbArtifactsDeep(memory.evidenceRefs),
            updated_by_agent: memory.updatedByAgent,
            updated_at: memory.updatedAt,
          }
        : null,
      ...w13Detail,
      seen_at: inboxState.seen_at,
      is_seen: inboxState.is_seen,
      has_fresh_catalyst: inboxState.has_fresh_catalyst,
      user_inbox_status: inboxState.user_inbox_status,
      has_material_update: inboxState.has_material_update,
      last_material_update_at: inboxState.last_material_update_at,
      material_update_reason_zh: inboxState.material_update_reason_zh,
      muted_at: inboxState.muted_at,
      is_pre_launch: isPreLaunch,
      launch_stage: launchStage,
      deep_research: null,
      user_state: projectUserStateDto(userState),
      paywall_locked: false,
    },
  };
}
