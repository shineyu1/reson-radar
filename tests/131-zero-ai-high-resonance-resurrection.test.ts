import assert from 'node:assert/strict';
import test from 'node:test';

import { passesForegroundAiGate } from '@reson/core';
import { openDualDatabases } from '@reson/db';
import { IntelWriteGate, recordMatureEntityInRegistry } from '@reson/tools';
import { runSmartFollowDeltaSyncOnce } from '../apps/server/src/agent-loop/follow-delta-sync.js';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import { evaluateBackgroundAnalystGate } from '../apps/server/src/scheduler/analyst-task-gate.js';
import {
  resetAnalystWorkerStateForTest,
  runAnalystTaskWorkerOnce,
  runPool3TierPollOnceAsync,
} from '../apps/server/src/scheduler/live-runtime-jobs.js';
import {
  ZERO_AI_RESURRECTION_PRIORITY,
  ZERO_AI_RESURRECTION_TASK_TYPE,
  runZeroAiHighResonanceResurrectionSweepOnce,
  tryResurrectZeroAiProjectOnHighResonance,
} from '../apps/server/src/scheduler/zero-ai-resurrection.js';

const NOW_ISO = '2026-12-18T20:30:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const EARLIER_ISO = '2026-12-11T10:00:00.000Z';
const FUTURE_COOLDOWN_ISO = '2026-12-25T20:30:00.000Z';

function seedSmartAccount(
  intelDb: ReturnType<typeof openDualDatabases>['intelDb'],
  handle: string,
  tier: 'S' | 'A' | 'B' = 'S',
  extra: { followingHead?: string[]; radarTier?: string; pinned?: number } = {},
) {
  intelDb
    .prepare(
      `INSERT OR REPLACE INTO smart_accounts (
        handle, tier, weight, status, web3_purity, radar_tier, pinned_immune,
        following_count, following_head_json, last_scanned_at, created_at, updated_at
      ) VALUES (?, ?, ?, 'active', 1, ?, ?, 200, ?, '', ?, ?)`,
    )
    .run(
      handle,
      tier,
      tier === 'S' ? 92 : 75,
      extra.radarTier ?? 'elite_hunter',
      extra.pinned ?? (tier === 'S' ? 1 : 0),
      JSON.stringify(extra.followingHead ?? ['already_followed_acc']),
      EARLIER_ISO,
      NOW_ISO,
    );
}

function seedEndorsement(
  intelDb: ReturnType<typeof openDualDatabases>['intelDb'],
  scoutHandle: string,
  targetHandle: string,
  seenAt = NOW_ISO,
) {
  intelDb
    .prepare(
      `INSERT OR REPLACE INTO endorsement_edges (
        entity_handle, target_handle, discovery_mode, source, source_type,
        cluster_tag, target_followers_at_seen, endorse_weight, first_seen_at, last_seen_at
      ) VALUES (?, ?, 'live_delta', 'following_sync', 'twitter_follow', 'launchpad', 131, 90, ?, ?)`,
    )
    .run(scoutHandle, targetHandle, seenAt, seenAt);
}

function seedZeroAiDroppedOftfun(
  intelDb: ReturnType<typeof openDualDatabases>['intelDb'],
  handle = 'oftfun',
) {
  intelDb
    .prepare(
      `INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, pool_level,
        sector_narrative, one_liner_zh, one_liner_en, pool_reason_zh,
        website_url, entity_kind, is_independent_launchpad, cooldown_until,
        signal_score, first_seen_followers, current_followers, first_discoverer,
        first_seen_at, created_at, updated_at
      ) VALUES (
        ?, 'OFTFUN', 'dropped', 'REJECT', 'new_project', 0,
        'Meme Launchpad',
        '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。',
        'Insufficient smart-money resonance (0 AI).',
        'V3 发射台纯度清洗：0-AI 未核验占位条目已撤出发射台',
        'https://oft.fun', 'synthetic_placeholder', 0, ?,
        100, 131, 131, 'rk_bitcoin',
        ?, ?, ?
      )`,
    )
    .run(handle, FUTURE_COOLDOWN_ISO, EARLIER_ISO, EARLIER_ISO, NOW_ISO);
}

test('131-1A: Incremental follow-delta resurrects 0-AI dropped @oftfun on high resonance, stays behind foreground AI gate until AI finishes', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun');
    seedSmartAccount(dbs.intelDb, 'rk_bitcoin', 'A');
    seedSmartAccount(dbs.intelDb, 'hunter_s1', 'S');
    seedSmartAccount(dbs.intelDb, 'hunter_s2', 'S', { followingHead: ['some_other_proj'] });

    // Only 2 scouts (1 A + 1 S): still below >=3 distinct or >=2 S-tier threshold
    seedEndorsement(dbs.intelDb, 'rk_bitcoin', 'oftfun', EARLIER_ISO);
    seedEndorsement(dbs.intelDb, 'hunter_s1', 'oftfun', NOW_ISO);
    const beforeThreshold = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'oftfun', {
      appDb: dbs.appDb,
      nowMs: NOW_MS,
    });
    assert.equal(beforeThreshold.resurrected, false);
    assert.match(beforeThreshold.reason, /^below_threshold_/);

    // Now hunter_s2 (2nd S-tier, 3rd distinct) follows @oftfun in smart_follow_delta_sync
    const mockFetch: typeof globalThis.fetch = async (url) => {
      const u = String(url);
      if (u.includes('hunter_s2')) {
        return new Response(
          JSON.stringify({
            code: 200,
            results: [
              {
                screen_name: 'oftfun',
                name: 'OFTFUN',
                description: 'Meme launchpad built on AnubisLayer1',
                followers: 131,
                following: 5,
                tweets: 12,
                website: { url: 'https://oft.fun' },
              },
              { screen_name: 'some_other_proj', name: 'Other', description: 'web3', followers: 50 },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ code: 200, results: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    };

    const syncRes = await runSmartFollowDeltaSyncOnce({
      intelDb: dbs.intelDb,
      appDb: dbs.appDb,
      fetchFn: mockFetch,
      nowFn: () => NOW_MS,
      maxAccounts: 10,
      minGapMs: 0,
    });
    assert.ok(syncRes.escalatedProjects.includes('oftfun'), 'oftfun must be escalated on 3rd smart follow / 2nd S-tier');
    assert.equal(syncRes.tasksEnqueued, 1);

    const revivedRow = dbs.intelDb
      .prepare(
        `SELECT pool_tier, grade, entity_kind, is_independent_launchpad, cooldown_until, one_liner_zh, pool_reason_zh
         FROM projects WHERE handle = 'oftfun'`,
      )
      .get() as Record<string, unknown>;
    assert.equal(revivedRow.pool_tier, 'observation');
    assert.equal(revivedRow.grade, 'PENDING');
    assert.equal(revivedRow.entity_kind, null, 'synthetic_placeholder stamp must be cleared');
    assert.equal(revivedRow.is_independent_launchpad, null, 'is_independent_launchpad=0 stamp must be cleared');
    assert.equal(revivedRow.cooldown_until, '', 'stale cooldown must be cleared');
    assert.ok(!String(revivedRow.one_liner_zh).includes('聪明钱共振不足'), 'stale 0-AI stub copy must be replaced');
    assert.equal(passesForegroundAiGate(revivedRow as any), false, 'revived PENDING stub must NOT penetrate foreground AI gate');

    const fgAllBefore = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'all', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    const fgSelBefore = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.ok(!fgAllBefore.items.some((x: Record<string, unknown>) => x.handle === 'oftfun'));
    assert.ok(!fgSelBefore.items.some((x: Record<string, unknown>) => x.handle === 'oftfun'));

    // Verify analyst task was enqueued and passes strict production gate (enforceInTest: true)
    const taskRow = dbs.intelDb
      .prepare(`SELECT id, task_type, priority, status, payload_json FROM agent_tasks WHERE LOWER(target_handle) = 'oftfun'`)
      .get() as { id: string; task_type: string; priority: number; status: string; payload_json: string } | undefined;
    assert.ok(taskRow);
    assert.equal(taskRow.task_type, ZERO_AI_RESURRECTION_TASK_TYPE);
    assert.equal(taskRow.priority, ZERO_AI_RESURRECTION_PRIORITY);
    assert.equal(taskRow.status, 'queued');

    const gateDecision = evaluateBackgroundAnalystGate(dbs.intelDb, {
      targetHandle: 'oftfun',
      taskType: taskRow.task_type,
      payload: JSON.parse(taskRow.payload_json),
      nowMs: NOW_MS,
      enforceInTest: true,
    });
    assert.equal(gateDecision.allow, true, `analyst gate must allow resurrected task, got ${gateDecision.reason}`);

    // Execute analyst_task_worker -> AI writes real verdict -> now visible in foreground Discover
    resetAnalystWorkerStateForTest(dbs.intelDb);
    const writeGate = new IntelWriteGate(dbs.intelDb);
    const workerRes = await runAnalystTaskWorkerOnce({
      intelDb: dbs.intelDb,
      nowFn: () => NOW_MS + 10_000,
      bossNotifier: { notifyAgentIssue: async () => ({ sent: false }), notifySmartAccountDemotion: async () => ({ sent: false }) } as any,
      brain: {
        engineName: 'test-mock-brain',
        async runAnalystTask(task) {
          await writeGate.upsertProject({
            handle: task.targetHandle!,
            display_name: 'OFTFUN',
            pool_tier: 'featured',
            grade: 'A',
            opportunity_kind: 'new_project',
            chain_slug: 'anubis',
            chain_label: 'Anubis',
            sector_narrative: 'Meme Launchpad',
            one_liner_zh: 'AnubisLayer1 原生 Meme 发射台，已获多位核心猎手集中关注。',
            one_liner_en: 'Native meme launchpad on AnubisLayer1 with strong hunter resonance.',
            website_url: 'https://oft.fun',
            entity_kind: 'protocol_or_product',
            is_independent_launchpad: 1,
            token_status: 'pre_tge',
            last_researched_at: new Date(NOW_MS + 10_000).toISOString(),
            evidence_ref: [{ source_type: 'x', source_url: 'https://x.com/oftfun', tool_name: 'x_fetcher', fetched_at: NOW_ISO, ok: true }],
            now_iso: new Date(NOW_MS + 10_000).toISOString(),
          });
          return { grade: 'A', stepsUsed: 2 } as any;
        },
      } as any,
    });
    assert.equal(workerRes.completed, 1);

    const fgSelAfter = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS + 15_000 });
    assert.ok(fgSelAfter.items.some((x: Record<string, unknown>) => x.handle === 'oftfun'), 'oftfun must surface in Selected after real AI completes');
  } finally {
    dbs.close();
  }
});

test('131-1B: Backlog self-heal sweep in runPool3TierPollOnceAsync resurrects @oftfun_backlog already at 10 smart accounts', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun_backlog');
    for (let i = 1; i <= 9; i += 1) {
      seedSmartAccount(dbs.intelDb, `s_hunter_${i}`, 'S');
      seedEndorsement(dbs.intelDb, `s_hunter_${i}`, 'oftfun_backlog', NOW_ISO);
    }
    seedSmartAccount(dbs.intelDb, 'a_hunter_1', 'A');
    seedEndorsement(dbs.intelDb, 'a_hunter_1', 'oftfun_backlog', EARLIER_ISO);

    const pollRes = await runPool3TierPollOnceAsync(dbs.intelDb, NOW_MS, dbs.appDb);
    assert.equal(pollRes.zero_ai_resurrection.resurrected_count, 1);
    assert.equal(pollRes.zero_ai_resurrection.enqueued_count, 1);
    assert.deepEqual(pollRes.zero_ai_resurrection.resurrected_handles, ['oftfun_backlog']);

    const row = dbs.intelDb
      .prepare(`SELECT pool_tier, grade, entity_kind, is_independent_launchpad FROM projects WHERE handle = 'oftfun_backlog'`)
      .get() as Record<string, unknown>;
    assert.equal(row.pool_tier, 'observation');
    assert.equal(row.grade, 'PENDING');
    assert.equal(row.entity_kind, null);
    assert.equal(row.is_independent_launchpad, null);

    // Still blocked from foreground until AI completes
    const fg = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'all', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.ok(!fg.items.some((x: Record<string, unknown>) => x.handle === 'oftfun_backlog'));
  } finally {
    dbs.close();
  }
});

test('131-2: Real-AI REJECT verdicts are NEVER resurrected even with heavy S-tier resonance', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (let i = 1; i <= 6; i += 1) seedSmartAccount(dbs.intelDb, `elite_${i}`, 'S');

    // Case A: Real AI summary in one_liner_zh
    dbs.intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, one_liner_zh, pool_reason_zh, first_seen_at, created_at, updated_at)
      VALUES ('real_ai_summary_trash', 'TrashA', 'dropped', 'REJECT', '纯空气土狗币，无产品无团队，无早期参与价值。', 'AI 研判淘汰', ?, ?, ?)
    `).run(EARLIER_ISO, EARLIER_ISO, NOW_ISO);

    // Case B: Completed non-PENDING analyst task in agent_tasks (even if summary looks like 0-AI stub)
    seedZeroAiDroppedOftfun(dbs.intelDb, 'real_ai_task_trash');
    dbs.intelDb.prepare(`
      INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, priority, result_json, created_by, created_at, finished_at)
      VALUES ('t_done_1', 'follow_delta_live_discovery', 'analyst', 'real_ai_task_trash', 'completed', 90, '{"grade":"REJECT"}', 'follow_delta_sync', ?, ?)
    `).run(EARLIER_ISO, NOW_ISO);

    // Case C: Non-empty last_researched_at
    seedZeroAiDroppedOftfun(dbs.intelDb, 'real_ai_researched_trash');
    dbs.intelDb.prepare(`UPDATE projects SET last_researched_at = ? WHERE handle = 'real_ai_researched_trash'`).run(NOW_ISO);

    for (const h of ['real_ai_summary_trash', 'real_ai_task_trash', 'real_ai_researched_trash']) {
      for (let i = 1; i <= 6; i += 1) seedEndorsement(dbs.intelDb, `elite_${i}`, h, NOW_ISO);
      const single = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, h, { appDb: dbs.appDb, nowMs: NOW_MS });
      assert.equal(single.resurrected, false, `${h} must never be resurrected`);
    }

    const sweep = runZeroAiHighResonanceResurrectionSweepOnce(dbs.intelDb, { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(sweep.resurrected_count, 0);
    assert.equal(sweep.enqueued_count, 0);
  } finally {
    dbs.close();
  }
});

test('131-3: Mature entity registry, user-muted, manual-banned, and genuine synthetic handles are NEVER resurrected', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (let i = 1; i <= 6; i += 1) seedSmartAccount(dbs.intelDb, `s_guard_${i}`, 'S');

    // A: Mature entity registry
    seedZeroAiDroppedOftfun(dbs.intelDb, 'mature_giant_stub');
    recordMatureEntityInRegistry(dbs.intelDb, {
      handle: 'mature_giant_stub',
      entityCategory: 'mature_giant',
      reasonZh: '成熟老盘',
      source: 'ai_verdict',
      followers: 500_000,
      nowIso: NOW_ISO,
    });

    // B: User-muted in app.db
    seedZeroAiDroppedOftfun(dbs.intelDb, 'user_muted_stub');
    dbs.appDb.prepare(`
      INSERT INTO user_project_states (user_id, project_handle, work_state, muted_at, created_at, updated_at)
      VALUES ('u_owner', 'user_muted_stub', 'inbox', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);

    // C: Manual ban reason
    seedZeroAiDroppedOftfun(dbs.intelDb, 'manual_banned_stub');
    dbs.intelDb.prepare(`UPDATE projects SET pool_reason_zh = '人工封禁：确认诈骗盘' WHERE handle = 'manual_banned_stub'`).run();

    // D: Genuine synthetic placeholder handle
    seedZeroAiDroppedOftfun(dbs.intelDb, 'monad_native_dex_and_launchpad');

    for (const h of ['mature_giant_stub', 'user_muted_stub', 'manual_banned_stub', 'monad_native_dex_and_launchpad']) {
      for (let i = 1; i <= 6; i += 1) seedEndorsement(dbs.intelDb, `s_guard_${i}`, h, NOW_ISO);
    }

    const sweep = runZeroAiHighResonanceResurrectionSweepOnce(dbs.intelDb, { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(sweep.resurrected_count, 0);
    assert.equal(sweep.enqueued_count, 0);

    const rMature = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'mature_giant_stub', { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(rMature.reason, 'mature_or_infra_entity');
    const rMuted = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'user_muted_stub', { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(rMuted.reason, 'user_muted');
    const rBanned = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'manual_banned_stub', { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(rBanned.reason, 'manual_ban');
    const rSynth = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'monad_native_dex_and_launchpad', { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(rSynth.reason, 'genuine_synthetic_placeholder');
  } finally {
    dbs.close();
  }
});

test('131-4: Idempotency — repeated sweeps & pre-existing queued tasks never duplicate analyst_tasks', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (let i = 1; i <= 4; i += 1) seedSmartAccount(dbs.intelDb, `idem_${i}`, 'S');

    // Project 1: normal resurrection -> second sweep must be a 0-op
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun_idem1');
    // Project 2: already has a queued analyst task -> resurrects row but must NOT insert duplicate task
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun_idem2');
    dbs.intelDb.prepare(`
      INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, priority, payload_json, created_by, created_at)
      VALUES ('t_existing_q', 'follow_delta_live_discovery', 'analyst', 'oftfun_idem2', 'queued', 85, '{}', 'follow_delta_sync', ?)
    `).run(NOW_ISO);

    for (const h of ['oftfun_idem1', 'oftfun_idem2']) {
      for (let i = 1; i <= 4; i += 1) seedEndorsement(dbs.intelDb, `idem_${i}`, h, NOW_ISO);
    }

    const first = runZeroAiHighResonanceResurrectionSweepOnce(dbs.intelDb, { appDb: dbs.appDb, nowMs: NOW_MS });
    assert.equal(first.resurrected_count, 2);
    assert.equal(first.enqueued_count, 1, 'oftfun_idem2 already had a queued task so only 1 new task should be created');
    assert.equal(first.skipped_dedup, 1);

    // Existing queued task for oftfun_idem2 should have its priority bumped to 93
    const existingTask = dbs.intelDb
      .prepare(`SELECT priority FROM agent_tasks WHERE id = 't_existing_q'`)
      .get() as { priority: number };
    assert.equal(existingTask.priority, ZERO_AI_RESURRECTION_PRIORITY);

    // Second sweep immediately after -> 0 resurrected, 0 enqueued
    const second = runZeroAiHighResonanceResurrectionSweepOnce(dbs.intelDb, { appDb: dbs.appDb, nowMs: NOW_MS + 60_000 });
    assert.equal(second.resurrected_count, 0);
    assert.equal(second.enqueued_count, 0);

    const totalTasks = dbs.intelDb
      .prepare(`SELECT COUNT(*) AS c FROM agent_tasks WHERE LOWER(target_handle) IN ('oftfun_idem1', 'oftfun_idem2')`)
      .get() as { c: number };
    assert.equal(totalTasks.c, 2);
  } finally {
    dbs.close();
  }
});

test('131-5: Historical 0-AI parked completed analyst task (exact @oftfun 12-11 prod scenario) still resurrects while real-AI completed task stays blocked', async () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (let i = 1; i <= 9; i += 1) seedSmartAccount(dbs.intelDb, `oft_s_${i}`, 'S');
    seedSmartAccount(dbs.intelDb, 'rk_bitcoin', 'A');

    // Exact @oftfun production state: dropped/REJECT by V3 cleanup + historical 12-11 completed 0-AI parked task with grade="B"
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun_prod_exact');
    dbs.intelDb
      .prepare(
        `INSERT INTO agent_tasks (
          id, task_type, assigned_role, target_handle, status, priority, steps_used, result_json, created_by, created_at, finished_at
        ) VALUES (?, 'follow_delta_live_discovery', 'analyst', 'oftfun_prod_exact', 'completed', 88, 1, ?, 'follow_delta_sync', ?, ?)`,
      )
      .run(
        'task_oftfun_1211_zero_ai',
        JSON.stringify({
          grade: 'B',
          stepsUsed: 1,
          summary_zh: '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。',
        }),
        EARLIER_ISO,
        EARLIER_ISO,
      );

    // Control case: same 0-AI project row + historical 0-AI task PLUS a real AI REJECT completed task -> must remain blocked
    seedZeroAiDroppedOftfun(dbs.intelDb, 'oftfun_real_ai_control');
    dbs.intelDb
      .prepare(
        `INSERT INTO agent_tasks (
          id, task_type, assigned_role, target_handle, status, priority, steps_used, result_json, created_by, created_at, finished_at
        ) VALUES
          ('t_ctrl_zero_ai', 'follow_delta_live_discovery', 'analyst', 'oftfun_real_ai_control', 'completed', 88, 1, ?, 'follow_delta_sync', ?, ?),
          ('t_ctrl_real_ai', 'follow_delta_live_discovery', 'analyst', 'oftfun_real_ai_control', 'completed', 92, 3, ?, 'follow_delta_sync', ?, ?)`,
      )
      .run(
        JSON.stringify({ grade: 'B', stepsUsed: 1, summary_zh: '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。' }),
        EARLIER_ISO,
        EARLIER_ISO,
        JSON.stringify({ grade: 'REJECT', stepsUsed: 3, summary_zh: '确认属于空气仿盘且无独立产品，淘汰。' }),
        NOW_ISO,
        NOW_ISO,
      );

    for (const h of ['oftfun_prod_exact', 'oftfun_real_ai_control']) {
      seedEndorsement(dbs.intelDb, 'rk_bitcoin', h, EARLIER_ISO);
      for (let i = 1; i <= 9; i += 1) seedEndorsement(dbs.intelDb, `oft_s_${i}`, h, NOW_ISO);
    }

    // Single-handle check on control must stay blocked
    const ctrlSingle = tryResurrectZeroAiProjectOnHighResonance(dbs.intelDb, 'oftfun_real_ai_control', {
      appDb: dbs.appDb,
      nowMs: NOW_MS,
    });
    assert.equal(ctrlSingle.resurrected, false);
    assert.equal(ctrlSingle.reason, 'has_completed_real_ai_task');

    // Periodic sweep resurrects exact @oftfun scenario and leaves control untouched
    const pollRes = await runPool3TierPollOnceAsync(dbs.intelDb, NOW_MS, dbs.appDb);
    assert.equal(pollRes.zero_ai_resurrection.resurrected_count, 1);
    assert.equal(pollRes.zero_ai_resurrection.enqueued_count, 1);
    assert.deepEqual(pollRes.zero_ai_resurrection.resurrected_handles, ['oftfun_prod_exact']);

    const revived = dbs.intelDb
      .prepare(`SELECT pool_tier, grade, entity_kind, is_independent_launchpad FROM projects WHERE handle = 'oftfun_prod_exact'`)
      .get() as Record<string, unknown>;
    assert.equal(revived.pool_tier, 'observation');
    assert.equal(revived.grade, 'PENDING');
    assert.equal(revived.entity_kind, null);
    assert.equal(revived.is_independent_launchpad, null);

    const queued = dbs.intelDb
      .prepare(`SELECT task_type, priority, status FROM agent_tasks WHERE LOWER(target_handle) = 'oftfun_prod_exact' AND status = 'queued'`)
      .get() as { task_type: string; priority: number; status: string } | undefined;
    assert.ok(queued, 'exact @oftfun scenario must enqueue a new high-priority analyst task');
    assert.equal(queued.task_type, ZERO_AI_RESURRECTION_TASK_TYPE);
    assert.equal(queued.priority, ZERO_AI_RESURRECTION_PRIORITY);

    const ctrlRow = dbs.intelDb
      .prepare(`SELECT pool_tier, grade FROM projects WHERE handle = 'oftfun_real_ai_control'`)
      .get() as { pool_tier: string; grade: string };
    assert.equal(ctrlRow.pool_tier, 'dropped');
    assert.equal(ctrlRow.grade, 'REJECT');
  } finally {
    dbs.close();
  }
});
