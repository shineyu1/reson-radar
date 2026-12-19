// pragma: allow-secret (synthetic test fixtures only — zero real credentials)
/**
 * Test 128 — Notification Page Tweak + "Featured Pick" Push & Filter Suite.
 * Covers:
 *  1. `alert_prefs.featured_project_alert` defaults to OFF, survives preference merges and never
 *     clobbers `push_scope` / `daily_push_cap` / `scam_alert` on unified saves.
 *  2. `featured_pick` enqueues ONLY for users who explicitly opted in AND have an enabled Feishu/TG
 *     channel; it never requires manual tracking while every other event still does.
 *  3. Featured worker tick: bounded indexed scan, one push per project (dedup), <=3/day cap with
 *     overflow deferred to the next day, and no scan work when nobody opted in.
 *  4. `delivery/history?event_type=featured_pick` filters correctly (service + real HTTP route).
 *  5. Frontend wiring: settings button beside the title with text, 4th filter tab, prefs toggle.
 *  6. Quality gates: touched files <= 400 lines, brand-safe, CDN-free.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openDualDatabases } from '@reson/db';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import {
  createUserDeliveryChannel,
  deliverPendingOutbox,
  enqueueDeliveryEvent,
  parseAlertPrefs,
  updateUserDeliveryChannel,
} from '../apps/server/src/delivery/outbox.js';
import {
  FEATURED_PICK_DAILY_CAP,
  listFeaturedPickAudienceUsers,
  runFeaturedProjectAlertsTick,
} from '../apps/server/src/delivery/featured-project-alerts.js';
import { listUserDeliveryHistory } from '../apps/server/src/delivery/delivery-history.js';
import { updateAllUserDeliveryPrefs } from '../apps/server/src/delivery/unified-rules.js';
import { promoteStuckObservationGradeA } from '../apps/server/src/scheduler/pod3-hygiene.js';
import {
  buildDeliveryPrefsPatch,
  initialDeliveryPrefsDraft,
} from '../apps/web/src/lib/delivery-prefs.ts';
import type { DeliveryChannel } from '../apps/web/src/types/api';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const HOOK_A = 'https://open.feishu.cn/open-apis/bot/v2/hook/featured-a-aaaa1111';
const HOOK_B = 'https://open.feishu.cn/open-apis/bot/v2/hook/featured-b-bbbb2222';
const NOW_ISO = '2026-12-18T04:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const DAY_MS = 86_400_000;

function seedUser(appDb: DatabaseSync, id: string, plan: 'free' | 'pro_personal' = 'pro_personal') {
  appDb.prepare(
    `INSERT INTO users (id, email, display_name, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
     VALUES (?, ?, ?, 'member', ?, '', ?, ?, ?)`,
  ).run(id, `${id}@test.local`, id, plan, NOW_ISO, NOW_ISO, NOW_ISO);
}

function seedProject(
  intelDb: DatabaseSync,
  handle: string,
  opts: { grade?: string; pool?: string; featuredAt?: string; chainLabel?: string } = {},
) {
  intelDb.prepare(`
    INSERT INTO projects (
      handle, display_name, pool_tier, grade, chain_slug, chain_label,
      one_liner_zh, website_url, featured_at, first_seen_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, 'solana', ?, ?, ?, ?, ?, ?, ?)
  `).run(
    handle, handle.toUpperCase(), opts.pool ?? 'featured', opts.grade ?? 'A',
    opts.chainLabel ?? 'Solana', '精选测试项目简介', `https://${handle}.xyz`,
    opts.featuredAt ?? NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO,
  );
}

function countOutbox(appDb: DatabaseSync, eventType: string): number {
  const row = appDb.prepare(`SELECT COUNT(*) AS c FROM delivery_outbox WHERE event_type = ?`).get(eventType) as { c: number };
  return Number(row.c || 0);
}

test('128-1: featured_project_alert defaults OFF, merges safely and never clobbers other prefs', () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    assert.equal(parseAlertPrefs('{}').featured_project_alert, false, 'legacy data without the key must default OFF');
    assert.equal(parseAlertPrefs('{"featured_project_alert":true}').featured_project_alert, true);
    assert.equal(parseAlertPrefs('{"featured_project_alert":"yes"}').featured_project_alert, false, 'only real booleans opt in');
    assert.equal(parseAlertPrefs('{}').scam_alert, true, 'existing conservative defaults must not shift');

    seedUser(appDb, 'u_feat_pref');
    const ch = createUserDeliveryChannel(appDb, 'u_feat_pref', 'pro_personal', false, {
      name: 'Featured Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      push_scope: 'all', daily_push_cap: 11, daily_digest_time: '07:45',
      quiet_hours_start: '22:00', quiet_hours_end: '06:30',
    }, NOW_MS);
    assert.equal(ch.alert_prefs?.featured_project_alert, false, 'new channels must start with featured picks OFF');

    // Single-channel PATCH toggles the new flag and preserves everything else.
    const patched = updateUserDeliveryChannel(appDb, 'u_feat_pref', ch.id, {
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS + 1000);
    assert.equal(patched.alert_prefs?.featured_project_alert, true);
    assert.equal(patched.alert_prefs?.scam_alert, true);
    assert.equal(patched.alert_prefs?.tracked_new_stage, true);
    assert.equal(patched.push_scope, 'all');
    assert.equal(patched.daily_push_cap, 11);
    assert.equal(patched.daily_digest_time, '07:45');
    assert.equal(patched.quiet_hours_start, '22:00');

    // Unified preferences save (the UI path) preserves the flag and unrelated fields.
    const bulk = updateAllUserDeliveryPrefs(appDb, 'u_feat_pref', {
      quiet_hours_start: '21:15',
      quiet_hours_end: '05:45',
      daily_digest_time: '08:20',
      alert_prefs: { tracked_new_stage: false, featured_project_alert: true, scam_alert: true },
    }, NOW_MS + 2000);
    const saved = bulk.channels.find((c) => c.id === ch.id);
    assert.equal(saved?.alert_prefs?.featured_project_alert, true, 'unified save must persist the featured opt-in');
    assert.equal(saved?.alert_prefs?.tracked_new_stage, false);
    assert.equal(saved?.alert_prefs?.scam_alert, true);
    assert.equal(saved?.push_scope, 'all', 'push_scope must survive the unified save');
    assert.equal(saved?.daily_push_cap, 11, 'daily_push_cap must survive the unified save');

    // Turning it back off is also persisted.
    const off = updateAllUserDeliveryPrefs(appDb, 'u_feat_pref', {
      alert_prefs: { featured_project_alert: false },
    }, NOW_MS + 3000);
    assert.equal(off.channels.find((c) => c.id === ch.id)?.alert_prefs?.featured_project_alert, false);

    // Frontend draft/patch round-trip keeps the opt-in and omits unrelated fields.
    const channel = {
      id: 'c1', channel_type: 'feishu', label: 'x', target_masked: '', enabled: true, watchlist_only: false,
      push_scope: 'all', daily_push_cap: 11, quiet_hours_start: '22:00', quiet_hours_end: '06:30',
      bypass_quiet_for_critical: true, daily_digest_time: '07:45',
      alert_prefs: { tracked_new_stage: true, tracked_rule_change: true, tracked_ddl_1h: true, scam_alert: true, featured_project_alert: true },
    } as DeliveryChannel;
    const draft = initialDeliveryPrefsDraft(channel);
    assert.equal(draft.featured_project_alert, true);
    const patch = buildDeliveryPrefsPatch(channel, { ...draft, featured_project_alert: false });
    assert.equal(patch.alert_prefs.featured_project_alert, false);
    assert.equal(patch.alert_prefs.scam_alert, true);
    for (const forbidden of ['push_scope', 'watchlist_only', 'daily_push_cap', 'label', 'enabled']) {
      assert.equal(forbidden in (patch as unknown as Record<string, unknown>), false, `patch must not include ${forbidden}`);
    }
    const noPrefsChannel = { ...channel, alert_prefs: undefined } as unknown as DeliveryChannel;
    assert.equal(initialDeliveryPrefsDraft(noPrefsChannel).featured_project_alert, false, 'absent pref must render unchecked');
  } finally {
    appDb.close();
  }
});

test('128-2: featured_pick enqueues only for opted-in bound users and needs no manual tracking', async () => {
  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (const id of ['u_off', 'u_on']) seedUser(appDb, id);
    seedProject(intelDb, 'feat_alpha', { grade: 'S' });
    seedProject(intelDb, 'feat_beta', { grade: 'A' });

    const offCh = createUserDeliveryChannel(appDb, 'u_off', 'pro_personal', false, {
      name: 'Default Off', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
    }, NOW_MS);
    const onCh = createUserDeliveryChannel(appDb, 'u_on', 'pro_personal', false, {
      name: 'Opted In', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_B },
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS);
    assert.equal(offCh.alert_prefs?.featured_project_alert, false);
    assert.equal(onCh.alert_prefs?.featured_project_alert, true);
    assert.deepEqual(listFeaturedPickAudienceUsers(appDb), ['u_on'], 'audience = opted-in users with an enabled channel');

    // Nobody tracks these projects: featured_pick must still be allowed for the opted-in user only.
    const res = enqueueDeliveryEvent(appDb, {
      dedupKey: 'featured_pick:feat_alpha', eventType: 'featured_pick', projectHandle: 'feat_alpha', intelDb,
      titleZh: '✨ 项目精选 · FEAT_ALPHA', titleEn: '✨ Featured Pick', summaryZh: '简介', summaryEn: 'Sum',
      nowMs: NOW_MS + 1000,
    });
    assert.equal(res.enqueued, 1, 'exactly one opted-in channel may receive the featured pick');
    const rows = appDb.prepare(`SELECT channel_id, user_id FROM delivery_outbox WHERE event_type = 'featured_pick'`).all() as Array<{ channel_id: string; user_id: string }>;
    assert.deepEqual(rows.map((r) => r.user_id), ['u_on'], 'default-OFF users must never receive featured picks');
    assert.equal(rows[0]!.channel_id, onCh.id);

    // Tracking gate is untouched for every other event type.
    const trackedOnly = enqueueDeliveryEvent(appDb, {
      dedupKey: 'stage:feat_beta', eventType: 'campaign_stage_update', projectHandle: 'feat_beta', intelDb,
      titleZh: '新阶段', titleEn: 'Stage', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 2000,
    });
    assert.equal(trackedOnly.enqueued, 0, 'non-featured events still require explicit tracking');

    // Unbound users (no enabled channel) never receive anything, even with the pref stored.
    appDb.prepare(`UPDATE user_delivery_channels SET enabled = 0 WHERE user_id = 'u_on'`).run();
    assert.deepEqual(listFeaturedPickAudienceUsers(appDb), [], 'disabled channels drop out of the audience');
    const unbound = enqueueDeliveryEvent(appDb, {
      dedupKey: 'featured_pick:feat_beta', eventType: 'featured_pick', projectHandle: 'feat_beta', intelDb,
      titleZh: '✨ 项目精选 · FEAT_BETA', titleEn: '✨ Featured Pick', summaryZh: '简介', summaryEn: 'Sum',
      nowMs: NOW_MS + 3000,
    });
    assert.equal(unbound.enqueued, 0, 'no enabled channel means no featured push');

    // Web-browser-only user who opts in to featured_project_alert MUST be included & delivered!
    seedUser(appDb, 'u_web_only', 'free');
    const webCh = createUserDeliveryChannel(appDb, 'u_web_only', 'free', false, {
      name: '浏览器桌面通知', channel_type: 'web_browser', config: {},
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS + 4000);
    assert.deepEqual(listFeaturedPickAudienceUsers(appDb), ['u_web_only'], 'web_browser-only opted-in user must be in featured audience');
    const webEnq = enqueueDeliveryEvent(appDb, {
      dedupKey: 'featured_pick:feat_web_only', eventType: 'featured_pick', projectHandle: 'feat_beta', intelDb,
      titleZh: '✨ 项目精选 · FEAT_BETA', titleEn: '✨ Featured Pick', summaryZh: '简介', summaryEn: 'Sum',
      nowMs: NOW_MS + 5000,
    });
    assert.equal(webEnq.enqueued, 1, 'featured_pick must enqueue for web_browser-only opted-in user');
    const delivered = await deliverPendingOutbox(appDb, { nowMs: NOW_MS + 6000 });
    assert.equal(delivered.sent, 1, 'deliverPendingOutbox must mark web_browser featured_pick as sent');
    const webRow = appDb.prepare(`SELECT channel_id, status FROM delivery_outbox WHERE dedup_key = 'featured_pick:feat_web_only'`).get() as { channel_id: string; status: string };
    assert.equal(webRow.channel_id, webCh.id);
    assert.equal(webRow.status, 'sent');
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('128-3: featured tick scans bounded, pushes each project once and caps at 3 per day with overflow deferred', () => {
  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_pick');
    createUserDeliveryChannel(appDb, 'u_pick', 'pro_personal', false, {
      name: 'Pick Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS);

    // No audience case first: tick must not announce and must not crash.
    const emptyDual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      seedProject(emptyDual.intelDb, 'no_audience_proj', { grade: 'S' });
      const noAudience = runFeaturedProjectAlertsTick(emptyDual.appDb, emptyDual.intelDb, { nowMs: NOW_MS });
      assert.equal(noAudience.announced, 0);
      assert.equal(noAudience.candidates, 0, 'no opted-in audience must skip project scanning entirely');
      assert.equal(countOutbox(emptyDual.appDb, 'featured_pick'), 0);
    } finally {
      emptyDual.appDb.close();
      emptyDual.intelDb.close();
    }

    // Five newly featured S/A projects inside the scan window (grades S/A only; B excluded).
    for (let i = 1; i <= 5; i += 1) {
      seedProject(intelDb, `pick_proj_${i}`, { grade: i === 1 ? 'S' : 'A', featuredAt: new Date(NOW_MS - 60_000 + i).toISOString() });
    }
    seedProject(intelDb, 'pick_b_grade', { grade: 'B', featuredAt: new Date(NOW_MS - 30_000).toISOString() });
    seedProject(intelDb, 'pick_observation', { grade: 'S', pool: 'observation', featuredAt: new Date(NOW_MS - 20_000).toISOString() });

    const tick1 = runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: NOW_MS, initialLookbackMs: 15 * 60_000 });
    assert.equal(FEATURED_PICK_DAILY_CAP, 3);
    assert.equal(tick1.candidates, 5, 'only featured S/A projects are candidates (B grade and observation excluded)');
    assert.equal(tick1.announced, 3, 'daily cap must stop at 3');
    assert.equal(tick1.enqueued, 3);
    assert.equal(tick1.skipped_cap, 2);
    assert.equal(countOutbox(appDb, 'featured_pick'), 3);

    // Re-running immediately must never duplicate and never re-announce the same project.
    const tick2 = runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: NOW_MS + 60_000, initialLookbackMs: 15 * 60_000 });
    assert.equal(tick2.announced, 0, 'each project is pushed at most once globally');
    assert.equal(countOutbox(appDb, 'featured_pick'), 3);
    const dedupRows = appDb.prepare(`SELECT dedup_key, COUNT(*) AS c FROM delivery_outbox WHERE event_type = 'featured_pick' GROUP BY dedup_key`).all() as Array<{ dedup_key: string; c: number }>;
    for (const row of dedupRows) assert.equal(Number(row.c), 1, `dedup_key ${row.dedup_key} must appear exactly once`);

    // Next day: the two overflow candidates (still featured, watermark advanced) are announced.
    const day2Ms = NOW_MS + DAY_MS;
    intelDb.prepare(`UPDATE projects SET featured_at = ? WHERE handle IN ('pick_proj_4', 'pick_proj_5')`)
      .run(new Date(day2Ms - 120_000).toISOString());
    const tick3 = runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: day2Ms, initialLookbackMs: 15 * 60_000 });
    assert.equal(tick3.announced, 2, 'overflow candidates are announced the following day');
    assert.equal(countOutbox(appDb, 'featured_pick'), 5);
    const loggedCount = appDb.prepare(`SELECT COUNT(*) AS c FROM featured_pick_log WHERE status = 'announced'`).get() as { c: number };
    assert.equal(Number(loggedCount.c), 5, 'every announced project is recorded once');

    // Bounded scan: maxScan limits how many rows are read per tick.
    seedProject(intelDb, 'pick_many_1', { featuredAt: new Date(day2Ms + 1000).toISOString() });
    seedProject(intelDb, 'pick_many_2', { featuredAt: new Date(day2Ms + 2000).toISOString() });
    seedProject(intelDb, 'pick_many_3', { featuredAt: new Date(day2Ms + 3000).toISOString() });
    const bounded = runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: day2Ms + 10_000, maxScan: 2 });
    assert.equal(bounded.candidates, 2, 'maxScan must bound the number of scanned project rows');
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('128-3b: real promotion path stamps featured_at; fallback catches freshly featured rows without it', () => {
  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_prom');
    createUserDeliveryChannel(appDb, 'u_prom', 'pro_personal', false, {
      name: 'Promo Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS);
    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label, one_liner_zh, website_url,
        first_seen_at, created_at, updated_at, health_status, bought_account_score, funding_verification_status
      ) VALUES ('obs_prom', 'ObsProm', 'observation', 'S', 'base', 'Base', '观察池升精选项目', 'https://obsprom.xyz',
        ?, ?, ?, 'healthy', 0, 'verified')
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);

    const promo = promoteStuckObservationGradeA(intelDb, NOW_MS);
    assert.ok(promo.promoted_count >= 1, 'stuck Grade-A observation project should be promoted');
    const promoted = intelDb.prepare(`SELECT pool_tier, featured_at FROM projects WHERE handle = 'obs_prom'`).get() as { pool_tier: string; featured_at: string };
    assert.equal(promoted.pool_tier, 'featured');
    assert.equal(promoted.featured_at, NOW_ISO, 'promotion must stamp featured_at for the worker watermark');

    // Safety net: freshly inserted featured project that predates the column (featured_at empty).
    seedProject(intelDb, 'feat_fallback', { grade: 'A', featuredAt: '' });
    const tick = runFeaturedProjectAlertsTick(appDb, intelDb, { nowMs: NOW_MS + 1000 });
    assert.equal(tick.announced, 2, 'both the promoted project and the freshly featured fallback should announce');
    const outRows = appDb.prepare(`SELECT project_handle FROM delivery_outbox WHERE event_type = 'featured_pick' ORDER BY project_handle`).all() as Array<{ project_handle: string }>;
    assert.deepEqual(outRows.map((r) => r.project_handle), ['feat_fallback', 'obs_prom']);
    const fallback = intelDb.prepare(`SELECT featured_at FROM projects WHERE handle = 'feat_fallback'`).get() as { featured_at: string };
    assert.equal(fallback.featured_at, NOW_ISO, 'fallback detection must backfill featured_at');
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('128-4: delivery history supports the featured_pick filter via service and HTTP route', async () => {
  const fx = await startTestApp({
    env: { NODE_ENV: 'test', AUTH_SESSION_SALT: 'salt-127' },
    nowFn: () => NOW_MS,
  });
  try {
    const { appDb, intelDb } = fx.app.deps;
    seedUser(appDb, 'u_hist');
    const ch = createUserDeliveryChannel(appDb, 'u_hist', 'pro_personal', false, {
      name: 'History Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS);
    seedProject(intelDb, 'hist_feat', { grade: 'S' });
    seedProject(intelDb, 'hist_tracked', { grade: 'A' });

    const ins = appDb.prepare(`
      INSERT INTO delivery_outbox (channel_id, user_id, dedup_key, event_type, project_handle, priority, payload_json, deliver_after, status, attempts, created_at, sent_at)
      VALUES (?, 'u_hist', ?, ?, ?, 60, ?, ?, 'sent', 1, ?, ?)
    `);
    const payload = JSON.stringify({ web_notification: true, title: '✨ 项目精选', summary: '新入选精选的 S 级项目', action_url: '' });
    ins.run(ch.id, 'h:feat', 'featured_pick', 'hist_feat', payload, NOW_ISO, NOW_ISO, NOW_ISO);
    ins.run(ch.id, 'h:stage', 'campaign_stage_update', 'hist_tracked', payload, NOW_ISO, NOW_ISO, NOW_ISO);

    const all = listUserDeliveryHistory(appDb, intelDb, 'u_hist', { nowMs: NOW_MS, eventType: 'all' });
    assert.equal(all.items.length, 2);
    const featured = listUserDeliveryHistory(appDb, intelDb, 'u_hist', { nowMs: NOW_MS, eventType: 'featured_pick' });
    assert.equal(featured.items.length, 1, 'featured_pick filter must isolate the featured event');
    assert.equal(featured.items[0]!.event_type, 'featured_pick');
    assert.equal(featured.items[0]!.project_handle, 'hist_feat');
    const tracked = listUserDeliveryHistory(appDb, intelDb, 'u_hist', { nowMs: NOW_MS, eventType: 'tracked_update' });
    assert.equal(tracked.items.length, 1, 'existing tracked filter must be unaffected');
    assert.equal(tracked.items[0]!.event_type, 'campaign_stage_update');

    const cookie = createSession(appDb, 'u_hist', { env: { AUTH_SESSION_SALT: 'salt-127' }, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;
    const httpRes = await reqJson(fx.baseUrl, '/api/v1/delivery/history?limit=50&event_type=featured_pick', { cookie });
    assert.equal(httpRes.status, 200);
    const data = httpRes.json!.data as { items: Array<Record<string, unknown>> };
    assert.equal(data.items.length, 1);
    assert.equal(data.items[0]!.event_type, 'featured_pick');
    assert.equal(JSON.stringify(data).includes(HOOK_A), false, 'history API must never leak webhook URLs');
  } finally {
    await fx.app.close();
  }
});

test('128-5: frontend wiring — labeled settings button by the title, 4th filter tab, prefs toggle', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8');

  const pushView = read('apps/web/src/views/PushCenterView.tsx');
  assert.ok(pushView.includes('data-testid="push-settings-btn"'), 'settings button test hook required');
  assert.ok(pushView.includes('通知设置'), 'settings button must carry visible text');
  assert.ok(pushView.includes('⚙'), 'settings button must render the gear glyph inline with the text');
  assert.ok(pushView.includes("aria-label={pick('通知设置', 'Notification settings')}"), 'settings button aria-label required');
  assert.equal(pushView.includes("from 'lucide-react'"), false, 'the old icon-only gear import must be gone');
  assert.ok(
    pushView.indexOf("pick('通知提醒', 'Notifications')") < pushView.indexOf('data-testid="push-settings-btn"'),
    'settings button must sit next to (after) the 通知提醒 title',
  );
  assert.ok(
    pushView.indexOf('push-command-bar') < pushView.indexOf('data-testid="push-settings-btn"'),
    'settings button belongs to the title command bar, not the page top-right corner',
  );
  assert.equal(pushView.includes('justify-between'), false, 'title row must not push the button to the far right');
  assert.ok(pushView.includes('flex-wrap'), 'title row must wrap on mobile widths');
  assert.ok(pushView.includes('<NotificationPanel'), 'button must open the existing settings drawer');
  assert.ok(pushView.includes('只提醒你手动追踪的项目'));

  const history = read('apps/web/src/components/PushHistoryPanel.tsx');
  assert.ok(history.includes("id: 'featured_pick'"), 'featured filter tab required');
  assert.ok(history.includes("zh: '项目精选'"), 'featured tab label must be 项目精选');
  assert.ok(
    history.indexOf("id: 'milestone_alarm'") < history.indexOf("id: 'featured_pick'"),
    '项目精选 must be the last (4th) filter tab',
  );
  assert.ok(history.includes("eventType === 'featured_pick'"), 'featured event must get its own label/tone');
  assert.ok(history.includes('priority: 2'), 'featured rows must not be treated as urgent');

  const prefsForm = read('apps/web/src/components/DeliveryPreferencesForm.tsx');
  assert.ok(prefsForm.includes('featured_project_alert'), 'rules form must edit the featured opt-in');
  assert.ok(prefsForm.includes('prefs-featured-pick-'), 'featured opt-in test hook required');
  assert.ok(prefsForm.includes('精选项目提醒'), 'featured opt-in label required');
  assert.ok(prefsForm.includes('默认关闭'), 'label must state the default is off');

  const prefsLib = read('apps/web/src/lib/delivery-prefs.ts');
  assert.ok(prefsLib.includes('featured_project_alert'), 'draft/patch helper must carry the featured opt-in');
  assert.ok(prefsLib.includes('prefs.featured_project_alert === true'), 'absent pref must default to false');

  const outbox = read('apps/server/src/delivery/outbox.ts');
  assert.ok(outbox.includes("et === 'featured_pick'"), 'Feishu card style must label featured picks');
  assert.ok(outbox.includes("prefs.featured_project_alert === true"), 'dispatch must require the explicit opt-in');

  const guard = read('apps/server/src/delivery/pod4-push-guard.ts');
  assert.ok(guard.includes("event.eventType === 'featured_pick'"), 'featured pick must bypass only the tracking gate');
  assert.ok(guard.includes('isExplicitlyTrackedByUserForPush'), 'tracking hard gate must remain for all other events');
});

test('128-6: quality gates — touched files <= 400 lines, brand-safe and CDN-free', () => {
  const files = [
    'apps/web/src/views/PushCenterView.tsx',
    'apps/web/src/components/PushHistoryPanel.tsx',
    'apps/web/src/components/DeliveryPreferencesForm.tsx',
    'apps/web/src/components/NotificationPanel.tsx',
    'apps/web/src/lib/delivery-prefs.ts',
    'apps/web/src/types/wave13.ts',
    'apps/server/src/delivery/featured-project-alerts.ts',
    'apps/server/src/delivery/outbox.ts',
    'apps/server/src/delivery/channels-repo.ts',
    'apps/server/src/delivery/delivery-history.ts',
    'apps/server/src/delivery/pod4-push-guard.ts',
    'apps/server/src/scheduler-jobs-bootstrap.ts',
    'apps/server/src/routes/admin-pools.ts',
    'packages/db/src/v3-migrations.ts',
  ];
  const forbiddenBrandRe = new RegExp(`Alpha${'Radar'}`, 'i');
  const forbiddenCdnRe = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    const lines = content.split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines (> 400 limit)`);
    assert.equal(forbiddenCdnRe.test(content), false, `${rel} references external font CDN`);
    if (rel.startsWith('apps/web/')) {
      assert.equal(forbiddenBrandRe.test(content), false, `${rel} contains forbidden brand word`);
    }
  }
  for (const rel of [
    'apps/web/src/views/PushCenterView.tsx',
    'apps/web/src/components/PushHistoryPanel.tsx',
    'apps/web/src/components/DeliveryPreferencesForm.tsx',
    'apps/web/src/lib/delivery-prefs.ts',
  ]) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    assert.equal(forbiddenBrandRe.test(content), false, `${rel} contains forbidden brand word`);
  }
  const alertsSrc = fs.readFileSync(path.resolve('apps/server/src/delivery/featured-project-alerts.ts'), 'utf8');
  assert.equal(/console\.(?:log|info|warn|error|debug)\s*\(/.test(alertsSrc), false, 'featured alerts module must not log');
  assert.ok(alertsSrc.includes('LIMIT ?'), 'featured scan must stay bounded with an explicit LIMIT');
});
