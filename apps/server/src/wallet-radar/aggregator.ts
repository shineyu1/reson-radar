/**
 * Track B: Dual-Track Resonance Aggregator (`aggregator.ts`).
 * Combines active `wallet_trade_signals` and `endorsement_edges` within a rolling time window
 * into classified `DualTrackResonanceItem[]` with rename-risk overlay.
 */

import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import {
  classifyPublicTierLabel,
  classifyWalletResonance,
  lookupRenameRisk,
} from './classifier.js';
import type {
  DualTrackResonanceItem,
  DualTrackWalletRef,
  SmartAccountWallet,
  WalletTradeAction,
} from './types.js';

function hasTable(db: DatabaseSync, tableName: string): boolean {
  try {
    const row = db
      .prepare(`SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ? LIMIT 1`)
      .get(tableName) as { ok?: number } | undefined;
    return Boolean(row?.ok);
  } catch {
    return false;
  }
}

function normHandle(raw: string | undefined): string {
  return String(raw || '').trim().replace(/^@+/, '').toLowerCase();
}

interface GroupAcc {
  key: string;
  project_handle: string;
  token_ca: string;
  token_symbol: string;
  chain: string;
  socialHandles: Set<string>;
  buyUsd: number;
  sellUsd: number;
  hasBuy: boolean;
  hasSell: boolean;
  hasRemoveLp: boolean;
  walletsByAddr: Map<string, DualTrackWalletRef>;
  handles: Set<string>;
  labels: Set<string>;
  latestSocialContext: string;
  latestSocialUrl: string;
  occurredAt: string;
}

export function aggregateActiveResonanceItems(
  intelDb: DatabaseSync,
  activeWallets: SmartAccountWallet[],
  nowMs: number,
  windowHours: number
): DualTrackResonanceItem[] {
  const cutoffIso = new Date(nowMs - windowHours * 3600_000).toISOString();

  const walletByHandle = new Map<string, SmartAccountWallet[]>();
  const walletMetaByAddr = new Map<string, SmartAccountWallet>();
  for (const w of activeWallets) {
    const h = normHandle(w.account_handle);
    const list = walletByHandle.get(h) ?? [];
    list.push(w);
    walletByHandle.set(h, list);
    walletMetaByAddr.set(w.wallet_address.toLowerCase(), w);
  }

  const accountMeta = new Map<string, { entity_type: string; role: string; tier: string }>();
  if (hasTable(intelDb, 'smart_accounts')) {
    try {
      const rows = intelDb
        .prepare(`SELECT handle, COALESCE(entity_type,'') AS entity_type, COALESCE(role,'') AS role, COALESCE(tier,'A') AS tier FROM smart_accounts`)
        .all() as Array<{ handle: string; entity_type: string; role: string; tier: string }>;
      for (const r of rows) accountMeta.set(normHandle(r.handle), r);
    } catch { /* ignore */ }
  }

  const groups = new Map<string, GroupAcc>();
  const getGroup = (key: string, init: Partial<GroupAcc>): GroupAcc => {
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        project_handle: init.project_handle || '',
        token_ca: init.token_ca || '',
        token_symbol: init.token_symbol || '',
        chain: init.chain || 'evm',
        socialHandles: new Set(),
        buyUsd: 0,
        sellUsd: 0,
        hasBuy: false,
        hasSell: false,
        hasRemoveLp: false,
        walletsByAddr: new Map(),
        handles: new Set(),
        labels: new Set(),
        latestSocialContext: '',
        latestSocialUrl: '',
        occurredAt: init.occurredAt || cutoffIso,
      };
      groups.set(key, g);
    }
    return g;
  };

  // 1) Active wallet_trade_signals within window
  const trades = intelDb
    .prepare(`
      SELECT * FROM wallet_trade_signals
      WHERE status = 'active' AND occurred_at >= ?
      ORDER BY occurred_at DESC
      LIMIT 500
    `)
    .all(cutoffIso) as Array<{
      account_handle: string;
      wallet_address: string;
      chain: string;
      token_ca: string;
      token_symbol: string;
      project_handle: string;
      action: WalletTradeAction;
      amount_usd: number;
      social_context: string;
      social_url: string;
      occurred_at: string;
    }>;

  for (const tr of trades) {
    const handle = normHandle(tr.account_handle);
    const proj = normHandle(tr.project_handle);
    const ca = String(tr.token_ca || '').trim();
    const key = proj ? `p:${proj}` : ca ? `ca:${ca.toLowerCase()}` : `sym:${tr.token_symbol.toLowerCase()}`;
    const g = getGroup(key, {
      project_handle: proj,
      token_ca: ca,
      token_symbol: tr.token_symbol,
      chain: tr.chain,
      occurredAt: tr.occurred_at,
    });
    if (!g.token_ca && ca) g.token_ca = ca;
    if (!g.token_symbol && tr.token_symbol) g.token_symbol = tr.token_symbol;
    if (tr.occurred_at > g.occurredAt) g.occurredAt = tr.occurred_at;
    if (tr.social_context) {
      g.socialHandles.add(handle);
      if (!g.latestSocialContext) {
        g.latestSocialContext = tr.social_context;
        g.latestSocialUrl = tr.social_url || '';
      }
    }

    const amt = Math.max(0, Number(tr.amount_usd || 0));
    const isBuy = tr.action === 'buy' || tr.action === 'add_lp';
    const isSell = tr.action === 'sell' || tr.action === 'remove_lp';
    if (isBuy) { g.hasBuy = true; g.buyUsd += amt; }
    if (isSell) { g.hasSell = true; g.sellUsd += amt; }
    if (tr.action === 'remove_lp') g.hasRemoveLp = true;

    g.handles.add(handle);
    const meta = accountMeta.get(handle);
    g.labels.add(meta ? classifyPublicTierLabel(meta.entity_type, meta.role, meta.tier) : '公开绑定聪明钱');

    const addrKey = tr.wallet_address.toLowerCase();
    const boundMeta = walletMetaByAddr.get(addrKey);
    const ref = g.walletsByAddr.get(addrKey) ?? {
      chain: tr.chain,
      wallet_address: tr.wallet_address,
      label: boundMeta?.label || '公开绑定钱包',
      source_type: boundMeta?.source_type ?? 'manual_owner',
      buy_usd: 0,
      sell_usd: 0,
    };
    if (isBuy) ref.buy_usd += amt;
    if (isSell) ref.sell_usd += amt;
    g.walletsByAddr.set(addrKey, ref);
  }

  // 2) Overlay endorsement_edges social follows for accounts with bound wallets
  // Uses primary windowHours (48h); falls back to 7d (168h) when 48h has 0 matches so bound wallets stay informative.
  if (hasTable(intelDb, 'endorsement_edges') && walletByHandle.size > 0) {
    try {
      const loadBoundEdges = (sinceIso: string) => {
        const rawEdges = intelDb
          .prepare(`SELECT entity_handle, target_handle, last_seen_at FROM endorsement_edges WHERE last_seen_at >= ? ORDER BY last_seen_at DESC LIMIT 1200`)
          .all(sinceIso) as Array<{ entity_handle: string; target_handle: string; last_seen_at: string }>;
        return rawEdges.filter((e) => walletByHandle.has(normHandle(e.entity_handle)));
      };

      let boundEdges = loadBoundEdges(cutoffIso);
      if (boundEdges.length === 0 && windowHours < 168) {
        const fallbackIso = new Date(nowMs - 168 * 3600_000).toISOString();
        boundEdges = loadBoundEdges(fallbackIso).slice(0, 60);
      }

      for (const e of boundEdges) {
        const eh = normHandle(e.entity_handle);
        const th = normHandle(e.target_handle);
        const boundWallets = walletByHandle.get(eh);
        if (!boundWallets?.length || !th) continue;
        const g = getGroup(`p:${th}`, {
          project_handle: th,
          token_symbol: th.toUpperCase().slice(0, 12),
          chain: boundWallets[0]!.chain,
          occurredAt: e.last_seen_at,
        });
        g.socialHandles.add(eh);
        g.handles.add(eh);
        const meta = accountMeta.get(eh);
        if (meta) g.labels.add(classifyPublicTierLabel(meta.entity_type, meta.role, meta.tier));
        if (!g.latestSocialContext) g.latestSocialContext = `聪明钱近期关注 @${th}`;
        if (e.last_seen_at > g.occurredAt) g.occurredAt = e.last_seen_at;
      }
    } catch { /* ignore if minimal table lacks last_seen_at */ }
  }

  const items: DualTrackResonanceItem[] = [];
  for (const g of groups.values()) {
    const state = classifyWalletResonance({
      hasSocialSignal: g.socialHandles.size > 0,
      buyUsd: g.buyUsd,
      sellUsd: g.sellUsd,
      hasBuyAction: g.hasBuy,
      hasSellAction: g.hasSell,
      hasRemoveLp: g.hasRemoveLp,
    });
    if (state === 'none') continue;
    const rename = lookupRenameRisk(intelDb, g.project_handle);
    items.push({
      id: `dtr_${crypto.createHash('sha1').update(g.key).digest('hex').slice(0, 12)}`,
      project_handle: g.project_handle,
      token_ca: g.token_ca,
      token_symbol: g.token_symbol || g.project_handle.toUpperCase().slice(0, 12),
      chain: g.chain,
      wallet_signal_state: state,
      social_signal_count: g.socialHandles.size,
      buy_usd: Math.round(g.buyUsd),
      sell_usd: Math.round(g.sellUsd),
      net_flow_usd: Math.round(g.buyUsd - g.sellUsd),
      involved_wallet_count: Math.max(g.walletsByAddr.size, g.handles.size),
      involved_wallets: Array.from(g.walletsByAddr.values()).slice(0, 8),
      involved_handles: Array.from(g.handles).slice(0, 12),
      public_labels: Array.from(g.labels).slice(0, 4),
      rename_risk: rename.rename_risk,
      rename_evidence: rename.rename_evidence,
      latest_social_context: g.latestSocialContext,
      latest_social_url: g.latestSocialUrl,
      occurred_at: g.occurredAt,
    });
  }

  const rank = (s: string) => (s === 'shill_and_dump' ? 0 : s === 'social_plus_buy' ? 1 : 2);
  items.sort((a, b) => rank(a.wallet_signal_state) - rank(b.wallet_signal_state) || b.occurred_at.localeCompare(a.occurred_at));
  return items;
}
