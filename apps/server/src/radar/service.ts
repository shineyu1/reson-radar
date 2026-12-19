/**
 * Track A: RadarService — SWR Read Cache, 24h Dedupe Ingest, Sync Lock & Soft Archive.
 * - Uses `withDbReadCache` / `invalidateDbReadCache` for <1ms SWR reads.
 * - Strictly NO DELETE / DROP statements.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { invalidateDbReadCache, withDbReadCache } from '../domain/read-cache.js';
import type { AuthContext } from '../middleware/auth-context.js';
import { enrichRadarEvent, sanitizeRadarEventForViewer } from './enrichment.js';
import { ensureRadarTables } from './schema.js';
import { runSourcesSync } from './sync-runner.js';
import {
  RADAR_CATEGORIES,
  type RadarEventDraft,
  type RadarEventItem,
  type RadarEventListFilter,
  type RadarEventsResponse,
  type RadarSeverity,
  type RadarSourceCategory,
  type RadarSourceCategorySummary,
  type RadarSourceHealth,
  type RadarSourceRecord,
  type RadarSourcesSnapshot,
  type RadarSyncResult,
} from './types.js';

const DEDUPE_WINDOW_MS = 24 * 60 * 60 * 1000;
const FREE_MAX_EVENTS = 10;

interface RadarSourceDbRow {
  id: string;
  name: string;
  category: RadarSourceCategory;
  chain: string;
  endpoint_url: string;
  enabled: number;
  health: RadarSourceHealth;
  last_sync_at: string;
  last_error: string;
  items_last_sync: number;
  total_events: number;
  updated_at: string;
}

interface RadarEventDbRow {
  id: string;
  source_id: string;
  source_name?: string;
  category: RadarSourceCategory;
  chain: string;
  symbol: string;
  title: string;
  summary: string;
  token_ca: string;
  project_handle: string;
  url: string;
  severity: RadarSeverity;
  dedupe_key: string;
  smart_resonance_count: number;
  rename_risk: number;
  rename_evidence: string;
  status: 'active' | 'archived';
  occurred_at: string;
  created_at: string;
}

export interface RadarServiceOptions {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
}

export class RadarService {
  private readonly intelDb: DatabaseSync;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly nowFn: () => number;
  private syncInFlight: Promise<RadarSyncResult> | null = null;

  constructor(opts: RadarServiceOptions) {
    this.intelDb = opts.intelDb;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.nowFn = opts.nowFn ?? (() => Date.now());
    ensureRadarTables(this.intelDb, this.nowFn());
  }

  getSourcesSnapshot(): RadarSourcesSnapshot {
    const nowMs = this.nowFn();
    return withDbReadCache(this.intelDb, 'radar:sources:v1', 15_000, nowMs, () => {
      const rows = this.intelDb
        .prepare(`SELECT * FROM radar_sources ORDER BY category ASC, id ASC`)
        .all() as unknown as RadarSourceDbRow[];

      const sources: RadarSourceRecord[] = rows.map((r) => ({
        id: r.id,
        name: r.name,
        category: r.category,
        chain: r.chain,
        endpoint_url: r.endpoint_url,
        enabled: Number(r.enabled) === 1,
        health: r.health,
        last_sync_at: r.last_sync_at || '',
        last_error: r.last_error || '',
        items_last_sync: Number(r.items_last_sync || 0),
        total_events: Number(r.total_events || 0),
        updated_at: r.updated_at || '',
      }));

      let lastSyncAt = '';
      const categories: RadarSourceCategorySummary[] = RADAR_CATEGORIES.map((cat) => {
        const list = sources.filter((s) => s.category === cat.id);
        const running = list.filter((s) => s.health === 'running').length;
        const syncing = list.filter((s) => s.health === 'syncing').length;
        const degraded = list.filter((s) => s.health === 'degraded').length;
        const idle = list.filter((s) => s.health === 'idle').length;
        const health: RadarSourceHealth =
          syncing > 0 ? 'syncing' : running > 0 ? 'running' : degraded > 0 ? 'degraded' : 'idle';
        return {
          category: cat.id,
          label_zh: cat.label_zh,
          label_en: cat.label_en,
          total: list.length,
          running,
          syncing,
          degraded,
          idle,
          health,
        };
      });

      for (const s of sources) {
        if (s.last_sync_at && s.last_sync_at > lastSyncAt) lastSyncAt = s.last_sync_at;
      }

      return {
        sources,
        categories,
        summary: {
          total: sources.length,
          running: sources.filter((s) => s.health === 'running').length,
          syncing: sources.filter((s) => s.health === 'syncing').length,
          degraded: sources.filter((s) => s.health === 'degraded').length,
          idle: sources.filter((s) => s.health === 'idle').length,
          last_sync_at: lastSyncAt,
        },
      };
    });
  }

  listEvents(
    filter: RadarEventListFilter,
    auth: Pick<AuthContext, 'is_pro' | 'is_owner'>
  ): RadarEventsResponse {
    const nowMs = this.nowFn();
    const isProOrOwner = Boolean(auth.is_pro || auth.is_owner);
    const requestedLimit = Math.max(1, Math.min(120, Number(filter.limit || 50)));
    const effectiveLimit = isProOrOwner ? requestedLimit : Math.min(FREE_MAX_EVENTS, requestedLimit);

    const rawSnapshot = withDbReadCache(this.intelDb, 'radar:events:active:v1', 8_000, nowMs, () => {
      const rows = this.intelDb
        .prepare(`
          SELECT e.*, COALESCE(s.name, e.source_id) AS source_name
          FROM radar_events e
          LEFT JOIN radar_sources s ON s.id = e.source_id
          WHERE e.status = 'active'
          ORDER BY e.occurred_at DESC, e.created_at DESC
          LIMIT 300
        `)
        .all() as unknown as RadarEventDbRow[];

      const countsByCategory: Record<RadarSourceCategory, number> = {
        launchpad_bsc: 0,
        launchpad_sol: 0,
        launchpad_evm: 0,
        dex_new_pool: 0,
        geek_early_clue: 0,
        cex_announcement: 0,
      };

      const enriched: RadarEventItem[] = rows.map((r) => {
        countsByCategory[r.category] = (countsByCategory[r.category] || 0) + 1;
        const graph = enrichRadarEvent(this.intelDb, {
          projectHandle: r.project_handle,
          tokenCa: r.token_ca,
          symbol: r.symbol,
        });
        return {
          id: r.id,
          source_id: r.source_id,
          source_name: r.source_name || r.source_id,
          category: r.category,
          chain: r.chain,
          symbol: r.symbol,
          title: r.title,
          summary: r.summary,
          token_ca: r.token_ca,
          project_handle: r.project_handle || graph.matched_project_handle,
          matched_project_handle: graph.matched_project_handle || r.project_handle,
          url: r.url,
          severity: r.severity,
          dedupe_key: r.dedupe_key,
          smart_resonance_count: Math.max(Number(r.smart_resonance_count || 0), graph.smart_resonance_count),
          endorsement_labels: graph.endorsement_labels,
          smart_endorser_handles: graph.smart_endorser_handles,
          rename_risk: Boolean(r.rename_risk) || graph.rename_risk,
          rename_evidence: r.rename_evidence || graph.rename_evidence,
          status: r.status,
          occurred_at: r.occurred_at,
          created_at: r.created_at,
        };
      });

      return { enriched, countsByCategory };
    });

    const qLower = String(filter.q || '').trim().toLowerCase();
    const chainLower = String(filter.chain || 'all').trim().toLowerCase();
    const filtered = rawSnapshot.enriched.filter((item) => {
      if (filter.category && filter.category !== 'all' && item.category !== filter.category) return false;
      if (chainLower && chainLower !== 'all' && item.chain.toLowerCase() !== chainLower) return false;
      if (filter.severity && filter.severity !== 'all' && item.severity !== filter.severity) return false;
      if (filter.onlyResonant && item.smart_resonance_count <= 0) return false;
      if (qLower) {
        const hay = `${item.symbol} ${item.title} ${item.summary} ${item.token_ca} ${item.project_handle}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });

    return {
      items: filtered
        .slice(0, effectiveLimit)
        .map((item) => sanitizeRadarEventForViewer(item, isProOrOwner, nowMs)),
      total_active: filtered.length,
      is_pro: isProOrOwner,
      free_limit_applied: !isProOrOwner,
      counts_by_category: rawSnapshot.countsByCategory,
      server_time: new Date(nowMs).toISOString(),
    };
  }

  ingestEvents(
    drafts: RadarEventDraft[],
    nowMs = this.nowFn()
  ): { inserted: number; deduped: number; insertedIds: string[] } {
    if (!drafts.length) return { inserted: 0, deduped: 0, insertedIds: [] };

    const nowIso = new Date(nowMs).toISOString();
    const cutoffIso = new Date(nowMs - DEDUPE_WINDOW_MS).toISOString();

    const checkStmt = this.intelDb.prepare(`
      SELECT id FROM radar_events WHERE dedupe_key = ? AND created_at >= ? LIMIT 1
    `);
    const insertStmt = this.intelDb.prepare(`
      INSERT INTO radar_events (
        id, source_id, category, chain, symbol, title, summary,
        token_ca, project_handle, url, severity, dedupe_key,
        smart_resonance_count, rename_risk, rename_evidence,
        status, occurred_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?)
    `);

    const seenInBatch = new Set<string>();
    let inserted = 0;
    let deduped = 0;
    const insertedIds: string[] = [];

    for (const draft of drafts) {
      const key = String(draft.dedupe_key || '').trim().toLowerCase();
      if (!key) continue;
      if (seenInBatch.has(key) || (checkStmt.get(key, cutoffIso) as { id?: string } | undefined)?.id) {
        deduped += 1;
        continue;
      }

      const graph = enrichRadarEvent(this.intelDb, {
        projectHandle: draft.project_handle,
        tokenCa: draft.token_ca,
        symbol: draft.symbol,
      });

      const id = `rad_${crypto.randomBytes(8).toString('hex')}`;
      const occurredAt =
        draft.occurred_at && !Number.isNaN(Date.parse(draft.occurred_at))
          ? new Date(draft.occurred_at).toISOString()
          : nowIso;

      insertStmt.run(
        id,
        draft.source_id,
        draft.category,
        String(draft.chain || 'multi').toLowerCase(),
        String(draft.symbol || '').slice(0, 32),
        String(draft.title || '').slice(0, 200),
        String(draft.summary || '').slice(0, 400),
        String(draft.token_ca || '').trim(),
        graph.matched_project_handle || String(draft.project_handle || '').trim().toLowerCase(),
        String(draft.url || '').trim(),
        draft.severity,
        key,
        graph.smart_resonance_count,
        graph.rename_risk ? 1 : 0,
        graph.rename_evidence,
        occurredAt,
        nowIso,
        nowIso
      );
      seenInBatch.add(key);
      inserted += 1;
      insertedIds.push(id);
    }

    if (inserted > 0) invalidateDbReadCache(this.intelDb, 'radar:');
    return { inserted, deduped, insertedIds };
  }

  async syncSources(sourceIds?: string[], timeoutMs?: number): Promise<RadarSyncResult> {
    if (this.syncInFlight) {
      return {
        synced_at: new Date(this.nowFn()).toISOString(),
        sources_attempted: 0,
        total_fetched: 0,
        total_inserted: 0,
        total_deduped: 0,
        outcomes: [],
        skipped_reason: 'sync_already_in_progress',
      };
    }

    const snap = this.getSourcesSnapshot();
    const idFilter = sourceIds?.length ? new Set(sourceIds) : null;
    const targets = snap.sources.filter((s) => s.enabled && (!idFilter || idFilter.has(s.id)));

    const run = runSourcesSync(
      {
        intelDb: this.intelDb,
        fetchFn: this.fetchFn,
        nowFn: this.nowFn,
        ingestEvents: (drafts, ts) => this.ingestEvents(drafts, ts),
      },
      targets,
      timeoutMs
    );
    this.syncInFlight = run;
    try {
      return await run;
    } finally {
      this.syncInFlight = null;
    }
  }

  /** Soft archive only — strictly NO DELETE / DROP. */
  archiveEvent(id: string): { archived: boolean; id: string; status: 'archived' } | null {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const nowIso = new Date(this.nowFn()).toISOString();
    const res = this.intelDb
      .prepare(`UPDATE radar_events SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(nowIso, cleanId);
    if (!res.changes) return null;
    invalidateDbReadCache(this.intelDb, 'radar:');
    return { archived: true, id: cleanId, status: 'archived' };
  }
}
