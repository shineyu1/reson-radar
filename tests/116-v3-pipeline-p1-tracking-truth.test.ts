import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isNewerTimestamp,
  normalizeIsoTimestamp,
} from '../packages/core/src/index.js';
import {
  applyV3AppMigrations,
  applyV3IntelMigrations,
  initAppSchema,
  initIntelSchema,
  openSqliteDb,
  runV3AlignPostTgeTimingMigration,
  runV3NormalizeRfc2822TimestampsMigration,
} from '../packages/db/src/index.js';
import {
  IntelWriteGate,
  NitterHealthPool,
  XFetcher,
  getSharedXFetcher,
  resetSharedXFetcherPoolsForTest,
  resolveXFetcherEnvConfig,
  syncLaunchpadFeaturedEligibilityForHandle,
} from '../packages/tools/src/index.js';
import {
  detectDeterministicStageTransition,
  needsDossierRefresh,
  refreshProjectDossier,
  runLivingDossierRefreshBatch,
} from '../packages/brain-runtime/src/index.js';
import { runLiveSensorIngestOnce } from '../apps/server/src/scheduler/live-sensor-ingest.js';
import { selectProjectsForXPoll } from '../apps/server/src/scheduler/sensor-priority.js';
import { recordXPollFailure, recordXPollSuccess } from '../apps/server/src/scheduler/x-account-health-guard.js';
import { evaluateV3RiskSignals } from '../apps/server/src/domain/v3-risk-signals.js';
import { runDeletedArtifactsCheckJobOnce } from '../apps/server/src/scheduler/deleted-artifacts-job.js';
import { runPool3TierPollOnce } from '../apps/server/src/scheduler/live-runtime-jobs.js';
import { loadBatchProjectMaterialUpdateContext, resolveProjectMaterialUpdate } from '../apps/server/src/domain/project-material-update.js';
import { createFastLaneEngine } from '../apps/server/src/domain/fast-lane.js';
import { syncProjectCampaignsFromMilestonesAsync } from '../apps/server/src/domain/campaign-auto-sync.js';
import { listProjectCampaigns, upsertProjectCampaign } from '../apps/server/src/domain/project-campaigns.js';
import { loadActiveCampaignMaps } from '../apps/server/src/domain/v3-list-context.js';
import { resolveProjectTimingAndActionable } from '../apps/server/src/domain/v3-timing-ssot.js';

function createTestDbs() {
  const intelDb = openSqliteDb(':memory:');
  const appDb = openSqliteDb(':memory:');
  initIntelSchema(intelDb);
  initAppSchema(appDb);
  applyV3IntelMigrations(intelDb);
  applyV3AppMigrations(appDb);
  return { intelDb, appDb };
}

test('M1: XFetcher unifies env vars, shares singleton/pools, and negative-caches dead Nitter nodes', async () => {
  resetSharedXFetcherPoolsForTest();
  const cfg = resolveXFetcherEnvConfig({
    FXTWITTER_BASE_URL: 'https://fx.example.com/',
    X_PROXY_URLS: 'http://p1:8080,http://p2:8080',
    TWITTERAPI_IO_KEY: 'key_123',
  });
  assert.equal(cfg.fxBase, 'https://fx.example.com');
  assert.equal(cfg.proxyPoolUrls, 'http://p1:8080,http://p2:8080');
  assert.equal(cfg.twitterApiIoKey, 'key_123');

  const s1 = getSharedXFetcher({ env: { FX_API_BASE: 'https://api.fxtwitter.com' } });
  const s2 = getSharedXFetcher({ env: { FX_API_BASE: 'https://api.fxtwitter.com' } });
  assert.equal(s1, s2, 'default XFetcher must be process-level singleton');

  let calls = 0;
  let nowMs = Date.parse('2026-12-13T08:00:00Z');
  const pool = new NitterHealthPool({
    instances: ['https://dead1.example', 'https://dead2.example'],
    cooldownMs: 20 * 60_000,
    nowFn: () => nowMs,
    fetchFn: async () => {
      calls += 1;
      return new Response('Just a moment cf-browser-verification', { status: 403 });
    },
  });
  const r1 = await pool.fetchUserTweets('globemkts', 5);
  assert.equal(r1.ok, false);
  assert.equal(calls, 2);

  // Second call within 20m cooldown must skip both dead instances in 0ms (0 fetches)
  const r2 = await pool.fetchUserTweets('etchydotfun', 5);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'all_instances_cooling_down');
  assert.equal(calls, 2);

  // After cooldown expires, pool retries again
  nowMs += 21 * 60_000;
  assert.equal(pool.getHealthyBaseUrls(nowMs).length, 2);
});

test('M1: LiveSensorIngest never swallows errors, never fakes last_x_polled_at, opens/closes gaps, and enforces 3x cross-source 404 guard', async () => {
  const { intelDb, appDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T08:00:00Z');
  const nowIso = new Date(nowMs).toISOString();

  intelDb.prepare(
    `INSERT INTO projects (handle, display_name, pool_tier, grade, health_status, last_x_polled_at, first_seen_at, created_at, updated_at)
     VALUES ('loanlends', 'LoanLends', 'featured', 'A', 'healthy', '', ?, ?, ?),
            ('chaoticordernft', 'Chaotic', 'featured', 'A', 'healthy', '', ?, ?, ?)`,
  ).run(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);

  // 1. Simulate @loanlends: fx_profile=404 + fx_statuses=500 -> NOT confirmed_gone, opens gap, last_x_polled_at stays ''
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.includes('loanlends') && url.includes('/statuses')) return new Response(JSON.stringify({ code: 500, results: [] }), { status: 500 });
    if (url.includes('loanlends')) return new Response(JSON.stringify({ code: 404, message: 'User not found' }), { status: 404 });
    return new Response('rate limited', { status: 429 });
  };
  const summary = await runLiveSensorIngestOnce({
    intelDb, appDb,
    fastLane: { processEvent: async () => ({ action: 'ignore' } as never) },
    env: {},
    fetchFn: fakeFetch,
    nowFn: () => nowMs,
    maxTgChannels: 0,
    maxXProjects: 1,
    minGapMs: 0,
  });
  assert.ok(summary.errors.length >= 1, 'must record error instead of swallowing');
  const loanRow = intelDb.prepare(`SELECT last_x_polled_at, health_status, pool_tier FROM projects WHERE handle = 'loanlends'`).get() as Record<string, string>;
  assert.equal(loanRow.last_x_polled_at, '', 'failed poll must NOT overwrite last_x_polled_at');
  assert.equal(loanRow.health_status, 'healthy', '404+500 must NOT mark confirmed_gone');
  assert.equal(loanRow.pool_tier, 'featured');
  const openGap = intelDb.prepare(`SELECT COUNT(*) AS c FROM source_collection_gaps WHERE source_name = 'x_official_poll' AND ended_at IS NULL`).get() as { c: number };
  assert.equal(openGap.c, 1);

  // 2. Simulate @chaoticordernft: 3 consecutive cross-source 404s -> confirmed_gone + account_missing + demoted from featured
  for (let i = 0; i < 3; i += 1) {
    const out = recordXPollFailure(intelDb, 'chaoticordernft', {
      tweetsErrorCode: 'FX_NOT_FOUND', profileErrorCode: 'FX_NOT_FOUND',
      tweetsNotFound: true, profileNotFound: true, crossSourceNotFound: true,
      isUpstreamOutage: false, sourcesChecked: ['fx_statuses', 'fx_profile'],
    }, nowMs + i * 60_000);
    assert.equal(out.confirmedMissing, i === 2);
  }
  const chRow = intelDb.prepare(`SELECT health_status, pool_tier FROM projects WHERE handle = 'chaoticordernft'`).get() as Record<string, string>;
  assert.equal(chRow.health_status, 'confirmed_gone');
  assert.equal(chRow.pool_tier, 'archived');
  const missingChange = intelDb.prepare(`SELECT field_name FROM profile_changes WHERE project_handle = 'chaoticordernft' AND field_name = 'account_missing'`).get() as { field_name?: string } | undefined;
  assert.equal(missingChange?.field_name, 'account_missing');

  // 3. Recovery closes source_collection_gaps and updates last_x_polled_at
  recordXPollSuccess(intelDb, 'loanlends', nowMs + 10_000);
  const openGapAfter = intelDb.prepare(`SELECT COUNT(*) AS c FROM source_collection_gaps WHERE source_name = 'x_official_poll' AND ended_at IS NULL`).get() as { c: number };
  assert.equal(openGapAfter.c, 0);
});

test('M1: Fair round-robin polling prevents grade starvation and includes emerging launchpads & non-B observation', () => {
  const { intelDb, appDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T08:00:00Z');
  const recentIso = new Date(nowMs - 5 * 60_000).toISOString();
  const staleIso = new Date(nowMs - 8 * 86_400_000).toISOString();
  const nowIso = new Date(nowMs).toISOString();

  intelDb.prepare(
    `INSERT INTO projects (handle, display_name, pool_tier, grade, sector_narrative, health_status, last_x_polled_at, first_seen_at, created_at, updated_at)
     VALUES
       ('s_recent', 'S Recent', 'featured', 'S', 'defi', 'healthy', ?, ?, ?, ?),
       ('b_starved', 'B Starved', 'featured', 'B', 'defi', 'healthy', ?, ?, ?, ?),
       ('starkpad_strk', 'StarkPad', 'observation', 'B', 'meme_launchpad', 'healthy', '', ?, ?, ?),
       ('obs_grade_a', 'Obs A', 'observation', 'A', 'infra', 'healthy', '', ?, ?, ?)`,
  ).run(recentIso, nowIso, nowIso, nowIso, staleIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);

  const selected = selectProjectsForXPoll(intelDb, appDb, 10, false, nowMs);
  const handles = selected.map((r) => r.handle);
  assert.ok(handles.includes('b_starved'), 'stale featured B must be selected');
  assert.ok(handles.includes('starkpad_strk'), 'emerging observation meme_launchpad must be selected');
  assert.ok(handles.includes('obs_grade_a'), 'active non-B observation must be selected');
  assert.ok(handles.indexOf('b_starved') < handles.indexOf('s_recent'), 'oldest-polled featured B must beat recently-polled S');
});

test('M2: RFC2822 timestamp migration normalizes dirty columns and epoch-ms comparison beats ASCII trap', () => {
  assert.equal(normalizeIsoTimestamp('Thu Nov 26 12:34:56 +0000 2026'), '2026-11-26T12:34:56.000Z');
  assert.equal(isNewerTimestamp('2026-12-13T07:00:07.000Z', 'Thu Nov 26 12:34:56 +0000 2026'), true);
  assert.equal(isNewerTimestamp('2026-11-01T00:00:00.000Z', 'Thu Nov 26 12:34:56 +0000 2026'), false);

  const { intelDb } = createTestDbs();
  const nowIso = '2026-12-13T08:00:00.000Z';
  intelDb.prepare(
    `INSERT INTO projects (handle, display_name, pool_tier, grade, last_tweet_at, token_status, launch_timing_status, first_seen_at, created_at, updated_at)
     VALUES ('dirty_proj', 'Dirty', 'featured', 'A', 'Thu Nov 26 12:34:56 +0000 2026', 'post_tge', 'live_open', ?, ?, ?)`,
  ).run(nowIso, nowIso, nowIso);

  const tsRes = runV3NormalizeRfc2822TimestampsMigration(intelDb, { force: true, nowIso });
  assert.ok(tsRes.total_normalized >= 1);
  const after = intelDb.prepare(`SELECT last_tweet_at FROM projects WHERE handle = 'dirty_proj'`).get() as { last_tweet_at: string };
  assert.equal(after.last_tweet_at, '2026-11-26T12:34:56.000Z');

  const tgeRes = runV3AlignPostTgeTimingMigration(intelDb, { force: true, nowIso });
  assert.equal(tgeRes.timing_fixed, 1);
  const tgeAfter = intelDb.prepare(`SELECT launch_timing_status, pool_tier FROM projects WHERE handle = 'dirty_proj'`).get() as { launch_timing_status: string; pool_tier: string };
  assert.equal(tgeAfter.launch_timing_status, 'post_tge');
  assert.equal(tgeAfter.pool_tier, 'archived');
});

test('M3: profile_changes SQL fix, risk-signals consumption, deleted_artifacts job, dossier WriteGate + stage auto-transition, pool_3tier tracking exemption, Inbox Zero leaks', async () => {
  const { intelDb, appDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T08:00:00Z');
  const nowIso = new Date(nowMs).toISOString();
  const oldIso = new Date(nowMs - 30 * 86_400_000).toISOString();

  intelDb.prepare(
    `INSERT INTO projects (handle, display_name, pool_tier, grade, stage, token_status, launch_timing_status, one_liner_zh, last_researched_at, last_tweet_at, first_seen_at, created_at, updated_at)
     VALUES ('predictdotfun', 'Predict', 'featured', 'A', 'live', 'pre_tge', 'live_open', '预测市场协议', '2026-12-01T00:00:00.000Z', ?, ?, ?, ?),
            ('silent_tracked', 'SilentTracked', 'featured', 'A', 'early', 'pre_tge', 'launch_time_unknown', '用户正在追踪的项目', ?, ?, ?, ?, ?)`,
  ).run(nowIso, oldIso, oldIso, oldIso, oldIso, oldIso, oldIso, oldIso, oldIso);

  // 1. profile_changes bad SQL fix in needsDossierRefresh
  intelDb.prepare(
    `INSERT INTO raw_events (source_type, project_handle, external_id, payload_json, received_at)
     VALUES ('tracked_tweet', 'predictdotfun', 'x:999', ?, ?)`,
  ).run(JSON.stringify({ text: 'Binance will list PREDICT and spot trading is now live!', created_at: nowIso }), nowIso);
  intelDb.prepare(
    `INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at)
     VALUES ('predictdotfun', 'website', 'https://old.site', 'https://new.site', 1, ?)`,
  ).run(nowIso);
  const need = needsDossierRefresh(intelDb, 'predictdotfun', nowMs);
  assert.equal(need.needed, true);

  // 2. v3-risk-signals consumes profile_changes (website & account_missing)
  const risk = evaluateV3RiskSignals({ handle: 'predictdotfun', display_name: 'Predict' } as never, {
    nowMs,
    profileChanges: [{ field_name: 'website', old_val: 'https://old.site', new_val: 'https://new.site', detected_at: nowIso }],
  });
  assert.equal(risk.twitter_change.changed, true);
  assert.ok(risk.twitter_change.display_zh?.includes('官网变更'));

  // 3. Dossier refresh routes through IntelWriteGate & auto-transitions TGE -> post_tge
  const detStage = detectDeterministicStageTransition({ texts: ['Binance will list PREDICT spot trading is now live!'] });
  assert.equal(detStage.kind, 'post_tge');
  const refreshed = await refreshProjectDossier({ intelDb, useLlm: false, nowFn: () => nowMs }, 'predictdotfun');
  assert.equal(refreshed.refreshed, true);
  const pAfter = intelDb.prepare(`SELECT stage, token_status, launch_timing_status, version FROM projects WHERE handle = 'predictdotfun'`).get() as Record<string, unknown>;
  assert.equal(pAfter.token_status, 'post_tge');
  assert.equal(pAfter.launch_timing_status, 'post_tge');
  assert.ok(Number(pAfter.version) >= 2, 'must go through IntelWriteGate (bumping version)');

  // 4. deleted_artifacts_check job
  intelDb.prepare(
    `INSERT INTO tracked_tweet_artifacts (tweet_id, project_handle, author_handle, kind, text_excerpt, captured_at, last_checked_at, status)
     VALUES ('123456789', 'silent_tracked', 'silent_tracked', 'announcement', 'Testnet live', ?, '', 'alive')`,
  ).run(nowIso);
  const delRes = await runDeletedArtifactsCheckJobOnce({
    intelDb,
    nowFn: () => nowMs,
    fetchFn: async () => new Response(JSON.stringify({ code: 404, message: 'Tweet not found' }), { status: 404 }),
  });
  assert.equal(delRes.sampled, 1);
  assert.equal(delRes.deleted, 1);

  // 5. pool_3tier_poll exempts user-tracked projects in app.db
  appDb.prepare(
    `INSERT INTO user_project_states (user_id, project_handle, work_state, created_at, updated_at) VALUES ('u1', 'silent_tracked', 'tracking', ?, ?)`,
  ).run(nowIso, nowIso);
  runPool3TierPollOnce(intelDb, nowMs, appDb);
  const trackedAfter = intelDb.prepare(`SELECT pool_tier FROM projects WHERE handle = 'silent_tracked'`).get() as { pool_tier: string };
  assert.equal(trackedAfter.pool_tier, 'featured', 'user-tracked project must be exempt from 21d silence retirement');

  // 6. Inbox Zero leak 1: bio-diff field_name='both' triggers infra_launch resurface
  intelDb.prepare(
    `INSERT INTO project_bio_diffs (project_handle, field_name, old_value, new_value, detected_at)
     VALUES ('silent_tracked', 'both', '', 'https://app.silent.xyz', ?)`,
  ).run(nowIso);
  const matCtx = loadBatchProjectMaterialUpdateContext(intelDb, nowMs, ['silent_tracked']);
  const matSnap = resolveProjectMaterialUpdate({ handle: 'silent_tracked' }, matCtx, nowMs);
  assert.ok(matSnap.last_material_update_at, 'field_name=both must trigger material update');

  // 7. Inbox Zero leak 2: Fast-Lane burst updates last_material_update_at
  const fl = createFastLaneEngine({
    intelDb,
    brain: {
      engineName: 'mock',
      triageFastEvent: async () => ({
        action: 'push_fast',
        certainty: 'confirmed_actionable',
        title: { zh: '主网现已正式开放', en: 'Mainnet now live' },
        summary: { zh: '官方宣布主网现已正式开放', en: 'Mainnet is now live' },
        actionUrl: 'https://app.silent.xyz',
      }),
    } as never,
  });
  await fl.processEvent({
    eventId: 'ev_live_1', projectHandle: 'silent_tracked', sourceType: 'tracked_tweet',
    text: 'Mainnet is now officially live! https://app.silent.xyz', capturedAt: nowIso,
  }, nowMs);
  const flRow = intelDb.prepare(`SELECT last_material_update_at, launch_timing_status FROM projects WHERE handle = 'silent_tracked'`).get() as Record<string, string>;
  assert.equal(flRow.last_material_update_at, nowIso);
  assert.equal(flRow.launch_timing_status, 'live_open');
});

test('M4: Launchpad 5-tier eligibility auto-persist, campaign auto-sync, pure-read reson-web, and strict post_tge vs live_open', async () => {
  const { intelDb } = createTestDbs();
  const nowMs = Date.parse('2026-12-13T08:00:00Z');
  const nowIso = new Date(nowMs).toISOString();

  // 1. Trusted hunter follow -> Tier 1 featured via IntelWriteGate
  intelDb.prepare(
    `INSERT INTO smart_accounts (handle, signal_role, trusted_qualified_at, entity_type, status, created_at, updated_at)
     VALUES ('hunter_alpha', 'trusted_hunter', '2026-11-01T00:00:00.000Z', 'kol', 'active', ?, ?)`,
  ).run(nowIso, nowIso);
  intelDb.prepare(
    `INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, source, source_type, first_seen_at, last_seen_at)
     VALUES ('hunter_alpha', 'newpad_fun', 'live_delta', 'following_sync', 'twitter_follow', ?, ?)`,
  ).run(nowIso, nowIso);

  const gate = new IntelWriteGate(intelDb);
  await gate.upsertProject({
    handle: 'newpad_fun',
    display_name: 'NewPad',
    pool_tier: 'observation',
    grade: 'A',
    sector_narrative: 'meme_launchpad',
    is_independent_launchpad: 1,
    one_liner_zh: '全新独立 Meme 发射台协议',
    evidence_ref: [{ source_type: 'x_profile', source_url: 'https://x.com/newpad_fun', tool_name: 'x_fetch_profile', fetched_at: nowIso, ok: true }],
    now_iso: nowIso,
  });
  const lpRow = intelDb.prepare(`SELECT v3_featured_status FROM projects WHERE handle = 'newpad_fun'`).get() as { v3_featured_status: string };
  assert.equal(lpRow.v3_featured_status, 'featured');

  // 2. Sync milestones -> project_campaigns & Worker expiry; read path must be pure-read (zero DB mutation!)
  const pastIso = new Date(nowMs - 3_600_000).toISOString();
  const futureIso = new Date(nowMs + 7_200_000).toISOString();
  intelDb.prepare(
    `INSERT INTO project_milestones (project_handle, stage_key, stage_name_zh, starts_at, ends_at, time_label_zh, status, entry_url, source, source_url, created_at, updated_at)
     VALUES ('newpad_fun', 'public_mint', '公售铸造开启', ?, ?, '即将开启', 'upcoming', 'https://newpad.fun/mint', 'official_tweet', 'https://x.com/newpad_fun/status/1', ?, ?)`,
  ).run(futureIso, new Date(nowMs + 86_400_000).toISOString(), nowIso, nowIso);

  const syncRes = await syncProjectCampaignsFromMilestonesAsync(intelDb, { nowMs });
  assert.ok(syncRes.campaigns_synced >= 1);

  // Insert an expired campaign still marked 'live' in DB, verify read path hides it WITHOUT mutating DB!
  upsertProjectCampaign(intelDb, {
    id: 'cmp_expired_test', projectHandle: 'newpad_fun', campaignKind: 'nft', titleZh: '过期轮次',
    status: 'live', startsAt: new Date(nowMs - 7_200_000).toISOString(), endsAt: pastIso,
    entryUrl: 'https://newpad.fun/old', eligibilityZh: '公开参与', nowMs,
  });
  const visible = listProjectCampaigns(intelDb, { projectHandle: 'newpad_fun', nowMs });
  assert.ok(!visible.some((c) => c.id === 'cmp_expired_test'), 'read query must filter out expired campaign');
  const rawStatusBeforeWorker = intelDb.prepare(`SELECT status FROM project_campaigns WHERE id = 'cmp_expired_test'`).get() as { status: string };
  assert.equal(rawStatusBeforeWorker.status, 'live', 'listProjectCampaigns must NOT mutate DB');

  const maps = loadActiveCampaignMaps(intelDb, nowMs);
  assert.notEqual(maps.activeCampaignsByHandle.get('newpad_fun')?.id, 'cmp_expired_test');
  const rawStatusAfterLoadMaps = intelDb.prepare(`SELECT status FROM project_campaigns WHERE id = 'cmp_expired_test'`).get() as { status: string };
  assert.equal(rawStatusAfterLoadMaps.status, 'live', 'loadActiveCampaignMaps must NOT mutate DB');

  // Worker sync expires it cleanly
  const sync2 = await syncProjectCampaignsFromMilestonesAsync(intelDb, { nowMs });
  assert.ok(sync2.campaigns_expired >= 1);
  const rawStatusAfterWorker = intelDb.prepare(`SELECT status FROM project_campaigns WHERE id = 'cmp_expired_test'`).get() as { status: string };
  assert.equal(rawStatusAfterWorker.status, 'ended');

  // 3. Strict post_tge vs live_open in v3-timing-ssot
  const timing = resolveProjectTimingAndActionable({
    row: { token_status: 'post_tge', stage: 'live', launch_timing_status: 'live_open' },
    nowMs,
  });
  assert.equal(timing.timing_status, 'post_tge');
  assert.equal(timing.is_live_confirmed, false);
});
