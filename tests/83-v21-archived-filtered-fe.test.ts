import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { initAppSchema, initIntelSchema, openSqliteDb } from '@reson/db';
import { getProjectDetailProjected } from '../apps/server/src/domain/project-presenter.js';
import { adaptMonitoringMode, adaptMonitoringState } from '../apps/web/src/lib/adapters-project-meta.js';
import { adaptProjectDetail, adaptProjectSummary } from '../apps/web/src/lib/api-adapters.js';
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
    id: 'proj_filtered_test',
    handle: 'toolapp',
    display_name: 'ToolApp',
    pool_tier: 'archived',
    opportunity_kind: 'new_project',
    grade: 'B',
    signal_score: 52,
    one_liner_zh: 'AI 开发者效率工具',
    locked: false,
    ...overrides,
  };
}

function makeFilteredState(
  overrides: Partial<ProjectMonitoringState> = {},
): ProjectMonitoringState {
  return {
    mode: 'archived_filtered',
    poll_cadence_days: null,
    is_truly_inactive: false,
    empty_feed_reason: 'archived_filtered_paused',
    label_zh: '规则过滤归档',
    label_en: 'Filtered Archive',
    hint_zh: '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档',
    hint_en: 'Pure tooling without token expectation; archived under Pre-TGE policy.',
    vitality_signals: {
      tweet_active: true,
      follower_growth_active: true,
      community_active: false,
      last_vitality_at: NOW_ISO,
    },
    ...overrides,
  };
}

function makeSilentState(
  overrides: Partial<ProjectMonitoringState> = {},
): ProjectMonitoringState {
  return {
    mode: 'archived_silent',
    poll_cadence_days: null,
    is_truly_inactive: true,
    empty_feed_reason: 'archived_silent_paused',
    label_zh: '三信号停更归档',
    label_en: 'Archived (3-Signal Silent)',
    hint_zh: '该标的已连续超 14 天官推/粉丝/圈内全静默而暂停轮询，点「+追踪」可立即解冻并抓取最新动态',
    hint_en: 'Polling paused after >14d silence across tweets, followers, and smart-money activity. Click "+Track" to unfreeze now.',
    vitality_signals: {
      tweet_active: false,
      follower_growth_active: false,
      community_active: false,
      last_vitality_at: null,
    },
    ...overrides,
  };
}

test('83-1: Adapter preserves archived_filtered and archived_filtered_paused without falling back to archived_silent', () => {
  assert.equal(adaptMonitoringMode('archived_filtered'), 'archived_filtered');
  assert.equal(adaptMonitoringMode('ARCHIVED_FILTERED'), 'archived_filtered');

  const adaptedState = adaptMonitoringState({
    mode: 'archived_filtered',
    poll_cadence_days: null,
    is_truly_inactive: false,
    empty_feed_reason: 'archived_filtered_paused',
    label_zh: '规则过滤归档',
    label_en: 'Filtered Archive',
    hint_zh: '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档',
    hint_en: 'Archived by filtering rules; monitoring is paused.',
    vitality_signals: { tweet_active: true, follower_growth_active: false, community_active: false },
  });
  assert.ok(adaptedState);
  assert.equal(adaptedState.mode, 'archived_filtered');
  assert.equal(adaptedState.empty_feed_reason, 'archived_filtered_paused');
  assert.equal(adaptedState.is_truly_inactive, false);
  assert.equal(adaptedState.label_zh, '规则过滤归档');
  assert.equal(adaptedState.hint_zh, '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档');

  // Even when is_truly_inactive is omitted in raw payload, archived_filtered defaults to false
  const adaptedOmitted = adaptMonitoringState({
    mode: 'archived_filtered',
    empty_feed_reason: 'archived_filtered_paused',
  });
  assert.equal(adaptedOmitted?.is_truly_inactive, false);

  const summary = adaptProjectSummary({
    handle: 'toolapp',
    display_name: 'ToolApp',
    pool_tier: 'archived',
    monitoring_mode: 'archived_filtered',
    monitoring_state: makeFilteredState(),
  });
  assert.equal(summary.monitoring_mode, 'archived_filtered');
  assert.equal(summary.monitoring_state?.mode, 'archived_filtered');
  assert.equal(summary.monitoring_state?.empty_feed_reason, 'archived_filtered_paused');
});

test('83-2: archived_filtered renders neutral slate badge + real hint_zh subHint, never red silent warning', () => {
  const filteredItem = makeBaseItem({
    pool_tier: 'archived',
    zombie_warning: true, // stale legacy flag must NOT turn archived_filtered into red inactive
    monitoring_mode: 'archived_filtered',
    monitoring_state: makeFilteredState(),
  });

  assert.equal(isProjectTrulyInactive(filteredItem, null), false);

  const presZh = resolveMonitoringStatePresentation(filteredItem, null, 'zh', pickZh);
  assert.ok(presZh);
  assert.equal(presZh.mode, 'archived_filtered');
  assert.equal(presZh.tone, 'archived_filtered');
  assert.equal(presZh.isTrulyInactive, false);
  assert.equal(presZh.label, '规则过滤归档');
  assert.equal(presZh.subHint, '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档');
  assert.ok(presZh.badgeCls.includes('slate-'));
  assert.ok(presZh.badgeCls.includes('dark:'));
  assert.equal(presZh.badgeCls.includes('--rose'), false);
  assert.equal(presZh.dotCls.includes('248,113,113'), false);
  assert.equal(presZh.textCls.includes('--rose'), false);
  assert.equal(/近期停更|三信号停更归档|超\s*14\s*天全静默/.test(presZh.label), false);
  assert.equal(/近期停更|三信号停更归档|超\s*14\s*天全静默/.test(presZh.subHint || ''), false);

  const statusZh = resolveInspectorActivityStatus(filteredItem, null, 'zh', pickZh, NOW_MS);
  assert.equal(statusZh.code, 'archived_filtered');
  assert.equal(statusZh.monitoringMode, 'archived_filtered');
  assert.equal(statusZh.isTrulyInactive, false);
  assert.equal(statusZh.label, '规则过滤归档');
  assert.equal(statusZh.subHint, '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档');
  assert.ok(statusZh.badgeCls?.includes('slate-'));
  assert.equal(statusZh.textCls.includes('--rose'), false);

  // Fallback label & hint when backend strings are empty
  const minimalFiltered = makeBaseItem({
    monitoring_mode: 'archived_filtered',
    monitoring_state: makeFilteredState({ label_zh: '', label_en: null, hint_zh: '', hint_en: null }),
  });
  const fallbackZh = resolveMonitoringStatePresentation(minimalFiltered, null, 'zh', pickZh);
  assert.equal(fallbackZh?.label, '规则过滤归档');
  assert.equal(fallbackZh?.subHint, '该标的因规则过滤已归档暂停监控');
  const fallbackEn = resolveMonitoringStatePresentation(minimalFiltered, null, 'en', pickEn);
  assert.equal(fallbackEn?.label, 'Filtered Archive');
  assert.equal(fallbackEn?.subHint, 'Archived by filtering rules; monitoring is paused.');

  // Contrast: archived_silent keeps red alert + unfreeze guidance
  const silentItem = makeBaseItem({
    handle: 'silentproj',
    pool_tier: 'archived',
    zombie_warning: true,
    monitoring_mode: 'archived_silent',
    monitoring_state: makeSilentState(),
  });
  assert.equal(isProjectTrulyInactive(silentItem, null), true);
  const silentStatus = resolveInspectorActivityStatus(silentItem, null, 'zh', pickZh, NOW_MS);
  assert.equal(silentStatus.code, 'inactive');
  assert.equal(silentStatus.monitoringMode, 'archived_silent');
  assert.equal(silentStatus.isTrulyInactive, true);
  assert.equal(silentStatus.label, '三信号停更归档');
  assert.ok(silentStatus.dotCls.includes('248,113,113'));
  assert.ok(silentStatus.textCls.includes('--rose'));
  assert.ok(silentStatus.subHint?.includes('+追踪'));
});

test('83-3: Empty feed card separates archived_filtered_paused (no unfreeze CTA) vs archived_silent_paused (with unfreeze CTA)', () => {
  const filteredItem = makeBaseItem({
    monitoring_mode: 'archived_filtered',
    monitoring_state: makeFilteredState(),
  });

  // Non-empty feed returns null
  assert.equal(resolveInspectorEmptyFeedGuide(filteredItem, null, 1, 'zh', pickZh), null);

  // Empty feed -> neutral archived_filtered_paused card, NO +Track unfreeze button
  const guideZh = resolveInspectorEmptyFeedGuide(filteredItem, null, 0, 'zh', pickZh);
  assert.ok(guideZh);
  assert.equal(guideZh.kind, 'archived_filtered_paused');
  assert.equal(guideZh.tone, 'archived_filtered');
  assert.equal(guideZh.badgeLabel, '规则过滤归档');
  assert.equal(guideZh.title, '已按规则归档（暂停监控）');
  assert.equal(guideZh.hint, '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档');
  assert.equal(guideZh.showTrackCta, false);
  assert.equal(guideZh.isTracked, false);
  assert.equal(guideZh.ctaLabel, '');
  assert.equal(guideZh.trackedLabel, '');
  assert.equal(guideZh.title.includes('停更'), false);
  assert.equal(guideZh.title.includes('14 天'), false);
  assert.equal(guideZh.hint.includes('解冻'), false);

  const guideEn = resolveInspectorEmptyFeedGuide(filteredItem, null, 0, 'en', pickEn);
  assert.ok(guideEn);
  assert.equal(guideEn.badgeLabel, 'Filtered Archive');
  assert.equal(guideEn.title, 'Archived by Rules (Monitoring Paused)');
  assert.equal(guideEn.showTrackCta, false);

  // Contrast: archived_silent_paused still shows "+ 追踪 · 立即解冻监控" CTA
  const silentItem = makeBaseItem({
    handle: 'silentproj',
    monitoring_mode: 'archived_silent',
    monitoring_state: makeSilentState(),
  });
  const silentGuide = resolveInspectorEmptyFeedGuide(silentItem, null, 0, 'zh', pickZh);
  assert.ok(silentGuide);
  assert.equal(silentGuide.kind, 'archived_silent_paused');
  assert.equal(silentGuide.tone, 'archived');
  assert.equal(silentGuide.showTrackCta, true);
  assert.ok(silentGuide.ctaLabel.includes('立即解冻监控'));
});

test('83-4: Legacy fallback never hardcodes pool_tier === archived as silent/zombie when zombie_warning is false', () => {
  const legacyFiltered = makeBaseItem({
    pool_tier: 'archived',
    zombie_warning: false,
    monitoring_mode: null,
    monitoring_state: null,
  });
  assert.equal(isProjectTrulyInactive(legacyFiltered, null), false);
  const st = resolveInspectorActivityStatus(legacyFiltered, null, 'zh', pickZh, NOW_MS);
  assert.notEqual(st.code, 'inactive');
  assert.equal(st.label.includes('停更'), false);
});

test('83-5: End-to-end backend presenter -> frontend adapter -> UI helpers for archived_filtered vs archived_silent', () => {
  const appDb = openSqliteDb(':memory:');
  const intelDb = openSqliteDb(':memory:');
  initAppSchema(appDb);
  initIntelSchema(intelDb);

  const insertStmt = intelDb.prepare(
    `INSERT INTO projects (
      handle, display_name, pool_tier, grade, opportunity_kind, token_status,
      chain_slug, chain_label, signal_score, current_followers, first_seen_followers,
      one_liner_zh, pool_reason_zh, zombie_flagged_at, first_seen_at, created_at, updated_at
    ) VALUES (?, ?, 'archived', 'B', 'new_project', ?, 'solana', 'Solana', 60, 2400, 1200, ?, ?, ?, ?, ?, ?)`,
  );

  // Filtered archive: non-crypto / pure tooling / already TGE with no zombie_flagged_at
  insertStmt.run(
    'non_crypto_tool',
    'NonCryptoTool',
    'non_crypto',
    '纯 B2B 开发者效率工具',
    '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档',
    '',
    '2026-11-20T00:00:00Z',
    '2026-11-20T00:00:00Z',
    NOW_ISO,
  );
  // True silent archive: zombie_flagged_at set
  insertStmt.run(
    'true_silent_proj',
    'TrueSilentProj',
    'pre_tge',
    '长期静默早期协议',
    '',
    '2026-12-08T00:00:00Z',
    '2026-10-01T00:00:00Z',
    '2026-10-01T00:00:00Z',
    '2026-11-01T00:00:00Z',
  );

  const filteredRaw = getProjectDetailProjected(appDb, intelDb, 'non_crypto_tool', {
    lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS,
  });
  assert.ok(filteredRaw && !filteredRaw.locked);
  const filteredDetail = adaptProjectDetail(filteredRaw.detail);
  assert.equal(filteredDetail.monitoring_mode, 'archived_filtered');
  assert.equal(filteredDetail.monitoring_state?.mode, 'archived_filtered');
  assert.equal(filteredDetail.monitoring_state?.is_truly_inactive, false);
  assert.equal(filteredDetail.monitoring_state?.empty_feed_reason, 'archived_filtered_paused');

  const filteredStatus = resolveInspectorActivityStatus(filteredDetail, filteredDetail, 'zh', pickZh, NOW_MS);
  assert.equal(filteredStatus.code, 'archived_filtered');
  assert.equal(filteredStatus.label, '规则过滤归档');
  assert.equal(filteredStatus.subHint, '纯工具/无发币预期标的，按纯 Pre-TGE 红线归档');
  assert.equal(filteredStatus.isTrulyInactive, false);

  const filteredGuide = resolveInspectorEmptyFeedGuide(filteredDetail, filteredDetail, 0, 'zh', pickZh);
  assert.ok(filteredGuide);
  assert.equal(filteredGuide.kind, 'archived_filtered_paused');
  assert.equal(filteredGuide.showTrackCta, false);

  const silentRaw = getProjectDetailProjected(appDb, intelDb, 'true_silent_proj', {
    lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS,
  });
  assert.ok(silentRaw && !silentRaw.locked);
  const silentDetail = adaptProjectDetail(silentRaw.detail);
  assert.equal(silentDetail.monitoring_mode, 'archived_silent');
  assert.equal(silentDetail.monitoring_state?.is_truly_inactive, true);
  assert.equal(silentDetail.monitoring_state?.empty_feed_reason, 'archived_silent_paused');
  const silentGuide = resolveInspectorEmptyFeedGuide(silentDetail, silentDetail, 0, 'zh', pickZh);
  assert.equal(silentGuide?.showTrackCta, true);
});

test('83-6: InspectorEmptyFeedGuideCard guards CTA footer & all touched files stay <= 400 lines', () => {
  const cardSrc = fs.readFileSync(
    path.resolve('apps/web/src/components/InspectorEmptyFeedGuideCard.tsx'),
    'utf8',
  );
  assert.ok(cardSrc.includes("guide.tone === 'archived_filtered'"));
  assert.ok(cardSrc.includes('guide.showTrackCta && Boolean(onTrack)'));
  assert.ok(cardSrc.includes('guide.isTracked && Boolean(guide.trackedLabel)'));

  const checkedFiles = [
    'apps/web/src/types/api.ts',
    'apps/web/src/lib/adapters-project-meta.ts',
    'apps/web/src/lib/inspector-monitoring-helpers.ts',
    'apps/web/src/lib/inspector-overview-helpers.ts',
    'apps/web/src/components/InspectorEmptyFeedGuideCard.tsx',
    'apps/web/src/components/InspectorUnifiedFeed.tsx',
    'apps/web/src/components/ProjectRow.tsx',
    'apps/web/src/components/TrackingWatchlistCard.tsx',
    'tests/83-v21-archived-filtered-fe.test.ts',
  ];
  for (const rel of checkedFiles) {
    const lines = fs.readFileSync(path.resolve(rel), 'utf8').split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines (> 400)`);
  }
});
