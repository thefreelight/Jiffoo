import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The list under test reads orders only. The auth chain and the fulfilment
// path bring worker-only modules along; what is real here is the database:
// the range is compared in SQL, and only a real SQLite shows where its two
// ends fall.
const authenticateNativeAdmin = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin }));
vi.mock('./boss-orders', () => ({ processBossPaidOrder: vi.fn() }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { tryNativeAdminOrders } = await import('./admin-orders');
const { parseOrderCreatedRange } = await import('../../../packages/shared/src/domain/orders');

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

function seed(sqlite: DatabaseSync, id: string, status: string, createdAt: string | null, extra: Record<string, unknown> = {}) {
  const payload = JSON.stringify({ id, userId: OWNER, status, totalAmount: 4.9, currency: 'USD', items: [], ...(createdAt ? { createdAt } : {}), ...extra });
  sqlite.prepare(`INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at)
    VALUES (?1, ?2, ?3, ?4, ?5, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`).run(id, OWNER, status, `${id} ${String(extra.customerName ?? '')}`, payload);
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

beforeEach(() => {
  authenticateNativeAdmin.mockReset();
  authenticateNativeAdmin.mockResolvedValue(ACTOR);
});

describe('admin orders — the creation-time range (a real database)', () => {
  function store() {
    const sqlite = openDatabase();
    sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at)
      VALUES (?1, 'owner@example.com', 'owner', 'USER', 'salt', 'hash', '2026-12-01T00:00:00Z')`).run(OWNER);
    seed(sqlite, 'o-before', 'PAID', '2026-11-30T15:59:59.999Z');
    seed(sqlite, 'o-first', 'PENDING', '2026-12-01T00:00:00.000Z');
    seed(sqlite, 'o-offset', 'PAID', '2026-12-16T09:30:00+08:00');
    seed(sqlite, 'o-last', 'PAID', '2026-12-31T23:59:59.999Z');
    seed(sqlite, 'o-after', 'PAID', '2027-01-01T00:00:00.000Z');
    seed(sqlite, 'o-unreadable', 'PAID', 'not-a-time');
    seed(sqlite, 'o-missing', 'PAID', null);
    return sqlite;
  }

  it('lists every order when no range is asked for, the ones without a readable time included', async () => {
    expect(await list(store())).toEqual({
      status: 200,
      ids: ['o-after', 'o-before', 'o-first', 'o-last', 'o-missing', 'o-offset', 'o-unreadable'],
      total: 7,
      error: undefined,
    });
  });

  it('reads two calendar days as whole UTC days, both ends included', async () => {
    expect(await list(store(), 'createdFrom=2026-12-01&createdTo=2026-12-31')).toMatchObject({
      status: 200,
      ids: ['o-first', 'o-last', 'o-offset'],
      total: 3,
    });
  });

  it('keeps the instants at both ends and drops the ones a millisecond outside', async () => {
    expect(await list(store(), 'createdFrom=2026-12-01T00%3A00%3A00.000Z&createdTo=2026-12-31T23%3A59%3A59.999Z')).toMatchObject({
      status: 200,
      ids: ['o-first', 'o-last', 'o-offset'],
    });
  });

  it('reads a time written with an offset as the moment it names', async () => {
    // o-offset is 2026-12-16T01:30:00Z: inside a UTC day, outside the same local day sent as an instant.
    expect(await list(store(), 'createdFrom=2026-12-16T00%3A00%3A00Z&createdTo=2026-12-16T23%3A59%3A59Z')).toMatchObject({ status: 200, ids: ['o-offset'] });
    expect(await list(store(), 'createdFrom=2026-12-16T02%3A00%3A00Z&createdTo=2026-12-16T23%3A59%3A59Z')).toMatchObject({ status: 200, ids: [] });
  });

  it('takes the bounds an interface worked out in the merchant\u2019s own zone (a December in UTC+8)', async () => {
    expect(await list(store(), 'createdFrom=2026-11-30T16%3A00%3A00.000Z&createdTo=2026-12-31T15%3A59%3A59.999Z')).toMatchObject({
      status: 200,
      ids: ['o-first', 'o-offset'],
      total: 2,
    });
  });

  it('narrows the status and the search it is combined with', async () => {
    const sqlite = store();
    expect(await list(sqlite, 'status=PAID&createdFrom=2026-12-01&createdTo=2026-12-31')).toMatchObject({ status: 200, ids: ['o-last', 'o-offset'] });
    expect(await list(sqlite, 'status=PENDING&createdFrom=2026-12-01&createdTo=2026-12-31')).toMatchObject({ status: 200, ids: ['o-first'] });
    seed(sqlite, 'o-named', 'PAID', '2026-12-10T00:00:00.000Z', { customerName: 'zhangsan' });
    expect(await list(sqlite, 'search=zhangsan&createdFrom=2026-12-01&createdTo=2026-12-31')).toMatchObject({ status: 200, ids: ['o-named'] });
    expect(await list(sqlite, 'search=zhangsan&createdFrom=2027-01-01&createdTo=2027-01-31')).toMatchObject({ status: 200, ids: [], total: 0 });
  });

  it('counts and pages over the range, not over every order', async () => {
    const sqlite = store();
    const first = await list(sqlite, 'createdFrom=2026-12-01&createdTo=2026-12-31&limit=2&page=1');
    expect(first).toMatchObject({ status: 200, total: 3 });
    expect(first.ids.length).toBeGreaterThan(0);
    const page2 = await list(sqlite, 'createdFrom=2026-12-01&createdTo=2026-12-31&limit=2&page=2');
    expect(page2.ids.length).toBe(1);
    expect(page2.ids[0]).not.toBe(first.ids[0]);
  });

  it.each([
    ['createdFrom=2026-12-01', 'createdFrom and createdTo are required together'],
    ['createdTo=2026-12-31', 'createdFrom and createdTo are required together'],
    ['createdFrom=12%2F01%2F2026&createdTo=2026-12-31', 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset'],
    ['createdFrom=2026-12-01T00%3A00%3A00&createdTo=2026-12-31', 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset'],
    ['createdFrom=2026-02-30&createdTo=2026-12-31', 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset'],
    ['createdFrom=2027-01-01&createdTo=2026-12-31', 'createdFrom must not be after createdTo'],
  ])('refuses %s before reading any order', async (query, message) => {
    expect(await list(store(), query)).toMatchObject({ status: 400, ids: [], error: { code: 'VALIDATION_ERROR', message } });
  });
});

describe('the creation-time range, read from two query values', () => {
  it('is no range at all when both are absent or empty', () => {
    expect(parseOrderCreatedRange(null, null)).toEqual({ range: null, error: null });
    expect(parseOrderCreatedRange('', undefined)).toEqual({ range: null, error: null });
  });

  it('returns two canonical instants whatever form they came in', () => {
    expect(parseOrderCreatedRange('2026-12-01', '2026-12-31')).toEqual({ range: { createdFrom: '2026-12-01T00:00:00.000Z', createdTo: '2026-12-31T23:59:59.999Z' }, error: null });
    expect(parseOrderCreatedRange('2026-12-01T08:00:00+08:00', '2026-12-31T23:59:59Z')).toEqual({ range: { createdFrom: '2026-12-01T00:00:00.000Z', createdTo: '2026-12-31T23:59:59.000Z' }, error: null });
    expect(parseOrderCreatedRange('2026-12-01', '2026-12-01')).toEqual({ range: { createdFrom: '2026-12-01T00:00:00.000Z', createdTo: '2026-12-01T23:59:59.999Z' }, error: null });
  });

  it('refuses a day that is not in its calendar, in either position, and offers no range then', () => {
    expect(parseOrderCreatedRange('2026-04-31', '2026-05-01')).toEqual({
      range: null,
      error: 'createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset',
    });
    expect(parseOrderCreatedRange('2026-02-01', '2026-02-30').error).toBe('createdFrom and createdTo must each be a calendar day (YYYY-MM-DD) or an ISO 8601 date-time with its offset');
  });
});
