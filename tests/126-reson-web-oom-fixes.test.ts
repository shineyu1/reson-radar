/**
 * Test 126: Reson Web OOM & Event-Loop Regression Fixes (2026-12-17)
 * - read-cache LRU/entry + byte caps, oversized entry skip, cross-process refresh throttle
 * - per-handle Project Enrichment loader (indexed last-7 snapshots, no 540K full scan)
 * - Smart Money graph scoped to active foreground projects
 * - role-config web background warmup opt-in default OFF
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDualDatabases, openSqliteDb } from '../packages/db/src/index.ts';
import {
  CROSS_PROC_REFRESH_MIN_MS,
  DB_READ_CACHE_MAX_ENTRIES,
  DB_READ_CACHE_MAX_EST_BYTES,
  getDbReadCacheStats,
  invalidateDbReadCache,
  withDbReadCache,
} from '../apps/server/src/domain/read-cache.ts';
import {
  loadProjectEnrichmentSignals,
  loadProjectEnrichmentSignalsForHandles,
} from '../apps/server/src/domain/sector-flow-enrichment.ts';
import {
  buildChainSmartMoneyMigration,
  buildGlobalSmartMoneyRadar,
} from '../apps/server/src/domain/smart-money-flow-service.ts';
import { isWebBackgroundWarmupEnabled, isWebOnlyRole } from '../apps/server/src/role-config.ts';

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

test('126-1: read-cache throttles cross-process refresh, caps entries/bytes, skips oversized entries', async () => {
  const prevNodeEnv = process.env.NODE_ENV;
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reson-126-cache-'));
  process.env.NODE_ENV = 'development';
  const dbs = openDualDatabases({
    appDbPath: path.join(tmpDir, 'app.db'),
    intelDbPath: path.join(tmpDir, 'intel.db'),
  });
  const writer = openSqliteDb(path.join(tmpDir, 'intel.db'));
  try {
    const t0 = Date.now();
    let runs = 0;
    const compute = () => ({ n: ++runs, payload: 'x' });
    const first = withDbReadCache(dbs.intelDb, 't126:throttle', 600_000, t0, compute);
    assert.equal(first.n, 1);

    // External process writes -> data_version changes.
    writer.exec(`CREATE TABLE IF NOT EXISTS t126_probe (id INTEGER PRIMARY KEY); INSERT INTO t126_probe VALUES (1);`);

    // Past data_version poll (10s) but before CROSS_PROC_REFRESH_MIN_MS: must serve stale, NOT queue recompute.
    const second = withDbReadCache(dbs.intelDb, 't126:throttle', 600_000, t0 + 11_000, compute);
    assert.equal(second.n, 1, 'stale value must be served without recompute inside throttle window');
    await delay(550);
    assert.equal(runs, 1, 'no background recompute allowed before CROSS_PROC_REFRESH_MIN_MS');

    // After throttle window: serve stale immediately, queue refresh once.
    const third = withDbReadCache(dbs.intelDb, 't126:throttle', 600_000, t0 + CROSS_PROC_REFRESH_MIN_MS + 1_000, compute);
    assert.equal(third.n, 1, 'stale-while-revalidate must return old value immediately');
    await delay(650);
    assert.equal(runs, 2, 'background refresh should run after throttle window');
    const refreshed = withDbReadCache(dbs.intelDb, 't126:throttle', 600_000, t0 + CROSS_PROC_REFRESH_MIN_MS + 2_000, compute);
    assert.equal(refreshed.n, 2, 'refresh result must be visible on next read');

    // LRU entry cap
    for (let i = 0; i < DB_READ_CACHE_MAX_ENTRIES + 20; i += 1) {
      withDbReadCache(dbs.intelDb, `t126:cap:${i}`, 600_000, t0 + 100_000 + i, () => ({ i }));
    }
    assert.ok(getDbReadCacheStats(dbs.intelDb).entries <= DB_READ_CACHE_MAX_ENTRIES, 'entry cap must be enforced');

    // Oversized entry (> 8MB estimated) is not cached
    const beforeOversize = getDbReadCacheStats(dbs.intelDb).entries;
    const big = 'z'.repeat(5_000_000);
    const ov1 = withDbReadCache(dbs.intelDb, 't126:oversize', 600_000, t0 + 200_000, () => ({ s: big }));
    assert.equal(ov1.s.length, 5_000_000);
    assert.equal(getDbReadCacheStats(dbs.intelDb).entries, beforeOversize, 'oversized entry must not be cached');

    // Total estimated byte budget
    invalidateDbReadCache(dbs.intelDb);
    assert.equal(getDbReadCacheStats(dbs.intelDb).entries, 0);
    for (let i = 0; i < 12; i += 1) {
      withDbReadCache(dbs.intelDb, `t126:bytes:${i}`, 600_000, t0 + 300_000 + i, () => ({ s: 'y'.repeat(3_500_000) }));
    }
    const stats = getDbReadCacheStats(dbs.intelDb);
    assert.ok(stats.estBytes <= DB_READ_CACHE_MAX_EST_BYTES, `byte budget exceeded: ${stats.estBytes}`);
    assert.ok(stats.entries < 12, 'oldest entries must be evicted once byte budget is full');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    writer.close();
    dbs.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('126-2: project enrichment loads per-handle last-7 snapshots and keeps active-only legacy scope', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { intelDb } = dbs;
  const nowMs = Date.parse('2026-12-17T12:00:00.000Z');
  try {
    const insSnap = intelDb.prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, 0, 0, ?)`);
    for (let i = 0; i < 10; i += 1) {
      insSnap.run('alpha', 100 + i, new Date(nowMs - (100 - i) * 3600_000).toISOString());
    }
    for (let i = 0; i < 3; i += 1) {
      insSnap.run('beta', 50 + i, new Date(nowMs - (10 - i) * 3600_000).toISOString());
    }
    insSnap.run('gamma', 999, new Date(nowMs - 3600_000).toISOString());

    const insChange = intelDb.prepare(`INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at) VALUES (?, ?, ?, ?, 1, ?)`);
    insChange.run('alpha', 'bio', '', 'building alpha', new Date(nowMs - 3 * 3600_000).toISOString());
    insChange.run('alpha', 'website', '', 'https://alpha.xyz', new Date(nowMs - 1 * 3600_000).toISOString());
    insChange.run('beta', 'bio', 'old bio', 'new bio', new Date(nowMs - 2 * 3600_000).toISOString());
    insChange.run('alpha', 'website', '', 'https://old-outside-7d.xyz', new Date(nowMs - 10 * 86_400_000).toISOString());

    intelDb.prepare(`INSERT INTO project_aliases (alias_type, alias_value, project_handle, first_seen_at, updated_at) VALUES ('old_handle', 'alpha_old', 'alpha', ?, ?)`).run(new Date(nowMs).toISOString(), new Date(nowMs).toISOString());

    const map = loadProjectEnrichmentSignalsForHandles(intelDb, ['Alpha', 'beta', 'missing'], nowMs);
    assert.deepEqual(Array.from(map.keys()).sort(), ['alpha', 'beta']);
    assert.deepEqual(map.get('alpha')!.sparkline_7d, [103, 104, 105, 106, 107, 108, 109], 'last 7 snapshots ascending');
    assert.equal(map.get('alpha')!.fresh_change_kind, 'website', 'newest website change wins');
    assert.equal(map.get('alpha')!.has_rename_flag, true);
    assert.deepEqual(map.get('beta')!.sparkline_7d, [50, 51, 52]);
    assert.equal(map.get('beta')!.fresh_change_kind, 'bio');
    assert.equal(map.get('beta')!.has_rename_flag, false);

    // Legacy global scope: active foreground only
    const nowIso = new Date(nowMs).toISOString();
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, signal_score, current_followers, first_seen_followers, first_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'new_project', 'solana', 'Solana', 80, 100, 100, ?, ?, ?)
    `).run('active_proj', 'Active', 'featured', 'A', nowIso, nowIso, nowIso);
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, signal_score, current_followers, first_seen_followers, first_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'new_project', 'solana', 'Solana', 80, 100, 100, ?, ?, ?)
    `).run('parked_proj', 'Parked', 'parked', 'B', nowIso, nowIso, nowIso);
    insSnap.run('active_proj', 500, nowIso);
    insSnap.run('parked_proj', 600, nowIso);
    const globalMap = loadProjectEnrichmentSignals(intelDb, nowMs);
    assert.equal(globalMap.has('active_proj'), true);
    assert.equal(globalMap.has('parked_proj'), false);
    assert.equal(globalMap.has('alpha'), false, 'non-active/archived projects excluded from legacy global map');
  } finally {
    dbs.close();
  }
});

test('126-3: smart money graph only uses active foreground projects (parked edges excluded)', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { intelDb } = dbs;
  const nowMs = Date.parse('2026-12-17T12:00:00.000Z');
  const nowIso = new Date(nowMs - 2 * 3600_000).toISOString();
  try {
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, sector_narrative, signal_score, current_followers, first_seen_followers, one_liner_zh, first_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'new_project', 'solana', 'Solana', 'DeFi', 90, 1200, 800, 'active project', ?, ?, ?)
    `).run('act_proj', 'Active Project', 'featured', 'A', nowIso, nowIso, nowIso);
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, sector_narrative, signal_score, current_followers, first_seen_followers, one_liner_zh, first_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'new_project', 'solana', 'Solana', 'DeFi', 90, 1200, 800, 'parked project', ?, ?, ?)
    `).run('park_proj', 'Parked Project', 'parked', 'B', nowIso, nowIso, nowIso);
    intelDb.prepare(`INSERT INTO smart_accounts (handle, display_name, status, tier, created_at, updated_at) VALUES ('scout_one', 'Scout One', 'active', 'A', ?, ?)`).run(nowIso, nowIso);
    const insEdge = intelDb.prepare(`INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, source, source_type, first_seen_at, last_seen_at) VALUES (?, ?, 'live_delta', 'following_sync', 'twitter_follow', ?, ?)`);
    insEdge.run('scout_one', 'act_proj', nowIso, nowIso);
    insEdge.run('scout_one', 'park_proj', nowIso, nowIso);

    const migration = buildChainSmartMoneyMigration(intelDb, 'solana', true, nowMs);
    assert.equal(migration.smart_inflow_7d, 1, 'only active project edge counts');
    assert.equal(migration.scouts.length, 1);
    assert.equal(migration.scouts[0]!.followed_count, 1);
    assert.equal(migration.scouts[0]!.followed_projects[0]!.handle, 'act_proj');

    const radar = buildGlobalSmartMoneyRadar(intelDb, true, nowMs);
    const handles = radar.hot_resonant_projects.map((p) => p.handle);
    assert.ok(handles.includes('act_proj'));
    assert.ok(!handles.includes('park_proj'), 'parked project must not enter smart money radar');
  } finally {
    dbs.close();
  }
});

test('126-4: web background warmup is opt-in and defaults OFF for RESON_ROLE=web', () => {
  assert.equal(isWebOnlyRole({ RESON_ROLE: 'web' }), true);
  assert.equal(isWebOnlyRole({ RESON_ROLE: 'worker' }), false);
  assert.equal(isWebOnlyRole({}), false);
  assert.equal(isWebBackgroundWarmupEnabled({}), false);
  assert.equal(isWebBackgroundWarmupEnabled({ RESON_WEB_WARMUP_ENABLED: '0' }), false);
  assert.equal(isWebBackgroundWarmupEnabled({ RESON_WEB_WARMUP_ENABLED: '1' }), true);
});
