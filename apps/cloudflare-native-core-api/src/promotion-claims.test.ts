import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ authenticateNativeUser: auth }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
import {
  tryNativeBokmooPromotions,
  resolveActivePromotion,
} from './bokmoo-promotions';
import {
  tryNativeCheckout,
  releaseStaleInventoryReservations,
  settleModulePayment,
} from './checkout';

function createMigratedSqliteD1(legacy = false) {
  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = resolve(import.meta.dirname, '../migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .sort();
  for (const file of files) {
    if (legacy && file.startsWith('0095_')) break;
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
          return {
            success: true,
            meta: { changes: Number(info.changes ?? 0) },
          };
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
  sqlite
    .prepare(
      `INSERT INTO native_users (id, email, username, password_hash, password_salt, role, email_verified, created_at, updated_at)
     VALUES (?, ?, ?, 'hash', 'salt', 'USER', 1, '2026-12-16T00:00:00.000Z', '2026-12-16T00:00:00.000Z')`
    )
    .run(id, email, id);
}

function fixture() {
  const { sqlite, db } = createMigratedSqliteD1();
  seedUser(sqlite, 'u', 'u@example.org');
  seedUser(sqlite, 'p', 'p@example.org');
  auth.mockResolvedValue({ id: 'u', email: 'u@example.org' });
  sqlite.exec(`INSERT INTO native_promotions(id,slug,name,status,starts_at,ends_at,discount_type,discount_value,product_ids_json,per_user_limit,created_at,updated_at)
    VALUES ('a','claim-christmas-test','Gift','active','2020-01-01','2099-01-01','percent',10,'["card"]',1,'2020','2020');
    INSERT INTO native_affiliate_partners(id,user_id,code,discount_rate) VALUES ('partner','p','CREATOR',10);`);
  const env = { DB: db, NATIVE_CHECKOUT_ENABLED: 'true' } as never;
  const claim = async (method = 'POST') =>
    (await tryNativeBokmooPromotions(
      new Request('https://example.org/api/v1/promotions/a/claim', {
        method,
        headers: { 'Content-Type': 'application/json' },
      }),
      env
    ))!;
  return { sqlite, env, claim };
}

it('keeps private offers out of automatic prices and refuses guests, inactive and expired claims', async () => {
  const { env, claim, sqlite } = fixture();
  const list = await tryNativeBokmooPromotions(
    new Request('https://example.org/api/v1/promotions/active'),
    env
  );
  expect((await list!.json()).data.items).toHaveLength(0);
  auth.mockResolvedValueOnce(null);
  expect((await claim()).status).toBe(401);
  auth.mockResolvedValueOnce({ id: 'u', email: 'x@guest.bokmoo.invalid' });
  expect((await claim()).status).toBe(401);
  expect(
    await resolveActivePromotion(
      env,
      ['card'],
      new Map([['card', 1]]),
      new Map([['card', 20]]),
      'u'
    )
  ).toBeNull();
  sqlite.exec("UPDATE native_promotions SET status='draft'");
  expect((await claim()).status).toBe(404);
  sqlite.exec(
    "UPDATE native_promotions SET status='active',ends_at='2021-01-01'"
  );
  expect((await claim()).status).toBe(404);
  sqlite.close();
});

it.each([
  [20, '', 18],
  [40, '', 36],
  [20, 'CREATOR', 16.2],
  [40, 'CREATOR', 32.4],
])(
  'claims once and checks out %s with %s for %s',
  async (price, affiliateCode, total) => {
    const { env, claim, sqlite } = fixture();
    expect((await (await claim('GET')).json()).data.state).toBe('available');
    for (let i = 0; i < 2; i++)
      expect((await (await claim()).json()).data.state).toBe('claimed');
    expect(
      sqlite.prepare('SELECT * FROM native_promotion_claims').all()
    ).toHaveLength(1);
    const order = await place(env, price, affiliateCode);
    expect(order.totalAmount).toBe(total);
    expect((await (await claim('GET')).json()).data.state).toBe('locked');
    expect(
      sqlite.prepare('SELECT * FROM native_promotion_uses').all()
    ).toHaveLength(0);
    expect(
      sqlite.prepare('SELECT promotion_id FROM native_order_metadata').get()
        ?.promotion_id
    ).toBeNull();
    const payment = {
      provider: 'test',
      orderId: order.id,
      paymentId: 'pi',
      currency: 'USD',
      amountMinor: Math.round(total * 100),
    };
    expect(await settleModulePayment(env, payment)).toBe('settled');
    expect(await settleModulePayment(env, payment)).toBe('duplicate');
    expect(
      sqlite.prepare('SELECT promotion_id FROM native_order_metadata').get()
        ?.promotion_id
    ).toBe('a');
    await releaseStaleInventoryReservations(env, Date.now() + 86400001);
    expect((await (await claim()).json()).data.state).toBe('used');
    expect(
      await resolveActivePromotion(
        env,
        ['card'],
        new Map([['card', 1]]),
        new Map([['card', 20]]),
        'u'
      )
    ).toBeNull();
    expect(() =>
      sqlite.exec(
        'INSERT INTO native_promotion_uses SELECT * FROM native_promotion_uses'
      )
    ).toThrow(/UNIQUE/);
    sqlite.close();
  }
);
async function place(env: never, price: number, affiliateCode = '') {
  const response = await tryNativeCheckout(
    new Request('https://example.org/api/v1/orders', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        items: [{ productId: 'card', variantId: 'v', quantity: 1 }],
        affiliateCode,
        shippingAddress: {
          firstName: 'Test',
          phone: '1234567',
          addressLine1: 'Test',
          city: 'Test',
          country: 'US',
        },
      }),
    }),
    env,
    async () =>
      ({
        id: 'card',
        name: 'Card',
        productKind: 'goods',
        currency: 'USD',
        variants: [
          { id: 'v', baseStock: 10, isActive: true, salePrice: price },
        ],
      } as never)
  );
  return (await response!.json()).data;
}

it.each(['cancel', 'timeout', 'admin'])(
  'releases on %s and isolates a late charge from the replacement hold',
  async (reason) => {
    const { sqlite, claim, env } = fixture();
    await claim();
    const order = await place(env, 40);
    expect((await (await claim()).json()).data.state).toBe('locked');
    expect(
      await resolveActivePromotion(
        env,
        ['card'],
        new Map([['card', 1]]),
        new Map([['card', 40]]),
        'u'
      )
    ).toBeNull();
    if (reason === 'cancel') {
      const result = await tryNativeCheckout(
        new Request(
          'https://example.org/api/v1/orders/' + order.id + '/cancel',
          {
            method: 'POST',
            body: JSON.stringify({ cancelReason: 'Change card' }),
          }
        ),
        env,
        async () => null
      );
      expect(result?.status).toBe(200);
    } else if (reason === 'admin') {
      sqlite
        .prepare(
          "UPDATE native_order_snapshots SET status='CANCELLED' WHERE id=?"
        )
        .run(order.id);
    } else {
      const start = Date.parse(order.createdAt);
      await releaseStaleInventoryReservations(env, start + 86400000 - 1);
      expect((await (await claim('GET')).json()).data.state).toBe('locked');
      await releaseStaleInventoryReservations(env, start + 86400000);
      await releaseStaleInventoryReservations(env, start + 86400001);
    }
    expect((await (await claim('GET')).json()).data.state).toBe('claimed');
    const closed = await tryNativeCheckout(
      new Request('https://example.org/api/v1/payments/sessions', {
        method: 'POST',
        body: JSON.stringify({ paymentMethod: 'stripe', orderId: order.id }),
      }),
      env,
      async () => null
    );
    expect(closed?.status).toBe(409);
    const next = await place(env, 40, 'CREATOR');
    expect(next.totalAmount).toBe(32.4);
    const late = {
      provider: 'test',
      orderId: order.id,
      paymentId: 'old',
      currency: 'USD',
      amountMinor: 3600,
    };
    expect(await settleModulePayment(env, late)).toBe('review');
    expect(await settleModulePayment(env, late)).toBe('duplicate');
    expect(
      sqlite
        .prepare(
          "SELECT * FROM native_order_audit WHERE action='payment.review'"
        )
        .all()
    ).toHaveLength(1);
    expect(
      sqlite
        .prepare(
          "SELECT * FROM native_checkout_outbox WHERE event_type='payment.succeeded'"
        )
        .all()
    ).toHaveLength(0);
    expect((await (await claim('GET')).json()).data.state).toBe('locked');
    expect(
      await settleModulePayment(env, {
        ...late,
        orderId: next.id,
        paymentId: 'paid',
        amountMinor: 3240,
      })
    ).toBe('settled');
    expect((await (await claim('GET')).json()).data.state).toBe('used');
    expect(
      sqlite.prepare('SELECT order_id FROM native_promotion_uses').get()
        ?.order_id
    ).toBe(next.id);
    sqlite.close();
  }
);

it.each([
  ['PENDING', 'PENDING', 1, 'locked'],
  ['PENDING', 'PENDING', 25, 'claimed'],
  ['CANCELLED', 'PENDING', 1, 'claimed'],
  ['PAID', 'PAID', 25, 'used'],
  ['REFUNDED', 'REFUNDED', 25, 'used'],
])(
  'migrates an existing %s / %s order after %i hours to %s',
  async (status, payment, hours, expected) => {
    const { sqlite, db } = createMigratedSqliteD1(true);
    seedUser(sqlite, 'u', 'u@example.org');
    const start = new Date(Date.now() - Number(hours) * 3600000).toISOString();
    sqlite.exec(`INSERT INTO native_promotions(id,slug,name,status,starts_at,ends_at,discount_type,discount_value,per_user_limit,created_at,updated_at)
    VALUES ('a','claim-christmas-test','Gift','active','2020','2099','percent',10,1,'2020','2020');
    INSERT INTO native_promotion_claims VALUES ('a','u','2020');`);
    sqlite
      .prepare(
        "INSERT INTO native_order_snapshots(id,user_id,status,searchable_text,payload,source_updated_at,imported_at) VALUES ('old','u',?,'',?,?,?)"
      )
      .run(status, JSON.stringify({ status, createdAt: start }), start, start);
    sqlite
      .prepare(
        "INSERT INTO native_order_metadata(order_id,user_id,payment_status,total_amount,promotion_id) VALUES ('old','u',?,36,'a')"
      )
      .run(payment);
    sqlite.exec("INSERT INTO native_promotion_uses VALUES ('a','u','old')");
    sqlite.exec(
      readFileSync(
        resolve(
          import.meta.dirname,
          '../migrations/0095_native_promotion_holds.sql'
        ),
        'utf8'
      )
    );
    const { claimState } = await import('./promotion-claims');
    expect(await claimState({ DB: db } as never, 'a', 'u')).toBe(expected);
    expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toHaveLength(0);
    expect(
      sqlite.prepare('SELECT total_amount FROM native_order_metadata').get()
        ?.total_amount
    ).toBe(36);
    expect(
      sqlite.prepare('SELECT * FROM native_promotion_uses').all()
    ).toHaveLength(expected === 'used' ? 1 : 0);
    sqlite.close();
  }
);

it('allows only one of two simultaneous orders to reserve the coupon', async () => {
  const { sqlite, claim, env } = fixture();
  await claim();
  await Promise.all([place(env, 40), place(env, 40)]);
  expect(
    sqlite
      .prepare("SELECT * FROM native_promotion_holds WHERE state='held'")
      .all()
  ).toHaveLength(1);
  expect(
    sqlite
      .prepare('SELECT * FROM native_order_metadata WHERE total_amount=36')
      .all()
  ).toHaveLength(1);
  sqlite.close();
});
