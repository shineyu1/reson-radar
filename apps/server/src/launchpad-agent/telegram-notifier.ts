/**
 * Unified Telegram Notifier for Reson 1s On-Chain Launchpad Sniper Engine.
 * - Zero new TG Bot Token / Chat ID env vars: reuses existing Reson site Telegram channels:
 *   - Channel A (`LAUNCHPAD_TG_USER_PUSH_ENABLED`, default '1'): `OFFICIAL_TG_BOT_TOKEN` + read-only `app.db:user_delivery_channels`.
 *   - Channel B (`LAUNCHPAD_TG_BROADCAST_ENABLED`, default '1'): `RESON_TG_BROADCAST_BOT_TOKEN` + `RESON_TG_GROUP_CHAT_ID` + `RESON_TG_TOPIC_FLAP`/`SIGNALS`.
 * - Deduplicates in `launchpad_alert_deliveries` (`channel='telegram'`) and avoids group collision with `tg_group_broadcast_log`.
 */

import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { TelegramBuiltMessage } from '../delivery/telegram-bot.js';
import { hasAlertDelivered, recordAlertDelivery, shaShort } from './case-store.js';
import type { FastLaneSignalEvent } from './fast-lane.js';
import type { StartupNoticeInfo } from './feishu-notifier.js';
import type { InvestigationResult } from './investigator.js';
import type { LaunchpadPlatformId } from './manifests.js';
import {
  extractTokenAddressFromFastHit,
  formatArmedLaunchHitTgCard,
  formatCaseDossierTgCard,
  formatLaunchpadStartupTgCard,
  formatMasterGateTgCard,
  getLaunchpadPlatformLabel,
  type CaseDossierCardOptions,
} from './telegram-card-formatter.js';
import {
  checkGroupBroadcastCollision,
  isTgFlagEnabled,
  queryChannelATargets,
  resolveChannelBTarget,
  sendTelegramWithRetry,
  type TelegramTarget,
} from './telegram-delivery-helpers.js';

export { sendTelegramWithRetry, type TelegramTarget };

const UNKNOWN_TOPIC_COOLDOWN_MS = 30 * 60_000;

export interface LaunchpadTelegramSendSummary {
  ok: boolean;
  sent: boolean;
  reason?: string;
  channelASent: number;
  channelBSent: number;
  channelBSkippedReason?: string;
  failed: number;
  errors: string[];
}

export interface LaunchpadTelegramNotifierOptions {
  fetchFn?: typeof globalThis.fetch;
  mainAppDbPath?: string;
  mainAppDb?: DatabaseSync;
  maxRetries?: number;
  retryBaseMs?: number;
  timeoutMs?: number;
  sleepFn?: (ms: number) => Promise<void>;
  logger?: (msg: string) => void;
}

export class LaunchpadTelegramNotifier {
  sentCount = 0;
  failedCount = 0;
  suppressedCount = 0;

  private unknownTopicCooldown = new Map<string, number>();
  private readonly mainAppDbPath: string;
  private readonly logger: (msg: string) => void;

  constructor(
    private stateDb: DatabaseSync,
    private env: Record<string, string | undefined>,
    private opts: LaunchpadTelegramNotifierOptions = {}
  ) {
    this.mainAppDbPath =
      opts.mainAppDbPath ||
      String(env.APP_DB_PATH || '').trim() ||
      path.join(process.cwd(), 'data', 'app.db');
    this.logger = opts.logger ?? (() => {});
  }

  resolveChannelATargets(): TelegramTarget[] {
    return queryChannelATargets(this.env, this.opts.mainAppDb, this.mainAppDbPath);
  }

  resolveChannelBTarget(): TelegramTarget | null {
    return resolveChannelBTarget(this.env);
  }

  hasGroupBroadcastCollision(tokenAddress?: string, txHash?: string): boolean {
    return checkGroupBroadcastCollision(this.opts.mainAppDb, this.mainAppDbPath, tokenAddress, txHash);
  }

  describeStartupChannels(): { configured: boolean; summary: string } {
    const chAOn = isTgFlagEnabled(this.env.LAUNCHPAD_TG_USER_PUSH_ENABLED, true);
    const hasOfficialToken = Boolean(String(this.env.OFFICIAL_TG_BOT_TOKEN || '').trim());
    const userCount = this.resolveChannelATargets().length;
    const chB = this.resolveChannelBTarget();

    const partA = !chAOn
      ? 'user_push=off'
      : hasOfficialToken
        ? `user_push=ready(users=${userCount})`
        : 'user_push=unset(no_OFFICIAL_TG_BOT_TOKEN)';
    const partB = !isTgFlagEnabled(this.env.LAUNCHPAD_TG_BROADCAST_ENABLED, true)
      ? 'group_broadcast=off'
      : chB
        ? `group_broadcast=ready(topic=${chB.messageThreadId ?? 'main'})`
        : 'group_broadcast=unset';

    const configured = (chAOn && (hasOfficialToken || userCount > 0)) || Boolean(chB);
    return {
      configured,
      summary: configured ? `${partA} ${partB}` : `degraded(${partA} ${partB})`,
    };
  }

  private async dispatchMessage(opts: {
    alertKey: string;
    kind: string;
    platform: LaunchpadPlatformId | 'system';
    title: string;
    message: TelegramBuiltMessage;
    dedupe: boolean;
    allowGroupBroadcast: boolean;
    collisionTokenAddress?: string;
    collisionTxHash?: string;
  }): Promise<LaunchpadTelegramSendSummary> {
    if (opts.dedupe && hasAlertDelivered(this.stateDb, opts.alertKey, 'telegram')) {
      this.suppressedCount += 1;
      return { ok: true, sent: false, reason: 'deduped', channelASent: 0, channelBSent: 0, failed: 0, errors: [] };
    }

    const targetsA = this.resolveChannelATargets();
    const targetB = opts.allowGroupBroadcast ? this.resolveChannelBTarget() : null;
    let channelBSkippedReason: string | undefined;
    const activeTargets: TelegramTarget[] = [...targetsA];

    if (targetB) {
      if (this.hasGroupBroadcastCollision(opts.collisionTokenAddress, opts.collisionTxHash)) {
        channelBSkippedReason = 'broadcast_log_collision';
      } else {
        activeTargets.push(targetB);
      }
    }

    if (activeTargets.length === 0) {
      if (channelBSkippedReason) this.suppressedCount += 1;
      return {
        ok: true,
        sent: false,
        reason: channelBSkippedReason || 'no_tg_channels_configured',
        channelASent: 0,
        channelBSent: 0,
        channelBSkippedReason,
        failed: 0,
        errors: [],
      };
    }

    let channelASent = 0;
    let channelBSent = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const t of activeTargets) {
      const res = await sendTelegramWithRetry({
        botToken: t.botToken,
        chatId: t.chatId,
        messageThreadId: t.messageThreadId,
        message: opts.message,
        env: this.env,
        fetchFn: this.opts.fetchFn,
        timeoutMs: this.opts.timeoutMs,
        maxRetries: this.opts.maxRetries,
        retryBaseMs: this.opts.retryBaseMs,
        sleepFn: this.opts.sleepFn,
      });
      if (res.ok && res.sent) {
        if (t.source === 'user_push') channelASent += 1;
        else channelBSent += 1;
      } else {
        failed += 1;
        errors.push(res.error || res.reason || 'send_failed');
      }
    }

    const okSent = channelASent + channelBSent > 0;
    const detail = [
      `A=${channelASent}`,
      `B=${channelBSent}`,
      ...(channelBSkippedReason ? [`B_skip=${channelBSkippedReason}`] : []),
      ...(errors.length > 0 ? [`err=${errors[0]}`] : []),
    ].join(' ');

    recordAlertDelivery(this.stateDb, {
      alertKey: opts.alertKey,
      channel: 'telegram',
      kind: opts.kind,
      platform: opts.platform,
      title: opts.title,
      status: okSent ? 'sent' : 'failed',
      detail,
      nowIso: new Date().toISOString(),
    });

    if (okSent) this.sentCount += 1;
    else this.failedCount += 1;

    return {
      ok: okSent,
      sent: okSent,
      reason: okSent ? 'ok' : errors[0] || 'failed',
      channelASent,
      channelBSent,
      channelBSkippedReason,
      failed,
      errors,
    };
  }

  async notifyStartup(info: StartupNoticeInfo): Promise<LaunchpadTelegramSendSummary> {
    const startup = this.describeStartupChannels();
    if (!startup.configured) {
      this.logger(`⚠️ [Telegram 推送降级] 未检测到 OFFICIAL_TG_BOT_TOKEN 或 RESON_TG_BROADCAST_BOT_TOKEN/CHAT_ID，已静默降级 (${startup.summary})`);
    }
    return this.dispatchMessage({
      alertKey: `tg:startup:${Date.now()}`,
      kind: 'startup',
      platform: 'system',
      title: 'Reson 1s 链上发射台狙击引擎已上线',
      message: formatLaunchpadStartupTgCard(info),
      dedupe: false,
      allowGroupBroadcast: false,
    });
  }

  async notifyFastLaneSignal(ev: FastLaneSignalEvent): Promise<LaunchpadTelegramSendSummary> {
    if (ev.kind === 'armed_launch_hit') {
      return this.dispatchMessage({
        alertKey: `tg:fast:armed:${ev.tx_hash}:${ev.contract_address}`,
        kind: ev.kind,
        platform: ev.platform,
        title: ev.label_zh,
        message: formatArmedLaunchHitTgCard(ev),
        dedupe: true,
        allowGroupBroadcast: true,
        collisionTokenAddress: extractTokenAddressFromFastHit(ev),
        collisionTxHash: ev.tx_hash,
      });
    }

    if (ev.kind === 'master_gate_priority') {
      return this.dispatchMessage({
        alertKey: `tg:fast:prio:${ev.tx_hash}:${ev.topic0}`,
        kind: ev.kind,
        platform: ev.platform,
        title: ev.label_zh,
        message: formatMasterGateTgCard(ev),
        dedupe: true,
        allowGroupBroadcast: true,
        collisionTxHash: ev.tx_hash,
      });
    }

    const cooldownKey = `${ev.contract_address.toLowerCase()}:${ev.topic0.toLowerCase()}`;
    const now = Date.now();
    if (now - (this.unknownTopicCooldown.get(cooldownKey) || 0) < UNKNOWN_TOPIC_COOLDOWN_MS) {
      this.suppressedCount += 1;
      return { ok: true, sent: false, reason: 'cooldown_suppressed', channelASent: 0, channelBSent: 0, failed: 0, errors: [] };
    }
    this.unknownTopicCooldown.set(cooldownKey, now);

    return this.dispatchMessage({
      alertKey: `tg:fast:unk:${ev.tx_hash}:${ev.topic0}`,
      kind: ev.kind,
      platform: ev.platform,
      title: ev.label_zh,
      message: formatMasterGateTgCard(ev),
      dedupe: true,
      allowGroupBroadcast: false,
    });
  }

  async notifyCaseDossier(
    res: InvestigationResult,
    opts: CaseDossierCardOptions = {}
  ): Promise<LaunchpadTelegramSendSummary> {
    const c = res.caseRecord;
    const platformName = getLaunchpadPlatformLabel(c.platform);
    return this.dispatchMessage({
      alertKey: `tg:case:${c.case_key}:${shaShort(`${c.stage}|${c.headline_zh}|${c.summary_zh}`)}`,
      kind: opts.isOfficialClue || (opts.rearmedTargets?.length ?? 0) > 0 ? 'official_clue' : 'case_dossier',
      platform: c.platform,
      title: `[${platformName}] ${c.headline_zh}`,
      message: formatCaseDossierTgCard(res, opts),
      dedupe: true,
      allowGroupBroadcast: true,
    });
  }
}
