/**
 * Wave 17+21 Stage 2->3 — Tracked Project State-Transition Notifier (<250 lines).
 * Reads new `project_state_transitions` (`stage_unlock`, `milestone_reschedule`, `rewake_triggered`),
 * filters out historical/expired backfill events (>36h old source tweet or >12h past stage start),
 * builds canonical-chain, actionable Feishu/TG cards ("发生了什么 + 具体阶段 + 怎么操作"),
 * and dispatches ONLY to actively tracking users (`work_state IN ('tracking', 'participated', 'claimable')`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { cleanInspectorSignalSummary } from '../domain/copy-hygiene.js';
import { normalizeCanonicalChain } from '../domain/project-detail-helpers.js';
import type { FeishuCardField } from './feishu-webhook.js';
import { enqueueDeliveryEvent } from './outbox.js';
import { truncateClean } from './user-daily-digest.js';

const NOTIFIABLE_TRANSITIONS = new Set(['stage_unlock', 'milestone_reschedule', 'rewake_triggered']);
const SAME_DATE_RESCHEDULE_RE = /(\d{4}-\d{2}-\d{2})\s*(?:→|->|—|-)+\s*\1/;
const MAX_STAGE_PAST_MS = 12 * 3_600_000;
const MAX_SOURCE_TWEET_AGE_MS = 36 * 3_600_000;

interface TransitionRow {
  id: number; project_handle: string; transition_type: string;
  from_value: string; to_value: string; reason_zh: string; reason_en: string;
  source_url: string; created_at: string;
}

interface ProjectMetaRow {
  handle: string; display_name: string; chain_label: string; chain_slug: string; grade: string;
  website_url: string; campaign_phase_zh?: string; how_to_play_zh?: string; how_to_play_en?: string;
}

interface MilestoneDetailRow {
  stage_key: string; stage_name_zh: string; stage_name_en: string;
  starts_at: string | null; ends_at: string | null; status: string;
  time_label_zh: string; time_label_en: string;
  progress_text_zh: string; progress_text_en: string; source_url: string;
}

export interface TrackedTransitionDispatchResult {
  transitions_scanned: number; transitions_notified: number; total_enqueued: number; skipped_stale?: number;
}

function extractTweetIdFromUrl(url: string): string {
  const m = String(url || '').match(/\/status(?:es)?\/(\d{6,})/);
  return m?.[1] || '';
}

function resolveSourceTweetTimestampMs(intelDb: DatabaseSync, handleLower: string, sourceUrl: string): number | null {
  const tid = extractTweetIdFromUrl(sourceUrl);
  if (!tid) return null;
  try {
    const art = intelDb
      .prepare(`SELECT captured_at FROM tracked_tweet_artifacts WHERE tweet_id = ? LIMIT 1`)
      .get(tid) as { captured_at?: string } | undefined;
    if (art?.captured_at) {
      const ms = Date.parse(art.captured_at);
      if (Number.isFinite(ms)) return ms;
    }
    const raw = intelDb
      .prepare(`SELECT payload_json, received_at FROM raw_events WHERE LOWER(project_handle) = ? AND external_id IN (?, ?) LIMIT 1`)
      .get(handleLower, tid, `x:${tid}`) as { payload_json?: string; received_at?: string } | undefined;
    if (raw) {
      let created = '';
      try {
        const p = JSON.parse(String(raw.payload_json || '{}')) as Record<string, unknown>;
        created = String(p.created_at ?? p.posted_at ?? p.published_at ?? '');
      } catch { /* ignore */ }
      const ms = Date.parse(created || String(raw.received_at || ''));
      if (Number.isFinite(ms)) return ms;
    }
  } catch { /* ignore missing tables in minimal unit tests */ }
  return null;
}

function isStaleOrGenericBackfill(
  intelDb: DatabaseSync,
  tr: TransitionRow,
  ms: MilestoneDetailRow | undefined,
  handleLower: string,
  nowMs: number,
): boolean {
  const sourceUrl = tr.source_url || ms?.source_url || '';
  if (tr.transition_type === 'milestone_reschedule') {
    const tweetMs = resolveSourceTweetTimestampMs(intelDb, handleLower, sourceUrl);
    if (tweetMs !== null && nowMs - tweetMs > MAX_SOURCE_TWEET_AGE_MS) {
      return true;
    }
    const curTid = extractTweetIdFromUrl(sourceUrl);
    if (curTid) {
      try {
        const priorRows = intelDb
          .prepare(
            `SELECT id, source_url FROM project_state_transitions
             WHERE LOWER(project_handle) = ? AND transition_type = 'milestone_reschedule' AND id < ?
             ORDER BY id DESC LIMIT 15`,
          )
          .all(handleLower, tr.id) as Array<{ id: number; source_url?: string }>;
        const curBig = BigInt(curTid);
        for (const p of priorRows) {
          const prevTid = extractTweetIdFromUrl(String(p.source_url || ''));
          if (prevTid && BigInt(prevTid) >= curBig) {
            return true;
          }
        }
      } catch {
        /* ignore minimal unit test DBs without historical rows */
      }
    }
    return false;
  }
  if (tr.transition_type !== 'stage_unlock') return false;
  if (ms) {
    if (String(ms.status || '').toLowerCase() === 'ended') return true;
    const endMs = ms.ends_at ? Date.parse(ms.ends_at) : NaN;
    if (Number.isFinite(endMs) && endMs < nowMs) return true;
    const startMs = ms.starts_at ? Date.parse(ms.starts_at) : NaN;
    if (Number.isFinite(startMs) && startMs < nowMs - MAX_STAGE_PAST_MS && (!Number.isFinite(endMs) || endMs < nowMs)) {
      return true;
    }
  }
  const tweetMs = resolveSourceTweetTimestampMs(intelDb, handleLower, sourceUrl);
  if (tweetMs !== null && nowMs - tweetMs > MAX_SOURCE_TWEET_AGE_MS) {
    return true;
  }
  if (tr.to_value === 'upcoming_stage') {
    const startMs = ms?.starts_at ? Date.parse(ms.starts_at) : NaN;
    const endMs = ms?.ends_at ? Date.parse(ms.ends_at) : NaN;
    const hasFuture = (Number.isFinite(startMs) && startMs > nowMs) || (Number.isFinite(endMs) && endMs > nowMs);
    if (!hasFuture && !String(ms?.progress_text_zh || '').trim()) return true;
  }
  return false;
}

function buildTransitionCopy(tr: TransitionRow, meta?: ProjectMetaRow, ms?: MilestoneDetailRow) {
  const handle = String(tr.project_handle || '').replace(/^@+/, '');
  const name = meta?.display_name || `@${handle}`;
  const canonicalChain = normalizeCanonicalChain(meta?.chain_slug, meta?.chain_label);
  const chainTag = canonicalChain?.name || '';
  const gradeTag = meta?.grade ? `${meta.grade}级` : '';
  const badge = [chainTag, gradeTag].filter(Boolean).join(' · ');
  const badgeWrap = badge ? `（${badge}）` : '';

  const stageZh = String(ms?.stage_name_zh || '').trim();
  const stageEn = String(ms?.stage_name_en || '').trim();
  const progZh = cleanInspectorSignalSummary(ms?.progress_text_zh || '');
  const progEn = cleanInspectorSignalSummary(ms?.progress_text_en || '');
  const reasonZh = cleanInspectorSignalSummary(tr.reason_zh) || `${tr.from_value || '上一阶段'} → ${tr.to_value || '最新阶段'}`;
  const reasonEn = cleanInspectorSignalSummary(tr.reason_en) || `${tr.from_value || 'previous'} -> ${tr.to_value || 'updated'}`;
  const howtoZh = truncateClean(cleanInspectorSignalSummary(meta?.how_to_play_zh || ''), 120);
  const howtoEn = truncateClean(cleanInspectorSignalSummary(meta?.how_to_play_en || ''), 140);
  const detailZh = progZh && !reasonZh.includes(progZh) ? `${reasonZh}（${progZh}）` : (progZh || reasonZh);
  const detailEn = progEn && !reasonEn.includes(progEn) ? `${reasonEn} (${progEn})` : (progEn || reasonEn);

  const extraFields: FeishuCardField[] = [];
  if (stageZh && stageZh !== '新阶段开启') {
    extraFields.push({ label: '触发阶段', value: stageZh });
  }
  if (ms?.time_label_zh && !/待公布|阶段推进中/.test(ms.time_label_zh)) {
    extraFields.push({ label: '时间节点', value: ms.time_label_zh });
  }

  const nextStepZh = howtoZh ? `\n**实操参考**：${howtoZh}` : '';
  const nextStepEn = howtoEn ? `\n**Action Guide**: ${howtoEn}` : '';

  if (tr.transition_type === 'milestone_reschedule') {
    return {
      eventType: 'rule_change' as const,
      titleZh: `⏰ 节点改期 · ${name}${badgeWrap}`,
      titleEn: `⏰ Milestone Rescheduled · ${name}`,
      summaryZh: `你追踪的 **${name}**（@${handle}）关键节点调整：${detailZh}${nextStepZh}`,
      summaryEn: `Tracked **${name}** (@${handle}) rescheduled: ${detailEn}${nextStepEn}`,
      extraFields,
    };
  }
  if (tr.transition_type === 'rewake_triggered') {
    return {
      eventType: 'campaign_stage_update' as const,
      titleZh: `🔥 沉寂重启 · ${name}${badgeWrap}`,
      titleEn: `🔥 Re-Awakened · ${name}`,
      summaryZh: `你追踪的 **${name}**（@${handle}）触发重启信号：${detailZh}${nextStepZh}`,
      summaryEn: `Tracked **${name}** (@${handle}) re-awakened: ${detailEn}${nextStepEn}`,
      extraFields,
    };
  }
  const stageHeadlineZh = stageZh && stageZh !== '新阶段开启' ? ` · ${stageZh}` : '';
  const stageHeadlineEn = stageEn && stageEn !== 'Next Stage Opens' ? ` · ${stageEn}` : '';
  return {
    eventType: 'campaign_stage_update' as const,
    titleZh: `🚀 新阶段开启 · ${name}${badgeWrap}${stageHeadlineZh}`,
    titleEn: `🚀 New Stage · ${name}${stageHeadlineEn}`,
    summaryZh: `你追踪的 **${name}**（@${handle}）进入新进展：${detailZh}${nextStepZh}`,
    summaryEn: `Tracked **${name}** (@${handle}) advanced: ${detailEn}${nextStepEn}`,
    extraFields,
  };
}

export function dispatchTrackedTransitionAlerts(
  appDb: DatabaseSync,
  intelDb: DatabaseSync,
  opts: { handles: string[]; sinceIso: string; nowMs?: number },
): TrackedTransitionDispatchResult {
  const nowMs = opts.nowMs ?? Date.now();
  const uniqueHandles = Array.from(
    new Set(opts.handles.map((h) => String(h || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean)),
  );
  if (uniqueHandles.length === 0) {
    return { transitions_scanned: 0, transitions_notified: 0, total_enqueued: 0, skipped_stale: 0 };
  }

  let transitions: TransitionRow[] = [];
  try {
    const ph = uniqueHandles.map(() => '?').join(',');
    transitions = intelDb.prepare(`
      SELECT id, project_handle, transition_type, from_value, to_value, reason_zh, reason_en, source_url, created_at
      FROM project_state_transitions
      WHERE LOWER(project_handle) IN (${ph})
        AND transition_type IN ('stage_unlock', 'milestone_reschedule', 'rewake_triggered')
        AND created_at >= ?
      ORDER BY id ASC
      LIMIT 50
    `).all(...uniqueHandles, opts.sinceIso) as unknown as TransitionRow[];
  } catch {
    return { transitions_scanned: 0, transitions_notified: 0, total_enqueued: 0, skipped_stale: 0 };
  }

  const metaStmt = intelDb.prepare(`
    SELECT handle, display_name, chain_label, chain_slug, grade, website_url,
           COALESCE(campaign_phase_zh, '') AS campaign_phase_zh,
           COALESCE(how_to_play_zh, '') AS how_to_play_zh,
           COALESCE(how_to_play_en, '') AS how_to_play_en
    FROM projects WHERE LOWER(handle) = ? LIMIT 1
  `);
  const msStmt = intelDb.prepare(`
    SELECT stage_key, stage_name_zh, stage_name_en, starts_at, ends_at, status,
           COALESCE(time_label_zh, '') AS time_label_zh, COALESCE(time_label_en, '') AS time_label_en,
           COALESCE(progress_text_zh, '') AS progress_text_zh, COALESCE(progress_text_en, '') AS progress_text_en,
           COALESCE(source_url, '') AS source_url
    FROM project_milestones
    WHERE LOWER(project_handle) = ? AND stage_key = ?
    LIMIT 1
  `);
  const trackerStmt = appDb.prepare(`
    SELECT DISTINCT s.user_id
    FROM user_project_states s
    INNER JOIN user_delivery_channels c ON c.user_id = s.user_id AND c.enabled = 1
      AND c.channel_type IN ('web_browser', 'feishu_webhook', 'telegram_official')
    WHERE LOWER(s.project_handle) = ?
      AND s.work_state IN ('tracking', 'participated', 'claimable')
      AND (s.muted_at IS NULL OR s.muted_at = '')
  `);

  const metaCache = new Map<string, ProjectMetaRow | undefined>();
  let transitionsNotified = 0;
  let totalEnqueued = 0;
  let skippedStale = 0;

  for (const tr of transitions) {
    if (!NOTIFIABLE_TRANSITIONS.has(tr.transition_type)) continue;
    const handleLower = String(tr.project_handle || '').trim().replace(/^@+/, '').toLowerCase();
    if (!handleLower) continue;

    let ms: MilestoneDetailRow | undefined;
    if (tr.to_value) {
      try { ms = msStmt.get(handleLower, tr.to_value) as MilestoneDetailRow | undefined; } catch { ms = undefined; }
    }
    if (
      tr.transition_type === 'milestone_reschedule' &&
      (SAME_DATE_RESCHEDULE_RE.test(String(tr.reason_zh || '')) || SAME_DATE_RESCHEDULE_RE.test(String(tr.reason_en || '')))
    ) {
      skippedStale += 1;
      continue;
    }
    if (isStaleOrGenericBackfill(intelDb, tr, ms, handleLower, nowMs)) {
      skippedStale += 1;
      continue;
    }

    const trackers = trackerStmt.all(handleLower) as Array<{ user_id: string }>;
    const targetUserIds = trackers.map((r) => String(r.user_id || '')).filter(Boolean);
    if (targetUserIds.length === 0) continue;

    if (!metaCache.has(handleLower)) {
      metaCache.set(handleLower, metaStmt.get(handleLower) as ProjectMetaRow | undefined);
    }
    const meta = metaCache.get(handleLower);
    const copy = buildTransitionCopy(tr, meta, ms);
    const res = enqueueDeliveryEvent(appDb, {
      dedupKey: `transition:${tr.id}`, eventType: copy.eventType, projectHandle: handleLower,
      titleZh: copy.titleZh, titleEn: copy.titleEn, summaryZh: copy.summaryZh, summaryEn: copy.summaryEn,
      actionUrl: tr.source_url || ms?.source_url || meta?.website_url || null,
      extraFields: copy.extraFields, priority: 75, targetUserIds, nowMs,
    });
    if (res.enqueued > 0) { transitionsNotified += 1; totalEnqueued += res.enqueued; }
  }

  return {
    transitions_scanned: transitions.length,
    transitions_notified: transitionsNotified,
    total_enqueued: totalEnqueued,
    skipped_stale: skippedStale,
  };
}
