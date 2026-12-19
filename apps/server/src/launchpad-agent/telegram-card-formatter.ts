/**
 * Telegram HTML Sniper Card Formatter for Reson 1s On-Chain Launchpad Agent.
 * - Strict HTML escaping via `escapeTelegramHtml` to prevent `<>&` tag corruption.
 * - Produces 4 mobile-scannable card types: Startup, Beat 1 (Master Gate + Dossier),
 *   Beat 2 (Official Launch / Slow Clue + Rearm Notice), Beat 3 (龙一/二/三 Sniper Card with <code>0x...</code> CA).
 */

import {
  escapeTelegramHtml,
  type TelegramBuiltMessage,
  type TelegramInlineButton,
} from '../delivery/telegram-bot.js';
import type { FastLaneSignalEvent } from './fast-lane.js';
import type { StartupNoticeInfo } from './feishu-notifier.js';
import type { InvestigationResult } from './investigator.js';
import type { LaunchpadPlatformId } from './manifests.js';

const PLATFORM_LABELS: Record<LaunchpadPlatformId, string> = {
  flap: 'Flap.sh',
  four: 'Four.meme / OpenFour',
  gang: 'Gang.fun',
  bsc_other: 'BSC 跨平台雷达',
};

export interface CaseDossierCardOptions {
  rearmedTargets?: string[];
  isOfficialClue?: boolean;
}

export function getLaunchpadPlatformLabel(platform: LaunchpadPlatformId): string {
  return PLATFORM_LABELS[platform] || platform;
}

function isSafeHttpUrl(raw?: string): boolean {
  if (!raw) return false;
  try {
    const u = new URL(raw.trim());
    return (u.protocol === 'https:' || u.protocol === 'http:') && Boolean(u.hostname);
  } catch {
    return false;
  }
}

function buildKeyboard(rows: TelegramInlineButton[][]): { inline_keyboard: TelegramInlineButton[][] } | undefined {
  const cleaned = rows
    .map((row) => row.filter((btn) => Boolean(btn.text?.trim()) && isSafeHttpUrl(btn.url)))
    .filter((row) => row.length > 0);
  return cleaned.length > 0 ? { inline_keyboard: cleaned } : undefined;
}

export function extractTokenAddressFromFastHit(ev: FastLaneSignalEvent): string | undefined {
  const m = ev.launch_meta;
  if (m?.tokenAddress) return m.tokenAddress;
  if (!m) {
    const extracted = ev.extra_detail_zh?.match(/0x[a-fA-F0-9]{40}/i)?.[0];
    if (extracted) return extracted;
  }
  return undefined;
}

export function formatLaunchpadStartupTgCard(info: StartupNoticeInfo): TelegramBuiltMessage {
  const lines = [
    '⚡ <b>Reson 1s 链上发射台狙击引擎已上线</b>',
    '',
    `⛓ <b>BSC 区块高度:</b> #${escapeTelegramHtml(info.blockNumber || '同步中')}`,
    `⏱ <b>平均 RPC 延迟:</b> ${escapeTelegramHtml(`${info.avgTickMs}ms`)}`,
    `🛡 <b>1s 快轨状态:</b> 总闸 ${info.masterGates} · 武装 ${info.armedContracts} · 基线 ${info.snapshotsCount}`,
    `🛰 <b>慢轨哨兵:</b> 官网/链上 2.5m · X 5m · GitHub 15m (启动新线索 ${info.newCluesOnBoot})`,
    '',
    '<i>Reson · 24/7 云端实时值守 · Flap / Four / Gang</i>',
  ];
  return { text: lines.join('\n'), parse_mode: 'HTML' };
}

export function formatMasterGateTgCard(ev: FastLaneSignalEvent): TelegramBuiltMessage {
  const platformName = getLaunchpadPlatformLabel(ev.platform);
  const txUrl = `https://bscscan.com/tx/${ev.tx_hash}`;
  const isUnknown = ev.kind === 'master_gate_unknown_topic';
  const header = isUnknown
    ? `⚠️ <b>[第一拍 · 总闸新链上异动] ${escapeTelegramHtml(ev.label_zh)}</b>`
    : `🚨 <b>[第一拍 · 链上偷跑/总闸新模板] ${escapeTelegramHtml(ev.label_zh)}</b>`;

  const lines = [
    header,
    '',
    `🏷 <b>平台:</b> ${escapeTelegramHtml(platformName)}`,
    `⛓ <b>区块 / 耗时:</b> #${ev.block_number} · ${ev.latency_ms}ms`,
    `📜 <b>总闸合约:</b> <code>${escapeTelegramHtml(ev.contract_address)}</code>`,
  ];
  if (ev.auto_armed_address) {
    lines.push(`🎯 <b>已自动武装 1s 监控工厂:</b> <code>${escapeTelegramHtml(ev.auto_armed_address)}</code>`);
  }
  lines.push(
    '',
    isUnknown
      ? '<i>检测到未归类总闸事件（同类型 30 分钟冷却防刷屏），请核查是否为新玩法。</i>'
      : '<i>总闸命中高优先级模板/工厂授权事件，自主调查 Agent 正在同步取证。</i>'
  );

  const reply_markup = buildKeyboard([
    [
      { text: '🌐 打开平台', url: ev.action_url },
      { text: '🔍 BscScan 查交易', url: txUrl },
    ],
  ]);

  return { text: lines.join('\n'), parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) };
}

export function formatCaseDossierTgCard(
  res: InvestigationResult,
  opts: CaseDossierCardOptions = {}
): TelegramBuiltMessage {
  const c = res.caseRecord;
  const platformName = getLaunchpadPlatformLabel(c.platform);
  const rearmed = opts.rearmedTargets ?? [];
  const isBeat2 = Boolean(opts.isOfficialClue || rearmed.length > 0);
  const tag = isBeat2 ? '📢 [第二拍 · 官宣/官网新模式线索]' : '🔎 [第一拍 · 链上研报]';

  const lines = [
    `<b>${tag} [${escapeTelegramHtml(platformName)}] ${escapeTelegramHtml(c.headline_zh)}</b>`,
    '',
    escapeTelegramHtml(c.summary_zh),
    '',
    `📊 <b>阶段 / 置信度:</b> ${escapeTelegramHtml(c.stage)} · ${c.confidence}%`,
    `🎯 <b>已武装 1s 监控:</b> ${res.armed_count} 个${
      c.armed_contracts.length > 0
        ? ` (${c.armed_contracts.slice(0, 3).map((a) => `<code>${escapeTelegramHtml(a)}</code>`).join(', ')})`
        : ''
    }`,
  ];

  if (rearmed.length > 0) {
    lines.push(
      `🔄 <b>已自动重置近期工厂 0/3 龙一配额 (${rearmed.length}):</b> ${rearmed
        .slice(0, 3)
        .map((a) => `<code>${escapeTelegramHtml(a)}</code>`)
        .join(', ')}`
    );
  }

  if (c.confirmed_facts.length > 0) {
    lines.push('', '✅ <b>实锤事实:</b>');
    for (const fact of c.confirmed_facts.slice(0, 5)) {
      lines.push(`• ${escapeTelegramHtml(fact)}`);
    }
  }

  if (c.hypotheses.length > 0) {
    lines.push('', '❓ <b>待核查点:</b>');
    for (const hyp of c.hypotheses.slice(0, 4)) {
      lines.push(`• ${escapeTelegramHtml(hyp)}`);
    }
  }

  lines.push('', `<i>Reson 自主调查 Agent · 工具: ${escapeTelegramHtml(res.tools_used.join(', ') || '基础快照')}</i>`);

  const reply_markup = buildKeyboard([[{ text: '🔗 查看原始线索', url: c.action_url }]]);
  return { text: lines.join('\n'), parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) };
}

export function formatArmedLaunchHitTgCard(ev: FastLaneSignalEvent): TelegramBuiltMessage {
  const m = ev.launch_meta;
  const platformName = getLaunchpadPlatformLabel(ev.platform);
  const rankNo = ev.rank_no ?? 1;
  const quotaMax = ev.quota_max ?? 3;
  const rankZh = rankNo === 1 ? '一' : rankNo === 2 ? '二' : '三';
  const coinLabel =
    m?.tokenName && m?.tokenSymbol
      ? `${m.tokenName} (${m.tokenSymbol})`
      : m?.tokenName || m?.tokenSymbol || '';
  const cleanLabel = ev.label_zh.replace(/\s*·\s*龙[一二三]\s*\(\d+\/\d+\)$/, '');
  const titleText = `龙${rankZh} (${rankNo}/${quotaMax}) · ${coinLabel || cleanLabel}`;

  const tokenAddr = extractTokenAddressFromFastHit(ev);
  const launcherAddr = m?.launcherAddress || ev.contract_address;
  const txUrl = `https://bscscan.com/tx/${ev.tx_hash}`;
  const hasMiniAppUrl = Boolean(ev.miniapp_listed === true && ev.miniapp_url);
  const isUnlistedFlap = ev.platform === 'flap' && ev.miniapp_listed === false;

  const lines = [
    `🔴 ⚡ <b>[第三拍 · 狙击红卡] ${escapeTelegramHtml(titleText)}</b>`,
    '',
    `🏷 <b>平台 / 玩法:</b> ${escapeTelegramHtml(platformName)}${m?.titleZh ? ` · ${escapeTelegramHtml(m.titleZh)}` : ''}`,
    `🪙 <b>币名 / 代号:</b> ${escapeTelegramHtml(coinLabel || cleanLabel)}`,
    `💰 <b>募资目标:</b> ${escapeTelegramHtml(m?.targetRaiseBnb || '-')}`,
    `⛓ <b>区块 / 耗时:</b> #${ev.block_number} · ${ev.latency_ms}ms · 龙${rankZh}(${rankNo}/${quotaMax})${ev.done ? ' (已满额解甲)' : ''}`,
  ];

  if (m?.summaryZh) {
    lines.push(`📝 <b>玩法说明:</b> ${escapeTelegramHtml(m.summaryZh)}`);
  }

  if (tokenAddr) {
    lines.push('', `📋 <b>代币 CA（单击复制）:</b>\n<code>${escapeTelegramHtml(tokenAddr)}</code>`);
  } else {
    lines.push('', `📋 <b>预售发射器（单击复制）:</b>\n<code>${escapeTelegramHtml(launcherAddr)}</code>`);
  }

  if (hasMiniAppUrl) {
    lines.push(`📱 <b>官网小程序状态:</b> ✅ 已上架官网页面`);
  } else if (isUnlistedFlap) {
    lines.push(`📱 <b>官网小程序状态:</b> ⚠️ 尚未上架官网页面（纯链上抢先捕获）`);
  }

  const platformBtn: TelegramInlineButton = tokenAddr
    ? ev.platform === 'flap'
      ? { text: '🦋 Flap 官网', url: `https://flap.sh/bnb/${tokenAddr}` }
      : ev.platform === 'four'
        ? { text: '4️⃣ Four 官网', url: `https://four.meme/token/${tokenAddr}` }
        : ev.platform === 'gang'
          ? { text: '⚡ Gang 官网', url: 'https://gang.fun' }
          : { text: '🌐 平台官网', url: ev.action_url }
    : { text: '🌐 平台官网', url: ev.action_url || 'https://flap.sh/apps' };

  const row1: TelegramInlineButton[] = tokenAddr
    ? [{ text: '⚡ GMGN 交易', url: `https://gmgn.ai/bsc/token/${tokenAddr}` }, platformBtn]
    : [platformBtn];

  const row2: TelegramInlineButton[] = [{ text: '🔍 BscScan 查交易', url: txUrl }];
  if (hasMiniAppUrl && ev.miniapp_url) {
    row2.push({ text: `🚀 ${ev.action_label || '小程序直达'}`, url: ev.miniapp_url });
  } else if (isUnlistedFlap) {
    row2.push({ text: '📱 Flap 应用目录', url: ev.action_url || 'https://flap.sh/apps' });
  }

  const reply_markup = buildKeyboard([row1, row2]);
  return { text: lines.join('\n'), parse_mode: 'HTML', ...(reply_markup ? { reply_markup } : {}) };
}
