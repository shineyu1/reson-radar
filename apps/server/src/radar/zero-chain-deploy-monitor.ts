/**
 * Zero Chain (LayerZero Chain ID 33002) Whitelisted Contract Deployment Monitor.
 * - Zero Chain currently restricts contract deployments to approved partners and uses a pruned RPC (~256 blocks).
 * - Scans new blocks every 10s via batch `eth_getBlockByNumber(hex, true)` for `tx.to === null` deployments.
 * - Verifies `receipt.status === '0x1'` before inspecting bytecode/ERC-20 metadata and pushing Feishu alerts.
 * - Strictly append-only SQLite state (ZERO SQL DELETE).
 */

import type { DatabaseSync } from 'node:sqlite';
import {
  buildFeishuInteractiveCard,
  isFeishuEnabledEnv,
  sanitizeWebhookError,
  sendFeishuWebhook,
  type FeishuCardPayload,
} from '../delivery/feishu-webhook.js';
import { resolveOwnerFeishuTarget, type OwnerFeishuTarget } from '../delivery/owner-feishu-target.js';
import { readChannelConfig } from '../delivery/channel-secrets.js';
import {
  inspectZeroDeployedContract,
  ZERO_CHAIN_DEFAULT_RPC,
  zeroRpcBatch,
  type ZeroContractProfile,
} from './zero-chain-deploy-inspect.js';

const STATE_KEY = 'zero_mainnet_33002';
const PRUNED_MAX_LOOKBACK_BLOCKS = 220;
const ZERO_ADDR = '0x0000000000000000000000000000000000000000';

/** Ops-only kill switch (NOT a user tracking alert); default ON, set ZERO_CHAIN_DEPLOY_ALERT_ENABLED=0 to stop Feishu alerts. */
export function isZeroChainDeployAlertEnabled(env: Record<string, string | undefined>): boolean {
  const raw = String(env.ZERO_CHAIN_DEPLOY_ALERT_ENABLED ?? '').trim().toLowerCase();
  return !raw || !['0', 'false', 'off', 'no'].includes(raw);
}

export interface ZeroChainDeployRecord {
  tx_hash: string;
  block_number: number;
  deployer: string;
  contract_address: string;
  byte_size: number;
  token_name: string;
  token_symbol: string;
  category_zh: string;
  functions: string[];
  ascii_clues: string[];
}

export interface ZeroChainWatchSummary {
  ok: boolean;
  head_block: number;
  scanned_from: number;
  scanned_to: number;
  scanned_blocks: number;
  candidate_txs: number;
  succeeded_deploys: number;
  feishu_sent: number;
  pruned_skipped: number;
  baselines_initialized?: boolean;
  error?: string;
}

interface RawBlockTx {
  hash?: string;
  from?: string;
  to?: string | null;
}

interface RawBlockResult {
  number?: string;
  transactions?: RawBlockTx[];
}

interface RawTxReceipt {
  status?: string;
  contractAddress?: string | null;
}

const initDbs = new WeakSet<DatabaseSync>();

export function ensureZeroChainDeployTables(appDb: DatabaseSync): void {
  if (initDbs.has(appDb)) return;
  appDb.exec(`
    CREATE TABLE IF NOT EXISTS zero_chain_monitor_state (
      state_key TEXT PRIMARY KEY,
      last_block INTEGER NOT NULL DEFAULT 0,
      total_scanned_blocks INTEGER NOT NULL DEFAULT 0,
      total_deploys_found INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS zero_chain_deployments (
      tx_hash TEXT PRIMARY KEY,
      block_number INTEGER NOT NULL,
      deployer TEXT NOT NULL,
      contract_address TEXT NOT NULL,
      byte_size INTEGER NOT NULL DEFAULT 0,
      token_name TEXT NOT NULL DEFAULT '',
      token_symbol TEXT NOT NULL DEFAULT '',
      category_zh TEXT NOT NULL DEFAULT '',
      functions_json TEXT NOT NULL DEFAULT '[]',
      ascii_clues_json TEXT NOT NULL DEFAULT '[]',
      feishu_status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_zero_deploys_block ON zero_chain_deployments(block_number DESC);
  `);
  initDbs.add(appDb);
}

export function resolveAllOwnerFeishuTargets(
  appDb: DatabaseSync | null | undefined,
  env: Record<string, string | undefined> = process.env,
): OwnerFeishuTarget[] {
  const byUrl = new Map<string, OwnerFeishuTarget>();
  const primary = resolveOwnerFeishuTarget(appDb, env);
  if (primary?.webhookUrl) {
    byUrl.set(primary.webhookUrl.trim(), primary);
  }
  if (appDb) {
    try {
      const rows = appDb
        .prepare(
          `SELECT c.config_json
           FROM user_delivery_channels c
           INNER JOIN users u ON u.id = c.user_id
           WHERE u.role = 'owner' AND c.channel_type = 'feishu_webhook' AND c.enabled = 1
           ORDER BY c.updated_at DESC`,
        )
        .all() as Array<{ config_json?: string }>;
      for (const row of rows) {
        const cfg = readChannelConfig(row.config_json, env);
        const webhookUrl = String(cfg.webhook_url || '').trim();
        if (!webhookUrl || byUrl.has(webhookUrl)) continue;
        byUrl.set(webhookUrl, {
          webhookUrl,
          secret: String(cfg.secret || '').trim(),
          source: 'owner_channel',
        });
      }
    } catch {
      // ignore if user_delivery_channels table does not exist in standalone DBs
    }
  }
  return [...byUrl.values()];
}

export function buildZeroDeployFeishuCard(deploy: ZeroContractProfile & {
  tx_hash: string;
  block_number: number;
  deployer: string;
}): FeishuCardPayload {
  const tokenLabel = deploy.tokenSymbol || deploy.tokenName
    ? `${deploy.tokenName || deploy.tokenSymbol}${deploy.tokenSymbol ? ` ($${deploy.tokenSymbol})` : ''}`
    : '';
  const titleSuffix = tokenLabel || deploy.categoryZh;
  const featureSummary = deploy.functions.length > 0
    ? deploy.functions.slice(0, 5).join(', ')
    : deploy.asciiClues.length > 0
      ? deploy.asciiClues.slice(0, 6).join(', ')
      : '暂未匹配公开 4-byte 签名（可能是全新私有逻辑）';

  return buildFeishuInteractiveCard({
    title: `🚨 Zero 主网新合约部署 · ${titleSuffix}`,
    headerTemplate: 'red',
    summary: 'LayerZero Zero 主网（Chain ID 33002）当前仅对官方认证合作方开放部署权限，刚捕获一笔成功上链的新智能合约部署！',
    fields: [
      { label: '区块高度', value: `#${deploy.block_number}` },
      { label: '合约类型', value: deploy.categoryZh },
      { label: '字节码大小', value: `${deploy.byteSize} B` },
      ...(tokenLabel ? [{ label: '代币信息', value: tokenLabel }] : []),
      { label: '部署者地址', value: `\`${deploy.deployer}\``, is_short: false },
      { label: '新合约地址', value: `\`${deploy.contractAddress}\``, is_short: false },
      { label: '函数 / 字节码特征', value: featureSummary, is_short: false },
    ],
    actionUrl: `https://layerzeroscan.com/tx/${deploy.tx_hash}`,
    actionText: 'LayerZero Scan 查交易',
    footerNote: 'Reson Zero 主网认证合约部署监控',
  });
}

function isContractCreateTx(tx: RawBlockTx): boolean {
  if (!tx.hash) return false;
  if (tx.to === null || tx.to === undefined) return true;
  const norm = String(tx.to).trim().toLowerCase();
  return norm === '' || norm === '0x' || norm === ZERO_ADDR;
}

export async function runZeroChainDeployWatchOnce(opts: {
  appDb: DatabaseSync;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  rpcUrl?: string;
  skipOpenChain?: boolean;
  maxBlocksPerRun?: number;
}): Promise<ZeroChainWatchSummary> {
  const { appDb } = opts;
  const env = opts.env ?? process.env;
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const nowMs = (opts.nowFn ?? Date.now)();
  const nowIso = new Date(nowMs).toISOString();
  const rpcUrl = String(opts.rpcUrl || env.ZERO_CHAIN_RPC_URL || ZERO_CHAIN_DEFAULT_RPC).trim();
  const maxBlocks = Math.max(1, Math.min(50, opts.maxBlocksPerRun ?? 45));

  ensureZeroChainDeployTables(appDb);

  const headRes = await zeroRpcBatch<string>(rpcUrl, [{ id: 1, method: 'eth_blockNumber', params: [] }], fetchFn, 6000);
  const headHex = headRes[0]?.result;
  const headBlock = headHex ? parseInt(headHex, 16) : 0;
  if (!headBlock || !Number.isFinite(headBlock)) {
    return {
      ok: false,
      head_block: 0,
      scanned_from: 0,
      scanned_to: 0,
      scanned_blocks: 0,
      candidate_txs: 0,
      succeeded_deploys: 0,
      feishu_sent: 0,
      pruned_skipped: 0,
      error: 'zero_rpc_block_number_failed',
    };
  }

  const prev = appDb
    .prepare(`SELECT last_block, total_scanned_blocks, total_deploys_found FROM zero_chain_monitor_state WHERE state_key = ? LIMIT 1`)
    .get(STATE_KEY) as { last_block?: number; total_scanned_blocks?: number; total_deploys_found?: number } | undefined;

  const prevLast = Number(prev?.last_block || 0);
  if (prevLast === 0) {
    appDb.prepare(`
      INSERT INTO zero_chain_monitor_state (state_key, last_block, total_scanned_blocks, total_deploys_found, updated_at)
      VALUES (?, ?, 0, 0, ?)
      ON CONFLICT(state_key) DO UPDATE SET last_block = excluded.last_block, updated_at = excluded.updated_at
    `).run(STATE_KEY, headBlock, nowIso);
    return {
      ok: true,
      head_block: headBlock,
      scanned_from: headBlock,
      scanned_to: headBlock,
      scanned_blocks: 0,
      candidate_txs: 0,
      succeeded_deploys: 0,
      feishu_sent: 0,
      pruned_skipped: 0,
      baselines_initialized: true,
    };
  }

  if (headBlock <= prevLast) {
    return {
      ok: true,
      head_block: headBlock,
      scanned_from: prevLast,
      scanned_to: prevLast,
      scanned_blocks: 0,
      candidate_txs: 0,
      succeeded_deploys: 0,
      feishu_sent: 0,
      pruned_skipped: 0,
    };
  }

  const safeMin = Math.max(1, headBlock - PRUNED_MAX_LOOKBACK_BLOCKS);
  const prunedSkipped = prevLast + 1 < safeMin ? safeMin - (prevLast + 1) : 0;
  const fromBlock = Math.max(prevLast + 1, safeMin);
  const toBlock = Math.min(headBlock, fromBlock + maxBlocks - 1);

  const blockCalls = [];
  for (let b = fromBlock; b <= toBlock; b += 1) {
    blockCalls.push({ id: b, method: 'eth_getBlockByNumber', params: [`0x${b.toString(16)}`, true] });
  }
  const blockRes = await zeroRpcBatch<RawBlockResult>(rpcUrl, blockCalls, fetchFn, 10_000);
  const validBlocks = blockRes.filter((item) => item.result && Array.isArray(item.result.transactions));
  if (validBlocks.length === 0) {
    return {
      ok: false,
      head_block: headBlock,
      scanned_from: fromBlock,
      scanned_to: toBlock,
      scanned_blocks: 0,
      candidate_txs: 0,
      succeeded_deploys: 0,
      feishu_sent: 0,
      pruned_skipped: prunedSkipped,
      error: 'zero_rpc_batch_blocks_failed',
    };
  }

  let candidateTxs = 0;
  let succeededDeploys = 0;
  let feishuSent = 0;
  const deployAlertEnabled = isZeroChainDeployAlertEnabled(env);
  const feishuEnabled = isFeishuEnabledEnv(env) && deployAlertEnabled;
  const targets = feishuEnabled ? resolveAllOwnerFeishuTargets(appDb, env) : [];

  for (const item of validBlocks) {
    const blkNum = item.result?.number ? parseInt(item.result.number, 16) : item.id;
    for (const tx of item.result?.transactions || []) {
      if (!isContractCreateTx(tx)) continue;
      candidateTxs += 1;
      const txHash = String(tx.hash || '').toLowerCase();
      const exists = appDb
        .prepare(`SELECT 1 AS ok FROM zero_chain_deployments WHERE tx_hash = ? LIMIT 1`)
        .get(txHash) as { ok?: number } | undefined;
      if (exists?.ok) continue;

      const recRes = await zeroRpcBatch<RawTxReceipt>(
        rpcUrl,
        [{ id: 1, method: 'eth_getTransactionReceipt', params: [txHash] }],
        fetchFn,
        6000,
      );
      const receipt = recRes[0]?.result;
      if (!receipt || String(receipt.status || '').toLowerCase() !== '0x1' || !receipt.contractAddress) {
        continue;
      }

      const contractAddr = receipt.contractAddress.toLowerCase();
      const deployer = String(tx.from || '').toLowerCase();
      const profile = await inspectZeroDeployedContract({
        rpcUrl,
        contractAddress: contractAddr,
        fetchFn,
        skipOpenChain: opts.skipOpenChain,
      });

      succeededDeploys += 1;
      let statusLabel = !deployAlertEnabled ? 'alert_disabled' : targets.length === 0 || !feishuEnabled ? 'no_target' : 'failed';

      if (feishuEnabled && targets.length > 0) {
        const card = buildZeroDeployFeishuCard({ ...profile, tx_hash: txHash, block_number: blkNum, deployer });
        let anySent = false;
        for (const t of targets) {
          const res = await sendFeishuWebhook({
            webhookUrl: t.webhookUrl,
            secret: t.secret,
            card,
            fetchFn,
            nowMs,
            env,
            timeoutMs: 10_000,
          });
          if (res.ok && (res.sent || res.dryRun)) {
            anySent = true;
            if (res.sent) feishuSent += 1;
          } else if (res.error) {
            console.warn(`[zero-chain-deploy] Feishu push failed: ${sanitizeWebhookError(res.error)}`);
          }
        }
        statusLabel = anySent ? 'sent' : 'failed';
      }

      appDb.prepare(`
        INSERT INTO zero_chain_deployments
        (tx_hash, block_number, deployer, contract_address, byte_size, token_name, token_symbol, category_zh, functions_json, ascii_clues_json, feishu_status, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(tx_hash) DO NOTHING
      `).run(
        txHash,
        blkNum,
        deployer,
        contractAddr,
        profile.byteSize,
        profile.tokenName,
        profile.tokenSymbol,
        profile.categoryZh,
        JSON.stringify(profile.functions),
        JSON.stringify(profile.asciiClues),
        statusLabel,
        nowIso,
      );
    }
  }

  const maxScannedBlock = Math.max(...validBlocks.map((b) => (b.result?.number ? parseInt(b.result.number, 16) : b.id)));
  const scannedCount = validBlocks.length;
  appDb.prepare(`
    INSERT INTO zero_chain_monitor_state (state_key, last_block, total_scanned_blocks, total_deploys_found, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(state_key) DO UPDATE SET
      last_block = MAX(zero_chain_monitor_state.last_block, excluded.last_block),
      total_scanned_blocks = zero_chain_monitor_state.total_scanned_blocks + excluded.total_scanned_blocks,
      total_deploys_found = zero_chain_monitor_state.total_deploys_found + excluded.total_deploys_found,
      updated_at = excluded.updated_at
  `).run(STATE_KEY, maxScannedBlock, scannedCount, succeededDeploys, nowIso);

  return {
    ok: true,
    head_block: headBlock,
    scanned_from: fromBlock,
    scanned_to: maxScannedBlock,
    scanned_blocks: scannedCount,
    candidate_txs: candidateTxs,
    succeeded_deploys: succeededDeploys,
    feishu_sent: feishuSent,
    pruned_skipped: prunedSkipped,
  };
}
