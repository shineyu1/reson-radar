/**
 * 130 — Scheme B New-User Onboarding, X OAuth, Campaign Unlock Pro Grant & Tour Hygiene.
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractAuthContext,
  serializeUserProfile,
  type UserRow,
} from '../apps/server/src/middleware/auth-context.js';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import {
  completeXOAuthCallback,
  initXOAuthLogin,
  resolveXCallbackUri,
} from '../apps/server/src/auth/x-oauth-service.js';
import {
  adminUpdateUserAccess,
  computeUserAccessState,
  getCampaignSettings,
  updateCampaignSettings,
  verifyAndUnlockCampaign,
} from '../apps/server/src/auth/campaign-access-service.js';
import { getProjectDetailProjected } from '../apps/server/src/domain/project-presenter.js';
import { ensureSmartAccountFiveAxisColumns } from '../apps/server/src/agent-loop/index.js';
import { startTestApp } from './helpers/security-paywall-extra.js';
import { LANDING_COPY } from '../apps/web/src/lib/landing-copy.js';
import { ONBOARDING_TOUR_STEPS } from '../apps/web/src/components/onboarding/tour-steps.js';

test('130-1 [Landing & Onboarding Tour Hygiene]: V3-aligned copy, zero AlphaRadar or retired V2 tabs', () => {
  const zhJson = JSON.stringify(LANDING_COPY.zh);
  const enJson = JSON.stringify(LANDING_COPY.en);
  const forbidden = ['AlphaRadar', '新链前沿', '共振信号', '发射台工作台', '网页桌面弹窗', '新链开闸', '主网开闸', 'desktop browser alerts'];
  for (const term of forbidden) {
    assert.equal(zhJson.includes(term), false, `LANDING_COPY.zh must not include "${term}"`);
    assert.equal(enJson.includes(term), false, `LANDING_COPY.en must not include "${term}"`);
  }

  const validV3Tabs = new Set(['discover', 'calendar', 'tracking', 'delivery']);
  for (const step of LANDING_COPY.zh.workflow.steps) {
    assert.ok(validV3Tabs.has(step.tab), `Landing ZH workflow step "${step.id}" points to non-V3 tab "${step.tab}"`);
  }

  assert.equal(ONBOARDING_TOUR_STEPS.length, 3);
  assert.deepEqual(
    ONBOARDING_TOUR_STEPS.map((s) => s.tab),
    ['discover', 'calendar', 'delivery'],
  );
  for (const step of ONBOARDING_TOUR_STEPS) {
    assert.equal(step.areaLabel.includes('/ 3'), false, 'areaLabel must not duplicate step index');
    assert.equal(step.selector.includes('warzone'), false, 'tour selector must not target removed warroom');
  }
});

test('130-2 [X OAuth PKCE]: PUBLIC_APP_URL callback resolution, login flow, cookie flags, and replay rejection', async () => {
  const fx = await startTestApp();
  const { appDb } = fx.app.deps;
  try {
    const env = {
      NODE_ENV: 'production',
      AUTH_SESSION_SALT: 'test_salt_scheme_b_130',
      PUBLIC_APP_URL: 'https://reson.example.com',
      X_OAUTH_CLIENT_ID: 'cid_test_123',
      X_OAUTH_CLIENT_SECRET: 'csec_test_456',
    };

    assert.equal(
      resolveXCallbackUri('www.reson.example.com', env),
      'https://www.reson.example.com/api/v1/auth/x/callback',
    );
    assert.equal(
      resolveXCallbackUri('evil.example.org', env),
      'https://reson.example.com/api/v1/auth/x/callback',
    );

    const started = initXOAuthLogin(appDb, {
      hostHeader: 'reson.example.com',
      returnTo: '/?tab=discover',
      env,
      nowMs: 1_760_000_000_000,
    });
    assert.ok(started.authorizeUrl.includes('code_challenge_method=S256'));
    assert.ok(started.authorizeUrl.includes('scope=users.read+tweet.read'));

    const mockFetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.includes('/2/oauth2/token')) {
        return new Response(JSON.stringify({ access_token: 'tok_abc', token_type: 'bearer' }), { status: 200 });
      }
      if (url.includes('/2/users/me')) {
        return new Response(JSON.stringify({
          data: { id: '99887766', username: 'alice_web3', name: 'Alice', profile_image_url: 'https://pbs.twimg.com/a_normal.jpg' },
        }), { status: 200 });
      }
      return new Response('not found', { status: 404 });
    }) as typeof globalThis.fetch;

    const done = await completeXOAuthCallback(appDb, {
      code: 'auth_code_1',
      state: started.state,
      env,
      nowMs: 1_760_000_010_000,
      fetchFn: mockFetch,
    });

    assert.equal(done.authenticated, true);
    assert.equal(done.is_new_user, true);
    assert.equal(done.return_to, '/?tab=discover');
    assert.ok(done.setCookieHeader.includes('HttpOnly'));
    assert.ok(done.setCookieHeader.includes('SameSite=Lax'));
    assert.ok(done.setCookieHeader.includes('Secure'));

    // Replaying the same OAuth state must fail
    await assert.rejects(
      () => completeXOAuthCallback(appDb, {
        code: 'auth_code_1',
        state: started.state,
        env,
        nowMs: 1_760_000_020_000,
        fetchFn: mockFetch,
      }),
      /INVALID_OAUTH_STATE|Invalid or already used/,
    );
  } finally {
    await fx.app.close();
  }
});

test('130-3 [Scheme B Campaign Unlock -> Pro Experience, 0 Scout Leak & Revoke Fallback]', async () => {
  const fx = await startTestApp();
  const { appDb, intelDb } = fx.app.deps;
  ensureSmartAccountFiveAxisColumns(intelDb);
  try {
    const nowMs = Date.parse('2026-12-18T12:00:00.000Z');
    const nowIso = new Date(nowMs).toISOString();
    const env = {
      NODE_ENV: 'test',
      AUTH_SESSION_SALT: 'test_salt_scheme_b_130',
      PUBLIC_APP_URL: 'https://reson.example.com',
      RESON_OWNER_X_HANDLE: 'reson_founder',
      RESON_OWNER_X_USER_ID: '',
    };

    // Admin updates target_tweet_url via settings API service
    const updatedSettings = updateCampaignSettings(appDb, {
      gate_enabled: true,
      campaign_enabled: true,
      target_x_handle: '@reson_founder',
      target_tweet_url: 'https://x.com/reson_founder/status/1999999999999999999',
      retention_days_required: 7,
    }, nowMs);
    assert.equal(updatedSettings.target_x_handle, 'reson_founder');
    assert.equal(updatedSettings.target_tweet_url, 'https://x.com/reson_founder/status/1999999999999999999');
    assert.equal(getCampaignSettings(appDb, nowMs).target_tweet_url, 'https://x.com/reson_founder/status/1999999999999999999');

    // Insert regular X user (plan_code = 'free')
    appDb.prepare(`
      INSERT INTO users (id, email, telegram_user_id, x_user_id, x_username, x_avatar_url, display_name, role, plan_code, plan_expires_at, preferred_lang, created_at, last_login_at, updated_at)
      VALUES ('u_bob', NULL, NULL, '11223344', 'bob_hunter', '', 'Bob', 'member', 'free', '', 'zh', ?, ?, ?)
    `).run(nowIso, nowIso, nowIso);
    const bobRow = appDb.prepare(`SELECT * FROM users WHERE id = 'u_bob'`).get() as unknown as UserRow;
    const sess = createSession(appDb, 'u_bob', { nowMs, env });
    const bobCookie = sess.setCookieHeader.split(';')[0]!;

    // Before unlock: strictly free (max_tracking = 0, is_pro = false)
    const beforeCtx = extractAuthContext(
      appDb,
      { headers: { cookie: bobCookie } },
      new URL('https://reson.example.com/api/v1/auth/me'),
      { nowMs, env },
    );
    assert.equal(beforeCtx.is_pro, false);
    assert.equal(beforeCtx.plan_tier, 'free');
    assert.equal(beforeCtx.quotas.max_tracking, 0);
    assert.equal(beforeCtx.is_owner, false);

    // Submitting original author's URL (plain retweet copy mistake) must be rejected with TWEET_AUTHOR_MISMATCH
    await assert.rejects(
      () => verifyAndUnlockCampaign(appDb, bobRow, {
        proofUrl: 'https://x.com/reson_founder/status/1999999999999999999',
        nowMs,
      }),
      /属于 @reson_founder/,
    );

    // Submitting user's own quote-tweet URL passes fxtwitter verification
    const mockFxFetch = (async () => new Response(JSON.stringify({
      tweet: {
        text: 'Open source alpha radar looks great!',
        replying_to: null,
        quote: { author: { screen_name: 'reson_founder' } },
        author: { screen_name: 'bob_hunter' },
      },
    }), { status: 200 })) as typeof globalThis.fetch;

    const unlockRes = await verifyAndUnlockCampaign(appDb, bobRow, {
      proofUrl: 'https://x.com/bob_hunter/status/2000000000000000001',
      nowMs,
      fetchFn: mockFxFetch,
    });
    assert.equal(unlockRes.unlocked, true);
    assert.equal(unlockRes.access.has_access, true);
    assert.equal(unlockRes.access.access_reason, 'campaign');

    // After unlock: extractAuthContext & serializeUserProfile grant Pro experience (is_pro=true, max_tracking=150, is_owner=false)
    const afterCtx = extractAuthContext(
      appDb,
      { headers: { cookie: bobCookie } },
      new URL('https://reson.example.com/api/v1/auth/me'),
      { nowMs, env },
    );
    assert.equal(afterCtx.is_pro, true);
    assert.equal(afterCtx.effective_plan, 'pro');
    assert.equal(afterCtx.plan_tier, 'pro_personal');
    assert.equal(afterCtx.quotas.max_tracking, 150);
    assert.equal(afterCtx.quotas.official_tg_allowed, true);
    assert.equal(afterCtx.is_owner, false);

    const profile = serializeUserProfile(appDb, bobRow, nowMs);
    assert.equal(profile?.is_pro, true);
    assert.equal(profile?.is_owner, false);
    assert.equal(profile?.quotas.max_tracking, 150);

    // Verify 0 private owner-scout leakage + no 48h paywall lock on fresh project detail
    const freshCreatedAt = new Date(nowMs - 2 * 3600 * 1000).toISOString();
    intelDb.prepare(`
      INSERT INTO smart_accounts (
        handle, display_name, status, tier, weight, pinned_immune, entity_type,
        org_or_title, scout_style, ecosystem_slug, chain_tags_json, avatar_url,
        scout_power_score, hygiene_tier, created_at, updated_at
      ) VALUES ('secret_owner_hunter', 'Secret Hunter', 'active', 'S', 90, 1, 'community_hunter', '链上实战猎手', '全链实战', 'base', '[]', '', 92, 'normal', ?, ?)
    `).run(freshCreatedAt, freshCreatedAt);
    intelDb.prepare(`
      INSERT INTO projects (handle, display_name, chain_slug, chain_label, grade, pool_tier, signal_score, current_followers, first_seen_followers, first_seen_at, created_at, updated_at, one_liner_zh, first_discoverer)
      VALUES ('fresh_alpha_gem', 'Fresh Alpha Gem', 'base', 'Base', 'S', 'featured', 92, 420, 380, ?, ?, ?, '早期测试网项目', 'secret_owner_hunter')
    `).run(freshCreatedAt, freshCreatedAt, freshCreatedAt);
    intelDb.prepare(`
      INSERT INTO endorsement_edges (entity_handle, target_handle, discovery_mode, first_seen_at, last_seen_at)
      VALUES ('secret_owner_hunter', 'fresh_alpha_gem', 'live_delta', ?, ?)
    `).run(freshCreatedAt, freshCreatedAt);

    const detailRes = getProjectDetailProjected(appDb, intelDb, 'fresh_alpha_gem', {
      isPro: afterCtx.is_pro,
      isOwner: afterCtx.is_owner,
      userId: afterCtx.activeUserId,
      lang: 'zh',
      nowMs,
    });
    assert.ok(detailRes && !detailRes.locked, 'Campaign-unlocked user must not hit 48h paywall lock');
    const detailJson = JSON.stringify(detailRes.detail);
    assert.equal(detailJson.includes('secret_owner_hunter'), false, 'Campaign user must NEVER see owner private scout handle');

    // Revoke grant -> immediately falls back to free (max_tracking = 0, is_pro = false)
    adminUpdateUserAccess(appDb, 'u_bob', 'revoke', nowMs + 60_000);
    const revokedCtx = extractAuthContext(
      appDb,
      { headers: { cookie: bobCookie } },
      new URL('https://reson.example.com/api/v1/auth/me'),
      { nowMs: nowMs + 60_000, env },
    );
    assert.equal(revokedCtx.is_pro, false);
    assert.equal(revokedCtx.plan_tier, 'free');
    assert.equal(revokedCtx.quotas.max_tracking, 0);
    assert.equal(computeUserAccessState(appDb, bobRow, nowMs + 60_000).access_reason, 'revoked');

    // Verify adminUpdateUserAccess works on non-X user even when RESON_OWNER_X_USER_ID is empty
    appDb.prepare(`
      INSERT INTO users (id, email, telegram_user_id, x_user_id, x_username, x_avatar_url, display_name, role, plan_code, plan_expires_at, preferred_lang, created_at, last_login_at, updated_at)
      VALUES ('u_email', 'test@example.com', NULL, NULL, '', '', 'EmailUser', 'member', 'free', '', 'zh', ?, ?, ?)
    `).run(nowIso, nowIso, nowIso);
    const manualRes = adminUpdateUserAccess(appDb, 'u_email', 'grant_free', nowMs + 120_000);
    assert.equal(manualRes.access.has_access, true);
    assert.equal(manualRes.access.access_reason, 'manual');
  } finally {
    await fx.app.close();
  }
});
