import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { PINNED_SEEDS } from '@reson/core';
import {
  APP_DB_TABLES,
  ChainRosterRepository,
  openSqliteDb,
  sanitizeFtsQuery,
  searchIntelFts,
} from '@reson/db';

export const ELYSIUM_REACTIVATED_HUBS = [
  'enter_elysium',
  'ascendlaunch',
  'kalosfun',
  'boxa_elysium',
] as const;

export function fileFingerprint(filePath: string): { size: number; mtimeMs: number; sha256: string } {
  const stat = fs.statSync(filePath);
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buf = Buffer.allocUnsafe(1024 * 1024);
    let bytesRead = 0;
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead));
    }
  } finally {
    fs.closeSync(fd);
  }
  return { size: stat.size, mtimeMs: stat.mtimeMs, sha256: hash.digest('hex') };
}

export function cleanDir(dirPath: string): void {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
  fs.mkdirSync(dirPath, { recursive: true });
}

export function assertMigratedDatabases(intelDbPath: string, appDbPath: string, label: string): void {
  assert.ok(fs.existsSync(intelDbPath), `${label}: intel.db must exist at ${intelDbPath}`);
  assert.ok(fs.existsSync(appDbPath), `${label}: app.db must exist at ${appDbPath}`);

  const intelDb = openSqliteDb(intelDbPath, { readOnly: true });
  const appDb = openSqliteDb(appDbPath, { readOnly: true });
  try {
    const smartCount = (intelDb.prepare('SELECT COUNT(*) AS c FROM smart_accounts').get() as { c: number }).c;
    assert.ok(smartCount >= 1328, `${label}: expected >=1328 smart_accounts, got ${smartCount}`);

    const pinnedRows = intelDb
      .prepare('SELECT handle, status, pinned_immune FROM smart_accounts WHERE pinned_immune = 1')
      .all() as Array<{ handle: string; status: string; pinned_immune: number }>;
    if (label === 'live-db') {
      assert.ok(pinnedRows.length >= PINNED_SEEDS.length, `${label}: must keep at least all ${PINNED_SEEDS.length} pinned_immune smart accounts (got ${pinnedRows.length})`);
    } else {
      assert.equal(pinnedRows.length, PINNED_SEEDS.length, `${label}: must have exact ${PINNED_SEEDS.length} pinned_immune smart accounts`);
    }
    for (const pin of PINNED_SEEDS) {
      const row = pinnedRows.find((r) => r.handle === pin.handle.toLowerCase());
      assert.ok(row, `${label}: missing PINNED_SEED @${pin.handle}`);
      assert.equal(row.status, 'active', `${label}: PINNED_SEED @${pin.handle} must be active`);
    }

    const pinnedScoreCount = (
      intelDb.prepare('SELECT COUNT(*) AS c FROM compounding_source_scores WHERE pinned_immune = 1').get() as {
        c: number;
      }
    ).c;
    assert.equal(pinnedScoreCount, PINNED_SEEDS.length, `${label}: compounding_source_scores must also mark all pinned_immune seeds`);

    for (const hub of ELYSIUM_REACTIVATED_HUBS) {
      const row = intelDb
        .prepare('SELECT handle, status, ecosystem_slug, cluster_tag FROM smart_accounts WHERE handle = ?')
        .get(hub) as { handle: string; status: string; ecosystem_slug: string; cluster_tag: string } | undefined;
      assert.ok(row, `${label}: missing reactivated Elysium hub @${hub}`);
      assert.equal(row.status, 'active', `${label}: @${hub} must be reactivated to status='active'`);
      assert.ok(row.ecosystem_slug.length > 0, `${label}: @${hub} must have ecosystem_slug populated`);
      assert.ok(row.cluster_tag.length > 0, `${label}: @${hub} must have cluster_tag populated`);
    }

    const tgRows = intelDb
      .prepare('SELECT channel_handle, public_url, status FROM public_tg_channels')
      .all() as Array<{ channel_handle: string; public_url: string; status: string }>;
    assert.equal(tgRows.length, 15, `${label}: expected exactly 15 public TG channels`);
    for (const ch of tgRows) {
      assert.equal(ch.status, 'active');
      assert.ok(ch.public_url.startsWith('https://t.me/s/'), `${label}: TG URL must be keyless t.me/s/ (${ch.public_url})`);
    }

    const edgeModes = intelDb
      .prepare('SELECT discovery_mode, COUNT(*) AS c FROM endorsement_edges GROUP BY discovery_mode')
      .all() as Array<{ discovery_mode: string; c: number }>;
    const modeMap = Object.fromEntries(edgeModes.map((r) => [r.discovery_mode, Number(r.c)]));
    assert.ok((modeMap.baseline_sync ?? 0) > 0, `${label}: missing baseline_sync endorsement edges`);
    assert.ok((modeMap.live_delta ?? 0) > 0, `${label}: missing live_delta endorsement edges`);
    assert.ok(
      (modeMap.baseline_sync ?? 0) + (modeMap.live_delta ?? 0) > 100_000,
      `${label}: total endorsement edges should exceed 100,000`,
    );

    const rosterRepo = new ChainRosterRepository(intelDb);
    const rosters = rosterRepo.listRosters({ status: 'active' });
    assert.ok(rosters.length >= 3, `${label}: must seed at least 3 initial chain rosters`);
    for (const slug of ['zero', 'robinhood', 'elysium']) {
      const r = rosterRepo.getRoster(slug);
      assert.ok(r, `${label}: missing chain_roster "${slug}"`);
      assert.ok(r.l1OfficialHandles.length > 0, `${label}: chain "${slug}" missing l1OfficialHandles`);
      assert.ok(r.officialAnchors.nativeGasSymbol.length > 0, `${label}: chain "${slug}" missing officialAnchors`);
    }

    const projCount = (intelDb.prepare('SELECT COUNT(*) AS c FROM projects').get() as { c: number }).c;
    assert.ok(projCount > 100, `${label}: expected >100 migrated projects, got ${projCount}`);
    const dirtyHandles = (
      intelDb
        .prepare("SELECT COUNT(*) AS c FROM projects WHERE handle LIKE '%object%' OR handle = ''")
        .get() as { c: number }
    ).c;
    assert.equal(dirtyHandles, 0, `${label}: zero "[object object]" or empty handles allowed`);

    const missingBilingual = (
      intelDb
        .prepare("SELECT COUNT(*) AS c FROM projects WHERE one_liner_zh = '' OR one_liner_en = ''")
        .get() as { c: number }
    ).c;
    assert.equal(missingBilingual, 0, `${label}: all migrated projects must have Day-1 CN+EN one-liners`);

    const badMilestonesSql =
      label === 'live-db'
        ? "SELECT COUNT(*) AS c FROM project_milestones WHERE starts_at IS NOT NULL AND ends_at IS NULL AND status = 'ended' AND COALESCE(change_note_zh, '') = ''"
        : "SELECT COUNT(*) AS c FROM project_milestones WHERE starts_at IS NOT NULL AND ends_at IS NULL AND status = 'ended'";
    const badMilestones = (intelDb.prepare(badMilestonesSql).get() as { c: number }).c;
    assert.equal(badMilestones, 0, `${label}: open-ended milestones must NEVER be silently marked ended`);

    const sampleProj = intelDb
      .prepare("SELECT handle, display_name FROM projects WHERE one_liner_en != '' LIMIT 1")
      .get() as { handle: string; display_name: string };
    const hits = searchIntelFts(intelDb, sampleProj.handle, { limit: 10 });
    assert.ok(
      hits.some((h) => h.projectHandle === sampleProj.handle),
      `${label}: FTS5 search for "${sampleProj.handle}" must return matching project`,
    );
    assert.doesNotThrow(() => {
      sanitizeFtsQuery('foo:bar* (OR) "unterminated + - ^ ~');
      searchIntelFts(intelDb, 'foo:bar* (OR) "unterminated + - ^ ~', { limit: 5 });
    }, 'FTS5 sanitizer must never crash on FTS operator characters');

    const appTables = new Set(
      (appDb.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
        (r) => r.name,
      ),
    );
    for (const t of APP_DB_TABLES) {
      assert.ok(appTables.has(t), `${label}: app.db missing table ${t}`);
    }
  } finally {
    intelDb.close();
    appDb.close();
  }
}
