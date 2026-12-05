import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The auth chain pulls in worker-only sockets. Deletion needs only the
// authenticated identity, the real native_users row and env.DB, so the rows
// are read from a real database that ran the whole migration line.
const PASSWORD = 'correct horse battery staple';
let sqlite: DatabaseSync;
const authenticateNativeUser = vi.fn();
const findNativeUserById = vi.fn(async (_env: unknown, id: string) =>
  sqlite.prepare('SELECT * FROM native_users WHERE id = ?1').get(id) ?? null);
const verifyNativePassword = vi.fn(async (_user: unknown, password: string) => password === PASSWORD);
vi.mock('./auth', () => ({
  authenticateNativeUser,
  authenticateNativeAdmin: vi.fn(async () => null),
  createNativeUser: vi.fn(),
  findNativeUserById,
  findNativeUserByEmail: vi.fn(async () => null),
  nativePublicUser: vi.fn(),
  updateNativePassword: vi.fn(),
  verifyNativePassword,
}));
vi.mock('./email-verification', () => ({ sendNativeVerificationCode: vi.fn(), verifyNativeEmailCode: vi.fn() }));
vi.mock('./auth-rate-limit', () => ({ consumeVerificationRateLimit: vi.fn(), requestIp: vi.fn(() => '198.51.100.9') }));

// Importing the module registers the FirePath purge.
const { tryNativeShopperAccount } = await import('./shopper-account');
const { registerShopperAccountPurge } = await import('./account-purge');
await import('./firepath-core');

const migrations = resolve(import.meta.dirname, '../migrations');
const T0 = '2026-01-01T00:00:00Z';

interface Statement { sql: string; args: unknown[] }
const isQuery = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);

// Minimal faithful D1 surface over node:sqlite: a batch is one transaction.
function d1(database: DatabaseSync) {
  const execute = (bound: Statement) => ({
    sql: bound.sql,
    args: bound.args,
    first: async <T,>() => (isQuery(bound.sql) ? (database.prepare(bound.sql).get(...bound.args) as T | null) : null),
    all: async <T,>() => ({ success: true, results: database.prepare(bound.sql).all(...bound.args) as T[], meta: {} }),
    run: async () => ({ success: true, results: [], meta: { changes: Number(database.prepare(bound.sql).run(...bound.args).changes) } }),
  });
  const prepare = (sql: string) => ({ ...execute({ sql, args: [] }), bind: (...args: unknown[]) => execute({ sql, args }) });
  return {
    DB: {
      prepare,
      batch: async (statements: Statement[]) => {
        database.exec('BEGIN');
        try {
          for (const statement of statements) database.prepare(statement.sql).run(...statement.args);
          database.exec('COMMIT');
        } catch (error) {
          database.exec('ROLLBACK');
          throw error;
        }
        return statements.map(() => ({ success: true, results: [], meta: {} }));
      },
    },
  };
}

function seedUser(id: string) {
  sqlite.prepare(`INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at)
    VALUES (?1, ?2, ?1, 'USER', 'salt', 'hash', ?3)`).run(id, `${id}@example.com`, T0);
}

function seedFirepath(userId: string) {
  sqlite.prepare(`INSERT INTO firepath_profiles (user_id, created_at, updated_at) VALUES (?1, ?2, ?2)`).run(userId, T0);
  sqlite.prepare(`INSERT INTO firepath_transactions
    (id, user_id, amount_minor, direction, category, account_id, occurred_at, created_at)
    VALUES (?1, ?2, -3800, 'expense', 'food', 'personal-default', ?3, ?3)`).run(`${userId}-tx`, userId, T0);
  sqlite.prepare(`INSERT INTO firepath_mission_completions
    (id, user_id, mission_id, mission_date, reward_xp, reward_energy, completed_at)
    VALUES (?1, ?2, 'record-expense', ?3, 20, 10, ?3)`).run(`${userId}-mission`, userId, T0);
}

function firepathRows(userId: string) {
  const count = (table: string) =>
    (sqlite.prepare(`SELECT COUNT(*) AS total FROM ${table} WHERE user_id = ?1`).get(userId) as { total: number }).total;
  return {
    profiles: count('firepath_profiles'),
    transactions: count('firepath_transactions'),
    missions: count('firepath_mission_completions'),
  };
}

const deletion = (password: string) => new Request('https://api.example/api/v1/account', {
  method: 'DELETE',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ currentPassword: password, confirm: true }),
});

beforeEach(() => {
  vi.clearAllMocks();
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  seedUser('shopper');
  seedUser('bystander');
  seedFirepath('shopper');
  seedFirepath('bystander');
  authenticateNativeUser.mockResolvedValue({ id: 'shopper' });
});

describe('shopper self-service account deletion', () => {
  it('erases the shopper and their FirePath rows in the same batch', async () => {
    const response = await tryNativeShopperAccount(deletion(PASSWORD), d1(sqlite) as never);
    expect(response?.status).toBe(200);
    await expect(response?.json()).resolves.toMatchObject({ success: true, data: { deleted: true } });

    expect(firepathRows('shopper')).toEqual({ profiles: 0, transactions: 0, missions: 0 });
    expect(sqlite.prepare(`SELECT email, is_active FROM native_users WHERE id = 'shopper'`).get())
      .toEqual({ email: 'deleted-shopper@deleted.invalid', is_active: 0 });
  });

  it('leaves other shoppers untouched', async () => {
    await tryNativeShopperAccount(deletion(PASSWORD), d1(sqlite) as never);
    expect(firepathRows('bystander')).toEqual({ profiles: 1, transactions: 1, missions: 1 });
    expect(sqlite.prepare(`SELECT email, is_active FROM native_users WHERE id = 'bystander'`).get())
      .toEqual({ email: 'bystander@example.com', is_active: 1 });
  });

  it('changes nothing when the current password is wrong', async () => {
    const response = await tryNativeShopperAccount(deletion('wrong password'), d1(sqlite) as never);
    expect(response?.status).toBe(401);
    expect(firepathRows('shopper')).toEqual({ profiles: 1, transactions: 1, missions: 1 });
    expect(sqlite.prepare(`SELECT is_active FROM native_users WHERE id = 'shopper'`).get()).toEqual({ is_active: 1 });
  });

  it('keeps the account when a purge fails, because the batch is atomic', async () => {
    const unregister = registerShopperAccountPurge(async (env) => [
      env.DB.prepare('DELETE FROM table_that_does_not_exist WHERE user_id = ?1').bind('shopper'),
    ]);
    try {
      await expect(tryNativeShopperAccount(deletion(PASSWORD), d1(sqlite) as never)).rejects.toThrow();
    } finally {
      unregister();
    }
    expect(firepathRows('shopper')).toEqual({ profiles: 1, transactions: 1, missions: 1 });
    expect(sqlite.prepare(`SELECT email, is_active FROM native_users WHERE id = 'shopper'`).get())
      .toEqual({ email: 'shopper@example.com', is_active: 1 });
  });
});
