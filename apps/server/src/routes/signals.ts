/**
 * Signal Pool API Routes (`/api/v1/signals/*`):
 * - `GET /api/v1/signals/pool` — browse all signals across certainty tiers (confirmed / uncertain teaser / routine / security)
 * - `POST /api/v1/signals/pool/:id/promote-push` — Owner/Admin manual selective push from pool to TG/Feishu
 * - `POST /api/v1/signals/pool/:id/dismiss` — Owner/Admin dismiss/archive a signal
 */

import {
  SignalPoolRepository,
  type SignalCertainty,
  type SignalPoolRecord,
  type SignalPoolStatus,
} from '@reson/db';
import { sanitizeUserFacingText } from '@reson/core';
import { isPureNonCryptoNgoEntity } from '@reson/tools';
import { HttpError } from '../middleware/envelope.js';
import { cleanSignalDebugText } from '../domain/copy-hygiene.js';
import { evaluateProjectPaywall, formatFollowersBand } from '../domain/paywall.js';
import { isDirtyResonanceOrSignalHandle } from '../scheduler/v21-queue-purge.js';
import { enqueueDeliveryEvent } from '../delivery/outbox.js';
import {
  buildRichPushContent,
  DEFAULT_PUSH_POLICY,
  evaluateTranslationQuality,
  isEarlyTeaserPipelineEnabled,
  lookupProjectContext,
} from '../signal-pipeline/index.js';
import type { RouteDef } from '../types.js';

const VALID_CERTAINTIES = new Set<string>([
  'all',
  'security_alert',
  'confirmed_actionable',
  'uncertain_teaser',
  'routine_engagement',
  'noise',
]);

const VALID_STATUSES = new Set<string>([
  'all',
  'held_in_pool',
  'pending_retranslate',
  'pushed',
  'suppressed',
  'dismissed',
]);

function certaintyLabel(certainty: SignalCertainty): { zh: string; en: string } {
  switch (certainty) {
    case 'security_alert':
      return { zh: '安全预警', en: 'Security Alert' };
    case 'confirmed_actionable':
      return { zh: '确定动态', en: 'Confirmed Actionable' };
    case 'uncertain_teaser':
      return { zh: '不确定预告', en: 'Uncertain Teaser' };
    case 'routine_engagement':
      return { zh: '日常互动', en: 'Routine Engagement' };
    default:
      return { zh: '已过滤噪音', en: 'Noise' };
  }
}

export const signalRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/signals/pool',
    access: 'public',
    handler: (ctx) => {
      const repo = new SignalPoolRepository(ctx.deps.intelDb);
      const rawCertainty = String(ctx.url.searchParams.get('certainty') || 'all').trim();
      const rawStatus = String(ctx.url.searchParams.get('status') || 'all').trim();
      const handle = String(ctx.url.searchParams.get('handle') || '').trim().replace(/^@+/, '').toLowerCase();
      const limit = Math.max(1, Math.min(120, Number(ctx.url.searchParams.get('limit') || 60)));

      const certainty = (VALID_CERTAINTIES.has(rawCertainty) ? rawCertainty : 'all') as SignalCertainty | 'all';
      const poolStatus = (VALID_STATUSES.has(rawStatus) ? rawStatus : 'all') as SignalPoolStatus | 'all';

      // Guest / Free tier: restrict to 10 most recent rows AND strip 48h Pro-locked projects!
      const isUnlockedUser = ctx.auth.is_pro || ctx.auth.is_owner;
      const nowMs = ctx.deps.nowFn();
      const effectiveLimit = isUnlockedUser ? limit : Math.min(10, limit);
      const earlyTeaserEnabled = isEarlyTeaserPipelineEnabled(ctx.deps.env);
      const explicitTeasers =
        rawCertainty === 'uncertain_teaser' || ctx.url.searchParams.get('include_teasers') === '1';
      const hideTeasers = !earlyTeaserEnabled && !explicitTeasers && certainty === 'all' && poolStatus !== 'pushed';

      let rows: SignalPoolRecord[];
      if (hideTeasers) {
        const where: string[] = [`certainty NOT IN ('noise', 'uncertain_teaser')`];
        const params: Array<string | number> = [];
        if (poolStatus !== 'all') {
          where.push(`pool_status = ?`);
          params.push(poolStatus);
        } else {
          where.push(`pool_status != 'dismissed'`);
        }
        if (handle) {
          where.push(`LOWER(project_handle) = LOWER(?)`);
          params.push(handle);
        }
        rows = ctx.deps.intelDb
          .prepare(
            `SELECT * FROM signal_pool
             WHERE ${where.join(' AND ')}
             ORDER BY event_occurred_at DESC, created_at DESC
             LIMIT ?`
          )
          .all(...params, Math.min(200, effectiveLimit * 2)) as unknown as SignalPoolRecord[];
      } else {
        rows = repo
          .list({
            certainty,
            poolStatus,
            projectHandle: handle || undefined,
            includeNoise: rawCertainty === 'noise',
            limit: Math.min(200, effectiveLimit * 2),
          })
          .filter((r) => poolStatus !== 'all' || r.pool_status !== 'dismissed');
      }

      const paywallStmt = ctx.deps.intelDb.prepare(`
        SELECT first_seen_at, created_at, grade, pool_tier, first_seen_followers, current_followers
        FROM projects WHERE LOWER(handle) = LOWER(?) LIMIT 1
      `);
      type PaywallProjectRow = {
        first_seen_at?: string;
        created_at?: string;
        grade?: string;
        pool_tier?: string;
        first_seen_followers?: number | null;
        current_followers?: number | null;
      };
      const paywallCache = new Map<string, PaywallProjectRow | null>();

      const rawCounts = repo.getCounts(handle || undefined);
      const counts = earlyTeaserEnabled
        ? rawCounts
        : {
            ...rawCounts,
            total: Math.max(0, rawCounts.total - rawCounts.uncertain_teaser),
          };
      // V2.1 strict one-way funnel gate: exclude dirty non-crypto/NGO handles, dropped/archived/wild/unvetted targets,
      // and untranslated English observation_patrol routine_engagement noise from the global pool feed.
      const gatedRows = rows.filter((r) => {
        if (r.certainty === 'security_alert') return true;
        if (
          !handle &&
          rawCertainty === 'all' &&
          r.source_type === 'observation_patrol' &&
          r.certainty === 'routine_engagement' &&
          (r.translation_quality !== 'verified_zh' ||
            evaluateTranslationQuality(r.title_zh, r.summary_zh, r.raw_text, false) !== 'verified_zh')
        ) {
          return false;
        }
        const proj = lookupProjectContext(ctx.deps.intelDb, r.project_handle);
        if (
          isPureNonCryptoNgoEntity({
            handle: r.project_handle,
            displayName: proj?.displayName,
            oneLinerZh: proj?.oneLinerZh,
            oneLinerEn: proj?.oneLinerEn,
            websiteUrl: proj?.websiteUrl,
            chainLabel: proj?.chainLabel,
          }).isPureNgo
        ) {
          return false;
        }
        const dirtyCorpus = `${proj?.displayName || ''} ${proj?.oneLinerZh || ''} ${proj?.websiteUrl || ''} ${r.title_zh} ${r.raw_text}`;
        if (isDirtyResonanceOrSignalHandle(r.project_handle, dirtyCorpus)) return false;
        if (!proj) return true;
        const pt = String(proj.poolTier || '').toLowerCase();
        const g = String(proj.grade || '').toUpperCase();
        if (pt === 'dropped' || pt === 'archived' || pt === 'wild' || g === 'REJECT' || g === 'PENDING') return false;
        return true;
      }).slice(0, effectiveLimit);
      const items = gatedRows.map((r, idx) => {
        const proj = lookupProjectContext(ctx.deps.intelDb, r.project_handle);
        const label = certaintyLabel(r.certainty);

        // Security alerts are NEVER paywalled; non-security signals on 48h locked projects are physically stripped for Free/guest!
        if (!isUnlockedUser && r.certainty !== 'security_alert') {
          const hKey = r.project_handle.toLowerCase();
          let pRow = paywallCache.get(hKey);
          if (pRow === undefined) {
            pRow = (paywallStmt.get(r.project_handle) as PaywallProjectRow | undefined) ?? null;
            paywallCache.set(hKey, pRow);
          }
          const paywall = evaluateProjectPaywall(
            {
              first_seen_at: pRow?.first_seen_at || r.event_occurred_at,
              created_at: pRow?.created_at || r.created_at,
              grade: pRow?.grade ?? proj?.grade,
              pool_tier: pRow?.pool_tier ?? proj?.poolTier,
              first_seen_followers: pRow?.first_seen_followers,
              followers: pRow?.current_followers,
            },
            { isPro: false, nowMs }
          );
          if (paywall.locked) {
            return {
              id: `locked_sig_${idx}`,
              dedup_key: null,
              project_handle: null,
              project_name: '48h Pro 优先窗口',
              project_chain: proj?.chainLabel || '',
              project_grade: pRow?.grade || proj?.grade || '',
              project_one_liner_zh: '',
              source_type: r.source_type,
              source_url: '',
              author_handle: null,
              certainty: r.certainty,
              certainty_label_zh: label.zh,
              certainty_label_en: label.en,
              pool_status: r.pool_status,
              translation_quality: r.translation_quality,
              title_zh: '早期项目信号（48h Pro 优先窗口）',
              title_en: 'Early Project Signal (Pro 48h Window)',
              summary_zh: '48 小时 Pro 优先窗口已保护具体标识与原文，满 48 小时后自动开放 Free 核验。',
              summary_en: 'Protected during the 48h Pro exclusive window. Unlocks automatically for Free verification after 48h.',
              raw_text: '',
              parent_context_text: '',
              push_reason: '',
              action_url: null,
              occurred_at: r.event_occurred_at,
              pushed_at: r.pushed_at || null,
              paywall_locked: true,
              locked_meta: {
                lock_type: 'early_48h_alpha',
                followers_band: formatFollowersBand(pRow?.first_seen_followers ?? pRow?.current_followers),
                available_for_free_at: paywall.available_for_free_at,
              },
            };
          }
        }

        return {
          id: r.id,
          dedup_key: r.dedup_key,
          project_handle: r.project_handle,
          project_name: proj?.displayName || r.project_handle,
          project_chain: proj?.chainLabel || '',
          project_grade: proj?.grade || '',
          project_one_liner_zh: proj?.oneLinerZh || '',
          source_type: r.source_type,
          source_url: r.source_url,
          author_handle: r.author_handle,
          certainty: r.certainty,
          certainty_label_zh: label.zh,
          certainty_label_en: label.en,
          pool_status: r.pool_status,
          translation_quality: r.translation_quality,
          title_zh: sanitizeUserFacingText(cleanSignalDebugText(r.title_zh)),
          title_en: sanitizeUserFacingText(cleanSignalDebugText(r.title_en), { lang: 'en' }),
          summary_zh: sanitizeUserFacingText(cleanSignalDebugText(r.summary_zh)),
          summary_en: sanitizeUserFacingText(cleanSignalDebugText(r.summary_en), { lang: 'en' }),
          raw_text: cleanSignalDebugText(r.raw_text),
          parent_context_text: cleanSignalDebugText(r.parent_context_text),
          push_reason: r.push_reason,
          action_url: r.action_url || r.source_url,
          occurred_at: r.event_occurred_at,
          pushed_at: r.pushed_at || null,
          paywall_locked: false,
        };
      });

      return {
        data: {
          items,
          counts,
          policy: DEFAULT_PUSH_POLICY,
          is_pro: ctx.auth.is_pro || ctx.auth.is_owner,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/signals/pool/:id/promote-push',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const repo = new SignalPoolRepository(ctx.deps.intelDb);
      const row = repo.getById(id);
      if (!row) throw new HttpError(404, 'SIGNAL_NOT_FOUND', 'Signal not found in pool');

      const nowMs = ctx.deps.nowFn();
      const nowIso = new Date(nowMs).toISOString();
      const projCtx = lookupProjectContext(ctx.deps.intelDb, row.project_handle);
      const rich = buildRichPushContent({
        candidate: {
          eventId: row.id,
          dedupKey: row.dedup_key,
          projectHandle: row.project_handle,
          sourceType: 'manual',
          rawText: row.raw_text,
          sourceUrl: row.source_url,
          capturedAt: row.event_occurred_at,
        },
        analyzed: {
          certainty: row.certainty,
          translationQuality: row.translation_quality,
          titleZh: row.title_zh || `@${row.project_handle} 精选信号`,
          titleEn: row.title_en || `@${row.project_handle} Curated Signal`,
          summaryZh: row.summary_zh || row.raw_text.slice(0, 180),
          summaryEn: row.summary_en || row.raw_text.slice(0, 180),
          actionUrl: row.action_url || row.source_url || null,
          isClaimLike: false,
          rawAction: 'push_fast',
          stepsUsed: 1,
        },
        projectCtx: projCtx,
      });

      const enqueueRes = enqueueDeliveryEvent(ctx.deps.appDb, {
        dedupKey: `signal_pool_manual:${row.id}:${Math.floor(nowMs / 60_000)}`,
        eventType: 'fast_alert',
        projectHandle: row.project_handle,
        titleZh: rich.titleZh,
        titleEn: rich.titleEn,
        summaryZh: rich.summaryZh,
        summaryEn: rich.summaryEn,
        actionUrl: row.action_url || row.source_url || `https://x.com/${row.project_handle}`,
        showClaimButton: false,
        nowMs,
      });

      const updated = repo.updateStatus(row.id, {
        poolStatus: enqueueRes.enqueued > 0 ? 'pushed' : 'suppressed',
        pushReason: enqueueRes.enqueued > 0 ? '管理员手动从信号池补推' : `手动补推受冷却限制 (${enqueueRes.reason || 'cooldown'})`,
        pushedAt: enqueueRes.enqueued > 0 ? nowIso : '',
        nowIso,
      });

      return {
        data: {
          signal: updated,
          delivery: enqueueRes,
        },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/signals/pool/:id/dismiss',
    access: 'admin',
    handler: (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const repo = new SignalPoolRepository(ctx.deps.intelDb);
      const row = repo.getById(id);
      if (!row) throw new HttpError(404, 'SIGNAL_NOT_FOUND', 'Signal not found in pool');

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const updated = repo.updateStatus(row.id, {
        poolStatus: 'dismissed',
        pushReason: '管理员已归档忽略',
        nowIso,
      });
      return { data: { signal: updated } };
    },
  },
];
