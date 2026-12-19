/**
 * Reson V3 Wave P1 — Deterministic 0-LLM `project_campaigns` Auto-Sync & Expiry (`<= 165` lines).
 * Runs ONLY in Worker (`campaign_state_sync` scheduled job), keeping `reson-web` 100% pure-read!
 * - Synchronizes `project_milestones` from active projects into `project_campaigns` idempotently
 *   (`id = cmp_ms_<handle>_<stageKey>`), passing every row through `upsertProjectCampaign`
 *   (which enforces `evaluateCampaignAdmission` and blocks points-only unclear tasks).
 * - Expires ended campaigns (`ends_at <= nowIso`) via `expireEndedCampaigns`.
 */

import type { DatabaseSync } from 'node:sqlite';
import { normalizeIsoTimestamp, type CampaignKind, type CampaignStatus } from '@reson/core';
import { expireEndedCampaigns, upsertProjectCampaign } from './project-campaigns.js';
import { yieldToEventLoop } from './event-loop-yield.js';

export interface CampaignAutoSyncSummary {
  milestones_scanned: number;
  campaigns_synced: number;
  campaigns_admitted: number;
  campaigns_expired: number;
}

interface MilestoneSyncRow {
  project_handle: string;
  stage_key: string;
  stage_name_zh: string;
  starts_at: string | null;
  ends_at: string | null;
  time_label_zh: string;
  status: string;
  entry_url: string;
  source_url: string;
  updated_at: string;
  website_url?: string;
  entry_play_tag_zh?: string;
  how_to_play_zh?: string;
  has_funding_badge?: number;
  funding_amount_usd?: number | null;
}

function inferCampaignKind(stageKey: string, titleZh: string): CampaignKind {
  const s = `${stageKey} ${titleZh}`.toLowerCase();
  if (/nft|mint|pfp|pass|badge|铸造|徽章/.test(s)) return 'nft';
  if (/whitelist|allowlist|\bwl\b|waitlist|白名单|白单|候补/.test(s)) return 'whitelist';
  if (/testnet|测试网/.test(s)) return 'testnet_sprint';
  if (/points|积分|season|冲刺/.test(s)) return 'points_sprint';
  return 'other';
}

function inferCampaignStatus(rawStatus: string, startsAt: string | null, endsAt: string | null, nowMs: number): CampaignStatus {
  const s = String(rawStatus || '').trim().toLowerCase();
  if (s === 'ended' || s === 'closed') return 'ended';
  if (s === 'cancelled' || s === 'canceled') return 'cancelled';
  if (s === 'full' || s === 'sold_out') return 'full';
  const endMs = endsAt ? Date.parse(endsAt) : NaN;
  if (Number.isFinite(endMs) && endMs <= nowMs) return 'ended';
  const startMs = startsAt ? Date.parse(startsAt) : NaN;
  if (s === 'live' || s === 'ongoing' || (Number.isFinite(startMs) && startMs <= nowMs)) return 'live';
  if (Number.isFinite(startMs) && startMs > nowMs) return 'upcoming';
  if (Number.isFinite(endMs) && endMs > nowMs) return 'live';
  return 'teaser';
}

function isPointsOnlyUnclear(kind: CampaignKind, titleZh: string, howToPlay: string): boolean {
  if (kind !== 'points_sprint' && kind !== 'testnet_sprint') return false;
  const text = `${titleZh} ${howToPlay}`.toLowerCase();
  const hasClearReward = /空投|代币|分配|奖励池|奖金|usdc|usdt|eth|sol|btc|token|airdrop|pool|reward|prize|allocation|whitelist|白名单|nft/i.test(text);
  return !hasClearReward;
}

export async function syncProjectCampaignsFromMilestonesAsync(
  intelDb: DatabaseSync,
  opts: { handles?: ReadonlyArray<string>; nowMs?: number; limit?: number } = {},
): Promise<CampaignAutoSyncSummary> {
  const nowMs = opts.nowMs ?? Date.now();
  const limit = Math.max(1, Math.min(300, opts.limit ?? 150));

  let rows: MilestoneSyncRow[] = [];
  try {
    const cleanHandles = (opts.handles || []).map((h) => String(h || '').trim().replace(/^@+/, '').toLowerCase()).filter(Boolean);
    if (cleanHandles.length > 0) {
      const ph = cleanHandles.map(() => '?').join(',');
      rows = intelDb
        .prepare(
          `SELECT m.project_handle, m.stage_key, m.stage_name_zh, m.starts_at, m.ends_at,
                  m.time_label_zh, m.status, m.entry_url, m.source_url, m.updated_at,
                  p.website_url, p.entry_play_tag_zh, p.how_to_play_zh,
                  COALESCE(p.has_funding_badge, 0) AS has_funding_badge, p.funding_amount_usd
           FROM project_milestones m
           INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
           WHERE LOWER(m.project_handle) IN (${ph})
             AND LOWER(COALESCE(m.stage_key, '')) != 'legacy_event'
           ORDER BY m.updated_at DESC
           LIMIT ?`,
        )
        .all(...cleanHandles, limit) as unknown as MilestoneSyncRow[];
    } else {
      rows = intelDb
        .prepare(
          `SELECT m.project_handle, m.stage_key, m.stage_name_zh, m.starts_at, m.ends_at,
                  m.time_label_zh, m.status, m.entry_url, m.source_url, m.updated_at,
                  p.website_url, p.entry_play_tag_zh, p.how_to_play_zh,
                  COALESCE(p.has_funding_badge, 0) AS has_funding_badge, p.funding_amount_usd
           FROM project_milestones m
           INNER JOIN projects p ON LOWER(p.handle) = LOWER(m.project_handle)
           WHERE p.pool_tier IN ('featured', 'tracked', 'observation')
             AND UPPER(COALESCE(p.grade, '')) != 'REJECT'
             AND LOWER(COALESCE(m.stage_key, '')) != 'legacy_event'
           ORDER BY m.updated_at DESC
           LIMIT ?`,
        )
        .all(limit) as unknown as MilestoneSyncRow[];
    }
  } catch {
    const expired = safeExpire(intelDb, nowMs);
    return { milestones_scanned: 0, campaigns_synced: 0, campaigns_admitted: 0, campaigns_expired: expired };
  }

  let synced = 0;
  let admitted = 0;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i]!;
    const handle = String(r.project_handle || '').trim().toLowerCase();
    const stageKey = String(r.stage_key || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 48);
    if (!handle || !stageKey) continue;

    const startsAt = normalizeIsoTimestamp(r.starts_at);
    const endsAt = normalizeIsoTimestamp(r.ends_at);
    const titleZh = String(r.stage_name_zh || '').trim() || stageKey;
    const kind = inferCampaignKind(stageKey, titleZh);
    const status = inferCampaignStatus(r.status, startsAt, endsAt, nowMs);
    const entryUrl = String(r.entry_url || r.website_url || '').trim();
    const sourceUrl = String(r.source_url || entryUrl).trim();
    const eligibilityZh = String(r.entry_play_tag_zh || '').trim() || (entryUrl ? '按官方入口参与' : '');
    const pointsUnclear = isPointsOnlyUnclear(kind, titleZh, String(r.how_to_play_zh || ''));
    const hasFunding = Number(r.has_funding_badge || 0) === 1 || Number(r.funding_amount_usd || 0) > 0;

    try {
      const res = upsertProjectCampaign(intelDb, {
        id: `cmp_ms_${handle}_${stageKey}`,
        projectHandle: handle,
        campaignKind: kind,
        titleZh,
        status,
        startsAt,
        endsAt,
        timeDisplayZh: String(r.time_label_zh || '').trim(),
        entryUrl,
        eligibilityZh,
        settlementRuleZh: pointsUnclear ? '' : '以官方活动规则结算',
        isPointsOnlyUnclearUtility: pointsUnclear,
        hasFundingBadge: hasFunding,
        originalSourceUrl: sourceUrl,
        sourceType: 'milestone_sync',
        eventOccurredAt: normalizeIsoTimestamp(r.updated_at) || undefined,
        nowMs,
      });
      synced += 1;
      if (res.featuredEligible || res.calendarEligible) admitted += 1;
    } catch { /* ignore invalid row */ }

    if ((i + 1) % 25 === 0) await yieldToEventLoop();
  }

  const expired = safeExpire(intelDb, nowMs);
  return {
    milestones_scanned: rows.length,
    campaigns_synced: synced,
    campaigns_admitted: admitted,
    campaigns_expired: expired,
  };
}

function safeExpire(intelDb: DatabaseSync, nowMs: number): number {
  try {
    return expireEndedCampaigns(intelDb, nowMs);
  } catch {
    return 0;
  }
}
