/** Reson V3 Wave P2 Regression Suite (`117-v3-pipeline-p2-accounts-ai-push.test.ts`): Modules A, B, C2, E. */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  ScoutMentionsRepository, initAppSchema, initIntelSchema, applyV3AppMigrations, applyV3IntelMigrations,
  applyWave13IntelMigrations, applyWave19IntelMigrations, applyWave20IntelMigrations, applyWave21IntelMigrations,
  applyWave22AppMigrations, applyWave22IntelMigrations, applyWave23IntelMigrations,
  runV3BackfillSmartAccountRolesMigration, runV3PipelinePurityRecheckMigration,
} from '@reson/db';
import { XFetcher, computeWatcherQualityScore } from '@reson/tools';
import { runScoutAndLaunchpadTweetScanOnce } from '../apps/server/src/agent-loop/discovery-faucets.js';
import { selectScoutAccountsForScan } from '../apps/server/src/agent-loop/discovery-faucets-helpers.js';
import { evaluateFollowDeltaAdmission, evaluateFollowTargetHardRules, resolveScoutWatcherQualityFromRow } from '../apps/server/src/agent-loop/follow-delta-funnel.js';
import { runSmartFollowDeltaSyncOnce } from '../apps/server/src/agent-loop/follow-delta-sync.js';
import { syncPinnedFoundersAndEcosystemStaff } from '../apps/server/src/agent-loop/insider-pinning-sync.js';
import { isLaunchpadKeywordScoutEnabled } from '../apps/server/src/agent-loop/launchpad-keyword-scout.js';
import { RADAR_TIER_QUOTAS } from '../apps/server/src/agent-loop/radar-tier-allocator.js';
import { ensurePod1SmartAccountSchema, recordSmartAccountScanOutcome, selectFollowDeltaAccounts } from '../apps/server/src/agent-loop/smart-money-lifecycle.js';
import { runGitHubWeb3RadarOnce } from '../apps/server/src/agent-loop/dev-ecosystem-radar.js';
import { isExplicitlyTrackedByUserForPush } from '../apps/server/src/delivery/pod4-push-guard.js';
import { dispatchDueUserDailyDigests } from '../apps/server/src/delivery/user-daily-digest.js';
import { processV3AlertSignal, runV3AlertEngineTickOnce } from '../apps/server/src/delivery/v3-alert-engine.js';
import { queryAdminSmartAccounts } from '../apps/server/src/domain/admin-smart-accounts-query.js';
import { getCrossProcessChangeTimestamp } from '../apps/server/src/domain/read-cache.js';
import { enqueueAutoSGradeMilestoneReminders } from '../apps/server/src/routes/projects-wave21.js';
import { evaluateBackgroundAnalystGate } from '../apps/server/src/scheduler/analyst-task-gate.js';
import { runAnalystTaskWorkerOnce } from '../apps/server/src/scheduler/analyst-task-worker.js';
import { recordFxOutageOrHeal, resetFxOutageState } from '../apps/server/src/scheduler/fx-outage-alert.js';
import { cleanupExpiredProcessedRawEvents } from '../apps/server/src/scheduler/live-runtime-jobs.js';
import { isNotFoundError, recordXPollFailure } from '../apps/server/src/scheduler/x-account-health-guard.js';

function createTestDbs() {
  const appDb = new DatabaseSync(':memory:');
  const intelDb = new DatabaseSync(':memory:');
  initAppSchema(appDb); applyWave22AppMigrations(appDb); applyV3AppMigrations(appDb);
  initIntelSchema(intelDb); applyWave13IntelMigrations(intelDb); applyWave19IntelMigrations(intelDb);
  applyWave20IntelMigrations(intelDb); applyWave21IntelMigrations(intelDb); applyWave22IntelMigrations(intelDb);
  applyWave23IntelMigrations(intelDb); applyV3IntelMigrations(intelDb);
  return { appDb, intelDb };
}

test('Module A1: vxtwitter rescues fxtwitter false 404, only dual-source 404 confirms missing', async () => {
  const fetcher = new XFetcher({
    shared: false,
    minGapMs: 0,
    fetchFn: async (input) => {
      const url = String(input);
      if (url.includes('api.fxtwitter.com') && url.includes('alive_via_vx')) {
        return new Response(JSON.stringify({ code: 404, message: 'User not found' }), { status: 404 });
      }
      if (url.includes('api.vxtwitter.com/alive_via_vx')) {
        return new Response(JSON.stringify({
          screen_name: 'alive_via_vx', name: 'Alive Via VX', description: 'Web3 protocol',
          followers_count: 1422, following_count: 5, tweet_count: 71,
          profile_image_url: 'https://pbs.twimg.com/profile_images/1/a_normal.jpg',
          created_at: 'Fri Oct 16 17:04:10 +0000 2026',
        }), { status: 200 });
      }
      if (url.includes('both_404')) {
        return new Response(JSON.stringify({ error: 'User not found.' }), { status: 404 });
      }
      if (url.includes('api.fxtwitter.com') && url.includes('vx_500')) {
        return new Response(JSON.stringify({ code: 404 }), { status: 404 });
      }
      if (url.includes('api.vxtwitter.com/vx_500')) {
        return new Response('server error', { status: 500 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 404 });
    },
  });

  const rescued = await fetcher.fetchProfile('alive_via_vx');
  assert.equal(rescued.ok, true);
  assert.equal(rescued.data.provider, 'vxtwitter');
  assert.equal(rescued.data.profile.followers, 1422);
  assert.equal(rescued.data.profile.tweetsCount, 71);
  assert.ok(rescued.data.profile.avatarUrl.includes('_200x200.jpg'));

  const both404 = await fetcher.fetchProfile('both_404');
  assert.equal(both404.ok, false);
  assert.equal(both404.error_code, 'FX_NOT_FOUND');
  assert.equal(isNotFoundError(both404.error_code, both404.error), true);

  const unconfirmed = await fetcher.fetchProfile('vx_500');
  assert.equal(unconfirmed.ok, false);
  assert.equal(unconfirmed.error_code, 'FX_UNCONFIRMED_404');
  assert.equal(isNotFoundError(unconfirmed.error_code, unconfirmed.error), false);

  const { intelDb } = createTestDbs();
  const out = recordXPollFailure(intelDb, 'vx_500', {
    tweetsErrorCode: 'FX_NOT_FOUND', profileErrorCode: 'FX_UNCONFIRMED_404',
    profileErrorMessage: 'unconfirmed', tweetsNotFound: true, profileNotFound: false,
    crossSourceNotFound: true, isUpstreamOutage: false, sourcesChecked: ['fx_statuses', 'fx_profile'],
  });
  assert.equal(out.consecutive404Count, 0);
  assert.equal(out.confirmedMissing, false);
});

test('Module A2: V3 role cadence, VC quota 70/roleBase 24, no VC auto-pin, no pinned_immune solo bypass, & role backfill migration', () => {
  assert.equal(RADAR_TIER_QUOTAS.vc_ecosystem, 70);
  const vcScore = computeWatcherQualityScore({ handle: 'some_vc', roleAxis: 'vc_angel', entityType: 'vc_fund', bio: 'Crypto VC fund' });
  const hunterScore = computeWatcherQualityScore({ handle: 'some_hunter', roleAxis: 'roaming_hunter', entityType: 'community_hunter', bio: 'Crypto early hunter' });
  assert.equal(vcScore.breakdown.role_base_score, 24);
  assert.equal(hunterScore.breakdown.role_base_score, 30);

  // pinned_immune=1 without trusted_hunter MUST NOT grant solo admission
  const pinnedNonTrusted = resolveScoutWatcherQualityFromRow({
    handle: 'pinned_vc', pinned_immune: 1, radar_tier: 'vc_ecosystem', web3_purity: 1,
    watcher_quality_score: 90, signal_role: 'vc_institution',
  });
  assert.equal(pinnedNonTrusted.isEliteSingleEligible, false);
  assert.equal(evaluateFollowDeltaAdmission({ resonanceCount: 1, scoutQuality: pinnedNonTrusted }).admitted, false);

  const trustedHunter = resolveScoutWatcherQualityFromRow({
    handle: 'real_trusted', pinned_immune: 0, radar_tier: 'elite_hunter', web3_purity: 1,
    watcher_quality_score: 70, signal_role: 'trusted_hunter', trusted_qualified_at: '2026-12-01T00:00:00.000Z',
  });
  assert.equal(trustedHunter.isEliteSingleEligible, true);
  assert.equal(evaluateFollowDeltaAdmission({ resonanceCount: 1, scoutQuality: trustedHunter }).admitted, true);

  const { intelDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T12:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  const tenMinAgo = new Date(nowMs - 10 * 60_000).toISOString();
  const threeMinAgo = new Date(nowMs - 3 * 60_000).toISOString();

  // Clear migration mark to test v3_backfill_smart_account_roles_r1 on populated data
  ensurePod1SmartAccountSchema(intelDb);
  intelDb.prepare(`DELETE FROM v3_migration_marks WHERE migration_key = 'v3_backfill_smart_account_roles_r1'`).run();
  intelDb.prepare(`
    INSERT INTO smart_accounts (
      handle, display_name, status, role, tier, weight, pinned_immune, entity_type, radar_tier,
      bio, followers, hit_count, consecutive_404_count, hygiene_tier, last_scanned_at, last_tweet_scanned_at, created_at, updated_at
    ) VALUES
      ('vc_test_fund', 'VC Test', 'active', 'seed', 'A', 70, 0, 'vc_fund', 'vc_ecosystem', 'Venture capital fund investing in Web3 protocols', 50000, 0, 0, 'normal', ?, ?, ?, ?),
      ('gem_finder_low', 'Gem Low', 'active', 'core_hunter', 'A', 75, 0, 'community_hunter', 'elite_hunter', 'Web3 DeFi hunter', 1200, 3, 0, 'sniper', ?, ?, ?, ?),
      ('erjie22', 'Erjie22', 'paused', 'core_hunter', 'A', 72, 0, 'community_hunter', 'elite_hunter', 'Web3 alpha', 3500, 1, 3, 'normal', '', '', ?, ?),
      ('dead_noisy_0', 'Dead Noisy', 'active', 'auto_probation', 'B', 30, 0, 'community_hunter', 'probation_kol', 'Web3 promo', 2000, 0, 4, 'watery', '', '', ?, ?)
  `).run(tenMinAgo, tenMinAgo, nowIso, nowIso, threeMinAgo, threeMinAgo, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);

  const mig = runV3BackfillSmartAccountRolesMigration(intelDb, nowMs);
  assert.equal(mig.skipped, false);
  assert.equal(mig.vc_institution_backfilled, 1);
  assert.ok(mig.trusted_hunter_backfilled >= 1);
  assert.ok(mig.low_follower_early_finder_flagged >= 1);
  assert.ok(mig.unpaused_hunters.includes('erjie22'));
  assert.equal(mig.demoted_to_vault_only, 1);

  // insider-pinning-sync must NOT auto-pin vc_fund
  syncPinnedFoundersAndEcosystemStaff(intelDb, nowIso);
  const vcPin = intelDb.prepare(`SELECT pinned_immune FROM smart_accounts WHERE handle = 'vc_test_fund'`).get() as { pinned_immune: number };
  assert.equal(vcPin.pinned_immune, 0);

  // V3 cadence check: vc_institution scanned 10m ago is NOT due (30m), low_follower_early_finder scanned 3m ago IS due (2m)
  const dueFollow = selectFollowDeltaAccounts(intelDb, 10, nowMs).map((r) => r.handle.toLowerCase());
  assert.ok(!dueFollow.includes('vc_test_fund'), 'vc_institution must wait 30m');
  assert.ok(dueFollow.includes('gem_finder_low'), 'low_follower_early_finder must be due at 2m');

  const dueTweet = selectScoutAccountsForScan(intelDb, 10, nowMs).map((r) => r.handle.toLowerCase());
  assert.ok(!dueTweet.includes('vc_test_fund'));
  assert.ok(dueTweet.includes('gem_finder_low'));

  // Admin query returns V3 role fields and supports filtering
  const adminRes = queryAdminSmartAccounts(intelDb, new URLSearchParams('signal_role=trusted_hunter'), nowMs);
  assert.ok(adminRes.items.some((it) => it.handle === 'gem_finder_low' && it.signal_role === 'trusted_hunter' && it.is_low_follower_early_finder === true));

  // Smart account scan outcome: vxConfirmedNotFound=false resets 404 count
  recordSmartAccountScanOutcome(intelDb, 'gem_finder_low', false, 'FX_NOT_FOUND', nowIso, 'last_scanned_at', { vxConfirmedNotFound: false });
  const c404 = intelDb.prepare(`SELECT consecutive_404_count FROM smart_accounts WHERE handle = 'gem_finder_low'`).get() as { consecutive_404_count: number };
  assert.equal(c404.consecutive_404_count, 0);
});

test('Module B: audit ledger, collection gaps, scout_mentions 6 V3 cols, keyword scout public unlock, raw_events cleanup & no GitHub orphan rows', async () => {
  const { intelDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T12:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();

  // 1. scout_mentions persists 6 V3 columns
  const mentionsRepo = new ScoutMentionsRepository(intelDb);
  const m = mentionsRepo.recordMention({
    scoutHandle: 'alpha_scout', targetHandle: 'newproj_x', tweetId: 'tw_1001',
    tweetText: 'Use my invite code ref=abc to join @newproj_x', promoScore: 55,
    actionType: 'pure_retweet', postedAt: nowIso, capturedAt: nowIso,
    originTweetId: 'tw_orig_99', isBackfill: false,
  });
  assert.equal(m.inserted, true);
  assert.equal(m.record.origin_tweet_id, 'tw_orig_99');
  assert.equal(m.record.is_repost, 1);
  assert.equal(m.record.has_referral_or_promo, 1);
  assert.equal(m.record.event_occurred_at, nowIso);
  assert.equal(m.record.ingested_at, nowIso);
  assert.equal(m.record.is_backfill, 0);

  // 2. fx-outage-alert opens and closes source_collection_gaps
  resetFxOutageState(intelDb);
  recordFxOutageOrHeal(intelDb, { sourceJob: 'scout_launchpad_scan', attempted: 6, succeeded: 0, fxNotFoundCount: 6, nowMs });
  const openGaps = intelDb.prepare(`SELECT COUNT(*) AS c FROM source_collection_gaps WHERE source_name = 'fxtwitter_mirror' AND ended_at IS NULL`).get() as { c: number };
  assert.equal(openGaps.c, 1);
  recordFxOutageOrHeal(intelDb, { sourceJob: 'scout_launchpad_scan', attempted: 6, succeeded: 6, fxNotFoundCount: 0, nowMs: nowMs + 60_000 });
  recordFxOutageOrHeal(intelDb, { sourceJob: 'scout_launchpad_scan', attempted: 6, succeeded: 6, fxNotFoundCount: 0, nowMs: nowMs + 120_000 });
  const stillOpen = intelDb.prepare(`SELECT COUNT(*) AS c FROM source_collection_gaps WHERE source_name = 'fxtwitter_mirror' AND ended_at IS NULL`).get() as { c: number };
  assert.equal(stillOpen.c, 0);

  // 3. launchpad-keyword-scout public search unlocked without TWITTERAPI_IO_KEY
  assert.equal(isLaunchpadKeywordScoutEnabled({ NODE_ENV: 'production', TWITTERAPI_IO_KEY: '' }, true), true);
  assert.equal(isLaunchpadKeywordScoutEnabled({ NODE_ENV: 'production', TWITTERAPI_IO_KEY: '', LAUNCHPAD_PUBLIC_SEARCH_ENABLED: '0' }, true), false);

  // 4. raw_events 14d rolling cleanup removes old processed rows, keeps pending & recent
  const oldIso = new Date(nowMs - 20 * 86_400_000).toISOString();
  intelDb.prepare(`INSERT INTO raw_events (source_type, project_handle, external_id, payload_json, processed_status, received_at) VALUES ('scout_tweet', 'p1', 'old_done', '{}', 'processed', ?), ('scout_tweet', 'p2', 'old_pend', '{}', 'pending', ?), ('scout_tweet', 'p3', 'new_done', '{}', 'processed', ?)`).run(oldIso, oldIso, nowIso);
  const purged = cleanupExpiredProcessedRawEvents(intelDb, nowMs, 14);
  assert.equal(purged, 1);

  // 5. discovery-faucets writes discovery_audit_records & marks raw_events processed
  intelDb.prepare(`INSERT INTO smart_accounts (handle, display_name, status, role, tier, weight, pinned_immune, entity_type, radar_tier, bio, signal_role, created_at, updated_at) VALUES ('scout_aud', 'ScoutAud', 'active', 'core_hunter', 'S', 90, 0, 'community_hunter', 'elite_hunter', 'Web3 testnet hunter', 'trusted_hunter', ?, ?)`).run(nowIso, nowIso);
  await runScoutAndLaunchpadTweetScanOnce({
    intelDb, maxAccounts: 2, minGapMs: 0, nowFn: () => nowMs,
    fetchFn: async () => new Response(JSON.stringify({
      results: [{ id: '88888888', text: 'Checking @freshproto_io testnet launch!', created_at: nowIso, author: { screen_name: 'scout_aud' } }],
    }), { status: 200 }),
  });
  const audCnt = intelDb.prepare(`SELECT COUNT(*) AS c FROM discovery_audit_records WHERE project_handle = 'freshproto_io' AND hunter_handle = 'scout_aud'`).get() as { c: number };
  assert.equal(audCnt.c, 1);
  const rawProc = intelDb.prepare(`SELECT processed_status FROM raw_events WHERE external_id = 'scout_aud:88888888'`).get() as { processed_status: string };
  assert.equal(rawProc.processed_status, 'processed');

  // 6. follow-delta-sync writes discovery_audit_records
  intelDb.prepare(`UPDATE smart_accounts SET following_head_json = '["old_acct"]', last_scanned_at = '' WHERE handle = 'scout_aud'`).run();
  await runSmartFollowDeltaSyncOnce({
    intelDb, maxAccounts: 2, minGapMs: 0, nowFn: () => nowMs,
    fetchFn: async () => new Response(JSON.stringify({
      results: [{ screen_name: 'delta_proto', name: 'DeltaProto', description: 'DeFi testnet protocol', followers_count: 800, website: { url: 'https://deltaproto.xyz' } }],
    }), { status: 200 }),
  });
  const deltaAud = intelDb.prepare(`SELECT COUNT(*) AS c FROM discovery_audit_records WHERE project_handle = 'delta_proto' AND hunter_handle = 'scout_aud'`).get() as { c: number };
  assert.equal(deltaAud.c, 1);

  // 7. github_web3_radar Stage B: when task is NOT enqueued (production without AI_LEGACY_TASKS_ENABLED), no orphan project row
  const prevNodeEnv = process.env.NODE_ENV;
  const prevLegacy = process.env.AI_LEGACY_TASKS_ENABLED;
  process.env.NODE_ENV = 'production';
  delete process.env.AI_LEGACY_TASKS_ENABLED;
  try {
    await runGitHubWeb3RadarOnce({
      intelDb, nowFn: () => nowMs, includeOrgWatch: false, watchlist: [],
      fetchFn: async () => new Response(JSON.stringify({
        items: [{ full_name: 'org/orphan-repo', name: 'orphan-repo', description: 'Web3 DeFi https://x.com/orphan_gh_proj', homepage: 'https://orphangh.xyz', html_url: 'https://github.com/org/orphan-repo', stargazers_count: 50, fork: false, created_at: nowIso }],
      }), { status: 200 }),
    });
    const orphanProj = intelDb.prepare(`SELECT COUNT(*) AS c FROM projects WHERE handle = 'orphan_gh_proj'`).get() as { c: number };
    assert.equal(orphanProj.c, 0, 'must not insert orphan observation row when task is not enqueued');
  } finally {
    process.env.NODE_ENV = prevNodeEnv;
    if (prevLegacy !== undefined) process.env.AI_LEGACY_TASKS_ENABLED = prevLegacy;
  }
});

test('Module C2: 15k-49k funded Pre-TGE exemption, purity recheck migration, self-heal gate exemption & SQL retry_after pushdown', async () => {
  // 1. 15k-49k funded Pre-TGE project is allowed; un-funded 25k is still blocked
  const funded = evaluateFollowTargetHardRules(null, {
    handle: 'funded_proto', bio: 'Next-gen DeFi protocol backed by Paradigm & Polychain. Testnet live.', followers: 28_000,
    website: 'https://fundedproto.xyz', hasProfileMetadata: true,
  });
  assert.equal(funded.allow, true);
  const unfunded = evaluateFollowTargetHardRules(null, {
    handle: 'random_big', bio: 'Just building cool Web3 stuff on chain.', followers: 28_000,
    website: 'https://randombig.xyz', hasProfileMetadata: true,
  });
  assert.equal(unfunded.allow, false);

  // 2. v3_pipeline_purity_recheck_r1 archives >=100k giants & post_tge projects out of featured
  const { intelDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T12:00:00.000Z');
  const nowIso = new Date(nowMs).toISOString();
  intelDb.prepare(`DELETE FROM v3_migration_marks WHERE migration_key = 'v3_pipeline_purity_recheck_r1'`).run();
  intelDb.prepare(`
    INSERT INTO projects (handle, display_name, pool_tier, grade, current_followers, token_status, first_seen_at, created_at, updated_at)
    VALUES
      ('teneo_protocol', 'Teneo', 'featured', 'A', 180000, 'pre_tge', ?, ?, ?),
      ('predictdotfun', 'Predict', 'featured', 'S', 25000, 'post_tge', ?, ?, ?),
      ('early_gem', 'Early Gem', 'featured', 'A', 4200, 'pre_tge', ?, ?, ?)
  `).run(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);
  const purityRes = runV3PipelinePurityRecheckMigration(intelDb, nowMs);
  assert.equal(purityRes.skipped, false);
  assert.ok(purityRes.archived_giants.includes('teneo_protocol'));
  assert.ok(purityRes.archived_post_tge.includes('predictdotfun'));
  assert.equal(purityRes.total_archived, 2);
  const gemTier = (intelDb.prepare(`SELECT pool_tier FROM projects WHERE handle = 'early_gem'`).get() as { pool_tier: string }).pool_tier;
  assert.equal(gemTier, 'featured');

  // 3. profile_template_self_heal passes evaluateBackgroundAnalystGate even with 0 resonance & recent completed task
  intelDb.prepare(`INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, priority, payload_json, created_at, finished_at) VALUES ('prev_done', 'scout_tweet_discovery', 'analyst', 'early_gem', 'completed', 80, '{}', ?, ?)`).run(nowIso, nowIso);
  const gate = evaluateBackgroundAnalystGate(intelDb, { targetHandle: 'early_gem', taskType: 'profile_template_self_heal', nowMs, enforceInTest: true });
  assert.equal(gate.allow, true);

  // 4. analyst-task-worker SQL retry_after pushdown prevents 30 high-priority backed-off tasks from starving a lower-priority due task
  const futureIso = new Date(nowMs + 3_600_000).toISOString();
  const insTask = intelDb.prepare(`INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, priority, payload_json, created_at) VALUES (?, 'scout_tweet_discovery', 'analyst', ?, 'queued', ?, ?, ?)`);
  for (let i = 0; i < 30; i += 1) {
    insTask.run(`backed_${i}`, `backed_h_${i}`, 95, JSON.stringify({ retry_after: futureIso }), nowIso);
  }
  insTask.run('due_low', 'due_proj', 60, '{}', nowIso);
  const executed: string[] = [];
  await runAnalystTaskWorkerOnce({
    intelDb,
    nowFn: () => nowMs,
    maxPerTick: 2,
    concurrency: 1,
    bossNotifier: { notifyAgentIssue: async () => {} } as never,
    brain: {
      engineName: 'mock',
      runAnalystTask: async (t) => {
        executed.push(t.id);
        return {
          projectHandle: t.targetHandle || 'due_proj', poolTier: 'observation', grade: 'B',
          opportunityKind: 'new_project', chainSlug: 'solana', sectorNarrative: 'defi',
          oneLiner: { zh: '测试项目', en: 'Test' }, whyWorth: { zh: '有价值', en: 'Worth' },
          gameplay: { entryCost: { zh: '' }, steps: { zh: '参与测试网' }, profitLogic: { zh: '积分' }, coreRisk: { zh: '早期风险' } },
          milestones: [], vetoBadges: { kycRequired: null, geoRestricted: null, lockupRequired: null, fcfsCap: null },
          memorySummary: { zh: '完成测试', en: 'Done' }, promptInjectionDetected: false, securityWarning: null,
          confidence: 70, evidenceRefs: [], stepsUsed: 1,
        } as never;
      },
    } as never,
  });
  assert.deepEqual(executed, ['due_low']);
});

test('Module E: strict manual-track push guard, daily digest zero untracked S/A, V3 alert tick, S-auto-remind dedup safety & cross-process data_version', () => {
  const { appDb, intelDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T01:05:00.000Z'); // 09:05 Asia/Shanghai
  const nowIso = new Date(nowMs).toISOString();

  appDb.prepare(`INSERT INTO users (id, email, role, plan_code, plan_expires_at, auto_remind_s_milestones, last_login_at, created_at, updated_at) VALUES ('u1', 'u1@test.com', 'member', 'pro_personal', '', 1, ?, ?, ?)`).run(nowIso, nowIso, nowIso);
  appDb.prepare(`INSERT INTO user_delivery_channels (id, user_id, name, channel_type, tier, delay_seconds, enabled, config_json, topic_filter_json, daily_digest_time, timezone, lang, created_at, updated_at) VALUES ('ch1', 'u1', 'Feishu', 'feishu_webhook', 'pro_personal', 0, 1, '{}', '["watchlist_only"]', '09:00', 'Asia/Shanghai', 'zh', ?, ?)`).run(nowIso, nowIso);
  // u1 tracks proj_part ('participated') and muted proj_muted ('tracking' + muted_at), does NOT track proj_untracked_s
  appDb.prepare(`INSERT INTO user_project_states (user_id, project_handle, work_state, muted_at, created_at, updated_at) VALUES ('u1', 'proj_part', 'participated', '', ?, ?), ('u1', 'proj_muted', 'tracking', ?, ?, ?)`).run(nowIso, nowIso, nowIso, nowIso, nowIso);

  // 1. Unified tracked check: participated allowed, muted blocked, untracked blocked
  assert.equal(isExplicitlyTrackedByUserForPush(appDb, intelDb, 'u1', 'proj_part').allowed, true);
  assert.equal(isExplicitlyTrackedByUserForPush(appDb, intelDb, 'u1', 'proj_muted').allowed, false);
  assert.equal(isExplicitlyTrackedByUserForPush(appDb, intelDb, 'u1', 'proj_untracked_s').allowed, false);

  // 2. Daily digest MUST NOT push untracked S-grade featured projects
  intelDb.prepare(`INSERT INTO projects (handle, display_name, pool_tier, grade, first_seen_at, created_at, updated_at) VALUES ('proj_untracked_s', 'Untracked S', 'featured', 'S', ?, ?, ?)`).run(nowIso, nowIso, nowIso);
  const digRes = dispatchDueUserDailyDigests(appDb, intelDb, { nowMs });
  assert.equal(digRes.dispatched, 0);
  assert.equal(digRes.skipped_empty, 1);

  // 3. enqueueAutoSGradeMilestoneReminders must NOT burn user_milestone_reminders for untracked S-grade project
  const startIn30m = new Date(nowMs + 30 * 60_000).toISOString();
  intelDb.prepare(`INSERT INTO project_milestones (project_handle, stage_key, stage_name_zh, stage_name_en, starts_at, status, created_at, updated_at) VALUES ('proj_untracked_s', 'tge_mint', '主网公开铸造', 'Public Mint', ?, 'upcoming', ?, ?)`).run(startIn30m, nowIso, nowIso);
  const autoRes = enqueueAutoSGradeMilestoneReminders(appDb, intelDb, nowMs);
  assert.equal(autoRes.enqueued_count, 0);
  const burned = appDb.prepare(`SELECT COUNT(*) AS c FROM user_milestone_reminders WHERE user_id = 'u1' AND project_handle = 'proj_untracked_s'`).get() as { c: number };
  assert.equal(burned.c, 0, 'dedup slot must NOT be burned for untracked user');

  // 4. V3 alert engine tick: pending_confirm + due tracked alert dispatch
  const pastOpen = new Date(nowMs - 60_000).toISOString();
  const sigRes = processV3AlertSignal(appDb, intelDb, {
    userId: 'u1', projectHandle: 'proj_part', eventDedupKey: 'ev_tick_1',
    action: 'announced_with_time', titleZh: '测试开放', expectedOpenAt: pastOpen,
    nowMs: nowMs - 2 * 3_600_000,
  });
  assert.ok(sigRes.createdAlerts.length >= 1);
  const tickRes = runV3AlertEngineTickOnce(appDb, intelDb, nowMs);
  assert.equal(tickRes.pending_confirm_updated, 1);
  assert.ok(tickRes.dispatched >= 1);

  // 5. Cross-process PRAGMA data_version detection on real file-backed SQLite DB
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reson-p2-cache-'));
  try {
    const dbFile = path.join(tmpDir, 'test.db');
    const db1 = new DatabaseSync(dbFile);
    db1.exec(`PRAGMA journal_mode = WAL; CREATE TABLE kv (k TEXT PRIMARY KEY, v TEXT); INSERT INTO kv VALUES ('a', '1');`);
    const db2 = new DatabaseSync(dbFile);
    const t0 = 1_000_000;
    assert.equal(getCrossProcessChangeTimestamp(db1, t0), 0);
    db2.prepare(`UPDATE kv SET v = '2' WHERE k = 'a'`).run();
    const t1 = t0 + 11_000;
    assert.equal(getCrossProcessChangeTimestamp(db1, t1), t1);
    db1.close();
    db2.close();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
