/**
 * V2.1 Inbox Unread & Major Fresh Catalyst Resurface Policy SSOT (`project-inbox-policy.ts`, <= 220L).
 * Single Source of Truth consumed uniformly by:
 * - Discover List Presenter (`project-presenter.ts` / `project-discover-wave13.ts`)
 * - Discover User Overlay (`discover-user-overlay.ts`)
 * - Project Detail Presenter (`project-detail-presenter.ts`)
 *
 * Strictly zero LLM tokens; routine `projects.updated_at` polling and `routine_engagement` /
 * `uncertain_teaser` / `noise` signals NEVER falsely resurface a seen project.
 */

import type { DatabaseSync } from 'node:sqlite';
import { isDowngradeVerdictTransition, isInternalSystemTransition } from '@reson/core';
import type { UserProjectStateRecord } from '@reson/db';
import type { ProjectMaterialUpdateSnapshot } from './project-material-update.js';
export { loadBatchProjectCatalystContext, loadBatchProjectCatalystContextAsync } from './project-inbox-catalyst-loader.js';

const CLOCK_SKEW_MS = 300_000;
export const MATERIAL_RESURFACE_FRESH_WINDOW_MS = 7 * 86_400_000;

export const MAJOR_CATALYST_TRANSITION_TYPES = [
  'rewake_triggered',
  'pool_promotion',
  'stage_unlock',
  'milestone_reschedule',
  'verdict_change',
] as const;

export const MAJOR_CATALYST_SIGNAL_CERTAINTIES = [
  'confirmed_actionable',
  'security_alert',
] as const;

export const INBOX_EXCLUDED_WORK_STATES: ReadonlySet<string> = new Set([
  'skipped',
  'ignored',
  'tracking',
  'participated',
  'claimable',
  'claimed',
]);

export type UserInboxStatus = 'unread' | 'resurfaced' | 'seen' | 'muted';
export type InboxFilterMode = 'pending' | 'all' | 'seen' | 'muted';

export interface InboxCountsDto {
  pending: number;
  unread: number;
  resurfaced: number;
  seen: number;
  muted: number;
  all: number;
}

export interface ProjectInboxState {
  seen_at: string | null;
  is_seen: boolean;
  has_fresh_catalyst: boolean;
  is_inbox_unread: boolean;
  user_inbox_status: UserInboxStatus;
  has_material_update: boolean;
  last_material_update_at: string | null;
  material_update_reason_zh: string | null;
  muted_at: string | null;
}

export interface ProjectCatalystContext {
  majorTransitionAtMap: Map<string, number>;
  majorSignalAtMap: Map<string, number>;
  highPriorityEndorsementAtMap: Map<string, number>;
}

export interface DiscoverInboxCandidateMeta {
  handle: string;
  latestCatalystMs: number;
  materialUpdate?: ProjectMaterialUpdateSnapshot;
}

const VALID_INBOX_MODES = new Set<InboxFilterMode>(['pending', 'all', 'seen', 'muted']);

export function normalizeInboxMode(raw?: string | null): InboxFilterMode | null {
  const s = String(raw || '').trim().toLowerCase() as InboxFilterMode;
  return VALID_INBOX_MODES.has(s) ? s : null;
}

export function matchesInboxMode(status: UserInboxStatus, mode: InboxFilterMode | null): boolean {
  if (!mode) return true;
  if (mode === 'pending') return status === 'unread' || status === 'resurfaced';
  if (mode === 'seen') return status === 'seen';
  if (mode === 'muted') return status === 'muted';
  return status !== 'muted';
}

export function computeInboxCounts(statuses: Iterable<UserInboxStatus>): InboxCountsDto {
  let unread = 0;
  let resurfaced = 0;
  let seen = 0;
  let muted = 0;
  for (const st of statuses) {
    if (st === 'unread') unread += 1;
    else if (st === 'resurfaced') resurfaced += 1;
    else if (st === 'seen') seen += 1;
    else if (st === 'muted') muted += 1;
  }
  const pending = unread + resurfaced;
  return { pending, unread, resurfaced, seen, muted, all: pending + seen };
}

const discoverCandidatesByResult = new WeakMap<object, DiscoverInboxCandidateMeta[]>();

export function attachDiscoverInboxCandidates(
  resultObj: object,
  candidates: DiscoverInboxCandidateMeta[],
): void {
  discoverCandidatesByResult.set(resultObj, candidates);
}

export function getDiscoverInboxCandidates(resultObj: object): DiscoverInboxCandidateMeta[] | null {
  return discoverCandidatesByResult.get(resultObj) ?? null;
}

function parseBoundedMs(iso: string | null | undefined, capMs: number): number {
  const raw = String(iso || '').trim();
  if (!raw) return 0;
  const ms = Date.parse(raw);
  if (!Number.isFinite(ms) || ms <= 0 || ms > capMs) return 0;
  return ms;
}

export function resolveProjectLatestCatalystMs(
  row: { handle: string; last_rewake_at?: string | null },
  ctx: ProjectCatalystContext,
  nowMs: number,
): number {
  const h = String(row.handle || '').trim().toLowerCase();
  const capMs = nowMs + CLOCK_SKEW_MS;
  const trMs = ctx.majorTransitionAtMap.get(h) ?? 0;
  const sigMs = ctx.majorSignalAtMap.get(h) ?? 0;
  const endMs = ctx.highPriorityEndorsementAtMap.get(h) ?? 0;
  const rewakeMs = parseBoundedMs(row.last_rewake_at, capMs);
  return Math.max(trMs, sigMs, endMs, rewakeMs);
}

export function loadSingleProjectCatalystMs(
  intelDb: DatabaseSync,
  row: { handle: string; last_rewake_at?: string | null },
  nowMs: number,
): number {
  const h = String(row.handle || '').trim().toLowerCase();
  const capMs = nowMs + CLOCK_SKEW_MS;
  const capIso = new Date(capMs).toISOString();
  let latest = parseBoundedMs(row.last_rewake_at, capMs);

  try {
    const trRows = intelDb
      .prepare(
        `SELECT transition_type, from_value, to_value, actor, reason_zh, created_at
         FROM project_state_transitions
         WHERE LOWER(project_handle) = ?
           AND transition_type IN ('rewake_triggered', 'pool_promotion', 'stage_unlock', 'milestone_reschedule', 'verdict_change')
           AND created_at <= ?
         ORDER BY created_at DESC
         LIMIT 20`,
      )
      .all(h, capIso) as Array<{ transition_type?: string; from_value?: string; to_value?: string; actor?: string; reason_zh?: string; created_at?: string }>;
    for (const tr of trRows) {
      if (isInternalSystemTransition(tr.actor, tr.reason_zh)) continue;
      if (isDowngradeVerdictTransition({ transitionType: tr.transition_type, fromValue: tr.from_value, toValue: tr.to_value, reasonZh: tr.reason_zh })) continue;
      latest = Math.max(latest, parseBoundedMs(tr.created_at, capMs));
      break;
    }
  } catch { /* minimal test schema */ }

  try {
    const sig = intelDb
      .prepare(
        `SELECT MAX(COALESCE(NULLIF(event_occurred_at, ''), created_at)) AS latest_at
         FROM signal_pool
         WHERE LOWER(project_handle) = ?
           AND certainty IN ('confirmed_actionable', 'security_alert')
           AND pool_status != 'dismissed'
           AND COALESCE(NULLIF(event_occurred_at, ''), created_at) <= ?`,
      )
      .get(h, capIso) as { latest_at?: string } | undefined;
    latest = Math.max(latest, parseBoundedMs(sig?.latest_at, capMs));
  } catch { /* minimal test schema */ }

  try {
    const end = intelDb
      .prepare(
        `SELECT MAX(e.first_seen_at) AS latest_at
         FROM endorsement_edges e
         INNER JOIN smart_accounts s ON LOWER(s.handle) = LOWER(e.entity_handle)
         WHERE LOWER(e.target_handle) = ?
           AND LOWER(COALESCE(s.status, 'active')) = 'active'
           AND LOWER(COALESCE(s.hygiene_tier, '')) != 'watery'
           AND (
             COALESCE(s.pinned_immune, 0) = 1
             OR UPPER(COALESCE(s.tier, '')) = 'S'
             OR COALESCE(s.scout_power_score, 0) >= 75
             OR LOWER(COALESCE(s.entity_type, '')) IN ('vc_fund', 'chain_official', 'launchpad_exchange', 'founder_builder')
           )
           AND COALESCE(e.first_seen_at, '') != ''
           AND e.first_seen_at <= ?`,
      )
      .get(h, capIso) as { latest_at?: string } | undefined;
    latest = Math.max(latest, parseBoundedMs(end?.latest_at, capMs));
  } catch { /* minimal test schema */ }

  return latest;
}

export function evaluateProjectInboxState(
  userState: UserProjectStateRecord | null,
  latestCatalystMs: number,
  materialUpdate?: ProjectMaterialUpdateSnapshot | null,
  nowMs = Date.now(),
): ProjectInboxState {
  const matAtIso = materialUpdate?.last_material_update_at ?? null;
  const matReasonZh = materialUpdate?.material_update_reason_zh ?? null;
  const matMs = materialUpdate?.lastMaterialUpdateMs ?? (matAtIso ? Date.parse(matAtIso) : 0);
  const isMaterialFresh = matMs > 0 && (nowMs - matMs) <= MATERIAL_RESURFACE_FRESH_WINDOW_MS;

  if (!userState) {
    return {
      seen_at: null,
      is_seen: false,
      has_fresh_catalyst: false,
      is_inbox_unread: true,
      user_inbox_status: 'unread',
      has_material_update: false,
      last_material_update_at: matAtIso,
      material_update_reason_zh: matReasonZh,
      muted_at: null,
    };
  }

  const mutedAt = userState.mutedAt ? userState.mutedAt : null;
  const seenAt = userState.lastSeenAt
    ? userState.lastSeenAt
    : userState.lastViewedAt
      ? userState.lastViewedAt
      : userState.isRead && userState.updatedAt
        ? userState.updatedAt
        : null;

  const seenMs = seenAt ? Date.parse(seenAt) : NaN;
  const isResurfaced = Number.isFinite(seenMs) && isMaterialFresh && matMs > seenMs;
  let userInboxStatus: UserInboxStatus;
  if (mutedAt) {
    userInboxStatus = 'muted';
  } else if (!seenAt) {
    userInboxStatus = 'unread';
  } else if (isResurfaced) {
    userInboxStatus = 'resurfaced';
  } else {
    userInboxStatus = 'seen';
  }

  let hasFreshCatalyst = false;
  let isSeen = false;
  if (mutedAt) {
    hasFreshCatalyst = false;
    isSeen = true;
  } else if (seenAt) {
    const freshCatMs = latestCatalystMs > 0 && (nowMs - latestCatalystMs) <= MATERIAL_RESURFACE_FRESH_WINDOW_MS ? latestCatalystMs : 0;
    const effectiveCatMs = Math.max(freshCatMs, isMaterialFresh ? matMs : 0);
    hasFreshCatalyst = Number.isFinite(seenMs) && effectiveCatMs > 0 && effectiveCatMs > seenMs;
    isSeen = !hasFreshCatalyst;
  }

  const ws = String(userState.workState || '').trim().toLowerCase();
  const isInboxUnread = !mutedAt && !isSeen && !INBOX_EXCLUDED_WORK_STATES.has(ws);

  return {
    seen_at: seenAt,
    is_seen: isSeen,
    has_fresh_catalyst: hasFreshCatalyst,
    is_inbox_unread: isInboxUnread,
    user_inbox_status: userInboxStatus,
    has_material_update: userInboxStatus === 'resurfaced',
    last_material_update_at: matAtIso,
    material_update_reason_zh: matReasonZh,
    muted_at: mutedAt,
  };
}
