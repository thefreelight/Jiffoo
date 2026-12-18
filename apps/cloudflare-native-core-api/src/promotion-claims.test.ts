import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const auth = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ authenticateNativeUser: auth }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
import {
  tryNativeBokmooPromotions,
  resolveActivePromotion,
} from './bokmoo-promotions';
import { tryNativeCheckout } from './checkout';

function createMigratedSqliteD1() {
  const sqlite = new DatabaseSync(':memory:');
  const migrationsDir = resolve(import.meta.dirname, '../migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
    .sort();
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
    const body = await response!.json();
    expect(body.data?.totalAmount).toBe(total);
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
