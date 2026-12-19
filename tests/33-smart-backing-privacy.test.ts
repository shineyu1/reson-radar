/**
 * Suite 33 — Wave 7 Role-Gated Smart-Backing Breakdown & Zero Private Hunter Leakage Verification.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { ensureSmartAccountFiveAxisColumns } from '../apps/server/src/agent-loop/index.js';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-11-29T02:00:00.000Z';
const OLD_ISO = '2026-11-20T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const ENV_33 = { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-33-priv', AUTH_SESSION_SALT: 'salt-33-priv' };

function seedUser(appDb: import('node:sqlite').DatabaseSync, id: string, email: string, role: 'member' | 'owner', plan: 'free' | 'pro_personal'): string {
  appDb.prepare(
    `INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
     VALUES (?, ?, ?, ?, '2028-01-01T00:00:00Z', ?, ?, ?)`,
  ).run(id, email, role, plan, NOW_ISO, NOW_ISO, NOW_ISO);
  return createSession(appDb, id, { env: ENV_33 }).setCookieHeader.split(';')[0]!;
}

test('33-1: Non-Owner (Free & Pro) gets public institutional entities + private_hunter_count with ZERO scout handle leaks; Owner gets full owner_scouts', async () => {
  const fx = await startTestApp({ env: ENV_33, nowFn: () => NOW_MS });
  try {
    const { appDb, intelDb } = fx.app.deps;
    ensureSmartAccountFiveAxisColumns(intelDb);

    const freeCookie = seedUser(appDb, 'u_free_33', 'free33@ar.io', 'member', 'free');
    const proCookie = seedUser(appDb, 'u_pro_33', 'pro33@ar.io', 'member', 'pro_personal');
    const ownerCookie = seedUser(appDb, 'u_own_33', 'own33@ar.io', 'owner', 'pro_personal');

    intelDb.prepare(`
      INSERT INTO smart_accounts (
        handle, display_name, status, tier, weight, pinned_immune, entity_type,
        org_or_title, scout_style, ecosystem_slug, chain_tags_json, avatar_url,
        scout_power_score, hygiene_tier, created_at, updated_at
      ) VALUES
        ('secret_hunter_x', 'HiddenHunterX', 'active', 'S', 90, 1, 'community_hunter', '高胜率链上打新实战派', '全链实战', 'giwa', '["giwa_kr","zero"]', 'https://pbs.twimg.com/profile_images/1/h.jpg', 92, 'normal', ?, ?),
        ('quiet_sensor_9',  'SensorNine',    'active', 'A', 60, 0, 'sensor',           '',                   '',        '',     '[]',                '',                                             62, 'normal', ?, ?),
        ('paradigm_vc_pub', 'Paradigm',      'active', 'S', 95, 1, 'vc_fund',          '顶级加密风投机构',     '',        '',     '["eth_l2"]',        'https://pbs.twimg.com/profile_images/2/v.jpg', 95, 'normal', ?, ?),
        ('giwa_official_h', 'giwa_official_h', 'active', 'S', 92, 1, 'chain_official', '',                   '',        'giwa', '["giwa_kr"]',       'https://pbs.twimg.com/profile_images/3/c.jpg', 91, 'normal', ?, ?),
        ('watery_shill_0',  'WateryShill',   'active', 'B', 10, 0, 'community_hunter', '刷屏水号',            '',        '',     '[]',                '',                                             12, 'watery', ?, ?)
    `).run(
      NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO,
    );

    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label, signal_score,
        first_discoverer, one_liner_zh, one_liner_en, first_seen_at, created_at, updated_at
      ) VALUES ('alpha_backing_demo', 'AlphaBacking', 'featured', 'S', 'giwa', 'GIWA', 90, 'quiet_sensor_9', '测试背书项目', 'Backing demo', ?, ?, ?)
    `).run(OLD_ISO, OLD_ISO, NOW_ISO);

    intelDb.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, first_seen_at, last_seen_at) VALUES
        ('secret_hunter_x', 'alpha_backing_demo', 'live_delta', ?, ?),
        ('paradigm_vc_pub', 'alpha_backing_demo', 'live_delta', ?, ?),
        ('giwa_official_h', 'alpha_backing_demo', 'live_delta', ?, ?),
        ('watery_shill_0',  'alpha_backing_demo', 'live_delta', ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);

    // 1. Free guest, Free member, and Pro member MUST NOT see owner_scouts OR any smart_account handle
    for (const [label, opts] of [
      ['guest', {}],
      ['free_user', { cookie: freeCookie }],
      ['pro_user', { cookie: proCookie }],
    ] as const) {
      const res = await reqJson(fx.baseUrl, '/api/v1/projects/alpha_backing_demo', opts);
      assert.equal(res.status, 200, `${label} must get 200`);
      const bodyStr = JSON.stringify(res.json!.data);
      for (const forbidden of ['secret_hunter_x', 'HiddenHunterX', 'quiet_sensor_9', 'SensorNine', 'paradigm_vc_pub', 'giwa_official_h', 'watery_shill_0']) {
        assert.equal(bodyStr.includes(forbidden), false, `${label} response leaked "${forbidden}"!`);
      }
      const backing = (res.json!.data as {
        smart_backing: {
          total_count: number;
          private_hunter_count: number;
          public_entities: Array<Record<string, unknown>>;
          owner_scouts: unknown;
        };
      }).smart_backing;
      assert.equal(backing.owner_scouts, null, `${label} owner_scouts must be null`);
      assert.equal(backing.total_count, 4, 'Watery scout excluded; 2 public + 2 private (edge + first_discoverer)');
      assert.equal(backing.private_hunter_count, 2);
      assert.equal(backing.public_entities.length, 2);
      assert.equal(backing.public_entities[0]?.display_name, 'Paradigm');
      assert.equal(backing.public_entities[0]?.handle, undefined);
      assert.equal(backing.public_entities[0]?.twitter_url, undefined);
      // Display name equal to handle falls back cleanly to Chinese role label (zero handle leak)
      assert.equal(backing.public_entities[1]?.display_name, '公链官方');
    }

    // 2. Owner session AND x-admin-token BOTH receive full owner_scouts with @handle, short_intro_zh & twitter_url
    for (const [label, opts] of [
      ['owner_session', { cookie: ownerCookie }],
      ['admin_token', { headers: { 'x-admin-token': ENV_33.ADMIN_API_TOKEN } }],
    ] as const) {
      const res = await reqJson(fx.baseUrl, '/api/v1/projects/alpha_backing_demo', opts);
      assert.equal(res.status, 200, `${label} must get 200`);
      const backing = (res.json!.data as {
        smart_backing: {
          total_count: number;
          owner_scouts: Array<{ handle: string; display_name: string; short_intro_zh: string; twitter_url: string; tier: string }>;
        };
      }).smart_backing;
      assert.ok(Array.isArray(backing.owner_scouts), `${label} must receive owner_scouts array`);
      assert.equal(backing.owner_scouts.length, 4, `${label} must exclude watery_shill_0 and include 4 non-watery scouts`);
      const hunter = backing.owner_scouts.find((s) => s.handle === 'secret_hunter_x');
      assert.ok(hunter, `${label} must include secret_hunter_x`);
      assert.equal(hunter.twitter_url, 'https://x.com/secret_hunter_x');
      assert.ok(hunter.short_intro_zh.length >= 2, 'short_intro_zh must be non-empty');
      assert.equal(backing.owner_scouts.some((s) => s.handle === 'watery_shill_0'), false);
    }
  } finally {
    await fx.app.close();
  }
});
