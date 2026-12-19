/**
 * Reson V3 Wave 2A Integration Test Suite (`110-v3-wave2a-filters-risk-calendar-alerts.test.ts`, <= 400L).
 * Verifies all 4 Wave 2A backend modules end-to-end against real dual SQLite + HTTP API.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { openDualDatabases, UserProjectStateRepository } from '@reson/db';
import { createServerApp } from '../apps/server/src/app.js';
import { hashSecretToken } from '../apps/server/src/middleware/auth-context.js';
import { upsertProjectCampaign, transitionCampaignStatus } from '../apps/server/src/domain/project-campaigns.js';
import { listProjectsWithFilters, getProjectDetailProjected, invalidateDbReadCache } from '../apps/server/src/domain/project-presenter.js';
import { listChainOpportunities } from '../apps/server/src/agent-loop/chain-opportunity-scoring.js';
import { processV3AlertSignal, evaluatePendingConfirmTicks } from '../apps/server/src/delivery/v3-alert-engine.js';

function createBaseDualDb() {
  return openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
}

function seedProject(
  intelDb: ReturnType<typeof createBaseDualDb>['intelDb'],
  p: Record<string, unknown>,
  nowIso: string,
) {
  intelDb.prepare(`
    INSERT INTO projects (
      handle, display_name, pool_tier, grade, opportunity_kind, chain_slug, chain_label,
      sector_narrative, mechanism_type, stage, one_liner_zh, how_to_play_zh, website_url,
      best_tweet_url, first_seen_at, current_followers, first_seen_followers, account_created_at,
      bot_ratio, bot_grade, bot_evidence_json, rename_history_json, launch_timing_status,
      has_funding_badge, is_independent_launchpad, is_backfill, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    p.handle, p.display_name ?? p.handle, p.pool_tier ?? 'featured', p.grade ?? 'A',
    p.opportunity_kind ?? 'new_project', p.chain_slug ?? 'bsc', p.chain_label ?? 'BSC',
    p.sector_narrative ?? '', p.mechanism_type ?? '', p.stage ?? 'early',
    p.one_liner_zh ?? '早期链上项目', p.how_to_play_zh ?? '钱包交互参与',
    p.website_url ?? `https://${p.handle}.xyz`, p.best_tweet_url ?? `https://x.com/${p.handle}/status/1`,
    p.first_seen_at ?? nowIso, p.current_followers ?? 1200, p.first_seen_followers ?? 800,
    p.account_created_at ?? '2024-01-01T00:00:00.000Z', p.bot_ratio ?? null, p.bot_grade ?? '',
    p.bot_evidence_json ?? '[]', p.rename_history_json ?? '[]', p.launch_timing_status ?? null,
    p.has_funding_badge ?? 0, p.is_independent_launchpad ?? null, p.is_backfill ?? 0,
    p.created_at ?? nowIso, p.updated_at ?? nowIso,
  );
}

test('1. Orthogonal filters (BSC+Launchpad commutativity, seen recovery, NFT, multi-chain, stage, 6-mode sort)', () => {
  const db = createBaseDualDb();
  try {
    const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    const userId = 'u_w2a_1';
    db.appDb.prepare(`INSERT INTO users (id, email, display_name, role, plan_code, created_at, last_login_at, updated_at) VALUES (?, 't1@example.com', 'tester1', 'member', 'pro_personal', ?, ?, ?)`).run(userId, nowIso, nowIso, nowIso);

    seedProject(db.intelDb, {
      handle: 'bscpad_seen', chain_slug: 'bsc', chain_label: 'BSC', pool_tier: 'featured', grade: 'A',
      sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, one_liner_zh: 'BSC 新一代联合曲线发射台',
      launch_timing_status: 'confirmed_pre_launch', first_seen_at: '2026-12-10T10:00:00.000Z', updated_at: '2026-12-12T11:00:00.000Z',
    }, nowIso);
    seedProject(db.intelDb, {
      handle: 'bscpad_new', chain_slug: 'bsc', chain_label: 'BSC', pool_tier: 'observation', grade: 'B',
      sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, one_liner_zh: 'BSC 极速 Meme 发射台',
      launch_timing_status: 'launch_time_unknown', first_seen_at: '2026-12-12T10:00:00.000Z', updated_at: '2026-12-12T10:00:00.000Z',
    }, nowIso);
    seedProject(db.intelDb, {
      handle: 'basenft_drop', chain_slug: 'base', chain_label: 'Base', pool_tier: 'featured', grade: 'A',
      sector_narrative: 'nft', one_liner_zh: 'Base 链上像素头像 NFT 合集免费铸造',
      launch_timing_status: 'live_open', first_seen_at: '2026-12-11T10:00:00.000Z', updated_at: '2026-12-12T08:00:00.000Z',
    }, nowIso);
    seedProject(db.intelDb, {
      handle: 'muted_bsc_pad', chain_slug: 'bsc', chain_label: 'BSC', pool_tier: 'featured', grade: 'A',
      sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, one_liner_zh: '已忽略 BSC 发射台',
    }, nowIso);
    seedProject(db.intelDb, {
      handle: 'reject_bsc_pad', chain_slug: 'bsc', chain_label: 'BSC', pool_tier: 'dropped', grade: 'REJECT',
      sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, one_liner_zh: '后台拦截发射台',
    }, nowIso);

    // Mark bscpad_seen as seen, muted_bsc_pad as muted
    const stateRepo = new UserProjectStateRepository(db.appDb);
    stateRepo.upsertState(userId, 'bscpad_seen', { isRead: true, lastSeenAt: '2026-12-11T00:00:00.000Z', nowIso });
    stateRepo.upsertState(userId, 'muted_bsc_pad', { mutedAt: nowIso, nowIso });

    // Audit timestamps: bscpad_seen discovered earlier (Dec 10) but surfaced later (Dec 12 11:30)
    db.intelDb.prepare(`INSERT INTO discovery_audit_records (project_handle, hunter_handle, first_observed_at, surfaced_at, created_at, updated_at) VALUES (?, 'h1', ?, ?, ?, ?)`).run('bscpad_seen', '2026-12-10T10:00:00.000Z', '2026-12-12T11:30:00.000Z', nowIso, nowIso);
    db.intelDb.prepare(`INSERT INTO discovery_audit_records (project_handle, hunter_handle, first_observed_at, surfaced_at, created_at, updated_at) VALUES (?, 'h2', ?, ?, ?, ?)`).run('bscpad_new', '2026-12-12T10:00:00.000Z', '2026-12-12T10:05:00.000Z', nowIso, nowIso);

    // 24h independent hunters: bscpad_seen has 1 person follow+post + 3 reposts (= 1); basenft_drop has 2 distinct hunters (= 2)
    db.intelDb.prepare(`INSERT INTO endorsement_edges (entity_handle, target_handle, first_seen_at, last_seen_at) VALUES ('h_alice', 'bscpad_seen', '2026-12-12T06:00:00.000Z', '2026-12-12T06:00:00.000Z')`).run();
    db.intelDb.prepare(`INSERT INTO scout_mentions (id, dedup_key, scout_handle, target_handle, tweet_id, tweet_text, tweet_url, posted_at, captured_at, is_repost, origin_tweet_id) VALUES ('sm1', 'dk1', 'h_alice', 'bscpad_seen', 'tw1', 'orig', 'https://x.com/h_alice/1', '2026-12-12T06:05:00.000Z', ?, 0, 'tw1')`).run(nowIso);
    db.intelDb.prepare(`INSERT INTO scout_mentions (id, dedup_key, scout_handle, target_handle, tweet_id, tweet_text, tweet_url, posted_at, captured_at, is_repost, origin_tweet_id) VALUES ('sm2', 'dk2', 'rt_1', 'bscpad_seen', 'tw2', 'rt', 'https://x.com/rt_1/2', '2026-12-12T06:10:00.000Z', ?, 1, 'tw1')`).run(nowIso);
    db.intelDb.prepare(`INSERT INTO endorsement_edges (entity_handle, target_handle, first_seen_at, last_seen_at) VALUES ('h_bob', 'basenft_drop', '2026-12-12T07:00:00.000Z', '2026-12-12T07:00:00.000Z')`).run();
    db.intelDb.prepare(`INSERT INTO endorsement_edges (entity_handle, target_handle, first_seen_at, last_seen_at) VALUES ('h_carol', 'basenft_drop', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z')`).run();

    // Confirmed milestone for bscpad_seen (Dec 13 12:00 UTC)
    db.intelDb.prepare(`INSERT INTO project_milestones (project_handle, stage_key, stage_name_zh, time_label_zh, starts_at, status, created_at, updated_at) VALUES ('bscpad_seen', 'launch', '正式开放', '明天 20:00', '2026-12-13T12:00:00.000Z', 'upcoming', ?, ?)`).run(nowIso, nowIso);

    // Commutativity & seen recovery & muted/REJECT exclusion
    const q1 = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', chains: 'bsc', category: 'meme_launchpad', lang: 'zh', isPro: true, userId, nowMs });
    const q2 = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', category: 'meme_launchpad', ecosystem: 'bsc', lang: 'zh', isPro: true, userId, nowMs });
    const h1 = q1.items.map((x: Record<string, unknown>) => x.handle);
    const h2 = q2.items.map((x: Record<string, unknown>) => x.handle);
    assert.deepEqual(h1, h2);
    assert.deepEqual(h1, ['bscpad_new', 'bscpad_seen']); // default all/launchpad sort = first_observed DESC, excludes muted & REJECT

    // Multi-chain + NFT first-class category + counts
    const multi = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', chains: 'bsc,base', lang: 'zh', isPro: true, userId, nowMs });
    assert.equal(multi.total, 3);
    assert.equal(multi.category_counts.nft, 1);
    assert.equal(multi.category_counts.meme_launchpad, 2);
    assert.equal(multi.stage_counts.confirmed_pre_launch, 1);
    assert.equal(multi.stage_counts.launch_time_unknown, 1);
    assert.equal(multi.stage_counts.live_open, 1);
    const nftOnly = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', category: 'nft', lang: 'zh', isPro: true, userId, nowMs });
    assert.deepEqual(nftOnly.items.map((x: Record<string, unknown>) => x.handle), ['basenft_drop']);

    // Stage filtering strictly separates confirmed_pre_launch vs launch_time_unknown vs live_open
    const unknownStage = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', stage: 'launch_time_unknown', lang: 'zh', isPro: true, userId, nowMs });
    assert.deepEqual(unknownStage.items.map((x: Record<string, unknown>) => x.handle), ['bscpad_new']);

    // Sort: surfaced vs first_observed vs upcoming (unknown LAST) vs hunters_24h
    const bySurfaced = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', chains: 'bsc', sort: 'surfaced', lang: 'zh', isPro: true, userId, nowMs });
    assert.deepEqual(bySurfaced.items.map((x: Record<string, unknown>) => x.handle), ['bscpad_seen', 'bscpad_new']);

    const byUpcoming = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', chains: 'bsc', sort: 'upcoming', lang: 'zh', isPro: true, userId, nowMs });
    assert.deepEqual(byUpcoming.items.map((x: Record<string, unknown>) => x.handle), ['bscpad_seen', 'bscpad_new']); // bscpad_new unknown -> LAST

    const byHunters24h = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'all', sort: 'hunters_24h', lang: 'zh', isPro: true, userId, nowMs });
    assert.equal((byHunters24h.items[0] as Record<string, unknown>).handle, 'basenft_drop');
    assert.equal((byHunters24h.items[0] as Record<string, unknown>).hunters_24h_count, 2);
  } finally {
    db.close();
  }
});

test('2. B-grade funded campaign auto-merges into Selected & withdraws on full/ended without altering grade', () => {
  const db = createBaseDualDb();
  try {
    const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    seedProject(db.intelDb, {
      handle: 'funded_b_proj', chain_slug: 'base', chain_label: 'Base', pool_tier: 'observation', grade: 'B',
      one_liner_zh: '大融资 B 级项目', has_funding_badge: 1,
    }, nowIso);

    // Before campaign: NOT in selected
    const before = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs });
    assert.equal(before.items.some((x: Record<string, unknown>) => x.handle === 'funded_b_proj'), false);

    // Add verified whitelist round -> enters selected with active_campaign + has_funding_badge
    const cmp = upsertProjectCampaign(db.intelDb, {
      projectHandle: 'funded_b_proj', campaignKind: 'whitelist', titleZh: '限时 NFT 白单', status: 'upcoming',
      startsAt: '2026-12-13T12:00:00.000Z', endsAt: '2026-12-14T12:00:00.000Z',
      entryUrl: 'https://funded_b_proj.xyz/wl', eligibilityZh: '早鸟钱包直领', hasFundingBadge: true, nowMs,
    });
    assert.equal(cmp.featuredEligible, true);
    invalidateDbReadCache(db.intelDb, 'discover:');

    const during = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs });
    const hit = during.items.find((x: Record<string, unknown>) => x.handle === 'funded_b_proj') as Record<string, unknown> | undefined;
    assert.ok(hit);
    assert.equal(hit.has_funding_badge, true);
    assert.equal((hit.active_campaign as Record<string, unknown>).title_zh, '限时 NFT 白单');

    // Mark full -> withdrawn from selected, original grade stays 'B'
    transitionCampaignStatus(db.intelDb, cmp.campaign.id, 'full', { nowMs: nowMs + 60_000 });
    invalidateDbReadCache(db.intelDb, 'discover:');
    const after = listProjectsWithFilters(db.appDb, db.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs: nowMs + 60_000 });
    assert.equal(after.items.some((x: Record<string, unknown>) => x.handle === 'funded_b_proj'), false);
    const dbGrade = (db.intelDb.prepare(`SELECT grade FROM projects WHERE handle = 'funded_b_proj'`).get() as { grade: string }).grade;
    assert.equal(dbGrade, 'B');
  } finally {
    db.close();
  }
});

test('3. Right-pane four-questions inspector & restrained risk signals (twitter_change, yellow_flag, insufficient_data)', () => {
  const db = createBaseDualDb();
  try {
    const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();

    seedProject(db.intelDb, {
      handle: 'risk_check_pad', chain_slug: 'solana', chain_label: 'Solana', pool_tier: 'featured', grade: 'A',
      one_liner_zh: 'Solana 联合曲线发射台', how_to_play_zh: '连接钱包即可发币',
      website_url: 'https://riskcheck.fun', best_tweet_url: 'https://x.com/risk_check_pad/status/99',
      account_created_at: '2026-12-01T00:00:00.000Z', current_followers: 65000, bot_ratio: 0.58,
      rename_history_json: JSON.stringify([{ before: 'A 游戏', after: 'B 发射台', changed_at: '2026-12-10T00:00:00.000Z' }]),
      launch_timing_status: 'live_open',
    }, nowIso);
    seedProject(db.intelDb, {
      handle: 'sparse_data_proj', chain_slug: 'base', chain_label: 'Base', pool_tier: 'featured', grade: 'A',
      account_created_at: '', current_followers: null, first_seen_followers: null, bot_ratio: null,
    }, nowIso);

    // Same person follows + posts; 2 reposts; official site present
    db.intelDb.prepare(`INSERT INTO endorsement_edges (entity_handle, target_handle, first_seen_at, last_seen_at) VALUES ('hunter_x', 'risk_check_pad', '2026-12-12T08:00:00.000Z', '2026-12-12T08:00:00.000Z')`).run();
    db.intelDb.prepare(`INSERT INTO scout_mentions (id, dedup_key, scout_handle, target_handle, tweet_id, tweet_text, tweet_url, posted_at, captured_at, is_repost, origin_tweet_id) VALUES ('sm100', 'dk100', 'hunter_x', 'risk_check_pad', 't100', 'orig', 'https://x.com/hunter_x/100', '2026-12-12T08:05:00.000Z', ?, 0, 't100')`).run(nowIso);
    db.intelDb.prepare(`INSERT INTO scout_mentions (id, dedup_key, scout_handle, target_handle, tweet_id, tweet_text, tweet_url, posted_at, captured_at, is_repost, origin_tweet_id) VALUES ('sm101', 'dk101', 'rt_a', 'risk_check_pad', 't101', 'rt', 'https://x.com/rt_a/101', '2026-12-12T08:10:00.000Z', ?, 1, 't100')`).run(nowIso);

    const detail = getProjectDetailProjected(db.appDb, db.intelDb, 'risk_check_pad', { lang: 'zh', isPro: true, userId: null, nowMs });
    assert.ok(detail && !detail.locked);
    const insp = detail.detail.v3_inspector as Record<string, any>;
    assert.equal(insp.who_first_found.independent_signal_count, 1); // same person = 1, website doesn't inflate!
    assert.equal(insp.who_first_found.propagation_count, 1);
    assert.equal(insp.when_actionable.is_live_confirmed, true);
    assert.equal(insp.risk_signals.twitter_change.changed, true);
    assert.match(insp.risk_signals.twitter_change.display_zh, /原为 A 游戏 → 现为 B 发射台/);
    assert.doesNotMatch(insp.risk_signals.twitter_change.display_zh, /买号/);
    assert.equal(insp.risk_signals.engagement_anomaly.status, 'yellow_flag');
    assert.equal(insp.risk_signals.verified_fake_blocked, false); // yellow flag alone NEVER blocks!

    const sparse = getProjectDetailProjected(db.appDb, db.intelDb, 'sparse_data_proj', { lang: 'zh', isPro: true, userId: null, nowMs });
    assert.ok(sparse && !sparse.locked);
    const sInsp = sparse.detail.v3_inspector as Record<string, any>;
    assert.equal(sInsp.risk_signals.engagement_anomaly.status, 'insufficient_data');
    assert.equal(sInsp.risk_signals.engagement_anomaly.evidence_zh, '数据不足');
  } finally {
    db.close();
  }
});

test('4. Chain radar heating counts exclude backfill & provide exact jump queries + mainnet teaser', () => {
  const db = createBaseDualDb();
  try {
    const nowMs = Date.parse('2026-12-12T12:00:00.000Z');
    const recentIso = new Date(nowMs - 2 * 3_600_000).toISOString();
    db.intelDb.prepare(`
      INSERT INTO chain_rosters (slug, display_name, display_name_zh, official_anchors_json, status, created_at, updated_at)
      VALUES ('starknet', 'Starknet', 'Starknet', ?, 'active', ?, ?)
      ON CONFLICT(slug) DO UPDATE SET official_anchors_json = excluded.official_anchors_json
    `).run(JSON.stringify({ mainnetAnnouncementUrl: 'https://x.com/starknet/status/777', expectedMainnetAt: '2026-12-20T12:00:00.000Z', expectedMainnetTextZh: '预计 12 月 20 日主网升级' }), recentIso, recentIso);

    for (let i = 1; i <= 2; i++) {
      seedProject(db.intelDb, { handle: `strk_pad_${i}`, chain_slug: 'starknet', sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, one_liner_zh: 'Starknet 发射台', first_seen_at: recentIso, is_backfill: 0 }, recentIso);
    }
    for (let i = 1; i <= 3; i++) {
      seedProject(db.intelDb, { handle: `strk_app_${i}`, chain_slug: 'starknet', sector_narrative: 'gamefi', one_liner_zh: 'Starknet 链游', first_seen_at: recentIso, is_backfill: 0 }, recentIso);
    }
    // 3 backfilled projects must be excluded
    for (let i = 1; i <= 3; i++) {
      seedProject(db.intelDb, { handle: `strk_backfill_${i}`, chain_slug: 'starknet', sector_narrative: 'meme_launchpad', is_independent_launchpad: 1, first_seen_at: recentIso, is_backfill: 1 }, recentIso);
    }

    const chains = listChainOpportunities(db.intelDb, { nowMs });
    const strk = chains.find((c) => c.slug === 'starknet');
    assert.ok(strk);
    assert.equal(strk.new_projects_count, 5);
    assert.equal(strk.new_launchpads_count, 2);
    assert.equal(strk.window_label_zh, '近 24 小时');
    assert.equal(strk.summary_zh, '近 24 小时新增 5 个项目，其中 2 个发射台');
    assert.equal(strk.filter_projects_query, '?tab=all&chains=starknet');
    assert.equal(strk.filter_launchpads_query, '?tab=all&chains=starknet&category=meme_launchpad');
    assert.equal(strk.mainnet_announcement_url, 'https://x.com/starknet/status/777');
    assert.ok(strk.heat_tier === 'warm' || strk.heat_tier === 'hot');
  } finally {
    db.close();
  }
});

test('5. 6-scenario alert state machine + in-app HTTP endpoints (/api/v1/alerts/in-app & ack)', async () => {
  const db = createBaseDualDb();
  const baseMs = Date.parse('2026-12-12T11:40:00.000Z'); // 19:40 Beijing
  const nowIso = new Date(baseMs).toISOString();
  const userId = 'u_alert_1';
  db.appDb.prepare(`INSERT INTO users (id, email, display_name, role, plan_code, created_at, last_login_at, updated_at) VALUES (?, 'a1@example.com', 'alertuser', 'member', 'pro_personal', ?, ?, ?)`).run(userId, nowIso, nowIso, nowIso);
  const stateRepo = new UserProjectStateRepository(db.appDb);
  stateRepo.upsertState(userId, 'tracked_proj', { workState: 'tracking', nowIso });
  stateRepo.upsertState(userId, 'old_pad', { workState: 'tracking', nowIso });
  stateRepo.upsertState(userId, 'muted_proj', { workState: 'tracking', mutedAt: nowIso, nowIso });

  // Scenario 1: Untracked -> 1 in-app only, 0 browser/Telegram push
  const s1 = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'untracked_proj', eventDedupKey: 'untracked:r1', action: 'announce',
    titleZh: '未追踪项目白单', expectedOpenAt: '2026-12-13T12:00:00.000Z', nowMs: baseMs,
  });
  assert.equal(s1.createdAlerts.length, 1);
  assert.equal(s1.createdAlerts[0]!.channel, 'in_app');
  assert.equal(s1.createdAlerts[0]!.browser_push, 0);
  assert.equal(s1.createdAlerts[0]!.telegram_push, 0);
  assert.equal(s1.event.calendar_visible, 1);

  // Scenario 2: Tracked, 10h before open -> skips missed T-24h, schedules T-1h only
  const s2 = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s2', action: 'announce',
    titleZh: '提前10小时白单', expectedOpenAt: new Date(baseMs + 10 * 3_600_000).toISOString(), nowMs: baseMs,
  });
  assert.deepEqual(s2.createdAlerts.map((a) => a.alert_kind), ['t_minus_1h']);
  assert.ok(s2.skippedMissedKinds.includes('t_minus_24h'));

  // Scenario 3: Tracked 19:40 announce -> 20:00 tick (pending_confirm, 0 fake) -> 20:07 live (EXACT 2 alerts)
  const openAt2000 = new Date(baseMs + 20 * 60_000).toISOString();
  const s3a = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s3', action: 'announce',
    titleZh: '临近开放盘', expectedOpenAt: openAt2000, nowMs: baseMs,
  });
  assert.equal(s3a.emittedAlerts.length, 1);
  const ticked = evaluatePendingConfirmTicks(db.appDb, baseMs + 20 * 60_000);
  assert.equal(ticked, 1);
  const s3b = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s3', action: 'tick',
    titleZh: '临近开放盘', expectedOpenAt: openAt2000, nowMs: baseMs + 20 * 60_000,
  });
  assert.equal(s3b.event.event_status, 'pending_confirm');
  assert.equal(s3b.emittedAlerts.length, 0);
  const s3c = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s3', action: 'live_confirmed',
    titleZh: '临近开放盘', expectedOpenAt: openAt2000, nowMs: baseMs + 27 * 60_000,
  });
  assert.equal(s3c.emittedAlerts.length, 1);
  // Cross-source duplicate live_confirmed from website -> 0 extra alerts
  const s3Dup = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s3', action: 'live_confirmed',
    titleZh: '临近开放盘', source: 'website', nowMs: baseMs + 28 * 60_000,
  });
  assert.equal(s3Dup.emittedAlerts.length, 0);
  const s3Total = (db.appDb.prepare(`SELECT COUNT(*) AS c FROM v3_scheduled_alerts WHERE event_id = ? AND status = 'sent'`).get(s3a.event.id) as { c: number }).c;
  assert.equal(s3Total, 2);

  // Scenario 4: Old pad website new entry -> official announcement merges into same event
  const s4a = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'old_pad', eventDedupKey: 'oldpad:newmode', action: 'website_new_entry',
    titleZh: '老台新玩法', source: 'website', entryUrl: 'https://oldpad.fun/v2', nowMs: baseMs,
  });
  assert.match(s4a.emittedAlerts[0]!.message_zh, /发现新入口 · 尚待核实/);
  const s4b = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'old_pad', eventDedupKey: 'oldpad:newmode', action: 'official_announcement',
    titleZh: '老台新玩法', source: 'x', expectedOpenAt: new Date(baseMs + 5 * 3_600_000).toISOString(), nowMs: baseMs + 60_000,
  });
  assert.equal(s4b.event.id, s4a.event.id);
  assert.deepEqual(JSON.parse(s4b.event.sources_json), ['website', 'x']);

  // Scenario 5: Delayed announcement (2h actual delay)
  const s5 = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:delayed', action: 'delayed_announcement',
    titleZh: '延迟开放公告', announcedAt: new Date(baseMs - 2 * 3_600_000).toISOString(),
    receivedAt: nowIso, originalPostUrl: 'https://x.com/tracked_proj/status/5', nowMs: baseMs,
  });
  assert.match(s5.emittedAlerts[0]!.message_zh, /公告延迟 2 小时 · 当前状态待核实/);

  // Scenario 6: Reschedule revokes old & reschedules; Cancel revokes all; Expired backfill = 0; Muted = 0
  const s6Resched = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s2', action: 'rescheduled',
    titleZh: '提前10小时白单', expectedOpenAt: new Date(baseMs + 30 * 3_600_000).toISOString(), nowMs: baseMs + 1000,
  });
  assert.equal(s6Resched.revokedCount, 1);
  assert.equal(s6Resched.createdAlerts.length, 2); // T-24h and T-1h
  const s6Cancel = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:s2', action: 'cancelled',
    titleZh: '提前10小时白单', nowMs: baseMs + 2000,
  });
  assert.equal(s6Cancel.revokedCount, 2);
  assert.equal(s6Cancel.event.calendar_visible, 0);
  const s6Backfill = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'tracked_proj', eventDedupKey: 'tracked:backfill_end', action: 'announce',
    titleZh: '过期补采', isBackfill: true, endsAt: new Date(baseMs - 3_600_000).toISOString(), nowMs: baseMs,
  });
  assert.equal(s6Backfill.createdAlerts.length, 0);
  const s6Muted = processV3AlertSignal(db.appDb, db.intelDb, {
    userId, projectHandle: 'muted_proj', eventDedupKey: 'muted:r1', action: 'live_confirmed',
    titleZh: '已忽略项目', nowMs: baseMs,
  });
  assert.equal(s6Muted.createdAlerts.length, 0);

  // HTTP API test: GET /api/v1/alerts/in-app & POST /api/v1/alerts/in-app/:id/ack
  const rawToken = 'sess_w2a_test_token';
  const testEnv = { NODE_ENV: 'test', OPEN_BETA_PRO_PREVIEW: '0' };
  db.appDb.prepare(`INSERT INTO sessions (session_id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`).run(
    hashSecretToken(rawToken, testEnv), userId, nowIso, new Date(baseMs + 86_400_000).toISOString(),
  );
  const srv = createServerApp({
    appDb: db.appDb, intelDb: db.intelDb, autoStartBackground: false,
    env: testEnv, nowFn: () => baseMs,
  });
  await new Promise<void>((resolve) => srv.server.listen(0, '127.0.0.1', resolve));
  const port = (srv.server.address() as { port: number }).port;
  const baseUrl = `http://127.0.0.1:${port}`;
  try {
    const cookieHeader = { Cookie: `ar_session=${rawToken}` };
    const rList = await fetch(`${baseUrl}/api/v1/alerts/in-app`, { headers: cookieHeader });
    assert.equal(rList.status, 200);
    const jList = await rList.json() as { data: { items: Array<{ id: string }>; unread_count: number } };
    assert.equal(jList.data.unread_count, 1);
    const alertId = jList.data.items[0]!.id;
    const rAck = await fetch(`${baseUrl}/api/v1/alerts/in-app/${alertId}/ack`, { method: 'POST', headers: cookieHeader });
    assert.equal(rAck.status, 200);
    const rAfter = await fetch(`${baseUrl}/api/v1/alerts/in-app`, { headers: cookieHeader });
    const jAfter = await rAfter.json() as { data: { unread_count: number } };
    assert.equal(jAfter.data.unread_count, 0);
  } finally {
    await new Promise<void>((resolve) => srv.server.close(() => resolve()));
    db.close();
  }
});
