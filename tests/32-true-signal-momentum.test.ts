/**
 * Suite 32 — Global True Signal Momentum, Live Endorsement Avatar Hydration & Anti-Follower-Worship Verification.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import {
  computeCrossCircleResonance,
  detectPostOpenPaidWageringOrGacha,
  evaluateProjectMomentum,
  evaluateRecommendedScore,
} from '@reson/tools';
import { openDualDatabases } from '@reson/db';
import { ensureSmartAccountFiveAxisColumns } from '../apps/server/src/agent-loop/index.js';
import { runRewardBacktestOnce } from '../apps/server/src/agent-loop/rl-reward-backtester.js';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-11-29T01:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

test('32-1: evaluateProjectMomentum ranks smart-money inflow & actionable milestones far above +500% giveaway follower spikes', () => {
  const giveawayBotPump = evaluateProjectMomentum({
    recent7dSmartScouts: 0,
    recent7dInsiderScouts: 0,
    hasConfirmedActionable48h: false,
    hasActiveDatedMilestone: false,
    signalScore: 78,
    followers24hDelta: 8500,
    followers24hPct: 540,
    nowMs: NOW_MS,
  });

  const quietSmartAlpha = evaluateProjectMomentum({
    recent7dSmartScouts: 2,
    recent7dInsiderScouts: 1,
    totalSmartScouts: 4,
    hasConfirmedActionable48h: true,
    hasActiveDatedMilestone: true,
    isUrgent48h: true,
    signalScore: 86,
    followers24hDelta: 18,
    followers24hPct: 1.2,
    nowMs: NOW_MS,
  });

  assert.ok(giveawayBotPump.organicTieBreakerPoints <= 8, 'Organic follower tie-breaker must never exceed 8 pts');
  assert.ok(quietSmartAlpha.momentumScore >= 65, `Expected quietSmartAlpha >= 65, got ${quietSmartAlpha.momentumScore}`);
  assert.ok(quietSmartAlpha.momentumScore > giveawayBotPump.momentumScore * 4);
  assert.equal(quietSmartAlpha.isWarming, true);
});

test('32-2: computeCrossCircleResonance caps <1K follower bonus to <=3 pts and grants 0 follower bonus to watery scouts', () => {
  const tinyFollowersSingle = computeCrossCircleResonance({
    targetFollowers: 180,
    scouts: [{ handle: 's1', powerScore: 55, roleAxis: 'roaming_hunter', socialCircle: 'cn_a', hygieneTier: 'normal' }],
  });
  const midFollowersSingle = computeCrossCircleResonance({
    targetFollowers: 12000,
    scouts: [{ handle: 's1', powerScore: 55, roleAxis: 'roaming_hunter', socialCircle: 'cn_a', hygieneTier: 'normal' }],
  });
  assert.ok(
    tinyFollowersSingle.resonanceScore - midFollowersSingle.resonanceScore <= 3,
    `Follower size gap must never add >3 pts (got ${tinyFollowersSingle.resonanceScore} vs ${midFollowersSingle.resonanceScore})`,
  );

  const wateryTiny = computeCrossCircleResonance({
    targetFollowers: 95,
    scouts: [{ handle: 'w1', powerScore: 40, roleAxis: 'alpha_kol', socialCircle: 'c1', hygieneTier: 'watery' }],
  });
  assert.ok(wateryTiny.resonanceScore <= 3);
});

test('32-3: Live endorsement hydration populates smart_circle avatars when endorsement_summary_json is "{}" + free_gas cost filter + warming tab', async () => {
  const fx = await startTestApp({
    env: { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-32', AUTH_SESSION_SALT: 'salt-32' },
    nowFn: () => NOW_MS,
  });
  try {
    const { intelDb } = fx.app.deps;
    ensureSmartAccountFiveAxisColumns(intelDb);

    intelDb.prepare(`
      INSERT INTO smart_accounts (handle, display_name, status, tier, weight, scout_power_score, entity_type, avatar_url, hygiene_tier, created_at, updated_at)
      VALUES
        ('priv_vc_1', 'PrivateVC', 'active', 'S', 85, 88, 'vc_fund', 'https://pbs.twimg.com/profile_images/111/vc1.jpg', 'sniper', ?, ?),
        ('priv_hunter_2', 'PrivHunter', 'active', 'A', 65, 72, 'community_hunter', 'https://pbs.twimg.com/profile_images/222/h2.jpg', 'normal', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    const oldSeen = '2026-11-20T00:00:00.000Z';
    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label, signal_score,
        current_followers, first_seen_followers, followers_24h_pct, followers_24h_delta,
        first_discoverer, endorsement_summary_json, cost_breakdown_json,
        one_liner_zh, one_liner_en, how_to_play_zh, first_seen_at, created_at, updated_at
      ) VALUES
        ('live_edge_gem', 'LiveEdgeGem', 'featured', 'S', 'giwa', 'GIWA', 90, 900, 850, 0.5, 4, 'priv_hunter_2', '{}', '{"tier":"gas_only"}', 'GIWA 测试网零成本交互', 'GIWA gas-only play', '领水交互测试网，仅需少量 Gas', ?, ?, ?),
        ('bot_spike_proj', 'BotSpikeProj', 'featured', 'A', 'giwa', 'GIWA', 75, 18000, 3000, 420.0, 9000, 'faucet:search', '{}', '{"tier":"high_capital"}', '高本金锁仓池', 'High capital pool', '需存入 1000 USDC 锁仓 90 天', ?, ?, ?)
    `).run(oldSeen, oldSeen, NOW_ISO, oldSeen, oldSeen, NOW_ISO);

    intelDb.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, first_seen_at, last_seen_at)
      VALUES ('priv_vc_1', 'live_edge_gem', 'live_delta', ?, ?)
    `).run(NOW_ISO, NOW_ISO);

    // 1. Selected list hydrates smart_circle (2 scouts: priv_vc_1 edge + priv_hunter_2 first_discoverer) with ZERO handle leak
    const listRes = await reqJson(fx.baseUrl, '/api/v1/projects?tab=selected');
    assert.equal(listRes.status, 200);
    const items = (listRes.json as { data: { items: Array<Record<string, unknown>> } }).data.items;
    const gem = items.find((i) => i.handle === 'live_edge_gem')!;
    const end = gem.endorsements as { total: number; institutional_count: number; avatar_stack: Array<{ avatar_url: string }> };
    assert.equal(end.total, 2, 'Must hydrate both live edge scout and vetted first_discoverer');
    assert.equal(end.institutional_count, 1);
    assert.equal(end.avatar_stack.length, 2);
    const rawStr = JSON.stringify(gem);
    assert.equal(rawStr.includes('priv_vc_1') || rawStr.includes('priv_hunter_2'), false, 'NEVER leak private scout handles');

    // 2. Warming (`tab=hot`) ranks quiet `live_edge_gem` (+0.5% followers, +2 scouts) ABOVE `bot_spike_proj` (+420% followers, 0 scouts)
    const hotRes = await reqJson(fx.baseUrl, '/api/v1/projects?tab=hot&sort=growth');
    const hotItems = (hotRes.json as { data: { items: Array<{ handle: string }> } }).data.items;
    assert.equal(hotItems[0]?.handle, 'live_edge_gem', 'Warming tab must rank smart-money inflow above retail follower spike');

    // 3. `cost_tier=free_gas` matches `gas_only` / `free` and excludes `high_capital`
    const freeRes = await reqJson(fx.baseUrl, '/api/v1/projects?tab=selected&cost_tier=free_gas');
    const freeHandles = (freeRes.json as { data: { items: Array<{ handle: string }> } }).data.items.map((i) => i.handle);
    assert.ok(freeHandles.includes('live_edge_gem'));
    assert.equal(freeHandles.includes('bot_spike_proj'), false);
  } finally {
    await fx.app.close();
  }
});

test('32-4: RL backtester NEVER auto-validates pure 5x retail follower surge without external proof', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const { appDb, intelDb } = dual;
  try {
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, funding_verification_status, first_seen_followers, current_followers, first_seen_at, created_at, updated_at)
      VALUES
        ('pure_fan_pump', 'PureFanPump', 'featured', 'S', 'unannounced', 500, 4500, ?, ?, ?),
        ('mainnet_delivered', 'MainnetLive', 'featured', 'A', 'unannounced', 600, 620, ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    intelDb.prepare(`
      INSERT INTO project_milestones (project_handle, stage_key, stage_name_zh, stage_name_en, starts_at, status, time_label_zh, time_label_en, created_at, updated_at)
      VALUES ('mainnet_delivered', 'mainnet_launch', '主网正式上线与空投申领', 'Mainnet & Airdrop Claim', ?, 'live', '11月29日开启', 'Nov 29', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);
    intelDb.prepare(`
      INSERT INTO project_hypotheses (id, project_handle, source_route, hypothesis_text_zh, status, baseline_followers, latest_followers, expected_days, expires_at, created_at, updated_at)
      VALUES ('h_pump_32', 'pure_fan_pump', 'smart_follow_delta', '蹲点验证测试', 'active', 500, 4500, 14, ?, ?, ?),
             ('h_deliv_32', 'mainnet_delivered', 'smart_follow_delta', '蹲点验证测试', 'active', 600, 620, 14, ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    runRewardBacktestOnce({ appDb, intelDb, nowFn: () => NOW_MS });

    const hPump = intelDb.prepare(`SELECT status, reward_score FROM project_hypotheses WHERE project_handle = 'pure_fan_pump'`).get() as { status: string; reward_score: number };
    const hDeliv = intelDb.prepare(`SELECT status, reward_score FROM project_hypotheses WHERE project_handle = 'mainnet_delivered'`).get() as { status: string; reward_score: number };
    assert.equal(hPump.status, 'active', 'Pure 9x follower surge without real external proof MUST NOT auto-validate');
    assert.equal(hPump.reward_score, 0);
    assert.equal(hDeliv.status, 'validated', 'Delivered dated mainnet/airdrop milestone MUST validate even with +3% follower change');
    assert.ok(hDeliv.reward_score >= 30);
  } finally {
    dual.close();
  }
});

test('32-5: evaluateRecommendedScore is 100% cost-tier neutral for normal plays and still demotes cooled post-wave paid gacha/wagering loops', () => {
  assert.equal(
    detectPostOpenPaidWageringOrGacha({
      costMode: 'flexible_capital',
      text: '链上卡牌拆包抽卡，用 USDC 开包，未命中铸造 $PACK 代币质押分润',
      stage: '即将开打',
    }),
    true,
  );
  assert.equal(
    detectPostOpenPaidWageringOrGacha({
      costMode: 'free',
      text: '免费测试网卡牌游戏抽卡体验，零成本领水',
      stage: '测试网交互',
    }),
    false,
    'Free testnet card games must NEVER trigger paid gacha penalty',
  );

  // 1. Exact cost-tier neutrality across ALL 6 modes for normal Pre-TGE plays (Pre-deposit, Launchpad, LP, Testnet)
  const neutralBase = {
    signalScore: 76,
    grade: 'A',
    totalSmartScouts: 8,
    institutionalCount: 3,
    recent72hSmartScouts: 4,
    recent72hInsiderScouts: 2,
    hasConfirmedActionable48h: true,
    isUrgent48h: true,
    hasActiveDatedMilestone: true,
    justPromoted72h: true,
    effectiveAgeDays: 1.2,
    opportunityKind: 'new_project',
    text: 'Elysium 原生流动性发射台，支持早期预存与 LP 积分季',
    stage: '即将开打',
  };
  const modes = ['free', 'gas_only', 'fixed_price', 'flexible_capital', 'paid_tba', 'undisclosed'] as const;
  const modeResults = modes.map((costMode) => evaluateRecommendedScore({ ...neutralBase, costMode }));
  for (let i = 0; i < modes.length; i++) {
    assert.equal(modeResults[i]!.evAdjustment, 0, `Normal play costMode=${modes[i]} must have evAdjustment=0`);
    assert.equal(
      modeResults[i]!.recommendScore,
      modeResults[0]!.recommendScore,
      `Cost-tier neutrality violated: ${modes[i]}=${modeResults[i]!.recommendScore} !== free=${modeResults[0]!.recommendScore}`,
    );
  }
  const oldFree = evaluateRecommendedScore({ ...neutralBase, opportunityKind: 'old_protocol_play', costMode: 'free' });
  const oldCap = evaluateRecommendedScore({ ...neutralBase, opportunityKind: 'old_protocol_play', costMode: 'flexible_capital' });
  assert.equal(oldFree.recommendScore, oldCap.recommendScore, 'old_protocol_play adjustment must also be cost-tier neutral');

  // 2. Cooled post-wave paid gacha (age > 2d && low marginal inflow) gets strong penalty & urgent48h suppression
  const cooledPaidGacha = evaluateRecommendedScore({
    signalScore: 100,
    grade: 'S',
    totalSmartScouts: 45,
    institutionalCount: 4,
    recent72hSmartScouts: 2,
    recent72hInsiderScouts: 1,
    hasConfirmedActionable48h: true,
    isUrgent48h: true,
    hasActiveDatedMilestone: true,
    effectiveAgeDays: 7,
    costMode: 'flexible_capital',
    opportunityKind: 'new_project',
    text: '公开拆包进行中：充值 USDC 链上抽卡，未命中铸造 $CHIP 代币',
    stage: '正在Mint/发射',
  });

  const freshPreTgeAlpha = modeResults[3]!; // flexible_capital!
  const stalledOldPaid = evaluateRecommendedScore({
    signalScore: 95,
    grade: 'S',
    totalSmartScouts: 24,
    institutionalCount: 2,
    recent72hSmartScouts: 0,
    recent72hInsiderScouts: 0,
    hasConfirmedActionable48h: false,
    effectiveAgeDays: 14,
    costMode: 'flexible_capital',
    opportunityKind: 'old_protocol_play',
    text: '老协议第三季存币质押刷积分',
  });

  assert.equal(cooledPaidGacha.isPostWavePaidLoop, true);
  assert.ok(cooledPaidGacha.evAdjustment <= -24, `Expected post-wave paid gacha EV penalty <= -24, got ${cooledPaidGacha.evAdjustment}`);
  assert.ok(cooledPaidGacha.inflowScore <= 10, `Urgent closing-window boost must be suppressed on post-wave paid gacha (got inflow=${cooledPaidGacha.inflowScore})`);
  assert.ok(
    freshPreTgeAlpha.recommendScore >= cooledPaidGacha.recommendScore + 35,
    `Fresh Pre-TGE capital alpha (${freshPreTgeAlpha.recommendScore}) must decisively outrank cooled S/100 paid gacha (${cooledPaidGacha.recommendScore})`,
  );
  assert.ok(
    freshPreTgeAlpha.recommendScore > stalledOldPaid.recommendScore + 30,
    `Fresh Pre-TGE alpha (${freshPreTgeAlpha.recommendScore}) must outrank stalled old protocol (${stalledOldPaid.recommendScore})`,
  );
});

test('32-6: /api/v1/projects?tab=selected orders by recommend_score, exposes true latest_activity_at, preserves sort=score, and passes read-only live DB smoke check', async () => {
  const fx = await startTestApp({
    env: { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-32-rec', AUTH_SESSION_SALT: 'salt-32-rec' },
    nowFn: () => NOW_MS,
  });
  try {
    const { intelDb } = fx.app.deps;
    ensureSmartAccountFiveAxisColumns(intelDb);

    intelDb.prepare(`
      INSERT INTO smart_accounts (handle, display_name, status, tier, weight, scout_power_score, entity_type, hygiene_tier, created_at, updated_at)
      VALUES
        ('ins_rec_1', 'Ins1', 'active', 'S', 90, 90, 'vc_fund', 'sniper', ?, ?),
        ('ins_rec_2', 'Ins2', 'active', 'S', 88, 86, 'founder_builder', 'sniper', ?, ?),
        ('std_rec_3', 'Std3', 'active', 'A', 65, 68, 'community_hunter', 'normal', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    const oldSeen = '2026-11-18T00:00:00.000Z';
    const freshSeen = '2026-11-28T10:00:00.000Z';
    const oldSigIso = '2026-11-24T08:00:00.000Z';
    const freshSigIso = '2026-11-28T22:00:00.000Z';
    const soonIso = new Date(NOW_MS + 12 * 3600_000).toISOString();

    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label, signal_score, stage,
        endorsement_summary_json, cost_breakdown_json, one_liner_zh, one_liner_en, how_to_play_zh,
        first_seen_at, created_at, updated_at
      ) VALUES
        ('cooled_gacha_s', 'CooledGacha', 'featured', 'S', 'new_project', 'hyperevm', 'HyperEVM', 100, '即将开打', '{"total":45,"institutional_count":3}', '{"tier":"capital"}', '链上卡牌拆包抽卡：充值 USDC 开包，未命中铸造 $PACK', 'Paid pack gacha', '充值 USDC 链上拆包抽卡开盲盒', ?, ?, ?),
        ('fresh_free_a',   'FreshFreeA',  'featured', 'A', 'new_project', 'giwa',     'GIWA',      78, '测试网交互', '{"total":5,"institutional_count":2}',  '{"tier":"free"}',    'GIWA 测试网免费发射台，零成本领水交互赚空投积分',   'GIWA free testnet', '零成本免费领水交互测试网，无需投入本金', ?, ?, ?),
        ('fresh_cap_a',    'FreshCapA',   'featured', 'A', 'new_project', 'elysium',  'Elysium',   78, '即将开打',   '{"total":5,"institutional_count":2}',  '{"tier":"capital"}', 'Elysium 原生流动性预存协议，存入 USDC 赚首季积分', 'Elysium pre-deposit', '存入 USDC 质押或组 LP 赚积分，金额自定', ?, ?, ?)
    `).run(oldSeen, oldSeen, NOW_ISO, freshSeen, freshSeen, NOW_ISO, freshSeen, freshSeen, NOW_ISO);

    // Cooled gacha has stale historical edge (10d ago) & old signal (5d ago), despite updated_at = NOW_ISO
    intelDb.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, first_seen_at, last_seen_at) VALUES
        ('ins_rec_1', 'cooled_gacha_s', 'baseline_sync', ?, ?),
        ('ins_rec_1', 'fresh_free_a',   'live_delta', ?, ?),
        ('ins_rec_2', 'fresh_free_a',   'live_delta', ?, ?),
        ('std_rec_3', 'fresh_free_a',   'live_delta', ?, ?),
        ('ins_rec_1', 'fresh_cap_a',    'live_delta', ?, ?),
        ('ins_rec_2', 'fresh_cap_a',    'live_delta', ?, ?),
        ('std_rec_3', 'fresh_cap_a',    'live_delta', ?, ?)
    `).run(oldSeen, NOW_ISO, freshSeen, NOW_ISO, freshSeen, NOW_ISO, freshSeen, NOW_ISO, freshSeen, NOW_ISO, freshSeen, NOW_ISO, freshSeen, NOW_ISO);

    intelDb.prepare(`
      INSERT INTO signal_pool (dedup_key, project_handle, source_type, certainty, pool_status, title_zh, summary_zh, event_occurred_at, created_at, updated_at) VALUES
        ('sig_old_gacha', 'cooled_gacha_s', 'tracked_tweet', 'confirmed_actionable', 'pushed', '拆包活动进行中', '公开拆包进行中', ?, ?, ?),
        ('sig_new_free',  'fresh_free_a',   'tracked_tweet', 'confirmed_actionable', 'pushed', '测试网正式开放', 'GIWA 测试网已开放免费领水', ?, ?, ?),
        ('sig_new_cap',   'fresh_cap_a',    'tracked_tweet', 'confirmed_actionable', 'pushed', '预存金库已开放', 'Elysium 预存金库正式上线', ?, ?, ?)
    `).run(oldSigIso, oldSigIso, oldSigIso, freshSigIso, freshSigIso, freshSigIso, freshSigIso, freshSigIso, freshSigIso);

    intelDb.prepare(`
      INSERT INTO project_milestones (project_handle, stage_key, stage_name_zh, stage_name_en, starts_at, status, created_at, updated_at) VALUES
        ('cooled_gacha_s', 'pack_end', '拆包窗口截止', 'Pack window end', ?, 'upcoming', ?, ?),
        ('fresh_free_a',   'testnet',  '主网前快照窗口', 'Pre-mainnet snapshot', ?, 'upcoming', ?, ?),
        ('fresh_cap_a',    'deposit',  '首季预存快照',   'Season 1 deposit snapshot', ?, 'upcoming', ?, ?)
    `).run(soonIso, NOW_ISO, NOW_ISO, soonIso, NOW_ISO, NOW_ISO, soonIso, NOW_ISO, NOW_ISO);

    // Seed a Pro session so fresh_free_a (<48h) is unlocked and inspectable
    fx.app.deps.appDb.prepare(`
      INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
      VALUES ('u_rec32', 'rec32@ar.io', 'member', 'pro_personal', '2028-01-01T00:00:00Z', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);
    const { createSession } = await import('../apps/server/src/auth/auth-service.js');
    const proCookie = createSession(fx.app.deps.appDb, 'u_rec32', {
      env: { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-32-rec', AUTH_SESSION_SALT: 'salt-32-rec' },
    }).setCookieHeader.split(';')[0]!;

    // 1. Default tab=selected ranks fresh_free_a & fresh_cap_a EQUALLY ABOVE cooled_gacha_s with monotonic recommend_score
    const selRes = await reqJson(fx.baseUrl, '/api/v1/projects?tab=selected', { cookie: proCookie });
    assert.equal(selRes.status, 200);
    const selItems = (selRes.json as { data: { items: Array<Record<string, unknown>> } }).data.items;
    const freeIt = selItems.find((x) => x.handle === 'fresh_free_a')!;
    const capIt = selItems.find((x) => x.handle === 'fresh_cap_a')!;
    const gachaIt = selItems.find((x) => x.handle === 'cooled_gacha_s')!;
    assert.equal(capIt.recommend_score, freeIt.recommend_score, 'Identical fresh capital vs free projects must have IDENTICAL recommend_score');
    assert.equal(selItems[2]?.handle, 'cooled_gacha_s', 'Cooled S/100 paid gacha must rank below both fresh Pre-TGE projects');
    assert.ok(Number(capIt.recommend_score) > Number(gachaIt.recommend_score));
    assert.equal(typeof freeIt.momentum_score, 'number');
    // True latest_activity_at MUST reflect real signal_pool timestamp (5d ago), NOT fake row.updated_at (NOW_ISO)!
    assert.equal(gachaIt.latest_activity_at, oldSigIso, 'latest_activity_at must NEVER use routine row.updated_at when real signal exists');
    assert.equal(freeIt.latest_activity_at, freshSigIso);

    // 2. Explicit sort=score still preserves raw grade + signal_score ordering
    const rawScoreRes = await reqJson(fx.baseUrl, '/api/v1/projects?tab=selected&sort=score', { cookie: proCookie });
    const rawScoreItems = (rawScoreRes.json as { data: { items: Array<{ handle: string }> } }).data.items;
    assert.equal(rawScoreItems[0]?.handle, 'cooled_gacha_s', 'Explicit sort=score must preserve raw grade+signal_score ordering');
  } finally {
    await fx.app.close();
  }

  // 3. Read-only smoke check against optional live intel.db (guarded so offline/CI without live DB still passes)
  const liveIntelPath = process.env.LIVE_INTEL_DB_PATH || '';
  if (liveIntelPath && fs.existsSync(liveIntelPath)) {
    const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    const liveIntel = new DatabaseSync(liveIntelPath, { readOnly: true });
    liveIntel.exec('PRAGMA query_only = ON;');
    try {
      const res = listProjectsWithFilters(dual.appDb, liveIntel, { tab: 'selected', isPro: true, userId: null, lang: 'zh', limit: 25 });
      assert.ok(res.items.length >= 10, `Expected >=10 live items, got ${res.items.length}`);
      for (let i = 1; i < res.items.length; i++) {
        const prev = Number((res.items[i - 1] as Record<string, unknown>).recommend_score ?? 0);
        const cur = Number((res.items[i] as Record<string, unknown>).recommend_score ?? 0);
        assert.ok(prev >= cur, `Live recommend_score must be monotonically descending at idx ${i}: ${prev} < ${cur}`);
      }
      const top1 = res.items[0] as Record<string, unknown>;
      const top1Cost = (top1.cost_display as { mode?: string } | undefined)?.mode || '';
      const top1IsPaidGacha = detectPostOpenPaidWageringOrGacha({
        costMode: top1Cost,
        text: `${top1.one_liner || ''}`,
      });
      assert.equal(top1IsPaidGacha, false, 'Live #1 recommendation must NOT be a paid gacha/wagering loop');
    } finally {
      liveIntel.close();
      dual.close();
    }
  }
});
