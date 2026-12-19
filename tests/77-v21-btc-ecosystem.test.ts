/**
 * Suite 77 — Reson V2.1 BTC Ecosystem SSOT, Unified Vertical Cross-Pool Anti-Burial,
 * Top Quick-View Pill Zero-Jump Counts & Orthogonal Filter Stacking (<= 380L).
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { createSession } from '../apps/server/src/auth/auth-service.js';
import {
  isBitcoinEcosystemProject,
  normalizeCanonicalChain,
  resolveProjectCanonicalChain,
} from '../apps/server/src/domain/chain-ecosystem-ssot.js';
import { reqJson, startTestApp } from './helpers/security-paywall-extra.js';

const NOW_ISO = '2026-12-09T12:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);
const ENV_77 = {
  NODE_ENV: 'test',
  BEPUSDT_MOCK_MODE: '1',
  ADMIN_API_TOKEN: 'adm-77-btc-eco',
  AUTH_SESSION_SALT: 'salt-77-btc-eco',
};

type DiscoverPayload = {
  total: number;
  unread_count: number;
  offset: number;
  limit: number;
  has_more: boolean;
  quick_view_counts: { meme_launchpad: number; btc_ecosystem: number; gamefi: number };
  items: Array<{
    handle: string;
    chain: string;
    chain_label?: string;
    pool_tier: string;
    grade: string;
    sector_slug: string;
    is_seen: boolean;
    is_pre_launch: boolean;
  }>;
  sector_facets: Array<{ slug: string; count: number }>;
  facets: {
    chains: Array<{ slug: string; name: string; count: number }>;
    sectors: Array<{ slug: string; count: number }>;
    quick_view_counts: { meme_launchpad: number; btc_ecosystem: number; gamefi: number };
  };
};

test('77-1 [BTC Ecosystem SSOT]: matches BTC L2 / meta-protocols & ambiguous native fallback while strictly blocking bare-BTC false positives', () => {
  // 1. Direct chain_slug / chain_label matchers
  const directBtcSlugs: Array<[string, string]> = [
    ['bitcoin', 'Bitcoin'],
    ['mezo', 'Mezo'],
    ['stacks', 'Stacks'],
    ['botanix', 'Botanix'],
    ['merlin', 'Merlin'],
    ['merlin_chain', 'Merlin Chain'],
    ['taproot', 'Taproot'],
    ['brc-20', 'BRC-20'],
    ['src-20', 'SRC-20'],
    ['arc-20', 'ARC-20'],
    ['op_net', 'OP_NET'],
    ['midl', 'MIDL'],
    ['rgb++', 'RGB++'],
    ['arch_network', 'Arch Network'],
    ['spark_btc', 'Spark BTC'],
    ['citrea', 'Citrea'],
    ['babylon', 'Babylon'],
    ['bitvm', 'BitVM'],
    ['fractal', 'Fractal Bitcoin'],
  ];
  for (const [slug, label] of directBtcSlugs) {
    assert.equal(normalizeCanonicalChain(slug, label)?.slug, 'bitcoin', `Expected bitcoin for ${slug} / ${label}`);
    assert.equal(normalizeCanonicalChain(slug, '')?.slug, 'bitcoin', `Expected bitcoin for bare slug ${slug}`);
  }

  // 2. Ambiguous chain_slug (multichain / unannounced / chain_agnostic / empty) + strict BTC native phrases
  const fallbackPositives: Array<[string, Parameters<typeof resolveProjectCanonicalChain>[0]]> = [
    ['@arch (Arch Network, originally multichain)', {
      chain_slug: 'multichain', chain_label: '多链',
      one_liner_zh: 'Arch Network 比特币原生应用层，为 Bitcoin 提供无桥可编程性',
      one_liner_en: 'Arch Network brings native programmability directly to Bitcoin',
    }],
    ['@goatnetwork (GOAT Network BTC L2, originally unannounced)', {
      chain_slug: 'unannounced', chain_label: '暂未公布',
      one_liner_zh: 'GOAT Network 去中心化 BTC L2，基于 BitVM2 实现原生收益',
      one_liner_en: 'GOAT Network is a decentralized Bitcoin Layer 2 using BitVM2',
    }],
    ['@rgb__market (RGB Market, originally unannounced)', {
      chain_slug: 'unannounced', chain_label: '',
      one_liner_zh: '比特币 RGB 协议原生资产市场与发射台',
      one_liner_en: 'RGB protocol asset marketplace on Bitcoin RGB',
    }],
    ['@debificom (DeBiFi BTCFi, originally chain_agnostic)', {
      chain_slug: 'chain_agnostic', chain_label: '通用 / 链无关',
      sector_narrative: 'btcfi',
      one_liner_zh: '去中心化 BTCFi 借贷与收益协议',
      one_liner_en: 'Non-custodial BTCFi lending and yield protocol',
    }],
    ['empty chain_slug with Runes / Ordinals / Taproot Assets', {
      chain_slug: '', chain_label: '',
      one_liner_en: 'Decentralized Runes & Taproot Assets launchpad on Lightning Network',
    }],
    ['empty chain_slug with Chinese 铭文/符文/大饼生态', {
      chain_slug: 'unknown', chain_label: '未知',
      one_liner_zh: '大饼生态首个铭文与符文跨协议流动性聚合器',
    }],
  ];
  for (const [label, sample] of fallbackPositives) {
    const resolved = resolveProjectCanonicalChain(sample);
    assert.deepEqual(resolved, { slug: 'bitcoin', name: 'Bitcoin' }, `Expected bitcoin for ${label}`);
    assert.equal(isBitcoinEcosystemProject(sample), true);
  }

  // 3. Strict false-positive exclusions (bare BTC mention in multi-chain / Perp DEX / wallet / quest / Ethereum Spark)
  const falsePositives: Array<[string, Parameters<typeof resolveProjectCanonicalChain>[0], string | null]> = [
    ['ioniamarkets (Hyperliquid options mentioning BTC)', {
      chain_slug: 'hyperevm', chain_label: 'HyperEVM',
      sector_narrative: 'defi_perps',
      one_liner_zh: 'Hyperliquid 生态链上期权协议，支持 BTC/ETH 期权交易',
      one_liner_en: 'On-chain options protocol on Hyperliquid for BTC and ETH',
    }, 'hyperevm'],
    ['tradeparchment (Sui perps mentioning BTC)', {
      chain_slug: 'sui', chain_label: 'Sui',
      sector_narrative: 'defi_perps',
      one_liner_zh: 'Sui 链上永续合约 DEX，支持 BTC、ETH、SUI 高杠杆交易',
      one_liner_en: 'Perpetual DEX on Sui supporting BTC, ETH, and SUI markets',
    }, 'sui'],
    ['wallet (OKX multi-chain wallet mentioning BTC)', {
      chain_slug: 'multichain', chain_label: '多链',
      sector_narrative: 'wallet_infra',
      one_liner_zh: 'OKX 多链 Web3 钱包，支持 BTC、ETH、Solana 等 100+ 公链资产与 Swap',
      one_liner_en: 'OKX multi-chain Web3 wallet supporting BTC, ETH, and Solana',
    }, 'multichain'],
    ['superboard_ (multi-chain quest platform mentioning BTC)', {
      chain_slug: 'multichain', chain_label: '多链',
      sector_narrative: 'consumer_social',
      one_liner_zh: '多链 Web3 任务平台，完成任务赢取 BTC 与 USDT 奖励',
      one_liner_en: 'Multi-chain quest platform to earn BTC and USDC rewards',
    }, 'multichain'],
    ['Ethereum Spark Protocol (explicit ethereum)', {
      chain_slug: 'ethereum', chain_label: 'Ethereum',
      sector_narrative: 'defi_yield_stable',
      one_liner_zh: 'Spark Protocol 以太坊去中心化借贷与 USDS 流动性协议，支持 ETH 与封装 BTC 抵押',
      one_liner_en: 'Spark Protocol on Ethereum — lending and liquidity for ETH, USDS, and wrapped BTC',
    }, 'ethereum'],
    ['Ethereum Spark Protocol (bare spark slug — NOT spark_btc)', {
      chain_slug: 'spark', chain_label: 'Spark',
      sector_narrative: 'defi_yield_stable',
      one_liner_en: 'Spark Protocol DeFi lending supporting ETH and BTC collateral',
    }, 'spark'],
    ['Unannounced generic perps mentioning bare BTC', {
      chain_slug: 'unannounced', chain_label: '暂未公布',
      one_liner_zh: '去中心化永续合约交易所，支持 BTC 与 ETH 100 倍合约交易',
      one_liner_en: 'Lightning-fast perpetual DEX trading BTC and ETH with 100x leverage',
    }, null],
  ];
  for (const [label, sample, expectedSlug] of falsePositives) {
    const resolved = resolveProjectCanonicalChain(sample);
    assert.equal(resolved?.slug ?? null, expectedSlug, `Must NOT misclassify ${label} as bitcoin`);
    assert.equal(isBitcoinEcosystemProject(sample), false, `isBitcoinEcosystemProject must be false for ${label}`);
  }
});

test('77-2 [Cross-Pool BTC Ecosystem, Explicit Pool Isolation, Zero-Jump Quick-View Counts & Orthogonal Stacking]', async () => {
  const fx = await startTestApp({ env: ENV_77, nowFn: () => NOW_MS });
  try {
    const { appDb, intelDb } = fx.app.deps;
    appDb.prepare(`
      INSERT INTO users (id, email, role, plan_code, plan_expires_at, created_at, last_login_at, updated_at)
      VALUES
        ('u_pro_77', 'pro77@ar.io', 'member', 'pro_personal', '2027-01-01T00:00:00.000Z', ?, ?, ?),
        ('u_own_77', 'own77@ar.io', 'owner', 'pro_personal', '2027-01-01T00:00:00.000Z', ?, ?, ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO, NOW_ISO);
    const cookiePro = createSession(appDb, 'u_pro_77', { env: ENV_77, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;
    const cookieOwner = createSession(appDb, 'u_own_77', { env: ENV_77, nowMs: NOW_MS }).setCookieHeader.split(';')[0]!;

    const ins = intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label,
        sector_narrative, mechanism_type, token_status, stage, signal_score,
        first_seen_followers, current_followers, one_liner_zh, one_liner_en,
        first_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    // --- 5 Active BTC Ecosystem projects across featured + tracked + observation ---
    // 1. Featured S-grade Arch Network (originally multichain -> fallback to bitcoin, pre-launch)
    ins.run('arch', 'Arch Network', 'featured', 'S', 'multichain', '多链', 'new_chains_infra', '', 'pre_tge', '测试网', 94, 800, 12000, 'Arch Network 比特币原生可编程应用层，测试网内测中', 'Arch Network Bitcoin-native execution layer on testnet', '2026-11-20T00:00:00.000Z', '2026-11-20T00:00:00.000Z', NOW_ISO);
    // 2. Tracked A-grade GOAT Network (originally unannounced -> fallback to bitcoin, already live)
    ins.run('goatnetwork', 'GOAT Network', 'tracked', 'A', 'unannounced', '暂未公布', 'new_chains_infra', '', 'live', '主网运行', 86, 600, 9500, 'GOAT Network 去中心化 BTC L2，主网已上线', 'GOAT Network Bitcoin Layer 2 live on mainnet', '2026-11-28T00:00:00.000Z', '2026-11-28T00:00:00.000Z', NOW_ISO);
    // 3. Observation B-grade RGB Market (originally unannounced -> fallback to bitcoin + ALSO meme_launchpad, pre-launch, newest)
    ins.run('rgb__market', 'RGB Market', 'observation', 'B', 'unannounced', '', 'launchpad', 'bonding_curve_fair', 'pre_tge', '白名单预热', 76, 120, 480, '比特币 RGB 协议原生资产市场与联合曲线 Meme 发射台，测试网筹备中', 'Bitcoin RGB bonding-curve meme launchpad coming soon', '2026-12-09T09:00:00.000Z', '2026-12-09T09:00:00.000Z', NOW_ISO);
    // 4. Observation B-grade DeBiFi (originally chain_agnostic -> fallback to bitcoin via BTCFi, pre-launch)
    ins.run('debificom', 'DeBiFi', 'observation', 'B', 'chain_agnostic', '通用 / 链无关', 'btcfi', '', 'pre_tge', 'Waitlist', 72, 90, 310, '去中心化 BTCFi 借贷与收益协议，白名单开放中', 'Non-custodial BTCFi protocol, waitlist open', '2026-12-08T18:00:00.000Z', '2026-12-08T18:00:00.000Z', NOW_ISO);
    // 5. Observation B-grade Mezo / OP_NET style project (direct chain_slug = mezo, pre-launch)
    ins.run('mezo_vaults', 'Mezo Vaults', 'observation', 'B', 'mezo', 'Mezo', 'defi_yield_stable', '', 'pre_tge', '积分预热', 70, 50, 260, 'Mezo 链上原生收益金库，即将上线主网', 'Native BTC yield vaults on Mezo, launching soon', '2026-12-07T10:00:00.000Z', '2026-12-07T10:00:00.000Z', NOW_ISO);

    // --- Non-BTC Meme Launchpad (featured) & Non-BTC Observation Meme Launchpad ---
    ins.run('t0dotfun', 'T0.fun', 'featured', 'S', 'zero', 'Zero', 'launchpad', 'bonding_curve_fair', 'pre_tge', '积分预热', 92, 500, 4200, 'Zero 链原生 Meme 发射台，主功能未上线', 'Zero native meme launchpad pre-launch', '2026-11-15T00:00:00.000Z', '2026-11-15T00:00:00.000Z', NOW_ISO);
    ins.run('curveballdotfun', 'Curveball', 'observation', 'B', 'rise', 'Rise', 'defi_yield_stable', 'bonding_curve_fair', 'pre_tge', '测试网内测', 71, 5, 260, 'Rise 链上的联合曲线公平发射台，测试网内测中', 'Rise bonding-curve launchpad in beta', '2026-12-09T06:00:00.000Z', '2026-12-09T06:00:00.000Z', NOW_ISO);

    // --- False-positive non-BTC projects mentioning bare BTC ---
    ins.run('ioniamarkets', 'Ionia', 'featured', 'A', 'hyperevm', 'HyperEVM', 'defi_perps', '', 'pre_tge', '测试网', 84, 300, 1900, 'Hyperliquid 期权协议，支持 BTC/ETH 期权交易', 'Hyperliquid options for BTC & ETH', '2026-12-05T00:00:00.000Z', '2026-12-05T00:00:00.000Z', NOW_ISO);
    ins.run('wallet', 'OKX Wallet', 'featured', 'A', 'multichain', '多链', 'wallet_infra', '', 'pre_tge', '测试网', 83, 400, 2200, 'OKX 多链钱包，支持 BTC/ETH/Solana 多链管理', 'OKX multi-chain wallet supporting BTC & ETH', '2026-12-04T00:00:00.000Z', '2026-12-04T00:00:00.000Z', NOW_ISO);

    // --- Inactive / Excluded BTC projects (must NEVER appear in ecosystem=bitcoin) ---
    ins.run('archived_btc', 'ArchivedBTC', 'archived', 'A', 'bitcoin', 'Bitcoin', 'btcfi', '', 'pre_tge', '停滞', 78, 100, 200, '已归档比特币生态协议', 'Archived BTC ecosystem protocol', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('dropped_btc', 'DroppedBTC', 'dropped', 'B', 'stacks', 'Stacks', 'btcfi', '', 'pre_tge', '丢弃', 65, 80, 90, '已丢弃 Stacks BTC 协议', 'Dropped Stacks BTC protocol', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('parked_btc', 'ParkedBTC', 'parked', 'B', 'botanix', 'Botanix', 'btcfi', '', 'pre_tge', '暂缓', 66, 80, 95, '暂缓观察 Botanix 协议', 'Parked Botanix BTC protocol', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);
    ins.run('reject_btc', 'RejectBTC', 'observation', 'REJECT', 'op_net', 'OP_NET', 'btcfi', '', 'pre_tge', '拒绝', 40, 20, 25, '被拒绝 OP_NET 协议', 'Rejected OP_NET BTC protocol', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', NOW_ISO);

    // 1. Default Discover view: zero observation leakage, yet top quick-view counts equal exact cross-pool totals (5 BTC, 3 Meme Launchpad)
    const defRes = (await reqJson(fx.baseUrl, '/api/v1/projects?lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(defRes.items.some((i) => i.pool_tier === 'observation'), false, 'Default Discover must preserve 4-tier pool boundary');
    assert.deepEqual(defRes.quick_view_counts, { meme_launchpad: 3, btc_ecosystem: 5, gamefi: 0 });
    assert.deepEqual(defRes.facets.quick_view_counts, { meme_launchpad: 3, btc_ecosystem: 5, gamefi: 0 });
    assert.equal(defRes.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 5, 'Default facets.chains.bitcoin must equal cross-pool BTC total (5), no jump');
    assert.equal(defRes.sector_facets.find((f) => f.slug === 'meme_launchpad')?.count, 3);
    assert.equal(defRes.items.find((i) => i.handle === 'arch')?.chain, 'bitcoin');

    // 2. Enter BTC Ecosystem quick view: surfaces all 5 active BTC projects across featured + tracked + observation, zero jump on pill counts!
    const btcLatest = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcLatest.total, 5);
    assert.equal(btcLatest.unread_count, 5);
    assert.deepEqual(
      btcLatest.items.map((i) => i.handle),
      ['rgb__market', 'debificom', 'mezo_vaults', 'goatnetwork', 'arch'],
    );
    assert.ok(btcLatest.items.every((i) => i.chain === 'bitcoin'));
    assert.equal(btcLatest.items[0]!.pool_tier, 'observation');
    assert.equal(btcLatest.items[0]!.grade, 'B');
    assert.deepEqual(btcLatest.quick_view_counts, defRes.quick_view_counts, 'Quick-view counts must NOT jump after entering ecosystem=bitcoin');
    assert.equal(btcLatest.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 5);
    assert.equal(btcLatest.sector_facets.find((f) => f.slug === 'meme_launchpad')?.count, 3);

    // Verify /api/v1/discover alias + sort=score + pagination + search q=...
    const btcScore = (await reqJson(fx.baseUrl, '/api/v1/discover?ecosystem=bitcoin&sort=score&limit=2&offset=0&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcScore.total, 5);
    assert.equal(btcScore.has_more, true);
    assert.deepEqual(btcScore.items.map((i) => i.handle), ['arch', 'goatnetwork']);

    const btcPage2 = (await reqJson(fx.baseUrl, '/api/v1/discover?ecosystem=bitcoin&sort=score&limit=2&offset=2&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcPage2.total, 5);
    assert.equal(btcPage2.has_more, true);
    assert.deepEqual(btcPage2.items.map((i) => i.handle), ['rgb__market', 'debificom']);

    const btcSearch = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&q=goat&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.deepEqual(btcSearch.items.map((i) => i.handle), ['goatnetwork']);
    assert.equal(btcSearch.total, 1);

    // 3. Enter Meme Launchpad quick view: top pill counts still identical (3 meme_launchpad, 5 btc_ecosystem) -> ZERO jump!
    const memeView = (await reqJson(fx.baseUrl, '/api/v1/projects?sector=meme_launchpad&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(memeView.total, 3);
    assert.deepEqual(memeView.items.map((i) => i.handle), ['rgb__market', 'curveballdotfun', 't0dotfun']);
    assert.deepEqual(memeView.quick_view_counts, defRes.quick_view_counts, 'Quick-view counts must NOT jump after entering sector=meme_launchpad');
    assert.equal(memeView.sector_facets.find((f) => f.slug === 'meme_launchpad')?.count, 3);

    // 4. Orthogonal stacking: ecosystem=bitcoin + sector=meme_launchpad -> exact cross-pool intersection (rgb__market)
    const btcMeme = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&sector=meme_launchpad&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcMeme.total, 1);
    assert.equal(btcMeme.unread_count, 1);
    assert.deepEqual(btcMeme.items.map((i) => i.handle), ['rgb__market']);
    assert.deepEqual(btcMeme.quick_view_counts, { meme_launchpad: 3, btc_ecosystem: 5, gamefi: 0 });

    // 5. Orthogonal stacking: ecosystem=bitcoin + pre_launch_only=1 -> excludes goatnetwork (live), keeps 4 pre-launch BTC gems
    const defPre = (await reqJson(fx.baseUrl, '/api/v1/projects?pre_launch_only=1&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    const btcPre = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&pre_launch_only=1&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcPre.total, 4);
    assert.deepEqual(btcPre.items.map((i) => i.handle), ['rgb__market', 'debificom', 'mezo_vaults', 'arch']);
    assert.ok(btcPre.items.every((i) => i.is_pre_launch === true));
    assert.deepEqual(defPre.quick_view_counts, btcPre.quick_view_counts, 'pre_launch_only=1 quick_view_counts must match before & after toggle');
    assert.equal(defPre.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 4);

    // 6. Shared-cache user overlay + unread_only=1 consistency after marking rgb__market seen
    assert.equal((await reqJson(fx.baseUrl, '/api/v1/projects/rgb__market/seen', { method: 'POST', cookie: cookiePro, body: {} })).status, 200);
    const btcAfterSeen = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&pre_launch_only=1&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcAfterSeen.total, 4);
    assert.equal(btcAfterSeen.unread_count, 3, 'Shared overlay must reflect unread_count=3 after marking observation BTC row seen');
    assert.equal(btcAfterSeen.items.find((i) => i.handle === 'rgb__market')?.is_seen, true);

    const btcUnreadPre = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&pre_launch_only=1&unread_only=1&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcUnreadPre.total, 3);
    assert.equal(btcUnreadPre.unread_count, 3);
    assert.deepEqual(btcUnreadPre.items.map((i) => i.handle), ['debificom', 'mezo_vaults', 'arch']);
    assert.equal(btcUnreadPre.quick_view_counts.btc_ecosystem, 3);
    assert.equal(btcUnreadPre.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 3);

    // 7. Alias ecosystem=btc normalizes cleanly to bitcoin quick view
    const btcAlias = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=btc&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(btcAlias.total, 5);
    assert.deepEqual(btcAlias.items.map((i) => i.handle), ['rgb__market', 'debificom', 'mezo_vaults', 'goatnetwork', 'arch']);

    // 8. Skipping a BTC project bypasses shared overlay cleanly & updates default/active counts consistently (5 -> 4)
    assert.equal((await reqJson(fx.baseUrl, '/api/v1/projects/mezo_vaults/state', { method: 'PATCH', cookie: cookiePro, body: { work_state: 'skipped' } })).status, 200);
    const defAfterSkip = (await reqJson(fx.baseUrl, '/api/v1/projects?lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    const btcAfterSkip = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&sort=latest&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.equal(defAfterSkip.quick_view_counts.btc_ecosystem, 4);
    assert.equal(defAfterSkip.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 4);
    assert.equal(btcAfterSkip.total, 4);
    assert.equal(btcAfterSkip.quick_view_counts.btc_ecosystem, 4);
    assert.equal(btcAfterSkip.items.some((i) => i.handle === 'mezo_vaults'), false);

    // 9. Explicit pool=featured & pool=observation strictly respect pool boundaries
    const btcFeat = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&pool=featured&lang=zh', { cookie: cookiePro })).json!.data as DiscoverPayload;
    assert.deepEqual(btcFeat.items.map((i) => i.handle), ['arch']);
    assert.equal(btcFeat.total, 1);
    assert.equal(btcFeat.quick_view_counts.btc_ecosystem, 1);
    assert.equal(btcFeat.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 1);

    const btcObs = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&pool=observation&sort=latest&lang=zh', { cookie: cookieOwner })).json!.data as DiscoverPayload;
    assert.deepEqual(btcObs.items.map((i) => i.handle), ['rgb__market', 'debificom', 'mezo_vaults']);
    assert.equal(btcObs.total, 3);

    // 10. Detail endpoint reflects identical canonical chain & DB pool_tier is NEVER mutated
    const archDet = (await reqJson(fx.baseUrl, '/api/v1/projects/arch', { cookie: cookiePro })).json!.data as { chain: string; chain_label: string };
    assert.equal(archDet.chain, 'bitcoin');
    assert.equal(archDet.chain_label, 'Bitcoin');

    const rgbRow = intelDb.prepare(`SELECT pool_tier, grade, chain_slug FROM projects WHERE handle = 'rgb__market'`).get() as {
      pool_tier: string; grade: string; chain_slug: string;
    };
    assert.deepEqual({ ...rgbRow }, { pool_tier: 'observation', grade: 'B', chain_slug: 'unannounced' });
  } finally {
    await fx.app.close();
  }
});

test('77-3 [Observation-Only BTC Zero-Jump]: default facets.chains & quick_view_counts surface BTC even when featured+tracked have 0 BTC rows', async () => {
  const fx = await startTestApp({ env: ENV_77, nowFn: () => NOW_MS });
  try {
    const { intelDb } = fx.app.deps;
    intelDb.prepare(`
      INSERT INTO projects (
        handle, display_name, pool_tier, grade, chain_slug, chain_label,
        sector_narrative, signal_score, one_liner_zh, one_liner_en,
        first_seen_at, created_at, updated_at
      ) VALUES
        ('sol_feat_only', 'SolFeat', 'featured', 'S', 'solana', 'Solana', 'infra', 90, 'Solana 执行层', 'Solana infra', '2026-12-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', ?),
        ('obs_opnet_1', 'OPNet1', 'observation', 'B', 'op_net', 'OP_NET', 'btcfi', 73, 'OP_NET 比特币 L1 合约协议', 'OP_NET Bitcoin L1 contracts', '2026-12-08T00:00:00.000Z', '2026-12-08T00:00:00.000Z', ?),
        ('obs_midl_2', 'MIDL2', 'observation', 'B', 'midl', 'MIDL', 'btcfi', 71, 'MIDL 比特币执行层', 'MIDL Bitcoin execution layer', '2026-12-09T00:00:00.000Z', '2026-12-09T00:00:00.000Z', ?)
    `).run(NOW_ISO, NOW_ISO, NOW_ISO);

    const defRes = (await reqJson(fx.baseUrl, '/api/v1/projects?lang=zh')).json!.data as DiscoverPayload;
    assert.equal(defRes.total, 1, 'Default list must still only show featured Solana row');
    assert.equal(defRes.quick_view_counts.btc_ecosystem, 2);
    assert.equal(defRes.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 2);

    const btcRes = (await reqJson(fx.baseUrl, '/api/v1/projects?ecosystem=bitcoin&sort=latest&lang=zh')).json!.data as DiscoverPayload;
    assert.equal(btcRes.total, 2);
    assert.equal(btcRes.quick_view_counts.btc_ecosystem, 2);
    assert.equal(btcRes.facets.chains.find((c) => c.slug === 'bitcoin')?.count, 2);
  } finally {
    await fx.app.close();
  }
});
