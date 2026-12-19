/**
 * Admin Lab Switch & Owner Pool Inspector Enriched Routes (`<= 165` lines).
 * Extracted from `admin.ts` to keep every file `<= 400` lines and add Reson V2.1
 * `rejection_category` + `rejection_category_label_zh` classification.
 */

import { getLabEnabledSetting, setLabEnabledSetting } from '../delivery/lab-feature-flag.js';
import { listProjectsWithFilters } from '../domain/project-presenter.js';
import { classifyRejectionCategory } from '../domain/rejection-classifier.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

export const adminPoolRoutes: RouteDef[] = [
  // ── Lab Module Feature Switch (`lab_enabled`, default false) ───────────────
  {
    method: 'GET',
    pattern: '/api/v1/admin/lab-settings',
    access: 'admin',
    handler: (ctx) => ({ data: getLabEnabledSetting(ctx.deps.appDb, ctx.deps.env) }),
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/admin/lab-settings',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{ lab_enabled?: boolean }>(ctx.req);
      const next = setLabEnabledSetting(
        ctx.deps.appDb,
        Boolean(body.lab_enabled),
        new Date(ctx.deps.nowFn()).toISOString(),
      );
      return { data: next };
    },
  },

  // ── Owner Pool Inspector Enriched (Reject/Archive Reasons + 1-Click Rescue) ─
  {
    method: 'GET',
    pattern: '/api/v1/admin/pools/enriched',
    access: 'admin',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const nowMs = ctx.deps.nowFn();
      const rawPool = String(sp.get('pool') || 'observation').trim().toLowerCase();
      const pool = rawPool === 'removed_7d' ? 'removed_7d' : rawPool === 'parked' ? 'parked' : 'observation';
      const base = listProjectsWithFilters(ctx.deps.appDb, ctx.deps.intelDb, {
        tab: pool,
        pool,
        ecosystem: sp.get('ecosystem') || sp.get('chain') || undefined,
        sector: sp.get('sector') || undefined,
        quick_view: sp.get('quick_view') || undefined,
        sort: sp.get('sort') || 'score',
        q: sp.get('q') || undefined,
        limit: Math.min(100, Math.max(1, Number(sp.get('limit') || 40))),
        offset: Math.max(0, Number(sp.get('offset') || 0)),
        lang: ctx.auth.lang,
        isPro: true,
        isOwner: true,
        userId: ctx.auth.activeUserId,
        nowMs,
      });

      const items = Array.isArray(base.items) ? (base.items as Array<Record<string, unknown>>) : [];
      const handles = items.map((it) => String(it.handle || '').toLowerCase()).filter(Boolean);
      const metaByHandle = new Map<
        string,
        {
          one_liner_zh: string;
          risk_note_zh: string;
          memory_summary_zh: string;
          reject_reason: string;
          rejection_category: string;
          rejection_category_label_zh: string;
        }
      >();

      if (handles.length > 0) {
        const placeholders = handles.map(() => '?').join(',');
        const rows = ctx.deps.intelDb
          .prepare(
            `SELECT LOWER(p.handle) AS h, p.one_liner_zh, p.risk_note_zh,
                    COALESCE(p.pool_reason_zh, '') AS pool_reason_zh,
                    COALESCE(p.token_status, '') AS token_status,
                    COALESCE(p.sybil_status, '') AS sybil_status,
                    COALESCE(p.bought_account_score, 0) AS bought_account_score,
                    COALESCE(p.last_tweet_at, '') AS last_tweet_at,
                    COALESCE(m.summary_zh, '') AS memory_summary_zh,
                    COALESCE(m.living_doc_json, '{}') AS living_doc_json
             FROM projects p
             LEFT JOIN project_memory m ON LOWER(m.project_handle) = LOWER(p.handle)
             WHERE LOWER(p.handle) IN (${placeholders})`,
          )
          .all(...handles) as Array<{
            h: string;
            one_liner_zh?: string;
            risk_note_zh?: string;
            pool_reason_zh?: string;
            token_status?: string;
            sybil_status?: string;
            bought_account_score?: number;
            last_tweet_at?: string;
            memory_summary_zh?: string;
            living_doc_json?: string;
          }>;

        for (const r of rows) {
          let docReason = '';
          try {
            const doc = JSON.parse(String(r.living_doc_json || '{}')) as Record<string, unknown>;
            docReason = String(doc.reject_reason || doc.gate_reason || doc.archive_reason || '').trim();
          } catch {
            /* ignore malformed JSON */
          }
          const poolReasonZh = String(r.pool_reason_zh || '').trim();
          const oneLinerZh = String(r.one_liner_zh || '').trim();
          const riskNoteZh = String(r.risk_note_zh || '').trim();
          const memZh = String(r.memory_summary_zh || '').trim();
          const rejectReason = poolReasonZh || docReason || riskNoteZh || memZh || oneLinerZh;
          const classified = classifyRejectionCategory({
            poolReasonZh,
            rejectReason: docReason,
            riskNoteZh,
            memorySummaryZh: memZh,
            oneLinerZh,
            tokenStatus: r.token_status,
            sybilStatus: r.sybil_status,
            boughtAccountScore: r.bought_account_score,
            lastTweetAt: r.last_tweet_at,
            nowMs,
          });
          metaByHandle.set(r.h, {
            one_liner_zh: oneLinerZh,
            risk_note_zh: riskNoteZh,
            memory_summary_zh: memZh,
            reject_reason: rejectReason,
            rejection_category: classified.rejection_category,
            rejection_category_label_zh: classified.rejection_category_label_zh,
          });
        }
      }

      const enrichedItems = items.map((it) => {
        const h = String(it.handle || '').toLowerCase();
        const meta = metaByHandle.get(h);
        if (!meta) return it;
        return {
          ...it,
          one_liner_zh: String(meta.one_liner_zh || it.one_liner_zh || ''),
          memory_summary_zh: meta.memory_summary_zh,
          reject_reason: meta.reject_reason,
          rejection_category: meta.rejection_category,
          rejection_category_label_zh: meta.rejection_category_label_zh,
        };
      });

      return { data: { ...base, items: enrichedItems } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/pools/:handle/rescue',
    access: 'admin',
    handler: (ctx) => {
      const handle = String(ctx.params.handle || '').replace(/^@+/, '').trim();
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Handle is required');
      const existing = ctx.deps.intelDb
        .prepare(`SELECT handle, pool_tier, grade FROM projects WHERE LOWER(handle) = LOWER(?)`)
        .get(handle) as { handle?: string; pool_tier?: string; grade?: string } | undefined;
      if (!existing?.handle) {
        throw new HttpError(404, 'PROJECT_NOT_FOUND', `Project @${handle} not found`);
      }
      const curGrade = String(existing.grade || 'A').toUpperCase();
      const nextGrade = curGrade === 'S' || curGrade === 'A' ? curGrade : 'A';
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      try {
        ctx.deps.intelDb
          .prepare(
            `UPDATE projects
             SET pool_tier = 'featured', grade = ?, updated_at = ?,
                 featured_at = CASE WHEN pool_tier = 'featured' AND COALESCE(featured_at, '') != '' THEN featured_at ELSE ? END
             WHERE handle = ?`,
          )
          .run(nextGrade, nowIso, nowIso, existing.handle);
      } catch {
        // Legacy/minimal schema without `featured_at` column.
        ctx.deps.intelDb
          .prepare(`UPDATE projects SET pool_tier = 'featured', grade = ?, updated_at = ? WHERE handle = ?`)
          .run(nextGrade, nowIso, existing.handle);
      }
      return {
        data: {
          rescued: true,
          handle: existing.handle,
          previous_pool_tier: existing.pool_tier || '',
          pool_tier: 'featured',
          grade: nextGrade,
        },
      };
    },
  },
];
