/**
 * 1-Second Fast-Lane On-Chain Engine (`fast-lane.ts`).
 * - Runs at >= 1 tick/second (1000ms) via `BscRpcPool` (8s hard timeout & automatic multi-node failover).
 * - Watchdog on `inFlight` (25s default) ensures slow/stalled ticks never freeze the 1s loop.
 * - Decodes Flap PoolLaunchPortal `0x371bbc46` (enabled===true) and `0xea7f50fa` (exact factory match for 龙一/二/三).
 */

import type { DatabaseSync } from 'node:sqlite';
import { BscRpcPool } from './bsc-rpc-pool.js';
import {
  armTargetForFastLane,
  disarmTargetForFastLane,
  ensureLaunchpadAgentV2Tables,
  listArmedContracts,
  recordFastLaneHit,
  type ArmedFastTarget,
} from './case-store.js';
import {
  decodeFlapFactoryMultiplierEvent,
  decodeFlapNewLauncherEvent,
  extractAddressFromLog,
  extractVanityTokenFromLogs,
  FLAP_DLP_ADDRESS,
  FLAP_DLP_APPROVE_TOPIC0,
  FLAP_DLP_LAUNCH_TOPIC0,
  resolveFlapMiniAppAction,
  type FlapLaunchMeta,
  type RpcLogLike,
} from './flap-decoder.js';
import {
  BSC_LOG_RPCS,
  BSC_READ_RPCS,
  COMMON_ROUTINE_TOPICS,
  PLATFORM_MANIFESTS,
  type LaunchpadPlatformId,
  type MasterGateContract,
} from './manifests.js';

export interface FastLaneSignalEvent {
  kind: 'armed_launch_hit' | 'master_gate_priority' | 'master_gate_unknown_topic';
  platform: LaunchpadPlatformId;
  label_zh: string;
  block_number: number;
  tx_hash: string;
  contract_address: string;
  topic0: string;
  rank_no?: number;
  quota_max?: number;
  done?: boolean;
  extra_detail_zh?: string;
  auto_armed_address?: string;
  launch_meta?: FlapLaunchMeta;
  miniapp_listed?: boolean;
  miniapp_url?: string;
  action_url: string;
  action_label?: string;
  detected_at: string;
  latency_ms: number;
}

export interface FastLaneTelemetry {
  ticks: number;
  last_block: number;
  last_tick_ms: number;
  avg_tick_ms: number;
  watched_master_gates: number;
  watched_armed_contracts: number;
  events_emitted: number;
  rpc_errors: number;
  watchdog_resets: number;
}

export interface FastLaneEngineOptions {
  logger?: (msg: string) => void;
  rpcTimeoutMs?: number;
  watchdogMs?: number;
}

export class LaunchpadFastLaneEngine {
  private rpcPool: BscRpcPool;
  private lastBlock = 0;
  private seenLogKeys = new Set<string>();
  private running = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private inFlight = false;
  private inFlightStartedAt = 0;
  private activeTickSeq = 0;
  private totalMs = 0;
  private readonly logger: (msg: string) => void;
  private readonly watchdogMs: number;

  readonly stats: FastLaneTelemetry = {
    ticks: 0, last_block: 0, last_tick_ms: 0, avg_tick_ms: 0,
    watched_master_gates: 0, watched_armed_contracts: 0,
    events_emitted: 0, rpc_errors: 0, watchdog_resets: 0,
  };

  private masterGateByAddr = new Map<string, { platform: LaunchpadPlatformId; gate: MasterGateContract }>();

  constructor(
    private appDb: DatabaseSync,
    private onSignal: (ev: FastLaneSignalEvent) => void,
    private intervalMs = 1000,
    fetchFn: typeof globalThis.fetch = globalThis.fetch,
    opts: FastLaneEngineOptions = {}
  ) {
    ensureLaunchpadAgentV2Tables(appDb);
    this.logger = opts.logger ?? (() => {});
    this.watchdogMs = Math.max(1000, opts.watchdogMs ?? 25_000);
    this.rpcPool = new BscRpcPool(fetchFn, Math.max(500, opts.rpcTimeoutMs ?? 8000));
    for (const m of PLATFORM_MANIFESTS) {
      for (const g of m.master_gates) this.masterGateByAddr.set(g.address.toLowerCase(), { platform: m.id, gate: g });
    }
    this.stats.watched_master_gates = this.masterGateByAddr.size;
  }

  private async rpcCall<T>(urls: string[], method: string, params: unknown[], useLogPool: boolean): Promise<T | null> {
    const res = await this.rpcPool.call<T>(useLogPool ? 'logs' : 'read', urls, method, params);
    if (res === null) this.stats.rpc_errors += 1;
    return res;
  }

  private rememberLogKey(key: string): boolean {
    if (this.seenLogKeys.has(key)) return false;
    this.seenLogKeys.add(key);
    if (this.seenLogKeys.size > 5000) {
      const first = this.seenLogKeys.values().next().value;
      if (first) this.seenLogKeys.delete(first);
    }
    return true;
  }

  private isSilencedTopic(topic0: string, gate?: MasterGateContract): boolean {
    const t = topic0.toLowerCase();
    if (!t || COMMON_ROUTINE_TOPICS.has(t)) return true;
    const prefix = t.slice(0, 10);
    return [...(gate?.routineTopics || []), ...(gate?.ignored_topics || [])].some(
      (r) => r.toLowerCase() === t || r.toLowerCase() === prefix
    );
  }

  private emitSignal(ev: FastLaneSignalEvent, out: FastLaneSignalEvent[]): void {
    out.push(ev);
    this.stats.events_emitted += 1;
    try {
      this.onSignal(ev);
    } catch (err) {
      this.logger(`⚠️ [FastLane] onSignal 回调异常: ${(err as Error).message}`);
    }
  }

  private async resolveFlapToken(txHash: string, sameTxLogs: RpcLogLike[], exclude: Array<string | null | undefined>): Promise<string | null> {
    const direct = extractVanityTokenFromLogs(sameTxLogs, exclude);
    if (direct) return direct;
    const receipt = await this.rpcCall<{ logs?: RpcLogLike[] }>(BSC_READ_RPCS, 'eth_getTransactionReceipt', [txHash], false);
    return receipt?.logs?.length ? extractVanityTokenFromLogs(receipt.logs, exclude) : null;
  }

  private async processLog(
    log: RpcLogLike,
    allLogs: RpcLogLike[],
    armedByAddr: Map<string, ArmedFastTarget>,
    currentBlock: number,
    nowIso: string,
    t0: number,
    emitted: FastLaneSignalEvent[]
  ): Promise<void> {
    const addr = String(log.address || '').toLowerCase();
    const topic0 = String(log.topics?.[0] || '').toLowerCase();
    const txHash = String(log.transactionHash || '').toLowerCase();
    const blkNum = log.blockNumber ? parseInt(log.blockNumber, 16) : currentBlock;
    if (!this.rememberLogKey(`${txHash}:${String(log.logIndex || '0x0')}`)) return;

    // 0) Flap PoolLaunchPortal NewLauncher (0xea7f50fa) -> exact factory match ONLY
    if (addr === FLAP_DLP_ADDRESS && topic0 === FLAP_DLP_LAUNCH_TOPIC0) {
      const dec = decodeFlapNewLauncherEvent(log);
      const fAddr = dec.factory?.toLowerCase() || '';
      const armedF = fAddr ? armedByAddr.get(fAddr) : undefined;
      if (!armedF || armedF.platform !== 'flap' || armedF.status !== 'armed' || armedF.hits_count >= armedF.quota_max) return;
      if (dec.isBlankTest) {
        this.logger(`⏭️ [FastLane] Flap 空白元数据裸测单，静默跳过: factory=${fAddr} launcher=${dec.launcher || '-'} tx=${txHash}`);
        return;
      }
      const sameTx = allLogs.filter((l) => String(l.transactionHash || '').toLowerCase() === txHash);
      const tokenAddr = await this.resolveFlapToken(txHash, sameTx, [FLAP_DLP_ADDRESS, fAddr, dec.creator, dec.launcher]);
      const appAction = resolveFlapMiniAppAction(this.appDb, {
        factoryAddress: fAddr,
        labelZh: armedF.label_zh,
        caseKey: armedF.case_id,
        titleZh: dec.titleZh,
        armedActionUrl: armedF.action_url,
      });
      const hit = recordFastLaneHit(this.appDb, {
        targetKey: armedF.target_key, caseId: armedF.case_id, platform: 'flap',
        hitKey: `fast:${armedF.target_key}:${txHash}`, txHash,
        detail: `${dec.name || ''}(${dec.symbol || ''}) token=${tokenAddr || dec.launcher || '-'} raise=${dec.targetRaiseBnb || '-'}`,
        actionUrl: appAction.actionUrl, nowIso,
      });
      if (!hit.recorded) return;
      const rankZh = hit.rankNo === 1 ? '一' : hit.rankNo === 2 ? '二' : '三';
      this.emitSignal({
        kind: 'armed_launch_hit', platform: 'flap',
        label_zh: `${armedF.label_zh} · 龙${rankZh} (${hit.rankNo}/${armedF.quota_max})`,
        block_number: blkNum, tx_hash: txHash, contract_address: fAddr, topic0,
        rank_no: hit.rankNo, quota_max: armedF.quota_max, done: hit.done,
        extra_detail_zh: `关联地址: ${tokenAddr || dec.launcher || fAddr}`,
        launch_meta: {
          launcherAddress: dec.launcher || undefined, factoryAddress: fAddr,
          creatorAddress: dec.creator || undefined, tokenAddress: tokenAddr || undefined,
          tokenName: dec.name || undefined, tokenSymbol: dec.symbol || undefined,
          targetRaiseWei: dec.targetRaiseWei || undefined, targetRaiseBnb: dec.targetRaiseBnb || undefined,
          titleZh: dec.titleZh || undefined, summaryZh: dec.summaryZh || undefined,
        },
        miniapp_listed: appAction.listedOnSite,
        ...(appAction.listedOnSite && appAction.slug ? { miniapp_url: appAction.actionUrl } : {}),
        action_url: appAction.actionUrl, action_label: appAction.actionLabel, detected_at: nowIso, latency_ms: Date.now() - t0,
      }, emitted);
      return;
    }

    // 1) Direct armed contract hit (Gang / Four / non-Flap). Flap Portal factories are driven strictly by 0xea7f50fa.
    const armed = armedByAddr.get(addr);
    if (armed) {
      if (armed.platform === 'flap' || COMMON_ROUTINE_TOPICS.has(topic0)) return;
      const token = extractAddressFromLog(log);
      const hit = recordFastLaneHit(this.appDb, {
        targetKey: armed.target_key, caseId: armed.case_id, platform: armed.platform,
        hitKey: `fast:${armed.target_key}:${txHash}`, txHash,
        detail: `block=${blkNum} topic=${topic0.slice(0, 10)}${token ? ` token=${token}` : ''}`,
        actionUrl: armed.action_url, nowIso,
      });
      if (!hit.recorded) return;
      const rankZh = hit.rankNo === 1 ? '一' : hit.rankNo === 2 ? '二' : '三';
      this.emitSignal({
        kind: 'armed_launch_hit', platform: armed.platform,
        label_zh: `${armed.label_zh} · 龙${rankZh} (${hit.rankNo}/${armed.quota_max})`,
        block_number: blkNum, tx_hash: txHash, contract_address: addr, topic0,
        rank_no: hit.rankNo, quota_max: armed.quota_max, done: hit.done,
        ...(token ? { extra_detail_zh: `关联地址: ${token}` } : {}),
        action_url: armed.action_url, detected_at: nowIso, latency_ms: Date.now() - t0,
      }, emitted);
      return;
    }

    // 2) Master Gate Check
    const mg = this.masterGateByAddr.get(addr);
    if (!mg) return;

    if (addr === FLAP_DLP_ADDRESS && topic0 === FLAP_DLP_APPROVE_TOPIC0) {
      const dec = decodeFlapFactoryMultiplierEvent(log);
      if (!dec.enabled) {
        if (dec.factory) disarmTargetForFastLane(this.appDb, 'flap', dec.factory, nowIso);
        this.logger(`ℹ️ [FastLane] Flap DLP 停用工厂 (enabled=false), 静默跳过: ${dec.factory || 'unknown'} tx=${txHash}`);
        return;
      }
      const rawAddr = dec.factory || undefined;
      const armed = rawAddr
        ? armTargetForFastLane(this.appDb, {
            caseId: `auto:${mg.platform}:${rawAddr}`, platform: mg.platform, targetType: 'contract',
            addressOrSlug: rawAddr, labelZh: `${mg.gate.label} 新授权工厂`, actionUrl: mg.gate.actionUrl, quotaMax: 3, nowIso,
          })
        : null;
      const fAddr = armed ? rawAddr : undefined;
      this.emitSignal({
        kind: 'master_gate_priority', platform: mg.platform,
        label_zh: mg.gate.priorityTopicLabels?.[topic0] || `${mg.gate.label} 授权新工厂`,
        block_number: blkNum, tx_hash: txHash, contract_address: addr, topic0,
        ...(fAddr ? { auto_armed_address: fAddr } : {}),
        action_url: mg.gate.actionUrl, detected_at: nowIso, latency_ms: Date.now() - t0,
      }, emitted);
      return;
    }

    const isPriority = Boolean(mg.gate.priorityTopics?.some((p) => p.toLowerCase() === topic0));
    if (!isPriority && this.isSilencedTopic(topic0, mg.gate)) return;

    let autoArmedAddress: string | undefined;
    if (mg.gate.autoArmTopic0s?.some((t) => t.toLowerCase() === topic0)) {
      const factoryAddr = extractAddressFromLog(log);
      if (factoryAddr && armTargetForFastLane(this.appDb, {
        caseId: `auto:${mg.platform}:${factoryAddr}`, platform: mg.platform, targetType: 'contract',
        addressOrSlug: factoryAddr, labelZh: `${mg.gate.label} 新授权工厂`, actionUrl: mg.gate.actionUrl, quotaMax: 3, nowIso,
      })) {
        autoArmedAddress = factoryAddr;
      }
    }
    this.emitSignal({
      kind: isPriority ? 'master_gate_priority' : 'master_gate_unknown_topic',
      platform: mg.platform,
      label_zh: (isPriority ? mg.gate.priorityTopicLabels?.[topic0] : undefined) || (isPriority ? `${mg.gate.label} 触发新模板/新模块注册` : `${mg.gate.label} 出现未知链上事件`),
      block_number: blkNum, tx_hash: txHash, contract_address: addr, topic0,
      ...(autoArmedAddress ? { auto_armed_address: autoArmedAddress } : {}),
      action_url: mg.gate.actionUrl, detected_at: nowIso, latency_ms: Date.now() - t0,
    }, emitted);
  }

  async tickOnce(nowMs = Date.now()): Promise<FastLaneSignalEvent[]> {
    if (this.inFlight) {
      const heldMs = Date.now() - this.inFlightStartedAt;
      if (heldMs < this.watchdogMs) return [];
      this.stats.watchdog_resets += 1;
      this.logger(`⚠️ [FastLane] inFlight 看门狗触发 (${heldMs}ms >= ${this.watchdogMs}ms)，强制解锁恢复巡检`);
      this.inFlight = false;
    }
    this.inFlight = true;
    this.inFlightStartedAt = Date.now();
    const tickSeq = ++this.activeTickSeq;
    const t0 = Date.now();
    const emitted: FastLaneSignalEvent[] = [];

    try {
      const hexBlk = await this.rpcCall<string>(BSC_READ_RPCS, 'eth_blockNumber', [], false);
      const currentBlock = hexBlk ? parseInt(hexBlk, 16) : 0;
      if (!currentBlock) return emitted;
      if (this.lastBlock === 0) {
        this.lastBlock = currentBlock;
        this.stats.last_block = currentBlock;
        return emitted;
      }
      if (currentBlock <= this.lastBlock) return emitted;

      const fromBlock = Math.max(this.lastBlock + 1, currentBlock - 20);
      const armedTargets = listArmedContracts(this.appDb);
      this.stats.watched_armed_contracts = armedTargets.length;
      const armedByAddr = new Map<string, ArmedFastTarget>(armedTargets.map((a) => [a.address_or_slug.toLowerCase(), a]));
      const allAddresses = [...new Set([...this.masterGateByAddr.keys(), ...armedByAddr.keys()])];
      if (allAddresses.length === 0) {
        this.lastBlock = currentBlock;
        return emitted;
      }

      const chunks: string[][] = [];
      for (let i = 0; i < allAddresses.length; i += 8) chunks.push(allAddresses.slice(i, i + 8));
      const resChunks = await Promise.all(
        chunks.map((c) => this.rpcCall<RpcLogLike[]>(BSC_LOG_RPCS, 'eth_getLogs', [{ fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${currentBlock.toString(16)}`, address: c }], true))
      );
      if (resChunks.every((r) => r === null)) return emitted;
      const logs = resChunks.flatMap((r) => r || []);

      this.lastBlock = currentBlock;
      this.stats.last_block = currentBlock;
      const nowIso = new Date(nowMs).toISOString();
      for (const log of logs) {
        await this.processLog(log, logs, armedByAddr, currentBlock, nowIso, t0, emitted);
      }
    } finally {
      const elapsed = Date.now() - t0;
      this.stats.ticks += 1;
      this.stats.last_tick_ms = elapsed;
      this.totalMs += elapsed;
      this.stats.avg_tick_ms = Math.round(this.totalMs / this.stats.ticks);
      if (this.activeTickSeq === tickSeq) this.inFlight = false;
    }
    return emitted;
  }

  reloadArmedTargets(): ArmedFastTarget[] {
    const armedTargets = listArmedContracts(this.appDb);
    this.stats.watched_armed_contracts = armedTargets.length;
    return armedTargets;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    void this.tickOnce();
    this.timer = setInterval(() => { void this.tickOnce(); }, Math.max(500, this.intervalMs));
    this.timer.unref?.();
  }

  stop(): void {
    this.running = false;
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
  }
}
