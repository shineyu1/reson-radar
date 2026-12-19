/**
 * Owner Glass-Box Admin Smart Accounts Routes (`admin-smart-accounts.ts`, <210 lines).
 * Strictly `access: 'admin'` (Owner session or X-Admin-Token only):
 *  - GET   /api/v1/admin/smart-accounts
 *  - POST  /api/v1/admin/smart-accounts
 *  - POST  /api/v1/admin/smart-accounts/batch
 *  - PATCH /api/v1/admin/smart-accounts/:handle
 */

import { HARD_INFRA_HANDLES, PINNED_SEED_HANDLES, extractHandleString, isDisabledSmartAccountHandle, normalizeSignalRole } from '@reson/core';
import { computeScoutPowerScore, mapRoleAxisToLegacyEntityType, normalizeRoleAxis } from '@reson/tools';
import { ensureSmartAccountFiveAxisColumns } from '../agent-loop/pod1-scout-profile-sync.js';
import { addManualSmartAccount, ensurePod1SmartAccountSchema } from '../agent-loop/smart-money-lifecycle.js';
import { normalizeRadarTier } from '../agent-loop/radar-tier-allocator.js';
import { parseJsonStrArr, queryAdminSmartAccounts } from '../domain/admin-smart-accounts-query.js';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteDef } from '../types.js';

const VALID_STATUSES = new Set(['active', 'probation', 'paused', 'rejected']);
const VALID_SIGNAL_ROLES = new Set(['trusted_hunter', 'catchup_scout', 'vc_institution', 'standard']);
const X_URL_OR_HANDLE_RE = /(?:https?:\/\/(?:www\.)?(?:x\.com|twitter\.com)\/|@)?([a-zA-Z0-9_]{2,28})/g;
const X_SKIP_SEGS = new Set(['i', 'intent', 'share', 'search', 'home', 'explore', 'status', 'x', 'twitter', 'https', 'http', 'www', 'com']);

function normalizeTagArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return Array.from(new Set(raw.map((x) => String(x || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '')).filter(Boolean))).slice(0, 6);
}

function extractHandleFromRawInput(raw: string): string {
  const s = String(raw || '').trim();
  const urlM = s.match(/(?:x\.com|twitter\.com)\/([a-zA-Z0-9_]{2,28})(?=$|[/?#\s])/i);
  if (urlM?.[1]) return extractHandleString(urlM[1]) || '';
  return extractHandleString(s) || '';
}

function extractBatchHandles(rawText?: string, explicitHandles?: unknown): string[] {
  const out = new Set<string>();
  if (Array.isArray(explicitHandles)) {
    for (const item of explicitHandles) {
      const h = extractHandleFromRawInput(String(item || ''));
      if (h && !X_SKIP_SEGS.has(h)) out.add(h);
    }
  }
  const tokens = String(rawText || '').split(/[\s,;\n\r|]+/).filter(Boolean);
  for (const tok of tokens) {
    const h = extractHandleFromRawInput(tok);
    if (h && !X_SKIP_SEGS.has(h)) { out.add(h); continue; }
    for (const m of tok.matchAll(X_URL_OR_HANDLE_RE)) {
      const c = extractHandleString(m[1]);
      if (c && !X_SKIP_SEGS.has(c)) out.add(c);
    }
  }
  return Array.from(out).slice(0, 100);
}

export const adminSmartAccountRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/admin/smart-accounts',
    access: 'admin',
    handler: (ctx) => {
      ensurePod1SmartAccountSchema(ctx.deps.intelDb);
      return { data: queryAdminSmartAccounts(ctx.deps.intelDb, ctx.url.searchParams, ctx.deps.nowFn()) };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/smart-accounts',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        handle?: string; tier?: string; entity_type?: string; display_name?: string; note?: string;
        pinned_immune?: boolean; status?: 'active' | 'probation';
        role_axis?: string; chain_tags?: string[]; play_tags?: string[]; social_circle?: string;
      }>(ctx.req);
      const handle = extractHandleFromRawInput(String(body.handle || ''));
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Valid X handle or URL is required');
      try {
        const res = addManualSmartAccount(
          ctx.deps.intelDb,
          {
            handle, tier: body.tier, entity_type: body.entity_type, display_name: body.display_name,
            note: body.note, pinned_immune: Boolean(body.pinned_immune), status: body.status,
            role_axis: body.role_axis, chain_tags: normalizeTagArray(body.chain_tags),
            play_tags: normalizeTagArray(body.play_tags), social_circle: body.social_circle,
          },
          new Date(ctx.deps.nowFn()).toISOString(),
        );
        invalidateDbReadCache(ctx.deps.intelDb, 'admin_sa_');
        return { status: res.created ? 201 : 200, data: res };
      } catch (err) {
        throw new HttpError(400, 'INVALID_SMART_ACCOUNT', err instanceof Error ? err.message : String(err));
      }
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/admin/smart-accounts/batch',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        raw_text?: string; handles?: string[]; role_axis?: string; social_circle?: string;
        chain_tags?: string[]; play_tags?: string[]; status?: 'active' | 'probation'; note?: string;
      }>(ctx.req);
      const handles = extractBatchHandles(body.raw_text, body.handles);
      if (handles.length === 0) throw new HttpError(400, 'NO_VALID_HANDLES', 'Provide at least one valid @handle or x.com URL');
      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      const items: Array<ReturnType<typeof addManualSmartAccount>> = [];
      const skipped: string[] = [];
      let createdCount = 0;
      let updatedCount = 0;
      for (const h of handles) {
        if (HARD_INFRA_HANDLES.has(h) || isDisabledSmartAccountHandle(h)) { skipped.push(h); continue; }
        try {
          const res = addManualSmartAccount(ctx.deps.intelDb, {
            handle: h, status: body.status === 'probation' ? 'probation' : 'active',
            role_axis: body.role_axis, social_circle: body.social_circle,
            chain_tags: normalizeTagArray(body.chain_tags), play_tags: normalizeTagArray(body.play_tags),
            note: body.note,
          }, nowIso);
          items.push(res);
          if (res.created) createdCount += 1; else updatedCount += 1;
        } catch { skipped.push(h); }
      }
      invalidateDbReadCache(ctx.deps.intelDb, 'admin_sa_');
      return { status: createdCount > 0 ? 201 : 200, data: { created_count: createdCount, updated_count: updatedCount, skipped_count: skipped.length, items, skipped } };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/admin/smart-accounts/:handle',
    access: 'admin',
    handler: async (ctx) => {
      ensureSmartAccountFiveAxisColumns(ctx.deps.intelDb);
      const handle = extractHandleString(ctx.params.handle);
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Invalid smart account handle');
      const existing = ctx.deps.intelDb
        .prepare(`SELECT * FROM smart_accounts WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as Record<string, unknown> | undefined;
      if (!existing) throw new HttpError(404, 'SMART_ACCOUNT_NOT_FOUND', `Smart account not found: ${handle}`);

      const body = await readJsonBody<{
        status?: string; pinned_immune?: boolean; role_axis?: string; radar_tier?: string;
        signal_role?: string; trusted_qualified_at?: string | null; is_low_follower_early_finder?: boolean | number;
        chain_tags?: string[]; play_tags?: string[]; social_circle?: string; note?: string;
      }>(ctx.req);

      const nextSignalRoleRaw = body.signal_role !== undefined ? String(body.signal_role).trim().toLowerCase() : String(existing.signal_role || 'standard');
      if (body.signal_role !== undefined && !VALID_SIGNAL_ROLES.has(nextSignalRoleRaw)) {
        throw new HttpError(400, 'INVALID_SIGNAL_ROLE', `Unsupported signal_role: ${body.signal_role}`);
      }
      const nextSignalRole = normalizeSignalRole(nextSignalRoleRaw);
      const nowIsoPre = new Date(ctx.deps.nowFn()).toISOString();
      const nextTrustedQualAt =
        body.trusted_qualified_at !== undefined
          ? (body.trusted_qualified_at ? String(body.trusted_qualified_at).trim() : null)
          : nextSignalRole === 'trusted_hunter'
            ? (String(existing.trusted_qualified_at || '').trim() || nowIsoPre)
            : (existing.trusted_qualified_at ? String(existing.trusted_qualified_at) : null);
      const nextLowFinder =
        body.is_low_follower_early_finder !== undefined
          ? (body.is_low_follower_early_finder === true || Number(body.is_low_follower_early_finder) === 1 ? 1 : 0)
          : Number(existing.is_low_follower_early_finder || 0);

      const parsedRadarTier = body.radar_tier !== undefined ? normalizeRadarTier(body.radar_tier) : null;
      if (body.radar_tier !== undefined && !parsedRadarTier) {
        throw new HttpError(400, 'INVALID_RADAR_TIER', `Unsupported radar_tier: ${body.radar_tier}`);
      }
      const nextRadarTier = parsedRadarTier ?? (String(existing.radar_tier || '') || 'vault_only');
      const nextRadarManual = parsedRadarTier !== null ? 1 : Number(existing.radar_manual_override || 0);

      const nextStatus = body.status !== undefined ? String(body.status).trim().toLowerCase() : String(existing.status || 'active');
      if (!VALID_STATUSES.has(nextStatus)) throw new HttpError(400, 'INVALID_STATUS', `Unsupported status: ${nextStatus}`);
      const nextPinned = body.pinned_immune !== undefined
        ? (body.pinned_immune ? 1 : 0)
        : Number(existing.pinned_immune || 0);
      const parsedRole = body.role_axis !== undefined ? normalizeRoleAxis(body.role_axis) : null;
      if (body.role_axis !== undefined && !parsedRole) throw new HttpError(400, 'INVALID_ROLE_AXIS', `Unsupported role_axis: ${body.role_axis}`);

      const nextRoleAxis = parsedRole ?? (String(existing.role_axis || '') || 'roaming_hunter');
      const nextEntityType = parsedRole ? mapRoleAxisToLegacyEntityType(parsedRole) : String(existing.entity_type || 'community_hunter');
      const nextChains = body.chain_tags !== undefined ? JSON.stringify(normalizeTagArray(body.chain_tags)) : String(existing.chain_tags_json || '[]');
      const nextPlays = body.play_tags !== undefined ? JSON.stringify(normalizeTagArray(body.play_tags)) : String(existing.play_tags_json || '[]');
      const nextCircle = body.social_circle !== undefined ? String(body.social_circle).trim().toLowerCase().slice(0, 32) : String(existing.social_circle || '');
      const nextNote = body.note !== undefined ? String(body.note).trim().slice(0, 240) : String(existing.background_note || '');
      const touchedFiveAxis = Boolean(body.role_axis !== undefined || body.chain_tags !== undefined || body.play_tags !== undefined || body.social_circle !== undefined);
      const nextOwnerCustom = touchedFiveAxis ? 1 : Number(existing.owner_customized || 0);

      const css = ctx.deps.intelDb
        .prepare(`SELECT early_hits, sample_count, wilson_lower_95, noise_ratio, avg_lead_hours FROM compounding_source_scores WHERE LOWER(handle) = LOWER(?) LIMIT 1`)
        .get(handle) as { early_hits?: number; sample_count?: number; wilson_lower_95?: number; noise_ratio?: number; avg_lead_hours?: number } | undefined;
      const newPower = computeScoutPowerScore({
        handle, roleAxis: nextRoleAxis, entityType: nextEntityType,
        pinnedImmune: nextPinned === 1 || PINNED_SEED_HANDLES.has(handle),
        earlyHits: css?.early_hits ?? Number(existing.hit_count || 0),
        sampleCount: css?.sample_count ?? Number(existing.total_followed || 0),
        wilsonLower95: css?.wilson_lower_95 ?? 0, noiseRatio: css?.noise_ratio ?? 0,
        deltaHitCount: Number(existing.delta_hit_count || 0), avgLeadHours: css?.avg_lead_hours ?? 0,
        followingCount: Number(existing.following_count || 0),
      }).score;

      const nowIso = new Date(ctx.deps.nowFn()).toISOString();
      ctx.deps.intelDb
        .prepare(
          `UPDATE smart_accounts
           SET status = ?, pinned_immune = ?, entity_type = ?, role_axis = ?,
               chain_tags_json = ?, play_tags_json = ?, social_circle = ?,
               background_note = ?, owner_customized = ?, scout_power_score = ?, weight = ?,
               radar_tier = ?, radar_manual_override = ?,
               signal_role = ?, trusted_qualified_at = ?, is_low_follower_early_finder = ?,
               updated_at = ?
           WHERE LOWER(handle) = LOWER(?)`,
        )
        .run(
          nextStatus, nextPinned, nextEntityType, nextRoleAxis, nextChains, nextPlays, nextCircle,
          nextNote, nextOwnerCustom, newPower, newPower, nextRadarTier, nextRadarManual,
          nextSignalRole, nextTrustedQualAt, nextLowFinder, nowIso, handle,
        );

      invalidateDbReadCache(ctx.deps.intelDb, 'admin_sa_');
      return {
        data: {
          handle, status: nextStatus, pinned_immune: nextPinned === 1, role_axis: nextRoleAxis,
          radar_tier: nextRadarTier, radar_manual_override: nextRadarManual === 1,
          signal_role: nextSignalRole, trusted_qualified_at: nextTrustedQualAt,
          is_low_follower_early_finder: nextLowFinder === 1,
          chain_tags: parseJsonStrArr(nextChains), play_tags: parseJsonStrArr(nextPlays),
          social_circle: nextCircle, note: nextNote, scout_power_score: newPower,
        },
      };
    },
  },
];
