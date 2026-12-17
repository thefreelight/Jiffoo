import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';

// What the native checkout answers when nobody is signed in, and what becomes of a request no
// native handler takes on an instance whose CORE_ORIGIN is its own address.
//
// Before this: a signed-out request was "declined" (null) and fell through to the fallback proxy,
// which sent it back to the same worker; the edge answered 522 and the storefront — which acts
// on 401 — could only tell the shopper that something went wrong.
//
// The address rule is here too: the storefront hides its address form for a product marked
// requiresShipping:false, so the core must not demand an address for such a product.
const { authenticateNativeUser, getNativeStripeSecret, getNativePluginConfig } = vi.hoisted(() => ({
  authenticateNativeUser: vi.fn(),
  getNativeStripeSecret: vi.fn(),
  getNativePluginConfig: vi.fn(),
}));
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
// The real modules stay in place for every other route; only the calls these tests are about
// are held back.
vi.mock('./auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./auth')>()),
  authenticateNativeUser,
}));
vi.mock('./plugin-settings', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plugin-settings')>()),
  getNativeStripeSecret,
  getNativePluginConfig,
}));
vi.mock('./bokmoo-promotions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./bokmoo-promotions')>()),
  resolveActivePromotion: vi.fn().mockResolvedValue(null),
}));
// Only the settling call is held back; the worker's own wallet routes keep their real module.
vi.mock('./native-wallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./native-wallet')>()),
  settleNativeWalletCheckout: vi.fn(),
}));

import worker from './index';
import { tryNativeCheckout as checkout } from './checkout';
import { tryNativeShipping } from './shipping';

const USER = { id: 'user-signin-1', email: 'signin@bokmoo.com', username: 'signin', role: 'USER' };
const OWN_ORIGIN = 'https://api.example.test';

// Records every statement the checkout sends, so a refused request can be shown to have
// written nothing.
function recordingDb() {
  const statements: string[] = [];
  const prepare = (sql: string) => {
    statements.push(sql);
    const statement = {
      bind: () => statement,
      first: async () => null,
      all: async () => ({ results: [] }),
      run: async () => ({ success: true }),
    };
    return statement;
  };
  return { statements, db: { prepare, batch: async (given: unknown[]) => given } };
}

const env = (db: unknown, extra: Record<string, unknown> = {}) => ({
  DB: db,
  JWT_SECRET: 'test-secret',
  NATIVE_CHECKOUT_ENABLED: 'true',
  ...extra,
});
const json = (method: string, path: string, body?: unknown) => new Request(`${OWN_ORIGIN}${path}`, {
  method,
  headers: { 'content-type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

describe('native checkout asked by someone who is not signed in', () => {
  beforeEach(() => {
    authenticateNativeUser.mockReset();
    authenticateNativeUser.mockResolvedValue(null);
  });

  const item = { productId: 'card-10', variantId: 'card-10-v1', quantity: 1 };

  it.each([
    ['POST', '/api/v1/orders', { items: [item] }],
    ['POST', '/api/v1/orders/ord_1/cancel', {}],
    ['POST', '/api/v1/payments/sessions', { orderId: 'ord_1', paymentMethod: 'epay' }],
    ['POST', '/api/v1/payments/create-session', { orderId: 'ord_1', paymentMethod: 'epay' }],
    ['POST', '/api/v1/payments/epay/session', { orderId: 'ord_1' }],
    ['POST', '/api/v1/payments/intents', { orderId: 'ord_1' }],
    ['GET', '/api/v1/payments/sessions/sess_1'],
    ['GET', '/api/v1/payments/verify/sess_1'],
  ])('%s %s is told to sign in, and nothing is written', async (method, path, body) => {
    const { statements, db } = recordingDb();
    const response = await checkout(json(method as string, path as string, body), env(db) as never, async () => null);
    expect(response?.status).toBe(401);
    expect(response?.headers.get('x-jiffoo-runtime')).toBe('cloudflare-native-d1-checkout');
    expect(await response?.json()).toEqual({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Login required' },
    });
    expect(statements).toEqual([]);
  });

  it('goes through the whole worker the same way', async () => {
    const { db } = recordingDb();
    const response = await worker.fetch(
      json('POST', '/api/orders', { items: [item] }),
      { ...env(db), CORE_ORIGIN: OWN_ORIGIN } as never,
      { waitUntil: vi.fn(), passThroughOnException: vi.fn() } as never,
    );
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({
      success: false,
      error: { code: 'UNAUTHORIZED', message: 'Login required' },
    });
  });

  it('a signed-in shopper still reaches order creation', async () => {
    authenticateNativeUser.mockResolvedValue(USER);
    const { statements, db } = recordingDb();
    const response = await checkout(json('POST', '/api/v1/orders', { items: [item] }), env(db) as never, async () => null);
    // The product is unknown to this test's catalog, so creation stops at "not available" —
    // past the sign-in check, which is what this case is about.
    expect(response?.status).toBe(404);
    expect(statements).toEqual([]);
  });

  it('leaves the checkout to the legacy backend when the instance has not turned it on', async () => {
    const response = await checkout(
      json('POST', '/api/v1/orders', { items: [item] }),
      env(recordingDb().db, { NATIVE_CHECKOUT_ENABLED: 'false' }) as never,
      async () => null,
    );
    expect(response).toBeNull();
    // The easy-pay session route has its own switch.
    const epay = await checkout(
      json('POST', '/api/v1/payments/epay/session', { orderId: 'ord_1' }),
      env(recordingDb().db, { NATIVE_CHECKOUT_ENABLED: 'false' }) as never,
      async () => null,
    );
    expect(epay).toBeNull();
  });

  it('choosing a shipping method is told to sign in too', async () => {
    const response = await tryNativeShipping(
      json('POST', '/api/v1/shipping/select', {}),
      env(recordingDb().db) as never,
    );
    expect(response?.status).toBe(401);
    await expect(response?.json()).resolves.toMatchObject({ error: { code: 'UNAUTHORIZED' } });
  });
});

describe('which orders need a delivery address', () => {
  beforeEach(() => {
    authenticateNativeUser.mockReset();
    authenticateNativeUser.mockResolvedValue(USER);
  });

  const product = (productKind: string, requiresShipping?: boolean) => ({
    id: 'card-10',
    name: 'API credit card',
    productKind,
    ...(requiresShipping === undefined ? {} : { requiresShipping }),
    currency: 'CNY',
    variants: [{ id: 'card-10-v1', salePrice: 68, baseStock: 999, isActive: true }],
  });
  // Reads the answer once (a response body can be read one time only) and hands both on.
  const place = async (catalog: ReturnType<typeof product>, body: Record<string, unknown> = {}) => {
    const { db } = recordingDb();
    const response = await checkout(
      json('POST', '/api/v1/orders', { items: [{ productId: 'card-10', variantId: 'card-10-v1', quantity: 1 }], ...body }),
      env(db) as never,
      async () => catalog as never,
    );
    return { status: response?.status, payload: (await response?.json()) as { error?: { code?: string } } };
  };
  // The form the storefront sends for a product it shows no address fields for: contact
  // details only, the address fields present but blank.
  const contactOnly = {
    shippingAddress: { firstName: '', lastName: '', phone: '13800000000', addressLine1: '', city: '', state: '', country: '', postalCode: '' },
  };

  it.each(['consumable', 'goods'])('a %s marked as not shipped is ordered without an address', async (productKind) => {
    const { status } = await place(product(productKind, false), contactOnly);
    expect(status).toBe(201);
  });

  it.each(['consumable', 'goods'])('a %s that is shipped still needs a complete address', async (productKind) => {
    const { status, payload } = await place(product(productKind, true), contactOnly);
    expect(status).toBe(400);
    expect(payload.error?.code).toBe('SHIPPING_ADDRESS_REQUIRED');
  });

  it.each(['consumable', 'goods'])('a %s that does not say either way is treated as shipped', async (productKind) => {
    const { status, payload } = await place(product(productKind), contactOnly);
    expect(status).toBe(400);
    expect(payload.error?.code).toBe('SHIPPING_ADDRESS_REQUIRED');
  });

  it.each(['consumable', 'goods'])('a shipped %s is ordered once the address is complete', async (productKind) => {
    const { status } = await place(product(productKind, true), {
      shippingAddress: { firstName: '检查', lastName: '访客', phone: '13800000000', addressLine1: '检查用地址', city: '检查市', country: 'CN' },
    });
    expect(status).toBe(201);
  });

  it('a service is ordered without an address whatever the catalog says', async () => {
    const { status } = await place(product('service', true), contactOnly);
    expect(status).toBe(201);
  });
});

describe('a request no native handler takes', () => {
  const ctx = () => ({ waitUntil: vi.fn(), passThroughOnException: vi.fn() }) as never;

  it('is answered as unknown when CORE_ORIGIN is this worker\'s own address', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch');
    try {
      const response = await worker.fetch(
        new Request(`${OWN_ORIGIN}/api/v1/not-a-route?x=1`, { method: 'POST', body: '{}' }),
        { ...env(recordingDb().db), CORE_ORIGIN: OWN_ORIGIN } as never,
        ctx(),
      );
      expect(response.status).toBe(404);
      expect(response.headers.get('x-jiffoo-runtime')).toBe('cloudflare-native-unrouted');
      expect(response.headers.get('cache-control')).toBe('no-store');
      await expect(response.json()).resolves.toEqual({
        success: false,
        error: { code: 'ROUTE_NOT_FOUND', message: 'No handler for /api/v1/not-a-route on this instance' },
        message: 'No handler for /api/v1/not-a-route on this instance',
      });
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      upstream.mockRestore();
    }
  });

  it('is answered the same way when CORE_ORIGIN is not an address at all', async () => {
    const upstream = vi.spyOn(globalThis, 'fetch');
    try {
      const response = await worker.fetch(
        new Request(`${OWN_ORIGIN}/api/v1/not-a-route`),
        { ...env(recordingDb().db), CORE_ORIGIN: 'not a url' } as never,
        ctx(),
      );
      expect(response.status).toBe(404);
      expect(upstream).not.toHaveBeenCalled();
    } finally {
      upstream.mockRestore();
    }
  });

  it('is still passed to a legacy backend that lives somewhere else', async () => {
    const legacy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response('{"success":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    try {
      const response = await worker.fetch(
        new Request(`${OWN_ORIGIN}/api/v1/not-a-route?x=1`, { method: 'POST', body: '{}' }),
        { ...env(recordingDb().db), CORE_ORIGIN: 'https://legacy.example.test' } as never,
        ctx(),
      );
      expect(response.status).toBe(200);
      expect(response.headers.get('x-jiffoo-runtime')).toBe('cloudflare-fallback-origin');
      expect(legacy).toHaveBeenCalledTimes(1);
      expect(String(legacy.mock.calls[0]?.[0])).toBe('https://legacy.example.test/api/v1/not-a-route?x=1');
    } finally {
      legacy.mockRestore();
    }
  });
});
