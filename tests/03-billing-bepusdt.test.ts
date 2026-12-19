import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { openDualDatabases } from '@reson/db';
import {
  BEPUSDT_CONFIG,
  PLAN_CODES,
} from '@reson/core';
import {
  DEFAULT_BEPUSDT_STATUS_PATH,
  SUPPORTED_TRADE_RAILS,
  buildBepusdtStatusUrl,
  createBepusdtClient,
  normalizeTradeType,
  resetBepusdtMockLedger,
  signBepusdtParams,
  verifyBepusdtSignature,
} from '../apps/server/src/billing/bepusdt-client.js';
import {
  MAX_ACTIVE_PENDING_ORDERS_PER_USER,
  createBillingOrder,
  fulfillBillingOrderOnce,
  getOrderStatus,
  getPricingCatalog,
  handleBepusdtWebhook,
  mockPayBillingOrder,
  reconcilePendingOrdersOnce,
  writeBillingAudit,
} from '../apps/server/src/billing/orders-service.js';
import type { UserRow } from '../apps/server/src/middleware/auth-context.js';

function seedUser(appDb: ReturnType<typeof openDualDatabases>['appDb'], id: string, email: string): UserRow {
  const now = '2026-11-26T12:00:00.000Z';
  appDb
    .prepare(
      `INSERT INTO users (id, email, display_name, role, plan_code, plan_expires_at, preferred_lang, created_at, last_login_at, updated_at)
       VALUES (?, ?, ?, 'member', 'free', '', 'zh', ?, ?, ?)`,
    )
    .run(id, email, id, now, now, now);
  return appDb.prepare('SELECT * FROM users WHERE id = ?').get(id) as unknown as UserRow;
}

test('03-1: Real v03413/BEpusdt protocol contract: mandatory fiat=USD, /pay/check-status/{trade_id}, 5 chains incl. usdt.bep20 + usdt.bsc alias', async () => {
  const catalog = getPricingCatalog({});
  assert.equal(catalog.currency, 'USD');
  assert.equal(catalog.auto_renew, false);
  const railTypes = catalog.rails.map((r) => r.trade_type);
  for (const required of ['usdt.bep20', 'usdt.trc20', 'usdc.arbitrum', 'usdc.base', 'usdc.solana']) {
    assert.ok(railTypes.includes(required), `Pricing catalog must expose rail ${required}`);
    assert.ok(SUPPORTED_TRADE_RAILS[required], `SUPPORTED_TRADE_RAILS must include ${required}`);
  }
  assert.equal(BEPUSDT_CONFIG.fiat, 'USD');
  assert.equal(PLAN_CODES.includes('pro_personal'), true);

  // Alias normalization: legacy usdt.bsc -> usdt.bep20
  assert.equal(normalizeTradeType('usdt.bsc'), 'usdt.bep20');
  assert.equal(normalizeTradeType('BEP20.USDT'), 'usdt.bep20');
  assert.equal(DEFAULT_BEPUSDT_STATUS_PATH, '/pay/check-status/{trade_id}');
  assert.equal(
    buildBepusdtStatusUrl('https://pay.example.com/', 'trade_123'),
    'https://pay.example.com/pay/check-status/trade_123',
  );

  // Stand up real local HTTP server mimicking real v03413/BEpusdt wire contract
  const apiToken = 'bepusdt-test-secret-token-xyz';
  let capturedCreateBody: Record<string, unknown> | null = null;
  let capturedStatusPath = '';
  let statusCodeToReturn = 1;

  const mockGateway = http.createServer((req, res) => {
    if (req.method === 'POST' && req.url === '/api/v1/order/create-transaction') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        capturedCreateBody = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
        const sigValid = verifyBepusdtSignature(capturedCreateBody, apiToken);
        if (!sigValid) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ status_code: 400, message: 'invalid signature' }));
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            status_code: 200,
            message: 'success',
            data: {
              trade_id: 'bep_real_99001',
              order_id: capturedCreateBody.order_id,
              amount: capturedCreateBody.amount,
              actual_amount: '29.0137',
              token: '0x55d398326f99059fF775485246999027B3197955',
              expiration_time: Math.floor(Date.now() / 1000) + 1800,
              payment_url: 'https://pay.example.com/pay/checkout-counter/bep_real_99001',
            },
          }),
        );
      });
      return;
    }

    if (req.method === 'GET' && req.url?.startsWith('/pay/check-status/')) {
      capturedStatusPath = req.url;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          trade_id: 'bep_real_99001',
          status: statusCodeToReturn,
          actual_amount: '29.0137',
          block_transaction_id: statusCodeToReturn === 2 ? '0xtx_confirmed_real_1' : '',
          return_url: 'https://app.example.com/?billing=done',
        }),
      );
      return;
    }

    res.writeHead(404);
    res.end('Not Found');
  });

  await new Promise<void>((resolve) => mockGateway.listen(0, '127.0.0.1', resolve));
  try {
    const addr = mockGateway.address();
    assert.ok(addr && typeof addr === 'object');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // Production env must FORBID BEPUSDT_MOCK_MODE=1
    assert.throws(
      () => createBepusdtClient({ baseUrl, apiToken, mockMode: true, nodeEnv: 'production' }),
      /INVALID_PRODUCTION_CONFIG|forbidden/i,
    );

    const client = createBepusdtClient({ baseUrl, apiToken, mockMode: false, nodeEnv: 'production' });
    const tx = await client.createTransaction({
      orderId: 'ord_wire_001',
      amount: 29,
      tradeType: 'usdt.bsc', // legacy alias must normalize to usdt.bep20 before signing & sending!
    });

    assert.ok(capturedCreateBody, 'create-transaction must be called');
    assert.equal(capturedCreateBody!.fiat, 'USD', 'MUST explicitly transmit fiat="USD" to prevent CNY 14% undercharge!');
    assert.equal(capturedCreateBody!.trade_type, 'usdt.bep20', 'MUST normalize usdt.bsc -> usdt.bep20 on wire!');
    assert.equal(
      capturedCreateBody!.signature,
      signBepusdtParams(capturedCreateBody!, apiToken),
      'MD5 signature must cover fiat="USD" and normalized trade_type',
    );
    assert.equal(tx.trade_id, 'bep_real_99001');
    assert.equal(tx.fiat, 'USD');
    assert.equal(tx.trade_type, 'usdt.bep20');

    // Status query MUST hit GET /pay/check-status/{trade_id}
    const pendingRes = await client.queryTransaction({ tradeId: 'bep_real_99001', orderId: 'ord_wire_001' });
    assert.equal(capturedStatusPath, '/pay/check-status/bep_real_99001');
    assert.equal(pendingRes.pending, true);
    assert.equal(pendingRes.paid, false);

    statusCodeToReturn = 2;
    const paidRes = await client.queryTransaction({ tradeId: 'bep_real_99001', orderId: 'ord_wire_001' });
    assert.equal(paidRes.paid, true);
    assert.equal(paidRes.status_label, 'paid');
    assert.equal(paidRes.block_transaction_id, '0xtx_confirmed_real_1');

    statusCodeToReturn = 3;
    const expRes = await client.queryTransaction({ tradeId: 'bep_real_99001', orderId: 'ord_wire_001' });
    assert.equal(expRes.expired, true);
    assert.equal(expRes.status_label, 'expired');
  } finally {
    await new Promise<void>((resolve) => mockGateway.close(() => resolve()));
  }
});

test('03-2: Single-user concurrency lock prevents TOCTOU race and enforces max 2 active pending orders + idempotent reuse', async () => {
  resetBepusdtMockLedger();
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const user = seedUser(dual.appDb, 'user_race_1', 'race@example.com');
    const nowMs = Date.parse('2026-11-26T15:00:00.000Z');
    let gatewayCreateCalls = 0;

    // Async delayed mock client to expose any missing per-user lock under concurrent bursts
    const slowClient = createBepusdtClient({ mockMode: true, nodeEnv: 'test' });
    const wrappedClient = {
      ...slowClient,
      async createTransaction(args: Parameters<typeof slowClient.createTransaction>[0]) {
        gatewayCreateCalls += 1;
        await new Promise((r) => setTimeout(r, 25));
        return slowClient.createTransaction(args);
      },
    };

    // 1. Fire 5 simultaneous identical requests (same user + plan + rail) -> single-user lock must create ONCE and reuse 4 times!
    const identicalBurst = await Promise.all(
      Array.from({ length: 5 }, () =>
        createBillingOrder(
          dual.appDb,
          user,
          { target_plan_code: 'pro_personal', trade_type: 'usdt.bep20' },
          { client: wrappedClient, nowMs },
        ),
      ),
    );
    const uniqueIds = new Set(identicalBurst.map((o) => o.order_id));
    assert.equal(uniqueIds.size, 1, 'Concurrent identical order creation must coalesce to 1 order');
    assert.equal(gatewayCreateCalls, 1, 'Gateway must only be called once for concurrent identical requests');
    assert.equal(identicalBurst.filter((o) => o.reused).length, 4);

    // 2. Fire 4 simultaneous requests on DIFFERENT rails -> max 2 total active pending orders (1 already exists + 1 new = 2, remaining 3 MUST fail 429)
    const diffRails = ['usdt.trc20', 'usdc.arbitrum', 'usdc.base', 'usdc.solana'];
    const diffResults = await Promise.allSettled(
      diffRails.map((rail) =>
        createBillingOrder(
          dual.appDb,
          user,
          { target_plan_code: 'pro_personal', trade_type: rail },
          { client: wrappedClient, nowMs },
        ),
      ),
    );
    const fulfilled = diffResults.filter((r) => r.status === 'fulfilled');
    const rejected = diffResults.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];

    assert.equal(fulfilled.length, 1, 'Only 1 additional pending order allowed to reach cap of 2');
    assert.equal(rejected.length, 3, 'Orders beyond cap of 2 must be rejected');
    for (const rej of rejected) {
      assert.equal(rej.reason.status, 429);
      assert.equal(rej.reason.code, 'TOO_MANY_PENDING_ORDERS');
    }

    const dbCount = (
      dual.appDb
        .prepare("SELECT COUNT(*) AS c FROM billing_orders WHERE user_id = ? AND status = 'pending_order'")
        .get(user.id) as { c: number }
    ).c;
    assert.equal(dbCount, MAX_ACTIVE_PENDING_ORDERS_PER_USER);
  } finally {
    dual.close();
  }
});

test('03-3: Billing webhook verification, atomic single-fulfill idempotency, active poll & 15s reconciler, and NON-SWALLOWED billing audit logs', async () => {
  resetBepusdtMockLedger();
  const dual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
  try {
    const user = seedUser(dual.appDb, 'user_pay_1', 'buyer@example.com');
    const nowMs = Date.parse('2026-11-26T16:00:00.000Z');
    const apiToken = 'webhook-secret-token-007';
    const client = createBepusdtClient({ mockMode: true, apiToken, nodeEnv: 'test' });

    const ord = await createBillingOrder(
      dual.appDb,
      user,
      { target_plan_code: 'pro_personal', trade_type: 'usdt.bep20' },
      { client, nowMs },
    );

    // Audit log must record billing_order_created
    const createdAudits = dual.appDb
      .prepare("SELECT * FROM billing_audit_logs WHERE order_id = ? AND event_type = 'billing_order_created'")
      .all(ord.order_id);
    assert.equal(createdAudits.length, 1, 'billing_order_created must be written to billing_audit_logs');

    // Webhook with empty secret -> 503 + audit row
    assert.throws(
      () => handleBepusdtWebhook(dual.appDb, { order_id: ord.order_id }, { apiToken: '', nowMs }),
      (err: { status?: number; code?: string }) =>
        err.status === 503 && err.code === 'WEBHOOK_SECRET_NOT_CONFIGURED',
    );

    // Webhook with bad signature -> 403 + audit row
    assert.throws(
      () =>
        handleBepusdtWebhook(
          dual.appDb,
          { order_id: ord.order_id, trade_id: ord.provider_trade_id, status: 2, signature: '0'.repeat(32) },
          { apiToken, nowMs },
        ),
      (err: { status?: number; code?: string }) =>
        err.status === 403 && err.code === 'INVALID_WEBHOOK_SIGNATURE',
    );

    // Webhook with amount mismatch -> 400
    const badAmtPayload: Record<string, unknown> = {
      order_id: ord.order_id,
      trade_id: ord.provider_trade_id,
      actual_amount: '1.0000',
      status: 2,
      block_transaction_id: '0xbadamt',
    };
    badAmtPayload.signature = signBepusdtParams(badAmtPayload, apiToken);
    assert.throws(
      () => handleBepusdtWebhook(dual.appDb, badAmtPayload, { apiToken, nowMs }),
      (err: { status?: number; code?: string }) => err.status === 400 && err.code === 'AMOUNT_MISMATCH',
    );

    // Valid signed webhook fulfills order ONCE; duplicate replay is idempotent (does not double-add 30 days!)
    const validPayload: Record<string, unknown> = {
      order_id: ord.order_id,
      trade_id: ord.provider_trade_id,
      actual_amount: ord.pay_amount,
      status: 2,
      block_transaction_id: '0xreal_tx_hash_abc',
    };
    validPayload.signature = signBepusdtParams(validPayload, apiToken);

    const first = handleBepusdtWebhook(dual.appDb, validPayload, { apiToken, nowMs });
    assert.equal(first.ok, true);
    assert.equal(first.result.fulfilled, true);

    const userAfterFirst = dual.appDb.prepare('SELECT plan_code, plan_expires_at FROM users WHERE id = ?').get(user.id) as {
      plan_code: string;
      plan_expires_at: string;
    };
    assert.equal(userAfterFirst.plan_code, 'pro_personal');

    const replay = handleBepusdtWebhook(dual.appDb, validPayload, { apiToken, nowMs: nowMs + 5000 });
    assert.equal(replay.result.fulfilled, false);
    assert.equal((replay.result as { already_fulfilled?: boolean }).already_fulfilled, true);

    const userAfterReplay = dual.appDb.prepare('SELECT plan_expires_at FROM users WHERE id = ?').get(user.id) as {
      plan_expires_at: string;
    };
    assert.equal(
      userAfterReplay.plan_expires_at,
      userAfterFirst.plan_expires_at,
      'Duplicate webhook replay must NEVER extend subscription twice',
    );

    // Check mock-pay forbidden in production
    assert.throws(
      () => mockPayBillingOrder(dual.appDb, user, ord.order_id, { nodeEnv: 'production', nowMs }),
      (err: { status?: number; code?: string }) => err.status === 403 && err.code === 'MOCK_PAY_FORBIDDEN',
    );

    // Test 15s reconciler + getOrderStatus active poll on a 2nd order
    const ord2 = await createBillingOrder(
      dual.appDb,
      user,
      { target_plan_code: 'pro_curator', trade_type: 'usdc.base' },
      { client, nowMs },
    );
    const statusPending = await getOrderStatus(dual.appDb, user, ord2.order_id, { client, nowMs });
    assert.equal(statusPending.order.status, 'pending_order');

    // Expire ord2 via reconciler after TTL
    const rec = await reconcilePendingOrdersOnce(dual.appDb, { client, nowMs: nowMs + 31 * 60 * 1000 });
    assert.equal(rec.expired, 1);

    // Non-swallowed billing audit log test: if billing_audit_logs table is corrupted/missing, writeBillingAudit MUST THROW (zero silent catch!)
    const brokenDual = openDualDatabases({ appDbPath: ':memory:', intelDbPath: ':memory:' });
    try {
      brokenDual.appDb.exec('DROP TABLE billing_audit_logs');
      assert.throws(
        () =>
          writeBillingAudit(brokenDual.appDb, {
            orderId: 'ord_broken',
            userId: 'u1',
            eventType: 'test',
          }),
        /no such table: billing_audit_logs/i,
        'writeBillingAudit MUST propagate DB errors instead of swallowing them in empty catch {}',
      );
      // And fulfillBillingOrderOnce must roll back cleanly if audit write fails
      const u2 = seedUser(brokenDual.appDb, 'u_broken', 'b@example.com');
      const nowIso = new Date(nowMs).toISOString();
      brokenDual.appDb
        .prepare(
          `INSERT INTO billing_orders (order_id, user_id, target_plan_code, duration_days, fiat, trade_type, chain, asset, list_price_usd, pay_amount, receive_address, status, created_at, expires_at, updated_at)
           VALUES ('ord_tx_rollback', ?, 'pro_personal', 30, 'USD', 'usdt.bep20', 'bsc', 'USDT', 29, '29.01', '0xabc', 'pending_order', ?, ?, ?)`,
        )
        .run(u2.id, nowIso, new Date(nowMs + 1800_000).toISOString(), nowIso);
      assert.throws(() => fulfillBillingOrderOnce(brokenDual.appDb, 'ord_tx_rollback', { nowMs }));
      const rolledBack = brokenDual.appDb
        .prepare("SELECT status FROM billing_orders WHERE order_id = 'ord_tx_rollback'")
        .get() as { status: string };
      assert.equal(rolledBack.status, 'pending_order', 'Order update must roll back if audit log write fails');
    } finally {
      brokenDual.close();
    }
  } finally {
    dual.close();
  }
});
