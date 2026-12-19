import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { evaluateCampaignAdmission } from '../packages/core/src/v3-verdict-policy.js';
import { inferScoutFiveAxisProfile } from '../packages/tools/src/scout-power-profile.js';
import { evaluateRecommendedScore } from '../packages/tools/src/project-momentum.js';
import { assignActiveRadarTiers } from '../apps/server/src/agent-loop/radar-tier-allocator.js';
import { runCompoundingJobsOnce } from '../apps/server/src/scheduler/compounding-jobs.js';
import { isV3SelectedRow } from '../apps/server/src/domain/v3-discover-assembly.js';
import { buildSmartBackingBreakdown } from '../apps/server/src/domain/project-backing-breakdown.js';
import { createBossFeishuNotifier } from '../apps/server/src/delivery/boss-feishu-notifier.js';
import type { ProjectRow } from '../apps/server/src/domain/project-types.js';
import type { ProjectCampaignRow } from '../apps/server/src/domain/project-campaigns.js';

function createSignalIntelDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE smart_accounts (
      handle TEXT PRIMARY KEY,
      display_name TEXT DEFAULT '',
      status TEXT DEFAULT 'active',
      role TEXT DEFAULT 'scout',
      tier TEXT DEFAULT 'B',
      weight REAL DEFAULT 40,
      pinned_immune INTEGER DEFAULT 0,
      entity_type TEXT DEFAULT 'community_hunter',
      staff_role TEXT DEFAULT '',
      slot_type TEXT DEFAULT 'core',
      ecosystem_slug TEXT DEFAULT '',
      cluster_tag TEXT DEFAULT '',
      scout_style TEXT DEFAULT '',
      org_or_title TEXT DEFAULT '',
      background_note TEXT DEFAULT '',
      ecosystems_json TEXT DEFAULT '[]',
      avatar_url TEXT DEFAULT '',
      followers INTEGER DEFAULT 5000,
      following_count INTEGER DEFAULT 500,
      bio TEXT DEFAULT '',
      following_head_json TEXT DEFAULT '[]',
      hit_count INTEGER DEFAULT 0,
      delta_hit_count INTEGER DEFAULT 0,
      noise_count INTEGER DEFAULT 0,
      total_followed INTEGER DEFAULT 0,
      scout_power_score INTEGER DEFAULT 40,
      role_axis TEXT DEFAULT '',
      chain_tags_json TEXT DEFAULT '[]',
      play_tags_json TEXT DEFAULT '[]',
      social_circle TEXT DEFAULT '',
      hygiene_tier TEXT DEFAULT 'normal',
      owner_customized INTEGER DEFAULT 0,
      web3_purity INTEGER DEFAULT 1,
      watcher_quality_score INTEGER DEFAULT 40,
      radar_tier TEXT DEFAULT '',
      radar_manual_override INTEGER DEFAULT 0,
      signal_role TEXT DEFAULT 'standard',
      trusted_qualified_at TEXT,
      is_low_follower_early_finder INTEGER DEFAULT 0,
      demoted_at TEXT,
      demote_reason TEXT DEFAULT '',
      last_scanned_at TEXT DEFAULT '',
      consecutive_404_count INTEGER DEFAULT 0,
      created_at TEXT DEFAULT '2026-12-01T00:00:00Z',
      updated_at TEXT DEFAULT '2026-12-01T00:00:00Z'
    );
    CREATE TABLE projects (
      handle TEXT PRIMARY KEY,
      display_name TEXT DEFAULT '',
      pool_tier TEXT DEFAULT 'observation',
      grade TEXT DEFAULT 'B',
      chain_slug TEXT DEFAULT 'base',
      sector_narrative TEXT DEFAULT 'defi',
      bought_account_score INTEGER DEFAULT 0,
      one_liner_zh TEXT DEFAULT '',
      pool_reason_zh TEXT DEFAULT '',
      inbound_elites_json TEXT DEFAULT '[]',
      updated_at TEXT DEFAULT '2026-12-16T00:00:00Z'
    );
    CREATE TABLE endorsement_edges (
      target_handle TEXT,
      entity_handle TEXT,
      first_seen_at TEXT,
      discovery_mode TEXT DEFAULT 'live_delta'
    );
    CREATE TABLE project_team_members (
      project_handle TEXT,
      person_handle TEXT,
      display_name TEXT DEFAULT '',
      role TEXT DEFAULT 'founder',
      confidence INTEGER DEFAULT 80,
      bidirectional_verified INTEGER DEFAULT 0,
      source TEXT DEFAULT 'founder_bio_watch',
      evidence_url TEXT DEFAULT '',
      first_seen_at TEXT DEFAULT '2026-12-10T00:00:00Z'
    );
    CREATE TABLE chain_rosters (
      status TEXT DEFAULT 'active',
      l1_official_handles_json TEXT DEFAULT '[]'
    );
    CREATE TABLE compounding_source_scores (
      handle TEXT PRIMARY KEY,
      pinned_immune INTEGER DEFAULT 0,
      sample_count INTEGER DEFAULT 0,
      early_hits INTEGER DEFAULT 0,
      wilson_lower_95 REAL DEFAULT 0,
      noise_ratio REAL DEFAULT 0,
      avg_lead_hours REAL DEFAULT 0,
      status TEXT DEFAULT 'active',
      computed_at TEXT DEFAULT ''
    );
    CREATE TABLE compounding_founder_graph (
      founder_key TEXT,
      project_handle TEXT,
      relation_type TEXT,
      evidence_json TEXT,
      first_seen_at TEXT,
      updated_at TEXT,
      PRIMARY KEY (founder_key, project_handle, relation_type)
    );
    CREATE TABLE compounding_shill_clusters (
      cluster_id TEXT PRIMARY KEY,
      member_handles_json TEXT,
      burst_window_minutes INTEGER,
      mainstream_overlap_ratio REAL,
      sample_projects_json TEXT,
      confidence REAL,
      detected_at TEXT,
      updated_at TEXT
    );
    CREATE TABLE compounding_win_lineage (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_handle TEXT,
      chain_slug TEXT,
      sector_narrative TEXT,
      first_discoverer_handle TEXT,
      multiplier REAL,
      outcome_label TEXT,
      lineage_json TEXT,
      recorded_at TEXT
    );
    CREATE TABLE entity_links (
      source_handle TEXT,
      target_handle TEXT,
      link_type TEXT,
      evidence_json TEXT,
      created_at TEXT
    );
    CREATE TABLE owner_feedback (
      target_type TEXT,
      target_id TEXT,
      attribution_json TEXT,
      feedback_kind TEXT,
      status TEXT
    );
    CREATE TABLE scout_mentions (
      target_handle TEXT,
      scout_handle TEXT,
      promo_score REAL DEFAULT 0
    );
  `);
  return db;
}

function createMinimalAppDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE user_project_states (
      user_id TEXT,
      project_handle TEXT,
      work_state TEXT,
      muted_at TEXT DEFAULT ''
    );
    CREATE TABLE official_wins (
      win_id TEXT,
      project_handle TEXT,
      first_discoverer_handle TEXT,
      multiplier REAL,
      status TEXT,
      published_at TEXT
    );
  `);
  return db;
}

test('123-1: radar allocator isolates officials/founders from elite_hunter and rescues high-hit non-pinned hunters', () => {
  const db = createSignalIntelDb();
  const ins = db.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, entity_type, role_axis, signal_role,
      pinned_immune, followers, following_count, hit_count, web3_purity, watcher_quality_score, scout_power_score, bio
    ) VALUES (?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  // Officials & founders wrongly tagged trusted_hunter + pinned_immune=1 must NEVER take elite_hunter slots
  ins.run('fake_chain_off', 'Chain Official', 'official', 'S', 'chain_official', 'eco_official', 'trusted_hunter', 1, 50000, 100, 0, 50, 50, 'Official Layer2 blockchain');
  ins.run('fake_vc', 'Some VC', 'official', 'A', 'vc_fund', 'vc_angel', 'trusted_hunter', 1, 30000, 200, 0, 45, 45, 'Web3 Ventures Capital');
  ins.run('legacy_founder_stub', 'Stub', 'scout', 'A', 'founder', 'founder_builder', 'standard', 1, 5000, 300, 0, 35, 35, 'Web3 builder');
  // Proven non-pinned hunter must enter elite_hunter
  ins.run('ten1sion', '0xTenson', 'scout', 'S', 'community_hunter', 'roaming_hunter', 'standard', 0, 47000, 400, 45, 78, 78, 'Web3 NFT & DeFi alpha hunter');

  const res = assignActiveRadarTiers(db, Date.parse('2026-12-17T00:00:00Z'));
  assert.ok(res.active_radar_total >= 4);

  const map = new Map(
    (db.prepare(`SELECT handle, radar_tier, pinned_immune FROM smart_accounts`).all() as Array<{ handle: string; radar_tier: string; pinned_immune: number }>)
      .map((r) => [r.handle, r]),
  );
  assert.equal(map.get('fake_chain_off')?.radar_tier, 'vc_ecosystem');
  assert.equal(map.get('fake_vc')?.radar_tier, 'vc_ecosystem');
  assert.equal(map.get('legacy_founder_stub')?.radar_tier, 'founder_builder');
  assert.equal(map.get('legacy_founder_stub')?.pinned_immune, 0, 'unverified legacy founder loses pinned_immune');
  assert.equal(map.get('ten1sion')?.radar_tier, 'elite_hunter', 'proven non-pinned hunter enters elite_hunter');
});

test('123-2: scout role inference refuses bogus bio founders and rescues personal script traders from wire_sensor', () => {
  const kxlad = inferScoutFiveAxisProfile({
    handle: 'kxlad3',
    displayName: 'KXLAD3',
    bio: 'Product Manager, Solar/PV Consultant, Web3 enthusiast, Gamer, @econstellation_ CC',
    verifiedFounder: false,
  });
  assert.notEqual(kxlad.roleAxis, 'founder_builder', 'solar consultant must not auto-promote to founder_builder');

  const trader = inferScoutFiveAxisProfile({
    handle: 'xlhtzyy',
    displayName: 'zyy',
    bio: '专注脚本开发 | 土狗王 | 链上打新',
    entityType: 'community_hunter',
  });
  assert.equal(trader.roleAxis, 'roaming_hunter', 'hands-on script/meme trader must stay roaming_hunter, not wire_sensor');
});

test('123-3: compounding jobs compute real avg_lead_hours, credit owner tracking, and penalize muted noise', () => {
  const intelDb = createSignalIntelDb();
  const appDb = createMinimalAppDb();

  intelDb.prepare(`INSERT INTO smart_accounts (handle, status, tier, entity_type, role_axis, bio) VALUES (?, 'active', 'A', 'community_hunter', 'roaming_hunter', 'Web3 alpha hunter')`).run('early_sniper');
  intelDb.prepare(`INSERT INTO smart_accounts (handle, status, tier, entity_type, role_axis, bio) VALUES (?, 'active', 'A', 'community_hunter', 'roaming_hunter', 'Web3 late follower')`).run('late_chaser');
  intelDb.prepare(`INSERT INTO smart_accounts (handle, status, tier, entity_type, role_axis, bio) VALUES (?, 'active', 'B', 'community_hunter', 'roaming_hunter', 'Web3 spam account')`).run('noisy_spammer');

  intelDb.prepare(`INSERT INTO projects (handle, pool_tier, grade) VALUES ('good_proj', 'featured', 'A')`).run();
  // early_sniper found it 48h before consensus (late_chaser & 3rd scout)
  intelDb.prepare(`INSERT INTO endorsement_edges VALUES ('good_proj', 'early_sniper', '2026-12-10T00:00:00Z', 'live_delta')`).run();
  intelDb.prepare(`INSERT INTO endorsement_edges VALUES ('good_proj', 'late_chaser', '2026-12-12T00:00:00Z', 'live_delta')`).run();
  intelDb.prepare(`INSERT INTO endorsement_edges VALUES ('good_proj', 'third_scout', '2026-12-12T06:00:00Z', 'live_delta')`).run();

  // Owner tracked good_proj!
  appDb.prepare(`INSERT INTO user_project_states VALUES ('u1', 'good_proj', 'tracking', '')`).run();

  // noisy_spammer followed 6 scam/dropped projects
  for (let i = 1; i <= 6; i += 1) {
    intelDb.prepare(`INSERT INTO projects (handle, pool_tier, grade, pool_reason_zh) VALUES (?, 'dropped', 'REJECT', '钓鱼诈骗盘')`).run(`scam_${i}`);
    intelDb.prepare(`INSERT INTO endorsement_edges VALUES (?, 'noisy_spammer', '2026-12-13T00:00:00Z', 'live_delta')`).run(`scam_${i}`);
  }

  const res = runCompoundingJobsOnce(intelDb, appDb, Date.parse('2026-12-17T00:00:00Z'), { skipProfileAndTiers: true });
  const sniperCss = intelDb.prepare(`SELECT early_hits, avg_lead_hours FROM compounding_source_scores WHERE handle = 'early_sniper'`).get() as { early_hits: number; avg_lead_hours: number };
  const lateCss = intelDb.prepare(`SELECT avg_lead_hours FROM compounding_source_scores WHERE handle = 'late_chaser'`).get() as { avg_lead_hours: number };
  assert.ok(sniperCss.avg_lead_hours >= 40, `expected early_sniper lead >= 40h, got ${sniperCss.avg_lead_hours}`);
  assert.equal(lateCss.avg_lead_hours, 0, 'late chaser gets 0 lead hours');
  assert.ok(sniperCss.early_hits >= 2, `owner tracking boosts early_hits (got ${sniperCss.early_hits})`);
  assert.ok(res.demotion_candidates.some((d) => d.handle === 'noisy_spammer'), 'noisy_spammer with 6 bad samples triggers demotion');
});

test('123-4: Selected campaign backdoor blocks undated generic B-grade waitlist while preserving funded/timed rounds', () => {
  const genericWl = evaluateCampaignAdmission({
    campaignKind: 'whitelist',
    status: 'live',
    titleZh: '官网白名单开放申请',
    startsAt: '2026-12-14T11:00:00Z',
    endsAt: null,
    entryUrl: 'https://agentic404.xyz',
    eligibilityZh: '按官方入口参与',
    hasFundingBadge: false,
  });
  assert.equal(genericWl.featuredEligible, false, 'undated generic waitlist without funding must not be featuredEligible');

  const fundedTimed = evaluateCampaignAdmission({
    campaignKind: 'whitelist',
    status: 'live',
    titleZh: '公售白名单限时登记',
    startsAt: '2026-12-16T00:00:00Z',
    endsAt: '2026-12-20T00:00:00Z',
    entryUrl: 'https://funded.xyz',
    eligibilityZh: '按官方入口参与',
    hasFundingBadge: true,
  });
  assert.equal(fundedTimed.featuredEligible, true);

  const bRow = {
    handle: 'agentic404',
    pool_tier: 'observation',
    grade: 'B',
    token_status: 'pre_tge',
    stage: 'early',
    v3_featured_status: null,
    one_liner_zh: 'Agentic Network 404 是 BNB Chain 项目',
    has_funding_badge: 0,
    funding_amount_usd: 0,
  } as unknown as ProjectRow;
  const legacyUndatedCamp = {
    campaign_kind: 'whitelist',
    status: 'live',
    starts_at: '2026-12-14T11:00:00Z',
    ends_at: null,
    eligibility_zh: '按官方入口参与',
    featured_eligible: 1,
    has_funding_badge: 0,
  } as unknown as ProjectCampaignRow;
  assert.equal(isV3SelectedRow(bRow, legacyUndatedCamp), false, 'B-grade observation project with legacy undated generic waitlist must stay out of Selected');
});

test('123-5: recommend score stops 2-scout fresh B-grade project from beating 18-scout A-grade consensus', () => {
  const freshWeakB = evaluateRecommendedScore({
    signalScore: 90,
    grade: 'B',
    totalSmartScouts: 2,
    institutionalCount: 1,
    recent72hSmartScouts: 2,
    recent72hInsiderScouts: 1,
    hasConfirmedActionable48h: true,
    hasActiveDatedMilestone: true,
    effectiveAgeDays: 1,
  });
  const consensusA = evaluateRecommendedScore({
    signalScore: 78,
    grade: 'A',
    totalSmartScouts: 18,
    institutionalCount: 3,
    recent72hSmartScouts: 2,
    recent72hInsiderScouts: 1,
    hasActiveDatedMilestone: true,
    effectiveAgeDays: 12,
  });
  assert.ok(consensusA.recommendScore > freshWeakB.recommendScore,
    `expected 18-scout A (${consensusA.recommendScore}) > 2-scout fresh B (${freshWeakB.recommendScore})`);
  assert.ok(freshWeakB.recommendScore <= 52);
});

test('123-6: backing breakdown excludes paused/dirty accounts and demoted vault_only founders', () => {
  const db = createSignalIntelDb();
  db.prepare(`INSERT INTO smart_accounts (handle, display_name, status, tier, entity_type, web3_purity, radar_tier) VALUES ('good_hunter', 'Good', 'active', 'S', 'community_hunter', 1, 'elite_hunter')`).run();
  db.prepare(`INSERT INTO smart_accounts (handle, display_name, status, tier, entity_type, web3_purity, radar_tier) VALUES ('paused_noise', 'Noise', 'paused', 'A', 'vc_fund', 0, 'vault_only')`).run();
  db.prepare(`INSERT INTO smart_accounts (handle, display_name, status, tier, entity_type, web3_purity, radar_tier) VALUES ('demoted_founder', 'Ordinary', 'active', 'B', 'founder_builder', 1, 'vault_only')`).run();
  db.prepare(`INSERT INTO endorsement_edges VALUES ('proj_x', 'good_hunter', '2026-12-15T00:00:00Z', 'live_delta')`).run();
  db.prepare(`INSERT INTO endorsement_edges VALUES ('proj_x', 'paused_noise', '2026-12-15T00:00:00Z', 'live_delta')`).run();
  db.prepare(`INSERT INTO endorsement_edges VALUES ('proj_x', 'demoted_founder', '2026-12-15T00:00:00Z', 'live_delta')`).run();

  const b = buildSmartBackingBreakdown(db, 'proj_x', 'good_hunter', true);
  assert.equal(b.total_count, 2, 'paused/dirty account excluded');
  assert.equal(b.grouped_counts.vc_count, 0);
  assert.equal(b.grouped_counts.builder_official_count, 0, 'vault_only demoted founder no longer inflates institutional/founder badge');
});

test('123-7: routine smart-account demotion never spams Boss Feishu webhook', async () => {
  let fetchCalls = 0;
  const mockFetch: typeof fetch = (async () => {
    fetchCalls += 1;
    return new Response(JSON.stringify({ code: 0 }), { status: 200 });
  }) as unknown as typeof fetch;

  const boss = createBossFeishuNotifier({
    webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-no-spam',
    dryRun: false,
    fetchFn: mockFetch,
    env: { NODE_ENV: 'production' },
  });
  const msg = await boss.notifySmartAccountDemotion({
    handle: '0xseaman',
    reason: '高噪音低命中 (noise=86%)',
    wilsonScore: 0.026,
    spamRatio: 0.86,
  });
  assert.equal(fetchCalls, 0, 'demotion card must NEVER hit Feishu webhook');
  assert.equal(msg.result.sent, false);
  assert.equal(msg.result.reason, 'audit_only_silent');

  const bootstrapSrc = fs.readFileSync(path.resolve('apps/server/src/scheduler-jobs-bootstrap.ts'), 'utf8');
  assert.ok(!bootstrapSrc.includes('notifySmartAccountDemotion'), 'hourly compounding_moat must not loop-spam demotion cards');
});
