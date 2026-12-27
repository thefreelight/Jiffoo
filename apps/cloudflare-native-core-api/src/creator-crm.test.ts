import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { tryCreatorCrm } from './creator-crm';
import { requireAdminPermission } from './admin-access';
import type { NativeAuthEnv } from './auth';

vi.mock('./admin-access', () => ({
  requireAdminPermission: vi.fn(async () => ({ ok: true, admin: { id: 'operator' } })),
}));

function fixture() {
  const sql = new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE runtime_metadata(key TEXT PRIMARY KEY,value TEXT,updated_at TEXT);
 CREATE TABLE native_plugin_instances(plugin_slug TEXT,instance_key TEXT,enabled INTEGER);
 CREATE TABLE native_affiliate_partners(id TEXT PRIMARY KEY,status TEXT);
 INSERT INTO native_plugin_instances VALUES('creator-crm','default',1),('affiliate','default',1);
 INSERT INTO native_affiliate_partners VALUES('registered','active'),('inactive','disabled');`);
  sql.exec(readFileSync(new URL('../migrations/0098_native_creator_crm.sql', import.meta.url), 'utf8'));
  sql.exec(readFileSync(new URL('../migrations/0099_native_creator_crm_autopilot.sql', import.meta.url), 'utf8'));
  const env = {
    DB: {
      prepare(query: string) {
        const s = sql.prepare(query);
        const methods = (args: any[]) => ({
          first: async () => s.get(...args),
          all: async () => ({ results: s.all(...args) }),
          run: async () => ({ meta: s.run(...args) }),
        });
        return {
          ...methods([]),
          bind: (...args: unknown[]) =>
            methods(
              query.includes('?1') ? [Object.fromEntries(args.map((a, i) => [String(i + 1), a]))] : args,
            ),
        };
      },
    },
  } as unknown as NativeAuthEnv;
  async function call(input?: object, status = 200) {
    const r = await tryCreatorCrm(
      new Request(
        'https://example.test/api/v1/extensions/plugin/creator-crm/api/admin/workspace',
        input ? { method: 'POST', body: JSON.stringify(input) } : {},
      ),
      env,
    );
    expect(r?.status).toBe(status);
    expect(r?.headers.get('cache-control')).toBe('no-store');
    return (await r!.json<{ data: any }>()).data;
  }
  return { call, sql };
}
const person = {
  op: 'add',
  platform: 'Video',
  handle: 'Tester',
  channel: 'email',
  contact: 'review@example.test',
  source: 'business profile',
};
it('requires plugin management authority and enabled installation', async () => {
  const { call, sql } = fixture();
  vi.mocked(requireAdminPermission).mockResolvedValueOnce({
    ok: false,
    response: new Response('{}', { status: 403, headers: { 'cache-control': 'no-store' } }),
  });
  await call(undefined, 403);
  expect(requireAdminPermission).toHaveBeenCalledWith(expect.anything(), expect.anything(), 'plugins.write');
  sql.exec('UPDATE native_plugin_instances SET enabled=0');
  await call(undefined, 404);
  sql.close();
});
it('updates goals, records manual outreach, rejects stale revisions and only links active partners', async () => {
  const { call, sql } = fixture();
  const { plan } = await call({ op: 'plan', name: 'Demo', target: 3 });
  await call({ op: 'target', plan, target: 8 });
  await call({ ...person, plan, source: '' }, 400);
  const { id } = await call({ ...person, plan });
  await call({ ...person, plan }, 409);
  await call({ op: 'save', id, draft: 'draft', revision: 0 });
  await call({ op: 'advance', id, revision: 0 }, 409);
  await call({ op: 'follow', id, revision: 1, date: '2026-02-30' }, 400);
  await call({ op: 'follow', id, revision: 1, date: '2026-12-31' });
  expect((await call()).items[0].draft).toBe('draft');
  for (let revision = 2; revision < 5; revision++) await call({ op: 'advance', revision, id });
  const verify = { op: 'verify', id, revision: 5, partner: 'registered' };
  await call({ ...verify, partner: 'inactive' }, 409);
  sql.exec("UPDATE native_plugin_instances SET enabled=0 WHERE plugin_slug='affiliate'");
  await call(verify, 409);
  sql.exec("UPDATE native_plugin_instances SET enabled=1 WHERE plugin_slug='affiliate'");
  await call(verify);
  const data = await call();
  expect(data.plans[0]).toMatchObject({ verified: 1, total: 1, target: 8 });
  expect(data.items[0]).toMatchObject({ draft: '', follow_up: null, stage: 4 });
  expect(JSON.parse(data.items[0].history)).toHaveLength(7);
  sql.close();
});
it('honors suppression across plans and rejects reimport under another handle', async () => {
  const { call, sql } = fixture();
  for (const name of ['One', 'Two']) {
    const { plan } = await call({ op: 'plan', name, target: 1 });
    await call({ ...person, plan });
  }
  const { items, plan } = await call();
  await call({ op: 'stop', id: items[0].id, revision: 0 });
  expect(sql.prepare('SELECT count(*) AS n FROM native_creator_members WHERE stopped=1').get()?.n).toBe(2);
  await call({ ...person, plan, handle: 'Other' }, 409);
  await call({ op: 'advance', id: items[0].id, revision: 1 }, 409);
  sql.close();
});
