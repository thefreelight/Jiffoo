import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tryNativeMarketplace } from './marketplace';
import { requireAdminPermission } from './admin-access';
import { readTrafficReport } from './traffic';

vi.mock('./auth', () => ({ authenticateNativeAdmin: vi.fn() }));
vi.mock('./traffic', () => ({ readTrafficReport: vi.fn() }));
vi.mock('./admin-access', () => ({
  requireAdminPermission: vi.fn(),
  adminHasPermission: (access: string[], permission: string) => access.includes(permission),
}));

const request = new Request('https://example.org/api/v1/admin/market/growth?tz=480');
function instance(slugs: string[], options: { disabled?: boolean; free?: boolean; noKey?: boolean; deny?: string } = {}) {
  const fetch = vi.fn(async (req: Request) => {
    if (req.method === 'HEAD') {
      if (req.headers.get('x-jiffoo-license-key') !== 'JIF-TEST') return new Response(null, { status: 401 });
      return new Response(null, { status: options.deny && req.url.includes(options.deny) ? 402 : 200 });
    }
    return Response.json({ data: { items: slugs.filter(slug => slug !== 'creator-crm').map(slug => ({
      slug, kind: 'plugin', sellableVersion: '0.0.1', installable: true, packageAccess: 'license',
      pricingModel: 'member', freeBase: options.free || slug === 'traffic-analytics',
    })) } });
  });
  const prepare = vi.fn((sql: string) => {
    const stmt = {
      bind: (..._args: unknown[]) => stmt,
      first: async () => {
        if (sql.includes('native_settings')) return options.noKey ? null : { settings: '{"platformLicenseKey":"JIF-TEST"}' };
        if (sql.includes('COUNT')) return { n: 3 };
        return null;
      },
      all: async () => ({ results: slugs.map(plugin_slug => ({ plugin_slug, enabled: options.disabled ? 0 : 1 })) }),
    };
    return stmt;
  });
  return { fetch, prepare, run: () => tryNativeMarketplace(request, { PLATFORM_API: { fetch }, DB: { prepare } } as never) };
}
async function metrics(env: ReturnType<typeof instance>) {
  const response = await env.run();
  expect(response?.headers.get('cache-control')).toContain('no-store');
  return (await response!.json() as { data: unknown }).data;
}
describe('paid dashboard metrics', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(requireAdminPermission).mockResolvedValue({ ok: true, access: ['plugins.read', 'plugins.write', 'support.read'] } as never);
    vi.mocked(readTrafficReport).mockResolvedValue({
      collection: 'on', summary: { visits: 12 }, channels: [{ channel: 'ai', visits: 0 }, { channel: 'search', visits: 6 }],
    } as never);
  });
  it('checks dashboard permission before any storage or marketplace work', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
    const env = instance(['affiliate']);
    expect((await env.run())?.status).toBe(403);
    expect(env.prepare).not.toHaveBeenCalled();
  });
  it('never queries providers for missing, disabled, unlicensed or base-only installations', async () => {
    for (const env of [instance([]), instance(['affiliate'], { disabled: true }), instance(['affiliate'], { noKey: true }),
      instance(['traffic-analytics', 'seo']), instance(['affiliate'], { free: true }), instance(['creator-crm'])]) {
      expect(await metrics(env)).toEqual([]);
      expect(env.prepare.mock.calls.some(([sql]) => sql.includes('COUNT'))).toBe(false);
    }
    expect(readTrafficReport).not.toHaveBeenCalled();
  });
  it('isolates an expired grant and returns only approved aggregates including real zero', async () => {
    const env = instance(['programmatic-seo', 'aeo-booster', 'traffic-analytics', 'affiliate'], { deny: 'programmatic-seo' });
    expect(await metrics(env)).toEqual([{ id: 'affiliate', value: 3 }, { id: 'visits', value: 12 }, { id: 'ai', value: 0 }]);
    expect(env.fetch.mock.calls.filter(([req]) => req.method === 'HEAD')).toHaveLength(3);
  });
  it('hides support when staff lack permission and hides paused traffic', async () => {
    vi.mocked(requireAdminPermission).mockResolvedValue({ ok: true, access: ['plugins.read'] } as never);
    vi.mocked(readTrafficReport).mockResolvedValue({ collection: 'paused' } as never);
    expect(await metrics(instance(['support-hub', 'programmatic-seo', 'traffic-analytics']))).toEqual([]);
  });
  it('fails closed on unavailable catalog and keeps unrelated metrics on report errors', async () => {
    const env = instance(['affiliate']);
    env.fetch.mockRejectedValueOnce(new Error('offline'));
    expect(await metrics(env)).toEqual([]);
    vi.mocked(readTrafficReport).mockRejectedValueOnce(new Error('offline'));
    expect(await metrics(instance(['support-hub', 'aeo-booster', 'traffic-analytics']))).toEqual([{ id: 'support', value: 3 }]);
  });
});

it('counts real SQL rows in the local day, omitting reversals, empty chats and duplicate outreach', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { growthSummary } = await import('./growth-summary');
  const db = new DatabaseSync(':memory:');
  const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-28T00:00:00Z'));
  try {
    db.exec(`
      CREATE TABLE native_affiliate_commissions (order_id TEXT, status TEXT, created_at TEXT);
      INSERT INTO native_affiliate_commissions VALUES
        ('a','paid','2026-12-27 16:00:00'),('b','reversed','2026-12-28 00:00:00'),
        ('c','pending','2026-12-28 16:00:00'),('d','pending','2026-12-27 15:59:59');
      CREATE TABLE native_support_hub_conversations (installation_id TEXT, message_count INTEGER, created_at TEXT);
      INSERT INTO native_support_hub_conversations VALUES
        ('default',0,'2026-12-28T00:00:00.000Z'),('other',1,'2026-12-28T00:00:00.000Z');
      CREATE TABLE native_creator_members (contact_key TEXT, channel TEXT, last_outreach_at TEXT);
      INSERT INTO native_creator_members VALUES
        ('a','email','2026-12-28T00:00:00.000Z'),('a','email','2026-12-28T00:00:00.000Z');
    `);
    const DB = { prepare: (sql: string) => ({ bind: (a: string, b: string) => ({
      first: () => db.prepare(sql).get({ '1': a, '2': b }),
    }) }) };
    expect(await growthSummary({ DB } as never, new Set(['affiliate','support-hub','creator-crm']), false, '480'))
      .toEqual([{ id: 'affiliate', value: 1 }, { id: 'support', value: 0 }, { id: 'creator', value: 1 }]);
  } finally {
    now.mockRestore();
    db.close();
  }
});
