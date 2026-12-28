import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// What an order is for the store's figures — a sale, a gift or a test — is set in one place and
// read wherever orders are read. Only the sign-in and the worker-only transports are replaced:
// the endpoint, the list, the detail, the commission and its reversal all run against a real
// database with the whole migration line, because "written down or not at all" and "the kind sits
// on the payment record" are facts of the database, not of the code that means them.
const authenticateNativeAdmin = vi.fn();
vi.mock('./auth', () => ({ authenticateNativeAdmin, authenticateNativeUser: vi.fn() }));
vi.mock('./boss-orders', () => ({ processBossPaidOrder: vi.fn() }));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

const { tryNativeAdminOrders } = await import('./admin-orders');
const { createNativeAffiliateCommission } = await import('./affiliate');

interface Statement { sql: string; args: unknown[] }
type Row = Record<string, unknown>;
interface KindChange { from: string; to: string; note: string | null; at: string; by: { username: string | null; email: string | null } | null }
interface Body {
  success: boolean;
  data?: Row & { items?: Array<Row>; total?: number; kind?: string; kindHistory?: KindChange[] };
  error?: { code: string; message?: string };
}

const migrations = resolve(import.meta.dirname, '../migrations');
const isQuery = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);

// Minimal faithful D1 surface over node:sqlite, as the other real-database suites in this
// directory build it. A batch is one unit here as it is there: every statement, or none.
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
  const batch = async (statements: Array<ReturnType<typeof prepare>>) => {
    sqlite.exec('BEGIN');
    try {
      const results = [];
      for (const statement of statements) results.push(await statement.run());
      sqlite.exec('COMMIT');
      return results;
    } catch (error) {
      sqlite.exec('ROLLBACK');
      throw error;
    }
  };
  return { DB: { prepare, batch } };
}

function openDatabase() {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  return sqlite;
}

const ADMIN = 'u-admin';
const BUYER = 'u-buyer';
const REFERRER = 'u-referrer';
const ORG_OWNER = 'u-org-owner';
const AT = '2026-12-01T10:00:00.000Z';

function user(sqlite: DatabaseSync, id: string): void {
  sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash)
    VALUES (?1, ?2, ?3, 'USER', 'salt', 'hash')`).run(id, `${id}@example.com`, id);
}

// An order as checkout leaves it: the snapshot, and its payment record once there is one.
function order(sqlite: DatabaseSync, id: string, total: number, payment: 'PAID' | 'PENDING' | null): void {
  const status = payment === 'PAID' ? 'PAID' : 'PENDING';
  const payload = JSON.stringify({
    id,
    userId: BUYER,
    status,
    totalAmount: total,
    currency: 'USD',
    items: [{ id: `line-${id}`, productId: 'card', productName: 'Card', productKind: 'goods', quantity: 1, unitPrice: total, total }],
    createdAt: AT,
    customerEmail: `${BUYER}@example.com`,
  });
  sqlite.prepare(`INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at)
    VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)`).run(id, BUYER, status, id, payload, AT);
  if (payment) {
    sqlite.prepare(`INSERT INTO native_order_metadata (order_id, user_id, idempotency_key, payment_status, currency, total_amount)
      VALUES (?1, ?2, ?3, ?4, 'USD', ?5)`).run(id, BUYER, `key-${id}`, payment, total);
  }
}

// A store with one order for each circumstance: a sale, an unpaid order, and one that never got a payment record.
function store(): DatabaseSync {
  const sqlite = openDatabase();
  sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash)
    VALUES (?1, 'admin@example.com', 'admin', 'ADMIN', 'salt', 'hash')`).run(ADMIN);
  user(sqlite, BUYER);
  order(sqlite, 'o-sale', 100, 'PAID');
  order(sqlite, 'o-unpaid', 30, 'PENDING');
  order(sqlite, 'o-no-record', 40, null);
  return sqlite;
}

// A buyer who came in through a member of an organization, which is how an order comes to earn
// two commissions: one for the member and one for the organization.
function referral(sqlite: DatabaseSync): void {
  user(sqlite, REFERRER);
  user(sqlite, ORG_OWNER);
  sqlite.prepare(`INSERT INTO native_affiliate_organizations (id, owner_user_id, code, name, status, commission_rate)
    VALUES ('org-1', ?1, 'ORG10', 'Org', 'active', 5)`).run(ORG_OWNER);
  sqlite.prepare(`INSERT INTO native_affiliate_partners (id, user_id, code, status, commission_rate, currency, organization_id, member_role)
    VALUES ('partner-1', ?1, 'REF10', 'active', 10, 'USD', 'org-1', 'MEMBER')`).run(REFERRER);
  sqlite.prepare(`INSERT INTO native_affiliate_attributions (id, partner_id, code, visitor_id, user_id, status, expires_at)
    VALUES ('attr-1', 'partner-1', 'REF10', 'visitor-1', ?1, 'converted', '2099-01-01T00:00:00.000Z')`).run(BUYER);
}

// The commissions of an order, made the way the payment outbox makes them.
const earn = (sqlite: DatabaseSync, id: string, total: number) => createNativeAffiliateCommission(d1(sqlite) as never, {
  id,
  userId: BUYER,
  totalAmount: total,
  currency: 'USD',
  items: [{ productId: 'card', productKind: 'goods', quantity: 1, unitPrice: total, total }],
});

const ACTOR = { id: ADMIN, email: 'admin@example.com', username: 'admin', role: 'ADMIN' };
const API = 'https://api.example/api/v1/admin/orders';

async function call(sqlite: DatabaseSync, path: string, init?: RequestInit): Promise<{ status: number } & Body> {
  const response = await tryNativeAdminOrders(new Request(`${API}${path}`, init), d1(sqlite) as never, async () => new Response());
  return { status: response?.status ?? 0, ...((await response?.json()) as Body) };
}
const mark = (sqlite: DatabaseSync, id: string, body: unknown) =>
  call(sqlite, `/${id}/kind`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
const detail = (sqlite: DatabaseSync, id: string) => call(sqlite, `/${id}`);
async function list(sqlite: DatabaseSync, query = '') {
  const body = await call(sqlite, query ? `?${query}` : '');
  const items = body.data?.items ?? [];
  return { status: body.status, error: body.error, total: body.data?.total, ids: items.map((item) => String(item.id)).sort(), kinds: Object.fromEntries(items.map((item) => [item.id, item.kind])) };
}

const kindOf = (sqlite: DatabaseSync, id: string) => sqlite.prepare('SELECT order_kind, payment_status FROM native_order_metadata WHERE order_id = ?1').get(id) as Row | undefined;
const snapshotOf = (sqlite: DatabaseSync, id: string) => sqlite.prepare('SELECT status, payload FROM native_order_snapshots WHERE id = ?1').get(id) as Row;
const auditOf = (sqlite: DatabaseSync, id: string) => sqlite
  .prepare("SELECT actor_id, from_status, to_status, payload FROM native_order_audit WHERE order_id = ?1 AND action = 'order.kind.set' ORDER BY created_at, id")
  .all(id) as Row[];
const commissionsOf = (sqlite: DatabaseSync) => ({
  partner: sqlite.prepare('SELECT order_id, status, amount FROM native_affiliate_commissions ORDER BY order_id').all() as Row[],
  organization: sqlite.prepare('SELECT order_id, status, amount FROM native_affiliate_org_commissions ORDER BY order_id').all() as Row[],
});

beforeEach(() => {
  authenticateNativeAdmin.mockReset();
  authenticateNativeAdmin.mockResolvedValue(ACTOR);
});

describe('admin orders — what an order is for the figures (a real database)', () => {
  describe('reading it', () => {
    it('carries the kind on every order of a list, and calls an order without a payment record an ordinary one', async () => {
      const sqlite = store();
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      expect(await list(sqlite)).toMatchObject({
        status: 200,
        ids: ['o-no-record', 'o-sale', 'o-unpaid'],
        kinds: { 'o-no-record': 'normal', 'o-sale': 'gift', 'o-unpaid': 'normal' },
      });
    });

    it('reads the list over one kind when asked, with the orders without a payment record among the ordinary ones', async () => {
      const sqlite = store();
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      expect(await list(sqlite, 'kind=normal')).toMatchObject({ status: 200, ids: ['o-no-record', 'o-unpaid'], total: 2 });
      expect(await list(sqlite, 'kind=gift')).toMatchObject({ status: 200, ids: ['o-sale'], total: 1 });
      expect(await list(sqlite, 'kind=test')).toMatchObject({ status: 200, ids: [], total: 0 });
    });

    it('refuses a kind it does not know', async () => {
      expect(await list(store(), 'kind=sample')).toMatchObject({ status: 400, error: { code: 'VALIDATION_ERROR' }, ids: [] });
    });

    it('carries the kind, and who set it to what and why, on the detail', async () => {
      const sqlite = store();
      // What else was done to the order is written in the same table; it is not the kind's history.
      sqlite.prepare(`INSERT INTO native_order_audit (id, order_id, actor_id, action, from_status, to_status, payload, created_at)
        VALUES ('audit-status', 'o-sale', ?1, 'order.status.changed', 'PENDING', 'PAID', '{"note":"paid"}', ?2)`).run(ADMIN, AT);
      expect(await detail(sqlite, 'o-sale')).toMatchObject({ status: 200, data: { kind: 'normal', kindHistory: [] } });
      await mark(sqlite, 'o-sale', { kind: 'gift', note: '  for the launch video  ' });
      const body = await detail(sqlite, 'o-sale');
      expect(body.data?.kind).toBe('gift');
      expect(body.data?.kindHistory).toEqual([
        { from: 'normal', to: 'gift', note: 'for the launch video', by: { username: 'admin', email: 'admin@example.com' }, at: expect.any(String) },
      ]);
    });
  });

  describe('setting it', () => {
    it('sets the kind, writes the change down, and moves nothing else about the order', async () => {
      const sqlite = store();
      // A legacy snapshot receives its public number on first read, independently of the kind change.
      await detail(sqlite, 'o-sale');
      const snapshotBefore = snapshotOf(sqlite, 'o-sale');
      expect(JSON.parse(String(snapshotBefore.payload)).orderNumber).toMatch(/^\d{18}$/);
      const body = await mark(sqlite, 'o-sale', { kind: 'gift', note: 'reviewer sample' });
      expect(body).toMatchObject({ status: 200, success: true, data: { kind: 'gift' } });
      expect(kindOf(sqlite, 'o-sale')).toEqual({ order_kind: 'gift', payment_status: 'PAID' });
      expect(auditOf(sqlite, 'o-sale')).toEqual([
        { actor_id: ADMIN, from_status: 'normal', to_status: 'gift', payload: JSON.stringify({ note: 'reviewer sample' }) },
      ]);
      expect(snapshotOf(sqlite, 'o-sale')).toEqual(snapshotBefore);
      // The other orders are not touched by it.
      expect(kindOf(sqlite, 'o-unpaid')).toMatchObject({ order_kind: 'normal' });
      expect(auditOf(sqlite, 'o-unpaid')).toEqual([]);
    });

    it('takes the kind an order already has as a change of nothing', async () => {
      const sqlite = store();
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      expect(await mark(sqlite, 'o-sale', { kind: 'gift' })).toMatchObject({ status: 200, data: { kind: 'gift' } });
      expect(auditOf(sqlite, 'o-sale')).toHaveLength(1);
      expect(await mark(sqlite, 'o-sale', { kind: 'normal' })).toMatchObject({ status: 200, data: { kind: 'normal' } });
      expect(auditOf(sqlite, 'o-sale').map((row) => [row.from_status, row.to_status])).toEqual([['normal', 'gift'], ['gift', 'normal']]);
    });

    it('keeps every change, the latest first', async () => {
      const sqlite = store();
      await mark(sqlite, 'o-sale', { kind: 'gift', note: 'one' });
      await mark(sqlite, 'o-sale', { kind: 'test' });
      await mark(sqlite, 'o-sale', { kind: 'normal', note: 'three' });
      const history = (await detail(sqlite, 'o-sale')).data?.kindHistory;
      expect(history?.map((change) => [change.from, change.to, change.note])).toEqual([
        ['test', 'normal', 'three'],
        ['gift', 'test', null],
        ['normal', 'gift', 'one'],
      ]);
    });

    it('refuses a kind it does not know, and writes nothing', async () => {
      const sqlite = store();
      expect(await mark(sqlite, 'o-sale', { kind: 'sample' })).toMatchObject({ status: 400, error: { code: 'VALIDATION_ERROR' } });
      expect(await mark(sqlite, 'o-sale', {})).toMatchObject({ status: 400, error: { code: 'VALIDATION_ERROR' } });
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
      expect(auditOf(sqlite, 'o-sale')).toEqual([]);
    });

    it('says so for an order that does not exist', async () => {
      expect(await mark(store(), 'o-missing', { kind: 'gift' })).toMatchObject({ status: 404, error: { code: 'NOT_FOUND' } });
    });

    it('refuses to mark an order that has no payment record, and gives it none', async () => {
      const sqlite = store();
      const snapshotBefore = snapshotOf(sqlite, 'o-no-record');
      expect(await mark(sqlite, 'o-no-record', { kind: 'gift' })).toMatchObject({ status: 409, error: { code: 'ORDER_HAS_NO_PAYMENT_RECORD' } });
      expect(kindOf(sqlite, 'o-no-record')).toBeUndefined();
      expect(snapshotOf(sqlite, 'o-no-record')).toEqual(snapshotBefore);
      expect(await list(sqlite, 'kind=gift')).toMatchObject({ ids: [] });
    });

    it('is closed to a customer, and to a caller who is not signed in', async () => {
      const sqlite = store();
      authenticateNativeAdmin.mockResolvedValue({ ...ACTOR, id: BUYER, username: 'buyer', role: 'USER' });
      expect(await mark(sqlite, 'o-sale', { kind: 'gift' })).toMatchObject({ status: 403, error: { code: 'FORBIDDEN' } });
      authenticateNativeAdmin.mockResolvedValue(null);
      expect(await mark(sqlite, 'o-sale', { kind: 'gift' })).toMatchObject({ status: 401, error: { code: 'UNAUTHORIZED' } });
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
      expect(auditOf(sqlite, 'o-sale')).toEqual([]);
    });

    it('lets an analyst read the kind, and not set it', async () => {
      // The role that reads orders and writes none of them.
      const sqlite = store();
      sqlite.prepare(`INSERT INTO native_admin_memberships (id, user_id, role, status, created_at, updated_at)
        VALUES ('membership-1', ?1, 'ANALYST', 'ACTIVE', ?2, ?2)`).run(ADMIN, AT);
      expect(await list(sqlite)).toMatchObject({ status: 200, kinds: { 'o-sale': 'normal' } });
      expect(await detail(sqlite, 'o-sale')).toMatchObject({ status: 200, data: { kind: 'normal' } });
      expect(await mark(sqlite, 'o-sale', { kind: 'gift' })).toMatchObject({ status: 403, error: { code: 'FORBIDDEN' } });
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
      expect(auditOf(sqlite, 'o-sale')).toEqual([]);
    });

    it('leaves the kind as it was when the change cannot be written down', async () => {
      const sqlite = store();
      sqlite.exec('DROP TABLE native_order_audit');
      await expect(mark(sqlite, 'o-sale', { kind: 'gift' })).rejects.toThrow();
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
    });
  });

  describe('the commission', () => {
    it('reverses the commission of the marked order that is still waiting to be paid out, the organization\u2019s with it', async () => {
      const sqlite = store();
      referral(sqlite);
      await earn(sqlite, 'o-sale', 100);
      await earn(sqlite, 'o-unpaid', 30);
      expect(commissionsOf(sqlite)).toEqual({
        partner: [{ order_id: 'o-sale', status: 'pending', amount: 10 }, { order_id: 'o-unpaid', status: 'pending', amount: 3 }],
        organization: [{ order_id: 'o-sale', status: 'pending', amount: 5 }, { order_id: 'o-unpaid', status: 'pending', amount: 1.5 }],
      });
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      expect(commissionsOf(sqlite)).toEqual({
        partner: [{ order_id: 'o-sale', status: 'reversed', amount: 10 }, { order_id: 'o-unpaid', status: 'pending', amount: 3 }],
        organization: [{ order_id: 'o-sale', status: 'reversed', amount: 5 }, { order_id: 'o-unpaid', status: 'pending', amount: 1.5 }],
      });
    });

    it('does not touch a commission that was already paid out', async () => {
      const sqlite = store();
      referral(sqlite);
      await earn(sqlite, 'o-sale', 100);
      sqlite.exec("UPDATE native_affiliate_commissions SET status = 'paid'; UPDATE native_affiliate_org_commissions SET status = 'paid';");
      await mark(sqlite, 'o-sale', { kind: 'test' });
      expect(commissionsOf(sqlite)).toEqual({
        partner: [{ order_id: 'o-sale', status: 'paid', amount: 10 }],
        organization: [{ order_id: 'o-sale', status: 'paid', amount: 5 }],
      });
    });

    it('brings nothing back when the mark is taken off', async () => {
      const sqlite = store();
      referral(sqlite);
      await earn(sqlite, 'o-sale', 100);
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      await mark(sqlite, 'o-sale', { kind: 'normal' });
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
      expect(commissionsOf(sqlite)).toEqual({
        partner: [{ order_id: 'o-sale', status: 'reversed', amount: 10 }],
        organization: [{ order_id: 'o-sale', status: 'reversed', amount: 5 }],
      });
    });

    it('touches no commission when the mark is taken off, not even one put back to waiting by hand', async () => {
      const sqlite = store();
      referral(sqlite);
      await earn(sqlite, 'o-sale', 100);
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      sqlite.exec("UPDATE native_affiliate_commissions SET status = 'pending'; UPDATE native_affiliate_org_commissions SET status = 'pending';");
      await mark(sqlite, 'o-sale', { kind: 'normal' });
      expect(kindOf(sqlite, 'o-sale')).toMatchObject({ order_kind: 'normal' });
      expect(commissionsOf(sqlite)).toEqual({
        partner: [{ order_id: 'o-sale', status: 'pending', amount: 10 }],
        organization: [{ order_id: 'o-sale', status: 'pending', amount: 5 }],
      });
    });

    it('earns nobody a commission for an order marked before its payment is settled', async () => {
      const sqlite = store();
      referral(sqlite);
      await mark(sqlite, 'o-sale', { kind: 'gift' });
      expect(await earn(sqlite, 'o-sale', 100)).toBeNull();
      expect(commissionsOf(sqlite)).toEqual({ partner: [], organization: [] });
      // The mark is what stops it: the same payment on an unmarked order earns as always.
      expect(await earn(sqlite, 'o-unpaid', 30)).toMatchObject({
        partner: { orderId: 'o-unpaid', amount: 3 },
        organization: { orderId: 'o-unpaid', amount: 1.5 },
      });
    });
  });
});
