// pragma: allow-secret (synthetic test fixtures only — zero real credentials)
/**
 * Test 124 — Notifications & Delivery Push Remediation Regression Suite.
 * Covers:
 *  1. Mainnet launch alerts require explicit per-user chain subscription; disabled channels/prefs never enqueue.
 *  2. Preference saves never clobber `scam_alert` / `daily_digest_time` / `push_scope` / `daily_push_cap`;
 *     custom quiet hours & digest toggle helpers + frontend wiring assertions.
 *  3. Official Telegram Bot binding works for Free (no custom quota), custom bot & Feishu remain Pro;
 *     custom Telegram config can be edited via PATCH, official binding is protected, unbind is scoped.
 *  4. Feishu signing secret support + AES-256-GCM at-rest encryption, transparent plaintext compatibility,
 *     idempotent migration, masked API output, fail-closed without key, zero credential logging.
 *  5. Ops kill switches (`ZERO_CHAIN_DEPLOY_ALERT_ENABLED`, `TG_GROUP_BROADCAST_ENABLED`) default ON.
 *  6. V3 hard gate regressions: untracked & muted projects never enqueue outbound delivery.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDualDatabases, UserProjectStateRepository } from '@reson/db';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { HttpError } from '../apps/server/src/middleware/envelope.js';
import { PLAN_QUOTAS } from '../apps/server/src/middleware/auth-context.js';
import {
  countUserCustomChannels,
  createUserDeliveryChannel,
  deliverPendingOutbox,
  enqueueDeliveryEvent,
  listUserDeliveryChannels,
  mergeAlertPrefs,
  parseAlertPrefs,
  sendTestDeliveryPush,
  updateUserDeliveryChannel,
} from '../apps/server/src/delivery/outbox.js';
import {
  decryptSecretValue,
  migrateUserDeliveryChannelSecrets,
  readChannelConfig,
} from '../apps/server/src/delivery/channel-secrets.js';
import {
  ensureUserLaunchAlertTable,
  getUserChainLaunchAlertSubscribed,
  setUserChainLaunchAlertSubscribed,
  syncMainnetReadinessOnce,
} from '../apps/server/src/domain/mainnet-readiness-service.js';
import {
  getTelegramBindStatus,
  handleOfficialTelegramUpdate,
  initTelegramBind,
  unbindTelegram,
  updateTelegramBindPreferences,
} from '../apps/server/src/delivery/official-tg-bot.js';
import {
  isTgGroupBroadcastEnabled,
  runTgGroupBroadcastTick,
} from '../apps/server/src/delivery/tg-group-broadcaster.js';
import { isZeroChainDeployAlertEnabled } from '../apps/server/src/radar/zero-chain-deploy-monitor.js';
import { updateAllUserDeliveryPrefs } from '../apps/server/src/delivery/unified-rules.js';
import {
  buildDeliveryPrefsPatch,
  initialDeliveryPrefsDraft,
} from '../apps/web/src/lib/delivery-prefs.ts';
import type { DeliveryChannel } from '../apps/web/src/types/api';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const HOOK_A = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-a-aaaa1111';
const HOOK_B = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-b-bbbb2222';
const HOOK_C = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-c-cccc3333';
const HOOK_D = 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-d-dddd4444';
const TG_TOKEN = '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij';
const NOW_ISO = '2026-12-05T04:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

function seedUser(
  appDb: ReturnType<typeof openDualDatabases>['appDb'],
  id: string,
  plan: 'free' | 'pro_personal' | 'pro_curator' = 'pro_personal',
  role: 'member' | 'owner' = 'member',
) {
  appDb.prepare(
    `INSERT INTO users (id, email, display_name, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
     VALUES (?, ?, ?, ?, ?, '', ?, ?, ?)`,
  ).run(id, `${id}@test.local`, id, role, plan, NOW_ISO, NOW_ISO, NOW_ISO);
}

function mockReadinessFetch(opts: { zeroLive?: boolean } = {}): typeof globalThis.fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (url.includes('chainid.network/chains_mini.json')) {
      return new Response(JSON.stringify([{ chainId: 9134, name: 'GIWA Mainnet', rpc: [] }]), { status: 200 });
    }
    if (url.includes('crt.sh')) {
      return new Response(
        JSON.stringify(url.includes('zero.layerzero.network')
          ? [{ name_value: 'dashboard.mainnet.zero.layerzero.network', entry_timestamp: '2026-11-30T02:34:00Z' }]
          : []),
        { status: 200 },
      );
    }
    if (url.includes('mainnet.evm.zero.layerzero.network')) return new Response('Forbidden', { status: 403 });
    if (url.includes('rpc.zero.layerzero.network') && opts.zeroLive) {
      const body = String(init?.body || '');
      const result = body.includes('eth_blockNumber') ? '0x1234' : '0x80ea';
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result }), { status: 200 });
    }
    if (url.includes('staking.layerzero.network')) return new Response('<html>Staking Zero</html>', { status: 200 });
    if (url.includes('docs.layerzero.network/llms.txt')) return new Response('Zero chain docs section', { status: 200 });
    return new Response('Not Found', { status: 404 });
  }) as typeof globalThis.fetch;
}

test('124-1: mainnet_launch_alert stays retired; web_browser opt-in restored & guarded by manual tracking', async () => {
  const { intelDb, appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    for (const id of ['u_on', 'u_feishu']) seedUser(appDb, id);
    ensureUserLaunchAlertTable(appDb);

    // u_on subscribes via the user-facing helper: must NOT auto-create web_browser.
    setUserChainLaunchAlertSubscribed(appDb, 'u_on', 'zero', true, NOW_MS);
    assert.equal(getUserChainLaunchAlertSubscribed(appDb, 'u_on', 'zero'), true);
    const autoWeb = appDb.prepare(`SELECT COUNT(*) AS c FROM user_delivery_channels WHERE user_id = 'u_on' AND channel_type = 'web_browser'`).get() as { c: number };
    assert.equal(autoWeb.c, 0, 'subscribing must not auto-create web_browser channel');

    // Explicit opt-in web_browser channel is exposed and supports test push + tracked delivery.
    const webCh = createUserDeliveryChannel(appDb, 'u_on', 'pro_personal', false, {
      name: '浏览器桌面通知', channel_type: 'web_browser', config: {},
    }, NOW_MS);
    const listedOn = listUserDeliveryChannels(appDb, 'u_on', NOW_MS);
    assert.equal(listedOn.length, 1, 'explicitly enabled web_browser channel must be returned');
    assert.equal(listedOn[0]?.channel_type, 'web_browser');
    const webTest = await sendTestDeliveryPush(appDb, 'u_on', { channelId: webCh.id, nowMs: NOW_MS });
    assert.equal(webTest.sent, true);
    assert.equal(webTest.channel_type, 'web_browser');

    // u_feishu has an enabled Feishu channel + chain subscription.
    const feishu = createUserDeliveryChannel(appDb, 'u_feishu', 'pro_personal', false, {
      name: 'Sub Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
    }, NOW_MS);
    appDb.prepare(`INSERT INTO user_chain_launch_alerts (user_id, chain_slug, subscribed, updated_at) VALUES ('u_feishu','zero',1,?)`).run(NOW_ISO);

    // Baseline zero snapshot at step 4.
    const run1 = await syncMainnetReadinessOnce({
      intelDb, appDb, fetchFn: mockReadinessFetch({ zeroLive: false }), nowFn: () => NOW_MS, slugs: ['zero'],
    });
    assert.equal(run1.alerts_enqueued, 0);
    assert.equal(run1.statuses.zero, 4);

    // Zero reaches public mainnet step 5 -> readiness snapshot advances, but mainnet_launch_alert never dispatches.
    const run2 = await syncMainnetReadinessOnce({
      intelDb, appDb, fetchFn: mockReadinessFetch({ zeroLive: true }), nowFn: () => NOW_MS + 60_000, slugs: ['zero'],
    });
    assert.equal(run2.statuses.zero, 5);
    assert.equal(run2.alerts_enqueued, 0, 'mainnet_launch_alert dispatch is retired');
    const mainnetRows = appDb.prepare(`SELECT COUNT(*) AS c FROM delivery_outbox WHERE event_type = 'mainnet_launch_alert'`).get() as { c: number };
    assert.equal(mainnetRows.c, 0);

    // Defense-in-depth: direct targeted enqueue of mainnet_launch_alert also never enqueues.
    const direct = enqueueDeliveryEvent(appDb, {
      dedupKey: 'mainnet_direct_retired', eventType: 'mainnet_launch_alert', projectHandle: '__chain:zero',
      titleZh: 'Zero 新链进展', titleEn: 'Zero Launch', summaryZh: '摘要', summaryEn: 'Sum', intelDb,
      targetUserIds: ['u_feishu'], nowMs: NOW_MS + 120_000,
    });
    assert.equal(direct.enqueued, 0);
    assert.equal(direct.reason, 'event_type_retired');

    // Supported tracked alerts still dispatch to Feishu, and u_on (not tracking sub_proj) receives 0 even with web_browser enabled.
    intelDb.prepare(`INSERT INTO projects (handle, display_name, pool_tier, grade, first_seen_at, created_at, updated_at) VALUES ('sub_proj', 'SubProj', 'featured', 'A', ?, ?, ?)`).run(NOW_ISO, NOW_ISO, NOW_ISO);
    new UserProjectStateRepository(appDb).upsertState('u_feishu', 'sub_proj', { workState: 'tracking', progressCapsule: 'watching', nowIso: NOW_ISO });
    const trackedRes = enqueueDeliveryEvent(appDb, {
      dedupKey: 'sub_proj:tracked:1', eventType: 'campaign_stage_update', projectHandle: 'sub_proj', intelDb,
      titleZh: '新阶段开放', titleEn: 'Stage open', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 130_000,
    });
    assert.equal(trackedRes.enqueued, 1);
    const rows = appDb.prepare(`SELECT channel_id FROM delivery_outbox WHERE dedup_key = 'sub_proj:tracked:1'`).all() as Array<{ channel_id: string }>;
    assert.deepEqual(rows.map((r) => r.channel_id), [feishu.id], 'only explicitly tracking user may receive alerts');
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('124-2: unified rules save applies to all channels, new-channel defaults & simplified UI wiring', () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    assert.equal(parseAlertPrefs('{}').scam_alert, true, 'scam_alert default must stay conservative true');
    assert.equal(mergeAlertPrefs('{"scam_alert":true}', { tracked_new_stage: false }).scam_alert, true);

    seedUser(appDb, 'u_pref');
    const ch = createUserDeliveryChannel(appDb, 'u_pref', 'pro_personal', false, {
      name: 'Pref Channel', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
      push_scope: 'all', daily_push_cap: 9, daily_digest_time: '07:45',
      quiet_hours_start: '22:00', quiet_hours_end: '06:30',
      alert_prefs: { tracked_new_stage: true, tracked_rule_change: true, tracked_ddl_1h: true, scam_alert: true, mainnet_launch_alert: true },
    }, NOW_MS);
    const updated = updateUserDeliveryChannel(appDb, 'u_pref', ch.id, {
      alert_prefs: { tracked_rule_change: false },
      quiet_hours_start: '23:15',
      quiet_hours_end: '07:05',
    }, NOW_MS + 1000);
    assert.equal(updated.alert_prefs?.scam_alert, true, 'saving prefs must not force scam_alert false');
    assert.equal(updated.alert_prefs?.tracked_rule_change, false);
    assert.equal(updated.daily_digest_time, '07:45', 'daily_digest_time must be preserved when omitted');
    assert.equal(updated.push_scope, 'all', 'push_scope must not be silently overwritten');
    assert.equal(updated.daily_push_cap, 9, 'daily_push_cap must be preserved');
    assert.equal(updated.quiet_hours_start, '23:15');
    assert.equal(updated.quiet_hours_end, '07:05');

    // New channel inherits unified defaults when rules are omitted: quiet 23:30–08:00, digest 09:00, all 4 alerts on.
    const tgCh = createUserDeliveryChannel(appDb, 'u_pref', 'pro_personal', false, {
      name: 'Pref TG Bot', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '12345678' },
    }, NOW_MS + 1500);
    assert.equal(tgCh.quiet_hours_start, '23:30');
    assert.equal(tgCh.quiet_hours_end, '08:00');
    assert.equal(tgCh.daily_digest_time, '09:00');
    assert.equal(tgCh.alert_prefs?.tracked_new_stage, true);
    assert.equal(tgCh.alert_prefs?.tracked_rule_change, true);
    assert.equal(tgCh.alert_prefs?.tracked_ddl_1h, true);
    assert.equal(tgCh.alert_prefs?.scam_alert, true);

    // Enabled web_browser channel also participates in unified rules save.
    const webCh = createUserDeliveryChannel(appDb, 'u_pref', 'pro_personal', false, {
      name: '浏览器桌面通知', channel_type: 'web_browser', config: {},
    }, NOW_MS);

    // Unified save writes rules to ALL active channels (Web Browser, Feishu, Telegram), preserving per-channel scope/cap/enabled.
    const bulk = updateAllUserDeliveryPrefs(appDb, 'u_pref', {
      quiet_hours_start: '21:15',
      quiet_hours_end: '05:45',
      daily_digest_time: '08:20',
      alert_prefs: { tracked_new_stage: false, tracked_rule_change: false, tracked_ddl_1h: true, scam_alert: true },
    }, NOW_MS + 2000);
    assert.equal(bulk.updated, 3, 'Web Browser, Feishu and Telegram channels must all be updated');
    assert.equal(bulk.channels.length, 3, 'all 3 channels must be returned');
    const bulkFeishu = bulk.channels.find((c) => c.id === ch.id);
    assert.equal(bulkFeishu?.quiet_hours_start, '21:15');
    assert.equal(bulkFeishu?.quiet_hours_end, '05:45');
    assert.equal(bulkFeishu?.daily_digest_time, '08:20');
    assert.equal(bulkFeishu?.alert_prefs?.tracked_new_stage, false);
    assert.equal(bulkFeishu?.alert_prefs?.tracked_rule_change, false);
    assert.equal(bulkFeishu?.alert_prefs?.tracked_ddl_1h, true);
    assert.equal(bulkFeishu?.alert_prefs?.scam_alert, true);
    assert.equal(bulkFeishu?.push_scope, 'all', 'push_scope must be preserved by unified save');
    assert.equal(bulkFeishu?.daily_push_cap, 9, 'daily_push_cap must be preserved by unified save');
    const bulkTg = bulk.channels.find((c) => c.id === tgCh.id);
    assert.equal(bulkTg?.quiet_hours_start, '21:15');
    assert.equal(bulkTg?.quiet_hours_end, '05:45');
    assert.equal(bulkTg?.daily_digest_time, '08:20');
    assert.equal(bulkTg?.alert_prefs?.tracked_rule_change, false);
    assert.equal(bulkTg?.alert_prefs?.scam_alert, true);
    const bulkWeb = bulk.channels.find((c) => c.id === webCh.id);
    assert.equal(bulkWeb?.quiet_hours_start, '21:15', 'web_browser channel must receive unified quiet hours');
    assert.equal(bulkWeb?.daily_digest_time, '08:20', 'web_browser channel must receive unified digest time');

    // Frontend pure helper: draft preserves persisted values, patch omits unrelated fields & retired mainnet pref.
    const channel = {
      id: 'c1', channel_type: 'feishu', label: 'x', target_masked: '', enabled: true, watchlist_only: false,
      push_scope: 'all', daily_push_cap: 9, quiet_hours_start: '22:00', quiet_hours_end: '06:30',
      bypass_quiet_for_critical: true,
      alert_prefs: { tracked_new_stage: true, tracked_rule_change: true, tracked_ddl_1h: true, scam_alert: true, mainnet_launch_alert: false },
      daily_digest_time: '07:45',
    } as DeliveryChannel;
    const draft = initialDeliveryPrefsDraft(channel);
    assert.equal(draft.scam_alert, true);
    assert.equal(draft.digestEnabled, true);
    assert.equal(draft.digestTime, '07:45');
    assert.equal(draft.quietStart, '22:00');
    assert.equal(draft.quietEnd, '06:30');
    assert.equal('mainnet_launch_alert' in draft, false, 'retired mainnet_launch_alert must not be in the settings draft');

    const patch = buildDeliveryPrefsPatch(channel, { ...draft, quietStart: '21:15', quietEnd: '05:45', digestTime: '08:20' });
    assert.equal(patch.quiet_hours_start, '21:15');
    assert.equal(patch.quiet_hours_end, '05:45');
    assert.equal(patch.daily_digest_time, '08:20');
    assert.equal(patch.alert_prefs.scam_alert, true);
    assert.equal('mainnet_launch_alert' in patch.alert_prefs, false, 'retired mainnet_launch_alert must not be emitted');
    for (const forbidden of ['push_scope', 'watchlist_only', 'daily_push_cap', 'label', 'enabled']) {
      assert.equal(forbidden in (patch as unknown as Record<string, unknown>), false, `form patch must not include ${forbidden}`);
    }
    assert.equal('push_scope' in patch.alert_prefs, false);
    assert.equal('daily_push_cap' in patch.alert_prefs, false);
    assert.equal(buildDeliveryPrefsPatch(channel, { ...draft, digestEnabled: false }).daily_digest_time, '');

    const emptyChannel = {
      ...channel, quiet_hours_start: '', quiet_hours_end: '', daily_digest_time: '', alert_prefs: undefined,
    } as unknown as DeliveryChannel;
    const emptyDraft = initialDeliveryPrefsDraft(emptyChannel);
    assert.equal(emptyDraft.scam_alert, true, 'absent scam_alert must default conservative true, never false');
    assert.equal(emptyDraft.digestEnabled, false, 'empty daily_digest_time stays disabled until user opts in');
    assert.equal(emptyDraft.digestTime, '09:00');
    assert.equal(emptyDraft.quietStart, '23:30');
    assert.equal(emptyDraft.quietEnd, '08:00');

    // Frontend wiring & policy assertions (source-level, no jsdom required).
    const prefsSrc = fs.readFileSync(path.resolve('apps/web/src/components/DeliveryPreferencesForm.tsx'), 'utf8');
    assert.equal(prefsSrc.includes('scam_alert: false'), false, 'form must never hardcode scam_alert false');
    assert.ok(prefsSrc.includes('prefs-scam-alert-'), 'visible scam_alert toggle required');
    assert.ok(prefsSrc.includes('prefs-quiet-start-') && prefsSrc.includes('prefs-quiet-end-'), 'custom quiet hours inputs required');
    assert.ok(prefsSrc.includes('prefs-digest-toggle-') && prefsSrc.includes('prefs-digest-time-'), 'daily digest toggle/time required');
    assert.ok(prefsSrc.includes('buildDeliveryPrefsPatch'), 'form must use the preserving patch helper');
    assert.ok(prefsSrc.includes('updateAllDeliveryPreferences'), 'form save must apply unified rules to all channels');
    assert.ok(prefsSrc.includes('只提醒你点过「追踪」的项目，未追踪不推送。'), 'single tracked-only sentence required');
    assert.equal(prefsSrc.includes('零打扰原则'), false, 'old long zero-spam paragraph must be removed');
    assert.equal(prefsSrc.includes('新链开闸提醒'), false, 'new-chain launch alert block must be removed');
    for (const label of ['新阶段开启', '时间改期与规则调整', '开抢与截止倒计时', '安全预警', '夜间免打扰', '每日追踪摘要', '保存通知设置']) {
      assert.ok(prefsSrc.includes(label), `rules form must keep ${label}`);
    }
    assert.equal(prefsSrc.includes('每日上限与推送范围保持不变'), false, 'old daily cap copy must be removed');

    const pushViewSrc = fs.readFileSync(path.resolve('apps/web/src/views/PushCenterView.tsx'), 'utf8');
    const notifPanelSrc = fs.readFileSync(path.resolve('apps/web/src/components/NotificationPanel.tsx'), 'utf8');
    assert.ok(pushViewSrc.includes('push-section-history'));
    assert.ok(pushViewSrc.includes('通知提醒'));
    assert.ok(pushViewSrc.includes("pick('通知', 'Notifications')"), 'notification list section title must be 通知');
    assert.equal(pushViewSrc.includes('消息记录'), false, 'old 消息记录 section title/copy must be removed');
    assert.equal(pushViewSrc.includes('sectionTitle'), false, 'numbered section badges must be removed');
    assert.ok(pushViewSrc.includes('push-settings-btn') && pushViewSrc.includes('通知设置'), 'notification page gear must open settings');
    assert.ok(pushViewSrc.includes('<NotificationPanel'), 'PushCenterView must mount the settings drawer/modal');
    assert.ok(pushViewSrc.includes('<PushHistoryPanel'), 'PushCenterView must render the notification list');
    assert.equal(pushViewSrc.includes('<PushChannelsPanel'), false, 'channels must not be flattened under the notification list');
    assert.equal(pushViewSrc.includes('<DeliveryPreferencesForm'), false, 'rules must not be flattened under the notification list');
    assert.equal(pushViewSrc.includes('push-section-channels'), false, 'channels section must live in settings, not on the page body');
    assert.equal(pushViewSrc.includes('push-section-rules'), false, 'rules section must live in settings, not on the page body');
    assert.ok(pushViewSrc.includes('提醒规则：只提醒你手动追踪的项目') === false, 'rules disclosure belongs to the settings panel');
    assert.ok(
      pushViewSrc.indexOf('data-testid="push-section-history"') < pushViewSrc.indexOf('<NotificationPanel'),
      'notification list must remain the page body with settings mounted separately',
    );
    assert.ok(notifPanelSrc.includes('notification-settings-channels') && notifPanelSrc.includes('<PushChannelsPanel'), 'settings view must host the Feishu/Telegram channel cards');
    assert.ok(notifPanelSrc.includes('notification-settings-rules') && notifPanelSrc.includes('提醒规则：只提醒你手动追踪的项目'), 'settings view must host the alert rules disclosure');
    assert.ok(notifPanelSrc.includes('useState(false)') && notifPanelSrc.includes('{showRules && ('), 'rules form must be collapsed by default and expand in place');
    assert.ok(notifPanelSrc.includes('notification-rules-toggle'), 'rules disclosure toggle required');
    assert.equal(notifPanelSrc.includes('绑定通知渠道后可调整提醒规则'), false, 'rules are no longer hidden behind a bound channel');
    assert.ok(notifPanelSrc.includes('unbound={!rulesChannel}'), 'unbound users must still render the rules form from saved defaults');
    assert.ok(notifPanelSrc.includes('<DeliveryPreferencesForm'), 'settings view must reuse the unified rules form');
    assert.ok(pushViewSrc.includes('只提醒你手动追踪的项目'));
    assert.equal(pushViewSrc.includes('选择要调整的通道'), false, 'channel selector for rules must be removed');
    assert.equal(notifPanelSrc.includes('网页桌面弹窗'), false);
    assert.equal(pushViewSrc.includes('提醒范围已锁定'), false);
    assert.equal(pushViewSrc.includes('站长运维通知'), false, 'old long scope paragraph must be removed');
    assert.equal(pushViewSrc.includes('24h 已达'), false, 'top 24h counter must be removed');
    assert.equal(pushViewSrc.includes('网页提醒运行中'), false);
    assert.equal(pushViewSrc.includes('桌面弹窗'), false);
    assert.equal(pushViewSrc.includes('push-center-test-btn'), false, 'top test button must be removed');
    assert.equal(pushViewSrc.includes('!isPro ? ('), false, 'authenticated Free users must not be blocked by a whole-page gate');
    assert.ok(pushViewSrc.includes('!isAuthed ? ('), 'guests still get sign-in gate');

    const pushPanelSrc = fs.readFileSync(path.resolve('apps/web/src/components/PushChannelsPanel.tsx'), 'utf8');
    assert.equal(pushPanelSrc.includes('feishuChannels[0]'), false, 'panel must render ALL Feishu channels, not only the first');
    assert.ok(pushPanelSrc.includes('feishuChannels.map'));
    assert.ok(pushPanelSrc.includes('web-browser-channel-card') && pushPanelSrc.includes('浏览器桌面通知'), 'Browser Desktop Alerts card must be restored');
    assert.ok(pushPanelSrc.includes('tg-coming-soon-card') && pushPanelSrc.includes('待开放'), 'Telegram must render as Coming Soon (待开放)');
    assert.equal(pushPanelSrc.includes('PushOfficialTelegramCard'), false, 'Telegram one-click bind card must be hidden while 待开放');
    assert.equal(pushPanelSrc.includes('tg-official-bind-btn'), false, 'Telegram bind button must be hidden');
    assert.equal(pushPanelSrc.includes('push-add-tg-toggle'), false, 'Telegram custom bot toggle must be hidden');
    assert.equal(pushPanelSrc.includes('推送偏好'), false, 'channel card rules button must be removed');
    assert.ok(pushPanelSrc.includes('把飞书群机器人 Webhook 粘进来，推送到你的群'));

    const rowSrc = fs.readFileSync(path.resolve('apps/web/src/components/PushChannelRow.tsx'), 'utf8');
    assert.equal(rowSrc.includes('推送偏好'), false, 'channel row rules button must be removed');

    const historySrc = fs.readFileSync(path.resolve('apps/web/src/components/PushHistoryPanel.tsx'), 'utf8');
    assert.ok(historySrc.includes("id: 'all'") && historySrc.includes("id: 'tracked_update'") && historySrc.includes("id: 'milestone_alarm'"));
    assert.equal(historySrc.includes("id: 'mainnet_launch_alert'"), false, 'mainnet filter tab must be removed');
    assert.equal(historySrc.includes('新链开闸'), false, 'removed filter label must not remain');

    const addFormsSrc = fs.readFileSync(path.resolve('apps/web/src/components/PushChannelAddForms.tsx'), 'utf8');
    assert.ok(addFormsSrc.includes('feishu-secret-input'), 'Feishu signing secret input required');
    assert.ok(addFormsSrc.includes('高级选项'), 'custom TG bot form must be collapsed under advanced options');
    const officialCardSrc = fs.readFileSync(path.resolve('apps/web/src/components/PushOfficialTelegramCard.tsx'), 'utf8');
    for (const needle of ['initTgDeliveryBind', 'unbindOfficialTg', 'tg-official-bind-btn', 'tg-official-deep-link', 'tg-official-unbind-btn']) {
      assert.ok(officialCardSrc.includes(needle), `official TG card must wire ${needle}`);
    }
    assert.ok(officialCardSrc.includes('一键绑定官方 Bot'), 'unbound official card must show one-click bind label');
    assert.equal(officialCardSrc.includes('updateOfficialTgPreferences'), false, 'official card preferences panel must be removed');
    const editFormSrc = fs.readFileSync(path.resolve('apps/web/src/components/PushChannelEditForm.tsx'), 'utf8');
    assert.ok(editFormSrc.includes('clear_secret') && editFormSrc.includes('webhook_url') && editFormSrc.includes('bot_token'));
  } finally {
    appDb.close();
  }
});

test('124-3: Free users bind official Telegram Bot (no custom quota); Feishu/custom bot Pro quota & config PATCH', async () => {
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    assert.equal(PLAN_QUOTAS.free.official_tg_allowed, true, 'Free must be allowed to bind official TG');
    assert.equal(PLAN_QUOTAS.free.max_custom_channels, 0);
    const env = { OFFICIAL_TG_BOT_USERNAME: 'reson_test_bot' };

    seedUser(appDb, 'u_free', 'free');
    seedUser(appDb, 'u_pro', 'pro_personal');
    seedUser(appDb, 'u_only_custom', 'pro_personal');

    // Free binds official bot
    const freeInit = initTelegramBind(appDb, 'u_free', { nowMs: NOW_MS, env });
    assert.ok(freeInit.deep_link.includes('https://t.me/reson_test_bot?start=bind_'));
    const freeBound = await handleOfficialTelegramUpdate(appDb, {
      message: { text: `/start bind_${freeInit.token}`, chat: { id: 7001 }, from: { id: 8001, username: 'free_tg', first_name: 'Free' } },
    }, { dryRun: true, nowMs: NOW_MS, env });
    assert.equal(freeBound.action, 'bound');
    assert.equal(freeBound.tier, 'free');
    assert.equal(countUserCustomChannels(appDb, 'u_free'), 0, 'official TG binding must not consume custom quota');
    const freeStatus = getTelegramBindStatus(appDb, 'u_free', { env });
    assert.equal(freeStatus.bound, true);
    assert.equal((freeStatus.binding as Record<string, unknown>)?.telegram_chat_id, '7001');
    assert.equal((freeStatus.binding as Record<string, unknown>)?.quiet_hours_start, '23:30');
    assert.equal((freeStatus.binding as Record<string, unknown>)?.quiet_hours_end, '08:00');
    assert.equal((freeStatus.binding as Record<string, unknown>)?.daily_digest_time, '09:00');
    const freeChannelRow = appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE user_id = 'u_free' AND channel_type = 'telegram_official'`).get() as { config_json: string };
    const freeCfg = JSON.parse(freeChannelRow.config_json) as Record<string, unknown>;
    assert.equal(freeCfg.managed_by_official_bot, true);
    assert.equal('bot_token' in freeCfg, false);

    // Free still cannot create custom Feishu / custom TG bot.
    for (const payload of [
      { name: 'Free Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A } },
      { name: 'Free TG', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '12345678' } },
    ]) {
      assert.throws(
        () => createUserDeliveryChannel(appDb, 'u_free', 'free', false, payload, NOW_MS),
        (err: unknown) => err instanceof HttpError && err.status === 403 && err.code === 'PLAN_UPGRADE_REQUIRED',
      );
    }

    // Pro binds official TG, then fills 2 custom slots (Feishu + custom Telegram) -> 3rd blocked.
    const proInit = initTelegramBind(appDb, 'u_pro', { nowMs: NOW_MS, env });
    const proBound = await handleOfficialTelegramUpdate(appDb, {
      message: { text: `/start bind_${proInit.token}`, chat: { id: 7101 }, from: { id: 8101, username: 'pro_tg', first_name: 'Pro' } },
    }, { dryRun: true, nowMs: NOW_MS, env });
    assert.equal(proBound.action, 'bound');
    assert.equal(countUserCustomChannels(appDb, 'u_pro'), 0);

    createUserDeliveryChannel(appDb, 'u_pro', 'pro_personal', false, {
      name: 'Pro Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A },
    }, NOW_MS);
    const customTg = createUserDeliveryChannel(appDb, 'u_pro', 'pro_personal', false, {
      name: 'Pro Own Bot', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '12345678', topic_id: '42' },
    }, NOW_MS);
    assert.equal(countUserCustomChannels(appDb, 'u_pro'), 2);
    assert.equal(customTg.config_masked?.custom_bot, true);
    assert.equal(customTg.config_masked?.managed_by_official_bot, false);
    assert.equal(customTg.config_masked?.chat_id, '12345678');
    assert.equal(customTg.config_masked?.topic_id, '42');
    assert.throws(
      () => createUserDeliveryChannel(appDb, 'u_pro', 'pro_personal', false, {
        name: 'Third Custom', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_B },
      }, NOW_MS),
      (err: unknown) => err instanceof HttpError && err.status === 429 && err.code === 'CHANNEL_QUOTA_EXCEEDED',
    );

    // PATCH custom Telegram config works and preserves omitted bot_token.
    const updatedTg = updateUserDeliveryChannel(appDb, 'u_pro', customTg.id, {
      name: 'Pro Own Bot Renamed', config: { chat_id: '-100999888', topic_id: '77' },
    }, NOW_MS + 1000);
    assert.equal(updatedTg.config_masked?.chat_id, '-100999888');
    assert.equal(updatedTg.config_masked?.topic_id, '77');
    assert.equal(updatedTg.config_masked?.has_bot_token, true);
    const rawCfg = JSON.parse((appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = ?`).get(customTg.id) as { config_json: string }).config_json) as Record<string, unknown>;
    assert.equal(rawCfg.bot_token, TG_TOKEN, 'omitted bot_token must be preserved');
    assert.equal(rawCfg.custom_bot, true);

    // Official TG channel config is protected from generic custom PATCH; preferences endpoint controls it.
    const officialChannelId = `ch_tg_official_u_pro`;
    assert.throws(
      () => updateUserDeliveryChannel(appDb, 'u_pro', officialChannelId, {
        config: { bot_token: TG_TOKEN, chat_id: '999' },
      }, NOW_MS + 2000),
      (err: unknown) => err instanceof HttpError && err.status === 400 && err.code === 'OFFICIAL_TG_MANAGED',
    );
    const customBeforePrefs = listUserDeliveryChannels(appDb, 'u_pro', NOW_MS + 3400).find((c) => c.id === customTg.id);
    const prefsRes = updateTelegramBindPreferences(appDb, 'u_pro', {
      quiet_hours_start: '22:30', quiet_hours_end: '07:30', daily_digest_time: '08:15',
    }, { nowMs: NOW_MS + 3000, env });
    const binding = prefsRes.binding as Record<string, unknown>;
    assert.equal(binding?.quiet_hours_start, '22:30');
    assert.equal(binding?.daily_digest_time, '08:15');
    const customAfterPrefs = listUserDeliveryChannels(appDb, 'u_pro', NOW_MS + 3500).find((c) => c.id === customTg.id);
    assert.equal(customAfterPrefs?.quiet_hours_start, customBeforePrefs?.quiet_hours_start, 'official prefs PATCH must not touch custom bot channel');
    assert.equal(customAfterPrefs?.daily_digest_time, customBeforePrefs?.daily_digest_time, 'official prefs PATCH must not touch custom bot digest');
    assert.equal(customAfterPrefs?.quiet_hours_start, '23:30', 'new custom channel keeps unified default quiet start');

    // A custom-only Telegram user is NOT reported as official-bound.
    createUserDeliveryChannel(appDb, 'u_only_custom', 'pro_personal', false, {
      name: 'Only Custom', channel_type: 'telegram', config: { bot_token: TG_TOKEN, chat_id: '55556666' },
    }, NOW_MS);
    assert.equal(getTelegramBindStatus(appDb, 'u_only_custom', { env }).bound, false);

    // Unbind removes ONLY the official binding, keeping custom bot.
    const unbound = unbindTelegram(appDb, 'u_pro', { env });
    assert.equal(unbound.unbound, true);
    assert.equal(getTelegramBindStatus(appDb, 'u_pro', { env }).bound, false);
    const remainingIds = listUserDeliveryChannels(appDb, 'u_pro', NOW_MS + 4000).map((c) => c.id);
    assert.ok(remainingIds.includes(customTg.id), 'custom bot must survive official unbind');
  } finally {
    appDb.close();
  }
});

test('124-3b: Free user can open delivery channels API & generate official TG deep link, but custom channel POST is 403', async () => {
  const env: Record<string, string> = {
    NODE_ENV: 'test',
    AUTH_SESSION_SALT: 'salt-124',
    OFFICIAL_TG_BOT_USERNAME: 'reson_test_bot',
  };
  const fx = await startTestApp({ env, nowFn: () => NOW_MS });
  try {
    seedUser(fx.app.deps.appDb, 'u_free_route', 'free');
    const cookie = createSession(fx.app.deps.appDb, 'u_free_route', { env, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;
    const listRes = await reqJson(fx.baseUrl, '/api/v1/delivery/channels', { cookie });
    assert.equal(listRes.status, 200);
    const listData = listRes.json!.data as Record<string, unknown>;
    assert.equal(listData.max_custom_channels, 0);
    assert.equal((listData.official_telegram as Record<string, unknown>).bound, false);
    const listedChannels = Array.isArray(listData.items) ? listData.items as Array<Record<string, unknown>> : [];
    assert.equal(listedChannels.some((c) => c.channel_type === 'web_browser'), false, 'channels API must not expose web_browser');
    const webRowCount = fx.app.deps.appDb.prepare(`SELECT COUNT(*) AS c FROM user_delivery_channels WHERE user_id = 'u_free_route' AND channel_type = 'web_browser'`).get() as { c: number };
    assert.equal(webRowCount.c, 0, 'GET channels must not auto-create web_browser');

    const initRes = await reqJson(fx.baseUrl, '/api/v1/delivery/official-tg/init', { method: 'POST', cookie, body: {} });
    assert.equal(initRes.status, 200);
    const initData = initRes.json!.data as Record<string, unknown>;
    assert.ok(String(initData.deep_link).startsWith('https://t.me/reson_test_bot?start=bind_'));

    const createWebRes = await reqJson(fx.baseUrl, '/api/v1/delivery/channels', {
      method: 'POST', cookie,
      body: { name: '浏览器桌面通知', channel_type: 'web_browser', config: {} },
    });
    assert.equal(createWebRes.status, 201, 'Free users can enable built-in web_browser channel');
    assert.equal(((createWebRes.json!.data as Record<string, unknown>).channel as Record<string, unknown>).channel_type, 'web_browser');

    const createRes = await reqJson(fx.baseUrl, '/api/v1/delivery/channels', {
      method: 'POST',
      cookie,
      body: { name: 'Free Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A } },
    });
    assert.equal(createRes.status, 403);
    assert.equal((createRes.json!.error as Record<string, unknown>).code, 'PLAN_UPGRADE_REQUIRED');
  } finally {
    await fx.app.close();
  }
});

test('124-4: Feishu secret + AES-256-GCM at-rest encryption, plaintext compat, idempotent migration, masks & no leaks', async () => {
  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const envKey = { DELIVERY_CREDENTIAL_KEY: 'unit-test-delivery-credential-key-2026' };
    const SECRET_1 = 'SECRET_CANARY_ONE_987654';
    const SECRET_2 = 'SECRET_CANARY_TWO_123456';
    seedUser(appDb, 'u_enc');

    const ch = createUserDeliveryChannel(appDb, 'u_enc', 'pro_personal', false, {
      name: 'Encrypted Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_A, secret: SECRET_1 },
    }, NOW_MS, envKey);
    assert.equal(ch.config_masked?.has_secret, true);
    assert.equal(ch.config_masked?.secret, '****');
    assert.equal(JSON.stringify(ch).includes(SECRET_1), false, 'API DTO must never echo plaintext secret');
    assert.equal(JSON.stringify(ch).includes('secret-a-aaaa1111'), false, 'API DTO must never echo plaintext webhook token');

    const raw1 = (appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = ?`).get(ch.id) as { config_json: string }).config_json;
    assert.ok(raw1.includes('enc:v1:'), 'sensitive fields must be encrypted at rest when key is configured');
    assert.equal(raw1.includes(SECRET_1), false);
    assert.equal(raw1.includes('secret-a-aaaa1111'), false);
    const dec1 = readChannelConfig(raw1, envKey);
    assert.equal(dec1.webhook_url, HOOK_A);
    assert.equal(dec1.secret, SECRET_1);
    assert.equal(readChannelConfig(raw1, {}).webhook_url, '', 'missing key fails closed instead of leaking ciphertext as URL');
    assert.equal(decryptSecretValue((JSON.parse(raw1) as Record<string, unknown>).secret, envKey), SECRET_1);

    // Rotate secret via PATCH -> old ciphertext replaced, plaintext never stored.
    const upd = updateUserDeliveryChannel(appDb, 'u_enc', ch.id, { config: { secret: SECRET_2 } }, NOW_MS + 1000, envKey);
    assert.equal(upd.config_masked?.has_secret, true);
    const raw2 = (appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = ?`).get(ch.id) as { config_json: string }).config_json;
    assert.equal(raw2.includes(SECRET_2), false);
    assert.equal(readChannelConfig(raw2, envKey).secret, SECRET_2);
    assert.equal(readChannelConfig(raw2, envKey).webhook_url, HOOK_A);

    // Legacy plaintext row + idempotent migration.
    appDb.prepare(`
      INSERT INTO user_delivery_channels (
        id, user_id, name, channel_type, tier, delay_seconds, enabled, config_json,
        topic_filter_json, quiet_hours_start, quiet_hours_end, timezone,
        bypass_quiet_for_critical, alert_prefs_json, daily_digest_time, lang, created_at, updated_at
      ) VALUES ('ch_legacy_plain', 'u_enc', 'Legacy Plain', 'feishu_webhook', 'pro_personal', 0, 0, ?,
        '["watchlist"]', '', '', 'Asia/Shanghai', 1, '{}', '', 'zh', ?, ?)
    `).run(JSON.stringify({ webhook_url: HOOK_B, secret: 'LEGACY_SECRET_CANARY' }), NOW_ISO, NOW_ISO);
    const mig1 = migrateUserDeliveryChannelSecrets(appDb, envKey);
    assert.equal(mig1.migrated, 1);
    const rawLegacy = (appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = 'ch_legacy_plain'`).get() as { config_json: string }).config_json;
    assert.equal(rawLegacy.includes('secret-b-bbbb2222'), false);
    assert.equal(rawLegacy.includes('LEGACY_SECRET_CANARY'), false);
    assert.ok(rawLegacy.includes('enc:v1:'));
    assert.equal(readChannelConfig(rawLegacy, envKey).webhook_url, HOOK_B);
    assert.equal(readChannelConfig(rawLegacy, envKey).secret, 'LEGACY_SECRET_CANARY');
    const mig2 = migrateUserDeliveryChannelSecrets(appDb, envKey);
    assert.equal(mig2.migrated, 0, 'migration must be idempotent');

    // No key configured: plaintext reads/writes keep working untouched.
    const dual2 = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      seedUser(dual2.appDb, 'u_plain');
      const plainCh = createUserDeliveryChannel(dual2.appDb, 'u_plain', 'pro_personal', false, {
        name: 'Plain Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_C, secret: 'PLAIN_OK_SECRET' },
      }, NOW_MS, {});
      const plainRaw = (dual2.appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = ?`).get(plainCh.id) as { config_json: string }).config_json;
      assert.equal(plainRaw.includes('PLAIN_OK_SECRET'), true, 'without key existing plaintext behavior is preserved');
      assert.equal(readChannelConfig(plainRaw, {}).webhook_url, HOOK_C);
      assert.equal(migrateUserDeliveryChannelSecrets(dual2.appDb, {}).migrated, 0);
    } finally {
      dual2.appDb.close();
      dual2.intelDb.close();
    }

    // Encrypted delivery + HMAC signature works with the key, and fails closed without it.
    intelDb.prepare(`INSERT INTO projects (handle, display_name, pool_tier, grade, first_seen_at, created_at, updated_at) VALUES ('enc_proj', 'EncProj', 'featured', 'A', ?, ?, ?)`).run(NOW_ISO, NOW_ISO, NOW_ISO);
    new UserProjectStateRepository(appDb).upsertState('u_enc', 'enc_proj', { workState: 'tracking', progressCapsule: 'watching', nowIso: NOW_ISO });
    const enq = enqueueDeliveryEvent(appDb, {
      dedupKey: 'enc:ev:1', eventType: 'campaign_stage_update', projectHandle: 'enc_proj', intelDb,
      titleZh: '加密通道测试', titleEn: 'Encrypted Test', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 2000,
    });
    assert.equal(enq.enqueued, 1);
    const sent: Array<{ url: string; body: Record<string, unknown> }> = [];
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
      sent.push({ url: String(url), body: JSON.parse(String(init?.body || '{}')) as Record<string, unknown> });
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const deliv = await deliverPendingOutbox(appDb, {
      nowMs: NOW_MS + 3000, dryRun: false, fetchFn: mockFetch,
      env: { ...envKey, DELIVERY_DRY_RUN: '0', FEISHU_ENABLED: '1' },
    });
    assert.equal(deliv.sent, 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.url, HOOK_A);
    assert.ok(sent[0]!.body.sign && sent[0]!.body.timestamp, 'HMAC signing must use decrypted secret');

    // Missing key: test push fails closed with sanitized error (no webhook/secret leak).
    const noKeyRes = await sendTestDeliveryPush(appDb, 'u_enc', {
      channelId: ch.id, nowMs: NOW_MS + 4000, dryRun: false, fetchFn: mockFetch, env: {},
    });
    assert.equal(noKeyRes.ok, false);
    assert.equal(noKeyRes.sent, false);
    assert.equal(JSON.stringify(noKeyRes).includes('secret-a-aaaa1111'), false);
    assert.equal(JSON.stringify(noKeyRes).includes(SECRET_2), false);

    // Clear secret explicitly.
    const cleared = updateUserDeliveryChannel(appDb, 'u_enc', ch.id, { config: { clear_secret: true } }, NOW_MS + 5000, envKey);
    assert.equal(cleared.config_masked?.has_secret, false);
    const rawCleared = (appDb.prepare(`SELECT config_json FROM user_delivery_channels WHERE id = ?`).get(ch.id) as { config_json: string }).config_json;
    assert.equal(rawCleared.includes(SECRET_2), false);

    // Credential-handling modules must never print configs.
    for (const rel of [
      'apps/server/src/delivery/channel-secrets.ts',
      'apps/server/src/delivery/channel-config.ts',
      'apps/server/src/delivery/channels-repo.ts',
      'apps/server/src/delivery/outbox.ts',
      'apps/server/src/delivery/official-tg-bot.ts',
    ]) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      assert.equal(/console\.(?:log|info|warn|error|debug)\s*\(/.test(src), false, `${rel} must not log credentials`);
    }
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('124-5: ops kill switches default ON and suppress outbound ops broadcasts when disabled', async () => {
  assert.equal(isZeroChainDeployAlertEnabled({}), true);
  assert.equal(isZeroChainDeployAlertEnabled({ ZERO_CHAIN_DEPLOY_ALERT_ENABLED: '1' }), true);
  assert.equal(isZeroChainDeployAlertEnabled({ ZERO_CHAIN_DEPLOY_ALERT_ENABLED: '0' }), false);
  assert.equal(isZeroChainDeployAlertEnabled({ ZERO_CHAIN_DEPLOY_ALERT_ENABLED: 'off' }), false);

  assert.equal(isTgGroupBroadcastEnabled({}), true);
  assert.equal(isTgGroupBroadcastEnabled({ TG_GROUP_BROADCAST_ENABLED: '0' }), false);
  assert.equal(isTgGroupBroadcastEnabled({ TG_GROUP_BROADCAST_ENABLED: 'false' }), false);

  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const res = await runTgGroupBroadcastTick(appDb, intelDb, {
      TG_GROUP_BROADCAST_ENABLED: '0',
      RESON_TG_BROADCAST_BOT_TOKEN: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghij',
      RESON_TG_GROUP_CHAT_ID: '-1001234567890',
      RESON_TG_TOPIC_FLAP: '11', RESON_TG_TOPIC_SIGNALS: '22', RESON_TG_TOPIC_NEWCHAIN: '33',
    }, NOW_MS);
    assert.deepEqual(res, { flap: 0, newchain: 0, signals: 0 });
    const logExists = appDb.prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='tg_group_broadcast_log'`).get();
    assert.equal(logExists, undefined, 'kill switch must exit before touching broadcast tables');
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('124-6: regression — untracked and muted projects never enqueue outbound delivery', () => {
  const { appDb, intelDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    seedUser(appDb, 'u_gate');
    createUserDeliveryChannel(appDb, 'u_gate', 'pro_personal', false, {
      name: 'Gate Feishu', channel_type: 'feishu_webhook', config: { webhook_url: HOOK_D },
      push_scope: 'all',
    }, NOW_MS);
    for (const h of ['untracked_proj', 'muted_proj', 'tracked_proj']) {
      intelDb.prepare(`INSERT INTO projects (handle, display_name, pool_tier, grade, first_seen_at, created_at, updated_at) VALUES (?, ?, 'featured', 'S', ?, ?, ?)`).run(h, h, NOW_ISO, NOW_ISO, NOW_ISO);
    }
    appDb.prepare(`INSERT INTO user_project_states (user_id, project_handle, work_state, muted_at, created_at, updated_at) VALUES ('u_gate', 'muted_proj', 'tracking', ?, ?, ?)`).run(NOW_ISO, NOW_ISO, NOW_ISO);
    new UserProjectStateRepository(appDb).upsertState('u_gate', 'tracked_proj', { workState: 'tracking', progressCapsule: 'watching', nowIso: NOW_ISO });

    const untrackedRes = enqueueDeliveryEvent(appDb, {
      dedupKey: 'gate:untracked', eventType: 'campaign_stage_update', projectHandle: 'untracked_proj', intelDb,
      titleZh: '未追踪', titleEn: 'Untracked', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS,
    });
    assert.equal(untrackedRes.enqueued, 0, 'untracked project must never be pushed');
    const mutedRes = enqueueDeliveryEvent(appDb, {
      dedupKey: 'gate:muted', eventType: 'campaign_stage_update', projectHandle: 'muted_proj', intelDb,
      titleZh: '已静音', titleEn: 'Muted', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 1000,
    });
    assert.equal(mutedRes.enqueued, 0, 'muted project must never be pushed');
    const trackedRes = enqueueDeliveryEvent(appDb, {
      dedupKey: 'gate:tracked', eventType: 'campaign_stage_update', projectHandle: 'tracked_proj', intelDb,
      titleZh: '已追踪', titleEn: 'Tracked', summaryZh: '摘要', summaryEn: 'Sum', nowMs: NOW_MS + 2000,
    });
    assert.equal(trackedRes.enqueued, 1, 'explicitly tracked & unmuted project must still push');
    const handles = (appDb.prepare(`SELECT project_handle FROM delivery_outbox`).all() as Array<{ project_handle: string }>).map((r) => r.project_handle);
    assert.deepEqual(handles, ['tracked_proj']);
  } finally {
    appDb.close();
    intelDb.close();
  }
});

test('124-7: all touched frontend files stay <= 400 lines, brand-safe, and CDN-free', () => {
  const files = [
    'apps/web/src/views/PushCenterView.tsx',
    'apps/web/src/components/NotificationPanel.tsx',
    'apps/web/src/components/PushChannelsPanel.tsx',
    'apps/web/src/components/PushOfficialTelegramCard.tsx',
    'apps/web/src/components/PushChannelRow.tsx',
    'apps/web/src/components/PushChannelEditForm.tsx',
    'apps/web/src/components/PushChannelAddForms.tsx',
    'apps/web/src/components/DeliveryPreferencesForm.tsx',
    'apps/web/src/lib/api-delivery.ts',
    'apps/web/src/lib/delivery-prefs.ts',
  ];
  const forbiddenBrandRe = new RegExp(`Alpha${'Radar'}`, 'i');
  const forbiddenCdnRe = /fonts\.googleapis\.com|fonts\.gstatic\.com/i;
  for (const rel of files) {
    const content = fs.readFileSync(path.resolve(rel), 'utf8');
    const lines = content.split(/\r?\n/).length;
    assert.ok(lines <= 400, `${rel} has ${lines} lines (> 400 limit)`);
    assert.equal(forbiddenBrandRe.test(content), false, `${rel} contains forbidden brand word`);
    assert.equal(forbiddenCdnRe.test(content), false, `${rel} references external font CDN`);
  }
});
