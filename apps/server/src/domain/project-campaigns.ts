/**
 * Reson V3 — Decoupled Short-Term Project Campaigns Domain SSOT (`<= 240` lines).
 * Implements Constitution V3 Section 3:
 * - Decouples short-term campaigns (`project_campaigns`) from project base grade/pool_tier.
 * - B-grade / funded projects can surface a single verified round into Featured & Calendar
 *   with `has_funding_badge = 1` WITHOUT changing `projects.grade` or `projects.pool_tier`.
 * - Hard-blocks points-only / unclear settlement tasks (`featured_eligible = 0, calendar_eligible = 0`).
 * - Automatically withdraws `ended` / `full` / `cancelled` rounds while keeping history.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  evaluateCampaignAdmission,
  type CampaignKind,
  type CampaignStatus,
} from '@reson/core';
import { formatBeijingTimeZh, normalizeUtcToBeijingCopy } from './v3-timing-ssot.js';

export interface ProjectCampaignRow {
  id: string;
  project_handle: string;
  campaign_kind: CampaignKind;
  title_zh: string;
  status: CampaignStatus;
  starts_at: string | null;
  ends_at: string | null;
  time_display_zh: string;
  quota_text_zh: string;
  entry_url: string;
  eligibility_zh: string;
  settlement_rule_zh: string;
  has_funding_badge: number;
  original_source_url: string;
  source_type: string;
  featured_eligible: number;
  calendar_eligible: number;
  event_occurred_at: string | null;
  ingested_at: string;
  created_at: string;
  updated_at: string;
}

export interface UpsertCampaignInput {
  id?: string;
  projectHandle: string;
  campaignKind: CampaignKind;
  titleZh: string;
  status: CampaignStatus;
  startsAt?: string | null;
  endsAt?: string | null;
  timeDisplayZh?: string | null;
  quotaTextZh?: string | null;
  entryUrl?: string | null;
  eligibilityZh?: string | null;
  settlementRuleZh?: string | null;
  isNewUserCompletable?: boolean;
  isPointsOnlyUnclearUtility?: boolean;
  hasFundingBadge?: boolean;
  originalSourceUrl?: string | null;
  sourceType?: string | null;
  eventOccurredAt?: string | null;
  nowMs?: number;
}

export interface UpsertCampaignResult {
  campaign: ProjectCampaignRow;
  admittedToFrontend: boolean;
  featuredEligible: boolean;
  calendarEligible: boolean;
  reasonZh: string;
}

function normHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function upsertProjectCampaign(
  intelDb: DatabaseSync,
  input: UpsertCampaignInput,
): UpsertCampaignResult {
  const nowIso = new Date(input.nowMs ?? Date.now()).toISOString();
  const handle = normHandle(input.projectHandle);
  if (!handle) throw new Error('projectHandle is required');

  // Auto-inherit project funding badge if not explicitly provided
  let hasFunding = input.hasFundingBadge === true;
  if (input.hasFundingBadge === undefined) {
    try {
      const p = intelDb
        .prepare(`SELECT COALESCE(has_funding_badge, 0) AS hf, funding_amount_usd FROM projects WHERE LOWER(handle) = ? LIMIT 1`)
        .get(handle) as { hf?: number; funding_amount_usd?: number | null } | undefined;
      if (p && (Number(p.hf || 0) === 1 || Number(p.funding_amount_usd || 0) > 0)) {
        hasFunding = true;
      }
    } catch { /* minimal schema */ }
  }

  const decision = evaluateCampaignAdmission(
    {
      campaignKind: input.campaignKind,
      status: input.status,
      titleZh: input.titleZh,
      startsAt: input.startsAt ?? null,
      endsAt: input.endsAt ?? null,
      timeDisplayZh: input.timeDisplayZh ?? null,
      entryUrl: input.entryUrl ?? null,
      eligibilityZh: input.eligibilityZh ?? null,
      settlementRuleZh: input.settlementRuleZh ?? null,
      isNewUserCompletable: input.isNewUserCompletable,
      isPointsOnlyUnclearUtility: input.isPointsOnlyUnclearUtility,
      hasFundingBadge: hasFunding,
    },
    input.quotaTextZh,
  );

  const id = String(input.id || '').trim() || `cmp_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
  const existing = intelDb
    .prepare(`SELECT created_at, ingested_at FROM project_campaigns WHERE id = ? LIMIT 1`)
    .get(id) as { created_at?: string; ingested_at?: string } | undefined;

  const createdAt = existing?.created_at || nowIso;
  const ingestedAt = existing?.ingested_at || nowIso;

  intelDb.prepare(`
    INSERT INTO project_campaigns (
      id, project_handle, campaign_kind, title_zh, status, starts_at, ends_at,
      time_display_zh, quota_text_zh, entry_url, eligibility_zh, settlement_rule_zh,
      has_funding_badge, original_source_url, source_type, featured_eligible,
      calendar_eligible, event_occurred_at, ingested_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      campaign_kind = excluded.campaign_kind,
      title_zh = excluded.title_zh,
      status = excluded.status,
      starts_at = excluded.starts_at,
      ends_at = excluded.ends_at,
      time_display_zh = excluded.time_display_zh,
      quota_text_zh = excluded.quota_text_zh,
      entry_url = excluded.entry_url,
      eligibility_zh = excluded.eligibility_zh,
      settlement_rule_zh = excluded.settlement_rule_zh,
      has_funding_badge = excluded.has_funding_badge,
      original_source_url = excluded.original_source_url,
      source_type = excluded.source_type,
      featured_eligible = excluded.featured_eligible,
      calendar_eligible = excluded.calendar_eligible,
      event_occurred_at = COALESCE(excluded.event_occurred_at, project_campaigns.event_occurred_at),
      updated_at = excluded.updated_at
  `).run(
    id,
    handle,
    input.campaignKind,
    String(input.titleZh || '').trim(),
    decision.normalizedStatus,
    input.startsAt ? String(input.startsAt).trim() : null,
    input.endsAt ? String(input.endsAt).trim() : null,
    decision.normalizedTimeDisplayZh,
    decision.normalizedQuotaZh,
    String(input.entryUrl || '').trim(),
    String(input.eligibilityZh || '').trim(),
    String(input.settlementRuleZh || '').trim(),
    hasFunding ? 1 : 0,
    String(input.originalSourceUrl || '').trim(),
    String(input.sourceType || 'official_x').trim(),
    decision.featuredEligible ? 1 : 0,
    decision.calendarEligible ? 1 : 0,
    input.eventOccurredAt ? String(input.eventOccurredAt).trim() : null,
    ingestedAt,
    createdAt,
    nowIso,
  );

  const row = intelDb
    .prepare(`SELECT * FROM project_campaigns WHERE id = ? LIMIT 1`)
    .get(id) as unknown as ProjectCampaignRow;

  return {
    campaign: row,
    admittedToFrontend: decision.admittedToFrontend,
    featuredEligible: decision.featuredEligible,
    calendarEligible: decision.calendarEligible,
    reasonZh: decision.reasonZh,
  };
}

/**
 * Transitions a campaign round's status (e.g. `ended` / `full` / `cancelled` / `pending_confirm`).
 * NEVER touches `projects.grade` or `projects.pool_tier`, and NEVER infers `full` from silence.
 */
export function transitionCampaignStatus(
  intelDb: DatabaseSync,
  campaignId: string,
  nextStatus: CampaignStatus,
  opts: { nowMs?: number; quotaTextZh?: string; startsAt?: string | null; endsAt?: string | null; timeDisplayZh?: string } = {},
): ProjectCampaignRow | null {
  const existing = intelDb
    .prepare(`SELECT * FROM project_campaigns WHERE id = ? LIMIT 1`)
    .get(campaignId) as unknown as ProjectCampaignRow | undefined;
  if (!existing) return null;

  const res = upsertProjectCampaign(intelDb, {
    id: existing.id,
    projectHandle: existing.project_handle,
    campaignKind: existing.campaign_kind,
    titleZh: existing.title_zh,
    status: nextStatus,
    startsAt: opts.startsAt !== undefined ? opts.startsAt : existing.starts_at,
    endsAt: opts.endsAt !== undefined ? opts.endsAt : existing.ends_at,
    timeDisplayZh: opts.timeDisplayZh !== undefined ? opts.timeDisplayZh : existing.time_display_zh,
    quotaTextZh: opts.quotaTextZh !== undefined ? opts.quotaTextZh : existing.quota_text_zh,
    entryUrl: existing.entry_url,
    eligibilityZh: existing.eligibility_zh,
    settlementRuleZh: existing.settlement_rule_zh,
    hasFundingBadge: existing.has_funding_badge === 1,
    originalSourceUrl: existing.original_source_url,
    sourceType: existing.source_type,
    eventOccurredAt: existing.event_occurred_at,
    nowMs: opts.nowMs,
  });
  return res.campaign;
}

/**
 * Automatically withdraws campaigns whose announced `ends_at` has passed.
 * Preserves full history in `project_campaigns` and leaves `projects` completely untouched.
 */
export function expireEndedCampaigns(intelDb: DatabaseSync, nowMs = Date.now()): number {
  const nowIso = new Date(nowMs).toISOString();
  const res = intelDb.prepare(`
    UPDATE project_campaigns
    SET status = 'ended', featured_eligible = 0, calendar_eligible = 0, updated_at = ?
    WHERE status IN ('upcoming', 'live')
      AND ends_at IS NOT NULL AND ends_at != '' AND ends_at <= ?
  `).run(nowIso, nowIso);
  return Number(res.changes || 0);
}

export function listProjectCampaigns(
  intelDb: DatabaseSync,
  opts: {
    projectHandle?: string;
    kind?: string;
    status?: string;
    hasFundingOnly?: boolean;
    featuredOnly?: boolean;
    calendarOnly?: boolean;
    includeHistory?: boolean;
    limit?: number;
    nowMs?: number;
  } = {},
): ProjectCampaignRow[] {
  // Pure read (no DB write side-effect on reson-web!): Worker `campaign_state_sync` persists `ended`,
  // while read queries also filter `ends_at > nowIso` so expired campaigns never leak between ticks.
  const nowMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const staleCutoffIso = new Date(nowMs - 14 * 86_400_000).toISOString();
  const where: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (opts.projectHandle) {
    where.push('LOWER(project_handle) = ?');
    params.push(normHandle(opts.projectHandle));
  }
  if (opts.kind) {
    where.push('LOWER(campaign_kind) = ?');
    params.push(String(opts.kind).trim().toLowerCase());
  }
  if (opts.status) {
    where.push('LOWER(status) = ?');
    params.push(String(opts.status).trim().toLowerCase());
  } else if (!opts.includeHistory) {
    where.push(`status NOT IN ('ended', 'full', 'cancelled')`);
    where.push(`(ends_at IS NULL OR ends_at = '' OR ends_at > ?)`);
    params.push(nowIso);
  }
  if (opts.hasFundingOnly) {
    where.push('has_funding_badge = 1');
  }
  if (opts.featuredOnly) {
    where.push('featured_eligible = 1');
  }
  if (opts.calendarOnly) {
    where.push('calendar_eligible = 1');
    // Exclude stale undated 2025/old campaigns (>14d old with no future ends_at) from Action Calendar
    where.push(`(
      (ends_at IS NOT NULL AND ends_at != '' AND ends_at > ?)
      OR (starts_at IS NOT NULL AND starts_at != '' AND starts_at >= ?)
      OR ((starts_at IS NULL OR starts_at = '') AND (ends_at IS NULL OR ends_at = '') AND updated_at >= ?)
    )`);
    params.push(nowIso, staleCutoffIso, staleCutoffIso);
  }

  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50)));
  const rows = intelDb.prepare(`
    SELECT * FROM project_campaigns
    WHERE ${where.join(' AND ')}
    ORDER BY
      CASE
        WHEN starts_at IS NOT NULL AND starts_at != '' AND starts_at >= ? THEN 0
        WHEN ends_at IS NOT NULL AND ends_at != '' AND ends_at > ? THEN 1
        WHEN starts_at IS NOT NULL AND starts_at != '' THEN 2
        ELSE 3
      END ASC,
      CASE
        WHEN starts_at IS NOT NULL AND starts_at != '' AND starts_at >= ? THEN starts_at
        WHEN ends_at IS NOT NULL AND ends_at != '' AND ends_at > ? THEN ends_at
        ELSE starts_at
      END ASC,
      updated_at DESC
    LIMIT ?
  `).all(...params, nowIso, nowIso, nowIso, nowIso, limit) as unknown as ProjectCampaignRow[];

  return rows.map((r) => ({
    ...r,
    time_display_zh:
      normalizeUtcToBeijingCopy(r.time_display_zh) ||
      formatBeijingTimeZh(r.starts_at) ||
      formatBeijingTimeZh(r.ends_at) ||
      r.time_display_zh,
  }));
}
