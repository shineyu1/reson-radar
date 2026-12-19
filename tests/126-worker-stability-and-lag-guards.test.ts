import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDualDatabases } from '@reson/db';
import { XFetcher, backfillZeroSignalScores, SourceHealthGate } from '@reson/tools';
import { cleanupExpiredProcessedRawEvents } from '../apps/server/src/scheduler/live-runtime-jobs.js';
import { enrichTrackingItemsWithSparklines } from '../apps/server/src/domain/tracking-telemetry-service.js';
import { runChainOpportunityRadarOnce } from '../apps/server/src/agent-loop/chain-opportunity-radar.js';
import { runCompoundingJobsOnce, runCompoundingJobsOnceAsync } from '../apps/server/src/scheduler/compounding-jobs.js';
import { COMPOUNDING_ACCOUNT_BATCH_SIZE } from '../apps/server/src/scheduler/compounding-jobs-helpers.js';
import { ACCOUNT_BATCH_SIZE } from '../apps/server/src/agent-loop/pod1-scout-profile-context.js';
import {
  reviveArchivedByFollowerSurgeOnce,
  reviveArchivedByFollowerSurgeOnceAsync,
} from '../apps/server/src/scheduler/lifecycle-revive.js';
import { runProfileAvatarHydratorOnce } from '../apps/server/src/scheduler/profile-hydrator-job.js';
import { runDeletedArtifactsCheckJobOnce } from '../apps/server/src/scheduler/deleted-artifacts-job.js';
import { registerAllServerJobs } from '../apps/server/src/scheduler-jobs-bootstrap.js';
import type { BuiltinScheduler, ScheduledJobConfig } from '../apps/server/src/scheduler/index.js';

test('Deliverable B: cleanupExpiredProcessedRawEvents bounds deletes per tick', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { intelDb } = dbs;
  try {
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const oldIso = new Date(nowMs - 20 * 86_400_000).toISOString();
    const stmt = intelDb.prepare(
      `INSERT INTO raw_events (source_type, project_handle, external_id, payload_json, untrusted_wrapped, injection_detected, processed_status, received_at)
       VALUES ('tracked_tweet', 'demo', ?, '{}', 1, 0, 'processed', ?)`,
    );
    for (let i = 0; i < 12; i += 1) {
      stmt.run(`x:old_${i}`, oldIso);
    }

    const deleted1 = cleanupExpiredProcessedRawEvents(intelDb, nowMs, 14, 5);
    assert.equal(deleted1, 5);
    const remain1 = (intelDb.prepare(`SELECT COUNT(*) AS c FROM raw_events`).get() as { c: number }).c;
    assert.equal(remain1, 7);

    const deleted2 = cleanupExpiredProcessedRawEvents(intelDb, nowMs, 14, 10);
    assert.equal(deleted2, 7);
    const remain2 = (intelDb.prepare(`SELECT COUNT(*) AS c FROM raw_events`).get() as { c: number }).c;
    assert.equal(remain2, 0);
  } finally {
    dbs.close();
  }
});

test('Deliverable B: chain_opportunity_launchpad_boost persists full gate payload into agent_tasks', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { intelDb } = dbs;
  try {
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    intelDb.prepare(
      `INSERT INTO projects (handle, display_name, pool_tier, grade, chain_slug, sector_narrative, website_url, one_liner_zh, first_seen_at, created_at, updated_at)
       VALUES ('novapad_fun', 'NovaPad', 'observation', 'PENDING', 'monad', 'meme_launchpad', 'https://novapad.fun', '早期发射台', ?, ?, ?)`,
    ).run(nowIso, nowIso, nowIso);

    await runChainOpportunityRadarOnce({
      intelDb,
      nowFn: () => nowMs,
      pulseOverrides: {
        monad: { tvlUsd: 120_000_000, tvlChange7dPct: 85 },
      },
    });

    const task = intelDb
      .prepare(`SELECT task_type, payload_json FROM agent_tasks WHERE LOWER(target_handle) = 'novapad_fun' LIMIT 1`)
      .get() as { task_type?: string; payload_json?: string } | undefined;
    assert.ok(task, 'expected chain_opportunity_launchpad_boost task to be enqueued');
    assert.equal(task.task_type, 'chain_opportunity_launchpad_boost');
    const payload = JSON.parse(String(task.payload_json || '{}')) as Record<string, unknown>;
    assert.equal(payload.chain_slug, 'monad');
    assert.equal(payload.display_name, 'NovaPad');
    assert.equal(payload.website_url, 'https://novapad.fun');
  } finally {
    dbs.close();
  }
});

test('Deliverable B: tracking telemetry never fabricates last_polled_at from projects.updated_at', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { intelDb } = dbs;
  try {
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const updatedIso = new Date(nowMs - 60_000).toISOString();
    intelDb.prepare(
      `INSERT INTO projects (handle, display_name, pool_tier, grade, last_x_polled_at, first_seen_at, created_at, updated_at)
       VALUES ('unpolled_proj', 'Unpolled', 'featured', 'A', '', ?, ?, ?)`,
    ).run(updatedIso, updatedIso, updatedIso);

    const [item] = enrichTrackingItemsWithSparklines(intelDb, [{ handle: 'unpolled_proj' }], nowMs);
    assert.equal(item?.last_polled_at ?? null, null);
  } finally {
    dbs.close();
  }
});

test('Deliverable B: deploy/reson-worker.service enforces MemoryHigh and bounded V8 heap', () => {
  const serviceText = fs.readFileSync(path.resolve('deploy/reson-worker.service'), 'utf8');
  assert.match(serviceText, /MemoryHigh=640M/);
  assert.match(serviceText, /MemoryMax=768M/);
  assert.match(serviceText, /--max-old-space-size=448/);
});

function seedCompoundingFixture(
  dbs: ReturnType<typeof openDualDatabases>,
  nowMs: number,
  accountCount: number,
): void {
  const { intelDb, appDb } = dbs;
  const nowIso = new Date(nowMs).toISOString();
  const t1Iso = new Date(nowMs - 4 * 3_600_000).toISOString();
  const t2Iso = new Date(nowMs - 2 * 3_600_000).toISOString();
  const t3Iso = new Date(nowMs - 1 * 3_600_000).toISOString();

  const insProj = intelDb.prepare(`
    INSERT INTO projects (
      handle, display_name, pool_tier, grade, chain_slug, one_liner_zh, pool_reason_zh,
      bought_account_score, first_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < 12; i += 1) {
    insProj.run(`sa_win_${i}`, `Win${i}`, 'featured', i % 2 === 0 ? 'S' : 'A', 'solana', '早期协议', '', 0, t1Iso, t1Iso, nowIso);
  }
  for (let i = 0; i < 6; i += 1) {
    insProj.run(`scam_proj_${i}`, `Scam${i}`, 'dropped', 'REJECT', 'base', '仿盘钓鱼项目', '诈骗钓鱼买号', 85, t1Iso, t1Iso, nowIso);
  }
  insProj.run('benign_drop_0', 'BenignDrop', 'dropped', 'REJECT', 'ethereum', '媒体与播客账号', '非可参与的链上项目', 0, t1Iso, t1Iso, nowIso);

  const insSa = intelDb.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, pinned_immune, entity_type,
      bio, hit_count, delta_hit_count, noise_count, total_followed, following_count,
      created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (let i = 0; i < accountCount; i += 1) {
    const isNoisy = i % 9 === 0;
    const isProb = i % 7 === 0 && !isNoisy;
    const isFounder = i % 11 === 0 && !isNoisy;
    const isPinned = i === 1 || i === 2;
    const tier = i === 1 ? 'S' : i % 3 === 0 ? 'A' : 'B';
    const et = isFounder ? 'founder_builder' : i === 2 ? 'vc_fund' : 'community_hunter';
    insSa.run(
      `scout_u_${i}`,
      `Scout ${i}`,
      isProb ? 'probation' : 'active',
      isFounder ? 'founder_auto' : 'scout',
      tier,
      isNoisy ? 25 : 65,
      isPinned ? 1 : 0,
      et,
      `Web3 DeFi Solana builder #${i}`,
      isNoisy ? 0 : (i % 4),
      0,
      isNoisy ? 9 : 0,
      isNoisy ? 10 : 6,
      400,
      t1Iso,
      nowIso,
    );
  }

  const insEdge = intelDb.prepare(`
    INSERT INTO endorsement_edges (
      entity_handle, target_handle, discovery_mode, target_followers_at_seen, first_seen_at, last_seen_at
    ) VALUES (?, ?, 'live_delta', ?, ?, ?)
  `);
  for (let i = 0; i < accountCount; i += 1) {
    const h = `scout_u_${i}`;
    if (i % 9 === 0) {
      for (let s = 0; s < 5; s += 1) insEdge.run(h, `scam_proj_${s}`, 500, t2Iso, t2Iso);
    } else {
      const target = `sa_win_${i % 12}`;
      insEdge.run(h, target, 1200, i % 3 === 0 ? t1Iso : i % 3 === 1 ? t2Iso : t3Iso, t3Iso);
      if (i % 5 === 0) insEdge.run(h, 'benign_drop_0', 5000, t2Iso, t2Iso);
    }
  }
  // Shill burst cluster (>=3 non-mainstream accounts within same 30m bucket)
  for (let i = 3; i <= 7; i += 1) {
    insEdge.run(`scout_u_${i}`, 'shill_coin_xyz', 300, t3Iso, t3Iso);
  }

  intelDb.prepare(`
    INSERT INTO project_team_members (
      project_handle, person_handle, display_name, role, confidence, bidirectional_verified, source, evidence_url, first_seen_at, updated_at
    ) VALUES ('sa_win_0', 'founder_verified_0', 'Verified Founder', 'founder', 95, 1, 'project_bio', 'https://x.com/founder_verified_0', ?, ?)
  `).run(t1Iso, nowIso);

  appDb.prepare(`
    INSERT INTO user_project_states (user_id, project_handle, work_state, created_at, updated_at)
    VALUES ('u1', 'sa_win_0', 'tracking', ?, ?), ('u1', 'scam_proj_0', 'skipped', ?, ?)
  `).run(nowIso, nowIso, nowIso, nowIso);
}

test('Item 495: compounding_moat async chunked run matches sync 100% and yields across batches', async () => {
  assert.ok(COMPOUNDING_ACCOUNT_BATCH_SIZE <= 25, 'account edge batch size must stay bounded');
  assert.ok(ACCOUNT_BATCH_SIZE <= 25, 'profile context batch size must stay bounded');

  const nowMs = Date.parse('2026-12-18T18:38:00.000Z');
  const syncDbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const asyncDbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedCompoundingFixture(syncDbs, nowMs, 150);
    seedCompoundingFixture(asyncDbs, nowMs, 150);

    const syncRes = runCompoundingJobsOnce(syncDbs.intelDb, syncDbs.appDb, nowMs);
    let yieldCount = 0;
    const asyncRes = await runCompoundingJobsOnceAsync(asyncDbs.intelDb, asyncDbs.appDb, nowMs, {
      accountBatchSize: 20,
      txBatchSize: 40,
      onChunkYield: () => { yieldCount += 1; },
    });

    assert.ok(yieldCount >= 10, `Expected >= 10 event-loop yields across compounding_moat batches, got ${yieldCount}`);
    assert.equal(asyncRes.scored_accounts, syncRes.scored_accounts);
    assert.deepEqual(asyncRes.demotion_candidates, syncRes.demotion_candidates);
    assert.equal(asyncRes.founder_links_synced, syncRes.founder_links_synced);
    assert.equal(asyncRes.team_founder_rows_synced, syncRes.team_founder_rows_synced);
    assert.equal(asyncRes.shill_clusters_detected, syncRes.shill_clusters_detected);
    assert.equal(asyncRes.wins_synced, syncRes.wins_synced);
    assert.deepEqual(asyncRes.smart_money_lifecycle, syncRes.smart_money_lifecycle);
    assert.deepEqual(asyncRes.profile_recompute?.distribution, syncRes.profile_recompute?.distribution);
    assert.deepEqual(asyncRes.radar_tiers?.by_tier, syncRes.radar_tiers?.by_tier);

    const readScores = (db: ReturnType<typeof openDualDatabases>['intelDb']) =>
      db.prepare(`
        SELECT handle, pinned_immune, sample_count, early_hits, wilson_lower_95, noise_ratio, avg_lead_hours, status
        FROM compounding_source_scores ORDER BY handle ASC
      `).all();
    assert.deepEqual(readScores(asyncDbs.intelDb), readScores(syncDbs.intelDb));

    const readAccounts = (db: ReturnType<typeof openDualDatabases>['intelDb']) =>
      db.prepare(`
        SELECT handle, status, tier, pinned_immune, radar_tier, scout_power_score, watcher_quality_score
        FROM smart_accounts ORDER BY handle ASC
      `).all();
    assert.deepEqual(readAccounts(asyncDbs.intelDb), readAccounts(syncDbs.intelDb));
  } finally {
    syncDbs.close();
    asyncDbs.close();
  }
});

test('Item 495: profile_avatar_hydrator & follower-surge revival preserve exact results and yield per page', async () => {
  const nowMs = Date.parse('2026-12-18T18:10:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  const old20d = new Date(nowMs - 20 * 86_400_000).toISOString();
  const recent2d = new Date(nowMs - 2 * 86_400_000).toISOString();
  const snap5d = new Date(nowMs - 5 * 86_400_000).toISOString();

  const syncDbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const asyncDbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const seedRevival = (db: ReturnType<typeof openDualDatabases>['intelDb']) => {
      const ins = db.prepare(`
        INSERT INTO projects (
          handle, display_name, pool_tier, grade, health_status, pool_reason_zh,
          last_tweet_at, first_seen_followers, current_followers, first_seen_at, created_at, updated_at
        ) VALUES (?, ?, ?, 'B', ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (let i = 0; i < 240; i += 1) {
        const isBaselineSurge = i === 15 || i === 180;
        const isSnapSurge = i === 95;
        const isBlocked = i === 20;
        ins.run(
          `arch_p_${i}`, `Arch${i}`, 'archived',
          isBlocked ? 'confirmed_gone' : 'healthy',
          isBlocked ? '官方账号已确认失效' : '超14天无新推，自动静默归档',
          old20d,
          isBaselineSurge || isBlocked ? 10 : 100,
          isBaselineSurge || isBlocked ? 80 : 100,
          old20d, old20d, recent2d,
        );
        if (isSnapSurge) {
          db.prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, 10, 5, ?)`).run(`arch_p_${i}`, 100, snap5d);
          db.prepare(`INSERT INTO follower_snapshots (project_handle, followers, following, tweets_count, captured_at) VALUES (?, ?, 10, 5, ?)`).run(`arch_p_${i}`, 160, recent2d);
        }
      }
    };

    seedRevival(syncDbs.intelDb);
    seedRevival(asyncDbs.intelDb);

    const syncRev = reviveArchivedByFollowerSurgeOnce(syncDbs.intelDb, nowMs);
    let revivalYields = 0;
    const asyncRev = await reviveArchivedByFollowerSurgeOnceAsync(asyncDbs.intelDb, nowMs, undefined, {
      pageSize: 60,
      chunkSize: 30,
      onChunkYield: () => { revivalYields += 1; },
    });

    assert.ok(revivalYields >= 4, `Expected >= 4 yields across paginated revival scan, got ${revivalYields}`);
    assert.equal(asyncRev.scanned, syncRev.scanned);
    assert.deepEqual([...asyncRev.revived_handles].sort(), [...syncRev.revived_handles].sort());
    assert.deepEqual([...asyncRev.revived_handles].sort(), ['arch_p_15', 'arch_p_180', 'arch_p_95']);

    // Verify full runProfileAvatarHydratorOnce (backfillZeroSignalScores + chunked pulse priority + async revival)
    const db = asyncDbs.intelDb;
    const insActive = db.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, signal_score, avatar_url,
        current_followers, first_seen_followers, account_created_at, first_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (let i = 0; i < 120; i += 1) {
      insActive.run(
        `act_p_${i}`, `Act${i}`, i < 5 ? 'featured' : 'observation', 'A',
        i === 0 ? 0 : 75,
        'https://pbs.twimg.com/profile_images/1/a_200x200.jpg',
        200, 200, old20d, old20d, old20d, nowIso,
      );
    }
    // Give act_p_115 an endorsement edge with higher target_followers_at_seen -> edgeBoost=0 must win top priority!
    db.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, target_followers_at_seen, first_seen_at, last_seen_at)
      VALUES ('scout_a', 'act_p_115', 'live_delta', 5000, ?, ?)
    `).run(recent2d, recent2d);
    db.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, target_followers_at_seen, first_seen_at, last_seen_at)
      VALUES ('scout_a', 'act_p_0', 'live_delta', 100, ?, ?)
    `).run(recent2d, recent2d);

    const polledHandles: string[] = [];
    const mockFetcher = new XFetcher({
      twitterApiIoKey: '',
      minGapMs: 0,
      fetchFn: async (input) => {
        const h = String(input).split('/').pop() || 'unknown';
        polledHandles.push(h);
        return new Response(
          JSON.stringify({
            code: 200,
            user: {
              screen_name: h, name: h, followers: 5200, following: 20, tweets: 10,
              avatar_url: 'https://pbs.twimg.com/profile_images/2/b_normal.jpg',
              joined: '2025-10-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });

    let hydratorYields = 0;
    const hydRes = await runProfileAvatarHydratorOnce(db, {
      limit: 5,
      concurrency: 2,
      nowMs,
      xFetcher: mockFetcher,
      pageSize: 40,
      revivalPageSize: 60,
      onChunkYield: () => { hydratorYields += 1; },
    });

    assert.equal(hydRes.scores_backfilled, 1);
    assert.equal(hydRes.pulse_checked, 5);
    assert.ok(polledHandles.includes('act_p_115'), `edgeBoost=0 candidate act_p_115 must be prioritized, polled=${polledHandles.join(',')}`);
    assert.ok(hydratorYields >= 5, `Expected >= 5 yields during profile_avatar_hydrator, got ${hydratorYields}`);

    // Verify targeted backfillZeroSignalScores matches formula (A=76 + 1*1.5 = 77.5)
    const backfilled = db.prepare(`SELECT signal_score FROM projects WHERE handle = 'act_p_0'`).get() as { signal_score: number };
    assert.equal(backfilled.signal_score, 77.5);
    // Re-running backfillZeroSignalScores is idempotent (0 rows)
    assert.equal(backfillZeroSignalScores(db).updated, 0);
  } finally {
    syncDbs.close();
    asyncDbs.close();
  }
});

test('Item 495: deleted_artifacts_check chunked selection matches SQL ordering, respects limit & yields', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const { intelDb } = dbs;
    const nowMs = Date.parse('2026-12-18T18:36:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    const recentIso = (minsAgo: number) => new Date(nowMs - minsAgo * 60_000).toISOString();
    const old20d = new Date(nowMs - 20 * 86_400_000).toISOString();

    const insProj = intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, health_status, first_seen_at, created_at, updated_at)
      VALUES (?, ?, ?, 'A', ?, ?, ?, ?)
    `);
    const insArt = intelDb.prepare(`
      INSERT INTO tracked_tweet_artifacts (
        tweet_id, project_handle, author_handle, kind, text_excerpt,
        extracted_cas_json, extracted_urls_json, captured_at, last_checked_at, status
      ) VALUES (?, ?, ?, 'announcement', 'Launch update', '[]', '[]', ?, ?, ?)
    `);

    for (let i = 0; i < 95; i += 1) {
      const tier = i < 80 ? (i % 2 === 0 ? 'featured' : 'tracked') : 'observation';
      const health = i === 0 ? 'confirmed_gone' : 'healthy';
      insProj.run(`del_p_${i}`, `DelP${i}`, tier, health, recentIso(1000), recentIso(1000), nowIso);

      // Checked earlier or never checked (empty last_checked_at must sort FIRST, then newest captured_at DESC)
      const lastChecked = i >= 60 && i < 66 ? '' : recentIso(500 - i);
      insArt.run(`tw_${i}_alive`, `del_p_${i}`, `del_p_${i}`, recentIso(200 - i), lastChecked, 'alive');
      // Old >14d artifact must be excluded
      insArt.run(`tw_${i}_stale`, `del_p_${i}`, `del_p_${i}`, old20d, '', 'alive');
      // Already deleted artifact must be excluded
      insArt.run(`tw_${i}_del`, `del_p_${i}`, `del_p_${i}`, recentIso(10), '', 'deleted');
    }

    // Reference SQL result (ground truth)
    const cutoff14dIso = new Date(nowMs - 14 * 86_400_000).toISOString();
    const expectedIds = (intelDb.prepare(`
      SELECT a.tweet_id
      FROM tracked_tweet_artifacts a
      INNER JOIN projects p ON LOWER(p.handle) = LOWER(a.project_handle)
      WHERE a.status = 'alive'
        AND p.pool_tier IN ('tracked', 'featured')
        AND p.health_status != 'confirmed_gone'
        AND a.captured_at >= ?
      ORDER BY COALESCE(a.last_checked_at, '') ASC, a.captured_at DESC
      LIMIT 10
    `).all(cutoff14dIso) as Array<{ tweet_id: string }>).map((r) => r.tweet_id);
    assert.equal(expectedIds.length, 10);

    const probedIds: string[] = [];
    let chunkYields = 0;
    const res = await runDeletedArtifactsCheckJobOnce({
      intelDb,
      nowFn: () => nowMs,
      limit: 10,
      minGapMs: 0,
      handleChunkSize: 20,
      healthGate: new SourceHealthGate(),
      onChunkYield: () => { chunkYields += 1; },
      fetchFn: async (input) => {
        const id = String(input).split('/status/')[1] || '';
        probedIds.push(id);
        if (id === expectedIds[0]) {
          return new Response(JSON.stringify({ code: 404, message: 'Tweet not found' }), { status: 404 });
        }
        return new Response(JSON.stringify({ code: 200, tweet: { id } }), { status: 200 });
      },
    });

    assert.ok(chunkYields >= 3, `Expected >= 3 chunk yields across 80 handles / 20, got ${chunkYields}`);
    assert.deepEqual(probedIds, expectedIds, 'chunked selector must probe the exact same top-10 tweet_ids in exact order');
    assert.equal(res.sampled, 10);
    assert.equal(res.deleted, 1);
    assert.equal(res.alive, 9);
  } finally {
    dbs.close();
  }
});

test('Item 495: heavy worker jobs are staggered off :00 pileup with unique offsets in production', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const registered = new Map<string, ScheduledJobConfig>();
    const fakeScheduler: BuiltinScheduler = {
      register(job) { registered.set(job.name, job); },
      start() {},
      stop() {},
      async runJobNow() { return { ok: true }; },
      getHealth() { return { started: false, uptime_seconds: 0, total_jobs: registered.size, active_in_flight: 0, jobs: [] }; },
    };

    registerAllServerJobs({
      scheduler: fakeScheduler,
      appDb: dbs.appDb,
      intelDb: dbs.intelDb,
      brain: {} as never,
      env: { NODE_ENV: 'production', LIVE_SENSORS_ENABLED: '1' },
      governanceDir: path.resolve('governance'),
      bepusdtClient: {} as never,
      bossNotifier: { notifyAgentIssue: async () => ({ sent: false }) } as never,
      fastLane: { processEvent: async () => ({ action: 'ignore' } as never) },
      earlyTeaserEnabled: false,
      nowFn: () => Date.parse('2026-12-18T18:00:00.000Z'),
      fetchFn: globalThis.fetch,
    });

    const heavyNames = [
      'compounding_moat',
      'deleted_artifacts_check',
      'profile_avatar_hydrator',
      'profile_template_self_heal',
      'proactive_hunter',
      'rl_reward_backtest',
      'wal_checkpoint',
      'defillama_new_protocols',
    ];
    const staggers = new Set<number>();
    for (const name of heavyNames) {
      const cfg = registered.get(name);
      assert.ok(cfg, `Missing registered job: ${name}`);
      const st = Number(cfg.staggerMs || 0);
      assert.ok(st > 0, `Heavy job ${name} must have staggerMs > 0 in production`);
      assert.equal(staggers.has(st), false, `Duplicate staggerMs=${st} on heavy job ${name}`);
      staggers.add(st);
    }
  } finally {
    dbs.close();
  }
});
