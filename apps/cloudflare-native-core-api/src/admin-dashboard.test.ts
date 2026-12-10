import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it, vi } from 'vitest';

const authenticateNativeAdmin = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin }));

const {
  tryNativeAdminDashboard,
  buildSalesAnalytics,
  dashboardRange,
  paidOrdersCurrency,
  percentChange,
  salesByKind,
  utcDayStart,
  mainCurrency,
  PERIOD_DAYS,
  RANGE_DAYS,
  SERIES_DAYS,
} = await import('./admin-dashboard');

const migrations = resolve(import.meta.dirname, '../migrations');
const DAY_MS = 86_400_000;

afterEach(() => vi.unstubAllGlobals());

const NOW = new Date('2026-11-28T10:30:00Z');
const daysAgo = (days: number) => new Date(new Date('2026-11-28T12:00:00Z').getTime() - days * 86_400_000).toISOString().slice(0, 10);
const row = (days: number, currency: string, orders: number, revenue: number) => ({ day: daysAgo(days), currency, orders, revenue });

/** Answers by the shape of the statement, the way the endpoint uses it. */
function fakeDb(answers: Record<string, unknown>, seen: string[] = []) {
  const prepare = (sql: string) => {
    seen.push(sql);
    const answer = (args: unknown[]) => {
      const pick = (keys: string[]) => keys.find((key) => sql.includes(key));
      const key = pick(['FROM native_admin_memberships WHERE user_id', 'AND substr(migrated_at, 1, 10) >= ?1 AND', 'substr(migrated_at, 1, 10) >= ?1', 'FROM native_users', 'SELECT COUNT(*) AS count FROM native_order_snapshots', 'core_api_snapshots', 'GROUP BY day, currency', 'json_each', 'GROUP BY currency', 'GROUP BY status', 'ORDER BY json_extract(s.payload', 'GROUP BY day.kind, day.currency', 'order_kind IS NOT NULL']);
      if (!key) throw new Error(`fakeDb: unhandled SQL: ${sql.slice(0, 80)}`);
      const value = answers[key];
      if (value === undefined) throw new Error(`fakeDb: no answer for ${key}`);
      return typeof value === 'function' ? (value as (a: unknown[]) => unknown)(args) : value;
    };
    answer.seen = seen;
    const statement = (args: unknown[]) => ({
      first: async () => {
        const value = answer(args) as { first?: unknown } | undefined;
        return value && typeof value === 'object' && 'first' in value ? value.first : null;
      },
      all: async () => {
        const value = answer(args) as { all?: unknown[] } | undefined;
        return { results: value && typeof value === 'object' && 'all' in value ? value.all : [] };
      },
      run: async () => ({}),
    });
    return { ...statement([]), bind: (...args: unknown[]) => statement(args) };
  };
  return { prepare, seen };
}

const dashboardCall = (db: unknown, query = '') =>
  tryNativeAdminDashboard(new Request(`https://api.example/api/v1/admin/dashboard${query}`), { DB: db } as never);
const DEFAULT_RANGE = { from: '2026-10-30', to: '2026-11-28', days: 30, kind: 30 };

describe('admin dashboard figures', () => {
  it('works the two periods and the daily series out of the per-day rows', () => {
    vi.useFakeTimers({ now: NOW });
    try {
      const { series, period } = buildSalesAnalytics([
        row(0, 'USD', 2, 120),
        row(0, 'EUR', 1, 30),
        row(3, 'USD', 1, 50),
        row(40, 'USD', 1, 200),
        row(400, 'USD', 1, 10),
        // Outside the chart window: a back-dated order must not be drawn.
        row(800, 'USD', 1, 999),
      ], dashboardRange(new URLSearchParams(''), NOW), NOW, { current: 1, previous: 1 });
      expect(period).toEqual({
        days: PERIOD_DAYS, currency: 'USD',
        revenue: { current: 170, previous: 200 },
        orders: { current: 4, previous: 1 },
        newCustomers: { current: 1, previous: 1 },
      });
      expect(series).toHaveLength(SERIES_DAYS);
      // The last day: dollars only for revenue, every order for the count.
      expect(series[SERIES_DAYS - 1]).toEqual({ day: '2026-11-28', revenue: 120, orders: 3 });
      expect(series[SERIES_DAYS - 4]).toEqual({ day: '2026-11-25', revenue: 50, orders: 1 });
      expect(series[SERIES_DAYS - 2]).toEqual({ day: '2026-11-27', revenue: 0, orders: 0 });
      expect(series.some((point) => point.revenue === 999)).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps to whole UTC days and compares only against an earlier figure', () => {
    expect(utcDayStart(new Date('2026-11-28T23:59:59Z')).toISOString()).toBe('2026-11-28T00:00:00.000Z');
    expect(utcDayStart(new Date('2026-12-01T00:00:01Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(80, 100)).toBe(-20);
    expect(percentChange(5, 0)).toBeUndefined();
  });

  it('falls back to the platform currency when nothing has been sold in any', () => {
    expect(mainCurrency([{ currency: 'EUR', revenue: 5 }, { currency: 'USD', revenue: 9 }, { currency: null, revenue: 99 }])).toBe('USD');
    expect(mainCurrency([])).toBe('USD');
  });

  it('splits what was paid by kind in the currency of the sales, and before the first sale in that of the paid orders', () => {
    const usd = (kind: string, orders: number, revenue: number) => ({ kind, currency: 'USD', orders, revenue });
    // Orders count in any currency; the amounts only in the one the scope is reported in.
    expect(salesByKind([
      usd('normal', 2, 100), usd('gift', 1, 10), { kind: 'test', currency: 'CNY', orders: 1, revenue: 70 },
      // A kind nobody has heard of is read as a sale, as it is wherever an order is read.
      { kind: null, currency: 'USD', orders: 1, revenue: 5.004 },
    ], 'USD')).toEqual({
      currency: 'USD', normal: { orders: 3, revenue: 105 }, gift: { orders: 1, revenue: 10 }, test: { orders: 1, revenue: 0 },
    });
    expect(salesByKind([], 'USD')).toEqual({ currency: 'USD', normal: { orders: 0, revenue: 0 }, gift: { orders: 0, revenue: 0 }, test: { orders: 0, revenue: 0 } });
    // With a sale in the scope the sales currency stands, whatever else was paid and in what.
    expect(paidOrdersCurrency([{ kind: 'test', currency: 'CNY', orders: 9, revenue: 900 }, usd('normal', 1, 1)], 'USD')).toBe('USD');
    // Before the first sale: the currency of what was paid, which is how a new store sees its test orders.
    expect(paidOrdersCurrency([{ kind: 'test', currency: 'CNY', orders: 1, revenue: 70 }], 'USD')).toBe('CNY');
    expect(paidOrdersCurrency([], 'USD')).toBe('USD');
  });

  it('serves the figures next to the counts it already gave, read off the payment record', async () => {
    vi.useFakeTimers({ now: NOW });
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    try {
      const seen: string[] = [];
      const byKindArgs: unknown[][] = [];
      const response = await dashboardCall(fakeDb({
        'FROM native_admin_memberships WHERE user_id': { first: { role: 'OWNER', status: 'ACTIVE', is_owner: 1, extra_permissions: '[]', revoked_permissions: '[]' } },
        'AND substr(migrated_at, 1, 10) >= ?1 AND': { first: { count: 2 } },
        'substr(migrated_at, 1, 10) >= ?1': { first: { count: 7 } },
        'FROM native_users': { first: { count: 90 } },
        'SELECT COUNT(*) AS count FROM native_order_snapshots': { first: { count: 210 } },
        core_api_snapshots: { first: { payload: JSON.stringify({ data: { items: [{}, {}] } }) } },
        'GROUP BY day, currency': { all: [row(1, 'USD', 1, 40), row(35, 'USD', 2, 80)] },
        json_each: { all: [
          { productId: 'p1', name: 'Japan 5GB', sold: 3, previousSold: 1 },
          { productId: 'p2', name: 'Never sold', sold: 0, previousSold: 0 },
        ] },
        'GROUP BY currency': { all: [{ currency: 'USD', revenue: 500 }, { currency: 'EUR', revenue: 20 }] },
        'GROUP BY status': { all: [{ status: 'PAID', n: 4 }, { status: 'PENDING', n: 1 }] },
        'ORDER BY json_extract(s.payload': { all: [
          { payload: JSON.stringify({ id: 'ord_1', status: 'PAID', items: [{ productName: 'Japan 5GB' }] }), email: 'one@example.test', username: 'one' },
          { payload: '{not json', email: null, username: null },
        ] },
        // Asked twice: with the period's two ends, and over all time with nothing bound.
        'GROUP BY day.kind, day.currency': (args: unknown[]) => {
          byKindArgs.push(args);
          return { all: args.length === 2
            ? [{ kind: 'normal', currency: 'USD', orders: 1, revenue: 40 }, { kind: 'gift', currency: 'USD', orders: 1, revenue: 12.5 }, { kind: 'test', currency: 'EUR', orders: 2, revenue: 3 }]
            : [{ kind: 'normal', currency: 'USD', orders: 9, revenue: 500 }, { kind: 'normal', currency: 'EUR', orders: 1, revenue: 20 }, { kind: 'gift', currency: 'USD', orders: 1, revenue: 12.5 }] };
        },
        'order_kind IS NOT NULL': { all: [{ kind: 'gift', orders: 2 }, { kind: 'test', orders: 1 }] },
      }, seen));
      expect(response?.status).toBe(200);
      const body = (await response?.json()) as { data: Record<string, any> };
      expect(body.data.metrics).toMatchObject({ totalRevenue: 500, currency: 'USD', totalOrders: 210, totalUsers: 90, totalProducts: 2 });
      expect(body.data.ordersByStatus).toEqual({ PAID: 4, PENDING: 1 });
      expect(body.data.range).toEqual(DEFAULT_RANGE);
      expect(body.data.period).toMatchObject({ days: 30, currency: 'USD', revenue: { current: 40, previous: 80 }, orders: { current: 1, previous: 2 }, newCustomers: { current: 7, previous: 2 } });
      expect(body.data.series).toHaveLength(SERIES_DAYS);
      // Only products that actually sold are listed.
      expect(body.data.topProducts).toEqual([{ productId: 'p1', name: 'Japan 5GB', sold: 3, previousSold: 1 }]);
      // The newest order with who placed it and what it is for the figures; the unreadable row is left out.
      expect(body.data.recentOrders).toEqual([{ id: 'ord_1', status: 'PAID', kind: 'normal', items: [{ productName: 'Japan 5GB' }], customer: { email: 'one@example.test', username: 'one' } }]);
      // Five statements read the payment record and the refunds. The three that count sales — the
      // daily rows, the best sellers and the all-time revenue — read the sales alone: the paid
      // orders nobody marked a gift or a test. The two beside them read every paid order, to say
      // what the gifts and the tests were paid.
      const paidReads = seen.filter((sql) => sql.includes('JOIN native_order_metadata m') && sql.includes('native_refunds'));
      expect(paidReads).toHaveLength(5);
      const salesStatements = paidReads.filter((sql) => sql.includes("WHERE kind = 'normal'"));
      expect(salesStatements).toHaveLength(3);
      for (const sql of paidReads) {
        expect(sql).toContain("m.payment_status IN ('PAID', 'PARTIALLY_REFUNDED')");
        expect(sql).toContain("json_extract(s.payload, '$.totalAmount') - COALESCE(refunded.amount, 0) AS netAmount");
        expect(sql).toMatch(/native_refunds[\s\S]*status IN \('PENDING', 'COMPLETED'\)/);
        // (the refunds sub-filter is the refunds table's own status, which is what nets the refunds out)
        expect(sql).not.toMatch(/\bs\.status\b/);
      }
      for (const sql of paidReads.filter((statement) => !salesStatements.includes(statement))) {
        expect(sql).toContain("COALESCE(m.order_kind, 'normal') AS kind");
        expect(sql).toContain('GROUP BY day.kind, day.currency');
      }
      // The paid orders by kind, beside the sales: `normal` is the sales figure, the gifts and the
      // tests are what they were paid, and orders count whatever currency they were paid in.
      expect(body.data.sales).toEqual({
        period: { currency: 'USD', normal: { orders: 1, revenue: 40 }, gift: { orders: 1, revenue: 12.5 }, test: { orders: 2, revenue: 0 } },
        allTime: { currency: 'USD', normal: { orders: 10, revenue: 500 }, gift: { orders: 1, revenue: 12.5 }, test: { orders: 0, revenue: 0 } },
        marked: { gift: 2, test: 1 },
      });
      // The period's split is asked for by the period's two ends; the all-time one for everything.
      expect(byKindArgs).toEqual([[DEFAULT_RANGE.from, DEFAULT_RANGE.to], []]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a tab or a custom period instead of the default thirty days', async () => {
    vi.useFakeTimers({ now: NOW });
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    try {
      const seen: string[] = [];
      const answers = (all: unknown[]) => ({
        'FROM native_admin_memberships WHERE user_id': { first: { role: 'OWNER', status: 'ACTIVE', is_owner: 1, extra_permissions: '[]', revoked_permissions: '[]' } },
        'AND substr(migrated_at, 1, 10) >= ?1 AND': { first: { count: 0 } },
        'substr(migrated_at, 1, 10) >= ?1': { first: { count: 0 } },
        'FROM native_users': { first: { count: 0 } },
        'SELECT COUNT(*) AS count FROM native_order_snapshots': { first: { count: 0 } },
        core_api_snapshots: { first: null },
        'GROUP BY day, currency': { all },
        json_each: { all: [] },
        'GROUP BY currency': { all: [] },
        'GROUP BY status': { all: [] },
        'ORDER BY json_extract(s.payload': { all: [] },
        'GROUP BY day.kind, day.currency': { all: [] },
        'order_kind IS NOT NULL': { all: [] },
      });
      // A whole month, by its two ends: November up to "today" is 28 days, and the series draws it and October before it.
      const response = await dashboardCall(fakeDb(answers([row(3, 'USD', 1, 10)]), seen), '?from=2026-11-01&to=2026-11-30');
      const body = (await response?.json()) as { data: Record<string, any> };
      expect(body.data.range).toEqual({ from: '2026-11-01', to: '2026-11-28', days: 28, kind: 'custom' });
      expect(body.data.period.revenue).toEqual({ current: 10, previous: 0 });
      // The daily rows are asked for from the start of the period before, and the best sellers split there too.
      const daily = seen.find((sql) => sql.includes('GROUP BY day, currency'))!;
      expect(daily).toContain('day.createdAt >= ?1');
      // A tab asks for exactly its days, and the chart's year of rows.
      seen.length = 0;
      const tab = await dashboardCall(fakeDb(answers([]), seen), '?days=7');
      expect(((await tab?.json()) as { data: Record<string, any> }).data.range).toEqual({ from: '2026-11-22', to: '2026-11-28', days: 7, kind: 7 });
      // Nonsense falls back to the default.
      for (const query of ['?days=45', '?days=abc', '?from=2026-11-20&to=2026-11-01', '?from=2025-01-01&to=2026-11-28', '?from=2026-13-01&to=2026-11-28']) {
        const fallback = await dashboardCall(fakeDb(answers([]), []), query);
        expect(((await fallback?.json()) as { data: Record<string, any> }).data.range).toEqual(DEFAULT_RANGE);
      }
      // A tab's days, and the comparison the same number of days before it.
      expect(dashboardRange(new URLSearchParams('days=90'), NOW)).toEqual({ from: '2026-08-31', to: '2026-11-28', days: 90, kind: 90 });
      // An end past today stops at today: the twentieth through the twenty-eighth is nine days.
      expect(dashboardRange(new URLSearchParams('from=2026-11-20&to=2027-01-31'), NOW)).toEqual({ from: '2026-11-20', to: '2026-11-28', days: 9, kind: 'custom' });
      expect(RANGE_DAYS).toEqual([7, 30, 90, 365]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('still refuses without the dashboard permission', async () => {
    const gate = await import('./admin-access');
    vi.spyOn(gate, 'requireAdminPermission').mockResolvedValueOnce({ ok: false, response: new Response('no', { status: 403 }) } as never);
    const response = await dashboardCall(fakeDb({}));
    expect(response?.status).toBe(403);
  });
});

// Minimal faithful D1 surface over node:sqlite (the recipe admin-users.test.ts uses), so the
// dashboard's own SQL runs against the real migration schema instead of a keyword-matching fake.
interface Statement { sql: string; args: unknown[] }
const isQuery = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);
function d1(sqlite: DatabaseSync) {
  const query = (bound: Statement) => sqlite.prepare(bound.sql).all(...bound.args) as unknown[];
  const execute = (bound: Statement) => ({
    first: async <T,>() => (isQuery(bound.sql) ? (sqlite.prepare(bound.sql).get(...bound.args) ?? null) as T | null : null),
    all: async <T,>() => ({ success: true, results: query(bound) as T[], meta: {} }),
    run: async () => ({ success: true, results: [], meta: {} }),
  });
  const prepare = (sql: string) => ({ ...execute({ sql, args: [] }), bind: (...args: unknown[]) => execute({ sql, args }) });
  return { DB: { prepare, batch: async <T,>(statements: Statement[]) => statements.map((s) => execute(s)) as T[] } };
}
function openDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  return sqlite;
}

describe('admin dashboard against the real schema', () => {
  it('counts as sales only what was paid, net of refunds — never an order issued by hand', async () => {
    vi.useFakeTimers({ now: NOW });
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    try {
      const sqlite = openDatabase();
      const at = (days: number) => new Date(NOW.getTime() - days * DAY_MS).toISOString();
      sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at, migrated_at)
                      VALUES ('u0', 'buyer@example.test', 'buyer', 'USER', 's', 'h', ?, ?)`).run(at(400), at(400));
      const order = (id: string, days: number, total: number, status: string, payment: string | null, refunded = 0, items: Array<Record<string, unknown>> = []) => {
        sqlite.prepare(`INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at, order_number)
                        VALUES (?, 'u0', ?, '', ?, ?, ?, ?)`).run(id, status, JSON.stringify({ id, createdAt: at(days), totalAmount: total, currency: 'USD', items, status }), at(days), at(days), `BM-${id}`);
        if (payment) sqlite.prepare(`INSERT INTO native_order_metadata (order_id, user_id, idempotency_key, payment_status, currency, total_amount) VALUES (?, 'u0', ?, ?, 'USD', ?)`).run(id, `k-${id}`, payment, total);
        if (refunded) {
          sqlite.prepare(`INSERT INTO native_payment_sessions (id, order_id, user_id, provider, idempotency_key, session_url, status, expires_at, created_at, updated_at)
                          VALUES (?, ?, 'u0', 'stripe', ?, 'https://example.test/s', 'COMPLETED', ?, ?, ?)`).run(`sess-${id}`, id, `ps-${id}`, at(days), at(days), at(days));
          sqlite.prepare(`INSERT INTO native_refunds (id, order_id, payment_session_id, idempotency_key, amount, currency, status, created_at) VALUES (?, ?, ?, ?, ?, 'USD', 'COMPLETED', ?)`).run(`r-${id}`, id, `sess-${id}`, `rk-${id}`, refunded, at(days));
        }
      };
      const esim = [{ productId: 'boss-SG', productName: 'SG 1GB', quantity: 1 }];
      const card = [{ productId: 'card', productName: 'Card', quantity: 1 }];
      order('paid_real',    2,   4.9, 'DELIVERED',  'PAID',                0, esim);  // a real sale
      order('manual_test',  3,   4.9, 'DELIVERED',  'PENDING',             0, esim);  // issued by hand: DELIVERED, never paid
      order('demo_seed',    4,   4.9, 'PAID',       null,                  0, esim);  // no payment record at all
      order('partial',      5,   20,  'SHIPPED',    'PARTIALLY_REFUNDED',  5, [{ productId: 'card', productName: 'Card', quantity: 2 }]);  // 20 paid, 5 back
      order('pending_only', 1,   9.9, 'PENDING',    'PENDING',             0, card);  // an abandoned checkout
      order('paid_20d_ago', 20,  100, 'DELIVERED',  'PAID',                0, card);  // real, inside thirty days, outside seven
      order('paid_60d_ago', 60,  30,  'DELIVERED',  'PAID',                0, card);  // real, in the thirty days before the last thirty
      order('old_unpaid',   400, 20,  'PROCESSING', 'PENDING',             0, card);  // a leftover that was never paid
      // Paid, and marked by an administrator: a sample for a reviewer, and two test orders — one of them never paid.
      order('gift_marked',  6,   50,  'DELIVERED',  'PAID',                0, card);
      order('test_marked',  7,   10,  'DELIVERED',  'PAID',                0, card);
      order('test_unpaid',  8,   99,  'PENDING',    'PENDING',             0, card);
      sqlite.exec("UPDATE native_order_metadata SET order_kind = 'gift' WHERE order_id = 'gift_marked';"
        + " UPDATE native_order_metadata SET order_kind = 'test' WHERE order_id IN ('test_marked', 'test_unpaid');");

      const read = async (query: string) => {
        const response = await dashboardCall(d1(sqlite).DB, query);
        expect(response?.status).toBe(200);
        return (await response?.json()) as { data: { metrics: Record<string, unknown>; period: Record<string, any>; sales: Record<string, any>; topProducts: Array<Record<string, unknown>>; range: unknown; series: Array<{ day: string }> } };
      };
      // The default thirty days: two real sales and the net of the refunded one. The order issued by hand
      // (4.90), the seed row (4.90) and the abandoned checkout (9.90) are orders, not sales.
      const month = await read('');
      expect(month.data.range).toEqual(DEFAULT_RANGE);
      expect(month.data.period.revenue).toEqual({ current: 119.9, previous: 0 });
      expect(month.data.period.orders).toEqual({ current: 3, previous: 0 });
      // Seven days: the sale from twenty days ago drops out.
      expect((await read('?days=7')).data.period.revenue).toEqual({ current: 19.9, previous: 0 });
      // Ninety days: the sale from sixty days ago joins, and nothing lies in the ninety before it.
      const quarter = await read('?days=90');
      expect(quarter.data.period.revenue).toEqual({ current: 149.9, previous: 0 });
      expect(quarter.data.range).toEqual({ from: '2026-08-31', to: '2026-11-28', days: 90, kind: 90 });
      // A month by its ends, for a dividend: November so far holds the twenty-day-old sale.
      const november = await read('?from=2026-11-01&to=2026-11-30');
      expect(november.data.range).toEqual({ from: '2026-11-01', to: '2026-11-28', days: 28, kind: 'custom' });
      expect(november.data.period.revenue).toEqual({ current: 119.9, previous: 0 });
      // The twenty-fifth through today: the real eSIM sale (the twenty-sixth) counts; the eSIM issued by
      // hand on the twenty-fifth does not. The four days before hold the net 15.00 of the refunded order.
      expect((await read('?from=2026-11-25&to=2026-11-28')).data.period.revenue).toEqual({ current: 4.9, previous: 15 });
      // All-time revenue is paid and net too: the never-paid leftover from last year is not in it.
      expect(month.data.metrics.totalRevenue).toBe(149.9);
      // Best sellers count units of paid orders only: the refunded order's two Cards and the
      // twenty-day-old one, and the one paid eSIM; the eSIM issued by hand and the seed row do not count.
      expect(month.data.topProducts).toEqual([
        { productId: 'card', name: 'Card', sold: 3, previousSold: 0 },
        { productId: 'boss-SG', name: 'SG 1GB', sold: 1, previousSold: 0 },
      ]);
      // A closed month in the past: October holds no paid sale, and the four weeks before it hold the
      // one from sixty days ago (the twenty-ninth of September). Nothing from November leaks in.
      const october = await read('?from=2026-09-30&to=2026-10-29');
      expect(october.data.range).toEqual({ from: '2026-09-30', to: '2026-10-29', days: 30, kind: 'custom' });
      expect(october.data.period.revenue).toEqual({ current: 0, previous: 30 });
      // The series ends on the range's last day, not today.
      expect(october.data.series.at(-1)?.day).toBe('2026-10-29');
      // The split follows the same ends as the figures beside it: nothing paid lies in October — not the
      // gift and the tests of November after it, not the sale of the twenty-ninth of September before it.
      expect(october.data.sales.period).toEqual({ currency: 'USD', normal: { orders: 0, revenue: 0 }, gift: { orders: 0, revenue: 0 }, test: { orders: 0, revenue: 0 } });
      // The paid orders an administrator marked are in none of the figures above — not the revenue, not the
      // units, not the chart: the gift's day (six days ago) is empty in it. What they were paid is said
      // beside the sales instead, and the three kinds together are everything that was paid.
      expect(month.data.series.at(-7)).toMatchObject({ revenue: 0, orders: 0 });
      expect(month.data.sales).toEqual({
        period: { currency: 'USD', normal: { orders: 3, revenue: 119.9 }, gift: { orders: 1, revenue: 50 }, test: { orders: 1, revenue: 10 } },
        allTime: { currency: 'USD', normal: { orders: 4, revenue: 149.9 }, gift: { orders: 1, revenue: 50 }, test: { orders: 1, revenue: 10 } },
        // Every order that carries a mark, paid or not.
        marked: { gift: 1, test: 2 },
      });
      const paidInPeriod = sqlite.prepare(
        `SELECT COUNT(*) AS n FROM native_order_snapshots s JOIN native_order_metadata m ON m.order_id = s.id
         WHERE m.payment_status IN ('PAID', 'PARTIALLY_REFUNDED')
           AND substr(json_extract(s.payload, '$.createdAt'), 1, 10) >= ?1 AND substr(json_extract(s.payload, '$.createdAt'), 1, 10) <= ?2`,
      ).get(DEFAULT_RANGE.from, DEFAULT_RANGE.to) as { n: number };
      const byKind = month.data.sales.period;
      expect(byKind.normal.orders + byKind.gift.orders + byKind.test.orders).toBe(paidInPeriod.n);
      expect(byKind.normal.revenue + byKind.gift.revenue + byKind.test.revenue).toBe(179.9);
      // The newest orders say what each is for the figures too, the orders without a payment record included.
      expect((month.data as { recentOrders: Array<{ id: string; kind: string }> }).recentOrders.map((order) => [order.id, order.kind])).toEqual([
        ['pending_only', 'normal'], ['paid_real', 'normal'], ['manual_test', 'normal'], ['demo_seed', 'normal'], ['partial', 'normal'],
      ]);
      // Taking a mark off puts the order back among the sales, and nothing else moves.
      sqlite.exec("UPDATE native_order_metadata SET order_kind = 'normal' WHERE order_id = 'gift_marked'");
      const unmarked = await read('');
      expect(unmarked.data.period.revenue).toEqual({ current: 169.9, previous: 0 });
      expect(unmarked.data.period.orders).toEqual({ current: 4, previous: 0 });
      expect(unmarked.data.metrics.totalRevenue).toBe(199.9);
      expect(unmarked.data.series.at(-7)).toMatchObject({ revenue: 50, orders: 1 });
      expect(unmarked.data.topProducts).toEqual([
        { productId: 'card', name: 'Card', sold: 4, previousSold: 0 },
        { productId: 'boss-SG', name: 'SG 1GB', sold: 1, previousSold: 0 },
      ]);
      expect(unmarked.data.sales).toEqual({
        period: { currency: 'USD', normal: { orders: 4, revenue: 169.9 }, gift: { orders: 0, revenue: 0 }, test: { orders: 1, revenue: 10 } },
        allTime: { currency: 'USD', normal: { orders: 5, revenue: 199.9 }, gift: { orders: 0, revenue: 0 }, test: { orders: 1, revenue: 10 } },
        marked: { gift: 0, test: 2 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('says what the test orders of a store that has not sold yet were paid, in their own currency', async () => {
    vi.useFakeTimers({ now: NOW });
    authenticateNativeAdmin.mockResolvedValue({ id: 'admin-1', role: 'ADMIN' });
    try {
      const sqlite = openDatabase();
      const at = new Date(NOW.getTime() - DAY_MS).toISOString();
      sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash)
                      VALUES ('u0', 'buyer@example.test', 'buyer', 'USER', 's', 'h')`).run();
      sqlite.prepare(`INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at)
                      VALUES ('test_1', 'u0', 'PAID', '', ?, ?, ?)`).run(JSON.stringify({ id: 'test_1', createdAt: at, totalAmount: 70, currency: 'CNY', items: [] }), at, at);
      sqlite.prepare(`INSERT INTO native_order_metadata (order_id, user_id, idempotency_key, payment_status, currency, total_amount, order_kind)
                      VALUES ('test_1', 'u0', 'k-test_1', 'PAID', 'CNY', 70, 'test')`).run();
      const response = await dashboardCall(d1(sqlite).DB, '');
      expect(response?.status).toBe(200);
      const { data } = (await response?.json()) as { data: { period: Record<string, any>; sales: Record<string, any>; recentOrders: Array<{ id: string; kind: string }> } };
      // Nothing has been sold, so the sales figure is nil — and the test order is not silently dropped:
      // it is reported, in what it was paid, and says what it is among the newest orders.
      expect(data.period.revenue.current).toBe(0);
      expect(data.recentOrders.map((order) => [order.id, order.kind])).toEqual([['test_1', 'test']]);
      expect(data.sales.period).toEqual({ currency: 'CNY', normal: { orders: 0, revenue: 0 }, gift: { orders: 0, revenue: 0 }, test: { orders: 1, revenue: 70 } });
      expect(data.sales.allTime).toEqual({ currency: 'CNY', normal: { orders: 0, revenue: 0 }, gift: { orders: 0, revenue: 0 }, test: { orders: 1, revenue: 70 } });
      expect(data.sales.marked).toEqual({ gift: 0, test: 1 });
    } finally {
      vi.useRealTimers();
    }
  });
});
