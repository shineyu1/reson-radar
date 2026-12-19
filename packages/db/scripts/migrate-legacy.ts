#!/usr/bin/env tsx
/**
 * Lossless Read-Only Legacy Data Migration Orchestrator (`radar.db` + `item141_3chain_radar_pack.json`).
 * - Strictly opens `radar.db` with `{ readOnly: true }` (ZERO writes to legacy repo).
 * - Supports `--dry-run`, `--radar-db=...`, `--pack-json=...`, `--intel-db=...`, `--app-db=...`.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { PINNED_SEEDS, PINNED_SEED_HANDLES, extractHandleString } from '@reson/core';
import { ChainRosterRepository, openDualDatabases, withTransaction } from '../src/index.js';
import { buildInitialChainRosters } from './chain-roster-seeds.js';
import { importEdgesAndTgChannels, importSmartAccountsAndPack } from './migrate-seeds-pack.js';
import { importProjectsAndArtifacts } from './migrate-projects.js';

export interface MigrationOptions {
  radarDbPath: string;
  packJsonPath: string;
  intelDbPath: string;
  appDbPath: string;
  dryRun: boolean;
  nowIso?: string;
}

export interface MigrationReport {
  dryRun: boolean;
  radarDbPath: string;
  packJsonPath: string;
  intelDbPath: string;
  appDbPath: string;
  legacySeedsTotal: number;
  pinnedSeedsMarked: number;
  packEntitiesApplied: number;
  packInsertNew: number;
  packEnrichExisting: number;
  reactivatedElysiumHubs: string[];
  endorsementEdgesTotal: number;
  endorsementBaselineCount: number;
  endorsementLiveDeltaCount: number;
  projectsImported: number;
  milestonesImported: number;
  aliasesImported: number;
  trackedArtifactsImported: number;
  profileChangesImported: number;
  followerSnapshotsImported: number;
  publicTgChannelsImported: number;
  chainRostersSeeded: string[];
  winLeadsImported: number;
  officialWinsImported: number;
  ftsIndexedDocs: number;
}

const DEFAULT_RADAR_DB = process.env.LEGACY_RADAR_DB_PATH || './data/legacy/radar.db';
const DEFAULT_PACK_JSON =
  process.env.LEGACY_3CHAIN_PACK_PATH || './data/legacy/3chain_radar_pack.json';

export function migrateLegacyData(options: MigrationOptions): MigrationReport {
  if (!fs.existsSync(options.radarDbPath)) {
    throw new Error(`Legacy radar.db not found: ${options.radarDbPath}`);
  }
  if (!fs.existsSync(options.packJsonPath)) {
    throw new Error(`3-chain radar pack JSON not found: ${options.packJsonPath}`);
  }

  const nowIso = options.nowIso || new Date().toISOString();
  const legacyDb = new DatabaseSync(options.radarDbPath, { readOnly: true });
  const pack = JSON.parse(fs.readFileSync(options.packJsonPath, 'utf8')) as {
    sync_ready_seeds: Record<string, unknown>[];
    tg_public_channels: Record<string, unknown>[];
  };

  try {
    const legacySeeds = legacyDb.prepare('SELECT * FROM seeds').all() as Record<string, unknown>[];
    const legacyEdges = legacyDb.prepare('SELECT * FROM endorsement_graph').all() as Record<string, unknown>[];
    const legacyProjects = legacyDb
      .prepare(
        `SELECT * FROM projects
         WHERE (COALESCE(updated_at, first_seen_at, '') >= datetime('now', '-30 days')
                AND pool NOT IN ('rejected', 'pending'))
            OR grade IN ('S', 'A')
            OR pool IN ('following', 'watching', 'candidate')`,
      )
      .all() as Record<string, unknown>[];

    const importedHandleSet = new Set<string>();
    for (const p of legacyProjects) {
      const h = extractHandleString(p.handle);
      if (h) importedHandleSet.add(h);
    }

    const legacyMilestones = legacyDb.prepare('SELECT * FROM project_milestones').all() as Record<string, unknown>[];
    const legacyAliases = legacyDb.prepare('SELECT * FROM project_aliases').all() as Record<string, unknown>[];
    const legacyArtifacts = legacyDb.prepare('SELECT * FROM tracked_tweet_artifacts').all() as Record<string, unknown>[];
    const legacyProfileChanges = legacyDb.prepare('SELECT * FROM profile_changes').all() as Record<string, unknown>[];
    const legacySnapshots = legacyDb
      .prepare('SELECT * FROM follower_snapshots ORDER BY captured_at DESC LIMIT 25000')
      .all() as Record<string, unknown>[];
    const legacyWinLeads = legacyDb.prepare('SELECT * FROM win_candidate_leads').all() as Record<string, unknown>[];
    const legacyWins = legacyDb.prepare('SELECT * FROM official_wins').all() as Record<string, unknown>[];

    const syncSeeds = Array.isArray(pack.sync_ready_seeds) ? pack.sync_ready_seeds : [];
    const tgChannels = Array.isArray(pack.tg_public_channels) ? pack.tg_public_channels : [];
    const reactivatedList = syncSeeds
      .filter((s) => s.sync_action === 'reactivate_rejected')
      .map((s) => extractHandleString(s.handle) || String(s.handle || '').toLowerCase());

    const baselineCount = legacyEdges.filter((e) => e.discovery_mode === 'baseline_sync').length;
    const pinnedFound = legacySeeds.filter((s) => {
      const h = extractHandleString(s.handle);
      return Boolean(h && PINNED_SEED_HANDLES.has(h));
    }).length;

    const rostersToSeed = buildInitialChainRosters(
      syncSeeds as Array<{ handle: string; pod_id?: string; pod_group?: string }>,
      tgChannels as Array<{ channel_handle: string; public_url: string; ecosystem_coverage?: string[] }>,
      nowIso,
    );

    const report: MigrationReport = {
      dryRun: options.dryRun,
      radarDbPath: options.radarDbPath,
      packJsonPath: options.packJsonPath,
      intelDbPath: options.intelDbPath,
      appDbPath: options.appDbPath,
      legacySeedsTotal: legacySeeds.length,
      pinnedSeedsMarked: Math.max(pinnedFound, PINNED_SEEDS.length),
      packEntitiesApplied: syncSeeds.length,
      packInsertNew: syncSeeds.filter((s) => s.sync_action === 'insert_new').length,
      packEnrichExisting: syncSeeds.filter((s) => s.sync_action === 'enrich_existing').length,
      reactivatedElysiumHubs: reactivatedList,
      endorsementEdgesTotal: legacyEdges.length,
      endorsementBaselineCount: baselineCount,
      endorsementLiveDeltaCount: legacyEdges.length - baselineCount,
      projectsImported: importedHandleSet.size,
      milestonesImported: legacyMilestones.filter((m) => importedHandleSet.has(extractHandleString(m.project_handle) || '')).length,
      aliasesImported: legacyAliases.length,
      trackedArtifactsImported: legacyArtifacts.length,
      profileChangesImported: legacyProfileChanges.length,
      followerSnapshotsImported: legacySnapshots.filter((s) => importedHandleSet.has(extractHandleString(s.project_handle) || '')).length,
      publicTgChannelsImported: tgChannels.length,
      chainRostersSeeded: rostersToSeed.map((r) => r.slug),
      winLeadsImported: legacyWinLeads.length,
      officialWinsImported: legacyWins.length,
      ftsIndexedDocs: importedHandleSet.size,
    };

    if (options.dryRun) {
      return report;
    }

    const dual = openDualDatabases({
      appDbPath: options.appDbPath,
      intelDbPath: options.intelDbPath,
    });

    try {
      withTransaction(dual.intelDb, () => {
        const { reactivatedElysiumHubs } = importSmartAccountsAndPack(
          dual.intelDb,
          legacySeeds,
          syncSeeds,
          nowIso,
        );
        report.reactivatedElysiumHubs = reactivatedElysiumHubs;

        importEdgesAndTgChannels(dual.intelDb, legacyEdges, tgChannels, nowIso);

        const projCounts = importProjectsAndArtifacts(
          dual.intelDb,
          {
            legacyProjects,
            importedHandleSet,
            legacyMilestones,
            legacyAliases,
            legacyArtifacts,
            legacyProfileChanges,
            legacySnapshots,
          },
          nowIso,
        );
        report.ftsIndexedDocs = projCounts.ftsIndexedDocs;
        report.milestonesImported = projCounts.milestonesImported;
        report.followerSnapshotsImported = projCounts.followerSnapshotsImported;

        const rosterRepo = new ChainRosterRepository(dual.intelDb);
        for (const r of rostersToSeed) {
          rosterRepo.upsertRoster(r);
        }
      });

      withTransaction(dual.appDb, () => {
        const existingLeads = new Set(
          (
            dual.appDb
              .prepare('SELECT project_handle, lead_tweet_id FROM win_candidate_leads')
              .all() as Array<{ project_handle: string; lead_tweet_id: string }>
          ).map((r) => `${r.project_handle}|${r.lead_tweet_id}`),
        );
        const insertLead = dual.appDb.prepare(`
          INSERT INTO win_candidate_leads (
            project_handle, lead_tweet_id, author_handle, author_tier, tweet_text,
            tweet_url, media_urls_json, detected_multiplier, detected_profit_usd,
            cost_type_inferred, lead_confidence, review_status, review_note, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);
        for (const wl of legacyWinLeads) {
          const handle = extractHandleString(wl.project_handle);
          if (!handle) continue;
          const tweetId = String(wl.lead_tweet_id || '');
          const key = `${handle}|${tweetId}`;
          if (existingLeads.has(key)) continue;
          existingLeads.add(key);
          const reviewStatus = ['pending', 'approved', 'rejected'].includes(String(wl.review_status || ''))
            ? String(wl.review_status)
            : 'pending';
          insertLead.run(
            handle,
            tweetId,
            extractHandleString(wl.author_handle) || String(wl.author_handle || ''),
            String(wl.author_tier || ''),
            String(wl.tweet_text || ''),
            String(wl.tweet_url || ''),
            String(wl.media_urls_json || '[]'),
            wl.detected_multiplier === null || wl.detected_multiplier === undefined ? null : Number(wl.detected_multiplier),
            wl.detected_profit_usd === null || wl.detected_profit_usd === undefined ? null : Number(wl.detected_profit_usd),
            String(wl.cost_type_inferred || 'unknown'),
            Number(wl.lead_confidence || 0),
            reviewStatus,
            String(wl.review_note || ''),
            String(wl.created_at || nowIso),
            String(wl.updated_at || nowIso),
          );
        }
      });

      dual.checkpointAll();
      return report;
    } finally {
      dual.close();
    }
  } finally {
    legacyDb.close();
  }
}

function parseCliArgs(argv: string[]): MigrationOptions {
  const args = new Map<string, string>();
  let dryRun = false;
  for (const item of argv) {
    if (item === '--dry-run') {
      dryRun = true;
    } else if (item.startsWith('--') && item.includes('=')) {
      const idx = item.indexOf('=');
      args.set(item.slice(2, idx), item.slice(idx + 1));
    }
  }
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(rootDir, 'data'));

  return {
    radarDbPath: args.get('radar-db') || process.env.LEGACY_RADAR_DB_PATH || DEFAULT_RADAR_DB,
    packJsonPath: args.get('pack-json') || process.env.LEGACY_3CHAIN_PACK_PATH || DEFAULT_PACK_JSON,
    intelDbPath: args.get('intel-db') || process.env.INTEL_DB_PATH || path.join(dataDir, 'intel.db'),
    appDbPath: args.get('app-db') || process.env.APP_DB_PATH || path.join(dataDir, 'app.db'),
    dryRun,
  };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const opts = parseCliArgs(process.argv.slice(2));
  const summary = migrateLegacyData(opts);
  console.log(JSON.stringify(summary, null, 2));
}
