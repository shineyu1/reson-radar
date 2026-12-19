/**
 * Dynamic `chain_rosters` Repository.
 * ZERO hardcoded 3-chain cap: supports 3 initial chains (zero / robinhood / elysium)
 * and scales seamlessly to 10-20+ chains purely via DB configuration & per-chain skill files.
 */

import type { DatabaseSync } from 'node:sqlite';
import { DEFAULT_CHAIN_PATROL_HOURS, type ChainHeatTier } from '@reson/core';

export interface OfficialAnchors {
  canonicalBridgeUrl?: string;
  canonicalBridgeContract?: string;
  officialRpcUrls: string[];
  explorerUrls: string[];
  nativeGasSymbol: string;
  officialWrappedAssets: Array<{ symbol: string; address?: string; note?: string }>;
  officialSiteUrl?: string;
  officialXHandle?: string;
}

export interface ChainRosterRecord {
  slug: string;
  displayName: string;
  displayNameZh: string;
  chainId: number | null;
  heatTier: ChainHeatTier;
  patrolIntervalHours: number;
  status: 'active' | 'paused' | 'archived';
  skillFilePath: string;
  l1OfficialHandles: string[];
  l2ProtocolHandles: string[];
  l3HunterHandles: string[];
  officialAnchors: OfficialAnchors;
  externalFeeds: Array<Record<string, unknown>>;
  lastPatrolledAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface UpsertChainRosterInput {
  slug: string;
  displayName: string;
  displayNameZh: string;
  chainId?: number | null;
  heatTier?: ChainHeatTier;
  patrolIntervalHours?: number;
  status?: 'active' | 'paused' | 'archived';
  skillFilePath?: string;
  l1OfficialHandles?: string[];
  l2ProtocolHandles?: string[];
  l3HunterHandles?: string[];
  officialAnchors?: OfficialAnchors;
  externalFeeds?: Array<Record<string, unknown>>;
  nowIso?: string;
}

function parseJson<T>(raw: unknown, fallback: T): T {
  try {
    return JSON.parse(String(raw ?? '')) as T;
  } catch {
    return fallback;
  }
}

function mapRosterRow(row: Record<string, unknown>): ChainRosterRecord {
  return {
    slug: String(row.slug),
    displayName: String(row.display_name),
    displayNameZh: String(row.display_name_zh),
    chainId: row.chain_id === null || row.chain_id === undefined ? null : Number(row.chain_id),
    heatTier: String(row.heat_tier) as ChainHeatTier,
    patrolIntervalHours: Number(row.patrol_interval_hours),
    status: String(row.status) as 'active' | 'paused' | 'archived',
    skillFilePath: String(row.skill_file_path || ''),
    l1OfficialHandles: parseJson<string[]>(row.l1_official_handles_json, []),
    l2ProtocolHandles: parseJson<string[]>(row.l2_protocol_handles_json, []),
    l3HunterHandles: parseJson<string[]>(row.l3_hunter_handles_json, []),
    officialAnchors: parseJson<OfficialAnchors>(row.official_anchors_json, {
      officialRpcUrls: [],
      explorerUrls: [],
      nativeGasSymbol: 'ETH',
      officialWrappedAssets: [],
    }),
    externalFeeds: parseJson<Array<Record<string, unknown>>>(row.external_feeds_json, []),
    lastPatrolledAt: String(row.last_patrolled_at || ''),
    createdAt: String(row.created_at || ''),
    updatedAt: String(row.updated_at || ''),
  };
}

export class ChainRosterRepository {
  private readonly db: DatabaseSync;

  constructor(intelDb: DatabaseSync) {
    this.db = intelDb;
  }

  listRosters(opts: { status?: 'active' | 'paused' | 'archived' } = {}): ChainRosterRecord[] {
    if (opts.status) {
      const rows = this.db
        .prepare('SELECT * FROM chain_rosters WHERE status = ? ORDER BY patrol_interval_hours ASC, slug ASC')
        .all(opts.status) as Record<string, unknown>[];
      return rows.map(mapRosterRow);
    }
    const rows = this.db
      .prepare('SELECT * FROM chain_rosters ORDER BY patrol_interval_hours ASC, slug ASC')
      .all() as Record<string, unknown>[];
    return rows.map(mapRosterRow);
  }

  getRoster(slug: string): ChainRosterRecord | null {
    const clean = slug.trim().toLowerCase();
    const row = this.db
      .prepare('SELECT * FROM chain_rosters WHERE slug = ?')
      .get(clean) as Record<string, unknown> | undefined;
    return row ? mapRosterRow(row) : null;
  }

  upsertRoster(input: UpsertChainRosterInput): ChainRosterRecord {
    const slug = input.slug.trim().toLowerCase();
    if (!/^[a-z0-9_-]{2,40}$/.test(slug)) {
      throw new Error(`Invalid chain slug "${input.slug}"`);
    }
    const existing = this.getRoster(slug);
    const nowIso = input.nowIso || new Date().toISOString();
    const heatTier: ChainHeatTier = input.heatTier ?? existing?.heatTier ?? 'warm';
    const patrolHours =
      input.patrolIntervalHours ?? existing?.patrolIntervalHours ?? DEFAULT_CHAIN_PATROL_HOURS[heatTier];
    const status = input.status ?? existing?.status ?? 'active';
    const skillPath = input.skillFilePath ?? existing?.skillFilePath ?? `chains/${slug}.md`;

    const l1 = input.l1OfficialHandles ?? existing?.l1OfficialHandles ?? [];
    const l2 = input.l2ProtocolHandles ?? existing?.l2ProtocolHandles ?? [];
    const l3 = input.l3HunterHandles ?? existing?.l3HunterHandles ?? [];
    const anchors: OfficialAnchors = input.officialAnchors ?? existing?.officialAnchors ?? {
      officialRpcUrls: [],
      explorerUrls: [],
      nativeGasSymbol: 'ETH',
      officialWrappedAssets: [],
    };
    const feeds = input.externalFeeds ?? existing?.externalFeeds ?? [];

    this.db
      .prepare(
        `INSERT INTO chain_rosters (
          slug, display_name, display_name_zh, chain_id, heat_tier, patrol_interval_hours,
          status, skill_file_path, l1_official_handles_json, l2_protocol_handles_json,
          l3_hunter_handles_json, official_anchors_json, external_feeds_json,
          last_patrolled_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(slug) DO UPDATE SET
          display_name = excluded.display_name,
          display_name_zh = excluded.display_name_zh,
          chain_id = excluded.chain_id,
          heat_tier = excluded.heat_tier,
          patrol_interval_hours = excluded.patrol_interval_hours,
          status = excluded.status,
          skill_file_path = excluded.skill_file_path,
          l1_official_handles_json = excluded.l1_official_handles_json,
          l2_protocol_handles_json = excluded.l2_protocol_handles_json,
          l3_hunter_handles_json = excluded.l3_hunter_handles_json,
          official_anchors_json = excluded.official_anchors_json,
          external_feeds_json = excluded.external_feeds_json,
          updated_at = excluded.updated_at`,
      )
      .run(
        slug,
        input.displayName,
        input.displayNameZh,
        input.chainId ?? existing?.chainId ?? null,
        heatTier,
        patrolHours,
        status,
        skillPath,
        JSON.stringify(l1),
        JSON.stringify(l2),
        JSON.stringify(l3),
        JSON.stringify(anchors),
        JSON.stringify(feeds),
        existing?.lastPatrolledAt ?? '',
        existing?.createdAt ?? nowIso,
        nowIso,
      );

    return this.getRoster(slug)!;
  }

  markPatrolled(slug: string, nowIso = new Date().toISOString()): void {
    this.db
      .prepare('UPDATE chain_rosters SET last_patrolled_at = ?, updated_at = ? WHERE slug = ?')
      .run(nowIso, nowIso, slug.trim().toLowerCase());
  }

  listDueForPatrol(nowMs: number = Date.now()): ChainRosterRecord[] {
    return this.listRosters({ status: 'active' }).filter((roster) => {
      if (!roster.lastPatrolledAt) return true;
      const lastMs = Date.parse(roster.lastPatrolledAt);
      if (Number.isNaN(lastMs)) return true;
      return nowMs - lastMs >= roster.patrolIntervalHours * 3600 * 1000;
    });
  }
}
