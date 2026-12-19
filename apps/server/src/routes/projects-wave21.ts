/**
 * Wave 21 Project & Calendar Routes (`<250L`):
 * - `POST /api/v1/projects/:handle/refresh-pulse` (authenticated, 3m cooldown live pulse)
 * - `GET /api/v1/projects/:handle/share-preview` (public conversion teaser, zero secret/paywall leaks)
 * - `GET` & `PATCH /api/v1/calendar/s-auto-remind` (authenticated, Pro-only enable)
 * - `enqueueAutoSGradeMilestoneReminders` (deduped `'s_auto_12h'` & `'s_auto_1h'` Pro reminders)
 */

import type { DatabaseSync } from 'node:sqlite';
import { DISCOVER_SECTOR_META, classifyProjectSector, extractHandleString, sanitizeUserFacingText } from '@reson/core';
import { UserProjectStateRepository } from '@reson/db';
import { XFetcher, refreshSingleProjectLivePulse } from '@reson/tools';
import { enqueueDeliveryEvent } from '../delivery/outbox.js';
import { formatCleanCardTitleTag, isExplicitlyTrackedByUserForPush } from '../delivery/pod4-push-guard.js';
import { parseRawTimestampMs, resolveMilestoneStatus, type CalendarMilestoneLike } from '../domain/calendar-utils.js';
import { evaluateProjectPaywall } from '../domain/paywall.js';
import { normalizeCanonicalChain } from '../domain/project-detail-helpers.js';
import { getProjectDetailProjected, invalidateDbReadCache } from '../domain/project-presenter.js';
import { loadLiveEndorsementsByHandles, projectUserStateDto, sanitizeEndorsementsSummary } from '../domain/tracking-export.js';
import type { ProjectRow } from '../domain/project-types.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import { verifyStrictAdminAccess } from '../middleware/security-guards.js';
import { reviveArchivedByFollowerSurgeOnce } from '../scheduler/lifecycle-revive.js';
import { classifyMilestoneCertainty, formatIsoToUtc8Label, normalizeTimezonesToUtc8 } from '../signal-pipeline/index.js';
import type { RouteDef } from '../types.js';

const SECTOR_META_MAP = new Map<string, { label_zh: string; label_en: string }>(
  DISCOVER_SECTOR_META.map((m) => [m.slug, { label_zh: m.label_zh, label_en: m.label_en }]),
);

function hasUserAutoRemindColumn(appDb: DatabaseSync): boolean {
  try {
    return (appDb.prepare(`PRAGMA table_info(users)`).all() as Array<{ name?: string }>)
      .some((c) => String(c.name || '').toLowerCase() === 'auto_remind_s_milestones');
  } catch {
    return false;
  }
}

const NON_REMINDABLE_TEASER_RE = /\b(next\s+stage|next\s+piece|teaser|ama|space|mystery)\b|下一阶段|拼图|悬念|画饼|社区\s*Space/i;

export function enqueueAutoSGradeMilestoneReminders(
  appDb: DatabaseSync, intelDb: DatabaseSync, nowMs = Date.now(),
): { checked_users: number; checked_milestones: number; enqueued_count: number } {
  if (!hasUserAutoRemindColumn(appDb)) return { checked_users: 0, checked_milestones: 0, enqueued_count: 0 };
  const nowIso = new Date(nowMs).toISOString();
  const proUsers = appDb.prepare(`
    SELECT DISTINCT u.id FROM users u
    WHERE COALESCE(u.auto_remind_s_milestones, 0) = 1
      AND (u.role = 'owner' OR (u.plan_code IN ('pro_personal', 'pro_curator') AND (u.plan_expires_at = '' OR u.plan_expires_at > ?)))
  `).all(nowIso) as Array<{ id: string }>;
  if (proUsers.length === 0) return { checked_users: 0, checked_milestones: 0, enqueued_count: 0 };

  const milestones = intelDb.prepare(`
    SELECT m.id, m.project_handle, m.stage_key, m.stage_name_zh, m.stage_name_en,
           m.starts_at, m.ends_at, m.time_label_zh, m.time_label_en, m.status, m.entry_url,
           p.chain_label, p.grade, p.website_url, p.one_liner_zh
    FROM project_milestones m INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
    WHERE p.pool_tier IN ('featured', 'tracked') AND UPPER(p.grade) = 'S' AND m.status != 'ended' LIMIT 120
  `).all() as unknown as Array<CalendarMilestoneLike & {
    id: number; project_handle: string; stage_key: string; stage_name_zh: string; stage_name_en: string;
    starts_at: string | null; ends_at: string | null; time_label_zh: string; time_label_en: string;
    status: string; entry_url: string; chain_label: string; grade: string; website_url: string; one_liner_zh: string;
  }>;

  const insertRem = appDb.prepare(`
    INSERT OR IGNORE INTO user_milestone_reminders (user_id, milestone_id, project_handle, bucket, status, channel_id, sent_at)
    VALUES (?, ?, ?, ?, 'sent', '', ?)
  `);
  const stoppedCheck = appDb.prepare(`SELECT stop_ddl_reminders FROM user_project_states WHERE user_id = ? AND LOWER(project_handle) = ? LIMIT 1`);

  let enqueuedCount = 0;
  for (const m of milestones) {
    if (resolveMilestoneStatus(m, nowMs) === 'ended') continue;
    const certainty = classifyMilestoneCertainty({ stageKey: m.stage_key, stageNameZh: m.stage_name_zh, stageNameEn: m.stage_name_en });
    const stageText = `${m.stage_key || ''} ${m.stage_name_zh || ''} ${m.stage_name_en || ''}`;
    if (certainty === 'routine_engagement' || (certainty !== 'confirmed_actionable' && NON_REMINDABLE_TEASER_RE.test(stageText))) continue;

    const startMs = parseRawTimestampMs(m.starts_at, nowMs);
    const endMs = parseRawTimestampMs(m.ends_at, nowMs);
    const targetMs = startMs !== null && startMs > nowMs ? startMs : endMs !== null && endMs > nowMs ? endMs : null;
    if (targetMs === null) continue;

    const diffMs = targetMs - nowMs;
    const bucket: 's_auto_1h' | 's_auto_12h' | null =
      diffMs > 0 && diffMs <= 65 * 60_000 ? 's_auto_1h'
        : diffMs > 65 * 60_000 && diffMs <= 12 * 3600_000 + 5 * 60_000 ? 's_auto_12h'
          : null;
    if (!bucket) continue;

    const handleLower = m.project_handle.toLowerCase();
    const eligibleUserIds: string[] = [];
    const alreadyRemindedStmt = appDb.prepare(
      `SELECT 1 FROM user_milestone_reminders WHERE user_id = ? AND milestone_id = ? AND bucket = ? LIMIT 1`,
    );
    for (const u of proUsers) {
      // V3 Section 5 Hard Gate: check explicit tracking & stop_ddl_reminders BEFORE burning dedup slot!
      const trackGate = isExplicitlyTrackedByUserForPush(appDb, intelDb, u.id, handleLower);
      if (!trackGate.allowed || trackGate.stopDdlReminders) continue;
      if (alreadyRemindedStmt.get(u.id, m.id, bucket)) continue;
      eligibleUserIds.push(u.id);
    }
    if (eligibleUserIds.length === 0) continue;

    const tag = formatCleanCardTitleTag(m.chain_label, m.grade);
    const bjLabel = m.time_label_zh ? normalizeTimezonesToUtc8(m.time_label_zh) : formatIsoToUtc8Label(m.starts_at || m.ends_at);
    const leadZh = bucket === 's_auto_1h' ? '1小时前自动提醒' : '12小时前自动提醒';
    const leadEn = bucket === 's_auto_1h' ? '1h S-Grade Auto Remind' : '12h S-Grade Auto Remind';
    const deliveryRes = enqueueDeliveryEvent(appDb, {
      dedupKey: `s_auto_milestone:${m.id}:${bucket}`, eventType: 'milestone_alarm', projectHandle: m.project_handle,
      titleZh: `⭐ S级${leadZh} · @${m.project_handle}${tag ? `（${tag}）` : ''}「${m.stage_name_zh}」`,
      titleEn: `⭐ ${leadEn} · @${m.project_handle} (${m.stage_name_en || m.stage_name_zh})`,
      summaryZh: `节点：${normalizeTimezonesToUtc8(m.stage_name_zh)}（${bjLabel || '待定'}）${m.one_liner_zh ? `\n项目定位：${normalizeTimezonesToUtc8(m.one_liner_zh)}` : ''}`,
      summaryEn: `Stage: ${m.stage_name_en || m.stage_name_zh} (${m.time_label_en || m.starts_at || m.ends_at || ''})`,
      actionUrl: m.entry_url || m.website_url || `https://x.com/${m.project_handle}`, projectGrade: 'S', bucket, targetUserIds: eligibleUserIds, nowMs,
    });
    if (deliveryRes.enqueued > 0) {
      for (const uid of eligibleUserIds) insertRem.run(uid, m.id, handleLower, bucket, nowIso);
      enqueuedCount += deliveryRes.enqueued;
    }
  }

  return { checked_users: proUsers.length, checked_milestones: milestones.length, enqueued_count: enqueuedCount };
}

const MAX_MARK_SEEN_BATCH = 200;

export const projectsWave21Routes: RouteDef[] = [
  {
    method: 'POST',
    pattern: '/api/v1/projects/mark-seen',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ handles?: unknown }>(ctx.req);
      if (!Array.isArray(body.handles)) {
        throw new HttpError(400, 'INVALID_HANDLES', 'handles must be an array of project handles');
      }
      const handles = Array.from(
        new Set(
          body.handles
            .slice(0, 1000)
            .map((h) => extractHandleString(h))
            .filter((h): h is string => Boolean(h)),
        ),
      ).slice(0, MAX_MARK_SEEN_BATCH);
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const updated = repo.markReadBatch(ctx.auth.activeUserId!, handles, nowIso);
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, 'detail:');
      invalidateDbReadCache(ctx.deps.intelDb, 'calendar:');
      return { data: { success: true, updated, seen_at: nowIso, handles } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/seen',
    access: 'authenticated',
    handler: (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const repo = new UserProjectStateRepository(ctx.deps.appDb);
      const updated = repo.markViewed(ctx.auth.activeUserId!, handle, nowIso);
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);
      return {
        data: {
          success: true,
          handle,
          seen_at: updated.lastViewedAt || nowIso,
          is_seen: true,
          user_state: projectUserStateDto(updated),
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/projects/:handle/refresh-pulse',
    access: 'authenticated',
    handler: async (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const nowMs = ctx.deps.nowFn();
      const hasCustomFetch = Boolean(ctx.deps.fetchFn && ctx.deps.fetchFn !== globalThis.fetch);
      const xFetcher = hasCustomFetch
        ? new XFetcher({ fxBase: ctx.deps.env.FX_API_BASE || undefined, twitterApiIoKey: '', minGapMs: 0, fetchFn: ctx.deps.fetchFn, nowFn: ctx.deps.nowFn })
        : undefined;
      const res = await refreshSingleProjectLivePulse(ctx.deps.intelDb, handle, { nowMs, xFetcher });
      if (res.error === 'PROJECT_NOT_FOUND') throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${handle}`);
      if (res.refreshed) {
        reviveArchivedByFollowerSurgeOnce(ctx.deps.intelDb, nowMs, [handle]);
        invalidateDbReadCache(ctx.deps.intelDb, `detail:${handle.toLowerCase()}:`);
        invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
        invalidateDbReadCache(ctx.deps.intelDb, 'calendar:');
      }

      const isOwner = Boolean(ctx.auth.is_owner || ctx.adminActor || verifyStrictAdminAccess(ctx.req, { authCtx: ctx.auth, env: ctx.deps.env }).ok);
      const detailRes = getProjectDetailProjected(ctx.deps.appDb, ctx.deps.intelDb, handle, {
        lang: ctx.auth.lang, isPro: ctx.auth.is_pro || isOwner, isOwner,
        userId: ctx.auth.activeUserId, nowMs, env: ctx.deps.env,
      });
      return {
        data: {
          refreshed: res.refreshed,
          cooldown_remaining_sec: res.cooldownRemainingSec ?? 0,
          followers_now: res.followers ?? null,
          followers_24h_delta: res.followers24hDelta ?? null,
          followers_24h_pct: res.followers24hPct ?? null,
          sybil_status: res.sybil?.sybilStatus ?? null,
          sybil_confidence: res.sybil?.sybilConfidence ?? null,
          sybil_reason_zh: res.sybil?.sybilReasonZh ?? '',
          bio_changed: Boolean(res.bioDiff?.recorded),
          error: res.error || '',
          detail: detailRes && !detailRes.locked ? detailRes.detail : null,
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/projects/:handle/share-preview',
    access: 'public',
    handler: (ctx) => {
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid project handle');
      const row = ctx.deps.intelDb.prepare(`SELECT * FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1`).get(handle) as unknown as ProjectRow | undefined;
      if (!row) throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project not found: ${handle}`);

      const nowMs = ctx.deps.nowFn();
      const paywall = evaluateProjectPaywall(
        {
          first_seen_at: row.first_seen_at, created_at: row.created_at, grade: row.grade,
          pool_tier: row.pool_tier, followers: row.current_followers, first_seen_followers: row.first_seen_followers,
        },
        { isPro: ctx.auth.is_pro || ctx.auth.is_owner, nowMs },
      );
      const endorsements = loadLiveEndorsementsByHandles(ctx.deps.intelDb, [row]).get(row.handle.toLowerCase())
        ?? sanitizeEndorsementsSummary(row.endorsement_summary_json);
      const chainInfo = normalizeCanonicalChain(row.chain_slug, row.chain_label);
      const sectorSlug = classifyProjectSector({
        handle: row.handle, display_name: row.display_name, website_url: row.website_url,
        sector_narrative: row.sector_narrative, mechanism_type: row.mechanism_type,
        sub_narrative: row.sub_narrative, one_liner_zh: row.one_liner_zh, one_liner_en: row.one_liner_en,
      });
      const sectorMeta = SECTOR_META_MAP.get(sectorSlug) ?? { label_zh: '其他赛道', label_en: 'Other' };
      const rawTeaser = sanitizeUserFacingText(row.one_liner_zh || row.one_liner_en || '', { lang: 'zh' });
      const teaser = paywall.locked ? `${rawTeaser.slice(0, 48)}${rawTeaser.length > 48 ? '…' : ''}` : rawTeaser.slice(0, 120);

      return {
        data: {
          handle: row.handle,
          display_name: row.display_name || row.handle,
          avatar_url: row.avatar_url || '',
          grade: row.grade,
          chain: chainInfo?.slug || row.chain_slug,
          chain_label: chainInfo?.name || row.chain_label || row.chain_slug,
          sector_slug: sectorSlug,
          sector_label_zh: sectorMeta.label_zh,
          sector_label_en: sectorMeta.label_en,
          followers_first_seen: Number(row.first_seen_followers ?? 0),
          followers_now: Number(row.current_followers ?? row.first_seen_followers ?? 0),
          smart_endorser_count: endorsements.total,
          institutional_count: endorsements.institutional_count,
          locked_for_guest: paywall.locked,
          one_liner_teaser_zh: teaser,
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/calendar/s-auto-remind',
    access: 'authenticated',
    handler: (ctx) => {
      if (!hasUserAutoRemindColumn(ctx.deps.appDb)) {
        return { data: { enabled: false, is_pro: Boolean(ctx.auth.is_pro || ctx.auth.is_owner) } };
      }
      const row = ctx.deps.appDb.prepare(`SELECT auto_remind_s_milestones FROM users WHERE id = ? LIMIT 1`).get(ctx.auth.activeUserId!) as { auto_remind_s_milestones?: number } | undefined;
      return {
        data: {
          enabled: Number(row?.auto_remind_s_milestones || 0) === 1,
          is_pro: Boolean(ctx.auth.is_pro || ctx.auth.is_owner),
        },
      };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/calendar/s-auto-remind',
    access: 'authenticated',
    handler: async (ctx) => {
      const body = await readJsonBody<{ enabled?: boolean }>(ctx.req);
      const nextEnabled = Boolean(body.enabled);
      if (nextEnabled && !ctx.auth.is_pro && !ctx.auth.is_owner) {
        throw new HttpError(403, 'PLAN_UPGRADE_REQUIRED', 'Auto-reminding S-grade milestones requires Pro membership');
      }
      if (!hasUserAutoRemindColumn(ctx.deps.appDb)) {
        throw new HttpError(500, 'SCHEMA_NOT_READY', 'auto_remind_s_milestones column missing');
      }
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      ctx.deps.appDb.prepare(`UPDATE users SET auto_remind_s_milestones = ?, updated_at = ? WHERE id = ?`)
        .run(nextEnabled ? 1 : 0, nowIso, ctx.auth.activeUserId!);
      return { data: { enabled: nextEnabled, updated: true } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/tracking/mark-all-read',
    access: 'authenticated',
    handler: (ctx) => {
      const uid = ctx.auth.activeUserId!;
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      let updatedCount = 0;
      try {
        const cols = new Set(
          (ctx.deps.appDb.prepare(`PRAGMA table_info(user_project_states)`).all() as Array<{ name?: string }>)
            .map((c) => String(c.name || '').toLowerCase()),
        );
        const setParts = ['is_read = 1', 'updated_at = ?'];
        const params: string[] = [nowIso];
        if (cols.has('last_viewed_at')) { setParts.push('last_viewed_at = ?'); params.push(nowIso); }
        params.push(uid);
        const info = ctx.deps.appDb.prepare(
          `UPDATE user_project_states SET ${setParts.join(', ')} WHERE user_id = ? AND work_state IN ('tracking', 'participated', 'claimable', 'claimed')`,
        ).run(...params);
        updatedCount = Number(info.changes || 0);
      } catch { /* minimal schema */ }
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, 'detail:');
      invalidateDbReadCache(ctx.deps.intelDb, 'calendar:');
      return { data: { ok: true, updated_count: updatedCount, marked_at: nowIso } };
    },
  },
];
