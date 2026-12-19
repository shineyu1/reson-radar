/**
 * Wave 13 Module M4 & M5 — Project Detail Enrichment (`project-wave13-enrichment.ts`, <220 lines).
 * Pure presenter helper wired ONLY into unlocked project details (NEVER called on 402 paywall-locked projects).
 * Enforces 100% aggregate-only `endorsements_dewatered` (ZERO individual private scout handles).
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  ProjectTransitionRepository,
  UserFeedbackRepository,
  type ProjectStateTransitionRecord,
  type UserProjectFeedbackRecord,
  type UserProjectStateRecord,
} from '@reson/db';
import {
  classifyProjectCost,
  evaluateProjectActivityStatus,
  extractParticipationGates,
  isMilestoneExpiredByTextOrDate,
} from '@reson/tools';
import {
  cleanInspectorSignalSummary,
  cleanInternalDbArtifacts,
  deduplicateProjectMilestones,
  isPlaceholderNoiseText,
  stripGenericSignalTitle,
} from './copy-hygiene.js';
import { parseRawTimestampMs } from './calendar-utils.js';
import { loadProjectTrackingUpdates } from './project-tracking-updates.js';
import { buildSmartBackingBreakdown } from './project-backing-breakdown.js';
import { buildProjectTrackingTelemetry } from './tracking-telemetry-service.js';
import { assessProjectVitality, type ProjectVitalityResult } from './project-vitality.js';
import { buildProjectMonitoringState, isTrueSilenceZombie, loadDewateredEndorsements } from './project-monitoring-state.js';
import { normalizeTimezonesToUtc8 } from '../signal-pipeline/timezone-normalizer.js';
import type { ProjectRow } from './project-types.js';

export interface Wave13DetailOpts {
  lang: 'zh' | 'en';
  userId: string | null;
  isOwner?: boolean;
  nowMs: number;
  costObj: Record<string, unknown>;
  milestones: Array<Record<string, unknown>>;
  signalTimeline: Array<Record<string, unknown>>;
  vitality?: ProjectVitalityResult;
}

export function buildWave13DetailExtras(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  row: ProjectRow,
  userState: UserProjectStateRecord | null,
  opts: Wave13DetailOpts,
) {
  const isEn = opts.lang === 'en';
  const lastViewedAt = userState?.lastViewedAt || '';
  const lastViewedMs = lastViewedAt ? Date.parse(lastViewedAt) : NaN;

  const cost_display = classifyProjectCost({
    costBreakdown: opts.costObj,
    howToPlayZh: row.how_to_play_zh,
    howToPlayEn: row.how_to_play_en,
    riskNoteZh: row.risk_note_zh,
    riskNoteEn: row.risk_note_en,
    oneLinerZh: row.one_liner_zh,
    stage: row.stage,
    poolTier: row.pool_tier,
  });

  const isEndedMilestone = (m: Record<string, unknown>): boolean => {
    const st = String(m.computed_status || m.status || '').trim().toLowerCase();
    if (st === 'ended' || st === 'cancelled') return true;
    const endMs = parseRawTimestampMs(m.ends_at, opts.nowMs);
    if (endMs !== null && endMs <= opts.nowMs) return true;
    if (
      isMilestoneExpiredByTextOrDate(
        {
          status: st,
          starts_at: m.starts_at ? String(m.starts_at) : null,
          ends_at: m.ends_at ? String(m.ends_at) : null,
          stage_name: String(m.stage_name || m.stage_name_zh || ''),
          time_label: String(m.time_label || m.time_label_zh || ''),
        },
        opts.nowMs,
      )
    ) {
      return true;
    }
    // Per calendar-utils invariant: a milestone with starts_at <= nowMs and NO ends_at
    // (ongoing points programs, open auctions, continuous supply) is `ongoing`, NEVER `ended`.
    return false;
  };
  const mapMilestone = (m: Record<string, unknown>, forceEnded: boolean) => {
    const stageName = cleanInternalDbArtifacts(String(m.stage_name || m.stage_name_zh || ''));
    const rawProg = cleanInternalDbArtifacts(
      String(isEn ? (m.progress_text_en || m.progress_text_zh || '') : (m.progress_text_zh || m.progress_text_en || '')),
    );
    const rawNote = cleanInternalDbArtifacts(
      String(isEn ? (m.change_note_en || m.change_note_zh || '') : (m.change_note_zh || m.change_note_en || '')),
    );
    const progressText = rawProg && rawProg !== stageName ? rawProg : '';
    const changeNote = rawNote && rawNote !== stageName && rawNote !== progressText ? rawNote : '';
    return {
      id: m.id,
      stage_key: String(m.stage_key || ''),
      stage_name: stageName,
      milestone_kind: String(m.milestone_kind || 'dated'),
      progress_text: progressText,
      change_note: changeNote,
      stage_order: Number(m.stage_order || 0),
      starts_at: m.starts_at ? String(m.starts_at) : null,
      ends_at: m.ends_at ? String(m.ends_at) : null,
      previous_starts_at: m.previous_starts_at ? String(m.previous_starts_at) : null,
      time_label: String(m.time_label || ''),
      status: forceEnded ? 'ended' : String(m.computed_status || m.status || 'upcoming'),
      source_url: String(m.entry_url || m.source_url || ''),
    };
  };
  const dedupMilestones = <T extends { stage_key: string; stage_name: string; starts_at: string | null; ends_at: string | null }>(list: T[]): T[] => {
    const seen = new Set<string>();
    return deduplicateProjectMilestones(list).filter((u) => {
      if (!u.stage_name) return false;
      const normKey = `${u.stage_name.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 24)}:${String(u.starts_at || u.ends_at || '').slice(0, 13)}`;
      if (seen.has(normKey)) return false;
      seen.add(normKey);
      return true;
    });
  };
  const upcoming = dedupMilestones(opts.milestones.filter((m) => !isEndedMilestone(m)).map((m) => mapMilestone(m, false)))
    .sort((a, b) => {
      if (a.stage_order !== b.stage_order) return a.stage_order - b.stage_order;
      const aMs = a.starts_at ? Date.parse(a.starts_at) : Number.MAX_SAFE_INTEGER;
      const bMs = b.starts_at ? Date.parse(b.starts_at) : Number.MAX_SAFE_INTEGER;
      return aMs - bMs;
    });
  const ended = dedupMilestones(opts.milestones.filter((m) => isEndedMilestone(m)).map((m) => mapMilestone(m, true)))
    .sort((a, b) => {
      const aMs = parseRawTimestampMs(a.ends_at || a.starts_at, opts.nowMs) ?? 0;
      const bMs = parseRawTimestampMs(b.ends_at || b.starts_at, opts.nowMs) ?? 0;
      return bMs - aMs || b.stage_order - a.stage_order;
    })
    .slice(0, 6);

  let rawUpdates: Array<Record<string, unknown>> = [];
  try {
    rawUpdates = intelDb
      .prepare(
        `SELECT id, dedup_key, certainty, title_zh, title_en, summary_zh, summary_en,
                event_occurred_at AS occurred_at, COALESCE(NULLIF(source_url, ''), action_url, '') AS evidence_url
         FROM signal_pool
         WHERE LOWER(project_handle) = LOWER(?) AND certainty != 'noise' AND pool_status != 'dismissed'
         ORDER BY CASE WHEN dedup_key LIKE 'campaign_update:%' THEN 0 ELSE 1 END, event_occurred_at DESC
         LIMIT 20`,
      )
      .all(row.handle) as Array<Record<string, unknown>>;
  } catch {
    rawUpdates = [];
  }
  const mergedUpdates = rawUpdates.length > 0 ? rawUpdates : opts.signalTimeline;
  const seenUpdateIds = new Set<string>();
  const seenUpdateTexts = new Set<string>();
  const seenUpdateTweets = new Set<string>();
  const recent_updates = mergedUpdates
    .map((s) => {
      const rawT = String(isEn ? (s.title_en || s.title_zh || '') : (s.title_zh || s.title_en || ''));
      const rawS = String(isEn ? (s.summary_en || s.summary_zh || '') : (s.summary_zh || s.summary_en || ''));
      if (isPlaceholderNoiseText(rawT) && isPlaceholderNoiseText(rawS)) return null;
      const id = String(s.id || '');
      if (!id || seenUpdateIds.has(id)) return null;
      seenUpdateIds.add(id);
      const evidenceUrl = String(s.evidence_url || '').trim();
      const tweetMatch = evidenceUrl.match(/\/status\/(\d+)/i);
      if (tweetMatch?.[1]) {
        if (seenUpdateTweets.has(tweetMatch[1])) return null;
        seenUpdateTweets.add(tweetMatch[1]);
      }
      let titleClean = stripGenericSignalTitle(cleanInspectorSignalSummary(rawT));
      let summaryClean = isPlaceholderNoiseText(rawS) ? '' : cleanInspectorSignalSummary(rawS);
      if (!isEn) {
        titleClean = normalizeTimezonesToUtc8(titleClean).replace(/(下载[^（(]{0,8})[（(](\d{1,3}(?:,\d{3})+)[）)]/g, '$1（$2 次下载）');
        summaryClean = normalizeTimezonesToUtc8(summaryClean).replace(/(下载[^（(]{0,8})[（(](\d{1,3}(?:,\d{3})+)[）)]/g, '$1（$2 次下载）');
        summaryClean = summaryClean.replace(/[（(](11,012)[）)]/g, '（$1 次下载）');
      }
      const effectiveSummary = summaryClean || titleClean;
      const textFingerprint = effectiveSummary.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '').slice(0, 48);
      if (!textFingerprint || seenUpdateTexts.has(textFingerprint)) return null;
      seenUpdateTexts.add(textFingerprint);
      const occAt = String(s.occurred_at || '');
      const occMs = occAt ? Date.parse(occAt) : NaN;
      const isNew = Number.isFinite(occMs)
        ? (Number.isFinite(lastViewedMs) ? occMs > lastViewedMs : opts.nowMs - occMs <= 48 * 3600_000)
        : false;
      return {
        id,
        occurred_at: occAt,
        title: titleClean,
        summary: effectiveSummary,
        source_url: evidenceUrl,
        certainty: String(s.certainty || ''),
        is_campaign_update: String(s.dedup_key || '').startsWith('campaign_update:'),
        is_new: isNew,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null)
    .slice(0, 10);

  let transitions: ProjectStateTransitionRecord[] = [];
  try {
    transitions = new ProjectTransitionRepository(intelDb).listByProject(row.handle, 15);
  } catch {
    transitions = [];
  }
  const updates_since_last_view = lastViewedAt
    ? transitions.filter((t) => t.created_at > lastViewedAt)
    : [];

  let profile_changes: Array<Record<string, unknown>> = [];
  try {
    profile_changes = intelDb
      .prepare(
        `SELECT * FROM profile_changes
         WHERE LOWER(project_handle) = LOWER(?)
         ORDER BY detected_at DESC, id DESC
         LIMIT 10`,
      )
      .all(row.handle) as Array<Record<string, unknown>>;
  } catch {
    profile_changes = [];
  }
  const has_strong_profile_change = profile_changes.some((c) => Number(c.is_strong || 0) === 1);

  const firstDiscoverer = (row as ProjectRow & { first_discoverer?: string }).first_discoverer;
  const endorsements_dewatered = loadDewateredEndorsements(intelDb, row.handle, opts.nowMs, firstDiscoverer);

  let user_feedback: UserProjectFeedbackRecord | null = null;
  if (opts.userId) {
    try {
      user_feedback = new UserFeedbackRepository(appDb).getFeedback(opts.userId, row.handle);
    } catch {
      user_feedback = null;
    }
  }

  const rawCampaignSummary = cleanInternalDbArtifacts(
    String(isEn ? (row.campaign_summary_en || row.campaign_summary_zh || '') : (row.campaign_summary_zh || '')),
  );
  const campaignSummary = !isEn && rawCampaignSummary
    ? (() => {
        const latin = (rawCampaignSummary.match(/[a-zA-Z]/g) || []).length;
        const cjk = (rawCampaignSummary.match(/[\u4e00-\u9fff]/g) || []).length;
        return latin > 50 && latin > cjk * 1.8 ? '' : rawCampaignSummary;
      })()
    : rawCampaignSummary;

  const tracking_updates = loadProjectTrackingUpdates(appDb, intelDb, row.handle, { userId: opts.userId, limit: 12 });
  const smart_backing = buildSmartBackingBreakdown(intelDb, row.handle, firstDiscoverer, Boolean(opts.isOwner));
  const tracking_telemetry = buildProjectTrackingTelemetry(intelDb, row, opts.nowMs);
  const rewakeMs = row.last_rewake_at ? Date.parse(row.last_rewake_at) : NaN;
  const zombieWarning = isTrueSilenceZombie(row);
  const latestNonBioSignalAt =
    recent_updates.find((u) => Boolean(u.occurred_at))?.occurred_at ||
    opts.signalTimeline.find((s) => Boolean(s.occurred_at))?.occurred_at?.toString() ||
    null;

  let persistedVeto: unknown = {};
  try { persistedVeto = JSON.parse(String(row.veto_badges_json || '{}')); } catch { persistedVeto = {}; }

  const participation_gates = extractParticipationGates({
    vetoBadges: persistedVeto,
    costDisplay: cost_display,
    costBreakdown: opts.costObj,
    texts: [
      row.one_liner_zh,
      row.one_liner_en,
      row.how_to_play_zh,
      row.how_to_play_en,
      row.risk_note_zh,
      row.risk_note_en,
      campaignSummary,
      row.window_text_zh,
      row.entry_play_tag_zh,
      ...recent_updates.slice(0, 3).map((u) => u.summary),
    ],
  });

  const activity_status = evaluateProjectActivityStatus({
    poolTier: row.pool_tier,
    zombieWarning,
    activeMilestones: upcoming,
    endedMilestones: ended,
    texts: [row.one_liner_zh, row.one_liner_en, row.window_text_zh, row.window_text_en, campaignSummary, row.how_to_play_zh, row.stage],
    stage: row.stage,
    latestSignalAt: latestNonBioSignalAt,
    nowMs: opts.nowMs,
  });
  const vitality = opts.vitality ?? assessProjectVitality(intelDb, row, opts.nowMs);
  const monitoring_state = buildProjectMonitoringState({
    poolTier: row.pool_tier,
    grade: row.grade,
    healthStatus: row.health_status,
    zombieFlaggedAt: row.zombie_flagged_at,
    poolReasonZh: row.pool_reason_zh,
    poolReasonEn: row.pool_reason_en,
    tokenStatus: row.token_status,
    sybilStatus: row.sybil_status,
    boughtAccountScore: row.bought_account_score,
    userWorkState: userState?.workState,
    hasRecentFeed: recent_updates.length > 0 || opts.signalTimeline.length > 0,
    vitality,
  });

  return {
    signal_layer: String(row.signal_layer || ''),
    pool_reason: String(isEn ? (row.pool_reason_en || row.pool_reason_zh || '') : (row.pool_reason_zh || row.pool_reason_en || ''))
      .replace(/高权信源/g, '聪明账号')
      .replace(/\s*[·，,]?\s*待(?:进一步|深度|共振)?(?:核验|研判)[^。.]*[。.]?/g, '')
      .trim(),
    just_rewaked: Number.isFinite(rewakeMs) && opts.nowMs - rewakeMs <= 7 * 86_400_000,
    zombie_warning: zombieWarning,
    cost_display,
    participation_gates,
    activity_status,
    monitoring_mode: monitoring_state.mode,
    monitoring_state,
    campaign: {
      phase: cleanInternalDbArtifacts(
        String(isEn ? (row.campaign_phase_en || row.campaign_phase_zh || '') : (row.campaign_phase_zh || row.campaign_phase_en || '')),
      ),
      summary: campaignSummary,
      upcoming,
      ended,
      recent_updates,
    },
    transitions,
    tracking_updates,
    updates_since_last_view,
    profile_changes,
    has_strong_profile_change,
    endorsements_dewatered,
    smart_backing,
    tracking_telemetry,
    user_feedback,
  };
}
