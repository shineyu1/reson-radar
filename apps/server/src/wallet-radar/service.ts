/**
 * Track B: WalletRadarService — SWR Read Cache, Wallet Binding CRUD,
 * Idempotent Trade Signal Ingest, Public Discovery & Soft Archive.
 * Strictly NO DELETE / DROP statements.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { invalidateDbReadCache, withDbReadCache } from '../domain/read-cache.js';
import type { AuthContext } from '../middleware/auth-context.js';
import { aggregateActiveResonanceItems } from './aggregator.js';
import {
  lookupRenameRisk,
  sanitizeProjectSummaryForViewer,
  sanitizeResonanceItemForViewer,
} from './classifier.js';
import { runWalletOnchainSync } from './onchain-sync.js';
import { scanSmartAccountsForPublicWallets } from './resolver.js';
import { ensureWalletRadarTables } from './schema.js';
import type {
  IngestTradeSignalInput,
  ProjectWalletResonanceSummary,
  SmartAccountWallet,
  UpsertWalletInput,
  WalletDiscoveryResult,
  WalletOnchainSyncOptions,
  WalletOnchainSyncResult,
  WalletResonanceCounts,
  WalletResonanceFilter,
  WalletResonanceResponse,
  WalletSourceType,
} from './types.js';

const DEFAULT_WINDOW_HOURS = 48;
const FREE_MAX_SIGNALS = 10;

function normHandle(raw: string | undefined): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

export interface WalletRadarServiceOptions {
  intelDb: DatabaseSync;
  fetchFn?: typeof globalThis.fetch;
  nowFn?: () => number;
  env?: Record<string, string | undefined>;
}

export class WalletRadarService {
  private readonly intelDb: DatabaseSync;
  private readonly fetchFn: typeof globalThis.fetch;
  private readonly nowFn: () => number;
  private readonly env?: Record<string, string | undefined>;
  private onchainSyncInFlight: Promise<WalletOnchainSyncResult> | null = null;

  constructor(opts: WalletRadarServiceOptions) {
    this.intelDb = opts.intelDb;
    this.fetchFn = opts.fetchFn ?? globalThis.fetch;
    this.nowFn = opts.nowFn ?? (() => Date.now());
    this.env = opts.env;
    ensureWalletRadarTables(this.intelDb);
  }

  listWallets(filter: { handle?: string; chain?: string; includeArchived?: boolean } = {}): SmartAccountWallet[] {
    const where: string[] = [];
    const params: string[] = [];
    if (!filter.includeArchived) where.push(`status = 'active'`);
    if (filter.handle) {
      where.push(`LOWER(account_handle) = LOWER(?)`);
      params.push(normHandle(filter.handle));
    }
    if (filter.chain && filter.chain !== 'all') {
      where.push(`LOWER(chain) = LOWER(?)`);
      params.push(filter.chain.trim().toLowerCase());
    }
    const sql = `SELECT * FROM smart_account_wallets ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC LIMIT 300`;
    return this.intelDb.prepare(sql).all(...params) as unknown as SmartAccountWallet[];
  }

  upsertWallet(input: UpsertWalletInput): SmartAccountWallet {
    const handle = normHandle(input.account_handle);
    const chain = String(input.chain || 'evm').trim().toLowerCase();
    const addr = String(input.wallet_address || '').trim();
    if (!handle || !addr) {
      throw new Error('account_handle and wallet_address are required');
    }

    const nowIso = new Date(this.nowFn()).toISOString();
    const id = `sw_${crypto.randomBytes(8).toString('hex')}`;
    const sourceType: WalletSourceType = input.source_type ?? 'manual_owner';
    const confidence = Math.max(1, Math.min(100, Math.round(Number(input.confidence ?? 80))));

    this.intelDb
      .prepare(`
        INSERT INTO smart_account_wallets (
          id, account_handle, chain, wallet_address, label, source_type,
          confidence, evidence_url, status, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)
        ON CONFLICT(account_handle, chain, wallet_address) DO UPDATE SET
          label = CASE WHEN excluded.label != '' THEN excluded.label ELSE smart_account_wallets.label END,
          source_type = excluded.source_type,
          confidence = MAX(smart_account_wallets.confidence, excluded.confidence),
          evidence_url = CASE WHEN excluded.evidence_url != '' THEN excluded.evidence_url ELSE smart_account_wallets.evidence_url END,
          status = 'active',
          updated_at = excluded.updated_at
      `)
      .run(id, handle, chain, addr, String(input.label || '').trim(), sourceType, confidence, String(input.evidence_url || '').trim(), nowIso, nowIso);

    invalidateDbReadCache(this.intelDb, 'wallet-radar:');

    return this.intelDb
      .prepare(`SELECT * FROM smart_account_wallets WHERE account_handle = ? AND chain = ? AND wallet_address = ? LIMIT 1`)
      .get(handle, chain, addr) as unknown as SmartAccountWallet;
  }

  /** Soft archive only — strictly NO DELETE / DROP. */
  archiveWallet(id: string): { archived: boolean; id: string; status: 'archived' } | null {
    const cleanId = String(id || '').trim();
    if (!cleanId) return null;
    const nowIso = new Date(this.nowFn()).toISOString();
    const res = this.intelDb
      .prepare(`UPDATE smart_account_wallets SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(nowIso, cleanId);
    if (!res.changes) return null;
    invalidateDbReadCache(this.intelDb, 'wallet-radar:');
    return { archived: true, id: cleanId, status: 'archived' };
  }

  ingestTradeSignals(items: IngestTradeSignalInput[]): { inserted: number; deduped: number; insertedIds: string[] } {
    if (!items.length) return { inserted: 0, deduped: 0, insertedIds: [] };
    const nowIso = new Date(this.nowFn()).toISOString();

    const checkTxStmt = this.intelDb.prepare(`
      SELECT id FROM wallet_trade_signals
      WHERE LOWER(tx_hash) = LOWER(?) AND LOWER(wallet_address) = LOWER(?) AND LOWER(token_ca) = LOWER(?)
      LIMIT 1
    `);
    const insertStmt = this.intelDb.prepare(`
      INSERT INTO wallet_trade_signals (
        id, account_handle, wallet_address, chain, token_ca, token_symbol,
        project_handle, action, amount_usd, tx_hash, social_context, social_url,
        occurred_at, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?)
    `);

    let inserted = 0;
    let deduped = 0;
    const insertedIds: string[] = [];
    const seenKeys = new Set<string>();

    for (const item of items) {
      const handle = normHandle(item.account_handle);
      const addr = String(item.wallet_address || '').trim();
      const ca = String(item.token_ca || '').trim();
      const txHash = String(item.tx_hash || '').trim();
      if (!handle || !addr) continue;

      const dedupeKey = txHash ? `${txHash.toLowerCase()}|${addr.toLowerCase()}|${ca.toLowerCase()}` : '';
      if (dedupeKey) {
        if (seenKeys.has(dedupeKey) || (checkTxStmt.get(txHash, addr, ca) as { id?: string } | undefined)?.id) {
          deduped += 1;
          continue;
        }
        seenKeys.add(dedupeKey);
      }

      const id = `wts_${crypto.randomBytes(8).toString('hex')}`;
      const occurredAt =
        item.occurred_at && !Number.isNaN(Date.parse(item.occurred_at))
          ? new Date(item.occurred_at).toISOString()
          : nowIso;

      insertStmt.run(
        id,
        handle,
        addr,
        String(item.chain || 'evm').trim().toLowerCase(),
        ca,
        String(item.token_symbol || '').trim().toUpperCase().slice(0, 24),
        normHandle(item.project_handle),
        item.action,
        Math.max(0, Number(item.amount_usd || 0)),
        txHash,
        String(item.social_context || '').trim().slice(0, 280),
        String(item.social_url || '').trim(),
        occurredAt,
        nowIso
      );
      inserted += 1;
      insertedIds.push(id);
    }

    if (inserted > 0) invalidateDbReadCache(this.intelDb, 'wallet-radar:');
    return { inserted, deduped, insertedIds };
  }

  discoverPublicWalletsFromProfiles(): WalletDiscoveryResult {
    const { scannedAccounts, scannedHandles, candidates } = scanSmartAccountsForPublicWallets(this.intelDb);
    const validKeys = new Set<string>();
    let upserted = 0;
    for (const c of candidates) {
      validKeys.add(`${normHandle(c.account_handle)}|${c.chain.toLowerCase()}|${c.wallet_address.toLowerCase()}`);
      this.upsertWallet(c);
      upserted += 1;
    }

    // Soft-archive historical `bio_public` false positives that no longer match tightened rules (ZERO DELETE)
    let archivedFalsePositives = 0;
    if (scannedHandles.size > 0) {
      const nowIso = new Date(this.nowFn()).toISOString();
      const existingBio = this.intelDb
        .prepare(`SELECT id, account_handle, chain, wallet_address FROM smart_account_wallets WHERE source_type = 'bio_public' AND status = 'active'`)
        .all() as Array<{ id: string; account_handle: string; chain: string; wallet_address: string }>;
      const archiveStmt = this.intelDb.prepare(
        `UPDATE smart_account_wallets SET status = 'archived', updated_at = ? WHERE id = ?`
      );
      for (const row of existingBio) {
        const h = normHandle(row.account_handle);
        if (!scannedHandles.has(h)) continue;
        const key = `${h}|${String(row.chain || '').toLowerCase()}|${String(row.wallet_address || '').toLowerCase()}`;
        if (!validKeys.has(key)) {
          archiveStmt.run(nowIso, row.id);
          archivedFalsePositives += 1;
        }
      }
      if (archivedFalsePositives > 0) {
        invalidateDbReadCache(this.intelDb, 'wallet-radar:');
      }
    }

    return {
      scanned_accounts: scannedAccounts,
      candidates_found: candidates.length,
      upserted,
      archived_false_positives: archivedFalsePositives,
    };
  }

  async syncOnchainTrades(opts: WalletOnchainSyncOptions = {}): Promise<WalletOnchainSyncResult> {
    if (this.onchainSyncInFlight) {
      return {
        synced_at: new Date(this.nowFn()).toISOString(),
        scanned_wallets: 0,
        fetched_trades: 0,
        inserted: 0,
        skipped: 0,
        failed_wallets: 0,
        duration_ms: 0,
        skipped_reason: 'onchain_sync_already_in_progress',
      };
    }

    const run = runWalletOnchainSync(
      {
        intelDb: this.intelDb,
        fetchFn: this.fetchFn,
        nowFn: this.nowFn,
        env: this.env,
        listActiveWallets: () => this.listWallets(),
        ingestTradeSignals: (items) => this.ingestTradeSignals(items),
      },
      opts
    );
    this.onchainSyncInFlight = run;
    try {
      const res = await run;
      invalidateDbReadCache(this.intelDb, 'wallet-radar:');
      return res;
    } finally {
      this.onchainSyncInFlight = null;
    }
  }

  listResonanceSignals(
    filter: WalletResonanceFilter,
    auth: Pick<AuthContext, 'is_pro' | 'is_owner'>
  ): WalletResonanceResponse {
    const nowMs = this.nowFn();
    const isProOrOwner = Boolean(auth.is_pro || auth.is_owner);
    const windowHours = Math.max(1, Math.min(168, Number(filter.windowHours || DEFAULT_WINDOW_HOURS)));
    const requestedLimit = Math.max(1, Math.min(120, Number(filter.limit || 50)));
    const effectiveLimit = isProOrOwner ? requestedLimit : Math.min(FREE_MAX_SIGNALS, requestedLimit);

    const allItems = withDbReadCache(
      this.intelDb,
      `wallet-radar:signals:v1:${windowHours}`,
      10_000,
      nowMs,
      () => aggregateActiveResonanceItems(this.intelDb, this.listWallets(), nowMs, windowHours)
    );

    const counts: WalletResonanceCounts = {
      total: allItems.length,
      social_plus_buy: allItems.filter((i) => i.wallet_signal_state === 'social_plus_buy').length,
      shill_and_dump: allItems.filter((i) => i.wallet_signal_state === 'shill_and_dump').length,
      watching_only: allItems.filter((i) => i.wallet_signal_state === 'watching_only').length,
      rename_risk: allItems.filter((i) => i.rename_risk).length,
    };

    const qLower = String(filter.q || '').trim().toLowerCase();
    const chainLower = String(filter.chain || 'all').trim().toLowerCase();
    const filtered = allItems.filter((item) => {
      if (filter.state && filter.state !== 'all' && item.wallet_signal_state !== filter.state) return false;
      if (chainLower && chainLower !== 'all' && item.chain.toLowerCase() !== chainLower) return false;
      if (filter.onlyRisk && item.wallet_signal_state !== 'shill_and_dump' && !item.rename_risk) return false;
      if (qLower) {
        const hay = `${item.project_handle} ${item.token_symbol} ${item.token_ca} ${item.latest_social_context}`.toLowerCase();
        if (!hay.includes(qLower)) return false;
      }
      return true;
    });

    return {
      items: filtered.slice(0, effectiveLimit).map((i) => sanitizeResonanceItemForViewer(i, isProOrOwner)),
      counts,
      total_matched: filtered.length,
      is_pro: isProOrOwner,
      free_limit_applied: !isProOrOwner,
      server_time: new Date(nowMs).toISOString(),
    };
  }

  getProjectWalletResonance(
    handle: string,
    auth: Pick<AuthContext, 'is_pro' | 'is_owner'>
  ): ProjectWalletResonanceSummary {
    const clean = normHandle(handle);
    const nowMs = this.nowFn();
    const isProOrOwner = Boolean(auth.is_pro || auth.is_owner);

    const allItems = withDbReadCache(
      this.intelDb,
      `wallet-radar:signals:v1:${DEFAULT_WINDOW_HOURS}`,
      10_000,
      nowMs,
      () => aggregateActiveResonanceItems(this.intelDb, this.listWallets(), nowMs, DEFAULT_WINDOW_HOURS)
    );

    const match = allItems.find((i) => normHandle(i.project_handle) === clean);
    if (match) {
      return sanitizeProjectSummaryForViewer(
        {
          project_handle: clean,
          wallet_signal_state: match.wallet_signal_state,
          social_signal_count: match.social_signal_count,
          buy_usd: match.buy_usd,
          sell_usd: match.sell_usd,
          net_flow_usd: match.net_flow_usd,
          involved_wallet_count: match.involved_wallet_count,
          involved_wallets: match.involved_wallets,
          involved_handles: match.involved_handles,
          public_labels: match.public_labels,
          rename_risk: match.rename_risk,
          rename_evidence: match.rename_evidence,
          latest_social_context: match.latest_social_context,
          latest_social_url: match.latest_social_url,
          occurred_at: match.occurred_at,
          is_pro: isProOrOwner,
        },
        isProOrOwner
      );
    }

    const rename = lookupRenameRisk(this.intelDb, clean);
    return {
      project_handle: clean,
      wallet_signal_state: 'none',
      social_signal_count: 0,
      buy_usd: 0,
      sell_usd: 0,
      net_flow_usd: 0,
      involved_wallet_count: 0,
      involved_wallets: [],
      public_labels: [],
      rename_risk: rename.rename_risk,
      rename_evidence: rename.rename_evidence,
      latest_social_context: '',
      latest_social_url: '',
      occurred_at: '',
      is_pro: isProOrOwner,
    };
  }
}
