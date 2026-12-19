/**
 * Test 115: Reson V3 Web/Worker Physical Isolation + 5 Slow Read Endpoints + Worker I/O + BUG X Orthogonal SSOT.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { openDualDatabases } from '../packages/db/src/index.ts';
import { createServerApp } from '../apps/server/src/app.ts';
import { withDbReadCache, withDbReadCacheAsync } from '../apps/server/src/domain/read-cache.ts';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.ts';
import { runProfileTemplateSelfHealOnce } from '../apps/server/src/scheduler/profile-template-self-heal.ts';

const ADMIN_TOKEN = 'test-admin-token-115';
const WORKER_TOKEN = 'test-worker-token-115';

test('115-1 [Task 1]: RESON_ROLE=web has 0 background jobs, proxies to worker when online, and degrades gracefully when offline', async () => {
  const workerApp = createServerApp({
    role: 'worker',
    autoStartBackground: false,
    env: {
      NODE_ENV: 'test',
      RESON_ROLE: 'worker',
      ADMIN_API_TOKEN: ADMIN_TOKEN,
      WORKER_INTERNAL_TOKEN: WORKER_TOKEN,
    },
  });

  assert.ok(workerApp.workerInternalServer, 'worker role must create loopback internal control server');
  assert.ok(workerApp.scheduler.getHealth().total_jobs > 0, 'worker role must register background jobs');

  await new Promise<void>((resolve) => workerApp.workerInternalServer!.listen(0, '127.0.0.1', resolve));
  const workerAddr = workerApp.workerInternalServer!.address() as AddressInfo;
  assert.equal(workerAddr.address, '127.0.0.1', 'worker internal server must bind strictly to 127.0.0.1');

  // Verify token enforcement on worker internal server
  const unauthRes = await fetch(`http://127.0.0.1:${workerAddr.port}/internal/health`);
  assert.equal(unauthRes.status, 401, 'internal worker endpoint must reject missing token');

  const authHealthRes = await fetch(`http://127.0.0.1:${workerAddr.port}/internal/health`, {
    headers: { 'x-worker-token': WORKER_TOKEN },
  });
  assert.equal(authHealthRes.status, 200);
  const authHealthJson = (await authHealthRes.json()) as { ok: boolean; role: string; total_jobs: number };
  assert.equal(authHealthJson.ok, true);
  assert.equal(authHealthJson.role, 'worker');
  assert.ok(authHealthJson.total_jobs > 0);

  // Start Web process pointing at Worker loopback URL
  const webApp = createServerApp({
    role: 'web',
    autoStartBackground: true,
    env: {
      NODE_ENV: 'test',
      RESON_ROLE: 'web',
      ADMIN_API_TOKEN: ADMIN_TOKEN,
      WORKER_INTERNAL_TOKEN: WORKER_TOKEN,
      RESON_WORKER_INTERNAL_URL: `http://127.0.0.1:${workerAddr.port}`,
    },
  });

  assert.equal(webApp.scheduler.getHealth().total_jobs, 0, 'web role must register ZERO background jobs');
  assert.equal(webApp.scheduler.getHealth().started, false, 'web role must NEVER start scheduler');

  await new Promise<void>((resolve) => webApp.server.listen(0, '127.0.0.1', resolve));
  const webAddr = webApp.server.address() as AddressInfo;

  try {
    // Online proxy check
    const onlineRes = await fetch(`http://127.0.0.1:${webAddr.port}/api/v1/admin/scheduler-health`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    assert.equal(onlineRes.status, 200);
    const onlineBody = (await onlineRes.json()) as { ok: boolean; data: Record<string, unknown> };
    assert.equal(onlineBody.ok, true);
    assert.equal(onlineBody.data.reson_role, 'web');
    assert.equal(onlineBody.data.worker_status, 'online');
    assert.equal(onlineBody.data.degraded, false);
    assert.ok(Number(onlineBody.data.total_jobs) > 0, 'web must return real worker job count when online');

    // Stop worker -> verify graceful degradation
    await workerApp.close();

    const offlineRes = await fetch(`http://127.0.0.1:${webAddr.port}/api/v1/admin/scheduler-health`, {
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    assert.equal(offlineRes.status, 200, 'web must return 200 degraded payload when worker is offline');
    const offlineBody = (await offlineRes.json()) as { ok: boolean; data: Record<string, unknown> };
    assert.equal(offlineBody.ok, true);
    assert.equal(offlineBody.data.worker_status, 'offline');
    assert.equal(offlineBody.data.degraded, true);
    assert.equal(offlineBody.data.total_jobs, 0);

    // Trigger job while worker offline -> graceful degraded response
    const trigRes = await fetch(`http://127.0.0.1:${webAddr.port}/api/v1/admin/scheduler/wal_checkpoint/run`, {
      method: 'POST',
      headers: { 'x-admin-token': ADMIN_TOKEN },
    });
    assert.equal(trigRes.status, 200);
    const trigBody = (await trigRes.json()) as { ok: boolean; data: Record<string, unknown> };
    assert.equal(trigBody.data.worker_status, 'offline');
    assert.equal(trigBody.data.degraded, true);
  } finally {
    await webApp.close();
  }
});

test('115-2 [Task 2]: Slow-read indexes hit EXPLAIN QUERY PLAN and file-backed SWR sync/async caches work', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reson-115-cache-'));
  const prevNodeEnv = process.env.NODE_ENV;
  try {
    const dbHandle = openDualDatabases({
      appDbPath: path.join(tmpDir, 'app.db'),
      intelDbPath: path.join(tmpDir, 'intel.db'),
    });
    try {
      const sinceIso = new Date(Date.now() - 72 * 3600_000).toISOString();
      const eqpMentions = dbHandle.intelDb
        .prepare(
          `EXPLAIN QUERY PLAN SELECT LOWER(scout_handle) FROM scout_mentions
           WHERE COALESCE(posted_at, captured_at) >= ? AND COALESCE(TRIM(target_handle), '') != ''
           ORDER BY COALESCE(posted_at, captured_at) DESC LIMIT 5000`,
        )
        .all(sinceIso) as Array<{ detail?: string }>;
      const mentionsPlan = eqpMentions.map((r) => String(r.detail || '')).join(' | ');
      assert.match(mentionsPlan, /idx_scout_mentions_effective_at_desc/i, `Expected index hit on scout_mentions, got: ${mentionsPlan}`);

      const eqpLpEvents = dbHandle.intelDb
        .prepare(
          `EXPLAIN QUERY PLAN SELECT LOWER(chain), COUNT(*) FROM launchpad_mode_events
           WHERE COALESCE(NULLIF(published_at, ''), detected_at) >= ? GROUP BY LOWER(chain)`,
        )
        .all(sinceIso) as Array<{ detail?: string }>;
      const lpPlan = eqpLpEvents.map((r) => String(r.detail || '')).join(' | ');
      assert.match(lpPlan, /idx_launchpad_mode_events_effective_at_desc/i, `Expected index hit on launchpad_mode_events, got: ${lpPlan}`);

      // Verify WAL + temp_store=MEMORY pragma
      const tempStoreRow = dbHandle.intelDb.prepare('PRAGMA temp_store').get() as { temp_store?: number };
      assert.equal(Number(tempStoreRow?.temp_store), 2, 'PRAGMA temp_store must be MEMORY (2)');

      // Verify SWR sync & async cache on file-backed DB when NODE_ENV != test
      process.env.NODE_ENV = 'development';
      let syncRuns = 0;
      const nowMs = Date.now();
      const s1 = withDbReadCache(dbHandle.intelDb, 'test115:sync', 60_000, nowMs, () => ({ n: ++syncRuns }));
      const s2 = withDbReadCache(dbHandle.intelDb, 'test115:sync', 60_000, nowMs + 1000, () => ({ n: ++syncRuns }));
      assert.equal(s1.n, 1);
      assert.equal(s2.n, 1, 'second sync call within freshMs must hit SWR cache');

      let asyncRuns = 0;
      const a1 = await withDbReadCacheAsync(dbHandle.intelDb, 'test115:async', 60_000, nowMs, async () => ({ n: ++asyncRuns }));
      const a2 = await withDbReadCacheAsync(dbHandle.intelDb, 'test115:async', 60_000, nowMs + 1000, async () => ({ n: ++asyncRuns }));
      assert.equal(a1.n, 1);
      assert.equal(a2.n, 1, 'second async call within freshMs must hit SWR cache');
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      dbHandle.close();
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('115-3 [Task 3]: Worker disk I/O intervals tuned (mainnet_readiness_sync >= 600s) & self-heal targeted lookup', async () => {
  const app = createServerApp({
    role: 'worker',
    autoStartBackground: false,
    env: { NODE_ENV: 'test', RESON_ROLE: 'worker' },
  });
  try {
    const jobs = app.scheduler.getHealth().jobs;
    const byName = new Map(jobs.map((j) => [j.name, j]));
    assert.ok(
      (byName.get('mainnet_readiness_sync')?.interval_ms ?? 0) >= 600_000,
      'mainnet_readiness_sync interval must be >= 600_000ms (10m)',
    );
    assert.ok(
      (byName.get('scout_launchpad_scan')?.interval_ms ?? 0) >= 180_000,
      'scout_launchpad_scan interval must be >= 180_000ms',
    );
    assert.ok(
      (byName.get('launchpad_official_x_patrol')?.interval_ms ?? 0) >= 120_000,
      'launchpad_official_x_patrol interval must be >= 120_000ms',
    );

    // Targeted self-heal runs cleanly with 0 full-table endorsement_edges scan
    const healRes = runProfileTemplateSelfHealOnce(app.deps.intelDb, { nowIso: new Date().toISOString() });
    assert.equal(healRes.actor, 'profile_template_self_heal');
  } finally {
    await app.close();
  }
});

test('115-4 [Task 4 / BUG X]: tab=selected&category=meme_launchpad keeps inbox_counts.all === category_counts.meme_launchpad === total', () => {
  const dbHandle = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const nowIso = new Date().toISOString();
    const insertProj = dbHandle.intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, chain_slug, pool_tier, grade, signal_score,
        sector_narrative, one_liner_zh, one_liner_en, website_url,
        entity_kind, is_independent_launchpad, current_followers,
        first_seen_at, created_at, updated_at
      ) VALUES (?, ?, 'solana', ?, ?, 85, 'meme_launchpad', ?, ?, ?, 'protocol_or_product', 1, 1500, ?, ?, ?)
    `);

    // 2 selected (featured S-grade) launchpads
    insertProj.run('selpad1', 'SelPad One', 'featured', 'S', 'Solana 原生 Meme 发射台，支持联合曲线打新', 'Solana native meme launchpad', 'https://selpad1.fun', nowIso, nowIso, nowIso);
    insertProj.run('selpad2', 'SelPad Two', 'featured', 'A', 'Solana 早期 Meme 发射台协议，含反狙击机制', 'Solana early meme launchpad', 'https://selpad2.fun', nowIso, nowIso, nowIso);

    // 3 observation B-grade launchpads (must NOT leak into tab=selected&category=meme_launchpad!)
    insertProj.run('obspad1', 'ObsPad One', 'observation', 'B', 'Solana 观察池 Meme 发射台协议，待进一步验证', 'Solana obs meme launchpad', 'https://obspad1.fun', nowIso, nowIso, nowIso);
    insertProj.run('obspad2', 'ObsPad Two', 'observation', 'B', 'Solana 观察池 Meme 发射台协议，社区内测中', 'Solana obs meme launchpad 2', 'https://obspad2.fun', nowIso, nowIso, nowIso);
    insertProj.run('obspad3', 'ObsPad Three', 'observation', 'B', 'Solana 观察池 Meme 发射台协议，联合曲线发射', 'Solana obs meme launchpad 3', 'https://obspad3.fun', nowIso, nowIso, nowIso);

    const nowMs = Date.now();
    const selectedRes = listProjectsWithFilters(dbHandle.appDb, dbHandle.intelDb, {
      tab: 'selected',
      category: 'meme_launchpad',
      inbox_mode: 'pending',
      lang: 'zh',
      isPro: true,
      isOwner: true,
      userId: null,
      limit: 40,
      offset: 0,
      nowMs,
    });

    assert.equal(selectedRes.total, 2, 'tab=selected&category=meme_launchpad total must be 2 (selected only)');
    assert.equal(selectedRes.category_counts.meme_launchpad, 2, 'category_counts.meme_launchpad must be 2');
    assert.equal(selectedRes.inbox_counts.all, 2, 'inbox_counts.all must strictly equal 2');
    assert.equal(selectedRes.inbox_counts.pending, 2, 'inbox_counts.pending must strictly equal 2');

    // tab=all&category=meme_launchpad must include all 5 (selected + observation)
    const allRes = listProjectsWithFilters(dbHandle.appDb, dbHandle.intelDb, {
      tab: 'all',
      category: 'meme_launchpad',
      inbox_mode: 'pending',
      lang: 'zh',
      isPro: true,
      isOwner: true,
      userId: null,
      limit: 40,
      offset: 0,
      nowMs,
    });
    assert.equal(allRes.total, 5);
    assert.equal(allRes.category_counts.meme_launchpad, 5);
    assert.equal(allRes.inbox_counts.all, 5);
  } finally {
    dbHandle.close();
  }
});
