import { beforeEach, describe, expect, it, vi } from 'vitest';

const authenticateNativeAdmin = vi.fn();
const processBossPaidOrder = vi.fn();

vi.mock('./auth', () => ({
  authenticateNativeAdmin,
}));
// The fulfil endpoint orders an eSIM upstream through this function. The call
// out to the supplier is replaced; what is asserted is how the endpoint calls
// it and what it writes around it.
vi.mock('./boss-orders', () => ({
  processBossPaidOrder,
}));
// The outbox is real; only the SMTP transport is replaced — it talks to a
// Cloudflare-only socket module that does not load under vitest, and the
// queued mail is what the tests read.
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { tryNativeAdminOrders } = await import('./admin-orders');

interface OrderRow {
  id: string;
  user_id: string;
  payload: string;
  source_updated_at: string;
}

interface UserRow {
  id: string;
  email: string;
  username: string | null;
  avatar: string | null;
}

function fakeEnv(orders: OrderRow[], users: UserRow[]) {
  // Each bound statement remembers its values so a test can assert what a
  // batched write actually stores, not only that some SQL ran. A mail queued
  // through the outbox is recorded the same way, by what its INSERT binds.
  const mailed: Array<Record<string, unknown>> = [];
  // A statement, bound or not — real D1 lets `prepare(sql).first()` run without
  // a bind, and `nativeSiteName` does exactly that.
  const statement = (sql: string, args: unknown[]) => ({
    sql,
    values: args,
    bind: (...next: unknown[]) => statement(sql, next),
    run: async () => {
      if (sql.includes('INSERT INTO native_email_outbox')) {
        const [id, dedupeKey, messageType, orderId, recipient, subject, text] = args as string[];
        mailed.push({ id, dedupeKey, messageType, orderId, recipient, subject, text });
      }
      return { meta: {} };
    },
    first: async () => {
      if (sql.includes('FROM native_order_metadata metadata')) {
        // The outbox's recipient lookup: the order's metadata row joined to its user.
        const owner = orders.find((order) => order.id === args[0]);
        const user = users.find((candidate) => JSON.parse(owner?.payload ?? '{}').userId === candidate.id);
        return user ? { email: user.email } : null;
      }
      if (sql.includes('COUNT(*) AS total')) return { total: orders.length };
      if (sql.includes('FROM native_order_snapshots WHERE id =')) {
        const row = orders.find((order) => order.id === args[0]);
        return row ? { payload: row.payload } : null;
      }
      if (sql.includes('FROM native_users WHERE id =')) {
        return users.find((user) => user.id === args[0]) ?? null;
      }
      if (sql.includes('FROM native_users WHERE id IN')) {
        return null;
      }
      return null;
    },
    all: async () => {
      if (sql.includes('FROM native_order_snapshots') && sql.includes('ORDER BY')) {
        return { results: orders.map((order) => ({ payload: order.payload })) };
      }
      if (sql.includes('FROM native_users WHERE id IN')) {
        return { results: users.filter((user) => (args as string[]).includes(user.id)) };
      }
      if (sql.includes('FROM native_shipments WHERE')) return { results: [] };
      if (sql.includes('FROM native_shipment_events WHERE')) return { results: [] };
      if (sql.includes('INSERT INTO native_shipments')) return { meta: {} };
      return { results: [] };
    },
  });
  const prepare = (sql: string) => statement(sql, []);
  const batched: string[] = [];
  const batchedValues: Array<unknown[]> = [];
  const DB = {
    prepare,
    batch: async (statements: Array<{ sql?: string; values?: unknown[] }>) => {
      batched.push(...statements.map((statement) => statement.sql ?? ''));
      batchedValues.push(...statements.map((statement) => statement.values ?? []));
      return statements;
    },
  };
  return { DB: DB as unknown as Parameters<typeof tryNativeAdminOrders>[1], batched, batchedValues, mailed };
}

function nativeCheckoutPayload(orderId: string, userId: string, email: string, items: Array<Record<string, unknown>> = [], status = 'PAID') {
  return JSON.stringify({
    id: orderId,
    userId,
    status,
    paymentStatus: status,
    customerEmail: email,
    totalAmount: 20,
    currency: 'USD',
    items,
    createdAt: '2026-10-01T00:00:00.000Z',
  });
}

const physicalItem = { id: 'li-1', productId: 'bokmoo-card', productKind: 'goods', quantity: 1 };
const esimItem = { id: 'li-esim', productId: 'boss-SG-1GB-7D', productKind: 'digital', fulfillmentStatus: 'pending' };

function request(path: string): Request {
  return new Request(`https://api.bokmoo.test${path}`, { headers: { authorization: 'Bearer test-token' } });
}

function shipRequest(path: string, body: Record<string, unknown>): Request {
  return new Request(`https://api.bokmoo.test${path}`, {
    method: 'POST',
    headers: { authorization: 'Bearer test-token', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  authenticateNativeAdmin.mockReset();
  authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'SUPER_ADMIN' });
  processBossPaidOrder.mockReset();
  processBossPaidOrder.mockResolvedValue({ placed: 1, skipped: false });
});

describe('tryNativeAdminOrders', () => {
  it('enriches native checkout payloads with a customer object joined from native_users', async () => {
    const env = fakeEnv(
      [{ id: 'ord-1', user_id: 'u-1', payload: nativeCheckoutPayload('ord-1', 'u-1', 'shopper@jiffoo.test'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }],
    );
    const response = await tryNativeAdminOrders(request('/api/v1/admin/orders'), env, async () => new Response('{}'));
    const body = await response.json() as { data: { items: Array<{ customer?: { username?: string; email?: string } }> } };
    expect(body.data.items[0].customer).toEqual({
      id: 'u-1',
      email: 'shopper@jiffoo.test',
      username: 'shopper',
    });
  });

  it('falls back to the payload customerEmail when the user row is gone', async () => {
    const env = fakeEnv(
      [{ id: 'ord-2', user_id: 'u-gone', payload: nativeCheckoutPayload('ord-2', 'u-gone', 'ghost@jiffoo.test'), source_updated_at: '2026-10-02T00:00:00Z' }],
      [],
    );
    const response = await tryNativeAdminOrders(request('/api/v1/admin/orders'), env, async () => new Response('{}'));
    const body = await response.json() as { data: { items: Array<{ customer?: { id?: string | null; email?: string | null; username?: string | null } }> } };
    expect(body.data.items[0].customer).toEqual({ id: 'u-gone', email: 'ghost@jiffoo.test', username: null });
  });

  it('leaves an existing customer object untouched', async () => {
    const payload = JSON.stringify({
      id: 'ord-3',
      status: 'PAID',
      customer: { id: 'u-9', email: 'kept@jiffoo.test', username: 'kept' },
      customerEmail: 'kept@jiffoo.test',
    });
    const env = fakeEnv(
      [{ id: 'ord-3', user_id: 'u-9', payload, source_updated_at: '2026-10-03T00:00:00Z' }],
      [{ id: 'u-9', email: 'kept@jiffoo.test', username: 'kept', avatar: null }],
    );
    const response = await tryNativeAdminOrders(request('/api/v1/admin/orders'), env, async () => new Response('{}'));
    const body = await response.json() as { data: { items: Array<{ customer: { username: string } }> } };
    expect(body.data.items[0].customer).toEqual({ id: 'u-9', email: 'kept@jiffoo.test', username: 'kept' });
  });

  it('enriches the detail response and 404s unknown orders', async () => {
    const env = fakeEnv(
      [{ id: 'ord-1', user_id: 'u-1', payload: nativeCheckoutPayload('ord-1', 'u-1', 'shopper@jiffoo.test'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }],
    );
    const detail = await tryNativeAdminOrders(request('/api/v1/admin/orders/ord-1'), env, async () => new Response('{}'));
    const detailBody = await detail.json() as { data: { customer?: { username?: string } } };
    expect(detailBody.data.customer?.username).toBe('shopper');

    const missing = await tryNativeAdminOrders(request('/api/v1/admin/orders/nope'), env, async () => new Response('{}'));
    expect(missing.status).toBe(404);
  });

  it('records a manual shipment, marks the order SHIPPED, and notifies the customer', async () => {
    const env = fakeEnv(
      [{ id: 'ord-ship-1', user_id: 'u-1', payload: nativeCheckoutPayload('ord-ship-1', 'u-1', 'shopper@jiffoo.test', [physicalItem]), source_updated_at: '2026-10-01T00:00:00Z' }],
      [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }],
    );
    const response = await tryNativeAdminOrders(
      shipRequest('/api/v1/admin/orders/ord-ship-1/ship', { carrier: '顺丰速运', trackingNumber: 'SF1234567890', scope: 'domestic' }),
      env,
      async () => new Response('{}'),
    );
    expect(response?.status).toBe(200);
    const body = await response.json() as { data: { status: string; shipments: Array<{ trackingNumber: string; status: string }> } };
    expect(body.data.status).toBe('SHIPPED');
    expect(env.batched.some((sql) => sql.includes('UPDATE native_order_snapshots SET status'))).toBe(true);
    expect(env.batched.some((sql) => sql.includes('INSERT INTO native_bokmoo_notifications'))).toBe(true);
  });

  it('refuses to ship orders that carry no physical goods', async () => {
    const cases: Array<Array<{ id: string; productKind: string }>, string> = [
      [[{ id: 'li-1', productKind: 'digital' }], 'DIGITAL_NO_SHIPMENT'],
      [[{ id: 'li-1', productId: 'boss-CN-1GB-7D', productKind: 'digital' }], 'ESIM_AUTO_FULFILLED'],
    ];
    for (const [items, code] of cases) {
      const env = fakeEnv(
        [{ id: `ord-${code}`, user_id: 'u-1', payload: nativeCheckoutPayload(`ord-${code}`, 'u-1', 'shopper@jiffoo.test', items), source_updated_at: '2026-10-01T00:00:00Z' }],
        [],
      );
      const response = await tryNativeAdminOrders(
        shipRequest(`/api/v1/admin/orders/ord-${code}/ship`, { carrier: '顺丰速运', trackingNumber: 'SF1234567890' }),
        env,
        async () => new Response('{}'),
      );
      expect(response?.status, code).toBe(409);
      expect(((await response!.json()) as { error: { code: string } }).error.code).toBe(code);
      // Nothing is recorded: no shipment, no status change, no customer notification.
      expect(env.batched, code).toHaveLength(0);
    }
  });

  it('rejects a shipment without carrier or tracking number', async () => {
    const env = fakeEnv(
      [{ id: 'ord-ship-2', user_id: 'u-1', payload: nativeCheckoutPayload('ord-ship-2', 'u-1', 'shopper@jiffoo.test'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [],
    );
    const response = await tryNativeAdminOrders(
      shipRequest('/api/v1/admin/orders/ord-ship-2/ship', { carrier: '' }),
      env,
      async () => new Response('{}'),
    );
    expect(response?.status).toBe(400);
    const body = await response.json() as { error: { code: string } };
    expect(body.error.code).toBe('VALIDATION_ERROR');
  });

  it('requires admin authentication', async () => {
    authenticateNativeAdmin.mockResolvedValue(null);
    const env = fakeEnv([], []);
    const response = await tryNativeAdminOrders(request('/api/v1/admin/orders'), env, async () => new Response('{}'));
    expect(response.status).toBe(401);
  });
});

describe('manual fulfilment (POST /fulfill)', () => {
  const fulfillRequest = (path: string, body: Record<string, unknown>) => shipRequest(path, body);

  it('orders the eSIM of an UNPAID order when an administrator fulfils it by hand, and records why', async () => {
    const env = fakeEnv(
      [{ id: 'ord-esim-unpaid', user_id: 'u-1', payload: nativeCheckoutPayload('ord-esim-unpaid', 'u-1', 'shopper@jiffoo.test', [esimItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }],
    );
    const response = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-esim-unpaid/fulfill', { note: '大V 测试套餐' }),
      env,
      async () => new Response('{}'),
    );
    expect(response?.status).toBe(200);
    // The supplier is asked for the eSIM, and only because the admin said so: `manual` is what waives the paid check.
    expect(processBossPaidOrder).toHaveBeenCalledTimes(1);
    const [, calledOrder, calledEvent, calledOptions] = processBossPaidOrder.mock.calls[0]! as unknown[];
    expect(calledOrder).toBe('ord-esim-unpaid');
    expect(String(calledEvent)).toMatch(/^admin-fulfill-/);
    expect(calledOptions).toEqual({ manual: true });
    // What the batched write stores: PROCESSING, the unpaid payment record untouched, the note on the order.
    const updateIndex = env.batched.findIndex((sql) => sql.includes('UPDATE native_order_snapshots SET status'));
    expect(updateIndex).toBeGreaterThanOrEqual(0);
    const [nextStatus, storedPayload] = env.batchedValues[updateIndex]! as [string, string];
    expect(nextStatus).toBe('PROCESSING');
    expect(JSON.parse(storedPayload)).toMatchObject({ status: 'PROCESSING', paymentStatus: 'PENDING', adminNote: '大V 测试套餐' });
    const body = await response.json() as { data: { status: string; adminNote: string; paymentStatus: string; fulfillmentKind: string } };
    expect(body.data).toMatchObject({ status: 'PROCESSING', adminNote: '大V 测试套餐', paymentStatus: 'PENDING', fulfillmentKind: 'esim' });
    // Who did it, from what to what, and why: an audit row.
    const auditIndex = env.batched.findIndex((sql) => sql.includes('INSERT INTO native_order_audit'));
    expect(auditIndex).toBeGreaterThanOrEqual(0);
    expect(env.batched[auditIndex]).toContain("'order.fulfill'");
    const auditValues = env.batchedValues[auditIndex]! as string[];
    expect(auditValues[1]).toBe('ord-esim-unpaid');
    expect(auditValues[2]).toBe('admin-1');
    expect(auditValues.slice(3, 5)).toEqual(['PENDING', 'PROCESSING']);
    expect(JSON.parse(auditValues[5]!)).toMatchObject({ kind: 'esim', note: '大V 测试套餐', manual: true, unpaid: true });
  });

  it('ships an UNPAID physical order with the carrier and tracking number, and records the note', async () => {
    const env = fakeEnv(
      [{ id: 'ord-ship-unpaid', user_id: 'u-1', payload: nativeCheckoutPayload('ord-ship-unpaid', 'u-1', 'shopper@jiffoo.test', [physicalItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }],
    );
    const response = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-ship-unpaid/fulfill', { carrier: '顺丰速运', trackingNumber: 'SF1234567890', note: '换货补发' }),
      env,
      async () => new Response('{}'),
    );
    expect(response?.status).toBe(200);
    expect(processBossPaidOrder).not.toHaveBeenCalled();
    const body = await response.json() as { data: { status: string; adminNote: string } };
    expect(body.data).toMatchObject({ status: 'SHIPPED', adminNote: '换货补发' });
    expect(env.batched.some((sql) => sql.includes('UPDATE native_order_snapshots SET status'))).toBe(true);
    expect(env.batched.some((sql) => sql.includes('INSERT INTO native_bokmoo_notifications'))).toBe(true);
    expect(env.batched.some((sql) => sql.includes('INSERT INTO native_order_audit') && sql.includes("'order.fulfill'"))).toBe(true);
  });

  it('leaves the note alone when none is given, and refuses a cancelled order', async () => {
    const cancelled = fakeEnv(
      [{ id: 'ord-cancelled', user_id: 'u-1', payload: nativeCheckoutPayload('ord-cancelled', 'u-1', 'shopper@jiffoo.test', [esimItem], 'CANCELLED'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [],
    );
    const refused = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-cancelled/fulfill', { note: 'nope' }),
      cancelled,
      async () => new Response('{}'),
    );
    expect(refused?.status).toBe(409);
    expect(((await refused!.json()) as { error: { code: string } }).error.code).toBe('ORDER_CANCELLED');
    expect(processBossPaidOrder).not.toHaveBeenCalled();
    expect(cancelled.batched).toHaveLength(0);

    const noNote = fakeEnv(
      [{ id: 'ord-esim-nonote', user_id: 'u-1', payload: nativeCheckoutPayload('ord-esim-nonote', 'u-1', 'shopper@jiffoo.test', [esimItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [],
    );
    const ok = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-esim-nonote/fulfill', {}),
      noNote,
      async () => new Response('{}'),
    );
    expect(ok?.status).toBe(200);
    const body = await ok.json() as { data: Record<string, unknown> };
    expect(body.data.adminNote).toBeUndefined();
  });

  it('still refuses an unpaid eSIM order on the automated redeliver path — only the manual fulfil waives the paid check', async () => {
    const env = fakeEnv(
      [{ id: 'ord-esim-unpaid-2', user_id: 'u-1', payload: nativeCheckoutPayload('ord-esim-unpaid-2', 'u-1', 'shopper@jiffoo.test', [esimItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
      [],
    );
    const response = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-esim-unpaid-2/esim/redeliver', {}),
      env,
      async () => new Response('{}'),
    );
    expect(response?.status).toBe(409);
    expect(((await response!.json()) as { error: { code: string } }).error.code).toBe('ORDER_NOT_PAID');
    expect(processBossPaidOrder).not.toHaveBeenCalled();
  });

  it('requires an administrator with write permission', async () => {
    authenticateNativeAdmin.mockResolvedValue(null);
    const env = fakeEnv([], []);
    const response = await tryNativeAdminOrders(
      fulfillRequest('/api/v1/admin/orders/ord-x/fulfill', { note: 'x' }),
      env,
      async () => new Response('{}'),
    );
    expect(response.status).toBe(401);
  });

  // The customer is told by mail, through the outbox, as for every other order event.
  describe('mail to the customer', () => {
    const namedEsim = { ...esimItem, productName: '新加坡流量包 1GB/7天（新加坡）', variantName: '新加坡', quantity: 2 };
    const shopper = [{ id: 'u-1', email: 'shopper@jiffoo.test', username: 'shopper', avatar: null }];

    it('queues an "issued" mail to the customer when the eSIM is actually placed', async () => {
      processBossPaidOrder.mockResolvedValue({ placed: 1, skipped: false });
      const env = fakeEnv(
        [{ id: 'ord-esim-mail', user_id: 'u-1', payload: nativeCheckoutPayload('ord-esim-mail', 'u-1', 'shopper@jiffoo.test', [namedEsim], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
        shopper,
      );
      const response = await tryNativeAdminOrders(fulfillRequest('/api/v1/admin/orders/ord-esim-mail/fulfill', { note: '大V 测试套餐' }), env, async () => new Response('{}'));
      expect(response?.status).toBe(200);
      // What the outbox INSERT binds — the customer's address, the order, and a key that names the order once.
      expect(env.mailed).toHaveLength(1);
      expect(env.mailed[0]).toMatchObject({ orderId: 'ord-esim-mail', recipient: 'shopper@jiffoo.test', messageType: 'esim.issued', dedupeKey: 'esim-issued:ord-esim-mail' });
      // The mail says what was issued, and is written for a Chinese order.
      expect(String(env.mailed[0]!.subject)).toContain('eSIM');
      expect(String(env.mailed[0]!.text)).toContain('新加坡流量包 1GB/7天（新加坡）');
      expect(String(env.mailed[0]!.text)).toContain('ord-esim-mail');
      // The administrator's note is for the record, not for the customer.
      expect(String(env.mailed[0]!.text)).not.toContain('大V');
      expect(env.mailed[0]!.text).not.toContain('测试套餐');
    });

    it('stays silent when the re-drive placed nothing', async () => {
      processBossPaidOrder.mockResolvedValue({ placed: 0, skipped: true });
      const env = fakeEnv(
        [{ id: 'ord-esim-silent', user_id: 'u-1', payload: nativeCheckoutPayload('ord-esim-silent', 'u-1', 'shopper@jiffoo.test', [esimItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
        shopper,
      );
      const response = await tryNativeAdminOrders(fulfillRequest('/api/v1/admin/orders/ord-esim-silent/fulfill', { note: 'x' }), env, async () => new Response('{}'));
      expect(response?.status).toBe(200);
      expect(env.mailed).toHaveLength(0);
    });

    it('queues the shipment mail for an order shipped by hand', async () => {
      const env = fakeEnv(
        [{ id: 'ord-ship-mail', user_id: 'u-1', payload: nativeCheckoutPayload('ord-ship-mail', 'u-1', 'shopper@jiffoo.test', [physicalItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
        shopper,
      );
      const response = await tryNativeAdminOrders(
        fulfillRequest('/api/v1/admin/orders/ord-ship-mail/fulfill', { carrier: '顺丰速运', trackingNumber: 'SF1234567890', note: '换货补发' }),
        env,
        async () => new Response('{}'),
      );
      expect(response?.status).toBe(200);
      expect(env.mailed).toHaveLength(1);
      expect(env.mailed[0]).toMatchObject({ orderId: 'ord-ship-mail', recipient: 'shopper@jiffoo.test', messageType: 'shipment.shipped' });
      expect(String(env.mailed[0]!.text)).toContain('SF1234567890');
    });

    it('queues nothing when the order has no customer address to write to', async () => {
      processBossPaidOrder.mockResolvedValue({ placed: 1, skipped: false });
      const env = fakeEnv(
        [{ id: 'ord-no-user', user_id: 'u-gone', payload: nativeCheckoutPayload('ord-no-user', 'u-gone', 'gone@jiffoo.test', [esimItem], 'PENDING'), source_updated_at: '2026-10-01T00:00:00Z' }],
        [],
      );
      const response = await tryNativeAdminOrders(fulfillRequest('/api/v1/admin/orders/ord-no-user/fulfill', { note: 'x' }), env, async () => new Response('{}'));
      // The order is still issued; only the mail has nowhere to go.
      expect(response?.status).toBe(200);
      expect(env.mailed).toHaveLength(0);
    });
  });
});
