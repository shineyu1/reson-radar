/**
 * Suite 38 — Wave 18 Universal Foolproof Search & Copy-Paste Normalization (<220L).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { normalizeUserSearchQuery } from '@reson/core';
import { openDualDatabases } from '@reson/db';
import { searchProjectsUniversal } from '../apps/server/src/domain/project-search.js';
import { listProjectsWithFilters } from '../apps/server/src/domain/project-presenter.js';
import { listHeavyweightProjects } from '../apps/server/src/domain/heavyweights-presenter.js';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-11-30T13:15:00.000Z';
const OLD_ISO = '2026-10-01T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const ENV_38 = { NODE_ENV: 'test', ADMIN_API_TOKEN: 'adm-38-srch', AUTH_SESSION_SALT: 'salt-38-srch' };

test('38-1 [Pure Normalizer]: handles @handle, ＠handle, @@Handle, X/Twitter URLs, mixed copy-paste & website URLs', () => {
  for (const input of [
    '@openhypecom',
    '＠openhypecom',
    '  @@OpenHypeCom  ',
    '\u200B@openhypecom\uFEFF',
    'https://x.com/openhypecom',
    'https://x.com/openhypecom/status/1999?s=46',
    'twitter.com/openhypecom',
    'mobile.twitter.com/openhypecom/status/123',
  ]) {
    const out = normalizeUserSearchQuery(input);
    assert.equal(out.extractedHandle, 'openhypecom', `extractedHandle mismatch for ${JSON.stringify(input)}`);
    assert.equal(out.normalizedQuery, 'openhypecom', `normalizedQuery mismatch for ${JSON.stringify(input)}`);
  }

  const mixed = normalizeUserSearchQuery('OpenHype @openhypecom');
  assert.equal(mixed.extractedHandle, 'openhypecom');
  assert.ok(mixed.tokens.includes('openhype') && mixed.tokens.includes('openhypecom'));

  const withTime = normalizeUserSearchQuery('@openhypecom · 2h');
  assert.equal(withTime.extractedHandle, 'openhypecom');

  const siteRoot = normalizeUserSearchQuery('https://www.kast.xyz/');
  assert.equal(siteRoot.extractedDomain, 'kast.xyz');
  assert.equal(siteRoot.normalizedQuery, 'kast.xyz');
  assert.equal(siteRoot.extractedHandle, '');

  const siteDeep = normalizeUserSearchQuery('https://www.kast.xyz/earn?ref=1');
  assert.equal(siteDeep.extractedDomain, 'kast.xyz');
  assert.equal(siteDeep.normalizedQuery, 'kast.xyz');

  // Reserved X paths are NEVER extracted as handles
  for (const reserved of ['https://x.com/home', 'https://x.com/explore', 'https://x.com/i/bookmarks']) {
    assert.equal(normalizeUserSearchQuery(reserved).extractedHandle, '', `reserved path must not extract handle: ${reserved}`);
  }
});

test('38-2 [HTTP Search, Discover, Heavyweights & Admin]: @/＠/X-URL/mixed/website queries return exact #1 matches', async () => {
  const fx = await startTestApp({ env: ENV_38, nowFn: () => NOW_MS });
  try {
    const { appDb, intelDb } = fx.app.deps;
    appDb.prepare(
      `INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
       VALUES ('u_pro_38', 'pro38@ar.io', 'member', 'pro_personal', '2028-01-01T00:00:00Z', ?, ?, ?)`,
    ).run(NOW_ISO, NOW_ISO, NOW_ISO);
    const proCookie = createSession(appDb, 'u_pro_38', { env: ENV_38 }).setCookieHeader.split(';')[0]!;

    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, opportunity_kind, token_status, campaign_gen,
        chain_slug, chain_label, signal_score, current_followers, funding_verification_status,
        funding_amount_usd, funding_label_zh, entry_play_tag_zh, website_url, canonical_root_domain,
        one_liner_zh, first_seen_at, created_at, updated_at
      ) VALUES
        ('openhype_other', 'OpenHype Clone', 'featured', 'S', 'new_project', 'pre_tge', 'genesis_s1', 'hyperevm', 'HyperEVM', 95, 20000, 'none', NULL, '', '', 'https://clone.xyz', 'clone.xyz', '竞品项目', ?, ?, ?),
        ('openhypecom', 'OpenHype', 'featured', 'A', 'new_project', 'pre_tge', 'genesis_s1', 'hyperevm', 'HyperEVM', 78, 8000, 'none', NULL, '', '', 'https://openhype.xyz', 'openhype.xyz', 'HyperEVM 生态协议', ?, ?, ?),
        ('obs_only_handle', 'ObsAlpha', 'observation', 'PENDING', 'new_project', 'pre_tge', 'genesis_s1', 'giwa', 'GIWA', 55, 1500, 'none', NULL, '', '', '', '', '水下观察项目', ?, ?, ?),
        ('kastxyz', 'KAST', 'featured', 'S', 'new_project', 'pre_tge', 'genesis_s1', 'solana', 'Solana', 88, 67000, 'verified', 90000000, '$90M 融资', '积分 + Discord 身份', 'https://www.kast.xyz/earn', 'kast.xyz', '稳定币支付卡', ?, ?, ?)
    `).run(OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO, OLD_ISO);

    intelDb.prepare(`
      INSERT INTO smart_accounts (handle, display_name, status, tier, weight, created_at, updated_at)
      VALUES ('quang250802', 'Quang', 'active', 'A', 66, ?, ?)
    `).run(OLD_ISO, OLD_ISO);

    // 1. /api/v1/search across all idiot-proof copy-paste formats -> openhypecom ranked #1 above higher-score partial match
    for (const rawQ of [
      '@openhypecom',
      '＠openhypecom',
      '  @@OpenHypeCom  ',
      'https://x.com/openhypecom',
      'https://x.com/openhypecom/status/1999?s=46',
      'OpenHype @openhypecom',
    ]) {
      const res = await reqJson(fx.baseUrl, `/api/v1/search?q=${encodeURIComponent(rawQ)}&lang=zh`, { cookie: proCookie });
      assert.equal(res.status, 200, `search failed for ${rawQ}`);
      const projects = (res.json!.data as { projects: Array<{ handle: string }> }).projects;
      assert.ok(projects.length >= 1, `expected >=1 search hit for ${rawQ}`);
      assert.equal(projects[0]!.handle, 'openhypecom', `expected openhypecom at #1 for ${rawQ}, got ${projects[0]!.handle}`);
    }

    // 2. Exact observation fallback in /api/v1/search
    const obsRes = await reqJson(fx.baseUrl, `/api/v1/search?q=${encodeURIComponent('@obs_only_handle')}&lang=zh`, { cookie: proCookie });
    assert.equal(obsRes.status, 200);
    assert.equal((obsRes.json!.data as { projects: Array<{ handle: string }> }).projects[0]?.handle, 'obs_only_handle');

    // 3. /api/v1/projects?q=@openhypecom returns openhypecom
    const listRes = await reqJson(fx.baseUrl, `/api/v1/projects?q=${encodeURIComponent('@openhypecom')}&lang=zh`, { cookie: proCookie });
    assert.equal(listRes.status, 200);
    const listItems = (listRes.json!.data as { items: Array<{ handle: string }> }).items;
    assert.equal(listItems[0]?.handle, 'openhypecom');

    // 4. /api/v1/projects/heavyweights?q=@kastxyz and ?q=https://www.kast.xyz/ return kastxyz
    for (const hq of ['@kastxyz', 'https://www.kast.xyz/']) {
      const hwRes = await reqJson(fx.baseUrl, `/api/v1/projects/heavyweights?q=${encodeURIComponent(hq)}&lang=zh`, { cookie: proCookie });
      assert.equal(hwRes.status, 200);
      const hwItems = (hwRes.json!.data as { items: Array<{ handle: string }> }).items;
      assert.equal(hwItems[0]?.handle, 'kastxyz', `heavyweights failed for ${hq}`);
    }

    // 5. /api/v1/admin/smart-accounts?q=@quang250802 strips @ cleanly
    const saRes = await reqJson(fx.baseUrl, `/api/v1/admin/smart-accounts?q=${encodeURIComponent('@quang250802')}`, {
      headers: { 'x-admin-token': ENV_38.ADMIN_API_TOKEN },
    });
    assert.equal(saRes.status, 200);
    const saItems = (saRes.json!.data as { items: Array<{ handle: string }> }).items;
    assert.equal(saItems[0]?.handle, 'quang250802');
  } finally {
    await fx.app.close();
  }
});

test('38-3 [Read-Only Live intel.db Smoke]: @openhypecom, ＠openhypecom, X-URL, mixed copy-paste & @kastxyz / kast.xyz all hit #1', (t) => {
  const livePath = process.env.LIVE_INTEL_DB_PATH || '';
  if (!livePath || !fs.existsSync(livePath)) {
    t.skip('LIVE_INTEL_DB_PATH not configured');
    return;
  }
  const { appDb } = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  const liveIntel = new DatabaseSync(livePath, { readOnly: true });
  try {
    const hasOpenHype = liveIntel.prepare(`SELECT handle FROM projects WHERE LOWER(handle) = 'openhypecom'`).get();
    if (hasOpenHype) {
      for (const q of ['@openhypecom', '＠openhypecom', 'https://x.com/openhypecom', 'OpenHype @openhypecom']) {
        const res = searchProjectsUniversal(appDb, liveIntel, { q, lang: 'zh', isPro: true, userId: null, nowMs: NOW_MS });
        assert.equal(res.projects[0]?.handle?.toLowerCase(), 'openhypecom', `live search failed for ${q}`);
      }
      const disc = listProjectsWithFilters(appDb, liveIntel, { q: '@openhypecom', lang: 'zh', isPro: true, userId: null });
      assert.ok(disc.items.some((i) => String(i.handle).toLowerCase() === 'openhypecom'));
    }

    for (const hq of ['@kastxyz', 'https://www.kast.xyz/']) {
      const hw = listHeavyweightProjects(appDb, liveIntel, { q: hq, lang: 'zh', isPro: true, userId: null });
      assert.equal(String(hw.items[0]?.handle || '').toLowerCase(), 'kastxyz', `live heavyweights failed for ${hq}`);
    }
  } finally {
    liveIntel.close();
  }
});
