import { DatabaseSync } from 'node:sqlite';
import { it, expect, vi } from 'vitest';
import { tryNativeOrderRead } from './orders';
vi.mock('./auth', () => ({ authenticateNativeUser: async () => ({ id: 'me' }) }));
vi.mock('./shipments', () => ({ attachShipments: async (_db: unknown, order: unknown) => order }));

it('searches the whole user history and groups related states before pagination', async () => {
  const sql = new DatabaseSync(':memory:');
  sql.exec(
    'CREATE TABLE native_order_snapshots(id TEXT,user_id TEXT,order_number TEXT,payload TEXT,searchable_text TEXT,status TEXT,source_updated_at TEXT,imported_at TEXT)'
  );
  const add = sql.prepare('INSERT INTO native_order_snapshots VALUES (?,?,?,?,?,?,NULL,NULL)');
  for (const [id, user, status, number, product] of [
    ['1', 'me', 'PAID', 'JF001', 'Smart Card'],
    ['2', 'me', 'PROCESSING', 'JF002', 'Smart Card'],
    ['3', 'me', 'COMPLETED', 'JF003', 'Japan'],
    ['4', 'me', 'DELIVERED', 'JF004', 'Japan'],
    ['5', 'other', 'PAID', 'JF005', 'Smart Card'],
  ]) {
    add.run(
      id,
      user,
      number,
      JSON.stringify({ id, orderNumber: number, createdAt: id }),
      product.toLowerCase(),
      status
    );
  }
  const db = {
    prepare: (query: string) => ({
      bind: (...args: string[]) => ({
        first: async () => sql.prepare(query).get(...args),
        all: async () => ({ results: sql.prepare(query).all(...args) }),
      }),
    }),
  };
  async function list(query: string) {
    const response = await tryNativeOrderRead(
      new Request('https://store.test/api/v1/orders?' + query),
      { DB: db } as never,
      vi.fn()
    );
    return (await response!.json()).data;
  }
  expect(await list('statusGroup=processing&limit=1&page=2&search=Smart')).toMatchObject({
    total: 2,
    totalPages: 2,
    items: [{ id: '1' }],
  });
  expect((await list('statusGroup=completed')).total).toBe(2);
  expect((await list('search=%23jf002')).items).toEqual([expect.objectContaining({ id: '2' })]);
  expect((await list('search=%25')).total).toBe(0);
  expect((await list('search=JF005')).total).toBe(0);
  expect((await list('status=PAID')).total).toBe(1);
  sql.close();
});
