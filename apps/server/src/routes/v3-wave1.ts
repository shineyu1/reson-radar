/**
 * Reson V3 Wave 1 — Campaigns, Audit Ledger, Collection Gaps & Hunter Simulation Routes (`<= 170` lines).
 * Provides stable API contracts for Wave 2 Frontend without touching `apps/web/**`.
 */

import type { CampaignKind, CampaignStatus } from '@reson/core';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import {
  listProjectCampaigns,
  transitionCampaignStatus,
  upsertProjectCampaign,
} from '../domain/project-campaigns.js';
import {
  getProjectAuditSummary,
  listSourceCollectionGaps,
  simulateHunterPauseCandidates,
} from '../domain/v3-audit-ledger.js';
import { invalidateLandingShowcaseCache } from '../domain/landing-showcase-cache.js';
import { invalidateDbReadCache } from '../domain/read-cache.js';
import type { RouteDef } from '../types.js';

export const v3Wave1Routes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/campaigns',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const items = listProjectCampaigns(ctx.deps.intelDb, {
        projectHandle: sp.get('project_handle') || undefined,
        kind: sp.get('kind') || undefined,
        status: sp.get('status') || undefined,
        hasFundingOnly: sp.get('has_funding') === '1' || sp.get('has_funding') === 'true',
        featuredOnly: sp.get('featured_only') === '1' || sp.get('featured_only') === 'true',
        calendarOnly: sp.get('calendar_only') === '1' || sp.get('calendar_only') === 'true',
        includeHistory: sp.get('include_history') === '1' || sp.get('include_history') === 'true',
        limit: Number(sp.get('limit') || 50),
        nowMs: ctx.deps.nowFn(),
      });
      return { data: { items, total: items.length } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/campaigns',
    access: 'admin',
    handler: async (ctx) => {
      const body = await readJsonBody<{
        id?: string;
        project_handle?: string;
        campaign_kind?: CampaignKind;
        title_zh?: string;
        status?: CampaignStatus;
        starts_at?: string | null;
        ends_at?: string | null;
        time_display_zh?: string | null;
        quota_text_zh?: string | null;
        entry_url?: string | null;
        eligibility_zh?: string | null;
        settlement_rule_zh?: string | null;
        is_new_user_completable?: boolean;
        is_points_only_unclear_utility?: boolean;
        has_funding_badge?: boolean;
        original_source_url?: string | null;
        source_type?: string | null;
        event_occurred_at?: string | null;
      }>(ctx.req);
      if (!body.project_handle || !body.title_zh) {
        throw new HttpError(400, 'INVALID_CAMPAIGN', 'project_handle and title_zh are required');
      }
      const res = upsertProjectCampaign(ctx.deps.intelDb, {
        id: body.id,
        projectHandle: body.project_handle,
        campaignKind: body.campaign_kind ?? 'other',
        titleZh: body.title_zh,
        status: body.status ?? 'upcoming',
        startsAt: body.starts_at,
        endsAt: body.ends_at,
        timeDisplayZh: body.time_display_zh,
        quotaTextZh: body.quota_text_zh,
        entryUrl: body.entry_url,
        eligibilityZh: body.eligibility_zh,
        settlementRuleZh: body.settlement_rule_zh,
        isNewUserCompletable: body.is_new_user_completable,
        isPointsOnlyUnclearUtility: body.is_points_only_unclear_utility,
        hasFundingBadge: body.has_funding_badge,
        originalSourceUrl: body.original_source_url,
        sourceType: body.source_type,
        eventOccurredAt: body.event_occurred_at,
        nowMs: ctx.deps.nowFn(),
      });
      invalidateDbReadCache(ctx.deps.intelDb, 'calendar:');
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${String(body.project_handle).trim().replace(/^@+/, '').toLowerCase()}:`);
      invalidateLandingShowcaseCache(ctx.deps.intelDb);
      return { data: res };
    },
  },
  {
    method: 'PATCH',
    pattern: '/api/v1/campaigns/:id/status',
    access: 'admin',
    handler: async (ctx) => {
      const id = String(ctx.params.id || '').trim();
      const body = await readJsonBody<{
        status?: CampaignStatus;
        quota_text_zh?: string;
        starts_at?: string | null;
        ends_at?: string | null;
        time_display_zh?: string;
      }>(ctx.req);
      if (!id || !body.status) {
        throw new HttpError(400, 'INVALID_STATUS', 'campaign id and status are required');
      }
      const updated = transitionCampaignStatus(ctx.deps.intelDb, id, body.status, {
        nowMs: ctx.deps.nowFn(),
        quotaTextZh: body.quota_text_zh,
        startsAt: body.starts_at,
        endsAt: body.ends_at,
        timeDisplayZh: body.time_display_zh,
      });
      if (!updated) throw new HttpError(404, 'CAMPAIGN_NOT_FOUND', `Campaign ${id} not found`);
      invalidateDbReadCache(ctx.deps.intelDb, 'calendar:');
      invalidateDbReadCache(ctx.deps.intelDb, 'discover:');
      invalidateDbReadCache(ctx.deps.intelDb, 'heavyweights:');
      invalidateDbReadCache(ctx.deps.intelDb, `detail:${String(updated.project_handle || '').toLowerCase()}:`);
      invalidateLandingShowcaseCache(ctx.deps.intelDb);
      return { data: { campaign: updated } };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/projects/:handle/audit',
    access: 'public',
    handler: (ctx) => {
      const handle = String(ctx.params.handle || '').trim();
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'handle is required');
      return { data: getProjectAuditSummary(ctx.deps.intelDb, handle) };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/system/collection-gaps',
    access: 'public',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const sourceName = sp.get('source_name') || undefined;
      return {
        data: {
          active_gaps: listSourceCollectionGaps(ctx.deps.intelDb, { activeOnly: true, sourceName }),
          recent_gaps: listSourceCollectionGaps(ctx.deps.intelDb, { activeOnly: false, sourceName, limit: 30 }),
        },
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/admin/hunters/pause-simulation',
    access: 'admin',
    handler: (ctx) => {
      const sp = ctx.url.searchParams;
      const windowDays = Number(sp.get('window_days') || 60);
      const sampleSize = Number(sp.get('sample_size') || 10);
      return {
        data: simulateHunterPauseCandidates(ctx.deps.intelDb, {
          windowDays,
          sampleSize,
          thresholds: [6, 7, 8],
          nowMs: ctx.deps.nowFn(),
        }),
      };
    },
  },
];
