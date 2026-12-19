/**
 * Translates raw 0-Token engineering probe observations into plain, user-friendly
 * 5-step Mainnet Readiness verdicts, caution tips, and collapsible evidence items.
 */

import type { WatchedChainReadinessConfig } from './mainnet-readiness-config.js';
import type { ChainlistEntry, CrtProbeResult, HttpProbeResult, RpcProbeResult } from './mainnet-readiness-probes.js';

export type ReadinessStepState = 'done' | 'active' | 'pending';
export type ReadinessLevel = 'early' | 'warming' | 'imminent' | 'live';

export interface ReadinessStepItem {
  index: 1 | 2 | 3 | 4 | 5;
  key: 'testnet' | 'infra' | 'contracts' | 'bridge' | 'mainnet';
  state: ReadinessStepState;
  title_zh: string;
  title_en: string;
  summary_zh: string;
  summary_en: string;
}

export interface ReadinessUpdateItem {
  id: string;
  step: 1 | 2 | 3 | 4 | 5;
  headline_zh: string;
  headline_en: string;
  occurred_at: string;
  evidence_label_zh: string;
  evidence_label_en: string;
  evidence_url: string;
}

export interface ReadinessEvidenceItem {
  label_zh: string;
  label_en: string;
  detail: string;
  url: string;
  status: 'verified' | 'watching';
  checked_at: string;
}

export interface ChainReadinessSummary {
  completed_steps: number;
  total_steps: 5;
  level: ReadinessLevel;
  badge_zh: string;
  badge_en: string;
  short_hint_zh: string;
  short_hint_en: string;
  has_recent_activity: boolean;
  last_checked_at: string;
}

export interface ChainMainnetReadiness extends ChainReadinessSummary {
  slug: string;
  name: string;
  mainnet_chain_id: number | null;
  native_gas: string;
  public_rpc_url: string;
  bridge_url: string;
  explorer_url: string;
  faucet_url: string;
  bridge_one_way: boolean;
  verdict_zh: string;
  verdict_en: string;
  caution_zh: string;
  caution_en: string;
  action_tips_zh: string[];
  action_tips_en: string[];
  steps: ReadinessStepItem[];
  recent_updates: ReadinessUpdateItem[];
  evidence_items: ReadinessEvidenceItem[];
  monitored_sources_count: number;
}

export interface ChainProbeBundle {
  testnetRpcs: RpcProbeResult[];
  testnetWebs: HttpProbeResult[];
  restrictedRpcs: RpcProbeResult[];
  publicRpcs: RpcProbeResult[];
  crtResults: CrtProbeResult[];
  docsResults: Array<HttpProbeResult & { label_zh: string; label_en: string }>;
  bridgeResults: HttpProbeResult[];
  chainlistEntry: ChainlistEntry | null;
}

function fmtBlocks(n: number | null): string {
  if (!n || n <= 0) return '';
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${Math.round(n / 1_000)}K`;
  return String(n);
}

function hasBaselineStep(cfg: WatchedChainReadinessConfig, step: number): boolean {
  return cfg.verified_baselines.some((b) => b.step === step);
}

export function buildHumanReadinessModel(
  cfg: WatchedChainReadinessConfig,
  probes: ChainProbeBundle,
  persistedEvents: ReadinessUpdateItem[],
  nowIso: string,
): { snapshot: ChainMainnetReadiness; newlyDetectedSteps: Array<{ step: 1 | 2 | 3 | 4 | 5; headlineZh: string; headlineEn: string; evidenceLabelZh: string; evidenceLabelEn: string; evidenceUrl: string }> } {
  const liveTestnetRpc = probes.testnetRpcs.find((r) => r.state === 'live_rpc') ?? null;
  const liveTestnetWeb = probes.testnetWebs.find((w) => w.ok) ?? null;
  const restrictedMainnet = probes.restrictedRpcs.filter((r) => r.state === 'restricted');
  const crtMatches = probes.crtResults.flatMap((c) => c.matchedHosts.map((m) => ({ ...m, domain: c.domain })));
  const docsMatch = probes.docsResults.find((d) => d.ok && d.matchedKeyword) ?? null;
  const liveBridge = probes.bridgeResults.find((b) => b.ok) ?? null;

  const matchingPublicRpc =
    [...probes.publicRpcs, ...probes.restrictedRpcs].find(
      (r) => r.state === 'live_rpc' && (cfg.mainnet_chain_id === null || r.chainId === cfg.mainnet_chain_id),
    ) ?? null;

  const step5Done = Boolean(matchingPublicRpc) || hasBaselineStep(cfg, 5);
  const step3Raw = Boolean(probes.chainlistEntry) || Boolean(docsMatch && hasBaselineStep(cfg, 3)) || hasBaselineStep(cfg, 3);
  const step2Raw = restrictedMainnet.length > 0 || crtMatches.length > 0 || hasBaselineStep(cfg, 2);
  const step4Done = step5Done || hasBaselineStep(cfg, 4) || Boolean(liveBridge && (step3Raw || step2Raw));
  const step3Done = step4Done || step3Raw;
  const step2Done = step3Done || step2Raw;
  const step1Done = step2Done || Boolean(liveTestnetRpc) || Boolean(liveTestnetWeb) || hasBaselineStep(cfg, 1);

  const flags = [step1Done, step2Done, step3Done, step4Done, step5Done];
  const completedSteps = flags.filter(Boolean).length;
  const firstPendingIdx = flags.findIndex((f) => !f);

  const stepState = (i: number): ReadinessStepState => {
    if (flags[i]) return 'done';
    if (i === firstPendingIdx) return 'active';
    return 'pending';
  };

  const blkHint = liveTestnetRpc?.blockNumber ? `（当前块高 ${fmtBlocks(liveTestnetRpc.blockNumber)}）` : '';
  const blkHintEn = liveTestnetRpc?.blockNumber ? ` (block ${fmtBlocks(liveTestnetRpc.blockNumber)})` : '';
  const bridgeOneWay = Boolean(step4Done && !step5Done && cfg.bridge_one_way_until_public);

  const steps: ReadinessStepItem[] = [
    {
      index: 1, key: 'testnet', state: stepState(0),
      title_zh: '测试网运行', title_en: 'Testnet Active',
      summary_zh: step1Done ? `前期测试环境已就绪${blkHint}` : '等待公开测试环境开放',
      summary_en: step1Done ? `Early testing environment is running${blkHintEn}` : 'Waiting for public testnet access',
    },
    {
      index: 2, key: 'infra', state: stepState(1),
      title_zh: '后台筹备', title_en: 'Backend Prep',
      summary_zh: step2Done ? '已监测到主网专属域名或内部节点提前启动' : '持续监测主网域名与节点动向',
      summary_en: step2Done ? 'Mainnet infrastructure and private nodes detected' : 'Watching for mainnet infrastructure clues',
    },
    {
      index: 3, key: 'contracts', state: stepState(2),
      title_zh: '合约就位', title_en: 'Contracts Ready',
      summary_zh: step3Done ? `主网核心合约或官方链参数已落位${cfg.mainnet_chain_id ? `（ID ${cfg.mainnet_chain_id}）` : ''}` : '等待主网核心合约部署',
      summary_en: step3Done ? `Core mainnet contracts or registry live${cfg.mainnet_chain_id ? ` (ID ${cfg.mainnet_chain_id})` : ''}` : 'Waiting for L1/core contract deployment',
    },
    {
      index: 4, key: 'bridge', state: stepState(3),
      title_zh: '跨链通水', title_en: 'Bridge Open',
      summary_zh: step4Done
        ? bridgeOneWay ? '官方入口已通，目前仅支持单向转入' : '官方跨链入口已可访问'
        : '等待官方跨链桥开放',
      summary_en: step4Done
        ? bridgeOneWay ? 'Official portal live (one-way deposits only for now)' : 'Official bridge portal is reachable'
        : 'Waiting for official bridge launch',
    },
    {
      index: 5, key: 'mainnet', state: stepState(4),
      title_zh: '主网开放', title_en: 'Public Mainnet',
      summary_zh: step5Done ? '公共网络已全面开放，可直接添加钱包使用' : '公共网络尚未开放，Reson 持续自动盯盘中',
      summary_en: step5Done ? 'Public mainnet is live and ready to add to your wallet' : 'Public access not open yet — Reson checks automatically',
    },
  ];

  const level: ReadinessLevel = step5Done ? 'live' : step4Done ? 'imminent' : completedSteps >= 2 ? 'warming' : 'early';
  const badgeMap: Record<ReadinessLevel, { zh: string; en: string }> = {
    live: { zh: '主网已开放', en: 'Mainnet Open' },
    imminent: { zh: '临近开闸', en: 'Launch Imminent' },
    warming: { zh: '进展加速', en: 'Advancing' },
    early: { zh: '蓄力筹备', en: 'Early Prep' },
  };

  let shortHintZh = '早期筹备中';
  let shortHintEn = 'Early prep';
  let verdictZh = `${cfg.name} 目前处于早期筹备阶段，Reson 正 24 小时自动替你盯盘主网基建与合约动向。`;
  let verdictEn = `${cfg.name} is in early preparation. Reson monitors mainnet infrastructure and contracts 24/7 for you.`;

  if (step5Done) {
    shortHintZh = '公共网络已开放';
    shortHintEn = 'Public mainnet open';
    verdictZh = `${cfg.name} 公共主网已正式开放出块，可直接一键添加网络到钱包并前往官方跨链桥参与。`;
    verdictEn = `${cfg.name} public mainnet is live and producing blocks. You can add the network to your wallet and bridge via the official portal.`;
  } else if (step4Done) {
    shortHintZh = '跨链通道已开，差公开网络';
    shortHintEn = 'Bridge live, awaiting public RPC';
    verdictZh = `官方虽未全面官宣，但 ${cfg.name} 主网后台节点与跨链入口已经跑通，目前仅差公开网络开放。`;
    verdictEn = `Even before full public announcement, ${cfg.name} backend nodes and bridge access are already active — only public network access remains.`;
  } else if (step3Done) {
    shortHintZh = '主网合约已就位';
    shortHintEn = 'Mainnet contracts ready';
    verdictZh = `${cfg.name} 主网核心合约已经部署就位，距离跨链桥开放与公共主网上线越来越近。`;
    verdictEn = `${cfg.name} core mainnet contracts are deployed, bringing bridge launch and public mainnet much closer.`;
  } else if (step2Done) {
    shortHintZh = '后台基建已启动';
    shortHintEn = 'Backend prep detected';
    verdictZh = `已监测到 ${cfg.name} 提前搭建主网后台基础设施，正进入上线前筹备周期。`;
    verdictEn = `Early mainnet infrastructure has been detected for ${cfg.name}, signaling pre-launch preparations.`;
  } else if (step1Done) {
    shortHintZh = '测试网运行中';
    shortHintEn = 'Testnet running';
    verdictZh = `${cfg.name} 目前处于测试网阶段，尚未监测到主网开闸信号，可先体验下方早鸟项目。`;
    verdictEn = `${cfg.name} is currently in its testnet phase with no mainnet launch triggers yet — explore early apps below.`;
  }

  const evidenceItems: ReadinessEvidenceItem[] = [];
  if (matchingPublicRpc) {
    evidenceItems.push({
      label_zh: '主网公共节点（已响应）', label_en: 'Public Mainnet RPC (Live)',
      detail: `${matchingPublicRpc.url}${matchingPublicRpc.blockNumber ? ` · 块高 ${matchingPublicRpc.blockNumber}` : ''}`,
      url: matchingPublicRpc.url, status: 'verified', checked_at: nowIso,
    });
  }
  if (liveBridge) {
    evidenceItems.push({
      label_zh: '官方跨链 / 质押入口', label_en: 'Official Bridge / Staking Portal',
      detail: `${liveBridge.url} 已可正常访问`, url: liveBridge.url, status: 'verified', checked_at: nowIso,
    });
  }
  if (probes.chainlistEntry) {
    evidenceItems.push({
      label_zh: 'Chainlist 链 ID 注册表', label_en: 'Chainlist ChainID Registry',
      detail: `ChainID ${probes.chainlistEntry.chainId} (${probes.chainlistEntry.name})`,
      url: `https://chainlist.org/chain/${probes.chainlistEntry.chainId}`, status: 'verified', checked_at: nowIso,
    });
  }
  if (docsMatch) {
    evidenceItems.push({
      label_zh: docsMatch.label_zh, label_en: docsMatch.label_en,
      detail: docsMatch.url, url: docsMatch.url, status: 'verified', checked_at: nowIso,
    });
  }
  if (crtMatches.length > 0) {
    evidenceItems.push({
      label_zh: '主网域名安全证书记录', label_en: 'Mainnet Domain TLS Certificates',
      detail: crtMatches.slice(0, 3).map((m) => m.host).join(', '),
      url: `https://crt.sh/?q=${encodeURIComponent(`%.${crtMatches[0]!.domain}`)}`, status: 'verified', checked_at: nowIso,
    });
  }
  if (restrictedMainnet.length > 0) {
    evidenceItems.push({
      label_zh: '内部主网节点探活（未公开）', label_en: 'Private Mainnet Endpoint Probe',
      detail: `已解析 ${restrictedMainnet.length} 个主网入口（当前处于访问限制状态）`,
      url: cfg.website_url, status: 'verified', checked_at: nowIso,
    });
  }
  if (liveTestnetRpc) {
    evidenceItems.push({
      label_zh: '测试网节点实时状态', label_en: 'Live Testnet RPC Status',
      detail: `${liveTestnetRpc.url}${liveTestnetRpc.blockNumber ? ` · 块高 ${liveTestnetRpc.blockNumber}` : ''}`,
      url: cfg.explorer_url || liveTestnetRpc.url, status: 'verified', checked_at: nowIso,
    });
  }
  for (const b of cfg.verified_baselines) {
    if (!evidenceItems.some((e) => e.url === b.evidence_url)) {
      evidenceItems.push({
        label_zh: b.evidence_label_zh, label_en: b.evidence_label_en,
        detail: b.detail, url: b.evidence_url, status: 'verified', checked_at: b.occurred_at,
      });
    }
  }

  const newlyDetectedSteps: Array<{ step: 1 | 2 | 3 | 4 | 5; headlineZh: string; headlineEn: string; evidenceLabelZh: string; evidenceLabelEn: string; evidenceUrl: string }> = [];
  if (matchingPublicRpc) {
    newlyDetectedSteps.push({
      step: 5,
      headlineZh: `${cfg.name} 公共主网已正式开放出块，现可直接添加网络到钱包`,
      headlineEn: `${cfg.name} public mainnet is now open and producing blocks`,
      evidenceLabelZh: '官方主网 RPC', evidenceLabelEn: 'Official Mainnet RPC', evidenceUrl: matchingPublicRpc.url,
    });
  }
  if (liveBridge) {
    newlyDetectedSteps.push({
      step: 4,
      headlineZh: `${cfg.name} 官方跨链/质押入口已上线可访问`,
      headlineEn: `${cfg.name} official bridge/staking entry is live`,
      evidenceLabelZh: '官方入口', evidenceLabelEn: 'Official Portal', evidenceUrl: liveBridge.url,
    });
  }
  if (probes.chainlistEntry) {
    newlyDetectedSteps.push({
      step: 3,
      headlineZh: `${cfg.name} 主网参数（ChainID ${probes.chainlistEntry.chainId}）已登记至公开链注册表`,
      headlineEn: `${cfg.name} mainnet parameters (ChainID ${probes.chainlistEntry.chainId}) appeared in Chainlist`,
      evidenceLabelZh: 'Chainlist 注册表', evidenceLabelEn: 'Chainlist Registry',
      evidenceUrl: `https://chainlist.org/chain/${probes.chainlistEntry.chainId}`,
    });
  }
  if (crtMatches.length > 0 || restrictedMainnet.length > 0) {
    newlyDetectedSteps.push({
      step: 2,
      headlineZh: `监测到 ${cfg.name} 主网后台基础设施与节点域名已提前启动`,
      headlineEn: `Early mainnet backend infrastructure detected for ${cfg.name}`,
      evidenceLabelZh: crtMatches.length > 0 ? '安全证书透明度日志' : '节点探活记录',
      evidenceLabelEn: crtMatches.length > 0 ? 'TLS Transparency Log' : 'Endpoint Probe',
      evidenceUrl: crtMatches.length > 0 ? `https://crt.sh/?q=${encodeURIComponent(`%.${crtMatches[0]!.domain}`)}` : cfg.website_url,
    });
  }

  const baselineUpdates: ReadinessUpdateItem[] = cfg.verified_baselines.map((b, idx) => ({
    id: `base:${cfg.slug}:${b.step}:${idx}`,
    step: b.step,
    headline_zh: b.headline_zh,
    headline_en: b.headline_en,
    occurred_at: b.occurred_at,
    evidence_label_zh: b.evidence_label_zh,
    evidence_label_en: b.evidence_label_en,
    evidence_url: b.evidence_url,
  }));

  const mergedUpdatesMap = new Map<string, ReadinessUpdateItem>();
  for (const ev of [...persistedEvents, ...baselineUpdates]) {
    const key = `${ev.step}:${ev.headline_zh.slice(0, 24)}`;
    const prev = mergedUpdatesMap.get(key);
    if (!prev || ev.occurred_at > prev.occurred_at) mergedUpdatesMap.set(key, ev);
  }
  const recentUpdates = Array.from(mergedUpdatesMap.values())
    .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))
    .slice(0, 3);

  const nowMs = Date.parse(nowIso) || Date.now();
  const hasRecentActivity = recentUpdates.some((u) => {
    const ms = Date.parse(u.occurred_at);
    return Number.isFinite(ms) && nowMs - ms <= 7 * 86_400_000;
  });

  const actionTipsZh = step5Done
    ? ['点击上方「一键添加网络」将主网写入钱包', '前往官方跨链桥转入少量 Gas，体验下方热门生态应用']
    : cfg.action_tips_pre_zh;
  const actionTipsEn = step5Done
    ? ['Click "Add Network to Wallet" above to configure mainnet in one click', 'Bridge a small amount of gas via the official portal and explore top apps below']
    : cfg.action_tips_pre_en;

  const monitoredCount =
    cfg.testnet_rpc_urls.length +
    cfg.restricted_mainnet_rpc_urls.length +
    cfg.public_mainnet_rpc_urls.length +
    cfg.crt_domains.length +
    cfg.docs_probes.length +
    cfg.bridge_probe_urls.length +
    1; // Chainlist

  return {
    snapshot: {
      slug: cfg.slug,
      name: cfg.name,
      completed_steps: completedSteps,
      total_steps: 5,
      level,
      badge_zh: badgeMap[level].zh,
      badge_en: badgeMap[level].en,
      short_hint_zh: shortHintZh,
      short_hint_en: shortHintEn,
      has_recent_activity: hasRecentActivity,
      last_checked_at: nowIso,
      mainnet_chain_id: matchingPublicRpc?.chainId ?? cfg.mainnet_chain_id,
      native_gas: cfg.native_gas,
      public_rpc_url: matchingPublicRpc?.url || '',
      bridge_url: liveBridge?.url || cfg.bridge_url,
      explorer_url: cfg.explorer_url,
      faucet_url: cfg.faucet_url,
      bridge_one_way: bridgeOneWay,
      verdict_zh: verdictZh,
      verdict_en: verdictEn,
      caution_zh: bridgeOneWay ? (cfg.caution_one_way_zh || '') : '',
      caution_en: bridgeOneWay ? (cfg.caution_one_way_en || '') : '',
      action_tips_zh: actionTipsZh,
      action_tips_en: actionTipsEn,
      steps,
      recent_updates: recentUpdates,
      evidence_items: evidenceItems.slice(0, 8),
      monitored_sources_count: monitoredCount,
    },
    newlyDetectedSteps,
  };
}
