/**
 * Persistent 30-minute Global Per-Project Cooldown + 1-minute Hard Burst Lock.
 * Stored in `app.db` (`project_push_cooldowns`) + synchronous in-flight slot reservation
 * to eliminate same-millisecond multi-event notification bursts.
 */

import type { DatabaseSync } from 'node:sqlite';
import { DELIVERY_LIMITS } from '@reson/core';

export const GLOBAL_PROJECT_COOLDOWN_MS = DELIVERY_LIMITS.projectCooldownMs; // 30m
export const HARD_BURST_LOCK_MS = DELIVERY_LIMITS.burstLockMs; // 1m
export const LIVE_ALARM_MIN_GAP_MS = 5 * 60 * 1000; // 5m

const EMERGENCY_EVENT_RE =
  /(?:^|[_:-])(emergency|security_breaker|security_circuit_breaker|hack_alert|hacked|fake_ca|phishing_alert|scam_breaker)(?:$|[_:-])/i;
const LIVE_ALARM_EVENT_RE =
  /(?:^|[_:-])(milestone_alarm_live|live_alarm|event_live_alarm|milestone_live|countdown_live)(?:$|[_:-])/i;

interface InflightSlot {
  reservedAtMs: number;
  eventType: string;
}

const inflightByDb = new WeakMap<DatabaseSync, Map<string, InflightSlot>>();

function getInflightMap(db: DatabaseSync): Map<string, InflightSlot> {
  let m = inflightByDb.get(db);
  if (!m) {
    m = new Map();
    inflightByDb.set(db, m);
  }
  return m;
}

function normHandle(raw: string): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export function isEmergencySecurityBreaker(opts: {
  eventType?: string;
  topic?: string;
  priority?: string;
  securityBreaker?: boolean;
}): boolean {
  if (opts.securityBreaker === true) return true;
  const p = String(opts.priority || '').trim().toLowerCase();
  if (p === 'emergency' || p === 'security_breaker' || p === 'critical_security') return true;
  return EMERGENCY_EVENT_RE.test(String(opts.eventType || '')) || EMERGENCY_EVENT_RE.test(String(opts.topic || ''));
}

export function isExactLiveEventAlarm(opts: {
  eventType?: string;
  topic?: string;
  bucket?: string;
  isLiveStart?: boolean;
}): boolean {
  if (opts.isLiveStart === true) return true;
  const et = String(opts.eventType || '').toLowerCase();
  const tp = String(opts.topic || '').toLowerCase();
  const bk = String(opts.bucket || '').toLowerCase();
  if (LIVE_ALARM_EVENT_RE.test(et) || LIVE_ALARM_EVENT_RE.test(tp)) return true;
  if ((et.includes('milestone') || tp.includes('milestone')) && (bk === 'live' || bk === 't0')) return true;
  return false;
}

export interface CooldownSlotResult {
  allowed: boolean;
  suppressed: boolean;
  reserved: boolean;
  projectHandle: string;
  reason?: string;
  bypassReason?: string | null;
  elapsedMs?: number;
  remainingMs: number;
  release: () => void;
}

export function acquireProjectPushCooldownSlot(
  appDb: DatabaseSync,
  opts: {
    projectHandle: string;
    eventType?: string;
    topic?: string;
    priority?: string;
    securityBreaker?: boolean;
    bucket?: string;
    isLiveStart?: boolean;
    nowMs?: number;
    cooldownMs?: number;
    hardBurstLockMs?: number;
    liveAlarmMinGapMs?: number;
    dryRun?: boolean;
  }
): CooldownSlotResult {
  const ph = normHandle(opts.projectHandle);
  const et = String(opts.eventType || 'alpha_alert').trim().toLowerCase();
  const tp = String(opts.topic || '').trim().toLowerCase();
  const clockMs = opts.nowMs ?? Date.now();
  const cooldownMs = opts.cooldownMs ?? GLOBAL_PROJECT_COOLDOWN_MS;
  const hardBurstLockMs = opts.hardBurstLockMs ?? HARD_BURST_LOCK_MS;
  const liveAlarmMinGapMs = opts.liveAlarmMinGapMs ?? LIVE_ALARM_MIN_GAP_MS;

  if (!ph || ph === 'global' || opts.dryRun || et === 'delivery_test') {
    return { allowed: true, suppressed: false, reserved: false, projectHandle: ph, reason: 'skipped_scope', remainingMs: 0, release: () => {} };
  }

  const inflightMap = getInflightMap(appDb);
  const inflightEntry = inflightMap.get(ph);
  const dbRow = appDb.prepare(`SELECT * FROM project_push_cooldowns WHERE project_handle = ?`).get(ph) as
    | { last_pushed_ms?: number; burst_lock_until_ms?: number; last_event_type?: string }
    | undefined;

  let latestMs: number | null = null;
  if (dbRow && Number.isFinite(Number(dbRow.last_pushed_ms))) {
    latestMs = Number(dbRow.last_pushed_ms);
  }
  if (inflightEntry && (latestMs === null || inflightEntry.reservedAtMs >= latestMs)) {
    latestMs = inflightEntry.reservedAtMs;
  }

  const emergency = isEmergencySecurityBreaker(opts);
  const liveAlarm = isExactLiveEventAlarm(opts);

  if (latestMs !== null) {
    const elapsedMs = clockMs - latestMs;

    // 1. Hard 1-minute burst lock (0 exemptions, prevents multi-fire storms)
    if (elapsedMs < hardBurstLockMs && elapsedMs >= -hardBurstLockMs) {
      return {
        allowed: false,
        suppressed: true,
        reserved: false,
        projectHandle: ph,
        reason: 'hard_burst_1m_lock',
        elapsedMs: Math.max(0, elapsedMs),
        remainingMs: Math.max(0, cooldownMs - Math.max(0, elapsedMs)),
        release: () => {},
      };
    }

    // 2. 1m .. 30m global per-project cooldown window
    if (elapsedMs >= 0 && elapsedMs < cooldownMs) {
      if (emergency) {
        const token: InflightSlot = { reservedAtMs: clockMs, eventType: et };
        inflightMap.set(ph, token);
        return {
          allowed: true,
          suppressed: false,
          reserved: true,
          bypassReason: 'emergency_security_breaker',
          projectHandle: ph,
          elapsedMs,
          remainingMs: 0,
          release: () => { if (inflightMap.get(ph) === token) inflightMap.delete(ph); },
        };
      }
      if (liveAlarm && elapsedMs >= liveAlarmMinGapMs) {
        const token: InflightSlot = { reservedAtMs: clockMs, eventType: et };
        inflightMap.set(ph, token);
        return {
          allowed: true,
          suppressed: false,
          reserved: true,
          bypassReason: 'exact_live_alarm_5m_gap',
          projectHandle: ph,
          elapsedMs,
          remainingMs: 0,
          release: () => { if (inflightMap.get(ph) === token) inflightMap.delete(ph); },
        };
      }
      return {
        allowed: false,
        suppressed: true,
        reserved: false,
        projectHandle: ph,
        reason: liveAlarm ? 'live_alarm_min_5m_gap_not_met' : 'global_30m_project_cooldown',
        elapsedMs,
        remainingMs: cooldownMs - elapsedMs,
        release: () => {},
      };
    }
  }

  const token: InflightSlot = { reservedAtMs: clockMs, eventType: et };
  inflightMap.set(ph, token);
  return {
    allowed: true,
    suppressed: false,
    reserved: true,
    bypassReason: null,
    projectHandle: ph,
    remainingMs: 0,
    release: () => { if (inflightMap.get(ph) === token) inflightMap.delete(ph); },
  };
}

export function recordProjectPushDelivered(
  appDb: DatabaseSync,
  opts: { projectHandle: string; eventType?: string; topic?: string; title?: string; nowMs?: number }
): boolean {
  const ph = normHandle(opts.projectHandle);
  if (!ph || ph === 'global') return false;
  const clockMs = opts.nowMs ?? Date.now();
  const nowIso = new Date(clockMs).toISOString();
  const burstUntilMs = clockMs + HARD_BURST_LOCK_MS;

  appDb.prepare(`
    INSERT INTO project_push_cooldowns (
      project_handle, last_pushed_at, last_pushed_ms, burst_lock_until_ms,
      last_event_type, last_topic, last_title, suppressed_count, last_suppressed_at,
      merged_events_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', '[]', ?)
    ON CONFLICT(project_handle) DO UPDATE SET
      last_pushed_at = excluded.last_pushed_at,
      last_pushed_ms = excluded.last_pushed_ms,
      burst_lock_until_ms = excluded.burst_lock_until_ms,
      last_event_type = excluded.last_event_type,
      last_topic = excluded.last_topic,
      last_title = excluded.last_title,
      updated_at = excluded.updated_at
  `).run(
    ph,
    nowIso,
    clockMs,
    burstUntilMs,
    String(opts.eventType || 'alpha_alert').toLowerCase(),
    String(opts.topic || '').toLowerCase(),
    String(opts.title || '').slice(0, 140),
    nowIso
  );
  return true;
}

export function recordProjectPushSuppressed(
  appDb: DatabaseSync,
  opts: { projectHandle: string; eventType?: string; topic?: string; title?: string; reason?: string; nowMs?: number }
): boolean {
  const ph = normHandle(opts.projectHandle);
  if (!ph || ph === 'global') return false;
  const nowIso = new Date(opts.nowMs ?? Date.now()).toISOString();
  const row = appDb.prepare(`SELECT suppressed_count, merged_events_json FROM project_push_cooldowns WHERE project_handle = ?`).get(ph) as
    | { suppressed_count?: number; merged_events_json?: string }
    | undefined;
  if (!row) return false;

  let merged: unknown[] = [];
  try {
    const parsed = JSON.parse(String(row.merged_events_json || '[]'));
    if (Array.isArray(parsed)) merged = parsed;
  } catch { /* ignore */ }
  merged.push({
    event_type: String(opts.eventType || 'alpha_alert'),
    topic: String(opts.topic || ''),
    title: String(opts.title || '').slice(0, 120),
    reason: opts.reason || 'global_30m_project_cooldown',
    suppressed_at: nowIso,
  });

  appDb.prepare(`
    UPDATE project_push_cooldowns
    SET suppressed_count = suppressed_count + 1,
        last_suppressed_at = ?,
        merged_events_json = ?,
        updated_at = ?
    WHERE project_handle = ?
  `).run(nowIso, JSON.stringify(merged.slice(-20)), nowIso, ph);
  return true;
}
