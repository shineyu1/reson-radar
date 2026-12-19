#!/usr/bin/env node
/**
 * Reson 最小离线可运行演示（零 API Key / 零外网 / 纯合成数据）
 *
 * 用法：
 *   npm run build
 *   npm run demo:offline
 *
 * 可选环境变量：
 *   PORT=3480  HOST=127.0.0.1
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServerApp } from '../apps/server/dist/app.js';
import { createStaticWebHandler } from '../apps/server/dist/static-web.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const PORT = Math.max(1, Math.min(65535, Number(process.env.PORT || 3480) || 3480));
const HOST = String(process.env.HOST || '127.0.0.1').trim() || '127.0.0.1';
const DEMO_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'reson-offline-demo-'));
const APP_DB_PATH = path.join(DEMO_DIR, 'app.db');
const INTEL_DB_PATH = path.join(DEMO_DIR, 'intel.db');
const WEB_DIST_DIR = path.join(REPO_ROOT, 'apps', 'web', 'dist');
const GOVERNANCE_DIR = path.join(REPO_ROOT, 'governance');

function makeDemoAvatarDataUri(letter, bgHex) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${bgHex}"/><text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle" fill="#ffffff" font-family="system-ui,sans-serif" font-size="28" font-weight="700">${letter}</text></svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function seedSyntheticDemoData(appDb, intelDb, nowMs) {
  const nowIso = new Date(nowMs).toISOString();
  const hAgo = (hours) => new Date(nowMs - hours * 3_600_000).toISOString();
  const hLater = (hours) => new Date(nowMs + hours * 3_600_000).toISOString();

  // Open gate so external visitors see the full workbench immediately with zero login wall
  appDb
    .prepare(
      `INSERT INTO campaign_settings (id, gate_enabled, campaign_enabled, target_x_handle, target_tweet_url, retention_days_required, updated_at)
       VALUES (1, 0, 0, '', '', 7, ?)
       ON CONFLICT(id) DO UPDATE SET gate_enabled = 0, campaign_enabled = 0, updated_at = excluded.updated_at`,
    )
    .run(nowIso);

  // Synthetic smart accounts (generic demo names only — zero real private hunters)
  const insertSmart = intelDb.prepare(`
    INSERT OR IGNORE INTO smart_accounts (
      handle, display_name, avatar_url, status, tier, weight, pinned_immune, entity_type,
      org_or_title, hygiene_tier, created_at, updated_at
    ) VALUES (?, ?, ?, 'active', ?, ?, 0, ?, ?, 'normal', ?, ?)
  `);
  insertSmart.run('demo_vc_alpha', 'Northstar Ventures (Demo)', makeDemoAvatarDataUri('N', '#2563eb'), 'S', 95, 'vc_fund', '示例一线加密基金', nowIso, nowIso);
  insertSmart.run('demo_chain_eco', 'Monad Ecosystem (Demo)', makeDemoAvatarDataUri('M', '#7c3aed'), 'S', 90, 'chain_official', '示例生态官方', nowIso, nowIso);
  insertSmart.run('demo_scout_01', 'DemoScout01', makeDemoAvatarDataUri('D', '#0f766e'), 'A', 75, 'community_hunter', '示例早期研究者', nowIso, nowIso);
  insertSmart.run('demo_scout_02', 'DemoScout02', makeDemoAvatarDataUri('D', '#0f766e'), 'A', 70, 'community_hunter', '示例早期研究者', nowIso, nowIso);

  // Synthetic Pre-TGE & early-stage projects across all 5 discover tabs
  const insertProject = intelDb.prepare(`
    INSERT OR REPLACE INTO projects (
      handle, display_name, avatar_url, pool_tier, grade, opportunity_kind,
      chain_slug, chain_label, sector_narrative, is_independent_launchpad, entity_kind,
      signal_score, confidence, current_followers, first_seen_followers,
      one_liner_zh, one_liner_en, why_worth_zh, why_worth_en,
      how_to_play_zh, how_to_play_en, risk_note_zh, risk_note_en,
      website_url, canonical_root_domain, docs_url, best_tweet_url,
      funding_label_zh, funding_verification_status, health_status,
      first_seen_at, last_tweet_at, last_x_polled_at, created_at, updated_at
    ) VALUES (
      ?, ?, ?, ?, ?, 'new_project',
      ?, ?, ?, ?, 'protocol_or_product',
      ?, 86, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, ?, ?,
      ?, ?, 'healthy',
      ?, ?, ?, ?, ?
    )
  `);

  const demoProjects = [
    {
      handle: 'solaris_pad_demo',
      display_name: 'SolarisPad (Demo)',
      pool_tier: 'featured',
      grade: 'S',
      chain_slug: 'solana',
      chain_label: 'Solana',
      sector: 'meme_launchpad',
      isLaunchpad: 1,
      score: 92,
      followers: 4820,
      firstFollowers: 640,
      oneLinerZh: '面向早期创作者的公平发射台，采用动态联合曲线与防狙击保护机制，测试网已开放。',
      oneLinerEn: 'Fair-launch meme & creator launchpad on Solana with dynamic bonding curve and anti-sniper guard.',
      whyWorthZh: '公开测试网刚上线 48 小时内获得多位生态研究者关注，具备清晰创作者分润机制。',
      whyWorthEn: 'Strong early ecosystem resonance within 48h of public testnet launch.',
      howToPlayZh: '连接测试网钱包领取水龙头，完成 1 次模拟发币与 3 笔测试交易即可获得早鸟徽章。',
      howToPlayEn: 'Connect testnet wallet, claim faucet, create 1 test launch and complete 3 swaps.',
      riskNoteZh: '演示示例项目：仅用于展示 Reson 离线界面形态，非真实投资标的。',
      riskNoteEn: 'Synthetic demo project for offline Reson walkthrough only.',
      website: 'https://solaris-pad.example.com',
      domain: 'solaris-pad.example.com',
      docs: 'https://docs.solaris-pad.example.com',
      tweet: 'https://x.com/solaris_pad_demo/status/1000000000000000001',
      funding: '$4.5M 种子轮 (Demo)',
      fundingStatus: 'verified',
      firstSeen: hAgo(72),
      lastTweet: hAgo(2),
    },
    {
      handle: 'satoshi_vault_demo',
      display_name: 'SatoshiVault (Demo)',
      pool_tier: 'featured',
      grade: 'S',
      chain_slug: 'bitcoin',
      chain_label: 'Bitcoin',
      sector: 'btc_ecosystem',
      isLaunchpad: 0,
      score: 89,
      followers: 8150,
      firstFollowers: 1900,
      oneLinerZh: '基于 BitVM2 的比特币原生收益金库协议，支持无信任跨链抵押与早鸟白名单候补。',
      oneLinerEn: 'Bitcoin-native yield vault powered by BitVM2 with trust-minimized collateral.',
      whyWorthZh: 'BTCFi 赛道高关注早期基础设施，主网前已公布首期白名单窗口。',
      whyWorthEn: 'High-conviction BTCFi early infrastructure with upcoming pre-mainnet whitelist.',
      howToPlayZh: '前往官网登记候补邮箱与 BTC 钱包地址，完成测试网 Signet 存款交互（约 5 分钟，零成本）。',
      howToPlayEn: 'Join waitlist and complete 1 Signet testnet deposit (~5 mins, zero gas cost).',
      riskNoteZh: '演示示例项目：主网尚未上线，所有数据均为本地合成。',
      riskNoteEn: 'Synthetic demo project.',
      website: 'https://satoshivault.example.com',
      domain: 'satoshivault.example.com',
      docs: 'https://docs.satoshivault.example.com',
      tweet: 'https://x.com/satoshi_vault_demo/status/1000000000000000002',
      funding: '$8M 种子轮 (Demo)',
      fundingStatus: 'verified',
      firstSeen: hAgo(80),
      lastTweet: hAgo(4),
    },
    {
      handle: 'pixelforge_gg_demo',
      display_name: 'PixelForge Arena (Demo)',
      pool_tier: 'featured',
      grade: 'A',
      chain_slug: 'base',
      chain_label: 'Base',
      sector: 'gamefi',
      isLaunchpad: 0,
      score: 84,
      followers: 6320,
      firstFollowers: 1450,
      oneLinerZh: '全链像素风战术竞技与庄园经营链游，首个公开封测赛季即将开启。',
      oneLinerEn: 'Onchain pixel tactics & crafting RPG game launching Season 0 closed beta on Base.',
      whyWorthZh: '核心团队具备成熟独立游戏开发背景，封测通行证限时免费铸造。',
      whyWorthEn: 'Experienced indie game team with free-mint Season 0 playtest pass.',
      howToPlayZh: '绑定钱包申请 Season 0 试玩资格，每日完成 2 局对战累积赛季积分。',
      howToPlayEn: 'Register wallet for Season 0 playtest pass and complete daily matches.',
      riskNoteZh: '演示示例项目：仅用于本地离线体验。',
      riskNoteEn: 'Synthetic demo project.',
      website: 'https://pixelforge.example.com',
      domain: 'pixelforge.example.com',
      docs: 'https://docs.pixelforge.example.com',
      tweet: 'https://x.com/pixelforge_gg_demo/status/1000000000000000003',
      funding: '未公布',
      fundingStatus: 'unannounced',
      firstSeen: hAgo(92),
      lastTweet: hAgo(6),
    },
    {
      handle: 'nebula_relic_nft_demo',
      display_name: 'Nebula Relics (Demo)',
      pool_tier: 'featured',
      grade: 'A',
      chain_slug: 'ethereum',
      chain_label: 'Ethereum',
      sector: 'nft',
      isLaunchpad: 0,
      score: 81,
      followers: 3910,
      firstFollowers: 920,
      oneLinerZh: '动态演化的链上生成艺术 NFT 系列，采用免费铸造 + 社区共创白名单机制。',
      oneLinerEn: 'Dynamic onchain generative art NFT collection with free-mint community allowlist.',
      whyWorthZh: '多位链上艺术藏家与研究者近期集中关注，免费 Mint 门槛低。',
      whyWorthEn: 'Concentrated collector resonance with low-barrier free mint.',
      howToPlayZh: '提交作品交互或参与官方 Discord 抽签获取 Free Mint 白名单，限时 48 小时开放。',
      howToPlayEn: 'Join allowlist raffle for 48h free mint window.',
      riskNoteZh: '演示示例项目：仅用于本地离线体验。',
      riskNoteEn: 'Synthetic demo project.',
      website: 'https://nebularelics.example.com',
      domain: 'nebularelics.example.com',
      docs: '',
      tweet: 'https://x.com/nebula_relic_nft_demo/status/1000000000000000004',
      funding: '未公布',
      fundingStatus: 'unannounced',
      firstSeen: hAgo(104),
      lastTweet: hAgo(9),
    },
    {
      handle: 'hyper_orderbook_demo',
      display_name: 'HyperBook Perps (Demo)',
      pool_tier: 'observation',
      grade: 'B',
      chain_slug: 'monad',
      chain_label: 'Monad',
      sector: 'defi',
      isLaunchpad: 0,
      score: 74,
      followers: 1580,
      firstFollowers: 410,
      oneLinerZh: 'Monad 生态低延迟全链中央限价订单簿永续合约协议，处于早期内部测试阶段。',
      oneLinerEn: 'Low-latency onchain CLOB perpetual DEX building natively on Monad.',
      whyWorthZh: '早期低粉阶段已获生态开发者关注，适合放进观察池持续跟踪测试网节点。',
      whyWorthEn: 'Early low-follower builder project worth monitoring for public testnet.',
      howToPlayZh: '暂未开放公开交互，建议先点击「追踪」等待测试网上线通知。',
      howToPlayEn: 'No public entry yet; track project to get notified when testnet opens.',
      riskNoteZh: '演示示例项目：当前仍在早期观察池。',
      riskNoteEn: 'Synthetic demo project.',
      website: 'https://hyperbook.example.com',
      domain: 'hyperbook.example.com',
      docs: '',
      tweet: 'https://x.com/hyper_orderbook_demo/status/1000000000000000005',
      funding: '未公布',
      fundingStatus: 'unannounced',
      firstSeen: hAgo(118),
      lastTweet: hAgo(14),
    },
  ];

  const avatarColors = ['#0ea5e9', '#f59e0b', '#8b5cf6', '#ec4899', '#10b981'];
  for (let idx = 0; idx < demoProjects.length; idx += 1) {
    const p = demoProjects[idx];
    const avatarUrl = makeDemoAvatarDataUri(p.display_name[0] || 'R', avatarColors[idx % avatarColors.length]);
    insertProject.run(
      p.handle, p.display_name, avatarUrl, p.pool_tier, p.grade,
      p.chain_slug, p.chain_label, p.sector, p.isLaunchpad,
      p.score, p.followers, p.firstFollowers,
      p.oneLinerZh, p.oneLinerEn, p.whyWorthZh, p.whyWorthEn,
      p.howToPlayZh, p.howToPlayEn, p.riskNoteZh, p.riskNoteEn,
      p.website, p.domain, p.docs, p.tweet,
      p.funding, p.fundingStatus,
      p.firstSeen, p.lastTweet, hAgo(0.1), p.firstSeen, nowIso,
    );
  }

  // Synthetic endorsement edges
  const insertEdge = intelDb.prepare(`
    INSERT OR IGNORE INTO endorsement_edges (
      entity_handle, target_handle, discovery_mode, source, source_type,
      endorse_weight, first_seen_at, last_seen_at
    ) VALUES (?, ?, 'live_delta', 'demo_seed', 'twitter_follow', 1.5, ?, ?)
  `);
  for (const h of ['solaris_pad_demo', 'satoshi_vault_demo', 'pixelforge_gg_demo']) {
    insertEdge.run('demo_vc_alpha', h, hAgo(16), hAgo(16));
    insertEdge.run('demo_scout_01', h, hAgo(14), hAgo(14));
    insertEdge.run('demo_scout_02', h, hAgo(12), hAgo(12));
  }
  insertEdge.run('demo_chain_eco', 'hyper_orderbook_demo', hAgo(20), hAgo(20));
  insertEdge.run('demo_scout_01', 'nebula_relic_nft_demo', hAgo(24), hAgo(24));

  // Synthetic milestones for Action Calendar
  const insertMs = intelDb.prepare(`
    INSERT OR IGNORE INTO project_milestones (
      project_handle, stage_key, stage_name_zh, stage_name_en,
      status, milestone_kind, starts_at, ends_at,
      time_label_zh, entry_url, source_url, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, 'dated', ?, ?, ?, ?, ?, ?, ?)
  `);
  insertMs.run(
    'solaris_pad_demo', 'public_testnet', '公开测试网激励窗口', 'Public Testnet Window',
    'ongoing', hAgo(12), hLater(72), '进行中 · 3 天后截止',
    'https://solaris-pad.example.com/testnet', 'https://x.com/solaris_pad_demo/status/1000000000000000001',
    nowIso, nowIso,
  );
  insertMs.run(
    'satoshi_vault_demo', 'whitelist_signup', 'Signet 白名单登记开启', 'Signet Whitelist Open',
    'upcoming', hLater(18), hLater(96), '18 小时后开启',
    'https://satoshivault.example.com/waitlist', 'https://x.com/satoshi_vault_demo/status/1000000000000000002',
    nowIso, nowIso,
  );
  insertMs.run(
    'pixelforge_gg_demo', 'season0_mint', 'Season 0 试玩通行证铸造', 'Season 0 Pass Mint',
    'upcoming', hLater(36), hLater(120), '36 小时后开启',
    'https://pixelforge.example.com/mint', 'https://x.com/pixelforge_gg_demo/status/1000000000000000003',
    nowIso, nowIso,
  );

  // Synthetic signals for inspector feed
  const insertSig = intelDb.prepare(`
    INSERT OR IGNORE INTO signal_pool (
      dedup_key, project_handle, source_type, certainty, pool_status,
      title_zh, title_en, summary_zh, summary_en, source_url,
      event_occurred_at, created_at, updated_at
    ) VALUES (?, ?, 'tracked_tweet', 'confirmed_actionable', 'held_in_pool', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertSig.run(
    'demo:solaris:1', 'solaris_pad_demo',
    'SolarisPad 公开测试网上线，开放早鸟徽章交互',
    'SolarisPad public testnet live with early bird badge',
    '官方宣布测试网水龙头与模拟发射功能全面开放，完成 3 笔交互即可记录早鸟资格。',
    'Public testnet faucet and launch simulation are now live.',
    'https://x.com/solaris_pad_demo/status/1000000000000000001',
    hAgo(2), hAgo(2), nowIso,
  );
  insertSig.run(
    'demo:satoshi:1', 'satoshi_vault_demo',
    'SatoshiVault 公布 BitVM2 Signet 白名单时间窗口',
    'SatoshiVault announces BitVM2 Signet whitelist schedule',
    '首期白名单将于 18 小时后开放，零 Gas 成本参与早期测试金库。',
    'First whitelist cohort opens in 18h with zero gas cost.',
    'https://x.com/satoshi_vault_demo/status/1000000000000000002',
    hAgo(4), hAgo(4), nowIso,
  );
}

async function main() {
  const demoEnv = {
    ...process.env,
    NODE_ENV: 'development',
    RESON_ROLE: 'all',
    HOST,
    PORT: String(PORT),
    PUBLIC_APP_URL: `http://${HOST}:${PORT}`,
    APP_DB_PATH,
    INTEL_DB_PATH,
    GOVERNANCE_DIR,
    BRAIN_ENGINE: 'stub',
    OPEN_BETA_PRO_PREVIEW: '1',
    LIVE_SENSORS_ENABLED: '0',
    DELIVERY_DRY_RUN: '1',
    OUTBOX_LOOP_ENABLED: '0',
    CT_LOG_LAUNCHPAD_RADAR_ENABLED: '0',
    GITHUB_WEB3_RADAR_ENABLED: '0',
    CHAIN_PORTAL_RADAR_ENABLED: '0',
    CHAIN_OPPORTUNITY_RADAR_ENABLED: '0',
    ADMIN_API_TOKEN: 'demo_local_only_admin_token_not_for_prod',
    INTERNAL_INGEST_TOKEN: 'demo_local_only_ingest_token_not_for_prod',
    AUTH_SESSION_SALT: 'demo_local_only_session_salt_not_for_prod',
  };

  const app = createServerApp({
    appDbPath: APP_DB_PATH,
    intelDbPath: INTEL_DB_PATH,
    governanceDir: GOVERNANCE_DIR,
    webDistDir: WEB_DIST_DIR,
    env: demoEnv,
    role: 'all',
    autoStartBackground: false,
  });

  seedSyntheticDemoData(app.deps.appDb, app.deps.intelDb, Date.now());

  const spaReady = createStaticWebHandler({ webDistDir: WEB_DIST_DIR, env: demoEnv }).isAvailable();

  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(PORT, HOST, () => resolve(undefined));
  });

  console.log('');
  console.log('====================================================================');
  console.log(`  Reson 离线演示已启动（零 API Key / 零外呼 / 纯合成数据）`);
  console.log(`  访问地址:   http://${HOST}:${PORT}`);
  console.log(`  健康检查:   http://${HOST}:${PORT}/api/v1/health`);
  console.log(`  项目接口:   http://${HOST}:${PORT}/api/v1/projects`);
  console.log(`  前端 SPA:   ${spaReady ? '已就绪 (apps/web/dist)' : '未构建（请先运行 npm run build）'}`);
  console.log(`  临时数据:   ${DEMO_DIR}（退出自动清理）`);
  console.log('  按 Ctrl+C 停止服务。');
  console.log('====================================================================');
  console.log('');

  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    try {
      await app.close();
    } finally {
      try { fs.rmSync(DEMO_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
      process.exit(0);
    }
  };
  process.on('SIGINT', () => { void shutdown(); });
  process.on('SIGTERM', () => { void shutdown(); });
}

main().catch((err) => {
  console.error('[reson-offline-demo] failed to start:', err);
  try { fs.rmSync(DEMO_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(1);
});
