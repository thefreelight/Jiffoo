import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test, expect, vi } from 'vitest';
import { tryNativeCrosspilotBridge } from './crosspilot-bridge';

const identity = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ authenticateNativeUser: identity, authenticateNativeAdmin: vi.fn() }));

function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE native_users(id TEXT PRIMARY KEY); INSERT INTO native_users VALUES ('A'),('B'); CREATE TABLE runtime_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)",
  );
  db.exec(readFileSync(new URL('../migrations/0101_crosspilot_accounts.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0102_crosspilot_shipments.sql', import.meta.url), 'utf8'));
  const env = {
    DB: {
      prepare: (sql: string) => ({
        bind: (...args: string[]) => ({
          first: () => db.prepare(sql).get(...args),
          all: () => ({ results: db.prepare(sql).all(...args) }),
          run: () => db.prepare(sql).run(...args),
        }),
      }),
      batch: (rows: { run: () => unknown }[]) => rows.map((r) => r.run()),
    },
  } as unknown as Parameters<typeof tryNativeCrosspilotBridge>[1];
  const call = async (id: string | null, orders?: unknown[], headers = {}, offset = 0) => {
    identity.mockResolvedValue(id ? { id } : null);
    const body = orders ? JSON.stringify({ orders }) : undefined;
    const response = await tryNativeCrosspilotBridge(
      new Request('https://shop.example/api/v1/plugins/crosspilot/account/orders?offset=' + offset, {
        method: body ? 'POST' : 'GET',
        body,
        headers: {
          authorization: 'Bearer fixture',
          'content-type': 'application/json',
          'content-length': String(body?.length ?? 0),
          ...headers,
        },
      }),
      env,
    );
    return { status: response!.status, data: await response!.json() };
  };
  return Object.assign(call, {
    shipment: async (id: string, input: object, web = false) => {
      identity.mockResolvedValue({ id });
      const headers = new Headers({ 'content-type': 'application/json' });
      if (web) {
        headers.set('cookie', 'auth_token=fixture');
        headers.set('sec-fetch-site', 'same-origin');
        headers.set('x-crosspilot-action', 'shipment');
      } else headers.set('authorization', 'Bearer fixture');
      const response = await tryNativeCrosspilotBridge(
        new Request('https://shop.example/api/v1/plugins/crosspilot/account/shipments', {
          method: 'POST',
          headers,
          body: JSON.stringify(input),
        }),
        env,
      );
      return { status: response!.status, data: await response!.json() };
    },
  });
}
const sample = {
  store: 't1',
  order: '001',
  amount: 3,
  currency: 'CNY',
  importedAt: '2027-01-01',
  status: 'paid',
  items: [{ title: 'test', image: 'https://example.com/a', phone: 'omit' }],
};
test('same external references are private and updates idempotent', async () => {
  const call = fixture();
  await call('A', [sample]);
  await call('A', [{ ...sample, amount: 4, owner_id: 'B' }]);
  expect((await call('B')).data.orders).toEqual([]);
  await call('B', [sample]);
  const a = (await call('A')).data.orders;
  expect(a).toHaveLength(1);
  expect(a[0].amount).toBe(4);
  expect(a[0].items[0].image).toBe('');
  expect(JSON.stringify(a)).not.toContain('omit');
  expect((await call('B')).data.orders[0].amount).toBe(3);
});
test('no anonymous reads, cookie writes or partial invalid batches', async () => {
  const call = fixture();
  expect((await call(null)).status).toBe(401);
  expect((await call('A', [sample], { cookie: 'auth_token=fixture' })).status).toBe(403);
  expect((await call('A', [sample, {}])).status).toBe(400);
  expect((await call('A')).data.orders).toEqual([]);
});
test('pagination does not cross owners', async () => {
  const call = fixture();
  await call(
    'A',
    Array.from({ length: 50 }, (_, i) => ({ ...sample, sub: String(i) })),
  );
  await call('A', [sample]);
  await call('B', [sample]);
  expect((await call('A')).data.more).toBe(true);
  expect((await call('A', undefined, {}, 50)).data.orders).toHaveLength(1);
});
const queue = { action: 'queue', store: 't1', order: '001', sub: '', carrier: '顺丰', tracking: 'SF12345678' };
test('isolates requests and prevents replay of claimed and uncertain submissions', async () => {
  const call = fixture();
  await call('A', [{ ...sample, writeback: true }]);
  expect((await call.shipment('B', queue, true)).status).toBe(409);
  expect((await call.shipment('A', queue)).status).toBe(403);
  const {
    data: { id },
  } = await call.shipment('A', queue, true);
  expect(id).toBeTruthy();
  expect((await call.shipment('A', queue, true)).status).toBe(409);
  const claim = { action: 'claim', device: 'desktop', id };
  expect((await call.shipment('B', claim)).status).toBe(409);
  expect((await call.shipment('A', claim)).status).toBe(200);
  expect((await call.shipment('A', claim)).status).toBe(409);
  expect((await call.shipment('A', { action: 'cancel', id }, true)).status).toBe(409);
  const result = { ...claim, action: 'result', state: 'verifying' };
  expect((await call.shipment('A', result)).status).toBe(200);
  expect((await call.shipment('A', { ...result, state: 'failed' })).status).toBe(409);
  expect((await call.shipment('A', { ...result, state: 'success', device: 'other' })).status).toBe(409);
  expect((await call.shipment('A', { ...result, state: 'success' })).status).toBe(200);
  expect((await call('A')).data.orders[0]).toMatchObject({
    status: 'shipped',
    shipment: { tracking: queue.tracking, state: 'success' },
  });
});
test('allows queued cancellation and refuses split orders', async () => {
  const call = fixture();
  await call('A', [{ ...sample, writeback: true }]);
  const {
    data: { id },
  } = await call.shipment('A', queue, true);
  expect((await call.shipment('A', { action: 'cancel', id }, true)).status).toBe(200);
  await call('A', [{ ...sample, sub: 'line2', writeback: true }]);
  expect((await call.shipment('A', queue, true)).status).toBe(409);
});
test('reports successful desktop shipments without queueing another request', async () => {
  const call = fixture();
  const bill = { carrier: '顺丰', tracking: 'SF12345678' };
  await call('A', [{ ...sample, status: 'shipped', waybill: bill, writeback: true }]);
  expect((await call('A')).data.orders[0].waybill).toEqual(bill);
  expect((await call.shipment('A', queue, true)).status).toBe(409);
});
test('only the claiming device sees active tasks, supports verified non-submission', async () => {
  const call = fixture();
  await call('A', [{ ...sample, writeback: true }]);
  const {
    data: { id },
  } = await call.shipment('A', queue, true);
  const poll = { action: 'poll', store: 't1', device: 'device' };
  expect((await call.shipment('B', poll)).data.requests).toEqual([]);
  expect((await call.shipment('A', poll)).data.requests[0].id).toBe(id);
  expect((await call.shipment('A', { ...poll, after: id })).data.requests).toEqual([]);
  await call.shipment('A', { action: 'claim', device: 'device', id });
  expect((await call.shipment('A', { ...poll, device: 'other' })).data.requests).toEqual([]);
  await call.shipment('A', { action: 'result', device: 'device', id, state: 'verifying' });
  expect((await call.shipment('A', { action: 'result', device: 'device', id, state: 'unsent' })).status).toBe(200);
  expect((await call.shipment('A', queue, true)).status).toBe(201);
});
