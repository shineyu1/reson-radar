/**
 * Reson V3 Wave P1 — X Poll Health, Backoff, Source Collection Gap & Fake-404 Guard (`<= 160` lines).
 * - Failure NEVER overwrites `projects.last_x_polled_at`; instead sets `x_poll_health_state.backoff_until`
 *   so failed handles rotate out without head-of-line blocking while keeping `last_x_polled_at` truthful.
 * - Opens/closes `source_collection_gaps` (`x_official_poll`) on upstream failures / recoveries.
 * - Fake-404 vs True-Missing guard: single 404 or `profile=404 + statuses=500` NEVER marks `confirmed_gone`;
 *   only 3 consecutive cross-source `not_found` confirmations log `profile_changes(field_name='account_missing')`,
 *   mark `health_status='confirmed_gone'`, and demote out of `featured` (preserving `tracked`).
 */

import type { DatabaseSync } from 'node:sqlite';
import { closeSourceCollectionGap, listSourceCollectionGaps, openSourceCollectionGap } from '../domain/v3-audit-ledger.js';

export const X_POLL_SOURCE_NAME = 'x_official_poll';
export const CONFIRMED_MISSING_THRESHOLD = 3;

export interface XPollFailureInfo {
  tweetsErrorCode?: string;
  tweetsErrorMessage?: string;
  profileErrorCode?: string;
  profileErrorMessage?: string;
  tweetsNotFound: boolean;
  profileNotFound: boolean;
  crossSourceNotFound: boolean;
  isUpstreamOutage: boolean;
  sourcesChecked: string[];
}

export interface XPollFailureOutcome {
  backoffUntilIso: string;
  consecutive404Count: number;
  confirmedMissing: boolean;
  gapOpened: boolean;
}

function normHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function isNotFoundError(code?: string, message?: string): boolean {
  const c = String(code || '').toUpperCase();
  const m = String(message || '').toLowerCase();
  if (c === 'FX_UNCONFIRMED_404' || m.includes('unconfirmed')) return false;
  return c === 'FX_NOT_FOUND' || c === 'FX_VX_NOT_FOUND' || c === 'NOT_FOUND' || /\bnot_found\b/.test(m);
}

export function isUpstreamOutageError(code?: string, message?: string): boolean {
  const c = String(code || '').toUpperCase();
  const m = String(message || '').toLowerCase();
  return (
    c === 'FX_RATE_LIMITED' ||
    c === 'FX_SERVER_ERROR' ||
    c === 'FX_NETWORK' ||
    c === 'FX_EXHAUSTED' ||
    /rate_limited|server_error|http_5\d\d|http_429|network|timeout|cooling_down/i.test(m)
  );
}

function computeBackoffMs(consecutiveErrors: number): number {
  const step = Math.max(1, Math.min(4, consecutiveErrors));
  return [15, 30, 60, 120][step - 1]! * 60_000;
}

export function recordXPollSuccess(
  intelDb: DatabaseSync,
  rawHandle: string,
  nowMs = Date.now(),
): void {
  const handle = normHandle(rawHandle);
  if (!handle) return;
  const nowIso = new Date(nowMs).toISOString();
  try {
    intelDb
      .prepare(`UPDATE projects SET last_x_polled_at = ? WHERE LOWER(handle) = ?`)
      .run(nowIso, handle);
  } catch {
    try {
      intelDb.prepare(`UPDATE projects SET updated_at = ? WHERE LOWER(handle) = ?`).run(nowIso, handle);
    } catch { /* ignore */ }
  }
  try {
    intelDb
      .prepare(
        `INSERT INTO x_poll_health_state (handle, consecutive_404_count, consecutive_error_count, last_attempt_at, backoff_until, last_error, updated_at)
         VALUES (?, 0, 0, ?, NULL, '', ?)
         ON CONFLICT(handle) DO UPDATE SET
           consecutive_404_count = 0,
           consecutive_error_count = 0,
           last_attempt_at = excluded.last_attempt_at,
           backoff_until = NULL,
           last_error = '',
           updated_at = excluded.updated_at`,
      )
      .run(handle, nowIso, nowIso);
  } catch { /* minimal schema */ }
  try {
    closeSourceCollectionGap(intelDb, X_POLL_SOURCE_NAME, nowIso, nowMs);
  } catch { /* minimal schema */ }
}

export function recordXPollFailure(
  intelDb: DatabaseSync,
  rawHandle: string,
  info: XPollFailureInfo,
  nowMs = Date.now(),
): XPollFailureOutcome {
  const handle = normHandle(rawHandle);
  const nowIso = new Date(nowMs).toISOString();
  let prev404 = 0;
  let prevErr = 0;
  try {
    const row = intelDb
      .prepare(`SELECT consecutive_404_count, consecutive_error_count FROM x_poll_health_state WHERE handle = ? LIMIT 1`)
      .get(handle) as { consecutive_404_count?: number; consecutive_error_count?: number } | undefined;
    prev404 = Number(row?.consecutive_404_count || 0);
    prevErr = Number(row?.consecutive_error_count || 0);
  } catch { /* minimal schema */ }

  const nextErr = prevErr + 1;
  // Only dual-source confirmed not_found (fxtwitter + vxtwitter, NOT single 404 or 404+500) counts toward confirmed_gone
  const dualConfirmed = info.crossSourceNotFound && isNotFoundError(info.profileErrorCode, info.profileErrorMessage);
  const next404 = dualConfirmed ? prev404 + 1 : 0;
  const backoffUntilIso = new Date(nowMs + computeBackoffMs(nextErr)).toISOString();
  const errSummary = `${info.tweetsErrorCode || 'ERR'}:${info.profileErrorCode || 'NONE'}`.slice(0, 160);

  try {
    intelDb
      .prepare(
        `INSERT INTO x_poll_health_state (
           handle, consecutive_404_count, last_404_at, last_404_sources_json,
           consecutive_error_count, last_attempt_at, backoff_until, last_error, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(handle) DO UPDATE SET
           consecutive_404_count = excluded.consecutive_404_count,
           last_404_at = COALESCE(excluded.last_404_at, x_poll_health_state.last_404_at),
           last_404_sources_json = excluded.last_404_sources_json,
           consecutive_error_count = excluded.consecutive_error_count,
           last_attempt_at = excluded.last_attempt_at,
           backoff_until = excluded.backoff_until,
           last_error = excluded.last_error,
           updated_at = excluded.updated_at`,
      )
      .run(
        handle,
        next404,
        info.crossSourceNotFound ? nowIso : null,
        JSON.stringify(info.sourcesChecked),
        nextErr,
        nowIso,
        backoffUntilIso,
        errSummary,
        nowIso,
      );
  } catch { /* minimal schema */ }

  let gapOpened = false;
  if (info.isUpstreamOutage) {
    try {
      const open = listSourceCollectionGaps(intelDb, { activeOnly: true, sourceName: X_POLL_SOURCE_NAME, limit: 1 });
      if (open.length === 0) {
        openSourceCollectionGap(intelDb, {
          sourceName: X_POLL_SOURCE_NAME,
          startedAt: nowIso,
          reason: `x_poll_upstream_failure:${handle}:${errSummary}`,
          nowMs,
        });
        gapOpened = true;
      }
    } catch { /* minimal schema */ }
  }

  let confirmedMissing = false;
  if (next404 >= CONFIRMED_MISSING_THRESHOLD) {
    confirmedMissing = true;
    try {
      const existingMissing = intelDb
        .prepare(`SELECT 1 FROM profile_changes WHERE LOWER(project_handle) = ? AND field_name = 'account_missing' LIMIT 1`)
        .get(handle);
      if (!existingMissing) {
        intelDb
          .prepare(
            `INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at)
             VALUES (?, 'account_missing', 'active', ?, 1, ?)`,
          )
          .run(handle, `confirmed_missing_${next404}x(${info.sourcesChecked.join('+')})`, nowIso);
      }
    } catch { /* minimal schema */ }
    try {
      intelDb
        .prepare(
          `UPDATE projects
           SET health_status = 'confirmed_gone',
               pool_tier = CASE WHEN pool_tier = 'featured' THEN 'archived' ELSE pool_tier END,
               pool_reason_zh = CASE WHEN pool_tier = 'featured' THEN '官推经跨源连续 3 次核验确认不存在/已注销' ELSE pool_reason_zh END,
               updated_at = ?
           WHERE LOWER(handle) = ?`,
        )
        .run(nowIso, handle);
    } catch { /* minimal schema */ }
  }

  return { backoffUntilIso, consecutive404Count: next404, confirmedMissing, gapOpened };
}
