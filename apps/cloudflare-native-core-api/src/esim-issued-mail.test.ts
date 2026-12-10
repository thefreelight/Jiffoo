import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it, vi } from 'vitest';

// The outbox imports the SMTP transport; that one talks to a Cloudflare-only socket
// module that does not load under vitest. The outbox itself is real.
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('./smtp', () => ({ sendSmtpEmail: vi.fn(async () => '<sent@test.local>') }));

// The catch-up's own query decides who is written to: which deliveries are recent, which
// already have their mail. A database that only matches on SQL text cannot show whether it
// decides right, so it runs here against the real migration schema.
const { catchUpEsimIssuedMails, ESIM_ISSUED_MAIL_CATCH_UP_MS } = await import('./boss-orders');

const migrations = resolve(import.meta.dirname, '../migrations');
const NOW = new Date('2026-12-10T08:00:00.000Z');
const HOUR = 60 * 60_000;
const ICCID = '76010150';
const LPA = 'LPA:1$smdp.example.test$MATCH-1234-ABCD';

interface Statement { sql: string; args: unknown[] }
const isQuery = (sql: string) => /^\s*(SELECT|WITH)\b/i.test(sql);
// The D1 surface the outbox and the lookup use, over node:sqlite.
function d1(sqlite: DatabaseSync) {
  const execute = (bound: Statement) => ({
    first: async <T,>() => (isQuery(bound.sql) ? (sqlite.prepare(bound.sql).get(...bound.args) ?? null) as T | null : null),
    all: async <T,>() => ({ success: true, results: sqlite.prepare(bound.sql).all(...bound.args) as T[], meta: {} }),
    run: async () => { sqlite.prepare(bound.sql).run(...bound.args); return { success: true, results: [], meta: {} }; },
  });
  const prepare = (sql: string) => ({ ...execute({ sql, args: [] }), bind: (...args: unknown[]) => execute({ sql, args }) });
  return { DB: { prepare } };
}

function openDatabase(): DatabaseSync {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys = ON;');
  for (const file of readdirSync(migrations).filter((name) => name.endsWith('.sql')).sort()) {
    sqlite.exec(readFileSync(resolve(migrations, file), 'utf8'));
  }
  return sqlite;
}

function store() {
  const sqlite = openDatabase();
  const at = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * HOUR).toISOString();
  const user = (id: string, email: string) => sqlite.prepare(
    `INSERT INTO native_users (id, email, username, role, password_salt, password_hash, updated_at, migrated_at)
     VALUES (?, ?, ?, 'USER', 's', 'h', ?, ?)`,
  ).run(id, email, id, at(1000), at(1000));
  const order = (id: string, userId: string, status: string, hoursAgo: number) => {
    sqlite.prepare(
      `INSERT INTO native_order_snapshots (id, user_id, status, searchable_text, payload, source_updated_at, imported_at, order_number)
       VALUES (?, ?, ?, '', ?, ?, ?, ?)`,
    ).run(id, userId, status, JSON.stringify({
      id, status, paymentStatus: 'PAID', locale: 'zh-CN',
      items: [{ id: `line-${id}`, productId: 'boss-HKMO-1GB-7D', productName: 'HK/MO 1GB 7D', quantity: 1 }],
    }), at(hoursAgo), at(hoursAgo + 1), `BM-${id}`);
    sqlite.prepare(
      `INSERT INTO native_order_metadata (order_id, user_id, idempotency_key, payment_status, currency, total_amount)
       VALUES (?, ?, ?, 'PAID', 'USD', 2.5)`,
    ).run(id, userId, `key-${id}`);
  };
  const line = (orderId: string, userId: string, status: string, payload: Record<string, unknown>, hoursAgo: number) => sqlite.prepare(
    `INSERT INTO native_boss_order_lines (id, order_id, line_item_id, user_id, product_id, boss_odoo_id, boss_default_code, quantity,
       status, boss_order_no, payload_json, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'boss-HKMO-1GB-7D', 12, 'HKMO-1GB-7D', 1, ?, 'BOSS-1', ?, ?, ?)`,
  ).run(`line-row-${orderId}`, orderId, `line-${orderId}`, userId, status, JSON.stringify(payload), at(hoursAgo), at(hoursAgo));
  const mail = (dedupeKey: string, orderId: string) => sqlite.prepare(
    `INSERT INTO native_email_outbox (id, dedupe_key, message_type, order_id, recipient, subject, text_body, html_body,
       status, next_attempt_at, created_at, updated_at)
     VALUES (?, ?, 'esim.issued', ?, 'buyer@example.test', 'subject', 'text', 'html', 'SENT', ?, ?, ?)`,
  ).run(`mail-${dedupeKey}`, dedupeKey, orderId, at(1), at(1), at(1));
  const issuedMail = (orderId: string) => sqlite.prepare('SELECT recipient, subject, text_body, html_body FROM native_email_outbox WHERE dedupe_key = ?').get(`esim-issued:${orderId}`) as
    { recipient: string; subject: string; text_body: string; html_body: string } | undefined;
  const mailCount = () => (sqlite.prepare('SELECT COUNT(*) AS n FROM native_email_outbox').get() as { n: number }).n;
  user('buyer', 'buyer@example.test');
  user('someone-else', 'other@example.test');
  const env = { DB: d1(sqlite).DB, JWT_SECRET: 'jwt', BOSS_API_KEY: 'boss-key', SITE_NAME: 'Test Store' } as never;
  return { env, at, order, line, mail, issuedMail, mailCount };
}

describe('the plan-is-with-the-buyer mail for deliveries that have none yet, against the real schema', () => {
  it('is sent for a recent delivery, with the eSIM\'s code found on an earlier order of the same buyer — and only once', async () => {
    const s = store();
    // Two hours ago a plan was added to an eSIM issued ten days ago; that earlier order has its mail, the new one has none.
    s.order('recent', 'buyer', 'DELIVERED', 2);
    s.line('recent', 'buyer', 'completed', { bossOrder: { iccid: ICCID, upstreamStatus: 'DONE' } }, 2);
    s.order('origin', 'buyer', 'DELIVERED', 240);
    s.line('origin', 'buyer', 'completed', { bossOrder: { iccid: ICCID }, installCredentials: { iccid: ICCID, lpaString: LPA } }, 240);
    s.mail('esim-issued:origin', 'origin');

    await expect(catchUpEsimIssuedMails(s.env, { now: NOW })).resolves.toEqual({ queued: 1 });
    const mail = s.issuedMail('recent');
    expect(mail?.recipient).toBe('buyer@example.test');
    expect(mail?.text_body).toContain(LPA);
    expect(mail?.html_body).toContain('data:image/png;base64,');
    expect(s.mailCount()).toBe(2);

    // The next minute finds nothing left to send.
    await expect(catchUpEsimIssuedMails(s.env, { now: NOW })).resolves.toEqual({ queued: 0 });
    expect(s.mailCount()).toBe(2);
  });

  it('is not sent for a delivery older than the window, nor for an order that is not delivered, nor twice for one order', async () => {
    const s = store();
    s.order('too-old', 'buyer', 'DELIVERED', ESIM_ISSUED_MAIL_CATCH_UP_MS / HOUR + 1);
    s.line('too-old', 'buyer', 'completed', { bossOrder: { iccid: '76010101' } }, 24 * 3 + 1);
    // The store is still provisioning this one: its order has not been delivered.
    s.order('still-open', 'buyer', 'PROCESSING', 1);
    s.line('still-open', 'buyer', 'completed', { bossOrder: { iccid: '76010102' } }, 1);
    s.order('already-written', 'buyer', 'DELIVERED', 1);
    s.line('already-written', 'buyer', 'completed', { bossOrder: { iccid: '76010103' } }, 1);
    s.mail('esim-issued:already-written', 'already-written');

    await expect(catchUpEsimIssuedMails(s.env, { now: NOW })).resolves.toEqual({ queued: 0 });
    expect(s.mailCount()).toBe(1);

    // Inside a wider window the old delivery is written to, the one still open is not, and nothing is written twice.
    await expect(catchUpEsimIssuedMails(s.env, { now: NOW, withinMs: 10 * 24 * HOUR })).resolves.toEqual({ queued: 1 });
    expect(s.issuedMail('too-old')?.text_body).toContain('HK/MO 1GB 7D');
    expect(s.issuedMail('still-open')).toBeUndefined();
    expect(s.mailCount()).toBe(2);
  });

  it('never carries a code from another buyer\'s order', async () => {
    const s = store();
    s.order('recent', 'buyer', 'DELIVERED', 2);
    s.line('recent', 'buyer', 'completed', { bossOrder: { iccid: ICCID } }, 2);
    // Another buyer holds an eSIM with the same number on record and has a code for it.
    s.order('theirs', 'someone-else', 'DELIVERED', 240);
    s.line('theirs', 'someone-else', 'completed', { bossOrder: { iccid: ICCID, activationCode: LPA } }, 240);
    s.mail('esim-issued:theirs', 'theirs');

    await expect(catchUpEsimIssuedMails(s.env, { now: NOW })).resolves.toEqual({ queued: 1 });
    const mail = s.issuedMail('recent');
    expect(mail?.text_body).not.toContain(LPA);
    expect(mail?.text_body).not.toContain('MATCH-1234-ABCD');
    expect(mail?.html_body).not.toContain('data:image/png');
    expect(mail?.text_body).toContain('HK/MO 1GB 7D');
  });

  it('does nothing while the eSIM platform is not configured', async () => {
    const s = store();
    s.order('recent', 'buyer', 'DELIVERED', 2);
    s.line('recent', 'buyer', 'completed', { bossOrder: { iccid: ICCID, activationCode: LPA } }, 2);
    await expect(catchUpEsimIssuedMails({ ...s.env, BOSS_API_KEY: ' ' }, { now: NOW })).resolves.toEqual({ queued: 0 });
    expect(s.mailCount()).toBe(0);
  });
});
