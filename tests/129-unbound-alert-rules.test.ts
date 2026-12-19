// pragma: allow-secret (synthetic test fixtures only — zero real credentials)
/**
 * Test 129 — Unbound-channel alert rules & 精选项目提醒 switch.
 * Covers:
 *  1. With NO Feishu/TG channel, `PATCH /api/v1/delivery/preferences` still saves the unified rules
 *     as user-level defaults (`user_delivery_pref_defaults`) and `GET` echoes them back.
 *  2. Channels created later (Feishu webhook, custom TG bot, official TG one-click bind) inherit
 *     those defaults — including `alert_prefs.featured_project_alert = true`, quiet hours, digest.
 *  3. Bound-channel behaviour is unchanged (all channels written, per-channel scope/cap preserved)
 *     and a channel created without saved defaults keeps the built-in defaults.
 *  4. `featured_pick` never dispatches while the pref is off or nothing is bound.
 *  5. Frontend wiring: rules always visible, unbound hint, clickable 项目精选 empty-state entry.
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
  enqueueDeliveryEvent,
  listUserDeliveryChannels,
  parseAlertPrefs,
} from '../apps/server/src/delivery/outbox.js';
import { updateAllUserDeliveryPrefs } from '../apps/server/src/delivery/unified-rules.js';
import {
  ensureUserPrefDefaultsTable,
  findUserPrefDefaults,
  readUserPrefDefaultsDto,
} from '../apps/server/src/delivery/user-pref-defaults.js';
import { initTelegramBind, handleOfficialTelegramUpdate } from '../apps/server/src/delivery/official-tg-bot.js';
import {
  buildDeliveryPrefsPatch,
  initialDeliveryPrefsDraft,
  prefDefaultsToSource,
  UNBOUND_PREFS_KEY,
} from '../apps/web/src/lib/delivery-prefs.ts';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const HOOK_A = 'https://open.feishu.cn/open-apis/bot/v2/hook/unbound-a-aaaa1111';
const HOOK_B = 'https://open.feishu.cn/open-apis/bot/v2/hook/unbound-b-bbbb2222';
const TG_TOKEN = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij';
const NOW_ISO = '2026-12-18T06:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function seedUser(appDb: DatabaseSync, id: string, plan: 'free' | 'pro_personal' = 'pro_personal') {
  appDb.prepare(
    `INSERT INTO users (id, email, display_name, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
     VALUES (?, ?, ?, 'member', ?, '', ?, ?, ?)`,
  ).run(id, `${id}@test.local`, id, plan, NOW_ISO, NOW_ISO, NOW_ISO);
}

function countOutbox(appDb: DatabaseSync, eventType: string): number {
  const row = appDb.prepare(`SELECT COUNT(*) AS c FROM delivery_outbox WHERE event_type = ?`).get(eventType) as { c: number };
  return Number(row.c || 0);
}

test('129-1: no bound channel — preferences save as user-level defaults and echo back', () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_unbound');
    assert.equal(listUserDeliveryChannels(appDb, 'u_unbound', NOW_MS).length, 0, 'fixture user starts with zero channels');

    const saved = updateAllUserDeliveryPrefs(appDb, 'u_unbound', {
      quiet_hours_start: '22:15',
      quiet_hours_end: '07:10',
      daily_digest_time: '08:05',
      bypass_quiet_for_critical: false,
      alert_prefs: { tracked_new_stage: false, featured_project_alert: true, scam_alert: true },
    }, NOW_MS);

    assert.equal(saved.updated, 0, 'no channel rows to update');
    assert.deepEqual(saved.channels, [], 'no channels returned for an unbound user');
    assert.equal(saved.has_channels, false);
    assert.ok(saved.defaults, 'defaults payload must be returned so the form can re-render');
    assert.equal(saved.defaults?.quiet_hours_start, '22:15');
    assert.equal(saved.defaults?.quiet_hours_end, '07:10');
    assert.equal(saved.defaults?.daily_digest_time, '08:05');
    assert.equal(saved.defaults?.bypass_quiet_for_critical, false);
    assert.equal(saved.defaults?.alert_prefs?.featured_project_alert, true, 'the featured opt-in must persist');
    assert.equal(saved.defaults?.alert_prefs?.tracked_new_stage, false);

    const row = findUserPrefDefaults(appDb, 'u_unbound');
    assert.ok(row, 'user_delivery_pref_defaults row must exist');
    assert.equal(row?.user_id, 'u_unbound');
    assert.equal(JSON.parse(String(row?.alert_prefs_json)).featured_project_alert, true, 'persisted JSON carries the opt-in');

    // Re-reading (a fresh GET) returns the same values — no clobbering on the second save.
    const reread = readUserPrefDefaultsDto(appDb, 'u_unbound');
    assert.equal(reread?.alert_prefs?.featured_project_alert, true);
    assert.equal(reread?.quiet_hours_start, '22:15');

    const second = updateAllUserDeliveryPrefs(appDb, 'u_unbound', {
      alert_prefs: { tracked_ddl_1h: false },
    }, NOW_MS + 1000);
    assert.equal(second.defaults?.alert_prefs?.featured_project_alert, true, 'partial save keeps the featured opt-in');
    assert.equal(second.defaults?.alert_prefs?.tracked_ddl_1h, false);
    assert.equal(second.defaults?.quiet_hours_start, '22:15', 'partial save keeps quiet hours');

    // Invalid values are still rejected before anything is written.
    assert.throws(() => updateAllUserDeliveryPrefs(appDb, 'u_unbound', { quiet_hours_start: '25:99' }, NOW_MS + 2000));
    assert.equal(readUserPrefDefaultsDto(appDb, 'u_unbound')?.quiet_hours_start, '22:15');

    // No channels yet → no featured_pick dispatch (normal, not a bug).
    const enq = enqueueDeliveryEvent(appDb, {
      dedupKey: 'featured_pick:unbound_proj', eventType: 'featured_pick', projectHandle: 'unbound_proj',
      titleZh: '项目精选', titleEn: 'Featured', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 3000,
    });
    assert.equal(enq.enqueued, 0, 'unbound users receive no push');
    assert.equal(countOutbox(appDb, 'featured_pick'), 0);
  } finally {
    appDb.close();
  }
});

test('129-2: a channel created later inherits saved defaults incl. featured_project_alert=true', async () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const env = { OFFICIAL_TG_BOT_USERNAME: 'reson_test_bot' };
  try {
    seedUser(appDb, 'u_inherit');
    seedUser(appDb, 'u_no_defaults');
    seedUser(appDb, 'u_free_inherit', 'free');

    // Save defaults while NOTHING is bound.
    updateAllUserDeliveryPrefs(appDb, 'u_inherit', {
      quiet_hours_start: '21:40',
      quiet_hours_end: '06:20',
      daily_digest_time: '07:55',
      bypass_quiet_for_critical: false,
      alert_prefs: { featured_project_alert: true, tracked_rule_change: false },
    }, NOW_MS);

    // 1) Feishu webhook created without explicit rules inherits the saved defaults.
    const feishu = createUserDeliveryChannel(appDb, 'u_inherit', 'pro_personal', false, {
      name: 'Inherited Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
    }, NOW_MS + 1000);
    assert.equal(feishu.quiet_hours_start, '21:40');
    assert.equal(feishu.quiet_hours_end, '06:20');
    assert.equal(feishu.daily_digest_time, '07:55');
    assert.equal(feishu.bypass_quiet_for_critical, false);
    assert.equal(feishu.alert_prefs?.featured_project_alert, true, 'featured opt-in must be inherited');
    assert.equal(feishu.alert_prefs?.tracked_rule_change, false);
    assert.equal(feishu.alert_prefs?.scam_alert, true, 'untouched prefs keep conservative defaults');

    // 2) Custom Telegram bot inherits too.
    const customTg = createUserDeliveryChannel(appDb, 'u_inherit', 'pro_personal', false, {
      name: 'Inherited TG', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '99887766' },
    }, NOW_MS + 2000);
    assert.equal(customTg.quiet_hours_start, '21:40');
    assert.equal(customTg.alert_prefs?.featured_project_alert, true);

    // 3) Official Telegram one-click bind inherits as well.
    const init = initTelegramBind(appDb, 'u_inherit', { nowMs: NOW_MS + 3000, env });
    const bound = await handleOfficialTelegramUpdate(appDb, {
      message: { text: `/start bind_${init.token}`, chat: { id: 6001 }, from: { id: 9001, username: 'inherit_tg', first_name: 'Inherit' } },
    }, { dryRun: true, nowMs: NOW_MS + 4000, env });
    assert.equal(bound.action, 'bound');
    const official = listUserDeliveryChannels(appDb, 'u_inherit', NOW_MS + 5000)
      .find((c) => c.id === `ch_tg_official_u_inherit`);
    assert.ok(official, 'official channel row must exist');
    assert.equal(official?.quiet_hours_start, '21:40', 'official bind must inherit quiet hours');
    assert.equal(official?.quiet_hours_end, '06:20');
    assert.equal(official?.daily_digest_time, '07:55');
    assert.equal(official?.bypass_quiet_for_critical, false);
    assert.equal(official?.alert_prefs?.featured_project_alert, true, 'official bind must inherit the featured opt-in');

    // Explicit creation input still wins over saved defaults (fresh user: Pro allows 2 custom channels).
    seedUser(appDb, 'u_explicit');
    updateAllUserDeliveryPrefs(appDb, 'u_explicit', {
      quiet_hours_start: '21:40', quiet_hours_end: '06:20', daily_digest_time: '07:55',
      alert_prefs: { featured_project_alert: true },
    }, NOW_MS);
    const explicit = createUserDeliveryChannel(appDb, 'u_explicit', 'pro_personal', false, {
      name: 'Explicit', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_B },
      quiet_hours_start: '23:00', quiet_hours_end: '07:00', daily_digest_time: '10:00',
      alert_prefs: { featured_project_alert: false },
    }, NOW_MS + 6000);
    assert.equal(explicit.quiet_hours_start, '23:00');
    assert.equal(explicit.daily_digest_time, '10:00');
    assert.equal(explicit.alert_prefs?.featured_project_alert, false);

    // A user who never saved defaults keeps the built-in unified defaults.
    const plain = createUserDeliveryChannel(appDb, 'u_no_defaults', 'pro_personal', false, {
      name: 'Plain', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_B },
    }, NOW_MS + 7000);
    assert.equal(plain.quiet_hours_start, '23:30');
    assert.equal(plain.quiet_hours_end, '08:00');
    assert.equal(plain.daily_digest_time, '09:00');
    assert.equal(plain.bypass_quiet_for_critical, true);
    assert.equal(plain.alert_prefs?.featured_project_alert, false, 'featured picks stay opt-in (off) without defaults');
    assert.equal(findUserPrefDefaults(appDb, 'u_no_defaults'), undefined, 'no defaults row is fabricated');
  } finally {
    appDb.close();
  }
});

test('129-3: bound-channel behaviour unchanged; defaults stay aligned for later channels', () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_bound');
    const ch = createUserDeliveryChannel(appDb, 'u_bound', 'pro_personal', false, {
      name: 'Bound Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      push_scope: 'all', daily_push_cap: 9, quiet_hours_start: '22:00', quiet_hours_end: '06:30',
    }, NOW_MS);

    const bulk = updateAllUserDeliveryPrefs(appDb, 'u_bound', {
      quiet_hours_start: '20:45',
      quiet_hours_end: '05:15',
      daily_digest_time: '08:45',
      alert_prefs: { featured_project_alert: true, tracked_new_stage: false },
    }, NOW_MS + 1000);
    assert.equal(bulk.updated, 1, 'the bound channel is written');
    assert.equal(bulk.has_channels, true);
    const saved = bulk.channels.find((c) => c.id === ch.id);
    assert.equal(saved?.quiet_hours_start, '20:45');
    assert.equal(saved?.daily_digest_time, '08:45');
    assert.equal(saved?.alert_prefs?.featured_project_alert, true);
    assert.equal(saved?.alert_prefs?.tracked_new_stage, false);
    assert.equal(saved?.push_scope, 'all', 'push_scope must survive the unified save');
    assert.equal(saved?.daily_push_cap, 9, 'daily_push_cap must survive the unified save');

    // Defaults mirror the last save, so a channel bound afterwards inherits it.
    const later = createUserDeliveryChannel(appDb, 'u_bound', 'pro_personal', false, {
      name: 'Later TG', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '11223344' },
    }, NOW_MS + 2000);
    assert.equal(later.quiet_hours_start, '20:45');
    assert.equal(later.daily_digest_time, '08:45');
    assert.equal(later.alert_prefs?.featured_project_alert, true);

    // Opting back out propagates to both the channel and the defaults.
    const off = updateAllUserDeliveryPrefs(appDb, 'u_bound', {
      alert_prefs: { featured_project_alert: false },
    }, NOW_MS + 3000);
    assert.equal(off.channels.find((c) => c.id === ch.id)?.alert_prefs?.featured_project_alert, false);
    assert.equal(off.defaults?.alert_prefs?.featured_project_alert, false);
  } finally {
    appDb.close();
  }
});

test('129-4: featured_pick only dispatches for opted-in bound users (off = no push)', () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_off');
    seedUser(appDb, 'u_on');
    // u_off saves defaults with the featured pref OFF, then binds a channel.
    updateAllUserDeliveryPrefs(appDb, 'u_off', { alert_prefs: { featured_project_alert: false } }, NOW_MS);
    const offCh = createUserDeliveryChannel(appDb, 'u_off', 'pro_personal', false, {
      name: 'Off', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A }, push_scope: 'all',
    }, NOW_MS + 500);
    updateAllUserDeliveryPrefs(appDb, 'u_on', { alert_prefs: { featured_project_alert: true } }, NOW_MS);
    const onCh = createUserDeliveryChannel(appDb, 'u_on', 'pro_personal', false, {
      name: 'On', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_B }, push_scope: 'all',
    }, NOW_MS + 500);
    assert.equal(offCh.alert_prefs?.featured_project_alert, false);
    assert.equal(onCh.alert_prefs?.featured_project_alert, true);

    const res = enqueueDeliveryEvent(appDb, {
      dedupKey: 'featured_pick:inherit_proj', eventType: 'featured_pick', projectHandle: 'inherit_proj',
      titleZh: '项目精选 · Inherit', titleEn: 'Featured · Inherit', summaryZh: '摘要', summaryEn: 'Sum',
      targetUserIds: ['u_off', 'u_on'], nowMs: NOW_MS + 2000,
    });
    assert.equal(res.enqueued, 1, 'only the opted-in user receives the featured pick');
    const rows = appDb.prepare(`SELECT user_id FROM delivery_outbox WHERE event_type = 'featured_pick'`).all() as Array<{ user_id: string }>;
    assert.deepEqual(rows.map((r) => r.user_id), ['u_on']);

    // parseAlertPrefs stays opt-in: only an explicit boolean true enables it.
    assert.equal(parseAlertPrefs('{}').featured_project_alert, false);
    assert.equal(parseAlertPrefs('{"featured_project_alert":true}').featured_project_alert, true);
  } finally {
    appDb.close();
  }
});

test('129-5: HTTP routes echo preferences without channels and save them', async () => {
  const env: Record<string, string> = {
    NODE_ENV: 'test',
    AUTH_SESSION_SALT: 'salt-129',
    OFFICIAL_TG_BOT_USERNAME: 'reson_test_bot',
  };
  const fx = await startTestApp({ env, nowFn: () => NOW_MS });
  try {
    seedUser(fx.app.deps.appDb, 'u_route_unbound', 'free');
    const cookie = createSession(fx.app.deps.appDb, 'u_route_unbound', { env, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;

    const before = await reqJson(fx.baseUrl, '/api/v1/delivery/channels', { cookie });
    assert.equal(before.status, 200);
    const beforeData = before.json!.data as Record<string, unknown>;
    assert.deepEqual(beforeData.items, [], 'unbound user has no channels');
    const initialDefaults = beforeData.pref_defaults as Record<string, unknown>;
    assert.equal(initialDefaults?.quiet_hours_start, '23:30', 'built-in unified defaults echo before the first save');
    assert.equal(initialDefaults?.daily_digest_time, '09:00');
    assert.equal(beforeData.pref_defaults_saved, false, 'no saved defaults row yet');
    assert.equal((initialDefaults?.alert_prefs as Record<string, unknown>)?.featured_project_alert, false, 'featured opt-in starts OFF');

    const save = await reqJson(fx.baseUrl, '/api/v1/delivery/preferences', {
      method: 'PATCH',
      cookie,
      body: {
        quiet_hours_start: '23:00', quiet_hours_end: '07:30', daily_digest_time: '08:30',
        alert_prefs: { featured_project_alert: true, tracked_new_stage: true, tracked_rule_change: true, tracked_ddl_1h: true, scam_alert: true },
      },
    });
    assert.equal(save.status, 200);
    const saveData = save.json!.data as Record<string, unknown>;
    assert.equal(saveData.updated, 0);
    assert.equal((saveData.defaults as Record<string, unknown>)?.quiet_hours_start, '23:00');

    const prefs = await reqJson(fx.baseUrl, '/api/v1/delivery/preferences', { cookie });
    assert.equal(prefs.status, 200);
    const prefsData = prefs.json!.data as Record<string, unknown>;
    assert.equal(prefsData.has_channels, false);
    const echo = prefsData.preferences as Record<string, unknown>;
    assert.equal(echo?.quiet_hours_start, '23:00');
    assert.equal(echo?.daily_digest_time, '08:30');
    assert.equal((echo?.alert_prefs as Record<string, unknown>)?.featured_project_alert, true);

    const after = await reqJson(fx.baseUrl, '/api/v1/delivery/channels', { cookie });
    const afterData = after.json!.data as Record<string, unknown>;
    const defaults = afterData.pref_defaults as Record<string, unknown>;
    assert.equal(defaults?.quiet_hours_start, '23:00', 'channels response carries defaults for the form');
    assert.equal((defaults?.alert_prefs as Record<string, unknown>)?.featured_project_alert, true);
    assert.equal(JSON.stringify(afterData).includes(HOOK_A), false, 'no webhook leak in the channels payload');
  } finally {
    await fx.app.close();
  }
});

test('129-6: frontend wiring — rules always visible, unbound hint, clickable 项目精选 entry', () => {
  const read = (rel: string) => fs.readFileSync(path.resolve(rel), 'utf8');

  const panel = read('apps/web/src/components/NotificationPanel.tsx');
  assert.ok(panel.includes('notification-settings-rules'), 'rules card must exist for bound and unbound users');
  assert.equal(panel.includes('绑定通知渠道后可调整提醒规则'), false, 'the old "rules hidden until bound" hint must be gone');
  assert.ok(panel.includes('prefDefaultsToSource'), 'unbound users render the form from saved defaults');
  assert.ok(panel.includes('UNBOUND_PREFS_KEY'), 'unbound form needs a stable key');
  assert.ok(panel.includes('unbound={!rulesChannel}'), 'unbound flag must be passed to the form');
  assert.ok(panel.includes('focusRules'), 'drawer must support focusing the rules section');
  assert.ok(panel.includes('notification-rules-section'), 'rules section anchor required for scrolling');

  const form = read('apps/web/src/components/DeliveryPreferencesForm.tsx');
  assert.ok(form.includes('还没开启通知渠道 —— 设置会先保存，开启浏览器桌面通知或绑定飞书群后生效'), 'explicit unbound hint required');
  assert.ok(form.includes('prefs-unbound-hint'), 'unbound hint test hook required');
  assert.ok(form.includes('prefs-featured-pick-'), 'featured opt-in toggle must stay');
  assert.ok(form.includes('精选项目提醒'), 'featured opt-in label must stay');
  assert.ok(form.includes('默认关闭'), 'label must state the default is off');

  const history = read('apps/web/src/components/PushHistoryPanel.tsx');
  assert.ok(history.includes('push-empty-open-rules'), 'empty state needs a clickable entry');
  assert.ok(history.includes('开启「精选项目提醒」'), 'entry must name the 精选项目提醒 switch');
  assert.ok(history.includes('onOpenAlertRules'), 'entry must open the settings drawer');
  assert.ok(history.indexOf('onOpenAlertRules') > 0, 'handler must be wired');

  const view = read('apps/web/src/views/PushCenterView.tsx');
  assert.ok(view.includes('onOpenAlertRules={() => openSettings(true)}'), 'empty-state entry opens the drawer with rules focused');
  assert.ok(view.includes('focusRules={settingsFocusRules}'), 'drawer receives the focus flag');

  const apiDelivery = read('apps/web/src/lib/api-delivery.ts');
  assert.ok(apiDelivery.includes('pref_defaults'), 'channels API adapter must expose saved defaults');

  const prefsLib = read('apps/web/src/lib/delivery-prefs.ts');
  assert.ok(prefsLib.includes('prefDefaultsToSource'), 'defaults adapter required');
  assert.ok(prefsLib.includes('UNBOUND_PREFS_KEY'), 'unbound key required');

  // Draft/patch round-trip works off defaults alone (no channel object needed).
  const source = prefDefaultsToSource({
    quiet_hours_start: '22:00', quiet_hours_end: '06:00', bypass_quiet_for_critical: true,
    alert_prefs: { tracked_new_stage: true, tracked_rule_change: true, tracked_ddl_1h: true, scam_alert: true, featured_project_alert: true },
    daily_digest_time: '07:30',
  });
  const draft = initialDeliveryPrefsDraft(source);
  assert.equal(draft.featured_project_alert, true);
  assert.equal(draft.quietStart, '22:00');
  assert.equal(draft.digestTime, '07:30');
  const patch = buildDeliveryPrefsPatch(source, { ...draft, featured_project_alert: false });
  assert.equal(patch.alert_prefs.featured_project_alert, false);
  for (const forbidden of ['push_scope', 'watchlist_only', 'daily_push_cap', 'label', 'enabled']) {
    assert.equal(forbidden in (patch as unknown as Record<string, unknown>), false, `patch must not include ${forbidden}`);
  }
  assert.equal(UNBOUND_PREFS_KEY.length > 0, true);
});

test('129-7: quality gates — touched files <= 400 lines, brand-safe, no unbounded query', () => {
  const files = [
    'apps/server/src/delivery/alert-prefs.ts',
    'apps/server/src/delivery/user-pref-defaults.ts',
    'apps/server/src/delivery/unified-rules.ts',
    'apps/server/src/delivery/channels-repo.ts',
    'apps/server/src/delivery/official-tg-bot.ts',
    'apps/server/src/routes/delivery.ts',
    'packages/db/src/v3-migrations.ts',
    'apps/web/src/components/NotificationPanel.tsx',
    'apps/web/src/components/DeliveryPreferencesForm.tsx',
    'apps/web/src/components/PushHistoryPanel.tsx',
    'apps/web/src/views/PushCenterView.tsx',
    'apps/web/src/lib/delivery-prefs.ts',
    'apps/web/src/lib/api-delivery.ts',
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

  const defaultsSrc = fs.readFileSync(path.resolve('apps/server/src/delivery/user-pref-defaults.ts'), 'utf8');
  assert.equal(/console\.(?:log|info|warn|error|debug)\s*\(/.test(defaultsSrc), false, 'defaults module must not log');
  assert.ok(defaultsSrc.includes('LIMIT 1'), 'defaults read must be a bounded single-row lookup');
  assert.ok(defaultsSrc.includes('CREATE TABLE IF NOT EXISTS'), 'idempotent migration required');

  const migration = fs.readFileSync(path.resolve('packages/db/src/v3-migrations.ts'), 'utf8');
  assert.ok(migration.includes('user_delivery_pref_defaults'), 'app.db migration must create the defaults table');

  // The defaults table is created at boot for both fresh and existing databases.
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const exists = appDb
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='user_delivery_pref_defaults' LIMIT 1`)
      .get();
    assert.ok(exists, 'user_delivery_pref_defaults must exist after openDualDatabases');
    assert.doesNotThrow(() => ensureUserPrefDefaultsTable(appDb), 'table creation must be idempotent');
  } finally {
    appDb.close();
  }

  // Guard against a stale type import in the form (it now accepts a defaults-shaped source).
  const form = fs.readFileSync(path.resolve('apps/web/src/components/DeliveryPreferencesForm.tsx'), 'utf8');
  assert.equal(form.includes('type DeliveryChannel }'), false, 'form must not require a full channel');
  assert.ok(form.includes('DeliveryPrefsSource'), 'form must accept the defaults-shaped source');
});
