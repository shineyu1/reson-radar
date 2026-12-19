/**
 * Suite 37 — Wave 17 Heavyweights (`大毛精选`) Evergreen Ranker, Pre-TGE Funding Anti-Drop Gate & Live API Verification.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { evaluateProjectMaturityPolicy, shouldSuppressCatcherCandidate } from '@reson/core';
import { openDualDatabases, UserProjectStateRepository } from '@reson/db';
import {
  classifyHeavyweightPlayCategory,
  computeEvergreenHeavyweightScore,
  evaluateHeavyweightEligibility,
  evaluateRecommendedScore,
} from '@reson/tools';
import { listHeavyweightProjects } from '../apps/server/src/domain/heavyweights-presenter.js';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-11-30T12:45:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const OLD_ISO = '2026-10-01T00:00:00.000Z';
const ENV_37 = { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-37-hw', AUTH_SESSION_SALT: 'salt-37-hw' };

test('37-1 [Pre-TGE Funding Anti-Drop Gate]: keeps high-follower funded Pre-TGE projects while dropping Post-TGE & routine shutdown noise', () => {
  const fundedCases = [
    { handle: 'kastxyz', followers: 67_000, fundingAmountUsd: 90_000_000, fundingStatus: 'verified', oneLiner: '稳定币支付卡与积分计划，支持 Discord Role 早期身份。' },
    { handle: 'fermah_xyz', followers: 96_000, fundingAmountUsd: 5_200_000, fundingStatus: 'verified', oneLiner: '通用 ZK 证明市场，开放内测申请与 OG Role。' },
    { handle: 'get_optimum', followers: 52_000, fundingAmountUsd: 11_000_000, fundingStatus: 'verified', oneLiner: '高性能去中心化内存层，开放 Early Access 候补。' },
    { handle: 'opengradient', followers: 162_710, fundingAmountUsd: null, fundingStatus: 'verified', oneLiner: 'a16z 与 Coinbase 参投的 AI 激励测试网。' },
  ];

  for (const c of fundedCases) {
    const policy = evaluateProjectMaturityPolicy({
      handle: c.handle,
      followers: c.followers,
      tokenStatus: 'pre_tge',
      fundingStatus: c.fundingStatus,
      fundingAmountUsd: c.fundingAmountUsd,
      oneLiner: c.oneLiner,
      nowMs: NOW_MS,
    });
    assert.equal(policy.action, 'keep_new_project', `${c.handle} must be kept as keep_new_project`);
    assert.equal(policy.normalizedKind, 'new_project', `${c.handle} normalizedKind must be new_project`);

    const sup = shouldSuppressCatcherCandidate({
      handle: c.handle,
      followers: c.followers,
      tokenStatus: 'pre_tge',
      fundingStatus: c.fundingStatus,
      fundingAmountUsd: c.fundingAmountUsd,
      text: c.oneLiner,
    });
    assert.equal(sup.suppress, false, `${c.handle} must NOT be suppressed by catcher gate`);
  }

  // Routine shutdown noise and Post-TGE mature protocols still drop cleanly
  const shutdownDrop = evaluateProjectMaturityPolicy({
    handle: 'legacy_shutdown_app',
    followers: 95_000,
    tokenStatus: 'pre_tge',
    fundingAmountUsd: 10_000_000,
    oneLiner: '项目发布市场关停与下线通知，停止运营清退。',
    nowMs: NOW_MS,
  });
  assert.equal(shutdownDrop.action, 'drop_mature_noise');

  const postTgeDrop = evaluateProjectMaturityPolicy({
    handle: 'post_tge_giant',
    followers: 120_000,
    tokenStatus: 'post_tge',
    fundingAmountUsd: 40_000_000,
    oneLiner: '每周回购协议费并发布治理投票。',
    nowMs: NOW_MS,
  });
  assert.equal(postTgeDrop.action, 'drop_mature_noise');

  const infraDrop = evaluateProjectMaturityPolicy({
    handle: 'aave',
    followers: 500_000,
    tokenStatus: 'pre_tge',
    fundingAmountUsd: 50_000_000,
    oneLiner: '治理投票与参数微调。',
    nowMs: NOW_MS,
  });
  assert.equal(infraDrop.action, 'drop_mature_noise');
});

test('37-2 [Evergreen Zero-Decay Ranker]: zero ageDays decay, blocks <1200 stubs & applies Stage Pulse boost', () => {
  // Eligibility gates
  const stub = evaluateHeavyweightEligibility({
    handle: 'tiny_stub', tokenStatus: 'pre_tge', poolTier: 'featured', grade: 'A',
    currentFollowers: 450, fundingAmountUsd: 10_000_000, fundingVerificationStatus: 'verified',
  });
  assert.equal(stub.eligible, false);
  assert.equal(stub.reason, 'followers_below_1200');

  const postTge = evaluateHeavyweightEligibility({
    handle: 'launched_coin', tokenStatus: 'post_tge', poolTier: 'featured', grade: 'S',
    currentFollowers: 80_000, fundingAmountUsd: 50_000_000, fundingVerificationStatus: 'verified',
  });
  assert.equal(postTge.eligible, false);
  assert.equal(postTge.reason, 'not_pre_tge');

  const validVc = evaluateHeavyweightEligibility({
    handle: 'kastxyz', tokenStatus: 'pre_tge', poolTier: 'featured', grade: 'S',
    currentFollowers: 67_000, fundingAmountUsd: 90_000_000, fundingVerificationStatus: 'verified',
    fundingLabelZh: '$90M 融资',
  });
  assert.equal(validVc.eligible, true);

  // Zero time decay: ageDays = 1 === ageDays = 90
  const baseInput = {
    fundingAmountUsd: 90_000_000,
    fundingVerificationStatus: 'verified',
    fundingLabelZh: '$90M 融资',
    entryPlayTagZh: '积分 + Discord 身份',
    totalSmartScouts: 6,
  };
  const scoreDay1 = computeEvergreenHeavyweightScore({ ...baseInput, ageDays: 1, effectiveAgeDays: 1 });
  const scoreDay90 = computeEvergreenHeavyweightScore({ ...baseInput, ageDays: 90, effectiveAgeDays: 90 });
  assert.equal(scoreDay1.evergreenScore, scoreDay90.evergreenScore);
  assert.equal(scoreDay1.fundingPedigreePoints, 51);
  assert.equal(scoreDay1.playCategory, 'deposit_points');
  assert.equal(scoreDay1.stagePulseActive, false);

  // Stage Pulse boost (+16..20)
  const scorePulse = computeEvergreenHeavyweightScore({
    ...baseInput,
    justRewaked7d: true,
    hasConfirmedActionable48h: true,
    isUrgent48h: true,
  });
  assert.equal(scorePulse.stagePulseActive, true);
  assert.ok(scorePulse.stagePulsePoints >= 16 && scorePulse.stagePulsePoints <= 20);
  assert.ok(scorePulse.evergreenScore > scoreDay90.evergreenScore);

  // Discover Stage Pulse Re-Ignition on funded heavyweight
  const idleRec = evaluateRecommendedScore({
    signalScore: 80, momentumScore: 40, effectiveAgeDays: 45, isVerifiedHeavyweight: true,
  });
  const pulsedRec = evaluateRecommendedScore({
    signalScore: 80, momentumScore: 40, effectiveAgeDays: 45, isVerifiedHeavyweight: true, justRewaked7d: true,
  });
  assert.ok(pulsedRec.recommendScore >= idleRec.recommendScore + 16);
  assert.equal(classifyHeavyweightPlayCategory('填 Waitlist 候补'), 'waitlist');
  assert.equal(classifyHeavyweightPlayCategory('激励测试网'), 'testnet');
});

test('37-3 [HTTP Heavyweights API & User Buckets + Live intel.db Smoke]: unacted -> joined_waiting -> joined_needs_action & >=30 live Pre-TGE heavyweights', async () => {
  const fx = await startTestApp({ env: ENV_37, nowFn: () => NOW_MS });
  try {
    const { appDb, intelDb } = fx.app.deps;
    appDb.prepare(
      `INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
       VALUES ('u_pro_37', 'pro37@ar.io', 'member', 'pro_personal', '2028-01-01T00:00:00Z', ?, ?, ?)`,
    ).run(NOW_ISO, NOW_ISO, NOW_ISO);
    const proCookie = createSession(appDb, 'u_pro_37', { env: ENV_37 }).setCookieHeader.split(';')[0]!;

    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, token_status, campaign_gen,
        chain_slug, chain_label, signal_score, current_followers, funding_verification_status,
        funding_amount_usd, funding_label_zh, lead_investors_json, entry_play_tag_zh,
        one_liner_zh, first_seen_at, created_at, updated_at
      ) VALUES
        ('kastxyz', 'KAST', 'featured', 'S', 'new_project', 'pre_tge', 'genesis_s1', 'solana', 'Solana', 88, 67000, 'verified', 90000000, '$90M 融资', '["Peak XV"]', '积分 + Discord 身份', '稳定币支付卡与积分计划', ?, ?, ?),
        ('fermah_xyz', 'Fermah', 'featured', 'A', 'new_project', 'pre_tge', 'genesis_s1', 'ethereum', 'Ethereum', 80, 96000, 'verified', 5200000, '$5.2M 融资', '["a16z CSX"]', '激励测试网', '通用 ZK 证明市场', ?, ?, ?),
        ('tiny_blocked', 'TinyStub', 'featured', 'A', 'new_project', 'pre_tge', 'genesis_s1', 'base', 'Base', 82, 500, 'verified', 5000000, '$5M 融资', '[]', '填 Waitlist', '低粉占位号', ?, ?, ?),
        ('post_tge_blocked', 'OldCoin', 'featured', 'S', 'new_project', 'post_tge', 'season_2_plus', 'ethereum', 'Ethereum', 90, 90000, 'verified', 80000000, '$80M 融资', '[]', '积分', '已发币老盘', ?, ?, ?)
    `).run(OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO);

    // 1. Initially unacted, only eligible Pre-TGE heavyweights returned, sorted by evergreen_score / funding
    const res1 = await reqJson(fx.baseUrl, '/api/v1/projects/heavyweights?sort=funding&lang=zh', { cookie: proCookie });
    assert.equal(res1.status, 200);
    const items1 = (res1.json!.data as { items: Array<Record<string, unknown>> }).items;
    assert.deepEqual(items1.map((i) => i.handle), ['kastxyz', 'fermah_xyz']);
    assert.equal(items1[0]!.user_bucket, 'unacted');
    assert.equal(items1[0]!.funding_amount_usd, 90_000_000);
    assert.equal(items1[0]!.funding_label_zh, '$90M 融资');

    // 2. User tracks kastxyz -> moves from unacted -> joined_waiting
    const stateRepo = new UserProjectStateRepository(appDb);
    stateRepo.upsertState('u_pro_37', 'kastxyz', {
      workState: 'tracking',
      lastViewedAt: NOW_ISO,
      lastSeenAlertAt: NOW_ISO,
      isRead: true,
      nowIso: NOW_ISO,
    });
    const res2 = await reqJson(fx.baseUrl, '/api/v1/projects/heavyweights?lang=zh', { cookie: proCookie });
    assert.equal(res2.status, 200);
    const kast2 = (res2.json!.data as { items: Array<Record<string, unknown>> }).items.find((i) => i.handle === 'kastxyz');
    assert.equal(kast2?.user_bucket, 'joined_waiting');

    // 3. New unread confirmed signal arrives -> moves from joined_waiting -> joined_needs_action
    const newerIso = new Date(NOW_MS + 60_000).toISOString();
    stateRepo.upsertState('u_pro_37', 'kastxyz', {
      workState: 'tracking',
      lastViewedAt: OLD_ISO,
      lastSeenAlertAt: OLD_ISO,
      isRead: false,
      nowIso: NOW_ISO,
    });
    intelDb.prepare(`
      INSERT INTO signal_pool (
        dedup_key, project_handle, source_type, certainty, pool_status,
        title_zh, summary_zh, event_occurred_at, created_at, updated_at
      ) VALUES ('sig_hw_37', 'kastxyz', 'official_tweet', 'confirmed_actionable', 'pushed', '新阶段开启', 'KAST 开放新一轮积分窗口', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, newerIso);

    const res3 = await reqJson(fx.baseUrl, '/api/v1/projects/heavyweights?lang=zh', { cookie: proCookie });
    assert.equal(res3.status, 200);
    const kast3 = (res3.json!.data as { items: Array<Record<string, unknown>> }).items.find((i) => i.handle === 'kastxyz');
    assert.equal(kast3?.user_bucket, 'joined_needs_action');
  } finally {
    await fx.app.close();
  }

  // 4. Optional read-only smoke check on live intel.db when LIVE_INTEL_DB_PATH is configured
  const livePath = process.env.LIVE_INTEL_DB_PATH || '';
  if (livePath && fs.existsSync(livePath)) {
    const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    const liveIntel = new DatabaseSync(livePath, { readOnly: true });
    try {
      const liveOut = listHeavyweightProjects(appDb, liveIntel, { lang: 'zh', isPro: true, userId: null, sort: 'evergreen', limit: 100 });
      assert.ok(liveOut.items.length >= 30, `expected >=30 live heavyweights, got ${liveOut.items.length}`);
      for (let i = 1; i < liveOut.items.length; i += 1) {
        assert.ok(
          Number(liveOut.items[i - 1]!.evergreen_score) >= Number(liveOut.items[i]!.evergreen_score),
          'evergreen_score must be sorted non-increasing',
        );
      }
      const handles = new Set(liveOut.items.map((x) => String(x.handle).toLowerCase()));
      for (const mustHave of ['kastxyz', 'startalegroup', 'decibeltrade', 'variational_io', 'opengradient']) {
        assert.ok(handles.has(mustHave), `live heavyweights missing @${mustHave}`);
      }
    } finally {
      liveIntel.close();
    }
  }
});
