import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildDiscoverCacheKey } from '../src/lib/api.ts';
import { adaptDiscoverResponse, adaptProjectSummary } from '../src/lib/api-adapters.ts';
import {
  adaptLaunchpadListResponse,
  buildLaunchpadEventsUrl,
  buildLaunchpadsListUrl,
} from '../src/lib/launchpad-api.ts';
import {
  filterLaunchpadEvents,
  filterLaunchpadItems,
  getTierMeta,
} from '../src/lib/launchpad-helpers.ts';

test('FE-1: Discover playing_now sort param & adapter contract + graceful degradation', () => {
  const key = buildDiscoverCacheKey({ subtab: 'featured', sort: 'playing_now' }, 'zh');
  assert.ok(key.includes('tab=selected'), 'playing_now sort keeps tab=selected');
  assert.ok(key.includes('sort=playing_now'), 'playing_now sort appends sort=playing_now');

  const adapted = adaptDiscoverResponse({
    total: 2,
    items: [
      {
        id: 'p1',
        handle: 'hotalpha',
        display_name: 'HotAlpha',
        grade: 'S',
        pool_tier: 'featured',
        signal_score: 91,
        playing_now_score: 88,
        playing_now_reason_zh: '近72h 12位博主讨论 · 8位新关注',
        mention_scouts_72h: 12,
      },
      {
        id: 'p2',
        handle: 'legacyitem',
        display_name: 'LegacyItem',
        grade: 'A',
        pool_tier: 'featured',
        signal_score: 70,
        // intentionally omit new fields for graceful degradation
      },
    ],
    morning_brief: {
      new_24h_count: 5,
      s_grade_24h_count: 2,
      top_smart_focus: null,
      fastest_organic_riser: null,
      playing_now_top3: [
        {
          handle: '@hotalpha',
          display_name: 'HotAlpha',
          grade: 's',
          chain_label: 'Base',
          playing_now_score: 88,
          playing_now_reason_zh: '近72h 12位博主讨论 · 8位新关注',
          one_liner_zh: '新链社交交易协议',
        },
      ],
    },
  });

  assert.equal(adapted.items[0].playing_now_score, 88);
  assert.equal(adapted.items[0].playing_now_reason_zh, '近72h 12位博主讨论 · 8位新关注');
  assert.equal(adapted.items[0].mention_scouts_72h, 12);
  assert.equal(adapted.items[1].playing_now_score, undefined);
  assert.equal(adapted.items[1].playing_now_reason_zh, '');
  assert.equal(adapted.morning_brief?.playing_now_top3?.length, 1);
  assert.equal(adapted.morning_brief?.playing_now_top3?.[0].handle, 'hotalpha');
  assert.equal(adapted.morning_brief?.playing_now_top3?.[0].grade, 'S');

  // Graceful degradation when morning_brief lacks playing_now_top3
  const fallbackRes = adaptDiscoverResponse({
    items: [],
    morning_brief: { new_24h_count: 1, s_grade_24h_count: 0 },
  });
  assert.deepEqual(fallbackRes.morning_brief?.playing_now_top3, []);

  // Locked project hides playing_now_reason_zh safely
  const lockedItem = adaptProjectSummary({
    id: 'l1',
    handle: 'secret',
    locked: true,
    playing_now_score: 99,
    playing_now_reason_zh: '近72h 20位博主讨论',
  });
  assert.equal(lockedItem.playing_now_reason_zh, undefined);
});

test('FE-2: Launchpad ?tier=head URL builders, emerging adapter & filtering helpers', () => {
  assert.equal(buildLaunchpadsListUrl({ tier: 'head' }), '/api/v1/launchpads?tier=head');
  assert.equal(buildLaunchpadsListUrl({ tier: 'emerging' }), '/api/v1/launchpads?tier=emerging');
  assert.equal(buildLaunchpadsListUrl({ tier: 'all' }), '/api/v1/launchpads');

  assert.equal(
    buildLaunchpadEventsUrl({ chain: 'solana', tier: 'head', days: 7 }),
    '/api/v1/launchpads/events?chain=solana&tier=head&days=7',
  );
  assert.equal(
    buildLaunchpadEventsUrl({ chain: 'all', tier: 'all', days: 7 }),
    '/api/v1/launchpads/events?days=7',
  );

  const list = adaptLaunchpadListResponse({
    summary: {
      total_launchpads: 60,
      head_launchpads: 12,
      emerging_launchpads_count: 1,
      events_7d_count: 4,
      live_7d_count: 2,
      teaser_7d_count: 2,
    },
    chain_facets: [],
    emerging_launchpads: [
      {
        id: 'emerging_monadpad',
        name: 'MonadPad',
        chains: ['monad'],
        primary_chain: 'monad',
        tier: 'emerging',
        source_kind: 'emerging',
        is_emerging: true,
        grade: 'S',
        x_handle: 'monadpad',
        mentions_72h_scouts: 9,
        playing_now_score: 82,
        playing_now_reason_zh: '近72h 9位博主讨论 · 6位新关注',
        one_liner_zh: 'Monad 生态原生公平发射台',
      },
    ],
    items: [
      {
        id: 'pump_fun',
        name: 'Pump.fun',
        chains: ['solana'],
        primary_chain: 'solana',
        tier: 'head',
        x_handle: 'pumpdotfun',
        mentions_72h_scouts: 15,
        playing_now_reason_zh: '近72h 15位博主讨论',
      },
      {
        id: 'emerging_monadpad',
        name: 'MonadPad',
        chains: ['monad'],
        primary_chain: 'monad',
        tier: 'emerging',
        is_emerging: true,
        grade: 'S',
        x_handle: 'monadpad',
        mentions_72h_scouts: 9,
        one_liner_zh: 'Monad 生态原生公平发射台',
      },
    ],
  });

  assert.equal(list.summary.emerging_launchpads_count, 1);
  assert.equal(list.emerging_launchpads?.length, 1);
  assert.equal(list.emerging_launchpads?.[0].is_emerging, true);
  assert.equal(list.emerging_launchpads?.[0].grade, 'S');
  assert.equal(list.items[0].mentions_72h_scouts, 15);
  assert.equal(list.items[1].tier, 'emerging');
  assert.equal(getTierMeta('emerging').label, '✨ 新链黑马');

  assert.equal(filterLaunchpadItems(list.items, { tier: 'head' }).length, 1);
  assert.equal(filterLaunchpadItems(list.items, { tier: 'emerging' }).length, 1);
  assert.equal(filterLaunchpadItems(list.items, { q: '公平发射台' }).length, 1);

  const events = filterLaunchpadEvents(
    [
      {
        id: 'e1',
        launchpad_id: 'pump_fun',
        launchpad_name: 'Pump.fun',
        tier: 'head',
        x_handle: 'pumpdotfun',
        website: '',
        chain: 'solana',
        source_channel: 'x_official',
        event_stage: 'live',
        mode_name: 'Mode A',
        summary_zh: 'A',
        source_url: '',
        signal_pool_id: '',
        detected_at: '',
      },
      {
        id: 'e2',
        launchpad_id: 'small_pad',
        launchpad_name: 'SmallPad',
        tier: 'standard',
        x_handle: 'smallpad',
        website: '',
        chain: 'solana',
        source_channel: 'x_official',
        event_stage: 'live',
        mode_name: 'Mode B',
        summary_zh: 'B',
        source_url: '',
        signal_pool_id: '',
        detected_at: '',
      },
    ],
    { tier: 'head' },
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].id, 'e1');

  // Graceful degradation when backend omits new fields
  const legacyList = adaptLaunchpadListResponse({
    summary: { total_launchpads: 60, head_launchpads: 10 },
    items: [{ id: 'four_meme', name: 'Four.Meme', chains: ['bsc'], tier: 'head' }],
  });
  assert.equal(legacyList.summary.emerging_launchpads_count, 0);
  assert.deepEqual(legacyList.emerging_launchpads, []);
  assert.equal(legacyList.items[0].mentions_72h_scouts, 0);
  assert.equal(legacyList.items[0].is_emerging, false);
});

test('FE-3: UI wiring & <= 400 line ceiling across all touched frontend files', () => {
  const touched = [
    'apps/web/src/types/project.ts',
    'apps/web/src/types/api-wave21.ts',
    'apps/web/src/types/launchpad.ts',
    'apps/web/src/lib/api.ts',
    'apps/web/src/lib/adapters-wave13.ts',
    'apps/web/src/lib/api-wave21.ts',
    'apps/web/src/lib/launchpad-api.ts',
    'apps/web/src/lib/launchpad-helpers.ts',
    'apps/web/src/components/PlayingNowHeatPill.tsx',
    'apps/web/src/components/DiscoverPlayingNowStrip.tsx',
    'apps/web/src/components/DiscoverFilterBar.tsx',
    'apps/web/src/components/DiscoverMorningBriefStrip.tsx',
    'apps/web/src/components/ProjectRow.tsx',
    'apps/web/src/views/DiscoverView.tsx',
    'apps/web/src/components/launchpad/LaunchpadChainFilterBar.tsx',
    'apps/web/src/components/launchpad/LaunchpadDirectoryGrid.tsx',
    'apps/web/src/components/launchpad/LaunchpadEventsFeed.tsx',
    'apps/web/src/views/LaunchpadsView.tsx',
  ];

  for (const rel of touched) {
    const src = fs.readFileSync(path.resolve(rel), 'utf8');
    const lines = src.split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines (must be <= 400)`);
  }

  const filterBarSrc = fs.readFileSync(path.resolve('apps/web/src/components/DiscoverFilterBar.tsx'), 'utf8');
  assert.ok(filterBarSrc.includes("sort: 'playing_now'"));
  assert.ok(filterBarSrc.includes('大家在玩'));

  const cardSrc = fs.readFileSync(
    path.resolve('apps/web/src/components/launchpad/LaunchpadDirectoryGrid.tsx'),
    'utf8',
  );
  assert.ok(cardSrc.includes('位博主近72h在聊'));
  assert.ok(cardSrc.includes('新链黑马'));

  const eventsFeedSrc = fs.readFileSync(
    path.resolve('apps/web/src/components/launchpad/LaunchpadEventsFeed.tsx'),
    'utf8',
  );
  assert.ok(eventsFeedSrc.includes('launchpad-events-head-only-toggle'));
  assert.ok(eventsFeedSrc.includes('仅看头部'));
});
