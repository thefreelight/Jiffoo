import { beforeEach, describe, expect, it, vi } from 'vitest';

// The sweep queues the customer's install mail through the outbox, which
// imports the SMTP transport; that one talks to a Cloudflare-only socket
// module that does not load under vitest. The outbox itself is real.
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { bossClientOrderRef, processBossPaidOrder, syncBossOrderStatuses } = await import('./boss-orders');
const { qrPng } = await import('./qr-png');

type LineStatus = 'pending' | 'created' | 'completed' | 'failed' | 'unverified';

interface LineRow {
  id: string;
  order_id: string;
  line_item_id: string;
  status: LineStatus;
  boss_order_no: string | null;
  boss_odoo_order_name: string | null;
  error: string | null;
  payload_json: string;
}

const metadata = { user_id: 'user-1', payment_status: 'PAID' };
const orderSnapshot = {
  payload: JSON.stringify({
    id: 'ord_1',
    customerEmail: 'buyer@example.com',
    shippingAddress: { name: 'Jordan Buyer' },
  }),
};
const bossProductSnapshot = {
  status_code: 200,
  payload: JSON.stringify({
    success: true,
    data: {
      id: 'boss-HKMO-1GB-7D',
      name: 'HK/MO 1GB 7D',
      typeData: { provider: 'boss', esim: { bossOdooId: 4242, defaultCode: 'HKMO-1GB-7D' } },
    },
  }),
};
const plainProductSnapshot = {
  status_code: 200,
  payload: JSON.stringify({
    success: true,
    data: { id: 'bokmoo-card', name: 'BOKMOO card', typeData: { provider: 'native' } },
  }),
};
const items = [
  { id: 'line-1', product_id: 'boss-HKMO-1GB-7D', quantity: 1, payload: '{}' },
];

function bossOk(data: Record<string, unknown>): Response {
  return new Response(JSON.stringify({ resultCode: '10000', resultMsg: 'ok', data }), { status: 200 });
}

function bossBusinessError(): Response {
  return new Response(JSON.stringify({ resultCode: '10001', resultMsg: 'insufficient stock' }), { status: 200 });
}

/** The eSIMs a BOSS line's records name: on the placement record and on the status poll. */
function iccidsOf(payloadJson: string): string[] {
  try {
    const payload = JSON.parse(payloadJson) as { bossOrder?: { iccid?: unknown }; lastStatusRecord?: { iccid?: unknown } };
    return [payload.bossOrder?.iccid, payload.lastStatusRecord?.iccid].filter((iccid): iccid is string => typeof iccid === 'string');
  } catch {
    return [];
  }
}

function makeDb(options: {
  metadata?: { user_id: string; payment_status: string } | null;
  items?: Array<{ id: string; product_id: string; quantity: number; payload: string }>;
  productSnapshot?: Record<string, unknown> | null;
  orderSnapshot?: Record<string, unknown>;
  lines?: LineRow[];
  /** The customer's address as the outbox's recipient lookup would find it; null = no address. */
  recipientEmail?: string | null;
  /** Lines of other orders, as the lookup for an eSIM's install code would find them (read as the query's WHERE clause reads them). */
  earlierLines?: Array<{ order_id: string; user_id: string; payload_json: string }>;
  /** True when the mail outbox refuses every insert. */
  mailInsertFails?: boolean;
} = {}) {
  const metadataRow = options.metadata === undefined ? metadata : options.metadata;
  const productSnapshotRow = options.productSnapshot === undefined ? bossProductSnapshot : options.productSnapshot;
  const orderSnapshotRow = options.orderSnapshot === undefined ? orderSnapshot : options.orderSnapshot;
  const lines: LineRow[] = options.lines ?? [];
  const recipientEmail = options.recipientEmail === undefined ? 'buyer@example.com' : options.recipientEmail;
  const snapshotUpdates: Array<{ sql: string; values: unknown[] }> = [];
  // Every mail the outbox is asked to queue, by what its INSERT binds.
  const mailed: Array<Record<string, string>> = [];
  // A statement, bound or not — real D1 lets `prepare(sql).first()` run
  // without a bind, and the outbox's site-name lookup does exactly that.
  const db = {
    prepare: vi.fn((sql: string) => {
      const statement = (values: unknown[]) => ({
        sql,
        values,
        bind: vi.fn((...next: unknown[]) => statement(next)),
        first: vi.fn(async () => {
          // The outbox's recipient lookup (metadata joined to users), before
          // the bare metadata read below — it is the more specific SQL.
          if (sql.includes('JOIN native_users users')) {
            return recipientEmail && metadataRow ? { email: recipientEmail, user_id: metadataRow.user_id } : null;
          }
          if (sql.includes('FROM native_order_metadata')) return metadataRow;
          if (sql.includes('FROM native_order_snapshots')) return orderSnapshotRow;
          if (sql.includes('FROM core_api_snapshots')) return productSnapshotRow;
          if (sql.includes('COUNT(*)') && sql.includes('FROM native_boss_order_lines')) {
            return { n: lines.filter((line) => line.order_id === values[0] && line.status !== 'completed').length };
          }
          if (sql.includes('FROM native_boss_order_lines')) {
            return lines.find((line) => line.order_id === values[0] && line.line_item_id === values[1]) ?? null;
          }
          return null;
        }),
        all: vi.fn(async () => {
          if (sql.includes('FROM native_order_items')) return { results: options.items ?? [] };
          if (sql.includes('FROM native_boss_order_lines') && sql.includes('order_id != ?2')) {
            // The buyer's other lines that issued this eSIM: user_id, the order asking, and the eSIM are the three binds.
            const [userId, askingOrder, iccid] = values.map(String);
            return {
              results: (options.earlierLines ?? []).filter((line) => line.user_id === userId && line.order_id !== askingOrder
                && iccidsOf(line.payload_json).includes(iccid)),
            };
          }
          if (sql.includes('FROM native_boss_order_lines')) {
            // The sweep reads the lines still open on a placed order; the
            // issued mail reads every line of the order, whatever its status.
            if (sql.includes('ORDER BY id')) {
              return { results: lines.filter((line) => line.order_id === String(values[0])) };
            }
            return { results: lines.filter((line) => line.status === 'created' && line.boss_order_no) };
          }
          return { results: [] };
        }),
        run: vi.fn(async () => {
          if (sql.includes('INSERT INTO native_email_outbox')) {
            if (options.mailInsertFails) throw new Error('mail outbox is unavailable');
            // The seventh and eighth values are the text and the HTML body.
            const [id, dedupeKey, messageType, orderId, recipient, subject, text, html] = values as string[];
            mailed.push({ id, dedupeKey, messageType, orderId, recipient, subject, text, html });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('INSERT INTO native_boss_order_lines')) {
            lines.push({
              id: String(values[0]),
              order_id: String(values[1]),
              line_item_id: String(values[2]),
              status: 'pending',
              boss_order_no: null,
              boss_odoo_order_name: null,
              error: null,
              payload_json: '{}',
            });
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE native_boss_order_lines')) {
            // Updates key either by (order_id, line_item_id) — last two binds —
            // or by id — last bind (unverified/pending/completed/payload paths).
            const line = sql.includes('WHERE order_id')
              ? lines.find((candidate) => candidate.order_id === String(values[values.length - 2])
                && candidate.line_item_id === String(values[values.length - 1]))
              : lines.find((candidate) => candidate.id === String(values[values.length - 1]));
            if (line) {
              if (sql.includes("status = 'unverified'")) {
                line.status = 'unverified';
                line.error = String(values[0]);
              } else if (/status = \?\d+,\s*boss_order_no/.test(sql)) {
                // Placement stores 'created' or 'failed' depending on the
                // upstream outcome BOSS reports inline.
                line.status = String(values[0]) as LineStatus;
                line.boss_order_no = String(values[1]);
                line.boss_odoo_order_name = values[2] === null ? null : String(values[2]);
                line.error = values[3] === null ? null : String(values[3]);
                line.payload_json = String(values[4]);
              } else if (sql.includes("status = 'failed'")) {
                line.status = 'failed';
                line.error = String(values[0]);
              } else if (sql.includes("status = 'completed'")) {
                line.status = 'completed';
                line.payload_json = String(values[0]);
              } else if (sql.includes("status = 'pending'")) {
                line.status = 'pending';
                line.error = null;
              } else {
                line.payload_json = String(values[0]);
              }
            }
            return { success: true, meta: { changes: 1 } };
          }
          if (sql.includes('UPDATE native_order_snapshots')) {
            snapshotUpdates.push({ sql, values });
            return { success: true, meta: { changes: 1 } };
          }
          return { success: true, meta: { changes: 0 } };
        }),
      });
      return statement([]);
    }),
  };
  return { db, lines, snapshotUpdates, mailed };
}

const env = (db: unknown, apiKey = 'boss-key') => ({ DB: db, JWT_SECRET: 'jwt', BOSS_API_KEY: apiKey }) as never;

describe('BOSS paid-order fulfillment', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('skips cleanly when the BOSS API key is not configured', async () => {
    const { db } = makeDb();
    await expect(processBossPaidOrder(env(db, ''), 'ord_1', 'evt_1')).rejects.toThrow('BOSS_NOT_CONFIGURED');
    await expect(processBossPaidOrder({ DB: db, JWT_SECRET: 'jwt' } as never, 'ord_1', 'evt_1')).rejects.toThrow('BOSS_NOT_CONFIGURED');
  });

  it('treats orders without BOSS-managed lines as legitimate non-targets', async () => {
    const { db } = makeDb({ productSnapshot: plainProductSnapshot });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_1')).rejects.toThrow('BOSS_ORDER_NOT_ELIGIBLE');
  });

  it('refuses an unpaid order on its own, and orders it only when an administrator fulfils it by hand', async () => {
    const fetchMock = vi.fn(async () => bossOk({ orderNo: 'BOSS-M1', odooOrderName: 'S00124', status: 'CREATED', amount: 4.9, productName: 'SG 1GB 7D', quantity: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    const unpaid = { user_id: 'user-1', payment_status: 'PENDING' };
    // The automated paths call it as they always did: an unpaid order is not a target.
    const refused = makeDb({ items, metadata: unpaid });
    await expect(processBossPaidOrder(env(refused.db), 'ord_1', 'evt_1')).rejects.toThrow('BOSS_ORDER_NOT_PAID');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(refused.lines).toHaveLength(0);
    // The manual fulfil says so explicitly, and the eSIM is ordered upstream.
    const manual = makeDb({ items, metadata: unpaid });
    const result = await processBossPaidOrder(env(manual.db), 'ord_1', 'admin-fulfill-evt', { manual: true });
    expect(result).toEqual({ placed: 1, skipped: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(manual.lines).toHaveLength(1);
    expect(manual.lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-M1' });
    // The payment record is never rewritten: the order stays what it was, only the eSIM is issued.
    expect(manual.metadataUpdates ?? []).toHaveLength(0);
  });

  it('places a BOSS order for a paid eSIM line and records the orderNo', async () => {
    const fetchMock = vi.fn(async () => bossOk({ orderNo: 'BOSS-1', odooOrderName: 'S00123', status: 'CREATED', amount: 4.9, productName: 'HK/MO 1GB 7D', quantity: 1 }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({ items });
    const result = await processBossPaidOrder(env(db), 'ord_1', 'evt_1');
    expect(result).toEqual({ placed: 1, skipped: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(String(url)).toContain('/bs/openapi/order/create');
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    expect(body).toMatchObject({
      productOdooId: 4242,
      quantity: 1,
      customerName: 'Jordan Buyer',
      remark: 'ord_1/line-1',
      clientOrderRef: 'ord_1/line-1',
    });
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: 'S00123' });
    // Nothing pinned at checkout → BOSS allocates a fresh profile.
    expect(body).not.toHaveProperty('iccid');
  });

  it('tops up the eSIM the buyer pinned at checkout instead of allocating a new one', async () => {
    const fetchMock = vi.fn(async () => bossOk({ orderNo: 'BOSS-1', odooOrderName: 'S00123', status: 'INVOICED', upstreamStatus: 'DONE', iccid: '76010150' }));
    vi.stubGlobal('fetch', fetchMock);
    // native_order_items.payload is the checkout item stored as a JSON string.
    const { db } = makeDb({
      items: [{ id: 'line-1', product_id: 'boss-HKMO-1GB-7D', quantity: 1, payload: JSON.stringify({ fulfillmentData: { esimIccid: '76010150' } }) }],
    });
    await processBossPaidOrder(env(db), 'ord_1', 'evt_1');
    const [, init] = fetchMock.mock.calls[0]!;
    expect(JSON.parse(String(init!.body))).toMatchObject({ iccid: '76010150', userId: 'user-1' });
  });

  it('marks the line failed when BOSS accepts the order but provisioning fails inline', async () => {
    const fetchMock = vi.fn(async () => bossOk({
      orderNo: 'BOSS-3', odooOrderName: 'S00125', status: 'INVOICED',
      upstreamStatus: 'FAILED', upstreamMsg: 'SIM 库存为空：无 iccid 且无可分配新卡',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({ items });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_1')).resolves.toEqual({ placed: 0, skipped: false });
    // A failed line (not 'created') is what lets admin redeliver re-drive it.
    expect(lines[0]).toMatchObject({ status: 'failed', boss_order_no: 'BOSS-3' });
    expect(lines[0]!.error).toContain('SIM 库存为空');
  });

  it('is idempotent when the line was already fulfilled on a prior attempt', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { db } = makeDb({
      items,
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    const result = await processBossPaidOrder(env(db), 'ord_1', 'evt_2');
    expect(result).toEqual({ placed: 0, skipped: false });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('parks unresolved creates as unverified instead of re-ordering', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      items,
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'pending', boss_order_no: null, boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_2')).rejects.toThrow('BOSS_ORDER_UNVERIFIED');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(lines[0]!.status).toBe('unverified');
  });

  it('re-drives a line that previously failed upstream', async () => {
    const fetchMock = vi.fn(async () => bossOk({ orderNo: 'BOSS-2', odooOrderName: 'S00124', status: 'CREATED' }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      items,
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'failed', boss_order_no: null, boss_odoo_order_name: null, error: 'BOSS create failed: HTTP 500', payload_json: '{}' }],
    });
    const result = await processBossPaidOrder(env(db), 'ord_1', 'evt_2');
    expect(result).toEqual({ placed: 1, skipped: false });
    expect(lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-2', error: null });
  });

  it('marks the line failed and rethrows when BOSS rejects the order', async () => {
    const fetchMock = vi.fn(async () => bossBusinessError());
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({ items });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_1')).rejects.toThrow('business error 10001');
    expect(lines[0]).toMatchObject({ status: 'failed' });
    expect(lines[0]!.error).toContain('10001');
  });

  /** The reference of every create the mock was asked for, in order. */
  const referencesOf = (fetchMock: ReturnType<typeof vi.fn>) =>
    fetchMock.mock.calls.map(([, init]) => (JSON.parse(String((init as RequestInit | undefined)?.body)) as { clientOrderRef?: string }).clientOrderRef);

  it('places the line under one reference, so the retry of a call whose answer was lost cannot order it twice', async () => {
    // The first call is cut off before its answer arrives; the platform placed the order all the same,
    // and answers the retry with that order.
    const placed = { orderNo: 'BOSS-1', odooOrderName: 'S00123', status: 'INVOICED', upstreamStatus: 'DONE', iccid: '76010150' };
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => { throw new TypeError('fetch failed'); })
      .mockImplementationOnce(async () => bossOk({ ...placed, replayed: true }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({ items });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_1')).rejects.toThrow('fetch failed');
    expect(lines[0]).toMatchObject({ status: 'failed', boss_order_no: null });
    // The retry of the event, or an administrator's redeliver: the same reference.
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_2')).resolves.toEqual({ placed: 1, skipped: false });
    expect(referencesOf(fetchMock)).toEqual(['ord_1/line-1', 'ord_1/line-1']);
    expect(lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-1' });
  });

  it('places the line under a new reference once the platform has answered with a failed order', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => bossOk({ orderNo: 'BOSS-3', odooOrderName: 'S00125', status: 'INVOICED', upstreamStatus: 'FAILED', upstreamMsg: 'SIM inventory empty' }))
      .mockImplementationOnce(async () => bossOk({ orderNo: 'BOSS-4', odooOrderName: 'S00126', status: 'INVOICED', upstreamStatus: 'DONE' }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({ items });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'evt_1')).resolves.toEqual({ placed: 0, skipped: false });
    // The failed order is not to be answered again: a redeliver orders the line afresh, under a reference of its own.
    await expect(processBossPaidOrder(env(db), 'ord_1', 'admin-redeliver-1')).resolves.toEqual({ placed: 1, skipped: false });
    expect(referencesOf(fetchMock)).toEqual(['ord_1/line-1', 'ord_1/line-1/BOSS-3']);
    expect(lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-4' });
  });

  it('keeps the new reference of a redeliver across the retries of a call whose answer was lost', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => { throw new TypeError('fetch failed'); })
      .mockImplementationOnce(async () => bossOk({ orderNo: 'BOSS-4', odooOrderName: 'S00126', status: 'INVOICED', upstreamStatus: 'DONE' }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      items,
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'failed', boss_order_no: 'BOSS-3', boss_odoo_order_name: null, error: 'BOSS upstream FAILED: SIM inventory empty', payload_json: '{}' }],
    });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'admin-redeliver-1')).rejects.toThrow('fetch failed');
    // The line still names the order that failed, so the retry is placed under the same new reference.
    expect(lines[0]).toMatchObject({ status: 'failed', boss_order_no: 'BOSS-3' });
    await expect(processBossPaidOrder(env(db), 'ord_1', 'admin-redeliver-2')).resolves.toEqual({ placed: 1, skipped: false });
    expect(referencesOf(fetchMock)).toEqual(['ord_1/line-1/BOSS-3', 'ord_1/line-1/BOSS-3']);
    expect(lines[0]).toMatchObject({ status: 'created', boss_order_no: 'BOSS-4' });
  });

  it('names a reference within the length the platform accepts, and never the same for two attempts after failures', () => {
    expect(bossClientOrderRef('ord_1', 'line-1', null)).toBe('ord_1/line-1');
    expect(bossClientOrderRef('ord_1', 'line-1', 'BOSS-3')).toBe('ord_1/line-1/BOSS-3');
    const longOrder = `ord_${'x'.repeat(200)}`;
    const first = bossClientOrderRef(longOrder, 'line-1', 'QW-20260000-0002');
    const second = bossClientOrderRef(longOrder, 'line-1', 'QW-20260000-0003');
    // The number of the order that failed is kept whole: it is what tells two attempts apart.
    expect(first.length).toBeLessThanOrEqual(128);
    expect(first.endsWith('/QW-20260000-0002')).toBe(true);
    expect(second.length).toBeLessThanOrEqual(128);
    expect(first).not.toBe(second);
  });
});

describe('BOSS order status sweep', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('marks created lines completed when BOSS reports a terminal status', async () => {
    const fetchMock = vi.fn(async () => bossOk({ found: true, status: 'DELIVERED', iccids: ['8986000'] }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    const result = await syncBossOrderStatuses(env(db));
    expect(result).toEqual({ checked: 1, completed: 1 });
    expect(lines[0]).toMatchObject({ status: 'completed' });
    const payload = JSON.parse(lines[0]!.payload_json) as { lastStatusRecord?: { status?: string } };
    expect(payload.lastStatusRecord?.status).toBe('DELIVERED');
  });

  it('keeps created lines open on non-terminal statuses', async () => {
    const fetchMock = vi.fn(async () => bossOk({ found: true, status: 'PROVISIONING' }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    const result = await syncBossOrderStatuses(env(db));
    expect(result).toEqual({ checked: 1, completed: 0 });
    expect(lines[0]!.status).toBe('created');
  });

  it('completes created lines on upstreamStatus DONE even when the Odoo status is non-terminal', async () => {
    const fetchMock = vi.fn(async () => bossOk({
      found: true, status: 'INVOICED', upstreamStatus: 'DONE', upstreamMsg: 'Dashi addPackage: iccid=76010150', iccid: '76010150',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    const result = await syncBossOrderStatuses(env(db));
    expect(result).toEqual({ checked: 1, completed: 1 });
    expect(lines[0]!.status).toBe('completed');
  });

  it('advances the order to DELIVERED once its last BOSS line completes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => bossOk({ found: true, status: 'INVOICED', upstreamStatus: 'DONE' })));
    const { db, snapshotUpdates } = makeDb({
      orderSnapshot: {
        payload: JSON.stringify({
          id: 'ord_1', status: 'PROCESSING', paymentStatus: 'PAID',
          items: [{ id: 'line-1', productId: 'boss-HKMO-1GB-7D', fulfillmentStatus: 'pending' }],
        }),
      },
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    await syncBossOrderStatuses(env(db));
    expect(snapshotUpdates).toHaveLength(1);
    expect(snapshotUpdates[0]!.values[0]).toBe('DELIVERED');
    expect(JSON.parse(String(snapshotUpdates[0]!.values[1]))).toMatchObject({
      status: 'DELIVERED',
      items: [{ productId: 'boss-HKMO-1GB-7D', fulfillmentStatus: 'delivered' }],
    });
  });

  // The install mail: queued when provisioning completes, carrying the code
  // the storefront's install session would show for the same order.
  describe('the install mail', () => {
    const LPA = 'LPA:1$smdp.example.test$MATCH-1234-ABCD';
    const deliveredSnapshot = {
      payload: JSON.stringify({
        id: 'ord_1', status: 'PROCESSING', paymentStatus: 'PAID', locale: 'zh-CN',
        items: [{ id: 'line-1', productId: 'boss-HKMO-1GB-7D', productName: 'HK/MO 1GB 7D', quantity: 1, fulfillmentStatus: 'pending' }],
      }),
    };
    const createdLine = (payload: Record<string, unknown>) => ({
      id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created' as const, boss_order_no: 'BOSS-1',
      boss_odoo_order_name: null, error: null, payload_json: JSON.stringify(payload),
    });
    const done = () => vi.stubGlobal('fetch', vi.fn(async () => bossOk({ found: true, status: 'INVOICED', upstreamStatus: 'DONE' })));

    it('is queued with the activation code and a QR code once the order is delivered', async () => {
      done();
      // The code as BOSS hands it back at placement: the LPA string, plus its split parts.
      const { db, mailed } = makeDb({ orderSnapshot: deliveredSnapshot, lines: [createdLine({ bossOrder: { activationCode: LPA, smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' } })] });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      const mail = mailed[0]!;
      expect(mail).toMatchObject({ orderId: 'ord_1', recipient: 'buyer@example.com', messageType: 'esim.issued', dedupeKey: 'esim-issued:ord_1' });
      // The code is in the text, so a client that shows no image still lets the customer install.
      expect(mail.text).toContain(LPA);
      expect(mail.text).toContain('HK/MO 1GB 7D');
      // Written for the order's language, and says how to install.
      expect(mail.subject).toContain('eSIM');
      expect(mail.text).toContain('用手机相机扫描邮件中的二维码');
      // The picture is a PNG in a data address — mail clients show that, where
      // they do not show an SVG in one — and it decodes back to the same code,
      // so what the customer scans is what the text says.
      const image = mail.html.match(/<img src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/);
      expect(image, 'the mail carries no PNG QR code').not.toBeNull();
      expect(mail.html).not.toContain('data:image/svg+xml');
      const qr = qrPng(LPA)!;
      const picture = Uint8Array.from(atob(image![1]!), (char) => char.charCodeAt(0));
      expect(picture).toEqual(qr);
      // The code sits right under the picture, for a client that shows no picture.
      expect(mail.html.indexOf('alt="QR code"')).toBeLessThan(mail.html.indexOf(LPA));
    });

    it('finds the code on the status record when the placement record carried none', async () => {
      // The other shape seen in production: the split parts arrive with the
      // status poll, and the LPA string has to be assembled from them.
      vi.stubGlobal('fetch', vi.fn(async () => bossOk({ found: true, status: 'INVOICED', upstreamStatus: 'DONE', smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' })));
      const { db, mailed } = makeDb({ orderSnapshot: deliveredSnapshot, lines: [createdLine({ bossOrder: { iccid: '89000001' } })] });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]!.text).toContain(LPA);
    });

    it('is queued even when no code is known: it says the plan is ready and carries no code — and the order is delivered', async () => {
      done();
      // A top-up answers DONE with the ICCID alone, and nothing else the store may ask holds a code for that eSIM.
      const { db, mailed, snapshotUpdates } = makeDb({ orderSnapshot: deliveredSnapshot, lines: [createdLine({ bossOrder: { iccid: '89000001' } })] });
      await syncBossOrderStatuses(env(db));
      expect(snapshotUpdates).toHaveLength(1);
      expect(snapshotUpdates[0]!.values[0]).toBe('DELIVERED');
      expect(mailed).toHaveLength(1);
      expect(mailed[0]).toMatchObject({ orderId: 'ord_1', recipient: 'buyer@example.com', messageType: 'esim.issued', dedupeKey: 'esim-issued:ord_1' });
      expect(mailed[0]!.text).toContain('HK/MO 1GB 7D');
      expect(mailed[0]!.text).not.toContain('激活码');
      expect(mailed[0]!.html).not.toContain('data:image/png');
    });

    it('carries the code of the eSIM the plan was added to, found on an earlier order of the same buyer', async () => {
      done();
      // The eSIM was issued weeks ago by another order of this buyer; this order only added a plan to it.
      const { db, mailed } = makeDb({
        orderSnapshot: deliveredSnapshot,
        lines: [createdLine({ bossOrder: { iccid: '89000001' } })],
        earlierLines: [{
          order_id: 'ord_0', user_id: 'user-1',
          payload_json: JSON.stringify({ bossOrder: { iccid: '89000001', activationCode: LPA, smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' } }),
        }],
      });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]!.text).toContain(LPA);
      expect(mailed[0]!.html).toContain('data:image/png;base64,');
      // It is the eSIM's code, not a new eSIM: the buyer is told to open the app, and to scan only if that eSIM is not installed yet.
      expect(mailed[0]!.subject).toContain('你的套餐已到账');
      expect(mailed[0]!.text).toContain('打开 App 即可使用');
      expect(mailed[0]!.text).toContain('如果这张 eSIM 还没装到你的设备上');
      expect(mailed[0]!.html).toContain('还没装这张 eSIM？用手机相机扫码安装');
    });

    it('reads the code cached on that earlier order\'s line when its own record carried none', async () => {
      done();
      const { db, mailed } = makeDb({
        orderSnapshot: deliveredSnapshot,
        lines: [createdLine({ bossOrder: { iccid: '89000001' } })],
        earlierLines: [{
          order_id: 'ord_0', user_id: 'user-1',
          payload_json: JSON.stringify({ bossOrder: { iccid: '89000001' }, installCredentials: { iccid: '89000001', lpaString: LPA } }),
        }],
      });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]!.text).toContain(LPA);
    });

    it('never carries a code from another buyer\'s order', async () => {
      done();
      const { db, mailed } = makeDb({
        orderSnapshot: deliveredSnapshot,
        lines: [createdLine({ bossOrder: { iccid: '89000001' } })],
        earlierLines: [{
          order_id: 'ord_other', user_id: 'user-2',
          payload_json: JSON.stringify({ bossOrder: { iccid: '89000001', activationCode: LPA } }),
        }],
      });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]!.text).not.toContain(LPA);
      expect(mailed[0]!.text).not.toContain('MATCH-1234-ABCD');
      expect(mailed[0]!.html).not.toContain('data:image/png');
    });

    it('never carries a code that was cached for another eSIM', async () => {
      done();
      // The earlier order issued this eSIM, but the copy cached on its line is for a different one.
      const { db, mailed } = makeDb({
        orderSnapshot: deliveredSnapshot,
        lines: [createdLine({ bossOrder: { iccid: '89000001' } })],
        earlierLines: [{
          order_id: 'ord_0', user_id: 'user-1',
          payload_json: JSON.stringify({ bossOrder: { iccid: '89000001' }, installCredentials: { iccid: '99999999', lpaString: LPA } }),
        }],
      });
      await syncBossOrderStatuses(env(db));
      expect(mailed).toHaveLength(1);
      expect(mailed[0]!.text).not.toContain(LPA);
    });

    it('does not undo the delivery when the mail cannot be queued', async () => {
      done();
      const { db, mailed, snapshotUpdates } = makeDb({
        orderSnapshot: deliveredSnapshot,
        lines: [createdLine({ bossOrder: { activationCode: LPA, smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' } })],
        mailInsertFails: true,
      });
      await expect(syncBossOrderStatuses(env(db))).resolves.toEqual({ checked: 1, completed: 1 });
      expect(snapshotUpdates).toHaveLength(1);
      expect(snapshotUpdates[0]!.values[0]).toBe('DELIVERED');
      expect(mailed).toHaveLength(0);
    });

    it('is not queued twice when the order is already delivered', async () => {
      done();
      const { db, mailed } = makeDb({
        orderSnapshot: { payload: JSON.stringify({ ...JSON.parse(deliveredSnapshot.payload), status: 'DELIVERED' }) },
        lines: [createdLine({ bossOrder: { activationCode: LPA, smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' } })],
      });
      await syncBossOrderStatuses(env(db));
      // A line already completed is not swept again, so there is no second mail.
      expect(mailed).toHaveLength(0);
    });

    it('is not queued when the customer has no address to write to', async () => {
      done();
      const { db, mailed, snapshotUpdates } = makeDb({
        orderSnapshot: deliveredSnapshot, recipientEmail: null,
        lines: [createdLine({ bossOrder: { activationCode: LPA, smdpAddress: 'smdp.example.test', matchingId: 'MATCH-1234-ABCD' } })],
      });
      await syncBossOrderStatuses(env(db));
      expect(snapshotUpdates).toHaveLength(1);
      expect(mailed).toHaveLength(0);
    });
  });

  it('leaves the order alone while another BOSS line is still open', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => bossOk({ found: true, status: 'INVOICED', upstreamStatus: 'DONE' })));
    const { db, snapshotUpdates } = makeDb({
      orderSnapshot: { payload: JSON.stringify({ id: 'ord_1', status: 'PROCESSING', paymentStatus: 'PAID', items: [] }) },
      lines: [
        { id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' },
        { id: 'boss_line_2', order_id: 'ord_1', line_item_id: 'line-2', status: 'created', boss_order_no: 'BOSS-2', boss_odoo_order_name: null, error: null, payload_json: '{}' },
      ],
    });
    const result = await syncBossOrderStatuses(env(db));
    expect(result).toEqual({ checked: 2, completed: 2 });
    // Both lines finish in the same pass; the order advances exactly once, at the end.
    expect(snapshotUpdates.map((update) => update.values[0])).toEqual(['DELIVERED']);
  });

  it('flips a created line to failed when BOSS reports upstream FAILED', async () => {
    const fetchMock = vi.fn(async () => bossOk({ found: true, status: 'INVOICED', upstreamStatus: 'FAILED', upstreamMsg: 'SIM 库存为空' }));
    vi.stubGlobal('fetch', fetchMock);
    const { db, lines } = makeDb({
      lines: [{ id: 'boss_line_1', order_id: 'ord_1', line_item_id: 'line-1', status: 'created', boss_order_no: 'BOSS-1', boss_odoo_order_name: null, error: null, payload_json: '{}' }],
    });
    const result = await syncBossOrderStatuses(env(db));
    expect(result).toEqual({ checked: 1, completed: 0 });
    expect(lines[0]!.status).toBe('failed');
    expect(lines[0]!.error).toContain('SIM 库存为空');
  });

  it('does nothing when the BOSS API key is not configured', async () => {
    const { db } = makeDb();
    await expect(syncBossOrderStatuses(env(db, ''))).resolves.toEqual({ checked: 0, completed: 0 });
  });
});
