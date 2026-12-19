/**
 * Regression Suite 120 — Foreground AI Completion Gate, Cooldown Unblock,
 * Domain Resonance Hygiene, t.co/Website Anti-Flap, Dossier Tweet-Time Anchoring,
 * Standalone Launchpads Pause & Frontend Clarity SSOT (item:474).
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDualDatabases } from '@reson/db';
import { isSyntheticWebDomainHandle, passesForegroundAiGate } from '@reson/core';
import {
  detectProfileChanges,
  evaluateProjectBioAndUrlDiff,
  isCosmeticBioDiff,
} from '@reson/tools';
import { needsDossierRefresh, refreshProjectDossier } from '@reson/brain-runtime';
import { listProjectsWithFilters, getProjectDetailProjected } from '../apps/server/src/domain/project-presenter.js';
import { evaluateBackgroundAnalystGate } from '../apps/server/src/scheduler/analyst-task-gate.js';
import {
  isDomainBlacklistedForResonance,
  runDomainResonanceHunterOnce,
} from '../apps/server/src/agent-loop/scout-discourse-hunter.js';
import { evaluateV3RiskSignals } from '../apps/server/src/domain/v3-risk-signals.js';
import { createServerApp } from '../apps/server/src/app.ts';
import { groupDiscoverItemsByCaptureTime } from '../apps/web/src/lib/discover-inbox-helpers.js';

const NOW_MS = Date.parse('2026-12-16T07:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

test('120-1: Foreground AI Gate blocks 0-AI stubs & unverified web__* handles from Discover selected/all', () => {
  assert.equal(isSyntheticWebDomainHandle('web__blog_arbitrum_foundation'), true);
  assert.equal(
    passesForegroundAiGate({
      handle: 'kinidentity',
      one_liner_zh: '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。',
    }),
    false,
  );
  assert.equal(
    passesForegroundAiGate({
      handle: 'blockrisetech',
      one_liner_zh: '@blockrisetech 近期被活跃生态信源提及，待进一步核验。',
    }),
    false,
  );
  assert.equal(
    passesForegroundAiGate({
      handle: 'web__blog_arbitrum_foundation',
      one_liner_zh: 'Arbitrum 基金会官方博客',
      entity_kind: '',
    }),
    false,
  );
  assert.equal(
    passesForegroundAiGate({
      handle: 'waifusdotfun',
      one_liner_zh: 'waifus.fun 是由 ETA Labs 团队孵化的独立迷因币创建与交易平台。',
      entity_kind: 'protocol_or_product',
    }),
    true,
  );

  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    dual.intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, one_liner_zh, how_to_play_zh, website_url, first_seen_at, created_at, updated_at)
      VALUES
        ('kinidentity', 'Kin Identity', 'observation', 'B', '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。', '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。', 'https://kinidentity.com', ?, ?, ?),
        ('web__blog_arbitrum_foundation', 'web__blog_arbitrum_foundation', 'observation', 'B', '聪明钱共振不足（当前 0 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。', '', 'https://blog.arbitrum.foundation', ?, ?, ?),
        ('blockrisetech', 'Blockrise', 'observation', 'B', '@blockrisetech 近期被活跃生态信源提及，待进一步核验。', '', 'https://blockrise.io', ?, ?, ?),
        ('realproto', 'RealProto', 'observation', 'B', 'RealProto 是链上流动性协议，当前开启早期测试网积分。', '连接钱包体验测试网', 'https://realproto.xyz', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    const listAll = listProjectsWithFilters(dual.appDb, dual.intelDb, { tab: 'all', limit: 50, nowMs: NOW_MS });
    const handles = listAll.items.map((x) => x.handle);
    assert.deepEqual(handles, ['realproto'], 'Only AI-verified projects may appear in foreground all pool');

    // Inspector threshold_zh must never duplicate 0-AI placeholder copy
    const detailWrap = getProjectDetailProjected(dual.appDb, dual.intelDb, 'kinidentity', { lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.ok(detailWrap && !detailWrap.locked);
    const v3Insp = detailWrap.detail.v3_inspector as { what_play?: { threshold_zh?: string | null } } | undefined;
    assert.equal(v3Insp?.what_play?.threshold_zh, null);
  } finally {
    dual.close();
  }
});

test('120-2: Unanalyzed 0-AI stub with >=2 smart scouts bypasses 7-day cooldown in analyst-task-gate', () => {
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const earlierIso = new Date(NOW_MS - 36 * 3600_000).toISOString();
    const cooldownFutureIso = new Date(NOW_MS + 5 * 86_400_000).toISOString();
    dual.intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, one_liner_zh, cooldown_until, first_seen_at, created_at, updated_at)
      VALUES ('kinidentity', 'Kin Identity', 'observation', 'B', '聪明钱共振不足（当前 1 位，未达 >=2 位门槛），保留第 1 层停放观察（0 AI）。', ?, ?, ?, ?)
    `).run(cooldownFutureIso, earlierIso, earlierIso, earlierIso);
    dual.intelDb.prepare(`
      INSERT INTO agent_tasks (id, task_type, assigned_role, target_handle, status, result_json, finished_at, created_at)
      VALUES ('task_old_b', 'follow_delta_live_discovery', 'analyst', 'kinidentity', 'completed', '{"grade":"B"}', ?, ?)
    `).run(earlierIso, earlierIso);
    dual.intelDb.prepare(`
      INSERT INTO smart_accounts (handle, display_name, tier, status, web3_purity, following_count, created_at, updated_at)
      VALUES ('sample_hunter_a', 'Hunter A', 'S', 'active', 1, 200, ?, ?), ('sample_hunter_b', 'Hunter B', 'S', 'active', 1, 300, ?, ?)
    `).run(earlierIso, earlierIso, earlierIso, earlierIso);
    dual.intelDb.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, first_seen_at, last_seen_at)
      VALUES ('sample_hunter_a', 'kinidentity', 'live_delta', ?, ?), ('sample_hunter_b', 'kinidentity', 'live_delta', ?, ?)
    `).run(earlierIso, earlierIso, NOW_ISO, NOW_ISO);

    const decision = evaluateBackgroundAnalystGate(dual.intelDb, {
      targetHandle: 'kinidentity',
      taskType: 'follow_delta_parked_wakeup',
      nowMs: NOW_MS,
      enforceInTest: true,
    });
    assert.equal(decision.allow, true, `0-AI stub must bypass 7d cooldown, got ${decision.reason}`);
    assert.equal(decision.resonanceCount, 2);
  } finally {
    dual.close();
  }
});

test('120-3: Domain resonance blocks blog.*/docs.* and major chain foundation domains', async () => {
  assert.equal(isDomainBlacklistedForResonance('blog.arbitrum.foundation'), true);
  assert.equal(isDomainBlacklistedForResonance('docs.someproto.xyz'), true);
  assert.equal(isDomainBlacklistedForResonance('arbitrum.foundation'), true);
  assert.equal(isDomainBlacklistedForResonance('freshlaunchpad.xyz'), false);

  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    dual.intelDb.prepare(`
      INSERT INTO smart_accounts (handle, display_name, tier, status, web3_purity, created_at, updated_at)
      VALUES ('s1', 'S1', 'S', 'active', 1, ?, ?), ('s2', 'S2', 'S', 'active', 1, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);
    dual.intelDb.prepare(`
      INSERT INTO scout_mentions (dedup_key, scout_handle, target_handle, mentioned_domain, tweet_id, tweet_url, tweet_text, posted_at, captured_at)
      VALUES
        ('dm_1', 's1', '', 'blog.arbitrum.foundation', 'tw1', 'https://x.com/s1/status/1', 'Read blog.arbitrum.foundation', ?, ?),
        ('dm_2', 's2', '', 'blog.arbitrum.foundation', 'tw2', 'https://x.com/s2/status/2', 'Check blog.arbitrum.foundation', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    const res = await runDomainResonanceHunterOnce({
      intelDb: dual.intelDb,
      nowMs: NOW_MS,
      enableWebsiteProbe: false,
    });
    assert.equal(res.domainsQualified, 0);
    assert.equal(res.syntheticHandlesCreated.length, 0);
  } finally {
    dual.close();
  }
});

test('120-4: t.co short-link / whitespace bio flip-flop is ignored everywhere (diff, dossier trigger, risk card) & recent_updates dedups by tweet ID', async () => {
  const bioShort = 'Mint a scoop. Melt it up 🍦  The first NFT x MEME Launchpad on X Layer.\napp: https://t.co/SVdlRxtE6z';
  const bioFull = 'Mint a scoop. Melt it up 🍦 The first NFT x MEME Launchpad on X Layer. app: https://meltup.io';
  assert.equal(isCosmeticBioDiff(bioShort, bioFull), true);
  assert.equal(isCosmeticBioDiff(bioFull, 'Completely new bio launched on Base'), false);

  const bioDiffRes = evaluateProjectBioAndUrlDiff(bioShort, bioFull, 'https://meltup.io', 'https://www.meltup.io/');
  assert.equal(bioDiffRes.changed, false);

  const profDiffRes = detectProfileChanges({
    handle: 'meltup_io',
    prevProfile: { handle: 'meltup_io', bio: bioShort, website: 'https://meltup.io' },
    newProfile: { handle: 'meltup_io', bio: bioFull, website: 'https://www.meltup.io/' },
  });
  assert.equal(profDiffRes.changes.length, 0);

  const risk = evaluateV3RiskSignals(
    { handle: 'meltup_io', website_url: 'https://meltup.io', rename_history_json: '[]' } as never,
    {
      nowMs: NOW_MS,
      profileChanges: [
        { field_name: 'bio', old_val: bioShort, new_val: bioFull, detected_at: NOW_ISO, is_strong: 1 },
        { field_name: 'website', old_val: '（无）', new_val: 'https://www.meltup.io', detected_at: NOW_ISO, is_strong: 1 },
      ],
    },
  );
  assert.equal(risk.twitter_change.changed, false, 'Cosmetic t.co / redundant website changes must not trigger twitter_change warning');

  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const oldTweetIso = '2026-12-08T14:01:00.000Z';
    const lastResIso = '2026-12-15T10:00:00.000Z';
    dual.intelDb.prepare(`
      INSERT INTO projects (handle, display_name, pool_tier, grade, website_url, one_liner_zh, last_researched_at, first_seen_at, created_at, updated_at)
      VALUES ('meltup_io', 'Meltup', 'featured', 'A', 'https://meltup.io', 'Meltup 是 X Layer 上的发射台。', ?, ?, ?, ?)
    `).run(lastResIso, oldTweetIso, oldTweetIso, lastResIso);
    dual.intelDb.prepare(`
      INSERT INTO tracked_tweet_artifacts (tweet_id, project_handle, author_handle, kind, text_excerpt, extracted_cas_json, extracted_urls_json, captured_at, last_checked_at, status)
      VALUES ('2130754129987613143', 'meltup_io', 'meltup_io', 'announcement', 'BONE NFT staking is live', '[]', '[]', ?, ?, 'alive')
    `).run(oldTweetIso, oldTweetIso);
    dual.intelDb.prepare(`
      INSERT INTO profile_changes (project_handle, field_name, old_val, new_val, is_strong, detected_at)
      VALUES
        ('meltup_io', 'bio', ?, ?, 1, ?),
        ('meltup_io', 'website', '（无）', 'https://www.meltup.io', 1, ?)
    `).run(bioShort, bioFull, NOW_ISO, NOW_ISO);

    const need = needsDossierRefresh(dual.intelDb, 'meltup_io', NOW_MS);
    assert.equal(need.needed, false, `Cosmetic t.co/website flip-flop must not re-trigger AI dossier refresh (got ${need.reason})`);

    // Duplicate signal_pool entries pointing to the exact same tweet ID collapse to 1 in detail API
    dual.intelDb.prepare(`
      INSERT INTO signal_pool (id, dedup_key, project_handle, source_type, source_url, author_handle, certainty, pool_status, title_zh, summary_zh, raw_text, event_occurred_at, created_at, updated_at)
      VALUES
        ('sig_dup_1', 'dossier_refresh:meltup_io:a1', 'meltup_io', 'official_tweet', 'https://x.com/Meltup_io/status/2130754129987613143', 'meltup_io', 'confirmed_actionable', 'held_in_pool', '持续运营', '版本一摘要内容不同', 'v1', '2026-12-16T05:00:00.000Z', ?, ?),
        ('sig_dup_2', 'dossier_refresh:meltup_io:a2', 'meltup_io', 'official_tweet', 'https://x.com/Meltup_io/status/2130754129987613143', 'meltup_io', 'confirmed_actionable', 'held_in_pool', '质押开放', '版本二完全不同的摘要文本', 'v2', '2026-12-16T04:00:00.000Z', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);
    const detailWrap = getProjectDetailProjected(dual.appDb, dual.intelDb, 'meltup_io', { lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.ok(detailWrap && !detailWrap.locked);
    const camp = detailWrap.detail.campaign as { recent_updates?: unknown[] } | undefined;
    assert.equal(camp?.recent_updates?.length, 1, 'Same tweet ID updates must deduplicate to 1');

    // Deterministic refreshProjectDossier works cleanly without throwing
    const refRes = await refreshProjectDossier({ intelDb: dual.intelDb, nowFn: () => NOW_MS, useLlm: false }, 'meltup_io');
    assert.equal(refRes.refreshed, true);
  } finally {
    dual.close();
  }
});

test('120-5: Standalone launchpad patrol jobs are paused by default & frontend group time aligns with first_observed_at', async () => {
  const app = createServerApp({
    role: 'worker',
    appDbPath: ':memory:',
    intelDbPath: ':memory:',
    autoStartBackground: false,
    env: { NODE_ENV: 'test', RESON_ROLE: 'worker' },
  });
  try {
    const jobs = app.scheduler.getHealth().jobs;
    const byName = new Map(jobs.map((j) => [j.name, j]));
    assert.equal(byName.get('launchpad_official_x_patrol')?.enabled, false, 'launchpad_official_x_patrol must be paused by default');
    assert.equal(byName.get('launchpad_head_probe_patrol')?.enabled, false, 'launchpad_head_probe_patrol must be paused by default');
  } finally {
    await app.close();
  }

  // Capture time grouping uses `first_observed_at || first_discovered_at` consistently with row badge
  const groups = groupDiscoverItemsByCaptureTime(
    [
      { first_discovered_at: '2026-11-20T00:00:00.000Z', first_observed_at: '2026-12-16T06:00:00.000Z' },
      { first_discovered_at: '2026-11-20T00:00:00.000Z', first_observed_at: '2026-11-20T00:00:00.000Z' },
    ],
    NOW_MS,
    'zh',
  );
  assert.equal(groups[0]?.key, 'today');
  assert.equal(groups[0]?.count, 1);
  assert.equal(groups[1]?.key, 'earlier');
  assert.equal(groups[1]?.count, 1);

  // Smart money badge hides redundant count next to StackedCircleAvatars
  const headerSrc = fs.readFileSync(path.resolve('apps/web/src/components/InspectorCompactHeader.tsx'), 'utf8');
  assert.ok(headerSrc.includes('showCount={false}'), 'InspectorCompactHeader must pass showCount={false} to avoid "3 3位聪明钱关注"');
});
