/**
 * Static target definitions, seeded baseline researcher briefs, and low-level BSC/HTTP probes
 * for Reson Multi-Platform Launchpad New-Mode Monitor Agent.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

const BSC_RPCS = ['https://bsc-rpc.publicnode.com', 'https://bsc-dataseed.binance.org/'];
export const EIP1967_IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
export const EIP1967_BEACON_SLOT = '0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50';

export type LaunchpadPlatformId = 'flap' | 'four' | 'gang' | 'bsc_other';

export interface LaunchpadIntelReport {
  id: string;
  platform: LaunchpadPlatformId;
  change_source: 'contract' | 'website' | 'twitter' | 'miniapp';
  severity: 'critical' | 'high' | 'normal';
  headline_zh: string;
  summary_zh: string;
  bullets: string[];
  action_url: string;
  ai_status: 'ai_analyzed' | 'needs_researcher' | 'baseline';
  created_at: string;
}

export interface LaunchpadPlatformStatus {
  id: LaunchpadPlatformId;
  name: string;
  subtitle_zh: string;
  official_url: string;
  twitter_handle: string;
  watched_channels: Array<'contract' | 'website' | 'twitter'>;
  last_checked_at: string;
  alerts_count: number;
  status: 'monitoring' | 'alert';
}

export const PLATFORM_DEFS: Array<{
  id: LaunchpadPlatformId;
  name: string;
  subtitle_zh: string;
  official_url: string;
  twitter_handle: string;
}> = [
  { id: 'flap', name: 'Flap.sh', subtitle_zh: '模块化小程序发射台 & Vault 新玩法', official_url: 'https://flap.sh/apps', twitter_handle: 'flapdotsh' },
  { id: 'four', name: 'Four.meme / Openfour', subtitle_zh: 'BSC 主流发射台 · 新模板与 BAKE4 预售机制', official_url: 'https://four.meme', twitter_handle: 'four_meme_' },
  { id: 'gang', name: 'Gang.fun', subtitle_zh: 'Pad 3.0 · Agent ID 专属公平发射台', official_url: 'https://gang.fun', twitter_handle: 'gangdotfun' },
  { id: 'bsc_other', name: 'BSC 其他平台与情报源', subtitle_zh: '聚合监控 @_unisignal 与跨平台新模式异动', official_url: 'https://x.com/_unisignal', twitter_handle: '_unisignal' },
];

export const WATCHED_PROXIES: Array<{
  key: string;
  platform: LaunchpadPlatformId;
  label: string;
  address: string;
  slot: string;
  url: string;
}> = [
  { key: 'flap:presale_beacon', platform: 'flap', label: 'Flap 预售模块升级', address: '0x708bc854251ecc0cf44be53960f07a0dc2ec8635', slot: EIP1967_IMPL_SLOT, url: 'https://flap.sh/apps' },
  { key: 'flap:vault_mgr', platform: 'flap', label: 'Flap 玩法总管升级', address: '0x90497450f2a706f1951b5bdda52b4e5d16f34c06', slot: EIP1967_IMPL_SLOT, url: 'https://flap.sh/apps' },
  { key: 'four:token_mgr2', platform: 'four', label: 'Four.meme 主引擎升级', address: '0x5c952063c7fc8610ffdb798152d69f0b9550762b', slot: EIP1967_IMPL_SLOT, url: 'https://four.meme' },
  { key: 'four:openfour_core', platform: 'four', label: 'Openfour 核心引擎升级', address: '0xebe7b6c1089d9f72ad07f34e36d898e44e5e27f3', slot: EIP1967_IMPL_SLOT, url: 'https://four.meme' },
  { key: 'gang:pad_v3', platform: 'gang', label: 'Gang Pad 3.0 主合约升级', address: '0x2bebed4be8c8f46c17776c71d7a6a45dbc5cab29', slot: EIP1967_IMPL_SLOT, url: 'https://gang.fun' },
  { key: 'gang:router_v3', platform: 'gang', label: 'Gang Router 3.0 升级', address: '0xec9717e5c68b9f18fa76d3961c9cd7e67b5e61e7', slot: EIP1967_BEACON_SLOT, url: 'https://gang.fun' },
];

export const WATCHED_X_HANDLES = ['flapdotsh', 'four_meme_', 'openfour_dev', 'fourdotmemezh', 'gangdotfun', '_unisignal'] as const;

export function shaShort(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex').slice(0, 16);
}

export async function readBscStorage(address: string, slot: string): Promise<string | null> {
  for (const rpc of BSC_RPCS) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 5000);
    try {
      const resp = await fetch(rpc, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getStorageAt', params: [address, slot, 'latest'] }),
      });
      if (!resp.ok) continue;
      const j = (await resp.json()) as { result?: string };
      if (j.result && /^0x[0-9a-fA-F]{64}$/.test(j.result)) {
        return `0x${j.result.slice(-40).toLowerCase()}`;
      }
    } catch {
      continue;
    } finally {
      clearTimeout(t);
    }
  }
  return null;
}

export async function fetchText(url: string, timeoutMs = 7000): Promise<string | null> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'Mozilla/5.0 ResonLaunchpadAgent/1.0', Accept: 'application/json,text/html,*/*' },
    });
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

export interface ProbeChangeCandidate {
  snapKey: string;
  platform: LaunchpadPlatformId;
  sourceType: 'contract' | 'website' | 'twitter' | 'miniapp';
  fingerprint: string;
  rawTitle: string;
  diffDetail: string;
  actionUrl: string;
}

function stableGangCampaignSignature(rawJson: string): string {
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    const list: unknown[] = Array.isArray(parsed)
      ? parsed
      : Array.isArray((parsed as Record<string, unknown>)?.campaigns)
        ? ((parsed as Record<string, unknown>).campaigns as unknown[])
        : Array.isArray((parsed as Record<string, unknown>)?.data)
          ? ((parsed as Record<string, unknown>).data as unknown[])
          : [parsed];
    const stable = list.map((item) => {
      if (!item || typeof item !== 'object') return String(item);
      const o = item as Record<string, unknown>;
      return {
        id: o.id ?? o.slug ?? o.code ?? '',
        name: o.name ?? o.title ?? '',
        type: o.type ?? o.category ?? '',
        status: o.status ?? o.state ?? '',
        start: o.startTime ?? o.start_at ?? o.startsAt ?? '',
        end: o.endTime ?? o.end_at ?? o.endsAt ?? '',
      };
    });
    return JSON.stringify(stable);
  } catch {
    return rawJson.slice(0, 600);
  }
}

export async function collectWebsiteAndContractProbes(): Promise<ProbeChangeCandidate[]> {
  const out: ProbeChangeCandidate[] = [];

  const gangCfg = await fetchText('https://gang.fun/api/v3/config');
  if (gangCfg && gangCfg.startsWith('{')) {
    let cfgStable = gangCfg;
    try {
      const o = JSON.parse(gangCfg) as Record<string, unknown>;
      delete o.timestamp;
      delete o.serverTime;
      delete o.now;
      cfgStable = JSON.stringify(o);
    } catch { /* raw fallback */ }
    out.push({
      snapKey: 'website:gang:v3_config',
      platform: 'gang',
      sourceType: 'website',
      fingerprint: shaShort(cfgStable),
      rawTitle: 'Gang.fun V3 配置与模块发生变更',
      diffDetail: `Gang /api/v3/config 核心字段变化：${cfgStable.slice(0, 420)}`,
      actionUrl: 'https://gang.fun',
    });
  }
  const gangCamp = await fetchText('https://gang.fun/api/campaigns');
  if (gangCamp && (gangCamp.startsWith('{') || gangCamp.startsWith('['))) {
    const stableSig = stableGangCampaignSignature(gangCamp);
    out.push({
      snapKey: 'website:gang:campaigns',
      platform: 'gang',
      sourceType: 'website',
      fingerprint: shaShort(stableSig),
      rawTitle: 'Gang.fun 官方活动/新打新场次更新',
      diffDetail: `Gang /api/campaigns 场次列表变更：${stableSig.slice(0, 420)}`,
      actionUrl: 'https://gang.fun',
    });
  }
  const fourHtml = await fetchText('https://four.meme');
  if (fourHtml && fourHtml.length > 500) {
    const scripts = (fourHtml.match(/\/_next\/static\/[^"'\s]+\.js/g) || []).sort().slice(0, 20).join('|');
    if (scripts) {
      out.push({
        snapKey: 'website:four:frontend',
        platform: 'four',
        sourceType: 'website',
        fingerprint: shaShort(scripts),
        rawTitle: 'Four.meme 官网前端版本更新',
        diffDetail: '检测到 Four.meme 前端构建资源更新，可能伴随新预售/发射模式界面上线，请研究员检查最新入口。',
        actionUrl: 'https://four.meme',
      });
    }
  }
  const openfourHtml = await fetchText('https://openfour.dev');
  if (openfourHtml && openfourHtml.length > 500) {
    const scripts = (openfourHtml.match(/(?:\/_next\/static|\/assets)\/[^"'\s]+\.js/g) || []).sort().slice(0, 20).join('|');
    if (scripts) {
      out.push({
        snapKey: 'website:openfour:frontend',
        platform: 'four',
        sourceType: 'website',
        fingerprint: shaShort(scripts),
        rawTitle: 'OpenFour 官网与发射模板更新',
        diffDetail: '检测到 OpenFour (openfour.dev) 前端或模块模板更新，请研究员第一时间核查新发射机制（如 BAKE4/新曲线）。',
        actionUrl: 'https://openfour.dev',
      });
    }
  }
  for (const p of WATCHED_PROXIES) {
    const impl = await readBscStorage(p.address, p.slot);
    if (!impl || impl === '0x0000000000000000000000000000000000000000') continue;
    out.push({
      snapKey: `contract:${p.key}`,
      platform: p.platform,
      sourceType: 'contract',
      fingerprint: impl,
      rawTitle: `${p.label}（链上实现合约已切换）`,
      diffDetail: `${p.label} 检测到链上代理实现变更，可能上线了新的发币机制、税率规则或预售模块。`,
      actionUrl: p.url,
    });
  }
  return out;
}

export function seedBaselineReportsIfEmpty(appDb: DatabaseSync, nowIso: string): void {
  const row = appDb.prepare(`SELECT COUNT(*) AS c FROM launchpad_intel_reports`).get() as { c?: number };
  if (Number(row?.c || 0) > 0) return;

  const seeds: LaunchpadIntelReport[] = [
    {
      id: 'seed_four_bake4_20261203',
      platform: 'four',
      change_source: 'twitter',
      severity: 'high',
      headline_zh: 'Openfour BAKE4 预售新机制解读',
      summary_zh: 'Four.meme / Openfour 披露 BAKE4 固定价格预售机制，支持设置钱包限额与 Agent ID 参与门槛，募满自动迁移 PancakeSwap V2。',
      bullets: [
        '固定价格预售：总供应量 50% 用于预售，募集期 1 小时至 7 天，未募满前不可提前卖出',
        '到期未募满开放主动退款（非自动退款），募满后进 PancakeSwap V2 建池转为外盘交易',
        '参与限制灵活：支持单钱包限额及指定 Agent ID 门槛；基础费 1%（协议 0.2% + 开发者 0.8%），买卖税单边最高 10%',
      ],
      action_url: 'https://four.meme',
      ai_status: 'ai_analyzed',
      created_at: nowIso,
    },
    {
      id: 'seed_gang_pad3_upgrade_20261203',
      platform: 'gang',
      change_source: 'contract',
      severity: 'high',
      headline_zh: 'Gang Pad 3.0 合约与迁移模块升级',
      summary_zh: '监控捕获 Gang.fun Pad 3.0 主合约实现与流动性迁移模块更新，研究员正持续追踪其新玩法与周榜活动盘。',
      bullets: [
        'Gang.fun V3 配置新增并切换了流动性迁移模块（gangSwapMigrator），主合约同步完成升级',
        '内盘面向持有 .ai Agent ID 的币安 Agentic 钱包开放，具备 1% 单钱包上限保护',
        'Reson Agent 已 24h 监听 Gang V3 配置、周榜与合约变更，有新玩法第一时间推送',
      ],
      action_url: 'https://gang.fun',
      ai_status: 'ai_analyzed',
      created_at: nowIso,
    },
    {
      id: 'seed_flap_miniapps_20261203',
      platform: 'flap',
      change_source: 'miniapp',
      severity: 'normal',
      headline_zh: 'Flap 模块化小程序监控已全面就绪',
      summary_zh: '已接入 Flap 官方小程序目录（当前 13 个活跃玩法）与链上玩法总管合约，一旦上架全新小程序或产生龙一/龙二/龙三将秒级预警。',
      bullets: [
        '覆盖 BAgent、TapeX、MING 挖矿、ONE 发射台、机募等全部官方模块化玩法',
        '新小程序上线自动拆解一句话玩法 + 参与门槛，并自动追踪每个新玩法的前 3 个盘',
        '自动过滤日常随机土狗，只推高价值新模式与龙头盘',
      ],
      action_url: 'https://flap.sh/apps',
      ai_status: 'ai_analyzed',
      created_at: nowIso,
    },
  ];

  const stmt = appDb.prepare(`
    INSERT OR IGNORE INTO launchpad_intel_reports
    (id, platform, change_source, severity, headline_zh, summary_zh, mechanism_bullets_json, action_url, ai_status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const s of seeds) {
    stmt.run(s.id, s.platform, s.change_source, s.severity, s.headline_zh, s.summary_zh, JSON.stringify(s.bullets), s.action_url, s.ai_status, s.created_at);
  }
}
