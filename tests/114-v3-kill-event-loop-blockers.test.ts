/**
 * Reson V3 — Kill 7 Production Event-Loop Blockers Regression Suite (`<= 350L`).
 * Verifies:
 * 1. EXPLAIN QUERY PLAN index hits (zero full-table SCAN on large tables) for all 7 blockers:
 *    /api/v1/tracking, /api/v1/landing/showcase, /api/v1/projects (discover-universe-cache + v3-list-context),
 *    compounding_moat, live_sensor_ingest, scout_launchpad_scan, chain_deep_pulse_sync.
 * 2. Discover universe async chunked yielding & Landing Showcase SWR non-blocking reads.
 * 3. SQLite WAL non-blocking PASSIVE checkpoint + production PRAGMAs (wal_autocheckpoint=500, NORMAL, 5000, -32000).
 * 4. runtime-perf-monitor `in_flight_jobs` attribution on `event_loop_lag` + BuiltinScheduler auto-tracking.
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { openDualDatabases, openSqliteDb, ScoutMentionsRepository } from '@reson/db';
import {
  getDiscoverUniverseCacheStats,
  invalidateDiscoverUniverseCache,
  warmDiscoverBaseUniverseAsync,
} from '../apps/server/src/domain/discover-universe-cache.js';
import {
  getLandingShowcaseCacheStats,
  getLandingShowcaseSwr,
  invalidateLandingShowcaseCache,
} from '../apps/server/src/domain/landing-showcase-cache.js';
import { queryTrackedProjectsByHandles } from '../apps/server/src/domain/tracking-telemetry-service.js';
import {
  createEventLoopLagMonitor,
  getInFlightJobs,
  trackInFlightJob,
  type EventLoopLagEvent,
} from '../apps/server/src/middleware/runtime-perf-monitor.js';
import { createBuiltinScheduler, runSafeWalCheckpoint } from '../apps/server/src/scheduler/index.js';
import { runCompoundingJobsOnceAsync } from '../apps/server/src/scheduler/compounding-jobs.js';
import { syncFocusChainDeepRadarOnce } from '../apps/server/src/agent-loop/chain-deep-radar.js';

const NOW_ISO = '2026-04-20T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function explainPlan(db: ReturnType<typeof openDualDatabases>['intelDb'], sql: string, ...params: unknown[]): string {
  const rows = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(params as string[])) as Array<{ detail?: string }>;
  return rows.map((r) => String(r.detail || '')).join(' | ');
}

function seedProject(
  intelDb: ReturnType<typeof openDualDatabases>['intelDb'],
  handle: string,
  opts: { pool_tier?: string; grade?: string; chain_slug?: string; followers?: number } = {},
) {
  intelDb.prepare(`
    INSERT INTO projects (
      handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label,
      sector_narrative, mechanism_type, stage, one_liner_zh, one_liner_en,
      signal_score, current_followers, first_seen_followers, first_seen_at,
      entity_kind, surfaced_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'new_project', ?, ?, 'DeFi', 'standard', 'early_discovery', '测试项目简介', 'Test project', ?, ?, ?, ?, 'protocol_or_product', ?, ?, ?)
  `).run(
    handle, handle, opts.pool_tier ?? 'featured', opts.grade ?? 'A',
    opts.chain_slug ?? 'solana', opts.chain_slug ?? 'Solana',
    82, opts.followers ?? 1200, 400, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO,
  );
}

describe('Reson V3 — Kill 7 Event-Loop Blockers', () => {
  it('1. EXPLAIN QUERY PLAN verifies indexed lookups (0 full-table scans) across all 7 blockers', () => {
    const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      const { intelDb } = dbs;
      const cases: Array<{ label: string; sql: string; params: unknown[]; mustContain: RegExp; mustNotScan?: RegExp }> = [
        // Blocker 1: /api/v1/tracking
        {
          label: 'tracking: projects by LOWER(handle) IN (...)',
          sql: `SELECT * FROM projects WHERE LOWER(handle) IN (?, ?) AND pool_tier != 'dropped'`,
          params: ['alpha', 'beta'],
          mustContain: /USING INDEX idx_projects_lower_handle/i,
        },
        {
          label: 'tracking: follower_snapshots by LOWER(project_handle) + captured_at',
          sql: `SELECT LOWER(project_handle), followers, captured_at FROM follower_snapshots WHERE LOWER(project_handle) IN (?, ?) AND captured_at >= ?`,
          params: ['alpha', 'beta', NOW_ISO],
          mustContain: /USING INDEX idx_follower_snapshots_lower_handle_captured/i,
        },
        {
          label: 'tracking/discover: endorsement_edges by LOWER(target_handle) IN (...)',
          sql: `SELECT LOWER(target_handle), LOWER(entity_handle), first_seen_at FROM endorsement_edges WHERE LOWER(target_handle) IN (?, ?) AND first_seen_at >= ?`,
          params: ['alpha', 'beta', NOW_ISO],
          mustContain: /USING INDEX idx_endorsement_edges_lower_target_first_seen/i,
        },
        // Blocker 2: /api/v1/landing/showcase (oracle-service)
        {
          label: 'showcase: projects featured/tracked S/A/B count',
          sql: `SELECT COUNT(*) FROM projects WHERE pool_tier IN ('featured', 'tracked') AND UPPER(grade) IN ('S', 'A', 'B')`,
          params: [],
          mustContain: /USING (?:COVERING )?INDEX idx_projects_(?:pool_grade|x_poll)/i,
        },
        {
          label: 'showcase: projects REJECT count',
          sql: `SELECT COUNT(*) FROM projects WHERE UPPER(grade) = 'REJECT'`,
          params: [],
          mustContain: /USING (?:COVERING )?INDEX idx_projects_upper_grade/i,
        },
        // Blocker 3: /api/v1/projects (discover-universe-cache + v3-list-context + material-update + playing-now)
        {
          label: 'discover: scout_mentions by LOWER(target_handle) IN (...)',
          sql: `SELECT LOWER(target_handle), LOWER(scout_handle) FROM scout_mentions WHERE LOWER(target_handle) IN (?, ?)`,
          params: ['alpha', 'beta'],
          mustContain: /USING INDEX idx_scout_mentions_lower_target_posted/i,
        },
        {
          label: 'discover: signal_pool by LOWER(project_handle) IN (...)',
          sql: `SELECT LOWER(project_handle) FROM signal_pool WHERE LOWER(project_handle) IN (?, ?) AND certainty != 'noise'`,
          params: ['alpha', 'beta'],
          mustContain: /USING INDEX idx_signal_pool_lower_proj_occurred/i,
        },
        {
          label: 'discover: material-update 24h endorsement_edges by first_seen_at',
          sql: `SELECT LOWER(target_handle), LOWER(entity_handle) FROM endorsement_edges WHERE first_seen_at >= ? AND first_seen_at <= ?`,
          params: ['2026-04-19T12:00:00.000Z', NOW_ISO],
          mustContain: /USING INDEX idx_endorsement_edges_first_seen/i,
        },
        {
          label: 'discover: playing-now scout_mentions by posted_at',
          sql: `SELECT LOWER(target_handle) FROM scout_mentions WHERE posted_at >= ? AND target_handle != ''`,
          params: ['2026-04-17T12:00:00.000Z'],
          mustContain: /USING INDEX idx_scout_mentions_posted_desc/i,
        },
        {
          label: 'discover: project_milestones by LOWER(project_handle) IN (...)',
          sql: `SELECT * FROM project_milestones WHERE LOWER(project_handle) IN (?, ?) AND status != 'ended'`,
          params: ['alpha', 'beta'],
          mustContain: /USING INDEX idx_project_milestones_lower_proj_status/i,
        },
        // Blocker 4: compounding_moat
        {
          label: 'compounding_moat: endorsement_edges by LOWER(entity_handle) IN (...)',
          sql: `SELECT LOWER(entity_handle), COUNT(DISTINCT LOWER(target_handle)) FROM endorsement_edges WHERE LOWER(entity_handle) IN (?, ?) AND target_followers_at_seen > 0 AND target_followers_at_seen < 3000 GROUP BY LOWER(entity_handle)`,
          params: ['scout1', 'scout2'],
          mustContain: /USING INDEX idx_endorsement_edges_lower_entity_target/i,
        },
        {
          label: 'compounding_moat: scout_mentions by LOWER(scout_handle) IN (...)',
          sql: `SELECT LOWER(scout_handle), AVG(COALESCE(promo_score, 0)) FROM scout_mentions WHERE LOWER(scout_handle) IN (?, ?) GROUP BY LOWER(scout_handle)`,
          params: ['scout1', 'scout2'],
          mustContain: /USING INDEX idx_scout_mentions_lower_scout/i,
        },
        // Blocker 5: live_sensor_ingest
        {
          label: 'live_sensor_ingest: projects by pool_tier + last_x_polled_at',
          sql: `SELECT handle FROM projects WHERE pool_tier = 'featured' ORDER BY last_x_polled_at ASC LIMIT 16`,
          params: [],
          mustContain: /USING INDEX idx_projects_pool_polled/i,
        },
        // Blocker 6: scout_launchpad_scan (split OR shill burst + point lookup)
        {
          label: 'scout_launchpad_scan: shill burst by target_handle + posted_at',
          sql: `SELECT scout_handle FROM scout_mentions WHERE target_handle = ? AND posted_at >= ? ORDER BY posted_at DESC LIMIT 200`,
          params: ['alpha', NOW_ISO],
          mustContain: /USING INDEX idx_scout_mentions_target_posted/i,
        },
        {
          label: 'scout_launchpad_scan: shill burst by mentioned_domain + posted_at',
          sql: `SELECT scout_handle FROM scout_mentions WHERE mentioned_domain = ? AND posted_at >= ? ORDER BY posted_at DESC LIMIT 200`,
          params: ['alpha.xyz', NOW_ISO],
          mustContain: /USING INDEX idx_scout_mentions_domain_posted/i,
        },
        // Blocker 7: chain_deep_pulse_sync
        {
          label: 'chain_deep_pulse_sync: projects by LOWER(chain_slug) + pool_tier',
          sql: `SELECT LOWER(handle) FROM projects WHERE LOWER(chain_slug) = ? AND pool_tier IN ('featured', 'tracked', 'observation')`,
          params: ['giwa'],
          mustContain: /USING INDEX idx_projects_lower_chain_pool/i,
        },
      ];

      for (const tc of cases) {
        const plan = explainPlan(intelDb, tc.sql, ...tc.params);
        assert.match(plan, tc.mustContain, `[${tc.label}] expected index hit, got: ${plan}`);
        assert.doesNotMatch(plan, /SCAN (?:projects|endorsement_edges|scout_mentions|follower_snapshots|signal_pool)\b/i, `[${tc.label}] unexpected full table scan: ${plan}`);
      }
    } finally {
      dbs.close();
    }
  });

  it('2. Discover universe async chunking + Landing Showcase SWR non-blocking reads', async () => {
    const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      for (let i = 0; i < 15; i += 1) {
        seedProject(dbs.intelDb, `proj_${i}`, { pool_tier: 'featured', grade: 'A', chain_slug: 'solana' });
      }
      // Verify tracking helper fetches only requested handles (never full table)
      const tracked = queryTrackedProjectsByHandles(dbs.intelDb, ['proj_1', 'proj_4'], '');
      assert.equal(tracked.length, 2);

      // Verify Discover universe yields between chunks
      invalidateDiscoverUniverseCache(dbs.intelDb);
      let discoverYields = 0;
      const uni = await warmDiscoverBaseUniverseAsync(dbs.intelDb, NOW_MS, {
        chunkSize: 4,
        onChunkYield: () => { discoverYields += 1; },
      });
      assert.equal(uni.entries.length, 15);
      assert.ok(discoverYields >= 3, `Expected >= 3 chunk yields, got ${discoverYields}`);
      assert.equal(getDiscoverUniverseCacheStats(dbs.intelDb).hasValue, true);

      // Verify Landing Showcase SWR: cold build yields, stale hit returns immediately & triggers bg refresh
      invalidateLandingShowcaseCache(dbs.intelDb);
      let showcaseYields = 0;
      const first = await getLandingShowcaseSwr(dbs.appDb, dbs.intelDb, {
        lang: 'zh',
        nowMs: NOW_MS,
        forceCache: true,
        ttlMs: 1_000,
        onYield: () => { showcaseYields += 1; },
      });
      assert.ok(Array.isArray(first.projects));
      assert.ok(first.oracle && typeof first.oracle === 'object');
      assert.ok(showcaseYields >= 2, `Expected >= 2 showcase yields, got ${showcaseYields}`);
      const statsAfterCold = getLandingShowcaseCacheStats(dbs.intelDb, 'zh');
      assert.equal(statsAfterCold.refreshCount, 1);

      // Stale read returns immediately (same object reference) while refreshing in background
      const stale = await getLandingShowcaseSwr(dbs.appDb, dbs.intelDb, {
        lang: 'zh',
        nowMs: NOW_MS + 5_000,
        forceCache: true,
        ttlMs: 1_000,
      });
      assert.strictEqual(stale, first, 'Stale SWR read must return cached value without blocking');
      await new Promise((r) => setTimeout(r, 30));
      assert.equal(getLandingShowcaseCacheStats(dbs.intelDb, 'zh').refreshCount, 2);
    } finally {
      dbs.close();
    }
  });

  it('3. SQLite WAL governance: PASSIVE checkpoint only & production PRAGMAs enforced', () => {
    // Static check: no blocking wal_checkpoint(TRUNCATE) or wal_checkpoint(RESTART) anywhere in packages/db/src or apps/server/src
    const roots = [path.resolve('packages/db/src'), path.resolve('apps/server/src')];
    const offending: string[] = [];
    const walk = (dir: string) => {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) walk(full);
        else if (ent.isFile() && ent.name.endsWith('.ts')) {
          const src = fs.readFileSync(full, 'utf8');
          if (/wal_checkpoint\(\s*(?:TRUNCATE|RESTART)\s*\)/i.test(src) || /runWalCheckpoint\([^)]*['"](?:TRUNCATE|RESTART)['"]\s*\)/i.test(src)) {
            offending.push(path.relative(process.cwd(), full));
          }
        }
      }
    };
    for (const r of roots) walk(r);
    assert.deepEqual(offending, [], `Found blocking WAL checkpoint calls: ${offending.join(', ')}`);

    // Live file-backed SQLite PRAGMA verification
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reson-wal-test-'));
    const dbFile = path.join(tmpDir, 'test.db');
    const db = openSqliteDb(dbFile);
    try {
      const autoCp = (db.prepare('PRAGMA wal_autocheckpoint').get() as { wal_autocheckpoint?: number })?.wal_autocheckpoint;
      const syncMode = (db.prepare('PRAGMA synchronous').get() as { synchronous?: number })?.synchronous;
      const busyMs = (db.prepare('PRAGMA busy_timeout').get() as { timeout?: number })?.timeout;
      const cacheSize = (db.prepare('PRAGMA cache_size').get() as { cache_size?: number })?.cache_size;
      const journal = String((db.prepare('PRAGMA journal_mode').get() as { journal_mode?: string })?.journal_mode || '').toLowerCase();
      assert.equal(journal, 'wal');
      assert.equal(autoCp, 500);
      assert.equal(syncMode, 1); // NORMAL
      assert.equal(busyMs, 5000);
      assert.equal(cacheSize, -32000);
      const cpRes = runSafeWalCheckpoint(db, 'test.db');
      assert.equal(cpRes.ok, true);
    } finally {
      db.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('4. runtime-perf-monitor attributes in_flight_jobs on event_loop_lag & scheduler auto-tracks', async () => {
    const events: EventLoopLagEvent[] = [];
    const monitor = createEventLoopLagMonitor({
      thresholdMs: 25,
      intervalMs: 50,
      onLag: (ev) => events.push(ev),
    });
    monitor.start();
    try {
      await trackInFlightJob('compounding_moat', async () => {
        assert.deepEqual(getInFlightJobs(), ['compounding_moat']);
        // Deliberately spin ~90ms synchronously to trigger event_loop_lag > 25ms
        const until = Date.now() + 90;
        while (Date.now() < until) { /* busy spin */ }
        await new Promise((r) => setTimeout(r, 70));
      });
      assert.deepEqual(getInFlightJobs(), []);
    } finally {
      monitor.stop();
    }
    assert.ok(events.length >= 1, 'Expected at least 1 event_loop_lag warning');
    assert.ok(
      events.some((e) => Array.isArray(e.in_flight_jobs) && e.in_flight_jobs.includes('compounding_moat')),
      `Expected in_flight_jobs to include compounding_moat, got: ${JSON.stringify(events)}`,
    );

    // BuiltinScheduler automatically registers/clears job name in getInFlightJobs()
    const scheduler = createBuiltinScheduler();
    let seenDuringRun: string[] = [];
    scheduler.register({
      name: 'chain_deep_pulse_sync',
      intervalMs: 60_000,
      handler: async () => {
        seenDuringRun = getInFlightJobs();
        return { ok: true };
      },
    });
    await scheduler.runJobNow('chain_deep_pulse_sync');
    assert.ok(seenDuringRun.includes('chain_deep_pulse_sync'));
    assert.deepEqual(getInFlightJobs(), []);
  });

  it('5. Chunked async jobs & split-OR shill burst execute cleanly end-to-end', async () => {
    const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      seedProject(dbs.intelDb, 'giwa_alpha', { pool_tier: 'featured', grade: 'S', chain_slug: 'giwa' });
      const repo = new ScoutMentionsRepository(dbs.intelDb);
      for (const s of ['scout_a', 'scout_b', 'scout_c']) {
        repo.recordMention({
          scoutHandle: s, scoutTier: 'B', targetHandle: 'shill_target', mentionedDomain: 'shill.xyz',
          tweetId: `tw_${s}`, tweetText: 'Use my invite code #ad giveaway', postedAt: NOW_ISO, capturedAt: NOW_ISO,
        });
      }
      const burst = repo.detectAndRecordShillBurst({
        targetHandle: 'shill_target', mentionedDomain: 'shill.xyz', windowMinutes: 60, minAccounts: 3, nowIso: NOW_ISO,
      });
      assert.equal(burst.detected, true);
      assert.equal(burst.sampleCount, 3);

      const compRes = await runCompoundingJobsOnceAsync(dbs.intelDb, dbs.appDb, NOW_MS);
      assert.ok(typeof compRes.scored_accounts === 'number');

      const chainRes = await syncFocusChainDeepRadarOnce(
        {
          intelDb: dbs.intelDb,
          nowFn: () => NOW_MS,
          fetchFn: (async () => new Response('{}', { status: 200 })) as unknown as typeof globalThis.fetch,
        },
        { slugs: ['giwa'], tvlMap: { giwa: { tvlUsd: 1_000_000 } } },
      );
      assert.deepEqual(chainRes.chains_synced, ['giwa']);
    } finally {
      dbs.close();
    }
  });
});
