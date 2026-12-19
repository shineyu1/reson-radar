import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  evaluateV3AlertTransition,
  isDowngradeVerdictTransition,
  isSoftDiscontinuedOrNoRetailOpportunity,
} from '@reson/core';
import { openDualDatabases, UserProjectStateRepository } from '@reson/db';
import {
  isNonRealPlaceholderChain,
  listChainOpportunities,
} from '../apps/server/src/agent-loop/chain-opportunity-scoring.js';
import {
  DEFAULT_CT_LOG_PATTERNS,
  resetCtLogRadarStateForTest,
  runCtLogLaunchpadRadarOnce,
} from '../apps/server/src/agent-loop/ct-log-launchpad-radar.js';
import { enqueueDeliveryEvent } from '../apps/server/src/delivery/outbox.js';
import { listProjectCampaigns, upsertProjectCampaign } from '../apps/server/src/domain/project-campaigns.js';
import { getProjectDetailProjected } from '../apps/server/src/domain/project-detail-presenter.js';
import {
  evaluateProjectInboxState,
  loadBatchProjectCatalystContext,
  loadSingleProjectCatalystMs,
} from '../apps/server/src/domain/project-inbox-policy.js';
import {
  loadBatchProjectMaterialUpdateContext,
  resolveProjectMaterialUpdate,
} from '../apps/server/src/domain/project-material-update.js';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import {
  buildProjectTrackingTelemetry,
  enrichTrackingItemsWithSparklines,
} from '../apps/server/src/domain/tracking-telemetry-service.js';
import { isV3SelectedRow } from '../apps/server/src/domain/v3-discover-assembly.js';
import {
  buildFourLineTrackedAlertSummaryZh,
  deriveV3ParticipationProfile,
} from '../apps/server/src/domain/v3-participation-profile.js';
import {
  normalizeUtcToBeijingCopy,
  resolveEarliestValidIso,
  resolveProjectTimingAndActionable,
} from '../apps/server/src/domain/v3-timing-ssot.js';
import { loadProjectBioDiffs } from '../apps/server/src/domain/wave21-discover-extras.js';
import {
  applyV3ToggleIncludeUnknownAccess,
  applyV3TogglePublicAccess,
  applyV3ToggleSelectedOnly,
  createInitialV3DiscoverState,
  toV3DiscoverQuery,
} from '../apps/web/src/lib/v3-discover-state.js';
import { buildDiscoverCacheKey } from '../apps/web/src/lib/v3-discover-query.js';

const NOW_MS = Date.parse('2026-12-16T12:00:00.000Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

function seedProject(intelDb: ReturnType<typeof openDualDatabases>['intelDb'], p: Record<string, unknown>) {
  const handle = String(p.handle);
  intelDb.prepare(`
    INSERT INTO projects (
      handle, display_name, pool_tier, grade, chain_slug, chain_label, sector_narrative,
      one_liner_zh, how_to_play_zh, website_url, stage, token_status, launch_timing_status,
      is_independent_launchpad, first_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    handle,
    String(p.display_name || handle),
    String(p.pool_tier || 'featured'),
    String(p.grade || 'A'),
    String(p.chain_slug || 'base'),
    String(p.chain_label || 'Base'),
    String(p.sector_narrative || 'DeFi'),
    String(p.one_liner_zh || '测试项目简介'),
    String(p.how_to_play_zh || ''),
    String(p.website_url || `https://${handle}.xyz`),
    String(p.stage || 'early'),
    String(p.token_status || 'pre_tge'),
    p.launch_timing_status ? String(p.launch_timing_status) : null,
    Number(p.is_independent_launchpad || 0),
    String(p.first_seen_at || '2026-11-25T10:00:00.000Z'),
    String(p.created_at || p.first_seen_at || '2026-11-25T10:00:00.000Z'),
    String(p.updated_at || NOW_ISO),
  );
}

test('121-1: First-observed time SSOT uses MIN (never inverted by newer discovery_audit_records)', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const earliestIso = '2026-11-24T08:00:00.000Z';
    const newerAuditIso = '2026-12-14T10:00:00.000Z';
    assert.equal(resolveEarliestValidIso(NOW_MS, newerAuditIso, earliestIso), earliestIso);

    seedProject(dbs.intelDb, { handle: 'madang_old', display_name: 'madang', first_seen_at: earliestIso });
    dbs.intelDb.prepare(`
      INSERT INTO discovery_audit_records (project_handle, hunter_handle, first_observed_at, created_at, updated_at)
      VALUES ('madang_old', 'scout_a', ?, ?, ?)
    `).run(newerAuditIso, newerAuditIso, newerAuditIso);

    const list = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'all', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    const row = list.items.find((x: Record<string, unknown>) => x.handle === 'madang_old') as Record<string, unknown>;
    assert.equal(row?.first_observed_at, earliestIso);

    const detail = getProjectDetailProjected(dbs.appDb, dbs.intelDb, 'madang_old', { lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.ok(detail && !detail.locked);
    assert.equal((detail.detail.v3_inspector as Record<string, any>).who_first_found.first_observed_at, earliestIso);
  } finally {
    dbs.close();
  }
});

test('121-2: Waitlist, Sepolia testnet, sticker/video contests NEVER show green live_open', () => {
  const cases = [
    { one_liner_zh: '官网邮箱等待名单开放 · 当前在 GIWA Sepolia 测试网运行', campaignTitle: '官网邮箱等待名单开放' },
    { one_liner_zh: '主网阿尔法候补名单申请中', campaignTitle: 'Alpha Waitlist' },
    { one_liner_zh: '社区通过贴纸创作挑战分发白名单', campaignTitle: '贴纸创作挑战' },
    { one_liner_zh: '创作者视频挑战活动进行中', campaignTitle: '视频挑战结果公布 (2026-12-22 (UTC))' },
  ];
  for (const c of cases) {
    const res = resolveProjectTimingAndActionable({
      row: { launch_timing_status: 'live_open', token_status: 'pre_tge', stage: 'testnet_live', one_liner_zh: c.one_liner_zh } as never,
      activeCampaign: {
        id: 'c1', project_handle: 'x', campaign_kind: 'whitelist', title_zh: c.campaignTitle, status: 'live',
        starts_at: '2026-12-10T00:00:00.000Z', ends_at: '2026-12-25T00:00:00.000Z',
        time_display_zh: '进行中', quota_text_zh: '名额未知', entry_url: '', eligibility_zh: '',
        settlement_rule_zh: '', has_funding_badge: 0, original_source_url: '', source_type: 'x',
        featured_eligible: 1, calendar_eligible: 1, event_occurred_at: null, ingested_at: NOW_ISO, created_at: NOW_ISO, updated_at: NOW_ISO,
      },
      nowMs: NOW_MS,
    });
    assert.notEqual(res.timing_status, 'live_open', `Case must not be live_open: ${c.one_liner_zh}`);
    assert.equal(res.is_live_confirmed, false);
  }
  assert.doesNotMatch(normalizeUtcToBeijingCopy('视频挑战结果公布 (2026-12-22 (UTC))'), /\bUTC\b/);
});

test('121-3: Grade downgrade (A->B) NEVER triggers golden material update or Inbox resurface', () => {
  assert.equal(isDowngradeVerdictTransition({ transitionType: 'verdict_change', fromValue: 'A', toValue: 'B', reasonZh: '评级变更：A → B' }), true);
  assert.equal(isDowngradeVerdictTransition({ transitionType: 'verdict_change', fromValue: 'B', toValue: 'A', reasonZh: '评级跃升：B → A' }), false);

  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedProject(dbs.intelDb, { handle: 'feedthefire', display_name: 'FeedTheFire', grade: 'B' });
    dbs.intelDb.prepare(`
      INSERT INTO project_state_transitions (project_handle, transition_type, from_value, to_value, reason_zh, actor, created_at)
      VALUES ('feedthefire', 'verdict_change', 'A', 'B', '评级变更：A → B', 'analyst', ?)
    `).run(new Date(NOW_MS - 3_600_000).toISOString());

    const matCtx = loadBatchProjectMaterialUpdateContext(dbs.intelDb, NOW_MS, ['feedthefire']);
    const mat = resolveProjectMaterialUpdate({ handle: 'feedthefire', last_material_update_at: NOW_ISO, material_update_reason_zh: '评级变更：A → B' }, matCtx, NOW_MS);
    assert.equal(mat.last_material_update_at, null);

    const catCtx = loadBatchProjectCatalystContext(dbs.intelDb, NOW_MS, ['feedthefire']);
    assert.equal(catCtx.majorTransitionAtMap.has('feedthefire'), false);
    assert.equal(loadSingleProjectCatalystMs(dbs.intelDb, { handle: 'feedthefire' }, NOW_MS), 0);

    const seenState = {
      userId: 'u1', projectHandle: 'feedthefire', workState: 'watching',
      lastSeenAt: new Date(NOW_MS - 7_200_000).toISOString(), lastViewedAt: new Date(NOW_MS - 7_200_000).toISOString(),
      mutedAt: '', isRead: true, updatedAt: new Date(NOW_MS - 7_200_000).toISOString(),
    } as never;
    const inbox = evaluateProjectInboxState(seenState, 0, mat, NOW_MS);
    assert.equal(inbox.user_inbox_status, 'seen');
    assert.equal(inbox.has_material_update, false);
  } finally {
    dbs.close();
  }
});

test('121-4: Tracking last_checked_at uses MAX(last_x_polled_at, snapshots) & cosmetic bio diffs are filtered', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const oldSnapIso = new Date(NOW_MS - 26 * 3_600_000).toISOString();
    const freshPollIso = new Date(NOW_MS - 90_000).toISOString();
    seedProject(dbs.intelDb, { handle: 'mossai_official', display_name: 'Moss AI', pool_tier: 'tracked', updated_at: oldSnapIso });
    try {
      dbs.intelDb.prepare(`UPDATE projects SET last_x_polled_at = ? WHERE handle = 'mossai_official'`).run(freshPollIso);
    } catch { /* ignore if column absent in older fixture */ }
    dbs.intelDb.prepare(`INSERT INTO follower_snapshots (project_handle, followers, captured_at) VALUES ('mossai_official', 1200, ?)`).run(oldSnapIso);
    dbs.intelDb.prepare(`
      INSERT INTO project_bio_diffs (project_handle, field_name, old_value, new_value, summary_zh, detected_at)
      VALUES ('mossai_official', 'bio', 'Build AI agents https://t.co/abc123', 'Build AI agents https://t.co/xyz789', '简介更新', ?)
    `).run(freshPollIso);

    const row = dbs.intelDb.prepare(`SELECT * FROM projects WHERE handle = 'mossai_official'`).get() as any;
    row.last_x_polled_at = freshPollIso;
    const tel = buildProjectTrackingTelemetry(dbs.intelDb, row, NOW_MS);
    assert.equal(tel.last_checked_at, freshPollIso);
    assert.equal(loadProjectBioDiffs(dbs.intelDb, 'mossai_official', 10).length, 0);

    const enriched = enrichTrackingItemsWithSparklines(dbs.intelDb, [{ handle: 'mossai_official', followers: 1200 }], NOW_MS);
    assert.equal(enriched[0]?.last_checked_at, freshPollIso);
  } finally {
    dbs.close();
  }
});

test('121-5: CT Log radar prioritizes *pad.fun (no broad %.fun), records 5xx without aborting, captures splinepad.fun', async () => {
  resetCtLogRadarStateForTest();
  assert.ok(!DEFAULT_CT_LOG_PATTERNS.includes('%.fun'), 'Must not lead with broad wildcard %.fun');
  assert.equal(DEFAULT_CT_LOG_PATTERNS[0], '%pad.fun');

  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const recentTs = new Date(NOW_MS - 2 * 3_600_000).toISOString();
    const run = await runCtLogLaunchpadRadarOnce({
      intelDb: dbs.intelDb,
      nowFn: () => NOW_MS,
      patterns: ['%bad502.fun', '%pad.fun'],
      watchlist: [],
      fetchFn: async (input) => {
        const u = String(input);
        if (u.includes('bad502')) return new Response('Bad Gateway', { status: 502 });
        if (u.startsWith('https://crt.sh/')) {
          return new Response(JSON.stringify([{ common_name: 'splinepad.fun', name_value: 'splinepad.fun', entry_timestamp: recentTs }]), {
            status: 200, headers: { 'Content-Type': 'application/json' },
          });
        }
        return new Response('<html><head><title>Spline</title></head><body>Programmable liquidity for token launches. Engineer a custom bonding curve and deploy a token <a href="https://x.com/splinepad">X</a></body></html>', { status: 200 });
      },
    });
    assert.ok(run.errors.some((e) => e.includes('crt:502')), 'Must record 5xx error instead of silent empty run');
    assert.ok(run.discoveredProjects.includes('splinepad'), 'Must continue to %pad.fun and capture splinepad.fun');
  } finally {
    dbs.close();
    resetCtLogRadarStateForTest();
  }
});

test('121-6: Soft discontinued exit, Chain Radar testnet/zero-activity guard & Calendar stale/UTC hygiene', () => {
  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    assert.equal(isSoftDiscontinuedOrNoRetailOpportunity({ one_liner_zh: '纯交易前端工具，无发币或散户打新空投' }), true);
    assert.equal(isSoftDiscontinuedOrNoRetailOpportunity({ one_liner_zh: 'Luna 已官宣停服' }), true);
    assert.equal(isNonRealPlaceholderChain('Ethereum (Hoodi 测试网)'), true);
    assert.equal(isNonRealPlaceholderChain('sepolia'), true);

    seedProject(dbs.intelDb, { handle: 'hyperlink_tool', one_liner_zh: '纯交易前端工具，无发币或散户打新空投' });
    seedProject(dbs.intelDb, { handle: 'luna_dead', chain_slug: 'base', sector_narrative: 'Meme Launchpad', one_liner_zh: '已官宣停服的旧发射台', first_seen_at: NOW_ISO });
    seedProject(dbs.intelDb, { handle: 'good_pad', chain_slug: 'base', sector_narrative: 'Meme Launchpad', is_independent_launchpad: 1, one_liner_zh: '新发射台公开可参与，一键发币', launch_timing_status: 'live_open', first_seen_at: NOW_ISO });

    // Default selected & all hide soft-discontinued, while DB row stays intact and explicit q search finds it
    const sel = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'selected', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.equal(sel.items.some((x: Record<string, unknown>) => x.handle === 'hyperlink_tool'), false);
    assert.equal(sel.items.some((x: Record<string, unknown>) => x.handle === 'luna_dead'), false);
    const searched = listProjectsWithFilters(dbs.appDb, dbs.intelDb, { tab: 'all', q: 'hyperlink_tool', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
    assert.equal(searched.items.some((x: Record<string, unknown>) => x.handle === 'hyperlink_tool'), true);

    // Chain radar excludes luna_dead and refuses to mark Base hot with only 1 project & 0 TVL surge
    const chains = listChainOpportunities(dbs.intelDb, { nowMs: NOW_MS });
    const baseChain = chains.find((c) => c.slug === 'base');
    if (baseChain) {
      assert.equal(baseChain.recent_launchpads_7d.some((p) => p.handle === 'luna_dead'), false);
      assert.equal(baseChain.is_heating, false);
    }

    // Calendar campaigns filter stale 2025 undated rows and scrub UTC
    upsertProjectCampaign(dbs.intelDb, {
      id: 'cmp_stale_2025', projectHandle: 'good_pad', campaignKind: 'other', titleZh: '2025 陈年活动',
      status: 'live', startsAt: '2025-08-01T00:00:00.000Z', endsAt: null, timeDisplayZh: '2025-08-01 00:00 UTC',
      entryUrl: 'https://goodpad.fun/old', originalSourceUrl: 'https://x.com/good_pad/status/1',
      eligibilityZh: '公开可参与', nowMs: NOW_MS,
    });
    upsertProjectCampaign(dbs.intelDb, {
      id: 'cmp_fresh_future', projectHandle: 'good_pad', campaignKind: 'nft', titleZh: '明日开放打新',
      status: 'upcoming', startsAt: '2026-12-17T12:00:00.000Z', endsAt: '2026-12-20T12:00:00.000Z',
      timeDisplayZh: '2026-12-17 12:00 UTC', entryUrl: 'https://goodpad.fun/mint',
      originalSourceUrl: 'https://x.com/good_pad/status/2', eligibilityZh: '公开可参与', nowMs: NOW_MS,
    });
    const cals = listProjectCampaigns(dbs.intelDb, { calendarOnly: true, nowMs: NOW_MS });
    assert.equal(cals.some((c) => c.id === 'cmp_stale_2025'), false);
    const fresh = cals.find((c) => c.id === 'cmp_fresh_future');
    assert.ok(fresh);
    assert.doesNotMatch(fresh.time_display_zh, /\bUTC\b/);
  } finally {
    dbs.close();
  }
});

test('121-7: Participation 3-Piece anti-hallucination, 4-line Feishu card, expired backfill guard & FE state slimming', () => {
  const unknownProf = deriveV3ParticipationProfile({
    row: { handle: 'mystery_proj', one_liner_zh: '新公链上的神秘协议', website_url: '' } as never,
    timingStatus: 'launch_time_unknown',
    isLaunchpad: false,
    nowMs: NOW_MS,
  });
  assert.equal(unknownProf.access_status, 'unknown');
  assert.equal(unknownProf.access_label_zh, '未公布');
  assert.equal(unknownProf.effort_level, 'unknown');
  assert.equal(unknownProf.hard_limits_zh, '未公布');

  const kycProf = deriveV3ParticipationProfile({
    row: { handle: 'open_pad', one_liner_zh: '主网已正式上线，公开可参与一键发币，需 KYC 且地区限制', website_url: 'https://open.fun' } as never,
    timingStatus: 'live_open',
    isLaunchpad: true,
    nowMs: NOW_MS,
  });
  assert.equal(kycProf.access_status, 'public_open');
  assert.equal(kycProf.effort_level, 'instant');
  assert.match(kycProf.hard_limits_zh, /需 KYC/);
  assert.match(kycProf.hard_limits_zh, /地区限制/);
  assert.equal(kycProf.opportunity_focus_tag, 'new_launchpad_open');

  const snapshotProf = deriveV3ParticipationProfile({
    row: {
      handle: 'qbitdotorg',
      one_liner_zh: 'Satflow 交易者的 100 万 QBT 申领窗口仍在开放',
      how_to_play_zh: '用 2025-01-01 至 2026-10-26 期间在 Satflow 交易过的比特币钱包连接领取',
      website_url: 'https://qbit.org',
    } as never,
    timingStatus: 'live_open',
    isLaunchpad: false,
    nowMs: NOW_MS,
  });
  assert.equal(snapshotProf.access_status, 'gated');
  assert.match(snapshotProf.hard_limits_zh, /历史快照\/资格要求/);

  // Pre-TGE boundary: post_tge auto-archives out of Selected unless active featured campaign exists
  const postTgeRow = {
    handle: 'done_tge', pool_tier: 'featured', grade: 'A', v3_featured_status: 'featured',
    token_status: 'post_tge', one_liner_zh: '已完成发币的主网代币协议，后续推出新机会', entity_kind: 'protocol_or_product',
    ai_last_analyzed_at: NOW_ISO, ai_model: 'gemini-2.5-flash', ai_score: 76, score_reason_zh: 'AI 深度分析已完成',
  } as never;
  const postTgeProf = deriveV3ParticipationProfile({
    row: postTgeRow,
    timingStatus: 'post_tge',
    isLaunchpad: false,
    nowMs: NOW_MS,
  });
  assert.equal(postTgeProf.opportunity_focus_tag, 'post_tge_archive');
  assert.equal(isV3SelectedRow(postTgeRow, null), false);
  assert.equal(isV3SelectedRow(postTgeRow, { featured_eligible: 1 } as never), true);

  const card4 = buildFourLineTrackedAlertSummaryZh({
    displayName: 'OpenPad', handle: 'open_pad', chainLabel: 'Base', statusLabelZh: '已确认开放',
    changeSummaryZh: '新发射台已正式开放', profile: kycProf, entryUrl: 'https://open.fun',
  });
  assert.equal(card4.split('\n').length, 4);
  assert.match(card4, /③ 参与：公开可参与/);

  // Expired backfill alert NEVER emits outbound push
  const expiredDec = evaluateV3AlertTransition({
    projectHandle: 'open_pad', eventDedupKey: 'exp1', action: 'announce', titleZh: '过期回补',
    source: 'x', isTracked: true, isMuted: false, isBackfill: true,
    announcedAt: '2026-12-10T00:00:00.000Z', nowMs: NOW_MS,
  });
  assert.equal(expiredDec.alertsToCreate.length, 0);

  const dbs = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const blocked = enqueueDeliveryEvent(dbs.appDb, {
      dedupKey: 'exp_outbox_1', eventType: 'milestone_alarm', projectHandle: 'open_pad',
      titleZh: 't', titleEn: 't', summaryZh: 's', summaryEn: 's',
      endsAt: '2026-12-15T00:00:00.000Z', nowMs: NOW_MS,
    });
    assert.equal(blocked.enqueued, 0);
    assert.equal(blocked.suppressed, true);
  } finally {
    dbs.close();
  }

  // Frontend state & slimmed navigation checks
  let st = createInitialV3DiscoverState();
  st = applyV3ToggleSelectedOnly(st);
  assert.equal(st.scope, 'all');
  st = applyV3TogglePublicAccess(st);
  assert.equal(st.publicAccessOnly, true);
  st = applyV3ToggleIncludeUnknownAccess(st);
  const qs = buildDiscoverCacheKey(toV3DiscoverQuery(st), 'zh');
  assert.match(qs, /access=public_open/);
  assert.match(qs, /include_unknown=1/);

  const sidebarSrc = fs.readFileSync(path.resolve('apps/web/src/components/SidebarNav.tsx'), 'utf8');
  assert.ok(!sidebarSrc.includes("id: 'radar'"));
  assert.ok(!sidebarSrc.includes("id: 'warroom'"));
  const inboxSrc = fs.readFileSync(path.resolve('apps/web/src/components/InboxModeSegmented.tsx'), 'utf8');
  assert.ok(inboxSrc.includes("labelZh: '不限'"));
  // Stage filter & project stage pills are intentionally hidden from UI until accuracy is proven
  const filterBarSrc = fs.readFileSync(path.resolve('apps/web/src/components/DiscoverFilterBar.tsx'), 'utf8');
  assert.ok(!filterBarSrc.includes('filter-stage-btn'));
  const rowSrc = fs.readFileSync(path.resolve('apps/web/src/components/ProjectRow.tsx'), 'utf8');
  assert.ok(!rowSrc.includes('row-timing-pill') && !rowSrc.includes('开盘未知'));
  // Inspector uses unified scroll body + sticky feed tab bar + min-h-full to prevent short-tab scroll clamping jump
  const inspSrc = fs.readFileSync(path.resolve('apps/web/src/components/ProjectInspector.tsx'), 'utf8');
  const feedSrc = fs.readFileSync(path.resolve('apps/web/src/components/InspectorUnifiedFeed.tsx'), 'utf8');
  assert.ok(inspSrc.includes('inspector-scroll-body') && inspSrc.includes('[overflow-anchor:none]'));
  assert.ok(feedSrc.includes('sticky top-0') && feedSrc.includes('min-h-full') && feedSrc.includes('handleSelectTab'));
});
