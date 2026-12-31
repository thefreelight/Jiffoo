import { describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));

const { authenticateNativeAdmin } = vi.hoisted(() => ({ authenticateNativeAdmin: vi.fn() }));
vi.mock('./auth', () => ({
  authenticateNativeAdmin,
  authenticateNativeUser: vi.fn(),
  getNativeJwtSecret: vi.fn(),
  createNativeSession: vi.fn(),
  tryNativeAuth: vi.fn(),
}));

import { resolveActivePromotion, tryNativeBokmooPromotions } from './bokmoo-promotions';

const validPromotion = {
  slug: 'black-friday-2026',
  name: 'Black Friday',
  startsAt: '2026-11-25T00:00:00.000Z',
  endsAt: '2026-12-01T23:59:59.000Z',
  discountType: 'percent',
  discountValue: 20,
  banner: { en: { title: 'Black Friday', body: '20% off' }, 'zh-Hans': { title: '黑五', body: '8 折' } },
};

// The core only reads promotions: the public active list, and the discount a cart gets. Creating and
// editing them is the promotions plugin's work, so a write that reaches this double is a failure.
function adminDb(rows: Record<string, unknown>[] = []) {
  const table = rows.map((row) => ({ ...row }));
  const refuse = async (sql: string) => { throw new Error(`the core must not write promotions: ${sql.slice(0, 90)}`); };
  return {
    table,
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        first: async () => {
          if (sql.includes('COUNT(*) AS n FROM native_order_metadata')) {
            return { n: table.filter((row) => row.user_id === values[0] && row.promotion_id === values[1]).length };
          }
          return null;
        },
        all: async () => ({ results: [...table] }),
        run: () => refuse(sql),
      }),
      all: async () => ({ results: [...table] }),
      first: async () => null,
      run: () => refuse(sql),
    }),
  };
}

function env(db: ReturnType<typeof adminDb>) {
  return { DB: db } as never;
}

function request(method: string, path: string, body?: unknown): Request {
  return new Request(`https://api.bokmoo.com${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: 'Bearer admin' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

describe('the banner of a promotion: a template and its words', () => {
  const campaign = {
    ...validPromotion,
    bannerTemplate: 'campaign',
    banner: {
      en: { title: 'Black Friday', body: '20% off', badge: '🔥 Black Friday Sale', subject: 'Physical eSIM & Bluetooth Smart Card', lead: 'Save up to', highlight: '20% OFF', cta: 'Claim 20% OFF' },
      'zh-Hans': { title: '黑五', body: '8 折', badge: '🔥 黑五限时礼遇', highlight: '8 折' },
    },
  };

  it('the storefront is told which template draws the banner, and gets its words in its language', async () => {
    const db = adminDb([{
      id: 'p1', slug: 'black-friday-2026', name: 'Black Friday', status: 'active',
      starts_at: '2026-01-01T00:00:00.000Z', ends_at: '2026-12-31T00:00:00.000Z',
      discount_type: 'percent', discount_value: 20, product_ids_json: null, per_user_limit: 0,
      banner_json: JSON.stringify(campaign.banner), banner_template: 'campaign', rules_url: 'https://bokmoo.com/blackfriday', created_at: '', updated_at: '',
    }]);
    const payload = await (await tryNativeBokmooPromotions(request('GET', '/api/v1/promotions/active?locale=zh-Hans'), env(db))).json();
    expect(payload.data.items[0]).toMatchObject({ bannerTemplate: 'campaign', banner: { badge: '🔥 黑五限时礼遇', highlight: '8 折', title: '黑五' } });
    // a row from before templates existed reads as the plain bar
    const plain = adminDb([{ ...db.table[0]!, banner_template: undefined }]);
    const older = await (await tryNativeBokmooPromotions(request('GET', '/api/v1/promotions/active?locale=en'), env(plain))).json();
    expect(older.data.items[0].bannerTemplate).toBe('default');
    expect(older.data.items[0].banner.cta).toBe('Claim 20% OFF');
  });
});

describe('the admin routes belong to the promotions plugin, not the core', () => {
  it('lets every admin promotions route through, so the request goes on to the plugin modules', async () => {
    // A null here is how a core handler says "not mine": index.ts then tries the plugin modules.
    // It must not depend on the login, the method or the body — the plugin decides all of that.
    for (const admin of [{ id: 'admin-1' }, null]) {
      authenticateNativeAdmin.mockResolvedValue(admin);
      expect(await tryNativeBokmooPromotions(request('GET', '/api/v1/admin/promotions'), env(adminDb()))).toBeNull();
      expect(await tryNativeBokmooPromotions(request('POST', '/api/v1/admin/promotions', validPromotion), env(adminDb()))).toBeNull();
      expect(await tryNativeBokmooPromotions(request('PATCH', '/api/v1/admin/promotions/p1', { status: 'active' }), env(adminDb()))).toBeNull();
      expect(await tryNativeBokmooPromotions(request('DELETE', '/api/v1/admin/promotions/p1'), env(adminDb()))).toBeNull();
    }
    // the core does not even look at the login for these routes
    expect(authenticateNativeAdmin).not.toHaveBeenCalled();
  });

  it('answers CORS preflight for allowed storefront origins only', async () => {
    const preflight = (origin?: string) => new Request('https://api.bokmoo.com/api/v1/promotions/active', {
      method: 'OPTIONS',
      headers: { 'origin': origin ?? '', 'access-control-request-method': 'GET' },
    });
    const allowed = await tryNativeBokmooPromotions(preflight('https://bokmoo.com'), env(adminDb()));
    expect(allowed.status).toBe(204);
    expect(allowed.headers.get('access-control-allow-origin')).toBe('https://bokmoo.com');
    const denied = await tryNativeBokmooPromotions(preflight('https://evil.example'), env(adminDb()));
    expect(denied.status).toBe(403);
  });

  it('marks active-list responses with the storefront CORS origin', async () => {
    const db = adminDb([{
      id: 'p1', slug: 'bf', name: 'BF', status: 'active',
      starts_at: '2026-01-01T00:00:00.000Z', ends_at: '2026-12-31T00:00:00.000Z',
      discount_type: 'percent', discount_value: 20, product_ids_json: null,
      per_user_limit: 0, banner_json: null, rules_url: null, created_at: '', updated_at: '',
    }]);
    const response = await tryNativeBokmooPromotions(
      new Request('https://api.bokmoo.com/api/v1/promotions/active', {
        headers: { origin: 'https://www.bokmoo.com' },
      }), env(db),
    );
    expect(response.headers.get('access-control-allow-origin')).toBe('https://www.bokmoo.com');
  });

  it('serves the active public list with locale-picked banner', async () => {
    const now = Date.now();
    const db = adminDb([{
      id: 'p1', slug: 'black-friday-2026', name: 'Black Friday', status: 'active',
      starts_at: new Date(now - 86_400_000).toISOString(), ends_at: new Date(now + 86_400_000).toISOString(),
      discount_type: 'percent', discount_value: 20, product_ids_json: null,
      per_user_limit: 0,
      banner_json: JSON.stringify({ en: { title: 'BF', body: '20% off' }, 'zh-Hans': { title: '黑五', body: '8 折' } }),
      rules_url: null, created_at: '', updated_at: '',
    }]);
    const response = await tryNativeBokmooPromotions(
      request('GET', '/api/v1/promotions/active?locale=zh-Hans'), env(db),
    );
    const payload = await response.json();
    expect(payload.data.items).toHaveLength(1);
    expect(payload.data.items[0].banner.title).toBe('黑五');
    expect(payload.data.items[0].activeNow).toBe(true);
  });
});

describe('resolveActivePromotion', () => {
  const row = {
    id: 'p1', slug: 'bf', name: 'BF', status: 'active',
    starts_at: '2026-01-01T00:00:00.000Z', ends_at: '2026-12-31T00:00:00.000Z',
    discount_type: 'percent', discount_value: 20, product_ids_json: JSON.stringify(['prod-1']),
    per_user_limit: 1, banner_json: null, rules_url: null, created_at: '', updated_at: '',
  };

  it('picks the covered product discount and skips a spent per-user limit', async () => {
    const db = adminDb([row]);
    const resolved = await resolveActivePromotion(
      env(db), ['prod-1', 'prod-2'],
      new Map([['prod-1', 2]]), new Map([['prod-1', 20]]),
      'user-1',
    );
    expect(resolved?.discountAmount).toBe(8);

    const spent = adminDb([{ ...row, user_id: 'user-1', promotion_id: 'p1' }]);
    const none = await resolveActivePromotion(
      env(spent), ['prod-1'], new Map([['prod-1', 2]]), new Map([['prod-1', 20]]), 'user-1',
    );
    expect(none).toBeNull();
  });
});
