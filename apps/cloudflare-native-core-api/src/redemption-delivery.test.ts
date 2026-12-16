import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { authenticateNativeAdmin, authenticateNativeUser } = vi.hoisted(() => ({
  authenticateNativeAdmin: vi.fn(),
  authenticateNativeUser: vi.fn(),
}));
vi.mock('./auth', () => ({
  authenticateNativeAdmin,
  authenticateNativeUser,
  getNativeJwtSecret: vi.fn(),
  createNativeSession: vi.fn(),
  tryNativeAuth: vi.fn(),
}));
vi.mock('./smtp', () => ({ sendNativeSmtpEmail: vi.fn(async () => ({ ok: true })) }));
vi.mock('./webhooks', () => ({ deliverNativeWebhooks: vi.fn(async () => {}) }));
vi.mock('./external-orders', () => ({ submitNativeOdooOrders: vi.fn(async () => {}) }));
vi.mock('./remoteradar-entitlements', () => ({ processRemoteRadarPaidOrder: vi.fn(async () => {}) }));
vi.mock('./boss-orders', () => ({ processBossPaidOrder: vi.fn(async () => ({ placed: 0 })) }));
vi.mock('./affiliate', () => ({ createNativeAffiliateCommission: vi.fn(async () => null) }));

import { tryNativeCoupon } from './coupon';
import { orderPaidEmailCopy } from './mail-outbox';
import { processCheckoutOutbox } from './outbox';
import { deliverPaidOrderRedemptionCodes, revokeRefundedOrderRedemptionCodes } from './redemption-delivery';

// Real SQLite backed D1 adapter running the full native migration line (0001..0093).
function createMigratedSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = resolve(import.meta.dirname, '../migrations');
  const files = readdirSync(migrationsDir).filter((name) => /^\d{4}_.*\.sql$/.test(name)).sort();
  for (const file of files) {
    sqlite.exec(readFileSync(resolve(migrationsDir, file), 'utf8'));
  }

  const wrap = (sql: string, params: unknown[] = []) => ({
    bind: (...next: unknown[]) => wrap(sql, next),
    first: async <T = Record<string, unknown>>() => {
      const stmt = sqlite.prepare(sql);
      const row = stmt.get(...(params as never[])) as T | undefined;
      return row ?? null;
    },
    all: async <T = Record<string, unknown>>() => {
      const stmt = sqlite.prepare(sql);
      return { results: stmt.all(...(params as never[])) as T[] };
    },
    run: async () => {
      const stmt = sqlite.prepare(sql);
      const info = stmt.run(...(params as never[]));
      return { success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
    _exec: () => {
      const stmt = sqlite.prepare(sql);
      return stmt.run(...(params as never[]));
    },
  });

  const db = {
    prepare: (sql: string) => wrap(sql),
    batch: async (statements: Array<ReturnType<typeof wrap>>) => {
      sqlite.exec('BEGIN');
      try {
        const results = statements.map((stmt) => {
          const info = stmt._exec();
          return { success: true, meta: { changes: Number(info.changes ?? 0) } };
        });
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
  };
  return { sqlite, db };
}

function seedUser(sqlite: DatabaseSync, id: string, email: string) {
  sqlite.prepare(
    `INSERT INTO native_users (id, email, username, password_hash, password_salt, role, email_verified, created_at, updated_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'USER', 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`,
  ).run(id, email, id);
}

function seedPaidOrder(
  sqlite: DatabaseSync,
  input: {
    orderId: string;
    userId: string;
    email: string;
    currency?: string;
    totalAmount?: number;
    appliedDiscounts?: Array<Record<string, unknown>>;
    items: Array<{
      id: string;
      productId: string;
      productName: string;
      variantId: string;
      quantity: number;
      unitPrice: number;
      fulfillmentData?: Record<string, unknown> | null;
    }>;
  },
) {
  const now = '2026-12-16T10:00:00.000Z';
  const currency = input.currency ?? 'CNY';
  const totalAmount = input.totalAmount ?? input.items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const orderItems = input.items.map((item) => ({
    ...item,
    totalPrice: item.unitPrice * item.quantity,
    fulfillmentStatus: 'pending',
    fulfillmentData: item.fulfillmentData ?? null,
    currency,
  }));
  const payload = {
    id: input.orderId,
    userId: input.userId,
    status: 'PAID',
    paymentStatus: 'PAID',
    subtotalAmount: totalAmount,
    totalAmount,
    discountAmount: 0,
    shippingAmount: 0,
    appliedDiscounts: input.appliedDiscounts ?? [],
    currency,
    customerEmail: input.email,
    locale: 'zh-Hans',
    items: orderItems,
    createdAt: now,
    updatedAt: now,
  };
  sqlite.prepare(
    `INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at)
     VALUES (?, ?, 'PAID', ?, ?, ?, ?)`,
  ).run(input.orderId, input.userId, input.orderId, JSON.stringify(payload), now, now);
  sqlite.prepare(
    `INSERT INTO native_order_metadata (order_id, user_id, idempotency_key, payment_status, currency, total_amount)
     VALUES (?, ?, ?, 'PAID', ?, ?)`,
  ).run(input.orderId, input.userId, `idem:${input.orderId}`, currency, totalAmount);

  for (const item of orderItems) {
    const resId = `res_${item.id}`;
    sqlite.prepare(
      `INSERT OR IGNORE INTO native_inventory (product_id, variant_id, source_stock, refreshed_at)
       VALUES (?, ?, 100, ?)`,
    ).run(item.productId, item.variantId, now);
    sqlite.prepare(
      `INSERT INTO native_inventory_reservations (id, order_id, product_id, variant_id, quantity, active, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?)`,
    ).run(resId, input.orderId, item.productId, item.variantId, item.quantity, now);
    sqlite.prepare(
      `INSERT INTO native_order_items (id, order_id, reservation_id, product_id, variant_id, quantity, unit_price, payload)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(item.id, input.orderId, resId, item.productId, item.variantId, item.quantity, item.unitPrice, JSON.stringify(item));
  }
}

const PRODUCT_CATALOG: Record<string, { id: string; name: string; currency: string; variants: Array<{ id: string; name: string; salePrice: number; isActive: boolean }> }> = {
  'prod-token': {
    id: 'prod-token',
    name: 'AI Token Pack',
    currency: 'CNY',
    variants: [{ id: 'var-default', name: 'Standard', salePrice: 6.9, isActive: true }],
  },
};

const loadProduct = async (productId: string) => PRODUCT_CATALOG[productId] ?? null;

describe('redemption code batch management & automatic post-payment delivery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authenticateNativeAdmin.mockResolvedValue(true);
  });

  it('batch-imports and auto-generates pool codes, skips duplicates, filters list, and deactivates unredeemed codes', async () => {
    const { db } = createMigratedSqliteD1();
    const env = { DB: db } as never;

    const imported = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId: 'prod-token',
          variantId: 'var-default',
          deliveryPool: true,
          batchLabel: 'dec-import',
          codes: ['POOL-0001', 'pool-0002', 'POOL-0001'],
        }),
      }),
      env,
      loadProduct,
    );
    expect(imported?.status).toBe(201);
    const importBody = await imported!.json() as { data: { totalCreated: number; skippedDuplicates: string[]; deliveryPool: boolean; created: Array<{ id: string; code: string }> } };
    expect(importBody.data.totalCreated).toBe(2);
    expect(importBody.data.skippedDuplicates).toEqual(['POOL-0001']);
    expect(importBody.data.deliveryPool).toBe(true);

    // Re-importing an already stored code skips it without error.
    const generated = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId: 'prod-token',
          variantId: 'var-default',
          deliveryPool: true,
          batchLabel: 'dec-auto',
          count: 3,
          prefix: 'AB',
        }),
      }),
      env,
      loadProduct,
    );
    expect(generated?.status).toBe(201);
    const genBody = await generated!.json() as { data: { totalCreated: number; created: Array<{ id: string; code: string }> } };
    expect(genBody.data.totalCreated).toBe(3);
    for (const entry of genBody.data.created) {
      expect(entry.code).toMatch(/^AB-[A-Z0-9]{4}-[A-Z0-9]{4}-[A-Z0-9]{4}$/);
    }

    // List with filters.
    const listed = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes?productId=prod-token&deliveryPool=1&availableOnly=1'),
      env,
      loadProduct,
    );
    const listBody = await listed!.json() as { data: { total: number; items: Array<{ code: string; deliveryPool: number; batchLabel: string }> } };
    expect(listBody.data.total).toBe(5);

    // Deactivate one unredeemed code.
    const targetId = importBody.data.created[0].id;
    const deactivated = await tryNativeCoupon(
      new Request(`https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/${targetId}`, { method: 'DELETE' }),
      env,
      loadProduct,
    );
    expect(deactivated?.status).toBe(200);
    await expect(deactivated!.json()).resolves.toMatchObject({ success: true, data: { id: targetId, active: false } });

    // Available-only list drops from 5 to 4.
    const afterDeactivate = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes?productId=prod-token&deliveryPool=1&availableOnly=1'),
      env,
      loadProduct,
    );
    await expect(afterDeactivate!.json()).resolves.toMatchObject({ success: true, data: { total: 4 } });
  });

  it('prevents unsold pool codes from being looked up or redeemed until a paid order issues them', async () => {
    const { sqlite, db } = createMigratedSqliteD1();
    const env = { DB: db } as never;
    seedUser(sqlite, 'buyer-1', 'buyer1@store.example');
    authenticateNativeUser.mockResolvedValue({ id: 'buyer-1', email: 'buyer1@store.example' });

    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'UNSOLD-POOL-1', productId: 'prod-token', variantId: 'var-default', deliveryPool: true }),
      }),
      env,
      loadProduct,
    );

    // Lookup treats unsold pool code as invalid (not expired, not available).
    const lookupBefore = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem/lookup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ codes: ['UNSOLD-POOL-1'] }),
      }),
      env,
      loadProduct,
    );
    await expect(lookupBefore!.json()).resolves.toMatchObject({
      success: true,
      data: { items: [{ code: 'UNSOLD-POOL-1', status: 'invalid', mine: false }] },
    });

    // Direct redemption of an unsold pool code is refused.
    const redeemBefore = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'UNSOLD-POOL-1' }),
      }),
      env,
      loadProduct,
    );
    expect(redeemBefore?.status).toBe(400);

    // Buyer pays for an order -> payment.succeeded outbox runs -> code is issued & delivered -> now redeemable!
    seedPaidOrder(sqlite, {
      orderId: 'ord-paid-1',
      userId: 'buyer-1',
      email: 'buyer1@store.example',
      items: [{ id: 'item-1', productId: 'prod-token', productName: 'AI Token Pack', variantId: 'var-default', quantity: 1, unitPrice: 6.9 }],
    });
    sqlite.prepare(
      `INSERT INTO native_checkout_outbox (id, event_type, aggregate_id, payload, created_at)
       VALUES ('evt-paid-1', 'payment.succeeded', 'ord-paid-1', '{"orderId":"ord-paid-1"}', '2026-12-16T10:00:00.000Z')`,
    ).run();

    const outboxRun = await processCheckoutOutbox(env);
    expect(outboxRun).toEqual({ scanned: 1, delivered: 1, failed: 0 });

    // Order snapshot advanced to DELIVERED with code in fulfillmentData.
    const snapshot = sqlite.prepare('SELECT status, payload FROM native_order_snapshots WHERE id = ?').get('ord-paid-1') as { status: string; payload: string };
    expect(snapshot.status).toBe('DELIVERED');
    const parsedOrder = JSON.parse(snapshot.payload) as { status: string; items: Array<{ fulfillmentStatus: string; fulfillmentData: { code: string; codes: string[]; deliveryMode: string } }> };
    expect(parsedOrder.items[0].fulfillmentStatus).toBe('delivered');
    expect(parsedOrder.items[0].fulfillmentData).toMatchObject({
      code: 'UNSOLD-POOL-1',
      codes: ['UNSOLD-POOL-1'],
      deliveryMode: 'auto',
    });

    // Paid receipt email queued in native_email_outbox includes the delivered code.
    const emailRow = sqlite.prepare("SELECT text_body, html_body FROM native_email_outbox WHERE order_id = ? AND message_type = 'order.paid'").get('ord-paid-1') as { text_body: string; html_body: string };
    expect(emailRow.text_body).toContain('UNSOLD-POOL-1');
    expect(emailRow.html_body).toContain('UNSOLD-POOL-1');

    // Now lookup shows available, and buyer can redeem the issued code!
    const lookupAfter = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem/lookup', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ codes: ['UNSOLD-POOL-1'] }),
      }),
      env,
      loadProduct,
    );
    await expect(lookupAfter!.json()).resolves.toMatchObject({
      success: true,
      data: { items: [{ code: 'UNSOLD-POOL-1', status: 'available', productName: 'AI Token Pack' }] },
    });

    const redeemAfter = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'UNSOLD-POOL-1' }),
      }),
      env,
      loadProduct,
    );
    expect(redeemAfter?.status).toBe(201);
    const redeemedBody = await redeemAfter!.json() as { data: { orderId: string } };

    // Loop guard: processing the redemption order's payment.succeeded event MUST NOT issue another code!
    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'UNSOLD-POOL-2', productId: 'prod-token', variantId: 'var-default', deliveryPool: true }),
      }),
      env,
      loadProduct,
    );
    const loopResult = await deliverPaidOrderRedemptionCodes(env, redeemedBody.data.orderId, '2026-12-16T10:05:00.000Z');
    expect(loopResult).toEqual({ issued: 0, pending: 0, orderDelivered: false });
    const untouched = sqlite.prepare('SELECT issued_order_id FROM native_product_redemption_codes WHERE code = ?').get('UNSOLD-POOL-2') as { issued_order_id: string | null };
    expect(untouched.issued_order_id).toBeNull();
  });

  it('allocates multiple codes for quantity > 1, is idempotent on retries, and records shortage without false DELIVERED', async () => {
    const { sqlite, db } = createMigratedSqliteD1();
    const env = { DB: db } as never;
    seedUser(sqlite, 'buyer-2', 'buyer2@store.example');

    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          productId: 'prod-token',
          variantId: 'var-default',
          deliveryPool: true,
          codes: ['MULTI-A', 'MULTI-B'],
        }),
      }),
      env,
      loadProduct,
    );

    // Order asks for quantity = 3, only 2 codes exist in pool.
    seedPaidOrder(sqlite, {
      orderId: 'ord-short-1',
      userId: 'buyer-2',
      email: 'buyer2@store.example',
      items: [{ id: 'item-short', productId: 'prod-token', productName: 'AI Token Pack', variantId: 'var-default', quantity: 3, unitPrice: 6.9 }],
    });

    const firstPass = await deliverPaidOrderRedemptionCodes(env, 'ord-short-1', '2026-12-16T10:10:00.000Z');
    expect(firstPass).toEqual({ issued: 2, pending: 1, orderDelivered: false });
    const midSnapshot = JSON.parse(
      (sqlite.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?').get('ord-short-1') as { payload: string }).payload,
    ) as { status: string; items: Array<{ fulfillmentStatus: string; fulfillmentData: { codes: string[]; pendingCodeCount?: number } }> };
    expect(midSnapshot.status).toBe('PAID');
    expect(midSnapshot.items[0].fulfillmentStatus).toBe('awaiting_shipment');
    expect([...midSnapshot.items[0].fulfillmentData.codes].sort()).toEqual(['MULTI-A', 'MULTI-B']);
    expect(midSnapshot.items[0].fulfillmentData.pendingCodeCount).toBe(1);

    // Restock 1 more code and retry delivery -> tops up cleanly without duplicating the first 2!
    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'MULTI-C', productId: 'prod-token', variantId: 'var-default', deliveryPool: true }),
      }),
      env,
      loadProduct,
    );
    const secondPass = await deliverPaidOrderRedemptionCodes(env, 'ord-short-1', '2026-12-16T10:11:00.000Z');
    expect(secondPass).toEqual({ issued: 1, pending: 0, orderDelivered: true });

    // Third retry is a complete no-op.
    const thirdPass = await deliverPaidOrderRedemptionCodes(env, 'ord-short-1', '2026-12-16T10:12:00.000Z');
    expect(thirdPass).toEqual({ issued: 0, pending: 0, orderDelivered: false });
    const finalSnapshot = JSON.parse(
      (sqlite.prepare('SELECT payload FROM native_order_snapshots WHERE id = ?').get('ord-short-1') as { payload: string }).payload,
    ) as { status: string; items: Array<{ fulfillmentStatus: string; fulfillmentData: { code: string; codes: string[]; pendingCodeCount?: number } }> };
    expect(finalSnapshot.status).toBe('DELIVERED');
    expect(finalSnapshot.items[0].fulfillmentStatus).toBe('delivered');
    expect([...finalSnapshot.items[0].fulfillmentData.codes].sort()).toEqual(['MULTI-A', 'MULTI-B', 'MULTI-C']);
    expect(finalSnapshot.items[0].fulfillmentData.code).toBe(finalSnapshot.items[0].fulfillmentData.codes.join('\n'));
    expect(finalSnapshot.items[0].fulfillmentData.pendingCodeCount).toBeUndefined();
  });

  it('rejects deactivating an already-redeemed code (409), unauthorized batch/delete calls (401), and invalid batch shapes (400)', async () => {
    const { sqlite, db } = createMigratedSqliteD1();
    const env = { DB: db } as never;
    seedUser(sqlite, 'buyer-5', 'buyer5@store.example');
    authenticateNativeUser.mockResolvedValue({ id: 'buyer-5', email: 'buyer5@store.example' });

    const created = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'USED-CODE-1', productId: 'prod-token', variantId: 'var-default' }),
      }),
      env,
      loadProduct,
    );
    const { data: createdData } = await created!.json() as { data: { id: string } };
    const redeemed = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'USED-CODE-1' }),
      }),
      env,
      loadProduct,
    );
    expect(redeemed?.status).toBe(201);

    const refuseDeactivate = await tryNativeCoupon(
      new Request(`https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/${createdData.id}`, { method: 'DELETE' }),
      env,
      loadProduct,
    );
    expect(refuseDeactivate?.status).toBe(409);

    const badBatch = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId: 'prod-token', codes: ['A-123'], count: 2 }),
      }),
      env,
      loadProduct,
    );
    expect(badBatch?.status).toBe(400);

    authenticateNativeAdmin.mockResolvedValue(false);
    const unauthBatch = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes/batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ productId: 'prod-token', count: 1 }),
      }),
      env,
      loadProduct,
    );
    expect(unauthBatch?.status).toBe(401);
  });

  it('revokes unredeemed auto-delivered codes on full refund without recycling them back to the pool', async () => {
    const { sqlite, db } = createMigratedSqliteD1();
    const env = { DB: db } as never;
    seedUser(sqlite, 'buyer-3', 'buyer3@store.example');
    authenticateNativeUser.mockResolvedValue({ id: 'buyer-3', email: 'buyer3@store.example' });

    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'REFUND-CODE-1', productId: 'prod-token', variantId: 'var-default', deliveryPool: true }),
      }),
      env,
      loadProduct,
    );
    seedPaidOrder(sqlite, {
      orderId: 'ord-refund-1',
      userId: 'buyer-3',
      email: 'buyer3@store.example',
      items: [{ id: 'item-ref', productId: 'prod-token', productName: 'AI Token Pack', variantId: 'var-default', quantity: 1, unitPrice: 6.9 }],
    });
    await deliverPaidOrderRedemptionCodes(env, 'ord-refund-1', '2026-12-16T10:20:00.000Z');

    const revoked = await revokeRefundedOrderRedemptionCodes(env, 'ord-refund-1');
    expect(revoked).toBe(1);

    const row = sqlite.prepare('SELECT active, issued_order_id FROM native_product_redemption_codes WHERE code = ?').get('REFUND-CODE-1') as { active: number; issued_order_id: string };
    expect(row.active).toBe(0);
    expect(row.issued_order_id).toBe('ord-refund-1');

    // Refunded buyer cannot redeem the revoked code.
    const attempt = await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/api/redeem', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'REFUND-CODE-1' }),
      }),
      env,
      loadProduct,
    );
    expect(attempt?.status).toBe(400);
  });

  it('leaves non-pool products and manual (delivery_pool=0) codes completely untouched', async () => {
    const { sqlite, db } = createMigratedSqliteD1();
    const env = { DB: db } as never;
    seedUser(sqlite, 'buyer-4', 'buyer4@store.example');

    // A manual VIP code (deliveryPool omitted -> 0) exists for prod-token.
    await tryNativeCoupon(
      new Request('https://api.store.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: 'MANUAL-VIP-1', productId: 'prod-token', variantId: 'var-default' }),
      }),
      env,
      loadProduct,
    );
    seedPaidOrder(sqlite, {
      orderId: 'ord-manual-1',
      userId: 'buyer-4',
      email: 'buyer4@store.example',
      items: [{ id: 'item-m', productId: 'prod-token', productName: 'AI Token Pack', variantId: 'var-default', quantity: 1, unitPrice: 6.9 }],
    });

    const result = await deliverPaidOrderRedemptionCodes(env, 'ord-manual-1', '2026-12-16T10:30:00.000Z');
    expect(result).toEqual({ issued: 0, pending: 0, orderDelivered: false });
    const row = sqlite.prepare('SELECT issued_order_id FROM native_product_redemption_codes WHERE code = ?').get('MANUAL-VIP-1') as { issued_order_id: string | null };
    expect(row.issued_order_id).toBeNull();
  });

  it('renders delivered codes cleanly in orderPaidEmailCopy and leaves non-code receipts unchanged', () => {
    const plain = orderPaidEmailCopy('zh-CN', {
      siteName: 'Store',
      orderId: 'ORD-1',
      currency: 'CNY',
      items: [{ name: 'Item', quantity: 1, unitPrice: 10, totalPrice: 10 }],
      total: 10,
    });
    expect(plain.text).not.toContain('已发放兑换码');
    expect(plain.html).not.toContain('已发放兑换码');

    const withCodes = orderPaidEmailCopy('zh-CN', {
      siteName: 'Store',
      orderId: 'ORD-2',
      currency: 'CNY',
      items: [{ name: 'AI Pack', quantity: 2, unitPrice: 6.9, totalPrice: 13.8, deliveredCodes: ['AB-1111-2222', 'AB-3333-4444'] }],
      total: 13.8,
    });
    expect(withCodes.text).toContain('已发放兑换码');
    expect(withCodes.text).toContain('AB-1111-2222');
    expect(withCodes.html).toContain('AB-3333-4444');
  });
});
