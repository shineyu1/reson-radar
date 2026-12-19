import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PINNED_SEEDS, PINNED_SEED_HANDLES, extractHandleString } from '@reson/core';
import {
  APP_DB_TABLES,
  ChainRosterRepository,
  INTEL_DB_TABLES,
  UserProjectStateRepository,
  openDualDatabases,
} from '@reson/db';
import { migrateLegacyData } from '../packages/db/scripts/migrate-legacy.js';
import {
  ELYSIUM_REACTIVATED_HUBS,
  assertMigratedDatabases,
  cleanDir,
  fileFingerprint,
} from './helpers/migration-assertions.js';

const TMP_ROOT = path.join(os.tmpdir(), 'reson-test-01-migration-and-db');
const LEGACY_RADAR_DB = process.env.LEGACY_RADAR_DB_PATH || '';
const LEGACY_PACK_JSON = process.env.LEGACY_3CHAIN_PACK_PATH || '';
const LIVE_INTEL_DB = process.env.LIVE_INTEL_DB_PATH || '';
const LIVE_APP_DB = process.env.LIVE_APP_DB_PATH || '';

test('01-1: Dual SQLite schema init enforces WAL, busy_timeout=5000, foreign_keys=ON, and all required tables', () => {
  const dir = path.join(TMP_ROOT, 'schema-check');
  cleanDir(dir);
  const appDbPath = path.join(dir, 'app.db');
  const intelDbPath = path.join(dir, 'intel.db');

  const dual = openDualDatabases({ appDbPath, intelDbPath });
  try {
    for (const [label, db] of [
      ['app.db', dual.appDb],
      ['intel.db', dual.intelDb],
    ] as const) {
      const jm = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
      assert.equal(jm.journal_mode.toLowerCase(), 'wal', `${label} must enable WAL journal mode`);
      const bt = db.prepare('PRAGMA busy_timeout').get() as { timeout: number };
      assert.equal(Number(bt.timeout), 5000, `${label} must set busy_timeout=5000`);
      const fk = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
      assert.equal(Number(fk.foreign_keys), 1, `${label} must enable foreign_keys=ON`);
    }

    const appTables = new Set(
      (dual.appDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    for (const table of APP_DB_TABLES) {
      assert.ok(appTables.has(table), `app.db missing required table: ${table}`);
    }

    const intelTables = new Set(
      (dual.intelDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    for (const table of INTEL_DB_TABLES) {
      assert.ok(intelTables.has(table), `intel.db missing required table: ${table}`);
    }

    const ckpt = dual.checkpointAll();
    assert.equal(ckpt.app.busy, 0, 'app.db WAL TRUNCATE checkpoint must not be busy');
    assert.equal(ckpt.intel.busy, 0, 'intel.db WAL TRUNCATE checkpoint must not be busy');
  } finally {
    dual.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('01-2: Dynamic chain_rosters supports >3 chains (zero hardcoded 3-chain cap) & deterministic patrol due checks', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const repo = new ChainRosterRepository(dual.intelDb);
    const t0 = '2026-11-26T00:00:00.000Z';
    const chains = [
      { slug: 'zero', displayName: 'Zero', displayNameZh: 'Zero 战区', heatTier: 'hot' as const },
      { slug: 'robinhood', displayName: 'Robinhood', displayNameZh: 'Robinhood 战区', heatTier: 'warm' as const },
      { slug: 'elysium', displayName: 'Elysium', displayNameZh: 'Elysium 战区', heatTier: 'cold' as const },
      { slug: 'monad', displayName: 'Monad', displayNameZh: 'Monad 战区', heatTier: 'hot' as const },
      { slug: 'megaeth', displayName: 'MegaETH', displayNameZh: 'MegaETH 战区', heatTier: 'warm' as const },
      { slug: 'hyperevm', displayName: 'HyperEVM', displayNameZh: 'HyperEVM 战区', heatTier: 'cold' as const },
    ];

    for (const c of chains) {
      const saved = repo.upsertRoster({
        ...c,
        l1OfficialHandles: [`${c.slug}_official`],
        officialAnchors: {
          canonicalBridgeUrl: `https://bridge.${c.slug}.xyz`,
          officialRpcUrls: [`https://rpc.${c.slug}.xyz`],
          explorerUrls: [`https://scan.${c.slug}.xyz`],
          nativeGasSymbol: 'ETH',
          officialWrappedAssets: [{ symbol: 'USDC' }],
        },
        nowIso: t0,
      });
      assert.equal(saved.slug, c.slug);
      assert.equal(saved.skillFilePath, `chains/${c.slug}.md`);
    }

    const all = repo.listRosters({ status: 'active' });
    assert.equal(all.length, 6, 'chain_rosters must seamlessly hold 6+ dynamic chains with zero 3-chain cap');
    assert.equal(repo.getRoster('zero')?.patrolIntervalHours, 6);
    assert.equal(repo.getRoster('robinhood')?.patrolIntervalHours, 12);
    assert.equal(repo.getRoster('elysium')?.patrolIntervalHours, 24);

    for (const c of chains) repo.markPatrolled(c.slug, t0);
    const tPlus7h = Date.parse(t0) + 7 * 3600 * 1000;
    assert.deepEqual(repo.listDueForPatrol(tPlus7h).map((r) => r.slug).sort(), ['monad', 'zero']);
    const tPlus13h = Date.parse(t0) + 13 * 3600 * 1000;
    assert.deepEqual(repo.listDueForPatrol(tPlus13h).map((r) => r.slug).sort(), ['megaeth', 'monad', 'robinhood', 'zero']);
  } finally {
    dual.close();
  }
});

test('01-3: UserProjectStateRepository enforces WHERE user_id = ? tenant isolation and claimed->stopDdlReminders', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const repo = new UserProjectStateRepository(dual.appDb);
    assert.throws(
      () => repo.listByUser(''),
      (err: Error & { code?: string }) => err.code === 'TENANT_USER_ID_REQUIRED',
      'Empty userId must fail closed with TENANT_USER_ID_REQUIRED',
    );

    const aState = repo.upsertState('user_alice', 'alpha_proto', {
      workState: 'tracking',
      progressCapsule: 'participated',
      userNote: 'Alice private alpha note',
      nowIso: '2026-11-26T10:00:00.000Z',
    });
    assert.equal(aState.stopDdlReminders, false);
    assert.equal(aState.version, 1);

    assert.equal(repo.getByUserAndHandle('user_bob', 'alpha_proto'), null);
    assert.equal(repo.listByUser('user_bob').length, 0);
    assert.equal(repo.countTrackedByUser('user_bob'), 0);

    const claimed = repo.upsertState('user_alice', 'alpha_proto', {
      progressCapsule: 'claimed',
      workState: 'claimed',
      nowIso: '2026-11-26T11:00:00.000Z',
    });
    assert.equal(claimed.stopDdlReminders, true, 'claimed capsule must automatically stop DDL reminders');
    assert.equal(claimed.version, 2);
  } finally {
    dual.close();
  }
});

test('01-4: Legacy migration --dry-run produces accurate counts, creates zero output DBs, and makes ZERO writes to radar.db', (t) => {
  if (!LEGACY_RADAR_DB || !LEGACY_PACK_JSON || !fs.existsSync(LEGACY_RADAR_DB) || !fs.existsSync(LEGACY_PACK_JSON)) {
    t.skip('Private legacy radar.db / 3-chain pack not configured via LEGACY_RADAR_DB_PATH & LEGACY_3CHAIN_PACK_PATH');
    return;
  }

  const beforeFp = fileFingerprint(LEGACY_RADAR_DB);
  const dryDir = path.join(TMP_ROOT, 'dry-run');
  cleanDir(dryDir);
  const dryIntel = path.join(dryDir, 'intel.db');
  const dryApp = path.join(dryDir, 'app.db');

  const report = migrateLegacyData({
    radarDbPath: LEGACY_RADAR_DB,
    packJsonPath: LEGACY_PACK_JSON,
    intelDbPath: dryIntel,
    appDbPath: dryApp,
    dryRun: true,
    nowIso: '2026-11-26T16:00:00.000Z',
  });

  assert.deepEqual(fileFingerprint(LEGACY_RADAR_DB), beforeFp, 'radar.db MUST remain 100% untouched after dry-run');
  assert.equal(fs.existsSync(dryIntel), false);
  assert.equal(fs.existsSync(dryApp), false);
  assert.equal(report.dryRun, true);
  assert.equal(report.legacySeedsTotal, 1328);
  assert.equal(report.pinnedSeedsMarked, 13);
  assert.equal(report.packEntitiesApplied, 80);
  assert.equal(report.publicTgChannelsImported, 15);
  for (const hub of ELYSIUM_REACTIVATED_HUBS) {
    assert.ok(report.reactivatedElysiumHubs.includes(hub));
  }
  assert.ok(report.endorsementEdgesTotal > 100_000);
  assert.ok(report.endorsementBaselineCount > 0 && report.endorsementLiveDeltaCount > 0);
  assert.deepEqual(report.chainRostersSeeded.slice().sort(), ['elysium', 'robinhood', 'zero']);
  fs.rmSync(dryDir, { recursive: true, force: true });
});

test('01-5: Live legacy migration into isolated target imports all assets cleanly with ZERO writes to radar.db', (t) => {
  if (!LEGACY_RADAR_DB || !LEGACY_PACK_JSON || !fs.existsSync(LEGACY_RADAR_DB) || !fs.existsSync(LEGACY_PACK_JSON)) {
    t.skip('Private legacy radar.db / 3-chain pack not configured via LEGACY_RADAR_DB_PATH & LEGACY_3CHAIN_PACK_PATH');
    return;
  }
  const beforeFp = fileFingerprint(LEGACY_RADAR_DB);
  const liveDir = path.join(TMP_ROOT, 'live-run');
  cleanDir(liveDir);
  const intelPath = path.join(liveDir, 'intel.db');
  const appPath = path.join(liveDir, 'app.db');

  try {
    const report = migrateLegacyData({
      radarDbPath: LEGACY_RADAR_DB,
      packJsonPath: LEGACY_PACK_JSON,
      intelDbPath: intelPath,
      appDbPath: appPath,
      dryRun: false,
      nowIso: '2026-11-26T16:05:00.000Z',
    });
    assert.deepEqual(fileFingerprint(LEGACY_RADAR_DB), beforeFp, 'radar.db MUST remain 100% untouched after live migration');
    assert.equal(report.dryRun, false);
    assert.equal(report.legacySeedsTotal, 1328);
    assert.equal(report.pinnedSeedsMarked, 13);
    assert.equal(report.publicTgChannelsImported, 15);
    assert.equal(report.reactivatedElysiumHubs.length, 4);
    assert.ok(report.ftsIndexedDocs > 100);

    assertMigratedDatabases(intelPath, appPath, 'isolated-live-run');
    assert.equal(extractHandleString({}), null);
    assert.equal(extractHandleString('[object object]'), null);
    assert.equal(extractHandleString({ screen_name: '@Enter_Elysium' }), 'enter_elysium');
    assert.equal(PINNED_SEED_HANDLES.size, PINNED_SEEDS.length);
  } finally {
    fs.rmSync(liveDir, { recursive: true, force: true });
  }
});

test('01-6: Production live migrated databases pass all integrity assertions (read-only check)', (t) => {
  if (!LIVE_INTEL_DB || !LIVE_APP_DB || !fs.existsSync(LIVE_INTEL_DB) || !fs.existsSync(LIVE_APP_DB)) {
    t.skip('Private live DB paths not configured via LIVE_INTEL_DB_PATH & LIVE_APP_DB_PATH');
    return;
  }
  assertMigratedDatabases(LIVE_INTEL_DB, LIVE_APP_DB, 'live-db');
});
