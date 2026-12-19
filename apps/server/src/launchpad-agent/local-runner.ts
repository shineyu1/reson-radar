/**
 * Local Test & Cloud/VPS 24/7 Watch Runner for Reson 1s Launchpad Sniper Engine (`launchpad-agent`).
 *   npm run build --workspace @reson/server
 *   node apps/server/dist/launchpad-agent/local-runner.js --mode=test
 *   node apps/server/dist/launchpad-agent/local-runner.js --mode=watch
 */

import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { armTargetForFastLane, listArmedContracts, rearmRecentPlatformTargets } from './case-store.js';
import { LaunchpadFastLaneEngine, type FastLaneSignalEvent } from './fast-lane.js';
import { LaunchpadFeishuNotifier } from './feishu-notifier.js';
import { buildPikaPayloadFromFastHit } from './flap-decoder.js';
import { runAutonomousInvestigation } from './investigator.js';
import { PRE_ARMED_WATCH_CONTRACTS } from './manifests.js';
import { buildPikaPayloadFromInvestigation, mapSlowClueToPikaSource, PikaWebhookNotifier } from './pika-webhook.js';
import {
  createLogger,
  isLaunchpadFileLogEnabled,
  isOfficialLaunchClue,
  loadLocalEnv,
  openLaunchpadDb,
  readFlapAppsCount,
  resolveLaunchpadDbPath,
  resolveLaunchpadFeishuWebhook,
} from './runner-helpers.js';
import { runSlowSentinelsSweep, type SentinelClue } from './slow-sentinels.js';
import { LaunchpadTelegramNotifier } from './telegram-notifier.js';

export function shouldNotifyFeishuFastSignal(
  ev: FastLaneSignalEvent,
  env: Record<string, string | undefined> = process.env
): boolean {
  if (ev.kind === 'master_gate_unknown_topic') {
    return String(env.LAUNCHPAD_FEISHU_UNKNOWN_TOPICS || '').trim() === '1';
  }
  return true;
}

export function buildMasterGatePriorityClue(ev: FastLaneSignalEvent): SentinelClue {
  const autoAddr = ev.auto_armed_address?.trim().toLowerCase() || undefined;
  const gateAddr = ev.contract_address.trim().toLowerCase();
  const contracts = autoAddr ? [...new Set([autoAddr, gateAddr])] : [gateAddr];
  const uniqueSuffix = autoAddr || ev.tx_hash.slice(0, 14).toLowerCase();
  return {
    caseKey: `${ev.platform}:fast:${gateAddr}:${ev.topic0.slice(0, 10).toLowerCase()}:${uniqueSuffix}`,
    platform: ev.platform,
    source: 'contract',
    title: ev.label_zh,
    detail: `1s快轨于区块 #${ev.block_number} 捕获总闸高优先级事件 (${ev.topic0.slice(0, 10)})，tx=${ev.tx_hash}${autoAddr ? `，新授权工厂=${autoAddr}` : ''}`,
    actionUrl: ev.action_url,
    meta: {
      contracts,
      ...(autoAddr ? { auto_armed_address: autoAddr } : {}),
    },
  };
}

export function maybeRearmOnOfficialLaunchClue(
  appDb: DatabaseSync,
  clue: Pick<SentinelClue, 'platform' | 'source' | 'caseKey'>,
  log: (msg: string) => void = console.log,
  nowMs = Date.now()
): string[] {
  if (!isOfficialLaunchClue(clue)) return [];
  const rearmed = rearmRecentPlatformTargets(appDb, clue.platform, 72 * 3600 * 1000, nowMs);
  if (rearmed.length > 0) {
    log(`🔄 [正式上线重置龙一配额] [${clue.platform}] 已为 ${rearmed.length} 个近期工厂重置 0/3 配额: ${rearmed.join(', ')}`);
  }
  return rearmed;
}

async function runWatchMode(
  appDb: DatabaseSync,
  env: Record<string, string | undefined>,
  dataDir: string,
  feishuWebhookUrl: string,
  envFilePath?: string
): Promise<void> {
  const fileLogPath = isLaunchpadFileLogEnabled(env) ? path.join(dataDir, 'launchpad-watch.log') : null;
  const log = createLogger(fileLogPath);
  const feishuNotifier = feishuWebhookUrl ? new LaunchpadFeishuNotifier(appDb, feishuWebhookUrl, env) : null;
  const tgNotifier = new LaunchpadTelegramNotifier(appDb, env, { logger: log });
  const tgStatus = tgNotifier.describeStartupChannels();
  const pikaWebhook = new PikaWebhookNotifier({ env, envFilePath });
  const pikaMode = pikaWebhook.describeStartupChannel();

  log(
    `🚀 [Reson Launchpad Agent 2.0 · 24/7值守启动] telegram=${tgStatus.summary} feishu=${feishuNotifier ? 'enabled' : 'disabled'} pika_handoff=${pikaMode} file_log=${fileLogPath ? 'on' : 'off'}`
  );

  let fastLane: LaunchpadFastLaneEngine | null = null;
  let shuttingDown = false;

  const investigateSlowClue = async (clue: SentinelClue, tag: string) => {
    const rearmed = maybeRearmOnOfficialLaunchClue(appDb, clue, log);
    if (rearmed.length > 0) fastLane?.reloadArmedTargets();
    const r = await runAutonomousInvestigation(appDb, env, clue);
    log(`🔎 [${tag}] [${r.caseRecord.platform}] ${r.caseRecord.headline_zh} (${r.caseRecord.audience}, armed=${r.armed_count})`);

    const tgRes = await tgNotifier.notifyCaseDossier(r, {
      rearmedTargets: rearmed,
      isOfficialClue: isOfficialLaunchClue(clue),
    });
    if (tgRes.sent || tgRes.failed > 0) {
      log(`   📨 TG 研报推送: ok=${tgRes.ok} A=${tgRes.channelASent} B=${tgRes.channelBSent} reason=${tgRes.reason || 'ok'}`);
    }

    if (feishuNotifier) {
      const dr = await feishuNotifier.notifyCaseDossier(r);
      log(`   📤 飞书研报推送: ok=${dr.ok} sent=${dr.sent} reason=${dr.reason || 'ok'}${dr.error ? ` err=${dr.error}` : ''}`);
    }

    const pikaSource = mapSlowClueToPikaSource(clue.source) ?? (clue.source === 'twitter' ? 'twitter' : null);
    if (pikaSource) {
      const pr = await pikaWebhook.notify(
        buildPikaPayloadFromInvestigation(r, { source: pikaSource, eventType: 'slow_clue', clue })
      );
      if (pr.sent || !pr.ok) {
        log(`   🐾 pika 唤醒 (${pr.channel || '-'}): ok=${pr.ok} sent=${pr.sent} status=${pr.status} reason=${pr.reason} case_key=${r.caseRecord.case_key}`);
      }
    }
  };

  // Phase 1: Initial slow-lane sweep (only investigate genuinely new clues; Twitter seeds baseline only)
  const tSlow0 = Date.now();
  const sweep1 = await runSlowSentinelsSweep(appDb, {
    includeGithub: true,
    includeTwitter: true,
    twitterBaselineOnly: true,
    includeCrtSh: false,
    githubToken: env.GITHUB_TOKEN,
  });
  log(
    `✅ 初始慢轨巡检完成 (${Date.now() - tSlow0}ms): checked=${sweep1.checked} ok=${sweep1.ok} failed=${sweep1.failed} failed_keys=${JSON.stringify(sweep1.failed_keys)} baselines_created=${sweep1.baselines_created} new_clues=${sweep1.clues.length} flap_apps=${readFlapAppsCount(appDb)}${sweep1.github_rate_limit_reset ? ` github_reset=${sweep1.github_rate_limit_reset}` : ''}`
  );

  for (const clue of sweep1.clues) {
    if (shuttingDown) break;
    try {
      await investigateSlowClue(clue, '启动新线索研报');
    } catch (err) {
      log(`⚠️ 启动线索调查异常: ${(err as Error).message}`);
    }
  }

  const handleFastSignal = (ev: FastLaneSignalEvent) => {
    log(
      `⚡ [1s FAST-LANE ${ev.latency_ms}ms] kind=${ev.kind} [${ev.platform.toUpperCase()}] ${ev.label_zh} | blk=${ev.block_number} | contract=${ev.contract_address} | topic0=${ev.topic0} | tx=${ev.tx_hash}`
    );
    if (ev.auto_armed_address) {
      log(`   🎯 已自动武装新工厂至1s快轨: ${ev.auto_armed_address}`);
    }

    if (shouldNotifyFeishuFastSignal(ev, env)) {
      void tgNotifier
        .notifyFastLaneSignal(ev)
        .then((tr) => {
          if (tr.sent || tr.failed > 0 || tr.channelBSkippedReason) {
            log(
              `   📨 TG 快轨推送 (${ev.kind}): ok=${tr.ok} A=${tr.channelASent} B=${tr.channelBSent}${tr.channelBSkippedReason ? ` B_skip=${tr.channelBSkippedReason}` : ''} reason=${tr.reason || 'ok'}`
            );
          }
        })
        .catch((err) => log(`⚠️ TG 快轨推送异常: ${(err as Error).message}`));

      if (feishuNotifier) {
        void feishuNotifier
          .notifyFastLaneSignal(ev)
          .then((dr) => {
            if (!dr.ok || dr.sent) {
              log(`   📤 飞书快轨推送 (${ev.kind}): ok=${dr.ok} sent=${dr.sent} status=${dr.status ?? '-'} reason=${dr.reason || 'ok'}${dr.error ? ` err=${dr.error}` : ''}`);
            }
          })
          .catch((err) => log(`⚠️ 飞书快轨推送异常: ${(err as Error).message}`));
      }
    }

    if (ev.kind === 'armed_launch_hit' && ev.rank_no === 1 && (ev.platform === 'flap' || ev.launch_meta)) {
      void pikaWebhook
        .notify(buildPikaPayloadFromFastHit(ev, `flap:hit:${ev.tx_hash}`))
        .then((pr) => {
          if (pr.sent || !pr.ok) {
            log(`   🐾 pika 龙一唤醒 (${pr.channel || '-'}): ok=${pr.ok} sent=${pr.sent} status=${pr.status} reason=${pr.reason}`);
          }
        })
        .catch((err) => log(`⚠️ pika 龙一唤醒异常: ${(err as Error).message}`));
    }

    if (ev.kind === 'master_gate_priority') {
      const clue = buildMasterGatePriorityClue(ev);
      void runAutonomousInvestigation(appDb, env, clue)
        .then(async (r) => {
          log(`🔎 [总闸高危自主调查] [${r.caseRecord.platform}] ${r.caseRecord.headline_zh} (armed=${r.armed_count})`);
          const tr = await tgNotifier.notifyCaseDossier(r);
          if (tr.sent || tr.failed > 0) {
            log(`   📨 TG 研报推送: ok=${tr.ok} A=${tr.channelASent} B=${tr.channelBSent} reason=${tr.reason || 'ok'}`);
          }
          if (feishuNotifier) {
            const dr = await feishuNotifier.notifyCaseDossier(r);
            log(`   📤 飞书研报推送: ok=${dr.ok} sent=${dr.sent} reason=${dr.reason || 'ok'}${dr.error ? ` err=${dr.error}` : ''}`);
          }
          const pr = await pikaWebhook.notify(
            buildPikaPayloadFromInvestigation(r, { source: 'fast_lane', eventType: 'master_gate_priority', ev, clue })
          );
          if (pr.sent || !pr.ok) {
            log(`   🐾 pika 唤醒 (${pr.channel || '-'}): ok=${pr.ok} sent=${pr.sent} status=${pr.status} reason=${pr.reason} case_key=${r.caseRecord.case_key}`);
          }
        })
        .catch((err) => log(`⚠️ 总闸调查异常: ${(err as Error).message}`));
    }
  };

  const bootNowIso = new Date().toISOString();
  for (const pre of PRE_ARMED_WATCH_CONTRACTS) {
    armTargetForFastLane(appDb, {
      caseId: pre.caseKey,
      platform: pre.platform,
      targetType: 'contract',
      addressOrSlug: pre.address,
      labelZh: pre.labelZh,
      actionUrl: pre.actionUrl,
      quotaMax: pre.quotaMax,
      nowIso: bootNowIso,
    });
  }

  fastLane = new LaunchpadFastLaneEngine(appDb, handleFastSignal, 1000, globalThis.fetch, { logger: log });
  fastLane.start();

  let bootTimer: ReturnType<typeof setTimeout> | null = null;
  let hbTimer: ReturnType<typeof setInterval> | null = null;
  let slowTimer: ReturnType<typeof setInterval> | null = null;

  const shutdown = (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    log(`🛑 收到 ${sig}，正在停止 1s 快轨、清理定时器并关闭 SQLite...`);
    if (bootTimer) clearTimeout(bootTimer);
    if (hbTimer) clearInterval(hbTimer);
    if (slowTimer) clearInterval(slowTimer);
    fastLane?.stop();
    try {
      appDb.close();
    } catch {
      // ignore close errors
    }
    process.exit(0);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  await new Promise<void>((resolve) => {
    bootTimer = setTimeout(() => {
      bootTimer = null;
      resolve();
    }, 2500);
  });
  if (shuttingDown) return;

  const snapRow = appDb.prepare(`SELECT COUNT(*) AS c FROM launchpad_snapshots`).get() as { c?: number } | undefined;
  const armedNow = listArmedContracts(appDb);
  const stBoot = fastLane.stats;
  const startupInfo = {
    blockNumber: stBoot.last_block,
    avgTickMs: stBoot.avg_tick_ms,
    masterGates: stBoot.watched_master_gates,
    armedContracts: armedNow.length,
    snapshotsCount: Number(snapRow?.c || sweep1.checked),
    newCluesOnBoot: sweep1.clues.length,
  };

  const tgBoot = await tgNotifier.notifyStartup(startupInfo);
  log(`📨 TG 上线通知: ok=${tgBoot.ok} sent=${tgBoot.sent} A=${tgBoot.channelASent} reason=${tgBoot.reason || 'ok'}`);

  if (feishuNotifier) {
    const bootRes = await feishuNotifier.notifyStartup(startupInfo);
    log(`📤 飞书上线通知: ok=${bootRes.ok} sent=${bootRes.sent} status=${bootRes.status ?? '-'} reason=${bootRes.reason || 'ok'}${bootRes.error ? ` err=${bootRes.error}` : ''}`);
  }

  hbTimer = setInterval(() => {
    if (shuttingDown || !fastLane) return;
    const s = fastLane.stats;
    const tgInfo = ` tg_sent=${tgNotifier.sentCount} tg_suppressed=${tgNotifier.suppressedCount} tg_failed=${tgNotifier.failedCount}`;
    const fInfo = feishuNotifier
      ? ` feishu_sent=${feishuNotifier.sentCount} feishu_suppressed=${feishuNotifier.suppressedCount} feishu_failed=${feishuNotifier.failedCount}`
      : '';
    log(
      `💓 [1s快轨心跳] ticks=${s.ticks} blk=${s.last_block} avg_ms=${s.avg_tick_ms} last_ms=${s.last_tick_ms} gates=${s.watched_master_gates} armed=${s.watched_armed_contracts} hits=${s.events_emitted} errs=${s.rpc_errors}${tgInfo}${fInfo}`
    );
  }, 30_000);

  let slowInFlight = false;
  let slowRound = 0;
  slowTimer = setInterval(() => {
    if (shuttingDown || slowInFlight) return;
    slowInFlight = true;
    slowRound += 1;
    const includeTwitter = slowRound % 2 === 0;
    const includeGithub = slowRound % 6 === 0;
    const t0 = Date.now();
    void runSlowSentinelsSweep(appDb, {
      includeGithub,
      includeTwitter,
      includeCrtSh: false,
      githubToken: env.GITHUB_TOKEN,
    })
      .then(async (sw) => {
        if (shuttingDown) return;
        log(
          `🛰️ [慢轨巡检 #${slowRound}] duration_ms=${Date.now() - t0} checked=${sw.checked} ok=${sw.ok} failed=${sw.failed} failed_keys=${JSON.stringify(sw.failed_keys)} new_clues=${sw.clues.length} flap_apps=${readFlapAppsCount(appDb)} github=${includeGithub} twitter=${includeTwitter}${sw.github_rate_limit_reset ? ` github_reset=${sw.github_rate_limit_reset}` : ''}`
        );
        for (const clue of sw.clues) {
          if (shuttingDown) break;
          await investigateSlowClue(clue, '新线索研报');
        }
      })
      .catch((err) => log(`⚠️ 慢轨巡检异常: ${(err as Error).message}`))
      .finally(() => {
        slowInFlight = false;
      });
  }, 2.5 * 60_000);

  log('🟢 24/7 监控守护已就绪（按 Ctrl+C 或发送 SIGTERM 优雅停止）');
}

async function runTestMode(appDb: DatabaseSync, env: Record<string, string | undefined>): Promise<void> {
  console.log('\n--- [Phase 1] 慢轨核心哨兵巡检 #1（GitHub + 官网API/llms.txt + 链上代理/Preset）---');
  const tSlow = Date.now();
  const sweep1 = await runSlowSentinelsSweep(appDb, {
    includeGithub: true,
    includeTwitter: false,
    includeCrtSh: false,
    githubToken: env.GITHUB_TOKEN,
  });
  console.log(`✅ 慢轨巡检 #1 完成 (${Date.now() - tSlow}ms): checked=${sweep1.checked} ok=${sweep1.ok} failed=${sweep1.failed} baselines_created=${sweep1.baselines_created} new_clues=${sweep1.clues.length}`);

  const toInvestigate: SentinelClue[] =
    sweep1.clues.length > 0
      ? sweep1.clues.slice(0, 3)
      : sweep1.baseline_highlights.filter((h) =>
          (h.platform === 'gang' && h.source === 'github') ||
          (h.platform === 'flap' && h.source === 'website')
        ).slice(0, 3);

  for (const clue of toInvestigate) {
    const res = await runAutonomousInvestigation(appDb, env, clue);
    console.log(`🔎 [${res.caseRecord.platform.toUpperCase()}] ${res.caseRecord.headline_zh} (${res.caseRecord.stage}, ${res.caseRecord.confidence}%)`);
  }

  const armedNow = listArmedContracts(appDb);
  const fastLane = new LaunchpadFastLaneEngine(
    appDb,
    (ev) => console.log(`⚡ [1s FAST-LANE ${ev.latency_ms}ms] [${ev.platform.toUpperCase()}] ${ev.label_zh} | blk=${ev.block_number}`),
    1000
  );
  fastLane.start();
  await new Promise((r) => setTimeout(r, 10_500));
  fastLane.stop();
  const st = fastLane.stats;
  console.log(`📊 10s 实测: ticks=${st.ticks} blk=${st.last_block} avg=${st.avg_tick_ms}ms gates=${st.watched_master_gates} armed=${armedNow.length}`);
  appDb.close();
}

async function main() {
  const modeArg = process.argv.find((a) => a.startsWith('--mode=')) || '--mode=test';
  const mode = modeArg.split('=')[1] || 'test';
  const webhookArg = process.argv.find((a) => a.startsWith('--feishu-webhook='))?.slice('--feishu-webhook='.length) || '';
  const repoRoot = path.resolve(process.cwd());
  const envFilePath = path.join(repoRoot, '.env');
  const env = loadLocalEnv(envFilePath);
  const feishuWebhookUrl = resolveLaunchpadFeishuWebhook(env, webhookArg);

  const dataDir = path.join(repoRoot, 'data');
  const dbPath = resolveLaunchpadDbPath(env, repoRoot);
  const appDb = openLaunchpadDb(dbPath);

  console.log(`\n🚀 [Reson Launchpad Agent 2.0 · mode=${mode}] DB=${dbPath}`);
  if (mode === 'watch') {
    await runWatchMode(appDb, env, dataDir, feishuWebhookUrl, envFilePath);
    return;
  }
  await runTestMode(appDb, env);
}

const isDirectMain =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectMain) {
  main().catch((err) => {
    console.error('❌ Local Runner Error:', err);
    process.exit(1);
  });
}
