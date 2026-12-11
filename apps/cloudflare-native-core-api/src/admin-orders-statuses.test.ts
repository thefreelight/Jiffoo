import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The list under test reads orders only. The auth chain and the fulfilment
// path bring worker-only modules along; what is real here is the database:
// a group of statuses is matched in SQL, and only a real SQLite shows
// whether the names came through as they were sent.
const authenticateNativeAdmin = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin }));
vi.mock('./boss-orders', () => ({ processBossPaidOrder: vi.fn() }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { tryNativeAdminOrders } = await import('./admin-orders');
const { parseOrderStatuses } = await import('../../../packages/shared/src/domain/orders');

interface Statement { sql: string; args: unknown[] }

const migrations = resolve(import.meta.dirname, '../migrations');
const isQuery = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);

// Minimal faithful D1 surface over node:sqlite, as the other real-database
// suites in this directory build it.
function d1(sqlite: DatabaseSync) {
  const execute = (bound: Statement) => ({
    sql: bound.sql,
    args: bound.args,
    first: async <T,>() => (isQuery(bound.sql) ? (sqlite.prepare(bound.sql).get(...bound.args) ?? null) as T | null : null),
    all: async <T,>() => ({ success: true, results: sqlite.prepare(bound.sql).all(...bound.args) as T[], meta: {} }),
    run: async () => ({ success: true, results: [], meta: { changes: Number(sqlite.prepare(bound.sql).run(...bound.args).changes) } }),
  });
  const prepare = (sql: string) => {
    const base = execute({ sql, args: [] });
    return { ...base, bind: (...args: unknown[]) => execute({ sql, args }) };
  };
  return { DB: { prepare } };
}

function openDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  return sqlite;
}

const OWNER = 'u-owner';

function seed(sqlite: DatabaseSync, id: string, status: string) {
  const payload = JSON.stringify({ id, userId: OWNER, status, totalAmount: 4.9, currency: 'USD', items: [], createdAt: '2026-12-01T00:00:00.000Z' });
  sqlite.prepare(`INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at)
    VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(id, OWNER, status, id.toLowerCase(), payload);
  sqlite.prepare(`INSERT INTO native_order_metadata (order_id, user_id, total_amount) VALUES (?1, ?2, 4.9)`).run(id, OWNER);
}

const ACTOR = { id: 'u-admin', email: 'admin@example.com', username: 'admin', role: 'ADMIN' };

async function list(sqlite: DatabaseSync, query = '') {
  const response = await tryNativeAdminOrders(
    new Request(`https://api.example/api/v1/admin/orders${query ? `?${query}` : ''}`),
    d1(sqlite),
  );
  const body = (await response?.json()) as { success: boolean; data?: { items?: Array<{ id: string }>; total?: number; totalPages?: number }; error?: { code: string; message?: string } };
  return { status: response?.status ?? 0, ids: (body.data?.items ?? []).map((item) => item.id).sort(), total: body.data?.total, error: body.error };
}

// One order in each status a store's orders page counts, and one in the status no figure of it names.
function store() {
  const sqlite = openDatabase();
  sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at)
    VALUES (?1, 'owner@example.com', 'owner', 'USER', 'salt', 'hash', '2026-12-01T00:00:00Z')`).run(OWNER);
  seed(sqlite, 'o-pending', 'PENDING');
  seed(sqlite, 'o-paid', 'PAID');
  seed(sqlite, 'o-processing', 'PROCESSING');
  seed(sqlite, 'o-delivered', 'DELIVERED');
  seed(sqlite, 'o-completed', 'COMPLETED');
  seed(sqlite, 'o-cancelled', 'CANCELLED');
  seed(sqlite, 'o-shipped', 'SHIPPED');
  return sqlite;
}

beforeEach(() => {
  authenticateNativeAdmin.mockReset();
  authenticateNativeAdmin.mockResolvedValue(ACTOR);
});

describe('admin orders — a group of statuses (a real database)', () => {
  it('lists every order when no status and no group is asked for', async () => {
    expect(await list(store())).toEqual({
      status: 200,
      ids: ['o-cancelled', 'o-completed', 'o-delivered', 'o-paid', 'o-pending', 'o-processing', 'o-shipped'],
      total: 7,
      error: undefined,
    });
  });

  it('reads the two statuses a "completed" figure counts as one list', async () => {
    expect(await list(store(), 'statuses=COMPLETED%2CDELIVERED')).toMatchObject({
      status: 200,
      ids: ['o-completed', 'o-delivered'],
      total: 2,
    });
  });

  it("reads the two a 'to ship' figure counts, and each of them on its own when asked for alone", async () => {
    expect(await list(store(), 'statuses=PAID%2CPROCESSING')).toMatchObject({ status: 200, ids: ['o-paid', 'o-processing'] });
    expect(await list(store(), 'statuses=PAID')).toMatchObject({ status: 200, ids: ['o-paid'] });
  });

  it('takes the names in any letter case, with the spaces around them, and names an order once however often it is named', async () => {
    expect(await list(store(), 'statuses=delivered%2C%20completed%2CDELIVERED')).toMatchObject({ status: 200, ids: ['o-completed', 'o-delivered'] });
  });

  it('narrows the search, the kind and the period it is combined with', async () => {
    const sqlite = store();
    expect(await list(sqlite, 'statuses=COMPLETED%2CDELIVERED%2CPAID&search=o-paid')).toMatchObject({ status: 200, ids: ['o-paid'] });
    expect(await list(sqlite, 'statuses=COMPLETED%2CDELIVERED&search=o-shipped')).toMatchObject({ status: 200, ids: [], total: 0 });
    expect(await list(sqlite, 'statuses=COMPLETED%2CDELIVERED&kind=gift')).toMatchObject({ status: 200, ids: [] });
    expect(await list(sqlite, 'statuses=COMPLETED%2CDELIVERED&createdFrom=2026-12-01&createdTo=2026-12-01')).toMatchObject({ status: 200, ids: ['o-completed', 'o-delivered'] });
    expect(await list(sqlite, 'statuses=COMPLETED%2CDELIVERED&createdFrom=2027-01-01&createdTo=2027-01-31')).toMatchObject({ status: 200, ids: [] });
  });

  it('counts and pages over the group, not over every order', async () => {
    const sqlite = store();
    const first = await list(sqlite, 'statuses=PAID%2CPROCESSING%2CCOMPLETED&limit=2&page=1');
    expect(first).toMatchObject({ status: 200, total: 3 });
    expect(first.ids.length).toBe(2);
    const page2 = await list(sqlite, 'statuses=PAID%2CPROCESSING%2CCOMPLETED&limit=2&page=2');
    expect(page2.ids.length).toBe(1);
    expect(page2.ids[0]).not.toBe(first.ids[0]);
  });

  it('keeps reading a list over one status under its own name', async () => {
    expect(await list(store(), 'status=DELIVERED')).toMatchObject({ status: 200, ids: ['o-delivered'] });
  });

  it.each([
    ['statuses=COMPLETED&status=PAID', 'status and statuses cannot be used together'],
    ['statuses=%2C%2C', 'statuses must name 1 to 8 order statuses, separated by commas'],
    ['statuses=PENDING%2CPAID%2CPROCESSING%2CCOMPLETED%2CSHIPPED%2CDELIVERED%2CCANCELLED%2CREFUNDED%2CPAID', 'statuses must name 1 to 8 order statuses, separated by commas'],
    ['statuses=COMPLETE', 'statuses must be one of: PENDING, PAID, PROCESSING, COMPLETED, SHIPPED, DELIVERED, CANCELLED, REFUNDED'],
    ['statuses=COMPLETED%2Cdone', 'statuses must be one of: PENDING, PAID, PROCESSING, COMPLETED, SHIPPED, DELIVERED, CANCELLED, REFUNDED'],
  ])('refuses %s before reading any order', async (query, message) => {
    expect(await list(store(), query)).toMatchObject({ status: 400, ids: [], error: { code: 'VALIDATION_ERROR', message } });
  });
});

describe('a group of statuses, read from the query', () => {
  it('is no filter at all when nothing is asked for', () => {
    expect(parseOrderStatuses(null, null)).toEqual({ statuses: null, error: null });
    expect(parseOrderStatuses('', undefined)).toEqual({ statuses: null, error: null });
  });

  it('gives the names back each once, in the order they came', () => {
    expect(parseOrderStatuses('COMPLETED,DELIVERED', null)).toEqual({ statuses: ['COMPLETED', 'DELIVERED'], error: null });
    expect(parseOrderStatuses(' delivered , COMPLETED , delivered ', null)).toEqual({ statuses: ['DELIVERED', 'COMPLETED'], error: null });
  });

  it('is refused together with a single status, and for a name that is no order status', () => {
    expect(parseOrderStatuses('PAID', 'PAID').error).toBe('status and statuses cannot be used together');
    expect(parseOrderStatuses('paid', '').error).toBeNull();
    expect(parseOrderStatuses('RETURNED', null).error).toBe('statuses must be one of: PENDING, PAID, PROCESSING, COMPLETED, SHIPPED, DELIVERED, CANCELLED, REFUNDED');
  });
});
