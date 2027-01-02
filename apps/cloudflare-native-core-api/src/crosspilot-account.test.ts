import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { test, expect, vi } from 'vitest';
import { tryNativeCrosspilotBridge } from './crosspilot-bridge';

const identity = vi.hoisted(() => vi.fn());
vi.mock('./auth', () => ({ authenticateNativeUser: identity, authenticateNativeAdmin: vi.fn() }));

const config = vi.hoisted(() => vi.fn());
vi.mock('./plugin-settings', async (load) => ({
  ...(await load<typeof import('./plugin-settings')>()),
  getNativePluginConfig: config,
}));
function fixture() {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE native_users(id TEXT PRIMARY KEY); INSERT INTO native_users VALUES ('A'),('B'); CREATE TABLE runtime_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT)",
  );
  db.exec(readFileSync(new URL('../migrations/0101_crosspilot_accounts.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0102_crosspilot_shipments.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0103_crosspilot_pickups.sql', import.meta.url), 'utf8'));
  db.exec(readFileSync(new URL('../migrations/0104_crosspilot_personal_carriers.sql', import.meta.url), 'utf8'));
  const env = {
    PLUGIN_CONFIG_KEY: { get: async () => 'fixture-only-key' },
    PUBLIC_API_BASE_URL: 'https://api.example.test',
    CROSSPILOT_PICKUP_USER_IDS: 'A,B',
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
    db,
    pickup: async (id: string, payload: object, callback?: string) => {
      identity.mockResolvedValue({ id });
      const req = new Request(callback || 'https://shop.example/api/v1/plugins/crosspilot/account/pickup', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'sec-fetch-site': 'same-origin',
          'x-crosspilot-action': 'shipment',
          cookie: 'auth_token=test',
        },
        body: JSON.stringify(payload),
      });
      const res = await tryNativeCrosspilotBridge(req, env);
      return { status: res!.status, data: await res!.json() };
    },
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
const pickup = {
  provider: 'kuaidi100',
  store: 't1',
  order: '001',
  sub: '',
  carrier: '顺丰',
  cargo: '配件',
  weight: 1,
  confirm: true,
  sender: { name: '测试甲', mobile: '13000000000', address: '测试地址一号示例' },
  receiver: { name: '测试乙', mobile: '13000000001', address: '测试地址二号示例' },
};
const liveFixture = {
  enabled: true,
  config: { mode: 'live', kuaidi100Enabled: true, kuaidi100Key: 'fixture', kuaidi100Secret: 'test-only' },
};
test('requires approved account, enabled provider, explicit confirmation and a scoped paid order', async () => {
  const f = fixture();
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  await f('A', [{ ...sample, writeback: true }]);
  expect((await f.pickup('C', pickup)).status).toBe(403);
  expect((await f.pickup('A', { ...pickup, confirm: false })).status).toBe(400);
  expect((await f.pickup('B', pickup)).status).toBe(503);
  await f.pickup('A', { action: 'removeCredentials', provider: 'kuaidi100' });
  expect((await f.pickup('A', pickup)).status).toBe(503);
  expect(f.db.prepare('select * from crosspilot_pickups').all()).toEqual([]);
});
test('immediate waybill goes once to the desktop; no address persistence or double charge', async () => {
  const f = fixture();
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  await f('A', [{ ...sample, writeback: true }]);
  const send = vi.fn(async () =>
    Response.json({ result: true, returnCode: '200', data: { taskId: 'task', kuaidinum: 'SF12345678' } }),
  );
  vi.stubGlobal('fetch', send);
  try {
    const first = await f.pickup('A', pickup);
    expect(first.data).toMatchObject({ state: 'issued', tracking: 'SF12345678' });
    expect((await f.pickup('A', pickup)).status).toBe(409);
    expect(send).toHaveBeenCalledOnce();
    expect((await f('A')).data.orders[0].shipment.state).toBe('queued');
    expect(JSON.stringify(f.db.prepare('SELECT * FROM crosspilot_pickups').all())).not.toContain('1300000000');
  } finally {
    vi.unstubAllGlobals();
  }
});
test('delayed signed callback queues once, subsequent callbacks cannot recreate withdrawn jobs', async () => {
  const f = fixture();
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  await f('A', [{ ...sample, writeback: true }]);
  let cb = '';
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const form = new URLSearchParams(String(opts.body));
    const input = JSON.parse(form.get('param')!);
    expect(form.get('method')).toBe('bOrder');
    expect(input.kuaidicom).toBe('shunfeng');
    cb = input.callBackUrl;
    return Response.json({ result: true, data: { taskId: 'a' } });
  });
  try {
    expect((await f.pickup('A', pickup)).data.state).toBe('waiting');
    expect(new URL(cb).hostname).toBe('api.example.test');
    expect((await f.shipment('A', queue, true)).status).toBe(409);
    const receipt = { taskId: 'a', kuaidinum: 'SF12345678' };
    expect((await f.pickup('A', receipt, cb + 'x')).status).toBe(401);
    await f.pickup('A', { ...receipt, taskId: 'wrong' }, cb);
    expect((await f('A')).data.orders[0].shipment).toBeUndefined();
    await f.pickup('A', receipt, cb);
    const ship = (await f('A')).data.orders[0].shipment;
    expect(ship.tracking).toBe(receipt.kuaidinum);
    await f.shipment('A', { action: 'cancel', id: ship.id }, true);
    await f.pickup('A', receipt, cb);
    expect((await f('A')).data.orders[0].shipment).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});
test('uncertain network outcome blocks further courier orders', async () => {
  const f = fixture();
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  await f('A', [{ ...sample, writeback: true }]);
  const send = vi.fn().mockRejectedValue(new Error('lost reply'));
  vi.stubGlobal('fetch', send);
  try {
    expect((await f.pickup('A', pickup)).data.state).toBe('uncertain');
    expect((await f.pickup('A', pickup)).status).toBe(409);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
test('a carrier cancellation retracts a queued writeback and a late receipt cannot restore it', async () => {
  const f = fixture();
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  await f('A', [{ ...sample, writeback: true }]);
  let cb = '';
  vi.stubGlobal('fetch', async (_url: string, opts: RequestInit) => {
    const form = new URLSearchParams(String(opts.body));
    cb = JSON.parse(form.get('param')!).callBackUrl;
    return Response.json({ result: true, data: { taskId: 'parcel', kuaidinum: 'SF12345678' } });
  });
  try {
    await f.pickup('A', pickup);
    expect((await f('A')).data.orders[0].shipment.state).toBe('queued');
    await f.pickup('A', { taskId: 'parcel', status: 99 }, cb);
    await f.pickup('A', { taskId: 'parcel', kuaidinum: 'SF12345678' }, cb);
    const after = (await f('A')).data.orders[0];
    expect(after.pickup.state).toBe('cancelled');
    expect(after.shipment).toBeUndefined();
  } finally {
    vi.unstubAllGlobals();
  }
});

test('provider choices expose no credentials, reject missing providers, never substitute a service', async () => {
  const f = fixture();
  await f('A', [{ ...sample, writeback: true }]);
  await f.pickup('A', { action: 'saveCredentials', provider: 'kuaidi100', ...liveFixture.config });
  const list = await f.pickup('A', { action: 'options' });
  expect(list.data.providers.map((p: { id: string; enabled: boolean }) => [p.id, p.enabled])).toEqual([
    ['kuaidi100', true],
    ['yunyang', false],
  ]);
  expect(JSON.stringify(list.data)).not.toContain('test-only');
  expect((await f.pickup('A', { ...pickup, provider: undefined })).status).toBe(400);
  expect((await f.pickup('A', { ...pickup, provider: 'yunyang' })).status).toBe(503);
  expect((await f.pickup('A', { ...pickup, provider: 'fourpx' })).status).toBe(400);
  expect(f.db.prepare('select * from crosspilot_pickups').all()).toEqual([]);
});
test('Yunyang books only the selected carrier and hands the issued waybill to the same account', async () => {
  const f = fixture();
  await f('A', [{ ...sample, writeback: true }]);
  await f.pickup('A', {
    action: 'saveCredentials',
    provider: 'yunyang',
    yunyangAppId: 'fixture',
    yunyangAppKey: 'test-only',
  });
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    const order = JSON.parse(String(init.body));
    expect(order.serviceCode).toBe('ADD_BILL_INTELLECT');
    expect(order.content.channelSubTag).toBe('京东');
    return Response.json({ code: 1, result: { waybill: 'JD12345678' } });
  });
  vi.stubGlobal('fetch', send);
  try {
    const input = {
      ...pickup,
      provider: 'yunyang',
      carrier: '京东',
      sender: { ...pickup.sender, address: '浙江省杭州市西湖区测试路1号' },
      receiver: { ...pickup.receiver, address: '广东省深圳市南山区测试路2号' },
    };
    const r = await f.pickup('A', input);
    expect(r.data).toMatchObject({ state: 'issued', tracking: 'JD12345678' });
    expect((await f('A')).data.orders[0]).toMatchObject({
      pickup: { provider: 'yunyang' },
      shipment: { state: 'queued', carrier: '京东', tracking: 'JD12345678' },
    });
    expect((await f.pickup('A', input)).status).toBe(409);
    expect(send).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
  }
});
test('shared configuration cannot fund personal bookings or leak into another customer', async () => {
  const f = fixture();
  config.mockResolvedValue(liveFixture);
  const options = (id: string) => f.pickup(id, { action: 'options' });
  expect((await options('A')).data.providers.every((p: { enabled: boolean }) => !p.enabled)).toBe(true);
  expect(
    (await f.pickup('A', { action: 'saveCredentials', owner: 'B', provider: 'kuaidi100', ...liveFixture.config }))
      .status,
  ).toBe(200);
  expect((await options('A')).data.providers[0].enabled).toBe(true);
  expect((await options('B')).data.providers[0].configured).toBe(false);
  expect(JSON.stringify(f.db.prepare('SELECT * FROM crosspilot_personal_carriers').all())).not.toContain(
    'test-only',
  );
  expect((await f.pickup('B', { action: 'removeCredentials', provider: 'kuaidi100' })).status).toBe(409);
  expect((await options('A')).data.providers[0].enabled).toBe(true);
});
