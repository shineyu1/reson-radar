/**
 * Feishu Webhook Notifier for Reson Launchpad Monitor Agent 2.0.
 * - Reuses `../delivery/feishu-webhook.js` (`buildFeishuInteractiveCard`, `sendFeishuWebhook`, `sanitizeWebhookError`).
 * - Appends delivery receipts to `launchpad_alert_deliveries` for deduplication (zero SQL DELETE).
 * - Applies a 30-minute per-(contract, topic0) cooldown on `master_gate_unknown_topic` to prevent noise floods.
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  buildFeishuInteractiveCard,
  sanitizeWebhookError,
  sendFeishuWebhook,
  type FeishuCardPayload,
  type FeishuSendResult,
} from '../delivery/feishu-webhook.js';
import { hasAlertDelivered, recordAlertDelivery, shaShort } from './case-store.js';
import type { FastLaneSignalEvent } from './fast-lane.js';
import type { InvestigationResult } from './investigator.js';
import type { LaunchpadPlatformId } from './manifests.js';

const PLATFORM_LABELS: Record<LaunchpadPlatformId, string> = {
  flap: 'Flap.sh',
  four: 'Four.meme / OpenFour',
  gang: 'Gang.fun',
  bsc_other: 'BSC 跨平台雷达',
};

const UNKNOWN_TOPIC_COOLDOWN_MS = 30 * 60_000;

export interface StartupNoticeInfo {
  blockNumber: number;
  avgTickMs: number;
  masterGates: number;
  armedContracts: number;
  snapshotsCount: number;
  newCluesOnBoot: number;
}

export class LaunchpadFeishuNotifier {
  sentCount = 0;
  failedCount = 0;
  suppressedCount = 0;

  private unknownTopicCooldown = new Map<string, number>();

  constructor(
    private appDb: DatabaseSync,
    private webhookUrl: string,
    private env: Record<string, string | undefined>,
    private fetchFn?: typeof globalThis.fetch
  ) {}

  private platformLabel(platform: LaunchpadPlatformId): string {
    return PLATFORM_LABELS[platform] || platform;
  }

  private async sendCard(
    alertKey: string,
    kind: string,
    platform: LaunchpadPlatformId | 'system',
    title: string,
    card: FeishuCardPayload,
    dedupe = true
  ): Promise<FeishuSendResult> {
    if (!this.webhookUrl.trim()) {
      return { ok: false, sent: false, dryRun: false, reason: 'no_webhook', error: 'NO_WEBHOOK_URL' };
    }
    if (dedupe && hasAlertDelivered(this.appDb, alertKey, 'feishu')) {
      this.suppressedCount += 1;
      return { ok: true, sent: false, dryRun: false, reason: 'deduped' };
    }

    const nowIso = new Date().toISOString();
    let res = await sendFeishuWebhook({
      webhookUrl: this.webhookUrl,
      card,
      fetchFn: this.fetchFn,
      env: { ...this.env, FEISHU_ENABLED: '1', DELIVERY_DRY_RUN: '0' },
      timeoutMs: 15_000,
    });
    if (!res.ok && res.timedOut) {
      await new Promise((r) => setTimeout(r, 1500));
      res = await sendFeishuWebhook({
        webhookUrl: this.webhookUrl,
        card,
        fetchFn: this.fetchFn,
        env: { ...this.env, FEISHU_ENABLED: '1', DELIVERY_DRY_RUN: '0' },
        timeoutMs: 15_000,
      });
    }

    const okSent = Boolean(res.ok && res.sent);
    const detail = res.error ? sanitizeWebhookError(res.error) : 'ok';
    recordAlertDelivery(this.appDb, {
      alertKey,
      channel: 'feishu',
      kind,
      platform,
      title,
      status: okSent ? 'sent' : 'failed',
      detail,
      nowIso,
    });

    if (okSent) {
      this.sentCount += 1;
    } else {
      this.failedCount += 1;
    }

    return res.error ? { ...res, error: sanitizeWebhookError(res.error) } : res;
  }

  async notifyStartup(info: StartupNoticeInfo): Promise<FeishuSendResult> {
    const bootKey = `startup:${Date.now()}`;
    const title = '🟢 Reson · BSC台子新模式监控 2.0 已上线运行';
    const card = buildFeishuInteractiveCard({
      title,
      headerTemplate: 'green',
      summary: '本地 1 秒高频快轨与慢轨精准哨兵（官网目录 / 链上状态 / GitHub）已进入 24/7 实时值守，命中高信号将秒级推送到本群（备注：BSC台子新模式监控）。',
      fields: [
        { label: '监控通道', value: 'BSC台子新模式监控 (Flap.sh · Four.meme/OpenFour · Gang.fun)' },
        {
          label: '1s 快轨状态',
          value: `BSC #${info.blockNumber || '同步中'} · 延迟 ${info.avgTickMs}ms · 总闸 ${info.masterGates} · 武装 ${info.armedContracts}`,
        },
        {
          label: '慢轨哨兵',
          value: `基线 ${info.snapshotsCount} 路 · 官网/链上 3 分钟巡检 · GitHub 15 分钟低频巡检 (启动新线索 ${info.newCluesOnBoot})`,
        },
        {
          label: '防噪音保护',
          value: '仅新增触发告警，纯删减静默更新；未知总闸事件按 30 分钟冷却防刷屏',
        },
      ],
      footerNote: 'Reson · BSC台子新模式监控 · 本地实时值守',
    });

    return this.sendCard(bootKey, 'startup', 'system', title, card, false);
  }

  async notifyFastLaneSignal(ev: FastLaneSignalEvent): Promise<FeishuSendResult> {
    const platformName = this.platformLabel(ev.platform);
    const txUrl = `https://bscscan.com/tx/${ev.tx_hash}`;

    if (ev.kind === 'armed_launch_hit') {
      const m = ev.launch_meta;
      const rankNo = ev.rank_no ?? 1;
      const quotaMax = ev.quota_max ?? 3;
      const rankZh = rankNo === 1 ? '一' : rankNo === 2 ? '二' : '三';
      const coinLabel =
        m?.tokenName && m?.tokenSymbol
          ? `${m.tokenName} (${m.tokenSymbol})`
          : (m?.tokenName || m?.tokenSymbol || '');
      const cleanLabel = ev.label_zh.replace(/\s*·\s*龙[一二三]\s*\(\d+\/\d+\)$/, '');
      const title = `⚡ 龙${rankZh} (${rankNo}/${quotaMax}) · ${coinLabel || cleanLabel}`;
      const alertKey = `fast:armed:${ev.tx_hash}:${ev.contract_address}`;

      const extractedAddr = ev.extra_detail_zh?.match(/0x[a-fA-F0-9]{40}/i)?.[0];
      const tokenAddr = m?.tokenAddress || (!m ? extractedAddr : undefined);
      const launcherAddr = m?.launcherAddress || ev.contract_address;

      const baseFields = [
        { label: '平台', value: platformName },
        { label: '区块高度', value: `#${ev.block_number}` },
        { label: '检测耗时', value: `${ev.latency_ms}ms` },
        { label: '捕获进度', value: `龙${rankZh} (${rankNo}/${quotaMax})${ev.done ? ' (已满额解甲)' : ''}` },
      ];
      const metaFields = m
        ? [
            { label: '币名 / 代号', value: coinLabel || '-' },
            { label: '募资目标', value: m.targetRaiseBnb || '-' },
            { label: '玩法说明', value: m.titleZh ? `${m.titleZh}${m.summaryZh ? `：${m.summaryZh}` : ''}` : '-', is_short: false },
            { label: '所属新工厂', value: m.factoryAddress || ev.contract_address, is_short: false },
          ]
        : [];
      const addrField = tokenAddr
        ? {
            label: '代币 CA（点击复制）',
            value: `${tokenAddr}\n[BscScan 代币](https://bscscan.com/address/${tokenAddr}) · [BscScan 交易](${txUrl})`,
            is_short: false,
          }
        : {
            label: '预售发射器地址',
            value: `${launcherAddr}\n直达链接: [BscScan 发射器](https://bscscan.com/address/${launcherAddr}) · [BscScan 交易](${txUrl})`,
            is_short: false,
          };

      const hasMiniAppUrl = Boolean(ev.miniapp_listed === true && ev.miniapp_url);
      const isUnlistedFlap = ev.platform === 'flap' && ev.miniapp_listed === false;
      const miniAppFields = hasMiniAppUrl
        ? [{ label: '小程序页面直达', value: `[${ev.action_label || '打开小程序页面'}](${ev.miniapp_url}) (${ev.miniapp_url})`, is_short: false }]
        : isUnlistedFlap
          ? [{ label: '官网页面状态', value: '⚠️ 该小程序尚未上架官网页面（纯链上抢先捕获，暂无前端直达链接）', is_short: false }]
          : [];

      const platformViewAction = tokenAddr
        ? ev.platform === 'flap'
          ? { url: `https://flap.sh/bnb/${tokenAddr}`, text: 'Flap 看盘', type: 'default' as const }
          : ev.platform === 'four'
            ? { url: `https://four.meme/token/${tokenAddr}`, text: 'Four 看盘', type: 'default' as const }
            : ev.platform === 'gang'
              ? { url: 'https://gang.fun', text: 'Gang 看盘', type: 'default' as const }
              : { url: ev.action_url, text: '平台看盘', type: 'default' as const }
        : { url: txUrl, text: 'BscScan 查交易', type: 'default' as const };

      const summary = tokenAddr
        ? `已生成代币合约（龙${rankZh} ${rankNo}/${quotaMax}），点下方主按钮可直接进 GMGN 交易或看盘。${
            hasMiniAppUrl
              ? `官网已上架对应小程序，也可点「${ev.action_label || '打开小程序页面'}」查看募资与活动规则。`
              : isUnlistedFlap
                ? '\n⚠️ 该小程序尚未上架官网页面（纯链上抢先捕获，暂无前端直达链接）。'
                : ''
          }`
        : isUnlistedFlap
          ? '当前为预售打新阶段（尚未生成代币 CA）。⚠️ 该小程序尚未上架官网页面（纯链上抢先捕获，暂无前端直达链接），可先查 BscScan 发射器或关注官网目录更新。'
          : '当前为预售打新阶段（尚未生成代币 CA，需点下方按钮进小程序认购；募满发盘后才会生成代币）。';

      const extraActions = tokenAddr
        ? [
            { url: txUrl, text: 'BscScan 查交易', type: 'default' as const },
            ...(hasMiniAppUrl
              ? [{ url: ev.miniapp_url!, text: ev.action_label || '打开小程序页面', type: 'default' as const }]
              : isUnlistedFlap
                ? [{ url: ev.action_url || 'https://flap.sh/apps', text: '查看 Flap 应用目录（暂未上架）', type: 'default' as const }]
                : []),
          ]
        : [];

      const card = buildFeishuInteractiveCard({
        title,
        headerTemplate: 'red',
        summary,
        fields: [...baseFields, ...metaFields, ...miniAppFields, addrField],
        actionUrl: tokenAddr ? `https://gmgn.ai/bsc/token/${tokenAddr}` : (ev.miniapp_url || ev.action_url || 'https://flap.sh/apps'),
        actionText: tokenAddr
          ? 'GMGN 直接交易'
          : isUnlistedFlap
            ? '查看 Flap 应用目录（暂未上架）'
            : (ev.action_label || '打开对应小程序打新'),
        secondaryAction: platformViewAction,
        extraActions,
        footerNote: 'Reson · BSC台子新模式监控 · 1s 高频快轨',
      });
      return this.sendCard(alertKey, ev.kind, ev.platform, title, card, true);
    }

    if (ev.kind === 'master_gate_priority') {
      const title = `🚨 发射台总闸高危信号 · ${ev.label_zh}`;
      const alertKey = `fast:prio:${ev.tx_hash}:${ev.topic0}`;
      const card = buildFeishuInteractiveCard({
        title,
        headerTemplate: 'orange',
        summary: `平台总闸合约命中高优先级模板或模块注册事件，自主调查 Agent 已同步拉取字节码与源码证据。`,
        fields: [
          { label: '平台', value: platformName },
          { label: '区块高度', value: `#${ev.block_number}` },
          { label: '检测耗时', value: `${ev.latency_ms}ms` },
          { label: '事件类型', value: '总闸高优先级注册事件' },
          ...(ev.auto_armed_address
            ? [{ label: '自动武装新工厂 (1s 快轨)', value: `${ev.auto_armed_address}`, is_short: false }]
            : []),
        ],
        actionUrl: ev.action_url,
        actionText: '打开平台',
        secondaryAction: { url: txUrl, text: 'BscScan 查交易', type: 'default' },
        footerNote: 'Reson · BSC台子新模式监控 · 总闸高优先级告警',
      });
      return this.sendCard(alertKey, ev.kind, ev.platform, title, card, true);
    }

    // master_gate_unknown_topic -> 30 min cooldown per (contract_address, topic0)
    const cooldownKey = `${ev.contract_address.toLowerCase()}:${ev.topic0.toLowerCase()}`;
    const now = Date.now();
    const lastSent = this.unknownTopicCooldown.get(cooldownKey) || 0;
    if (now - lastSent < UNKNOWN_TOPIC_COOLDOWN_MS) {
      this.suppressedCount += 1;
      return { ok: true, sent: false, dryRun: false, reason: 'cooldown_suppressed' };
    }
    this.unknownTopicCooldown.set(cooldownKey, now);

    const title = `⚠️ 总闸新链上异动 · ${ev.label_zh}`;
    const alertKey = `fast:unk:${ev.tx_hash}:${ev.topic0}`;
    const card = buildFeishuInteractiveCard({
      title,
      headerTemplate: 'yellow',
      summary: '检测到平台总闸合约出现此前未归类的链上事件（已开启同类型 30 分钟冷却防刷屏），请研究员核查是否为新玩法或常规升级。',
      fields: [
        { label: '平台', value: platformName },
        { label: '区块高度', value: `#${ev.block_number}` },
        { label: '检测耗时', value: `${ev.latency_ms}ms` },
        { label: '事件状态', value: '待研究员复核归类' },
      ],
      actionUrl: txUrl,
      actionText: 'BscScan 查交易',
      secondaryAction: { url: ev.action_url, text: '打开平台', type: 'default' },
      footerNote: 'Reson · BSC台子新模式监控 · 研究员内参告警',
    });
    return this.sendCard(alertKey, ev.kind, ev.platform, title, card, true);
  }

  async notifyCaseDossier(res: InvestigationResult): Promise<FeishuSendResult> {
    const c = res.caseRecord;
    const platformName = this.platformLabel(c.platform);
    const alertKey = `case:${c.case_key}:${shaShort(`${c.stage}|${c.headline_zh}|${c.summary_zh}`)}`;
    const title = `🔎 [${platformName}] ${c.headline_zh}`;

    const markdownBlocks: string[] = [];
    if (c.confirmed_facts.length > 0) {
      markdownBlocks.push(`✅ **实锤事实**\n${c.confirmed_facts.map((f) => `• ${f}`).join('\n')}`);
    }
    if (c.hypotheses.length > 0) {
      markdownBlocks.push(`❓ **待核查项**\n${c.hypotheses.map((h) => `• ${h}`).join('\n')}`);
    }

    const card = buildFeishuInteractiveCard({
      title,
      headerTemplate: c.audience === 'public_lab' ? 'blue' : 'purple',
      summary: c.summary_zh,
      markdownBlocks,
      fields: [
        { label: '阶段', value: c.stage },
        { label: '置信度', value: `${c.confidence}%` },
        { label: '级别', value: c.audience === 'public_lab' ? '公开展板级' : '研究员内参' },
        { label: '自动武装 1s 合约', value: `${res.armed_count} 个` },
        { label: '调证工具', value: res.tools_used.join(', ') || '基础快照', is_short: false },
      ],
      actionUrl: c.action_url,
      actionText: '查看原始线索',
      footerNote: 'Reson · BSC台子新模式监控 · 自主调查 Agent 2.0',
    });

    return this.sendCard(alertKey, 'case_dossier', c.platform, title, card, true);
  }
}
