/**
 * Launchpad Radar SQLite Store (`intel.db`: `launchpad_watch_states`, `launchpad_mode_events`).
 * Pure read/write repository with idempotent schema initialization.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { classifyLaunchpadEventKind, type LaunchpadEventKind, type LaunchpadMonitoringTier } from '@reson/core';
import { ensureLaunchpadRadarSchema, toUtcIsoTimestamp } from '@reson/db';

export type LaunchpadHealthStatus = 'ok' | 'degraded' | 'rate_limited' | 'idle';
export type LaunchpadSourceChannel = 'x_official' | 'x_founder' | 'api_probe' | 'github' | 'site_diff';
export type LaunchpadEventStage = 'teaser' | 'live';

export interface LaunchpadWatchStateRecord {
  launchpad_id: string; last_x_polled_at: string; last_tweet_id: string; last_tweet_at: string;
  last_probe_polled_at: string; probe_snapshots_json: string; health_status: LaunchpadHealthStatus;
  last_error: string; avatar_url: string; monitoring_tier?: LaunchpadMonitoringTier | string;
  last_success_at?: string; rate_limit_until?: string; is_stale?: number; probe_history_json?: string;
  updated_at: string;
}

export interface LaunchpadModeEventRecord {
  id: string; launchpad_id: string; chain: string; source_channel: LaunchpadSourceChannel;
  event_stage: LaunchpadEventStage; event_kind?: LaunchpadEventKind | string; mode_name: string;
  summary_zh: string; raw_text: string; source_url: string; signal_pool_id: string;
  published_at: string; detected_at: string; received_at?: string; first_visible_at?: string;
  is_historical_backfill?: number; evidence_tier?: string; dedup_key: string;
}

export interface UpsertWatchStatePatch {
  launchpad_id: string; last_x_polled_at?: string; last_tweet_id?: string; last_tweet_at?: string;
  last_probe_polled_at?: string; probe_snapshots_json?: string; health_status?: LaunchpadHealthStatus;
  last_error?: string; avatar_url?: string; monitoring_tier?: LaunchpadMonitoringTier | string;
  last_success_at?: string; rate_limit_until?: string; is_stale?: number; probe_history_json?: string;
  updated_at: string;
}

export interface InsertModeEventInput {
  id?: string; launchpad_id: string; chain: string; source_channel: LaunchpadSourceChannel;
  event_stage: LaunchpadEventStage; event_kind?: LaunchpadEventKind; mode_name: string;
  summary_zh: string; raw_text?: string; source_url?: string; signal_pool_id?: string;
  published_at?: string; detected_at: string; received_at?: string; first_visible_at?: string;
  is_historical_backfill?: number; evidence_tier?: string; dedup_key: string;
}

export interface ListModeEventsQuery {
  chain?: string;
  launchpadId?: string;
  stage?: string;
  days?: number;
  nowMs?: number;
  limit?: number;
}

export interface Launchpad7dStats {
  events_7d_count: number;
  live_7d_count: number;
  teaser_7d_count: number;
  by_launchpad: Map<string, number>;
  by_chain: Map<string, number>;
}

const DEFAULT_STATE = (id: string): LaunchpadWatchStateRecord => ({
  launchpad_id: id,
  last_x_polled_at: '',
  last_tweet_id: '',
  last_tweet_at: '',
  last_probe_polled_at: '',
  probe_snapshots_json: '{}',
  health_status: 'idle',
  last_error: '',
  avatar_url: '',
  monitoring_tier: 'standard',
  last_success_at: '',
  rate_limit_until: '',
  is_stale: 0,
  probe_history_json: '[]',
  updated_at: '',
});

export function resolveLaunchpadAvatarUrl(
  watchAvatar: string | null | undefined,
  xHandle: string | null | undefined,
  projectAvatarMap: ReadonlyMap<string, string>,
): string {
  const direct = String(watchAvatar || '').trim();
  if (direct) return direct;
  const handleLower = String(xHandle || '').trim().replace(/^@+/, '').toLowerCase();
  if (handleLower) {
    const fallback = projectAvatarMap.get(handleLower);
    if (fallback) return fallback;
  }
  return '';
}

export class LaunchpadRadarStore {
  constructor(private readonly db: DatabaseSync) {
    ensureLaunchpadRadarSchema(db);
  }

  getWatchState(launchpadId: string): LaunchpadWatchStateRecord {
    const row = this.db
      .prepare(`SELECT * FROM launchpad_watch_states WHERE launchpad_id = ? LIMIT 1`)
      .get(launchpadId) as unknown as LaunchpadWatchStateRecord | undefined;
    return row ? { ...row, avatar_url: String(row.avatar_url || '') } : DEFAULT_STATE(launchpadId);
  }

  getAllWatchStates(): Map<string, LaunchpadWatchStateRecord> {
    const rows = this.db
      .prepare(`SELECT * FROM launchpad_watch_states`)
      .all() as unknown as LaunchpadWatchStateRecord[];
    const map = new Map<string, LaunchpadWatchStateRecord>();
    for (const row of rows) {
      map.set(row.launchpad_id, { ...row, avatar_url: String(row.avatar_url || '') });
    }
    return map;
  }

  resolveProjectAvatarMap(handles: ReadonlyArray<string>): Map<string, string> {
    const unique = Array.from(
      new Set(
        handles
          .map((h) => String(h || '').trim().replace(/^@+/, '').toLowerCase())
          .filter(Boolean),
      ),
    );
    const map = new Map<string, string>();
    if (unique.length === 0) return map;
    try {
      const placeholders = unique.map(() => '?').join(', ');
      const rows = this.db
        .prepare(`
          SELECT LOWER(handle) AS handle_lower, avatar_url
          FROM projects
          WHERE LOWER(handle) IN (${placeholders})
            AND COALESCE(TRIM(avatar_url), '') != ''
        `)
        .all(...unique) as Array<{ handle_lower?: string; avatar_url?: string }>;
      for (const row of rows) {
        const key = String(row.handle_lower || '').trim().toLowerCase();
        const url = String(row.avatar_url || '').trim();
        if (key && url && !map.has(key)) map.set(key, url);
      }
    } catch {
      /* projects table absent in minimal standalone DBs */
    }
    return map;
  }

  upsertWatchState(patch: UpsertWatchStatePatch): LaunchpadWatchStateRecord {
    const prev = this.getWatchState(patch.launchpad_id);
    const incomingAvatar = patch.avatar_url !== undefined ? String(patch.avatar_url || '').trim() : '';
    const next: LaunchpadWatchStateRecord = {
      launchpad_id: patch.launchpad_id,
      last_x_polled_at: patch.last_x_polled_at ?? prev.last_x_polled_at,
      last_tweet_id: patch.last_tweet_id ?? prev.last_tweet_id,
      last_tweet_at: patch.last_tweet_at ?? prev.last_tweet_at,
      last_probe_polled_at: patch.last_probe_polled_at ?? prev.last_probe_polled_at,
      probe_snapshots_json: patch.probe_snapshots_json ?? prev.probe_snapshots_json,
      health_status: patch.health_status ?? prev.health_status,
      last_error: patch.last_error !== undefined ? patch.last_error : prev.last_error,
      avatar_url: incomingAvatar || prev.avatar_url || '',
      monitoring_tier: patch.monitoring_tier ?? prev.monitoring_tier ?? 'standard',
      last_success_at: patch.last_success_at !== undefined ? patch.last_success_at : (prev.last_success_at || ''),
      rate_limit_until: patch.rate_limit_until !== undefined ? patch.rate_limit_until : (prev.rate_limit_until || ''),
      is_stale: patch.is_stale !== undefined ? patch.is_stale : (prev.is_stale ?? 0),
      probe_history_json: patch.probe_history_json ?? prev.probe_history_json ?? '[]',
      updated_at: patch.updated_at,
    };

    this.db
      .prepare(`
        INSERT INTO launchpad_watch_states (
          launchpad_id, last_x_polled_at, last_tweet_id, last_tweet_at,
          last_probe_polled_at, probe_snapshots_json, health_status, last_error, avatar_url,
          monitoring_tier, last_success_at, rate_limit_until, is_stale, probe_history_json, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(launchpad_id) DO UPDATE SET
          last_x_polled_at = excluded.last_x_polled_at,
          last_tweet_id = excluded.last_tweet_id,
          last_tweet_at = excluded.last_tweet_at,
          last_probe_polled_at = excluded.last_probe_polled_at,
          probe_snapshots_json = excluded.probe_snapshots_json,
          health_status = excluded.health_status,
          last_error = excluded.last_error,
          avatar_url = excluded.avatar_url,
          monitoring_tier = excluded.monitoring_tier,
          last_success_at = excluded.last_success_at,
          rate_limit_until = excluded.rate_limit_until,
          is_stale = excluded.is_stale,
          probe_history_json = excluded.probe_history_json,
          updated_at = excluded.updated_at
      `)
      .run(
        next.launchpad_id,
        next.last_x_polled_at,
        next.last_tweet_id,
        next.last_tweet_at,
        next.last_probe_polled_at,
        next.probe_snapshots_json,
        next.health_status,
        next.last_error,
        next.avatar_url,
        next.monitoring_tier || 'standard',
        next.last_success_at || '',
        next.rate_limit_until || '',
        Number(next.is_stale ?? 0),
        next.probe_history_json || '[]',
        next.updated_at,
      );

    return next;
  }

  getEventByDedupKey(dedupKey: string): LaunchpadModeEventRecord | null {
    const row = this.db
      .prepare(`SELECT * FROM launchpad_mode_events WHERE dedup_key = ? LIMIT 1`)
      .get(dedupKey) as unknown as LaunchpadModeEventRecord | undefined;
    return row ? { ...row } : null;
  }

  insertModeEventIfNew(input: InsertModeEventInput): { inserted: boolean; event: LaunchpadModeEventRecord } {
    const existing = this.getEventByDedupKey(input.dedup_key);
    if (existing) return { inserted: false, event: existing };

    const id = input.id || `lme_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const detectedAt = toUtcIsoTimestamp(input.detected_at, new Date().toISOString());
    const publishedAt = input.published_at ? toUtcIsoTimestamp(input.published_at, '') : '';
    const receivedAt = input.received_at !== undefined
      ? (input.received_at ? toUtcIsoTimestamp(input.received_at, '') : '')
      : detectedAt;
    const eventKind = classifyLaunchpadEventKind({
      event_kind: input.event_kind,
      event_stage: input.event_stage,
      source_channel: input.source_channel,
      mode_name: input.mode_name,
      summary_zh: input.summary_zh,
      raw_text: input.raw_text,
    });
    this.db
      .prepare(`
        INSERT OR IGNORE INTO launchpad_mode_events (
          id, launchpad_id, chain, source_channel, event_stage, event_kind,
          mode_name, summary_zh, raw_text, source_url, signal_pool_id,
          published_at, detected_at, received_at, first_visible_at, is_historical_backfill, evidence_tier, dedup_key
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        input.launchpad_id,
        input.chain,
        input.source_channel,
        input.event_stage,
        eventKind,
        input.mode_name,
        input.summary_zh,
        input.raw_text || '',
        input.source_url || '',
        input.signal_pool_id || '',
        publishedAt,
        detectedAt,
        receivedAt,
        input.first_visible_at || detectedAt,
        Number(input.is_historical_backfill ?? 0),
        input.evidence_tier || (input.source_channel === 'api_probe' ? 'tier1_official_or_mainnet' : 'tier2_ecosystem_or_probe'),
        input.dedup_key,
      );

    const saved = this.getEventByDedupKey(input.dedup_key)!;
    return { inserted: saved.id === id, event: saved };
  }

  updateEventSignalPoolId(eventId: string, signalPoolId: string): void {
    this.db
      .prepare(`UPDATE launchpad_mode_events SET signal_pool_id = ? WHERE id = ?`)
      .run(signalPoolId, eventId);
  }

  listEvents(query: ListModeEventsQuery = {}): LaunchpadModeEventRecord[] {
    const where: string[] = [];
    const params: Array<string | number> = [];

    const chain = String(query.chain || '').trim().toLowerCase();
    if (chain && chain !== 'all') {
      where.push(`LOWER(chain) = ?`);
      params.push(chain);
    }
    const lpId = String(query.launchpadId || '').trim().toLowerCase();
    if (lpId) {
      where.push(`LOWER(launchpad_id) = ?`);
      params.push(lpId);
    }
    const stage = String(query.stage || '').trim().toLowerCase();
    if (stage === 'migration') {
      where.push(`event_kind = 'rule_or_migration'`);
    } else if (stage === 'live') {
      where.push(`event_stage = 'live' AND COALESCE(event_kind, '') != 'rule_or_migration'`);
    } else if (stage === 'teaser') {
      where.push(`event_stage = 'teaser' AND COALESCE(event_kind, '') != 'rule_or_migration'`);
    }
    const rawDays = Number(query.days);
    if (Number.isFinite(rawDays) && rawDays > 0) {
      const clampedDays = Math.max(1, Math.min(365, Math.floor(rawDays)));
      const sinceIso = new Date((query.nowMs ?? Date.now()) - clampedDays * 86_400_000).toISOString();
      where.push(`COALESCE(NULLIF(published_at, ''), detected_at) >= ?`);
      params.push(sinceIso);
    }

    const limit = Math.max(1, Math.min(200, Number(query.limit ?? 50) || 50));
    const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    return this.db
      .prepare(
        `SELECT * FROM launchpad_mode_events ${clause}
         ORDER BY COALESCE(NULLIF(published_at, ''), detected_at) DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit) as unknown as LaunchpadModeEventRecord[];
  }

  getLatestEventsByLaunchpad(): Map<string, LaunchpadModeEventRecord> {
    const rows = this.db
      .prepare(
        `SELECT * FROM launchpad_mode_events
         ORDER BY COALESCE(NULLIF(published_at, ''), detected_at) DESC, id DESC
         LIMIT 500`,
      )
      .all() as unknown as LaunchpadModeEventRecord[];
    const map = new Map<string, LaunchpadModeEventRecord>();
    for (const row of rows) {
      if (!map.has(row.launchpad_id)) map.set(row.launchpad_id, { ...row });
    }
    return map;
  }

  get7dStats(nowMs: number): Launchpad7dStats {
    const sinceIso = new Date(nowMs - 7 * 86_400_000).toISOString();
    const rows = this.db
      .prepare(
        `SELECT launchpad_id, chain, event_stage
         FROM launchpad_mode_events
         WHERE COALESCE(NULLIF(published_at, ''), detected_at) >= ?`,
      )
      .all(sinceIso) as Array<{ launchpad_id: string; chain: string; event_stage: string }>;

    const byLaunchpad = new Map<string, number>();
    const byChain = new Map<string, number>();
    let liveCount = 0;
    let teaserCount = 0;

    for (const r of rows) {
      byLaunchpad.set(r.launchpad_id, (byLaunchpad.get(r.launchpad_id) || 0) + 1);
      byChain.set(r.chain, (byChain.get(r.chain) || 0) + 1);
      if (r.event_stage === 'live') liveCount += 1;
      else teaserCount += 1;
    }

    return {
      events_7d_count: rows.length,
      live_7d_count: liveCount,
      teaser_7d_count: teaserCount,
      by_launchpad: byLaunchpad,
      by_chain: byChain,
    };
  }
}
