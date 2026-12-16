import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const authenticateNativeAdmin = vi.fn();
const authenticateNativeUser = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin, authenticateNativeUser }));

const { tryNativeCoupon, REDEMPTION_LOOKUP_MAX_CODES, resetRedemptionLookupRateLimiter } = await import('./coupon');

describe('native coupon contract', () => {
  beforeEach(() => vi.clearAllMocks());
  it('creates and validates a percentage code', async () => {
    authenticateNativeAdmin.mockResolvedValueOnce(true);
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1' });
    const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
    const first = vi.fn()
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ code: 'WELCOME15', discount_type: 'percentage', discount_value: 15 });
    const db = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ run, first })) })) };
    const created = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/admin/codes', { method: 'POST', body: JSON.stringify({ code: 'welcome15', discountValue: 15 }) }), { DB: db } as never, vi.fn());
    expect(created?.status).toBe(200);
    const validated = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/validate', { method: 'POST', body: JSON.stringify({ codes: ['WELCOME15'], subtotal: 100 }) }), { DB: db } as never, vi.fn());
    await expect(validated?.json()).resolves.toMatchObject({ success: true, data: { discountAmount: 15, finalTotal: 85 } });
  });

  it('fails closed while the plugin is not enabled', async () => {
    const first = vi.fn(async () => ({ enabled: 0 }));
    const db = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })) };
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/validate', { method: 'POST', body: JSON.stringify({ codes: ['WELCOME15'], subtotal: 100 }) }), { DB: db } as never, vi.fn());
    expect(response?.status).toBe(404);
  });

  it('creates and redeems a one-time subscription code idempotently', async () => {
    authenticateNativeAdmin.mockResolvedValueOnce(true);
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const run = vi.fn(async () => ({ success: true, meta: { changes: 1 } }));
    const batch = vi.fn(async () => []);
    const first = vi.fn()
      // create call: plugin gate
      .mockResolvedValueOnce({ enabled: 1 })
      // redeem 1: plugin gate, subscription existence probe, subscription gate, code row, claim
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1' })
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1', code: 'PRO30', plan_slug: 'pro', plan_name: 'Pro', duration_days: 30 })
      .mockResolvedValueOnce({ userId: 'user-1', appliedAt: '2026-08-12T00:00:00.000Z', subscriptionPeriodEnd: '2026-09-11T00:00:00.000Z' })
      // redeem 2: same sequence
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1' })
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1', code: 'PRO30', plan_slug: 'pro', plan_name: 'Pro', duration_days: 30 })
      .mockResolvedValueOnce({ userId: 'user-1', appliedAt: '2026-08-12T00:00:00.000Z', subscriptionPeriodEnd: '2026-09-11T00:00:00.000Z' });
    const db = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ run, first })) })), batch };
    const created = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/admin/redemption-codes', {
      method: 'POST', body: JSON.stringify({ code: 'pro30', planSlug: 'pro', planName: 'Pro', durationDays: 30 }),
    }), { DB: db } as never, vi.fn());
    expect(created?.status).toBe(200);
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const redeemed = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
        method: 'POST', body: JSON.stringify({ code: 'PRO30' }),
      }), { DB: db } as never, vi.fn());
      expect(redeemed?.status).toBe(200);
      await expect(redeemed?.json()).resolves.toMatchObject({ success: true, data: { planSlug: 'pro', currentPeriodEnd: '2026-09-11T00:00:00.000Z' } });
    }
    expect(batch).toHaveBeenCalledTimes(2);
  });

  it('rejects a redemption code claimed by another user', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-2' });
    const first = vi.fn()
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1' })
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1', code: 'PRO30', plan_slug: 'pro', plan_name: 'Pro', duration_days: 30 })
      .mockResolvedValueOnce({ userId: 'user-1', appliedAt: '2026-08-12T00:00:00.000Z', subscriptionPeriodEnd: '2026-09-11T00:00:00.000Z' });
    const db = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ first })) })), batch: vi.fn(async () => []) };
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'PRO30' }),
    }), { DB: db } as never, vi.fn());
    expect(response?.status).toBe(409);
    await expect(response?.json()).resolves.toMatchObject({ success: false, error: { code: 'REDEMPTION_CODE_ALREADY_CLAIMED' } });
  });
});

describe('native product redemption codes', () => {
  beforeEach(() => vi.clearAllMocks());

  // Route-based D1 mock: first/all/run behavior keyed on SQL fragments.
  function couponDb(overrides: {
    rows?: Record<string, unknown>;
    run?: (sql: string) => Promise<unknown>;
    batch?: (statements: unknown[]) => Promise<unknown[]>;
  } = {}) {
    const rows = {
      'native_plugin_instances': { enabled: 1 },
      // The per-day order sequence answers its atomic reservation.
      'native_order_number_sequences': { seq: 1 },
      ...(overrides.rows ?? {}),
    };
    const batch = overrides.batch ?? vi.fn(async () => []);
    const routeFirst = vi.fn(async (sql: string) => {
      for (const [fragment, row] of Object.entries(rows)) {
        if (sql.includes(fragment)) return row;
      }
      return null;
    });
    const routeAll = vi.fn(async () => ({ results: [] }));
    const db = {
      batch,
      prepare: vi.fn((sql: string) => {
        const bound = {
          sql,
          first: vi.fn(() => routeFirst(sql)),
          all: routeAll,
          run: vi.fn(async () => overrides.run?.(sql) ?? { success: true, meta: { changes: 1 } }),
        };
        return { ...bound, bind: vi.fn((...values: unknown[]) => ({ ...bound, values })) };
      }),
    };
    return { db, batch };
  }

  const esimProduct = {
    id: 'esim-jp-7d-1gb',
    name: 'Japan eSIM 7-day 1GB',
    productKind: 'consumable',
    variants: [{ id: 'variant-jp-7d', name: 'Standard', isActive: true, salePrice: 4.9, baseStock: 0, attributes: null }],
  };

  it('creates and lists a product redemption code as admin', async () => {
    authenticateNativeAdmin.mockResolvedValue(true);
    const { db } = couponDb();
    const created = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
      method: 'POST', body: JSON.stringify({ code: 'esimjp7d', productId: 'esim-jp-7d-1gb', quantity: 2 }),
    }), { DB: db } as never, vi.fn());
    expect(created?.status).toBe(201);
    await expect(created?.json()).resolves.toMatchObject({ success: true, data: { code: 'ESIMJP7D', productId: 'esim-jp-7d-1gb', quantity: 2 } });
    const list = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/admin/product-redemption-codes'), { DB: db } as never, vi.fn());
    expect(list?.status).toBe(200);
    await expect(list?.json()).resolves.toMatchObject({ success: true, data: { items: [], total: 0 } });
  });

  it('rejects unauthenticated admin creation', async () => {
    authenticateNativeAdmin.mockResolvedValue(false);
    const db = couponDb().db;
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/admin/product-redemption-codes', {
      method: 'POST', body: JSON.stringify({ code: 'ESIMJP7D', productId: 'esim-jp-7d-1gb' }),
    }), { DB: db } as never, vi.fn());
    expect(response?.status).toBe(401);
  });

  it('redeems a product code into a zero-total paid order and fires the fulfillment outbox event', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db, batch } = couponDb({
      rows: {
        'native_subscription_redemption_codes': null,
        'native_product_redemption_codes': { id: 'pcode-1', code: 'ESIMJP7D', product_id: 'esim-jp-7d-1gb', variant_id: null, quantity: 1 },
        'native_product_redemption_claims': null,
      },
    });
    const loadProduct = vi.fn(async () => esimProduct);
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'esimjp7d' }),
    }), { DB: db } as never, loadProduct);
    expect(response?.status).toBe(201);
    const payload = await response?.json() as { success: boolean; data: { grantKind: string; orderId: string; status: string; productId: string; quantity: number } };
    expect(payload.success).toBe(true);
    expect(payload.data).toMatchObject({ grantKind: 'product', status: 'PAID', productId: 'esim-jp-7d-1gb', quantity: 1 });
    expect(batch).toHaveBeenCalledTimes(1);
    const statements = batch.mock.calls[0]![0] as Array<{ sql: string }>;
    const sqls = statements.map((statement) => statement.sql);
    expect(sqls.some((sql) => sql.includes('INSERT INTO native_order_snapshots'))).toBe(true);
    // The payment row's currency is a bound value: the product names none, so it is USD.
    expect(statements.find((statement) => statement.sql.includes('INSERT INTO native_order_metadata'))).toMatchObject({ values: expect.arrayContaining(['USD']) });
    expect(sqls.some((sql) => sql.includes('native_inventory_reservations'))).toBe(true);
    expect(sqls.some((sql) => sql.includes('native_order_items'))).toBe(true);
    const outbox = statements.find((statement) => statement.sql.includes('native_checkout_outbox'));
    expect(outbox).toBeDefined();
    expect(sqls.some((sql) => sql.includes("'payment.succeeded'"))).toBe(true);
  });

  it('writes the redeemed order in the product\'s own currency, as checkout does a paid one', async () => {
    // Seen on a live shop on 2026-12-16: a CNY product redeemed, and the shopper's order page showing "$0.01".
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db, batch } = couponDb({
      rows: {
        'native_subscription_redemption_codes': null,
        'native_product_redemption_codes': { id: 'pcode-1', code: 'TOKEN01', product_id: 'token-day', variant_id: 'variant-token', quantity: 1 },
        'native_product_redemption_claims': null,
      },
    });
    const loadProduct = vi.fn(async () => ({
      id: 'token-day', name: 'OpenAI 日常 token', productKind: 'service', currency: 'CNY',
      variants: [{ id: 'variant-token', name: '标准', isActive: true, salePrice: 6.9, baseStock: 0, attributes: null }],
    }));
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'token01' }),
    }), { DB: db } as never, loadProduct);
    expect(response?.status).toBe(201);
    const statements = batch.mock.calls[0]![0] as Array<{ sql: string; values?: unknown[] }>;
    const payment = statements.find((statement) => statement.sql.includes('INSERT INTO native_order_metadata'))!;
    const order = JSON.parse(String(statements.find((statement) => statement.sql.includes('INSERT INTO native_order_snapshots'))!.values![3])) as { currency: string; totalAmount: number; discountAmount: number; items: Array<{ currency: string; unitPrice: number }> };
    const item = JSON.parse(String(statements.find((statement) => statement.sql.includes('INSERT INTO native_order_items'))!.values![7])) as { currency: string; unitPrice: number };
    // Read back through what the shopper's order page reads: the order, its item, and the payment row.
    expect(order.currency).toBe('CNY');
    expect(order.items[0]!.currency).toBe('CNY');
    expect(order.items[0]!.unitPrice).toBe(6.9);
    expect(item.currency).toBe('CNY');
    expect(item.unitPrice).toBe(6.9);
    expect(payment.values![3]).toBe('CNY');
    // Nothing is charged either way.
    expect(order.totalAmount).toBe(0);
    expect(order.discountAmount).toBe(6.9);
  });

  it('issues a human-readable order number to the redemption order', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db, batch } = couponDb({
      rows: {
        'native_subscription_redemption_codes': null,
        'native_product_redemption_codes': { id: 'pcode-1', code: 'ESIMJP7D', product_id: 'esim-jp-7d-1gb', variant_id: null, quantity: 1 },
        'native_product_redemption_claims': null,
        // The day's sequence already stands at 6.
        'native_order_number_sequences': { seq: 7 },
      },
    });
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'esimjp7d' }),
    }), { DB: db, ORDER_NUMBER_PREFIX: 'BM' } as never, vi.fn(async () => esimProduct));
    expect(response?.status).toBe(201);
    const statements = batch.mock.calls[0]![0] as Array<{ sql: string; values?: unknown[] }>;
    const insertOrder = statements.find((statement) => statement.sql.includes('INSERT INTO native_order_snapshots'))!;
    // One atomic reservation, then the same number in the column and the payload.
    expect(insertOrder.sql).toContain('imported_at, order_number)');
    expect(insertOrder.values?.[5]).toMatch(/^BM\d{8}0007$/);
    expect(JSON.parse(String(insertOrder.values?.[3])).orderNumber).toBe(insertOrder.values?.[5]);
  });

  it('rejects a product code claimed by another user', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-2', email: 'u2@example.com' });
    const { db } = couponDb({
      rows: {
        'native_product_redemption_codes': { id: 'pcode-1', code: 'ESIMJP7D', product_id: 'esim-jp-7d-1gb', variant_id: null, quantity: 1 },
        'native_product_redemption_claims': { code_id: 'pcode-1', user_id: 'user-1', order_id: 'ord_x', applied_at: '2026-11-19T00:00:00.000Z' },
      },
    });
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'ESIMJP7D' }),
    }), { DB: db } as never, vi.fn(async () => esimProduct));
    expect(response?.status).toBe(409);
    await expect(response?.json()).resolves.toMatchObject({ success: false, error: { code: 'REDEMPTION_CODE_ALREADY_CLAIMED' } });
  });

  it('returns the existing order when the same user re-redeems their claimed code', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db, batch } = couponDb({
      rows: {
        'native_product_redemption_codes': { id: 'pcode-1', code: 'ESIMJP7D', product_id: 'esim-jp-7d-1gb', variant_id: null, quantity: 1 },
        'native_product_redemption_claims': { code_id: 'pcode-1', user_id: 'user-1', order_id: 'ord_existing', applied_at: '2026-11-19T00:00:00.000Z' },
      },
    });
    const loadProduct = vi.fn(async () => esimProduct);
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'ESIMJP7D' }),
    }), { DB: db } as never, loadProduct);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ success: true, data: { grantKind: 'product', orderId: 'ord_existing', duplicate: true } });
    expect(batch).not.toHaveBeenCalled();
    expect(loadProduct).not.toHaveBeenCalled();
  });

  it('rejects an unknown or expired product code', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db } = couponDb();
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'NOCODE' }),
    }), { DB: db } as never, vi.fn(async () => esimProduct));
    expect(response?.status).toBe(400);
    await expect(response?.json()).resolves.toMatchObject({ success: false, error: { code: 'REDEMPTION_CODE_INVALID' } });
  });

  it('rejects a product code whose product is no longer purchasable', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1', email: 'u@example.com' });
    const { db } = couponDb({
      rows: {
        'native_product_redemption_codes': { id: 'pcode-1', code: 'ESIMJP7D', product_id: 'esim-jp-7d-1gb', variant_id: null, quantity: 1 },
        'native_product_redemption_claims': null,
      },
    });
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'ESIMJP7D' }),
    }), { DB: db } as never, vi.fn(async () => null));
    expect(response?.status).toBe(400);
    await expect(response?.json()).resolves.toMatchObject({ success: false, error: { code: 'REDEMPTION_PRODUCT_NOT_FOUND' } });
  });

  it('prefers the subscription code when both tables carry the same identifier', async () => {
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1' });
    const first = vi.fn()
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1' })
      .mockResolvedValueOnce({ enabled: 1 })
      .mockResolvedValueOnce({ id: 'code-1', code: 'PRO30', plan_slug: 'pro', plan_name: 'Pro', duration_days: 30 })
      .mockResolvedValueOnce({ userId: 'user-1', appliedAt: '2026-08-12T00:00:00.000Z', subscriptionPeriodEnd: '2026-09-11T00:00:00.000Z' });
    const db = { prepare: vi.fn(() => ({ bind: vi.fn(() => ({ run: vi.fn(), first })) })), batch: vi.fn() };
    const loadProduct = vi.fn();
    const response = await tryNativeCoupon(new Request('https://api.example/api/v1/plugins/coupon/api/redeem', {
      method: 'POST', body: JSON.stringify({ code: 'PRO30' }),
    }), { DB: db } as never, loadProduct);
    expect(response?.status).toBe(200);
    expect(loadProduct).not.toHaveBeenCalled();
  });
});

describe('native redemption code lookup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRedemptionLookupRateLimiter();
  });

  type Row = Record<string, unknown>;
  interface Tables {
    subscriptionCodes?: Row[];
    productCodes?: Row[];
    subscriptionClaims?: Row[];
    productClaims?: Row[];
    enabled?: number;
  }

  /**
   * A D1 stand-in with the four tables the lookup reads, answering by the SQL
   * fragment and the bound code. It records every statement, so a test can
   * prove that a lookup wrote nothing.
   */
  function lookupDb(tables: Tables) {
    const statements: Array<{ sql: string; values: unknown[] }> = [];
    const usable = (row: Row) => row.active !== 0 && (!row.expires_at || new Date(String(row.expires_at)).getTime() > Date.now());
    const answer = (sql: string, values: unknown[]): Row | null => {
      if (sql.includes('native_plugin_instances')) return { enabled: tables.enabled ?? 1 };
      const code = values[0];
      const byCode = (row: Row) => row.code === code;
      if (sql.includes('FROM native_subscription_redemption_codes') && !sql.includes('UNION ALL')) {
        const row = (tables.subscriptionCodes ?? []).find(byCode);
        return row && (!sql.includes('active = 1') || usable(row)) ? row : null;
      }
      if (sql.includes('FROM native_product_redemption_codes')) {
        const row = (tables.productCodes ?? []).find(byCode);
        return row && (!sql.includes('active = 1') || usable(row)) ? row : null;
      }
      if (sql.includes('UNION ALL')) {
        return (tables.subscriptionCodes ?? []).find(byCode) ?? (tables.productCodes ?? []).find(byCode) ?? null;
      }
      if (sql.includes('FROM native_subscription_redemption_claims')) return (tables.subscriptionClaims ?? []).find((claim) => claim.code_id === values[0]) ?? null;
      if (sql.includes('FROM native_product_redemption_claims')) return (tables.productClaims ?? []).find((claim) => claim.code_id === values[0]) ?? null;
      throw new Error(`no table answers: ${sql}`);
    };
    const db = {
      prepare: vi.fn((sql: string) => ({
        bind: vi.fn((...values: unknown[]) => {
          statements.push({ sql, values });
          return {
            first: vi.fn(async () => answer(sql, values)),
            all: vi.fn(async () => ({ results: [] })),
            run: vi.fn(async () => {
              throw new Error(`a lookup must not write: ${sql}`);
            }),
          };
        }),
      })),
      batch: vi.fn(async () => {
        throw new Error('a lookup must not batch writes');
      }),
    };
    return { db, statements };
  }

  const LOOKUP = 'https://api.example/api/v1/plugins/coupon/api/redeem/lookup';
  const call = (codes: unknown, db: unknown, loadProduct: (id: string) => Promise<unknown> = async () => null, headers: Record<string, string> = {}) =>
    tryNativeCoupon(new Request(LOOKUP, { method: 'POST', headers, body: JSON.stringify({ codes }) }), { DB: db } as never, loadProduct as never);
  const data = async (response: Response | null) => (await response!.json()) as { success?: boolean; data?: { items: Array<Record<string, unknown>> }; error?: { code: string } };

  const CATALOGUE: Record<string, { id: string; name: string; variants: Array<{ id: string; isActive?: boolean; salePrice?: number }> }> = {
    'p-pro': { id: 'p-pro', name: 'Pro 会员', variants: [{ id: 'v-pro', isActive: true, salePrice: 199 }] },
    'p-variantless': { id: 'p-variantless', name: '无规格商品', variants: [] },
  };

  it('says what each code is, for one signed-in shopper, and writes nothing', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1', email: 'u@example.com' });
    const { db, statements } = lookupDb({
      productCodes: [
        { id: 'c-open', code: 'OPEN-0001', product_id: 'p-pro', variant_id: 'v-pro', quantity: 1, active: 1, expires_at: null },
        { id: 'c-mine', code: 'MINE-0002', product_id: 'p-pro', variant_id: null, quantity: 2, active: 1, expires_at: null },
        { id: 'c-theirs', code: 'THEIRS-03', product_id: 'p-pro', variant_id: null, quantity: 1, active: 1, expires_at: null },
        { id: 'c-gone', code: 'GONE-0004', product_id: 'p-removed', variant_id: null, quantity: 1, active: 1, expires_at: null },
        { id: 'c-novariant', code: 'NOVAR-005', product_id: 'p-variantless', variant_id: null, quantity: 1, active: 1, expires_at: null },
        { id: 'c-old', code: 'OLD-0006', product_id: 'p-pro', variant_id: null, quantity: 1, active: 1, expires_at: '2020-01-01T00:00:00.000Z' },
        { id: 'c-off', code: 'OFF-0007', product_id: 'p-pro', variant_id: null, quantity: 1, active: 0, expires_at: null },
      ],
      productClaims: [
        { code_id: 'c-mine', user_id: 'user-1', order_id: 'ord-1001', applied_at: '2026-12-15T02:00:00.000Z' },
        { code_id: 'c-theirs', user_id: 'user-2', order_id: 'ord-1002', applied_at: '2026-12-14T02:00:00.000Z' },
      ],
    });
    const loadProduct = vi.fn(async (id: string) => CATALOGUE[id] ?? null);
    const response = await call(['open-0001', 'MINE-0002', 'theirs-03', 'GONE-0004', 'NOVAR-005', 'OLD-0006', 'OFF-0007', 'NEVER-0008', 'bad code!'], db, loadProduct);
    expect(response?.status).toBe(200);
    expect(response?.headers.get('x-jiffoo-runtime')).toBe('cloudflare-native-coupon');
    const body = await data(response);
    expect(body.success).toBe(true);
    expect(body.data!.items).toEqual([
      { code: 'OPEN-0001', status: 'available', mine: false, productName: 'Pro 会员', orderId: '', redeemedAt: '' },
      { code: 'MINE-0002', status: 'redeemed', mine: true, productName: 'Pro 会员', orderId: 'ord-1001', redeemedAt: '2026-12-15T02:00:00.000Z' },
      // Another shopper's redemption: the fact, and nothing about their order.
      { code: 'THEIRS-03', status: 'redeemed', mine: false, productName: '', orderId: '', redeemedAt: '' },
      { code: 'GONE-0004', status: 'unavailable', mine: false, productName: '', orderId: '', redeemedAt: '' },
      { code: 'NOVAR-005', status: 'unavailable', mine: false, productName: '无规格商品', orderId: '', redeemedAt: '' },
      { code: 'OLD-0006', status: 'expired', mine: false, productName: '', orderId: '', redeemedAt: '' },
      { code: 'OFF-0007', status: 'expired', mine: false, productName: '', orderId: '', redeemedAt: '' },
      { code: 'NEVER-0008', status: 'invalid', mine: false, productName: '', orderId: '', redeemedAt: '' },
      { code: 'BAD CODE!', status: 'invalid', mine: false, productName: '', orderId: '', redeemedAt: '' },
    ]);
    // Only reads: not one statement could change a code, a claim or an order.
    expect(statements.length).toBeGreaterThan(0);
    for (const statement of statements) expect(statement.sql.trim().startsWith('SELECT'), statement.sql).toBe(true);
    // The catalogue is read once per product, however many codes grant it.
    expect(loadProduct).toHaveBeenCalledTimes(3);
  });

  it('reads a claim the shopper never finished as still redeemable, and another shopper\'s claim as redeemed', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const own = lookupDb({
      productCodes: [{ id: 'c-1', code: 'STUCK-0001', product_id: 'p-pro', variant_id: 'v-pro', quantity: 1, active: 1, expires_at: null }],
      productClaims: [{ code_id: 'c-1', user_id: 'user-1', order_id: null, applied_at: null }],
    });
    expect((await data(await call(['STUCK-0001'], own.db, async (id) => CATALOGUE[id] ?? null))).data!.items).toEqual([
      { code: 'STUCK-0001', status: 'available', mine: false, productName: 'Pro 会员', orderId: '', redeemedAt: '' },
    ]);
    const theirs = lookupDb({
      productCodes: [{ id: 'c-1', code: 'STUCK-0001', product_id: 'p-pro', variant_id: 'v-pro', quantity: 1, active: 1, expires_at: null }],
      productClaims: [{ code_id: 'c-1', user_id: 'user-2', order_id: null, applied_at: null }],
    });
    expect((await data(await call(['STUCK-0001'], theirs.db))).data!.items).toEqual([
      { code: 'STUCK-0001', status: 'redeemed', mine: false, productName: '', orderId: '', redeemedAt: '' },
    ]);
  });

  it('reads a subscription code by its plan, and never names an order for one', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const { db, statements } = lookupDb({
      subscriptionCodes: [
        { id: 's-open', code: 'PLAN-OPEN', plan_name: 'Pro 月度', active: 1, expires_at: null },
        { id: 's-mine', code: 'PLAN-MINE', plan_name: 'Pro 月度', active: 1, expires_at: null },
        { id: 's-theirs', code: 'PLAN-YOURS', plan_name: 'Plus 月度', active: 1, expires_at: null },
      ],
      subscriptionClaims: [
        { code_id: 's-mine', user_id: 'user-1', applied_at: '2026-12-15T02:00:00.000Z' },
        { code_id: 's-theirs', user_id: 'user-2', applied_at: '2026-12-15T02:00:00.000Z' },
      ],
    });
    const loadProduct = vi.fn();
    const body = await data(await call(['PLAN-OPEN', 'PLAN-MINE', 'PLAN-YOURS'], db, loadProduct));
    expect(body.data!.items).toEqual([
      { code: 'PLAN-OPEN', status: 'available', mine: false, productName: 'Pro 月度', orderId: '', redeemedAt: '' },
      { code: 'PLAN-MINE', status: 'redeemed', mine: true, productName: 'Pro 月度', orderId: '', redeemedAt: '2026-12-15T02:00:00.000Z' },
      { code: 'PLAN-YOURS', status: 'redeemed', mine: false, productName: '', orderId: '', redeemedAt: '' },
    ]);
    expect(loadProduct).not.toHaveBeenCalled();
    for (const statement of statements) expect(statement.sql).not.toMatch(/native_product_redemption|native_order/);
  });

  it('takes codes as a shopper pastes them: trimmed, upper-case, each once', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const { db, statements } = lookupDb({ productCodes: [{ id: 'c-1', code: 'OPEN-0001', product_id: 'p-pro', variant_id: 'v-pro', quantity: 1, active: 1, expires_at: null }] });
    const body = await data(await call([' open-0001 ', 'OPEN-0001', 42, null, { code: 'X' }], db, async (id) => CATALOGUE[id] ?? null));
    expect(body.data!.items).toHaveLength(1);
    expect(body.data!.items[0]).toMatchObject({ code: 'OPEN-0001', status: 'available' });
    expect(statements.filter((statement) => statement.sql.includes('FROM native_product_redemption_codes'))).toHaveLength(1);
  });

  it('refuses a list it cannot answer: none, too many, or not a list at all', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const { db, statements } = lookupDb({});
    for (const codes of [undefined, 'OPEN-0001', [], [' ', 7], Array.from({ length: REDEMPTION_LOOKUP_MAX_CODES + 1 }, (_, index) => `CODE-${index}`)]) {
      const response = await call(codes, db);
      expect(response?.status).toBe(400);
      expect((await data(response)).error?.code).toBe('VALIDATION_ERROR');
    }
    expect(statements.filter((statement) => !statement.sql.includes('native_plugin_instances'))).toHaveLength(0);
    // The limit itself is fine.
    expect((await call(Array.from({ length: REDEMPTION_LOOKUP_MAX_CODES }, (_, index) => `CODE-${index}`), db))?.status).toBe(200);
  });

  it('answers only to a signed-in shopper, and only while the plugin is on', async () => {
    const { db } = lookupDb({});
    authenticateNativeUser.mockResolvedValueOnce(null);
    const signedOut = await call(['OPEN-0001'], db);
    expect(signedOut?.status).toBe(401);
    expect((await data(signedOut)).error?.code).toBe('UNAUTHORIZED');
    const off = lookupDb({ enabled: 0 });
    authenticateNativeUser.mockResolvedValueOnce({ id: 'user-1' });
    expect((await call(['OPEN-0001'], off.db))?.status).toBe(404);
    expect((await call(['OPEN-0001'], lookupDb({}).db, undefined, { 'x-jiffoo-test': '1' }))?.status).toBe(200);
  });

  it('slows a shopper down who asks too often, and lets them try again after the window', async () => {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1' });
    const { db } = lookupDb({});
    for (let attempt = 1; attempt <= 60; attempt += 1) expect((await call(['OPEN-0001'], db))?.status).toBe(200);
    const limited = await call(['OPEN-0001'], db);
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get('retry-after')).toBe('60');
    expect((await data(limited)).error?.code).toBe('RATE_LIMITED');
    // The limit is per shopper.
    authenticateNativeUser.mockResolvedValue({ id: 'user-2' });
    expect((await call(['OPEN-0001'], db))?.status).toBe(200);
  });
});

// ── the same two routes against the real schema ──────────────────────────────
// The stand-ins above answer from rows a test types out. Here the whole
// migration line builds the database, so every statement the lookup makes has
// to run on the tables the redemption really writes to.

const migrations = resolve(import.meta.dirname, '../migrations');
const COUPON = 'https://api.example/api/v1/plugins/coupon';
const NOTHING = { productName: '', orderId: '', redeemedAt: '' };
type Reply = { success: boolean; data: Record<string, unknown>; error?: { code: string } };

const post = (path: string, body: unknown) => new Request(`${COUPON}${path}`, { method: 'POST', body: JSON.stringify(body) });
const read = async (response: Response | null): Promise<Reply> => {
  if (!response) throw new Error('expected a response');
  return (await response.json()) as Reply;
};

const PRO = {
  id: 'p-pro',
  name: 'Pro 会员',
  productKind: 'consumable',
  variants: [{ id: 'v-pro', name: '标准', isActive: true, salePrice: 199, baseStock: 0, attributes: null }],
};
const catalogue: Record<string, typeof PRO> = { 'p-pro': PRO };
const loadProduct = async (id: string) => catalogue[id] ?? null;

/** A real database that ran every migration, behind the D1 surface the worker uses (a batch is one transaction). */
function realDb() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  for (const id of ['shopper', 'bystander']) {
    sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at)
      VALUES (?1, ?2, ?1, 'USER', 'salt', 'hash', '2026-01-01T00:00:00.000Z')`).run(id, `${id}@example.com`);
  }
  // The migration line already lists the coupon plugin; make sure it is switched on.
  sqlite.prepare(`INSERT INTO native_plugin_instances
    (id, plugin_slug, instance_key, enabled, config_json, encrypted_secrets_json, created_at, updated_at)
    VALUES ('pi-coupon', 'coupon', 'default', 1, '{}', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    ON CONFLICT(plugin_slug, instance_key) DO UPDATE SET enabled = 1`).run();

  interface Statement { sql: string; args: unknown[] }
  // D1's first() runs the statement and answers with its first row: a read, or a write that returns rows.
  const returnsRows = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql) || /\bRETURNING\b/i.test(sql);
  const execute = (bound: Statement) => ({
    sql: bound.sql,
    args: bound.args,
    first: async <T,>() => (returnsRows(bound.sql) ? (sqlite.prepare(bound.sql).get(...bound.args) as T | null) : null),
    all: async <T,>() => ({ success: true, results: sqlite.prepare(bound.sql).all(...bound.args) as T[], meta: {} }),
    run: async () => ({ success: true, results: [], meta: { changes: Number(sqlite.prepare(bound.sql).run(...bound.args).changes) } }),
  });
  const prepare = (sql: string) => ({ ...execute({ sql, args: [] }), bind: (...args: unknown[]) => execute({ sql, args }) });
  const batch = async (statements: Statement[]) => {
    sqlite.exec('BEGIN');
    try {
      for (const statement of statements) sqlite.prepare(statement.sql).run(...statement.args);
      sqlite.exec('COMMIT');
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
    return statements.map(() => ({ success: true, results: [], meta: {} }));
  };
  const changes = () => (sqlite.prepare('SELECT total_changes() AS total').get() as { total: number }).total;
  const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS total FROM ${table}`).get() as { total: number }).total;
  return { sqlite, env: { DB: { prepare, batch } } as never, changes, count };
}

const asAdmin = () => authenticateNativeAdmin.mockResolvedValue(true);
const asShopper = (id: string) => authenticateNativeUser.mockResolvedValue({ id, email: `${id}@example.com` });
const lookupOn = async (env: unknown, codes: string[]) => {
  const reply = await read(await tryNativeCoupon(post('/api/redeem/lookup', { codes }), env, loadProduct));
  return reply.data.items as Array<Record<string, unknown>>;
};

describe('native redemption lookup against the real schema', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetRedemptionLookupRateLimiter();
  });

  it('reads what a real redemption wrote: the order and the product, for the shopper who redeemed and no one else', async () => {
    const { sqlite, env, changes, count } = realDb();
    asAdmin();
    const created = await tryNativeCoupon(post('/admin/product-redemption-codes', { code: 'gift-0001', productId: 'p-pro' }), env, loadProduct);
    expect(created?.status).toBe(201);
    asShopper('shopper');

    // Unused: the code is available, and says what it grants.
    expect(await lookupOn(env, ['GIFT-0001'])).toEqual([{ code: 'GIFT-0001', status: 'available', mine: false, productName: 'Pro 会员', orderId: '', redeemedAt: '' }]);

    const redeemed = await tryNativeCoupon(post('/api/redeem', { code: 'gift-0001' }), env, loadProduct);
    expect(redeemed?.status).toBe(201);
    const { orderId } = (await read(redeemed)).data as { orderId: string };
    // A paid, zero-total order in the order tables, like any other.
    expect(sqlite.prepare('SELECT user_id, status, order_number FROM native_order_snapshots WHERE id = ?1').get(orderId))
      .toEqual({ user_id: 'shopper', status: 'PAID', order_number: expect.any(String) });
    expect(sqlite.prepare('SELECT total_amount FROM native_order_metadata WHERE order_id = ?1').get(orderId)).toEqual({ total_amount: 0 });

    // Redeemed: the shopper sees it as theirs, with that order.
    expect(await lookupOn(env, ['gift-0001'])).toEqual([
      { code: 'GIFT-0001', status: 'redeemed', mine: true, productName: 'Pro 会员', orderId, redeemedAt: expect.any(String) },
    ]);
    // Asking again is not redeeming again: the same order answers, and nothing is added.
    for (let attempt = 0; attempt < 3; attempt += 1) expect(await lookupOn(env, ['GIFT-0001'])).toHaveLength(1);
    const again = await read(await tryNativeCoupon(post('/api/redeem', { code: 'gift-0001' }), env, loadProduct));
    expect(again).toMatchObject({ success: true, data: { orderId, redeemed: true, duplicate: true } });
    expect(await lookupOn(env, ['GIFT-0001'])).toEqual([
      { code: 'GIFT-0001', status: 'redeemed', mine: true, productName: 'Pro 会员', orderId, redeemedAt: expect.any(String) },
    ]);
    expect(count('native_order_snapshots')).toBe(1);
    expect(count('native_product_redemption_claims')).toBe(1);

    // Another shopper learns that it is redeemed, and nothing more.
    asShopper('bystander');
    const settled = changes();
    expect(await lookupOn(env, ['GIFT-0001'])).toEqual([{ code: 'GIFT-0001', status: 'redeemed', mine: false, ...NOTHING }]);
    expect((await read(await tryNativeCoupon(post('/api/redeem', { code: 'GIFT-0001' }), env, loadProduct))).error?.code).toBe('REDEMPTION_CODE_ALREADY_CLAIMED');
    expect(count('native_order_snapshots')).toBe(1);

    // A lookup, and a redemption it refuses, write nothing at all.
    await lookupOn(env, ['GIFT-0001', 'NEVER-0002']);
    expect(changes()).toBe(settled);
  });

  it('tells a code that ran out from one that never existed, on both tables', async () => {
    const { env } = realDb();
    asAdmin();
    expect((await tryNativeCoupon(post('/admin/redemption-codes', { code: 'plan-old', planSlug: 'pro', planName: 'Pro', durationDays: 30, expiresAt: '2020-01-01T00:00:00.000Z' }), env, loadProduct))?.status).toBe(200);
    expect((await tryNativeCoupon(post('/admin/product-redemption-codes', { code: 'gift-old', productId: 'p-pro', expiresAt: '2020-01-01T00:00:00.000Z' }), env, loadProduct))?.status).toBe(201);
    asShopper('shopper');
    expect(await lookupOn(env, ['PLAN-OLD', 'GIFT-OLD', 'NEVER-0001'])).toEqual([
      { code: 'PLAN-OLD', status: 'expired', mine: false, ...NOTHING },
      { code: 'GIFT-OLD', status: 'expired', mine: false, ...NOTHING },
      { code: 'NEVER-0001', status: 'invalid', mine: false, ...NOTHING },
    ]);
  });

  it('reads a code whose product cannot be delivered as unavailable, which is what the redemption would refuse', async () => {
    const { env } = realDb();
    asAdmin();
    await tryNativeCoupon(post('/admin/product-redemption-codes', { code: 'gift-gone', productId: 'p-gone' }), env, loadProduct);
    asShopper('shopper');
    expect(await lookupOn(env, ['GIFT-GONE'])).toEqual([{ code: 'GIFT-GONE', status: 'unavailable', mine: false, ...NOTHING }]);
    expect((await read(await tryNativeCoupon(post('/api/redeem', { code: 'gift-gone' }), env, loadProduct))).error?.code).toBe('REDEMPTION_PRODUCT_NOT_FOUND');
  });
});
