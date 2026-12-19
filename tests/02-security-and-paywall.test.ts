// pragma: allow-secret (synthetic test fixtures only — zero real credentials)
import test from 'node:test';
import assert from 'node:assert/strict';
import { EnvValidationError, parseEnv, validateProductionEnv } from '@reson/core';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { handleOfficialTelegramUpdate, initTelegramBind } from '../apps/server/src/delivery/official-tg-bot.js';
import { registerPaywallAndFastLaneTests, reqJson, startTestApp } from './helpers/security-paywall-extra.js';

test('02-1: Fail-Fast production env guard rejects missing secrets, fake bot usernames, localhost URLs, mock billing, and plaintext OTP', () => {
  const validProdEnv: Record<string, string> = {
    NODE_ENV: 'production',
    ADMIN_API_TOKEN: 'adm_prod_9988776655443322',
    INTERNAL_INGEST_TOKEN: 'ing_prod_9988776655443322',
    AUTH_SESSION_SALT: 'salt_prod_9988776655443322',
    PUBLIC_APP_URL: 'https://radar.alpharadar.app',
    OFFICIAL_TG_BOT_USERNAME: 'reson_demo_bot',
    OFFICIAL_TG_WEBHOOK_SECRET: 'tg_sec_9988776655443322',
    BEPUSDT_API_TOKEN: 'bep_tok_9988776655443322',
    FEISHU_BOSS_WEBHOOK_URL: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-valid-hook',
    EMAIL_OTP_MODE: 'smtp',
    BEPUSDT_MOCK_MODE: '0',
    RETURN_PLAINTEXT_OTP: '0',
  };

  assert.equal(validateProductionEnv(validProdEnv).enforced, true);
  assert.equal(parseEnv(validProdEnv).OFFICIAL_TG_BOT_USERNAME, 'reson_demo_bot');
  assert.throws(() => validateProductionEnv({ ...validProdEnv, ADMIN_API_TOKEN: '' }), EnvValidationError);
  assert.throws(() => validateProductionEnv({ ...validProdEnv, BEPUSDT_API_TOKEN: 'change_me_later' }), EnvValidationError);
  assert.throws(() => validateProductionEnv({ ...validProdEnv, OFFICIAL_TG_BOT_USERNAME: '@AlphaRadarAlertBot' }), /forbidden fake\/hijacked/i);
  assert.throws(() => validateProductionEnv({ ...validProdEnv, PUBLIC_APP_URL: 'http://127.0.0.1:3480' }), /localhost/i);
  assert.throws(() => validateProductionEnv({ ...validProdEnv, BEPUSDT_MOCK_MODE: '1' }), /BEPUSDT_MOCK_MODE=1/);
  assert.throws(() => validateProductionEnv({ ...validProdEnv, EMAIL_OTP_MODE: 'dev_console' }), /Plaintext OTP/);
});

test('02-2: ZERO legacy /api/* routes (404 including traversal/double-slash) + 127.0.0.1 rejected on admin routes behind proxy + internal fail-closed', async () => {
  const env: Record<string, string> = {
    NODE_ENV: 'test',
    ADMIN_API_TOKEN: 'admin-token-strong-001',
    INTERNAL_INGEST_TOKEN: 'internal-token-strong-002',
    AUTH_SESSION_SALT: 'session-salt-003',
    OFFICIAL_TG_BOT_USERNAME: 'reson_demo_bot',
  };
  const { app, baseUrl } = await startTestApp({ env });

  try {
    const legacyPaths = [
      '/api/entities', '/api/overview', '/api/seeds', '/api/bulk-archive',
      '/legacy', '/legacy/dashboard', '//api/entities', '///api/overview',
      '/API/entities', '/api/v1/../entities', '/%61pi/overview',
    ];
    for (const p of legacyPaths) {
      const r = await reqJson(baseUrl, p);
      assert.equal(r.status, 404, `Legacy path "${p}" MUST return 404, got ${r.status}`);
    }

    const guestMe = await reqJson(baseUrl, '/api/v1/auth/me?plan=pro');
    assert.equal(guestMe.status, 200);
    const meData = guestMe.json!.data as Record<string, unknown>;
    assert.equal(meData.authenticated, false);
    assert.equal(meData.plan, 'free');
    assert.equal(meData.is_pro, false);
    assert.equal(meData.is_owner, false);

    const nowIso = '2026-11-26T12:00:00.000Z';
    app.deps.appDb
      .prepare(
        `INSERT INTO users (id, email, role, plan_code, created_at, last_login_at, updated_at)
         VALUES ('u_member', 'm@example.com', 'member', 'pro_personal', ?, ?, ?),
                ('u_owner', 'o@example.com', 'owner', 'pro_curator', ?, ?, ?)`,
      )
      .run(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);
    const memberCookie = createSession(app.deps.appDb, 'u_member', { env }).setCookieHeader.split(';')[0]!;
    const ownerCookie = createSession(app.deps.appDb, 'u_owner', { env }).setCookieHeader.split(';')[0]!;

    const adminPaths = [
      '/api/v1/admin/orders', '/api/v1/admin/scheduler-health', '/api/v1/admin/ai-company/tasks',
      '/api/v1/admin/ai-company/issues', '/api/v1/admin/ai-company/skills', '/api/v1/admin/boss-changes',
    ];
    for (const ap of adminPaths) {
      // Stealth 404: non-owner / spoofed 127.0.0.1 / wrong token never reveal admin route existence
      assert.equal((await reqJson(baseUrl, ap, { headers: { 'X-Forwarded-For': '127.0.0.1', 'X-Real-IP': '127.0.0.1' } })).status, 404);
      assert.equal((await reqJson(baseUrl, ap, { headers: { 'X-Admin-Token': 'wrong-token' } })).status, 404);
      assert.equal((await reqJson(baseUrl, ap, { cookie: memberCookie })).status, 404);
    }

    assert.equal((await reqJson(baseUrl, '/api/v1/admin/scheduler-health', { headers: { 'X-Admin-Token': env.ADMIN_API_TOKEN } })).status, 200);
    assert.equal((await reqJson(baseUrl, '/api/v1/admin/scheduler-health', { cookie: ownerCookie })).status, 200);

    assert.equal((await reqJson(baseUrl, '/api/v1/internal/bell-event', { method: 'POST', body: { project_handle: 'demo', text: 'test' } })).status, 403);

    const { app: noTokApp, baseUrl: noTokUrl } = await startTestApp({ env: { NODE_ENV: 'test', INTERNAL_INGEST_TOKEN: '' } });
    try {
      assert.equal((await reqJson(noTokUrl, '/api/v1/internal/bell-event', { method: 'POST', body: { project_handle: 'demo', text: 'test' } })).status, 503);
    } finally {
      await noTokApp.close();
    }
  } finally {
    await app.close();
  }
});

test('02-3: Multi-tenant WHERE user_id = ? zero cross-tenant fallback + private-key note rejection + Free TG bind never auto-upgrades', async () => {
  const env: Record<string, string> = {
    NODE_ENV: 'test',
    AUTH_SESSION_SALT: 'salt-tenant-test',
    OFFICIAL_TG_BOT_USERNAME: 'reson_demo_bot',
  };
  const nowMs = Date.parse('2026-11-26T16:00:00.000Z');
  const oldIso = new Date(nowMs - 96 * 3600 * 1000).toISOString();
  const { app, baseUrl } = await startTestApp({ env, nowFn: () => nowMs });

  try {
    app.deps.intelDb
      .prepare(
        `INSERT INTO projects (handle, display_name, pool_tier, grade, chain_slug, one_liner_zh, one_liner_en, first_seen_at, created_at, updated_at)
         VALUES ('open_proto', 'OpenProto', 'featured', 'A', 'zero', '公开老项目', 'Open historical protocol', ?, ?, ?)`,
      )
      .run(oldIso, oldIso, oldIso);

    const nowIso = new Date(nowMs).toISOString();
    app.deps.appDb
      .prepare(
        `INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
         VALUES ('u_alice', 'alice@example.com', 'member', 'pro_personal', '2026-12-30T00:00:00.000Z', ?, ?, ?),
                ('u_bob', 'bob@example.com', 'member', 'free', '', ?, ?, ?)`,
      )
      .run(nowIso, nowIso, nowIso, nowIso, nowIso, nowIso);

    const aliceCookie = createSession(app.deps.appDb, 'u_alice', { env, nowMs }).setCookieHeader.split(';')[0]!;
    const bobCookie = createSession(app.deps.appDb, 'u_bob', { env, nowMs }).setCookieHeader.split(';')[0]!;

    const unsafeNotes = [
      'my key 0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      `${['-----BEGIN', 'PRIVATE KEY-----'].join(' ')}\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC\n${['-----END', 'PRIVATE KEY-----'].join(' ')}`,
      'abandon ability able about above absent absorb abstract absurd abuse access accident',
    ];
    for (const badNote of unsafeNotes) {
      const rej = await reqJson(baseUrl, '/api/v1/projects/open_proto/state', {
        method: 'PATCH',
        cookie: aliceCookie,
        body: { work_state: 'tracking', user_note: badNote },
      });
      assert.equal(rej.status, 400);
      assert.equal((rej.json!.error as { code: string }).code, 'UNSAFE_SECRET_DETECTED');
    }

    assert.equal(
      (await reqJson(baseUrl, '/api/v1/projects/open_proto/state', {
        method: 'PATCH',
        cookie: aliceCookie,
        body: { work_state: 'tracking', progress_capsule: 'participated', user_note: 'ALICE_SECRET_STRATEGY_777' },
      })).status,
      200,
    );

    const bobTrack = await reqJson(baseUrl, '/api/v1/projects?tab=tracking', { cookie: bobCookie });
    assert.equal(bobTrack.status, 200);
    assert.equal(((bobTrack.json!.data as { items: unknown[] }).items).length, 0);
    assert.equal(bobTrack.text.includes('ALICE_SECRET_STRATEGY_777'), false);

    const bobDetail = await reqJson(baseUrl, '/api/v1/projects/open_proto', { cookie: bobCookie });
    assert.equal(bobDetail.status, 200);
    assert.equal((bobDetail.json!.data as { user_state: unknown }).user_state, null);
    assert.equal(bobDetail.text.includes('ALICE_SECRET_STRATEGY_777'), false);

    const bobExport = await reqJson(baseUrl, '/api/v1/tracking/export?format=json', { cookie: bobCookie });
    assert.equal(bobExport.status, 200);
    assert.equal(bobExport.text.includes('ALICE_SECRET_STRATEGY_777'), false);

    const bindInit = initTelegramBind(app.deps.appDb, 'u_bob', { nowMs, env });
    const bound = await handleOfficialTelegramUpdate(
      app.deps.appDb,
      { message: { text: `/start bind_${bindInit.token}`, chat: { id: 888001 }, from: { id: 999001, username: 'bob_tg', first_name: 'Bob' } } },
      { dryRun: true, nowMs },
    );
    assert.equal(bound.action, 'bound');
    assert.equal(bound.tier, 'free');

    const spoofedCb = await handleOfficialTelegramUpdate(
      app.deps.appDb,
      { callback_query: { id: 'cb_spoof', data: 'cb:claimed:open_proto', from: { id: 777777 }, message: { chat: { id: 888001 } } } },
      { dryRun: true, nowMs },
    );
    assert.equal(spoofedCb.action, 'callback_unmapped');
  } finally {
    await app.close();
  }
});

registerPaywallAndFastLaneTests();
