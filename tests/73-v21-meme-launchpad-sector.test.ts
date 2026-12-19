/**
 * Suite 73 — V2.1 Meme Launchpad Dedicated Sector SSOT, Cross-Pool Anti-Burial,
 * Latest/Newest/Score Sorting & `sector_facets` Consistency (<260L).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { DISCOVER_SECTOR_META, classifyProjectSector } from '@reson/core';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-12-09T04:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const ENV_73 = {
  NODE_ENV: 'test',
  BEPUSDT_MOCK_MODE: '1',
  ADMIN_API_TOKEN: 'adm-73-meme-lp',
  AUTH_SESSION_SALT: 'salt-73-meme-lp',
};

test('73-1 [Sector SSOT]: classifyProjectSector accurately hits Meme Launchpads & strictly excludes ICO/IDO/AI-agent/tools', () => {
  const meta = DISCOVER_SECTOR_META.find((m) => m.slug === 'meme_launchpad');
  assert.deepEqual(meta, { slug: 'meme_launchpad', label_zh: 'Meme 发射台', label_en: 'Meme Launchpad' });

  // Positive real-world samples (including originally mislabeled defi_yield_stable / meme_culture / new_chains_infra / nft_collectibles)
  const positives: Array<[string, Parameters<typeof classifyProjectSector>[0]]> = [
    ['curveballdotfun (mislabeled defi_yield_stable + bonding_curve_fair)', {
      sector_narrative: 'defi_yield_stable', mechanism_type: 'bonding_curve_fair',
      one_liner_zh: 'Rise 链上的联合曲线公平发射台', one_liner_en: 'Bonding-curve meme launchpad on Rise',
    }],
    ['t0dotfun (Zero native launchpad)', {
      sector_narrative: 'launchpad', mechanism_type: 'bonding_curve_fair',
      one_liner_zh: '基于 LayerZero Zero Chain 主网的原生 Meme 发射台', one_liner_en: 'Native meme launchpad on Zero Chain',
    }],
    ['hanokfun (mislabeled meme_culture)', {
      sector_narrative: 'meme_culture', mechanism_type: '',
      one_liner_zh: 'GIWA 链上的韩风 Meme 发币平台（类 pump.fun）',
    }],
    ['mapaegiwa (mislabeled nft_collectibles)', {
      sector_narrative: 'nft_collectibles', mechanism_type: 'bonding_curve_fair',
      one_liner_zh: 'GIWA 生态公平发射台与内盘发射平台',
    }],
    ['blastdotfun (mislabeled new_chains_infra)', {
      sector_narrative: 'new_chains_infra', mechanism_type: '',
      one_liner_zh: 'Blast 生态一键发币与 Meme 发射台',
    }],
    ['ponsecosystem (mislabeled new_chains_infra)', {
      sector_narrative: 'new_chains_infra', mechanism_type: '',
      one_liner_en: 'Pons ecosystem meme coin launchpad with bonding curve',
    }],
    ['onlystreetsfun', {
      sector_narrative: 'meme_culture', mechanism_type: 'bonding_curve_fair',
      one_liner_zh: '主打街头文化的 Meme 公平发射台',
    }],
    ['zrofun', {
      sector_narrative: 'new_chains_infra', mechanism_type: '',
      one_liner_zh: 'Zero 生态一键发币与联合曲线发射台',
    }],
    ['cookhousememe', {
      sector_narrative: 'meme_culture', mechanism_type: '',
      one_liner_en: 'Community memecoin launchpad and bonding curve kitchen',
    }],
    ['gamapadcom / gama_giwa', {
      sector_narrative: 'launchpad', mechanism_type: '',
      one_liner_zh: 'GIWA 生态代币发射台',
    }],
    ['2hourfun', {
      sector_narrative: 'meme_culture', mechanism_type: '',
      one_liner_zh: '2 小时限时内盘联合曲线 Meme 发射台',
    }],
    ['numencash (mislabeled defi_yield_stable)', {
      sector_narrative: 'defi_yield_stable', mechanism_type: 'bonding_curve_fair',
      one_liner_zh: '结合收益分配机制的联合曲线发币平台',
    }],
    ['zerolotl (mislabeled nft_collectibles)', {
      sector_narrative: 'nft_collectibles', mechanism_type: '',
      one_liner_zh: 'Zero 链 Meme 公平发射与内盘交易平台',
    }],
    ['onepumpcc / pearlydotfun / jakdupump', {
      sector_narrative: 'meme_culture', mechanism_type: '',
      one_liner_zh: '类 pump.fun 一键发币平台，支持内盘打满毕业',
    }],
    ['direct slug meme_launchpad', {
      sector_narrative: 'meme_launchpad', one_liner_zh: '新链生态资产启动平台',
    }],
    ['no-presale meme launchpad (negated私募 does not false-exclude)', {
      sector_narrative: 'meme_culture', one_liner_zh: '无私募无预售的 Meme 公平发射台',
    }],
  ];
  for (const [label, sample] of positives) {
    assert.equal(classifyProjectSector(sample), 'meme_launchpad', `Expected meme_launchpad for ${label}`);
  }

  // Strict exclusions: IDO / ICO / crowdfunding / AI trading agent / terminal / micro-tool / pure NFT launchpad / meme coin
  const exclusions: Array<[string, Parameters<typeof classifyProjectSector>[0]]> = [
    ['backabledotbiz (Solana ICO fundraising)', {
      sector_narrative: 'launchpad',
      one_liner_zh: 'Solana 无许可 ICO 募资平台', one_liner_en: 'Permissionless ICO fundraising platform on Solana',
    }],
    ['legendofcrows (community crowdfunding launchpad)', {
      sector_narrative: 'launchpad',
      one_liner_zh: '社区众筹发射台', one_liner_en: 'Community crowdfunding launchpad',
    }],
    ['fixed-allocation IDO platform', {
      sector_narrative: 'launchpad',
      one_liner_zh: '多链 IDO 固定份额募资发射台',
    }],
    ['useagentos (open-source AI trading agent DEX with fairlaunch token)', {
      sector_narrative: 'ai_agent_compute',
      one_liner_zh: '本地开源 AI 交易代理 DEX，采用 fairlaunch token 分发',
      one_liner_en: 'Local open-source AI trading agent DEX with a fairlaunch token',
    }],
    ['meme trading terminal (mentions pump.fun)', {
      sector_narrative: 'defi_perps',
      one_liner_zh: 'Solana 高速 Meme 交易终端，支持 pump.fun 内盘狙击',
    }],
    ['pure token deployer micro-tool', {
      sector_narrative: 'tooling_abstraction',
      one_liner_zh: '无代码一键发币小工具，快速部署 ERC-20 合约',
    }],
    ['pure NFT art launchpad', {
      sector_narrative: 'nft_collectibles',
      one_liner_zh: '以太坊 NFT 发射台与艺术藏品铸造平台',
    }],
    ['plain meme coin launched on pump.fun', {
      sector_narrative: 'meme_culture',
      one_liner_zh: '诞生于 pump.fun 的社区柴犬 Meme 币',
    }],
  ];
  for (const [label, sample] of exclusions) {
    const got = classifyProjectSector(sample);
    assert.notEqual(got, 'meme_launchpad', `Must exclude ${label}, got ${got}`);
    if (label.includes('legendofcrows') || label.includes('backabledotbiz')) {
      assert.notEqual(got, 'infra_chain', `Excluded launchpad ${label} must NOT leak into infra_chain`);
    }
  }

  // Regression: genuine L1/L2/infra projects still classify as infra_chain
  assert.equal(
    classifyProjectSector({ sector_narrative: 'new_chains_infra', one_liner_zh: '高性能并行 EVM 公链与扩容基础设施' }),
    'infra_chain',
  );
  assert.equal(
    classifyProjectSector({ sector_narrative: 'infra', one_liner_en: 'Modular ZK-Rollup L2 execution layer and cross-chain bridge' }),
    'infra_chain',
  );
});

test('73-2 [Cross-Pool Anti-Burial, Sort Latest/Newest/Score & Facets Consistency]: featured+tracked+observation surfaced without mutating pool_tier', async () => {
  const fx = await startTestApp({ env: ENV_73, nowFn: () => NOW_MS });
  try {
    const { appDb, intelDb } = fx.app.deps;
    appDb.prepare(`
      INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
      VALUES
        ('u_pro_73', 'pro73@ar.io', 'member', 'pro_personal', '2027-01-01T00:00:00.000Z', ?, ?, ?),
        ('u_own_73', 'own73@ar.io', 'owner', 'pro_personal', '2027-01-01T00:00:00.000Z', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);
    const cookiePro = createSession(appDb, 'u_pro_73', { env: ENV_73, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;
    const cookieOwner = createSession(appDb, 'u_own_73', { env: ENV_73, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;

    const ins = intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label,
        sector_narrative, mechanism_type, signal_score,
        first_seen_followers, current_followers, one_liner_zh, one_liner_en,
        first_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // 1. Featured S-grade Meme Launchpad (oldest)
    ins.run('t0dotfun', 'T0.fun', 'featured', 'S', 'zero', 'Zero', 'launchpad', 'bonding_curve_fair', 92, 500, 4200, 'Zero 链原生 Meme 发射台', 'Native launchpad on Zero', '2026-11-10T00:00:00.000Z', '2026-11-10T00:00:00.000Z', NOW_ISO);
    // 2. Tracked A-grade Meme Launchpad (mid)
    ins.run('blastdotfun', 'Blast.fun', 'tracked', 'A', 'blast', 'Blast', 'new_chains_infra', '', 84, 300, 1800, 'Blast 生态一键发币与 Meme 发射台', 'Blast meme launchpad', '2026-11-25T00:00:00.000Z', '2026-11-25T00:00:00.000Z', NOW_ISO);
    // 3. Observation B-grade early gem (NEWEST — Curveball on Rise, originally mislabeled defi_yield_stable)
    ins.run('curveballdotfun', 'Curveball', 'observation', 'B', 'rise', 'Rise', 'defi_yield_stable', 'bonding_curve_fair', 71, 5, 262, 'Rise 链上的联合曲线公平发射台', 'Bonding-curve launchpad on Rise', '2026-12-08T22:00:00.000Z', '2026-12-08T22:00:00.000Z', NOW_ISO);
    // 4. Observation B-grade GIWA gem (2nd newest)
    ins.run('hanokfun', 'Hanok.fun', 'observation', 'B', 'giwa', 'GIWA', 'meme_culture', '', 68, 30, 340, 'GIWA 链类 pump.fun Meme 发币平台', 'GIWA meme launchpad', '2026-12-07T12:00:00.000Z', '2026-12-07T12:00:00.000Z', NOW_ISO);

    // Must be EXCLUDED from meme_launchpad view:
    ins.run('archived_pad', 'ArchivedPad', 'archived', 'A', 'solana', 'Solana', 'launchpad', 'bonding_curve_fair', 79, 100, 200, '已归档 Meme 发射台', 'Archived meme launchpad', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('dropped_pad', 'DroppedPad', 'dropped', 'B', 'solana', 'Solana', 'launchpad', 'bonding_curve_fair', 65, 80, 90, '已丢弃 Meme 发射台', 'Dropped meme launchpad', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('parked_pad', 'ParkedPad', 'parked', 'B', 'base', 'Base', 'launchpad', 'bonding_curve_fair', 66, 80, 95, '暂缓观察 Meme 发射台', 'Parked meme launchpad', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('reject_pad', 'RejectPad', 'observation', 'REJECT', 'base', 'Base', 'launchpad', 'bonding_curve_fair', 40, 20, 25, '被拒绝 Meme 发射台', 'Rejected meme launchpad', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('backabledotbiz', 'Backable', 'featured', 'A', 'solana', 'Solana', 'launchpad', '', 80, 400, 1200, 'Solana 无许可 ICO 募资平台', 'Permissionless ICO fundraising platform', '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z', NOW_ISO);
    ins.run('obs_other_ai', 'ObsOtherAI', 'observation', 'B', 'base', 'Base', 'ai_agent_compute', '', 70, 50, 120, '早期自主 AI Agent 智能体协议', 'Early autonomous AI agent', '2026-12-08T10:00:00.000Z', '2026-12-08T10:00:00.000Z', NOW_ISO);
    ins.run('featured_infra', 'RiseL2', 'featured', 'S', 'rise', 'Rise', 'new_chains_infra', '', 90, 2000, 15000, '高性能 L2 公链与执行层基础设施', 'High-speed L2 blockchain', '2026-11-01T00:00:00.000Z', '2026-11-01T00:00:00.000Z', NOW_ISO);

    type ListPayload = {
      total: number;
      items: Array<{ handle: string; pool_tier: string; grade: string; sector_slug: string; chain: string }>;
      sector_facets: Array<{ slug: string; label_zh: string; count: number }>;
      facets: { chains: Array<{ slug: string; count: number }>; sectors: Array<{ slug: string; count: number }> };
    };

    // 1. Default Discover list does NOT leak observation rows, yet sector_facets.meme_launchpad accurately equals cross-pool total (4)
    const defRes = (await reqJson(fx.baseUrl, '/api/v1/projects?lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.equal(defRes.items.some((i) => i.pool_tier === 'observation'), false, 'Default Discover must preserve 4-tier pool boundary');
    const defMemeFacet = defRes.sector_facets.find((f) => f.slug === 'meme_launchpad');
    assert.ok(defMemeFacet, 'Default sector_facets must include meme_launchpad');
    assert.equal(defMemeFacet!.count, 4, 'Default badge count must match cross-pool meme_launchpad total');
    assert.equal(defRes.facets.sectors.find((f) => f.slug === 'meme_launchpad')?.count, 4);

    // 2. GET /api/v1/projects?sector=meme_launchpad&sort=latest surfaces featured + tracked + observation in first_seen_at DESC order
    const latestRes = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.equal(latestRes.total, 4);
    assert.deepEqual(
      latestRes.items.map((i) => i.handle),
      ['curveballdotfun', 'hanokfun', 'blastdotfun', 't0dotfun'],
    );
    assert.equal(latestRes.sector_facets.find((f) => f.slug === 'meme_launchpad')?.count, latestRes.total);
    assert.ok(latestRes.items.every((i) => i.sector_slug === 'meme_launchpad'));
    assert.equal(latestRes.items[0]!.pool_tier, 'observation');
    assert.equal(latestRes.items[0]!.grade, 'B');
    assert.ok(latestRes.facets.chains.some((c) => c.slug === 'rise' && c.count === 1));

    // 3. sort=newest alias produces identical order, and /api/v1/discover reuses identical contract
    const newestRes = (await reqJson(fx.baseUrl, '/api/v1/discover?sector=meme_launchpad&sort=newest&lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.deepEqual(newestRes.items.map((i) => i.handle), ['curveballdotfun', 'hanokfun', 'blastdotfun', 't0dotfun']);

    // 4. sort=score ranks S -> A -> B by signal_score
    const scoreRes = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&sort=score&lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.deepEqual(scoreRes.items.map((i) => i.handle), ['t0dotfun', 'blastdotfun', 'curveballdotfun', 'hanokfun']);

    // 5. Stacking ecosystem=rise isolates Rise chain launchpad (Curveball)
    const riseRes = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&ecosystem=rise&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.deepEqual(riseRes.items.map((i) => i.handle), ['curveballdotfun']);

    // 6. Explicit pool=featured strictly respects pool parameter (no observation/tracked leakage) & consistent facet count
    const featRes = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&pool=featured&lang=zh', { cookie: cookiePro })).json!.data as ListPayload;
    assert.deepEqual(featRes.items.map((i) => i.handle), ['t0dotfun']);
    assert.equal(featRes.total, 1);
    assert.equal(featRes.sector_facets.find((f) => f.slug === 'meme_launchpad')?.count, 1);

    // 7. Explicit pool=observation (owner) strictly returns ONLY observation meme launchpads
    const obsRes = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&pool=observation&sort=latest&lang=zh', { cookie: cookieOwner })).json!.data as ListPayload;
    assert.deepEqual(obsRes.items.map((i) => i.handle), ['curveballdotfun', 'hanokfun']);
    assert.equal(obsRes.total, 2);

    // 8. Verify DB pool_tier was NEVER mutated for any observation project
    const cbRow = intelDb.prepare(`SELECT pool_tier, grade FROM projects WHERE handle = 'curveballdotfun'`).get() as { pool_tier: string; grade: string };
    assert.deepEqual({ ...cbRow }, { pool_tier: 'observation', grade: 'B' });
  } finally {
    await fx.app.close();
  }
});
