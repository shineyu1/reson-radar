/**
 * Track B: Wallet Radar API Routes (`/api/v1/wallet-radar/*`).
 * - GET  /api/v1/wallet-radar/signals             (public, Free 10-item cap & strict L3/address masking)
 * - GET  /api/v1/wallet-radar/project/:handle     (public, returns `wallet_signal_state` for Discover & Track C)
 * - GET  /api/v1/wallet-radar/wallets             (admin)
 * - POST /api/v1/wallet-radar/wallets             (admin)
 * - POST /api/v1/wallet-radar/wallets/:id/archive (admin, soft archive only)
 * - POST /api/v1/wallet-radar/signals/ingest      (admin)
 * - POST /api/v1/wallet-radar/discover            (admin)
 */

import type { DatabaseSync } from 'node:sqlite';
import { HttpError, readJsonBody } from '../middleware/envelope.js';
import type { RouteContext, RouteDef } from '../types.js';
import { WalletRadarService } from './service.js';
import type {
  IngestTradeSignalInput,
  UpsertWalletInput,
  WalletResonanceState,
} from './types.js';

const VALID_STATES = new Set<string>(['all', 'watching_only', 'social_plus_buy', 'shill_and_dump']);
const serviceByDb = new WeakMap<DatabaseSync, WalletRadarService>();

function getWalletRadarService(ctx: RouteContext): WalletRadarService {
  let svc = serviceByDb.get(ctx.deps.intelDb);
  if (!svc) {
    svc = new WalletRadarService({
      intelDb: ctx.deps.intelDb,
      fetchFn: ctx.deps.fetchFn,
      nowFn: ctx.deps.nowFn,
      env: ctx.deps.env,
    });
    serviceByDb.set(ctx.deps.intelDb, svc);
  }
  return svc;
}

export const walletRadarRoutes: RouteDef[] = [
  {
    method: 'GET',
    pattern: '/api/v1/wallet-radar/signals',
    access: 'public',
    handler: (ctx) => {
      const svc = getWalletRadarService(ctx);
      const rawState = String(ctx.url.searchParams.get('state') || 'all').trim();
      const chain = String(ctx.url.searchParams.get('chain') || 'all').trim();
      const q = String(ctx.url.searchParams.get('q') || '').trim();
      const onlyRisk =
        ctx.url.searchParams.get('only_risk') === '1' ||
        ctx.url.searchParams.get('only_risk') === 'true';
      const limit = Number(ctx.url.searchParams.get('limit') || 50);

      const state = (VALID_STATES.has(rawState) ? rawState : 'all') as WalletResonanceState | 'all';
      return {
        data: svc.listResonanceSignals({ state, chain, q, onlyRisk, limit }, ctx.auth),
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/wallet-radar/project/:handle',
    access: 'public',
    handler: (ctx) => {
      const svc = getWalletRadarService(ctx);
      const handle = String(ctx.params.handle || '').trim();
      if (!handle) throw new HttpError(400, 'INVALID_HANDLE', 'Project handle is required');
      return {
        data: svc.getProjectWalletResonance(handle, ctx.auth),
      };
    },
  },
  {
    method: 'GET',
    pattern: '/api/v1/wallet-radar/wallets',
    access: 'admin',
    handler: (ctx) => {
      const svc = getWalletRadarService(ctx);
      const handle = String(ctx.url.searchParams.get('handle') || '').trim() || undefined;
      const chain = String(ctx.url.searchParams.get('chain') || '').trim() || undefined;
      const includeArchived = ctx.url.searchParams.get('include_archived') === '1';
      return {
        data: { items: svc.listWallets({ handle, chain, includeArchived }) },
      };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/wallet-radar/wallets',
    access: 'admin',
    handler: async (ctx) => {
      const svc = getWalletRadarService(ctx);
      const body = await readJsonBody<
        UpsertWalletInput | { items?: UpsertWalletInput[] } | UpsertWalletInput[]
      >(ctx.req);

      const batch = Array.isArray(body)
        ? body
        : Array.isArray((body as { items?: UpsertWalletInput[] })?.items)
          ? (body as { items: UpsertWalletInput[] }).items
          : null;

      if (batch) {
        const saved = batch
          .filter((item) => item?.account_handle && item?.wallet_address)
          .slice(0, 200)
          .map((item) => svc.upsertWallet(item));
        return { data: { items: saved, count: saved.length } };
      }

      const single = body as UpsertWalletInput;
      if (!single?.account_handle || !single?.wallet_address) {
        throw new HttpError(400, 'INVALID_WALLET', 'account_handle and wallet_address are required');
      }
      const saved = svc.upsertWallet(single);
      return { data: { wallet: saved } };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/wallet-radar/wallets/:id/archive',
    access: 'admin',
    handler: (ctx) => {
      const svc = getWalletRadarService(ctx);
      const id = String(ctx.params.id || '').trim();
      const res = svc.archiveWallet(id);
      if (!res) throw new HttpError(404, 'WALLET_NOT_FOUND', 'Wallet binding not found');
      return { data: res };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/wallet-radar/signals/ingest',
    access: 'admin',
    handler: async (ctx) => {
      const svc = getWalletRadarService(ctx);
      const body = await readJsonBody<{ items?: IngestTradeSignalInput[] } | IngestTradeSignalInput[]>(ctx.req);
      const items = Array.isArray(body) ? body : Array.isArray(body?.items) ? body.items : [];
      return { data: svc.ingestTradeSignals(items) };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/wallet-radar/discover',
    access: 'admin',
    handler: (ctx) => {
      const svc = getWalletRadarService(ctx);
      return { data: svc.discoverPublicWalletsFromProfiles() };
    },
  },
  {
    method: 'POST',
    pattern: '/api/v1/wallet-radar/sync-onchain',
    access: 'admin',
    handler: async (ctx) => {
      const svc = getWalletRadarService(ctx);
      const body = await readJsonBody<{ limit_wallets?: number; lookback_hours?: number }>(ctx.req);
      const result = await svc.syncOnchainTrades({
        limitWallets: body?.limit_wallets,
        lookbackHours: body?.lookback_hours,
      });
      return { data: result };
    },
  },
];
