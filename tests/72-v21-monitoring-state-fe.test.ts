import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initAppSchema, initIntelSchema, openSqliteDb } from '@reson/db';
import { getProjectDetailProjected, listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import { adaptDiscoverResponse, adaptProjectDetail, adaptProjectSummary } from '../apps/web/src/lib/api-adapters.js';
import { resolveInspectorEmptyFeedGuide } from '../apps/web/src/lib/inspector-feed-helpers.js';
import {
  isProjectTrulyInactive,
  resolveInspectorActivityStatus,
  resolveMonitoringStatePresentation,
} from '../apps/web/src/lib/inspector-overview-helpers.js';
import type { ProjectMonitoringState, ProjectSummary } from '../apps/web/src/types/api.js';

const NOW_MS = Date.parse('2026-12-09T10:00:00Z');
const NOW_ISO = new Date(NOW_MS).toISOString();

const pickZh = (zh: string, _en: string) => zh;
const pickEn = (_zh: string, en: string) => en;

function makeBaseItem(overrides: Partial<ProjectSummary> = {}): ProjectSummary {
  return {
    id: 'proj_test',
    handle: 'testproto',
    display_name: 'TestProto',
    pool_tier: 'observation',
    opportunity_kind: 'new_project',
    grade: 'B',
    signal_score: 68,
    one_liner_zh: '早期链上测试协议',
    locked: false,
    ...overrides,
  };
}

function makeMonitoringState(
  overrides: Partial<ProjectMonitoringState> = {},
): ProjectMonitoringState {
  return {
    mode: 'observation_tiered',
    poll_cadence_days: 3,
    is_truly_inactive: false,
    empty_feed_reason: 'observation_low_freq_untracked',
    label_zh: '低频观察（3天巡检）',
    label_en: 'Low-Freq Observation (3d cycle)',
    hint_zh: '当前为 B 级低频观察（每 3 天巡检），点「+追踪」立即开启 45 秒实时动态监控',
    hint_en: 'Currently in Grade-B low-frequency observation (every 3d). Click "+Track" to enable 45s realtime monitoring.',
    vitality_signals: {
      tweet_active: false,
      follower_growth_active: true,
      community_active: false,
      last_vitality_at: NOW_ISO,
    },
    ...overrides,
  };
}

test('72-1: SSOT monitoring_state 4-mode mapping never mislabels observation_tiered as red inactive', () => {
  // 1. observation_tiered (3d / 7d / 14d): NEVER red dot, NEVER 近期停更, even if legacy zombie_warning lingers
  for (const days of [3, 7, 14] as const) {
    const ms = makeMonitoringState({
      mode: 'observation_tiered',
      poll_cadence_days: days,
      is_truly_inactive: false,
      label_zh: `低频观察（${days}天巡检）`,
      label_en: `Low-Freq Observation (${days}d cycle)`,
      hint_zh: `当前为 B 级低频观察（每 ${days} 天巡检），点「+追踪」立即开启 45 秒实时动态监控`,
    });
    const item = makeBaseItem({
      pool_tier: 'observation',
      zombie_warning: true, // stale legacy flag must be overridden by monitoring_state
      monitoring_mode: 'observation_tiered',
      monitoring_state: ms,
    });

    assert.equal(isProjectTrulyInactive(item, null), false);
    const status = resolveInspectorActivityStatus(item, null, 'zh', pickZh, NOW_MS);
    assert.equal(status.code, 'watching');
    assert.equal(status.monitoringMode, 'observation_tiered');
    assert.equal(status.isTrulyInactive, false);
    assert.equal(status.label, `低频观察（${days}天巡检）`);
    assert.equal(status.label.includes('停更'), false);
    assert.equal(status.dotCls.includes('248,113,113'), false);
    assert.equal(status.textCls.includes('--rose'), false);
    assert.ok(status.badgeCls?.includes('--amber-soft'));
  }

  // 2. archived_silent: ONLY mode with red dot + 三信号停更归档 + unfreeze subHint
  const archivedItem = makeBaseItem({
    pool_tier: 'archived',
    zombie_warning: true,
    monitoring_mode: 'archived_silent',
    monitoring_state: makeMonitoringState({
      mode: 'archived_silent',
      poll_cadence_days: null,
      is_truly_inactive: true,
      empty_feed_reason: 'archived_silent_paused',
      label_zh: '三信号停更归档',
      label_en: 'Archived (3-Signal Silent)',
      hint_zh: '该标的已连续超 14 天官推/粉丝/圈内全静默而暂停轮询，点「+追踪」可立即解冻并抓取最新动态',
    }),
  });
  assert.equal(isProjectTrulyInactive(archivedItem, null), true);
  const archivedStatus = resolveInspectorActivityStatus(archivedItem, null, 'zh', pickZh, NOW_MS);
  assert.equal(archivedStatus.code, 'inactive');
  assert.equal(archivedStatus.monitoringMode, 'archived_silent');
  assert.equal(archivedStatus.isTrulyInactive, true);
  assert.equal(archivedStatus.label, '三信号停更归档');
  assert.ok(archivedStatus.dotCls.includes('248,113,113'));
  assert.ok(archivedStatus.textCls.includes('--rose'));
  assert.ok(archivedStatus.subHint?.includes('超14天无新推/无增粉/无提及'));
  assert.ok(archivedStatus.subHint?.includes('+追踪'));

  // 3. featured_active: preserves campaign status (open / ended) without false inactive
  const featuredItem = makeBaseItem({
    pool_tier: 'featured',
    grade: 'A',
    monitoring_mode: 'featured_active',
    monitoring_state: makeMonitoringState({
      mode: 'featured_active',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: 'no_recent_tweets',
      label_zh: '高优精选监控中',
      label_en: 'Featured Active Monitoring',
      hint_zh: '处于高优精选池持续监控中，点「+追踪」可升级至 45 秒实时提醒',
    }),
  });
  assert.equal(isProjectTrulyInactive(featuredItem, null), false);
  const featuredPres = resolveMonitoringStatePresentation(featuredItem, null, 'zh', pickZh);
  assert.equal(featuredPres?.mode, 'featured_active');
  assert.equal(featuredPres?.label, '高优精选监控中');
  const featuredStatus = resolveInspectorActivityStatus(featuredItem, null, 'zh', pickZh, NOW_MS);
  assert.equal(featuredStatus.code, 'open');
  assert.equal(featuredStatus.label, '可参与');
  assert.equal(featuredStatus.monitoringMode, 'featured_active');

  // 4. tracked_realtime: 45s realtime tracking presentation & non-inactive status
  const trackedItem = makeBaseItem({
    pool_tier: 'tracked',
    grade: 'S',
    monitoring_mode: 'tracked_realtime',
    monitoring_state: makeMonitoringState({
      mode: 'tracked_realtime',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: 'none',
      label_zh: '实时追踪中（45秒监控）',
      label_en: 'Realtime Tracking (45s)',
      hint_zh: '已开启 45 秒实时监控，官推重要进展将第一时间沉淀与提醒',
    }),
  });
  assert.equal(isProjectTrulyInactive(trackedItem, null), false);
  const trackedPres = resolveMonitoringStatePresentation(trackedItem, null, 'zh', pickZh);
  assert.equal(trackedPres?.mode, 'tracked_realtime');
  assert.equal(trackedPres?.label, '实时追踪中（45秒监控）');
  const trackedStatus = resolveInspectorActivityStatus(trackedItem, null, 'zh', pickZh, NOW_MS);
  assert.equal(trackedStatus.code, 'open');
  assert.equal(trackedStatus.monitoringMode, 'tracked_realtime');
});

test('72-2: Legacy payloads without monitoring_state gracefully fall back to zombie_warning / pool_tier / activity_status', () => {
  const legacyZombie = makeBaseItem({ pool_tier: 'featured', zombie_warning: true });
  assert.equal(isProjectTrulyInactive(legacyZombie, null), true);
  const stZombie = resolveInspectorActivityStatus(legacyZombie, null, 'zh', pickZh, NOW_MS);
  assert.equal(stZombie.code, 'inactive');
  assert.equal(stZombie.label, '近期停更');
  assert.ok(stZombie.dotCls.includes('248,113,113'));

  const legacyObs = makeBaseItem({ pool_tier: 'observation', zombie_warning: false });
  assert.equal(isProjectTrulyInactive(legacyObs, null), false);
  const stObs = resolveInspectorActivityStatus(legacyObs, null, 'zh', pickZh, NOW_MS);
  assert.equal(stObs.code, 'watching');
  assert.equal(stObs.label, '观察中');

  const legacyEnded = makeBaseItem({
    pool_tier: 'featured',
    activity_status: {
      status: 'ended',
      label_zh: '已结束',
      label_en: 'Ended',
      reason_zh: '活动已截止',
    },
  });
  const stEnded = resolveInspectorActivityStatus(legacyEnded, null, 'zh', pickZh, NOW_MS);
  assert.equal(stEnded.code, 'ended');
  assert.equal(stEnded.label, '已结束');

  // Legacy empty feed returns null (uses default calm empty text)
  assert.equal(resolveInspectorEmptyFeedGuide(legacyObs, null, 0, 'zh', pickZh), null);
});

test('72-3: Empty feed guidance card triggers for observation_low_freq_untracked & archived_silent_paused and respects tracked state', () => {
  const obsItem = makeBaseItem({
    monitoring_mode: 'observation_tiered',
    monitoring_state: makeMonitoringState({
      mode: 'observation_tiered',
      poll_cadence_days: 7,
      empty_feed_reason: 'observation_low_freq_untracked',
      label_zh: '低频观察（7天巡检）',
      hint_zh: '当前为 B 级低频观察（每 7 天巡检），点「+追踪」立即开启 45 秒实时动态监控',
    }),
  });

  // Non-empty feed -> never show empty guide
  assert.equal(resolveInspectorEmptyFeedGuide(obsItem, null, 2, 'zh', pickZh), null);

  // Empty feed + untracked -> show observation guide with +Track CTA
  const obsGuide = resolveInspectorEmptyFeedGuide(obsItem, null, 0, 'zh', pickZh);
  assert.ok(obsGuide);
  assert.equal(obsGuide.kind, 'observation_low_freq_untracked');
  assert.equal(obsGuide.tone, 'observation');
  assert.equal(obsGuide.badgeLabel, '低频观察（7天巡检）');
  assert.ok(obsGuide.hint.includes('每 7 天巡检'));
  assert.equal(obsGuide.isTracked, false);
  assert.equal(obsGuide.showTrackCta, true);

  // Once user tracks -> hide CTA and show tracked confirmation state
  const obsTrackedItem: ProjectSummary = {
    ...obsItem,
    user_state: { is_tracked: true, is_skipped: false, action_status: 'watching', user_note: '' },
  };
  const obsTrackedGuide = resolveInspectorEmptyFeedGuide(obsTrackedItem, null, 0, 'zh', pickZh);
  assert.ok(obsTrackedGuide);
  assert.equal(obsTrackedGuide.isTracked, true);
  assert.equal(obsTrackedGuide.showTrackCta, false);
  assert.ok(obsTrackedGuide.trackedLabel.includes('已追踪'));

  // Archived silent paused -> show unfreeze guide with +Track CTA
  const archivedItem = makeBaseItem({
    pool_tier: 'archived',
    monitoring_mode: 'archived_silent',
    monitoring_state: makeMonitoringState({
      mode: 'archived_silent',
      poll_cadence_days: null,
      is_truly_inactive: true,
      empty_feed_reason: 'archived_silent_paused',
      label_zh: '三信号停更归档',
      label_en: 'Archived (3-Signal Silent)',
      hint_zh: '该标的已连续超 14 天官推/粉丝/圈内全静默而暂停轮询，点「+追踪」可立即解冻并抓取最新动态',
      hint_en: 'Polling paused after >14d silence. Click "+Track" to unfreeze.',
    }),
  });
  const archGuideZh = resolveInspectorEmptyFeedGuide(archivedItem, null, 0, 'zh', pickZh);
  assert.ok(archGuideZh);
  assert.equal(archGuideZh.kind, 'archived_silent_paused');
  assert.equal(archGuideZh.tone, 'archived');
  assert.ok(archGuideZh.hint.includes('暂停轮询'));
  assert.equal(archGuideZh.showTrackCta, true);

  const archGuideEn = resolveInspectorEmptyFeedGuide(archivedItem, null, 0, 'en', pickEn);
  assert.ok(archGuideEn);
  assert.equal(archGuideEn.badgeLabel, 'Archived (3-Signal Silent)');
  assert.ok(archGuideEn.hint.includes('unfreeze'));

  // no_recent_tweets / none -> return null (normal empty text)
  const featuredEmpty = makeBaseItem({
    pool_tier: 'featured',
    monitoring_mode: 'featured_active',
    monitoring_state: makeMonitoringState({
      mode: 'featured_active',
      poll_cadence_days: null,
      is_truly_inactive: false,
      empty_feed_reason: 'no_recent_tweets',
    }),
  });
  assert.equal(resolveInspectorEmptyFeedGuide(featuredEmpty, null, 0, 'zh', pickZh), null);
});

test('72-4: End-to-end backend presenter -> frontend adapter -> SSOT helpers wire contract', () => {
  const appDb = openSqliteDb(':memory:');
  const intelDb = openSqliteDb(':memory:');
  initAppSchema(appDb);
  initIntelSchema(intelDb);

  const insertStmt = intelDb.prepare(
    `INSERT INTO projects (
      handle, display_name, pool_tier, grade, opportunity_kind, token_status,
      chain_slug, chain_label, signal_score, current_followers, first_seen_followers,
      one_liner_zh, zombie_flagged_at, first_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'new_project', 'pre_tge', 'solana', 'Solana', 72, 1800, 1200, ?, ?, ?, ?, ?)`,
  );

  insertStmt.run('obs_beta', 'ObsBeta', 'observation', 'B', 'B级观察测试项目', '', '2026-11-25T00:00:00Z', '2026-11-25T00:00:00Z', NOW_ISO);
  insertStmt.run('silent_arc', 'SilentArc', 'archived', 'B', '长期静默归档测试项目', '2026-12-08T00:00:00Z', '2026-10-01T00:00:00Z', '2026-10-01T00:00:00Z', '2026-11-01T00:00:00Z');

  // Detail API -> adaptProjectDetail -> SSOT helpers for observation project
  const obsRaw = getProjectDetailProjected(appDb, intelDb, 'obs_beta', { lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
  assert.ok(obsRaw && !obsRaw.locked);
  const obsDetail = adaptProjectDetail(obsRaw.detail);
  assert.equal(obsDetail.monitoring_mode, 'observation_tiered');
  assert.equal(obsDetail.monitoring_state?.is_truly_inactive, false);
  assert.equal(obsDetail.monitoring_state?.empty_feed_reason, 'observation_low_freq_untracked');

  const obsStatus = resolveInspectorActivityStatus(obsDetail, obsDetail, 'zh', pickZh, NOW_MS);
  assert.equal(obsStatus.code, 'watching');
  assert.equal(obsStatus.isTrulyInactive, false);
  assert.ok(obsStatus.label.includes('低频观察'));

  const obsGuide = resolveInspectorEmptyFeedGuide(obsDetail, obsDetail, 0, 'zh', pickZh);
  assert.ok(obsGuide);
  assert.equal(obsGuide.kind, 'observation_low_freq_untracked');
  assert.equal(obsGuide.showTrackCta, true);

  // Detail API -> adaptProjectDetail -> SSOT helpers for archived silent project
  const arcRaw = getProjectDetailProjected(appDb, intelDb, 'silent_arc', { lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
  assert.ok(arcRaw && !arcRaw.locked);
  const arcDetail = adaptProjectDetail(arcRaw.detail);
  assert.equal(arcDetail.monitoring_mode, 'archived_silent');
  assert.equal(arcDetail.monitoring_state?.is_truly_inactive, true);
  assert.equal(arcDetail.monitoring_state?.empty_feed_reason, 'archived_silent_paused');

  const arcStatus = resolveInspectorActivityStatus(arcDetail, arcDetail, 'zh', pickZh, NOW_MS);
  assert.equal(arcStatus.code, 'inactive');
  assert.equal(arcStatus.isTrulyInactive, true);
  assert.equal(arcStatus.label, '三信号停更归档');

  const arcGuide = resolveInspectorEmptyFeedGuide(arcDetail, arcDetail, 0, 'zh', pickZh);
  assert.ok(arcGuide);
  assert.equal(arcGuide.kind, 'archived_silent_paused');
  assert.equal(arcGuide.showTrackCta, true);

  // List API -> adaptDiscoverResponse preserves monitoring_state on list items
  const listRaw = listProjectsWithFilters(appDb, intelDb, {
    tab: 'selected', pool: 'observation', lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS, limit: 20,
  });
  const adaptedList = adaptDiscoverResponse(listRaw as unknown as Record<string, unknown>);
  const listedObs = adaptedList.items.find((it) => it.handle === 'obs_beta');
  assert.ok(listedObs);
  assert.equal(listedObs.monitoring_mode, 'observation_tiered');
  assert.equal(listedObs.monitoring_state?.is_truly_inactive, false);
  assert.equal(isProjectTrulyInactive(listedObs), false);

  // Locked summary strips monitoring_state cleanly
  const lockedSum = adaptProjectSummary({
    handle: 'obs_beta',
    display_name: 'ObsBeta',
    paywall_locked: true,
    monitoring_mode: 'observation_tiered',
    monitoring_state: makeMonitoringState(),
  });
  assert.equal(lockedSum.monitoring_mode, null);
  assert.equal(lockedSum.monitoring_state, null);
});

test('72-5: All modified and created apps/web/src files stay strictly <= 400 lines', () => {
  const checkedFiles = [
    'apps/web/src/types/api.ts',
    'apps/web/src/types/project.ts',
    'apps/web/src/lib/adapters-project-meta.ts',
    'apps/web/src/lib/api-adapters.ts',
    'apps/web/src/lib/inspector-monitoring-helpers.ts',
    'apps/web/src/lib/inspector-overview-helpers.ts',
    'apps/web/src/lib/inspector-feed-helpers.ts',
    'apps/web/src/components/InspectorEmptyFeedGuideCard.tsx',
    'apps/web/src/components/InspectorOverviewCard.tsx',
    'apps/web/src/components/InspectorUnifiedFeed.tsx',
    'apps/web/src/components/ProjectInspector.tsx',
    'apps/web/src/components/ProjectRow.tsx',
    'apps/web/src/components/TrackingWatchlistCard.tsx',
  ];
  for (const rel of checkedFiles) {
    const abs = path.resolve(rel);
    const lines = fs.readFileSync(abs, 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines, exceeding 400-line ceiling`);
  }
});
