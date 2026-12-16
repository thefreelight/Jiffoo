import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { authenticateNativeUser } = vi.hoisted(() => ({
  authenticateNativeUser: vi.fn(),
}));
vi.mock('./auth', () => ({
  authenticateNativeUser,
  getNativeJwtSecret: vi.fn(),
  createNativeSession: vi.fn(),
  tryNativeAuth: vi.fn(),
}));
vi.mock('./plugin-settings', () => ({
  getNativeStripeSecret: vi.fn(),
  getNativePluginConfig: vi.fn(),
  getNativePluginSecret: vi.fn(),
}));
vi.mock('./bokmoo-promotions', () => ({ resolveActivePromotion: vi.fn().mockResolvedValue(null) }));
vi.mock('./native-wallet', () => ({ settleNativeWalletCheckout: vi.fn() }));

import { epayNotifyUrl, tryNativeCheckout } from './checkout';

const USER = { id: 'user-epay-1', email: 'buyer@example.com', username: 'buyer', role: 'USER' };
const EPAY_KEY = 'epay-secret-test-key';

function signEpay(params: Record<string, string>, key: string): string {
  const plain = Object.keys(params)
    .filter((k) => k !== 'sign' && k !== 'sign_type' && params[k] !== '' && params[k] != null)
    .sort()
    .map((k) => `${k}=${params[k]}`)
    .join('&') + key;
  return createHash('md5').update(plain).digest('hex');
}

function makeOrderRow(overrides: Partial<{ payment_status: string; currency: string; total_amount: number; items: Array<Record<string, unknown>> }> = {}) {
  const currency = overrides.currency ?? 'CNY';
  const totalAmount = overrides.total_amount ?? 6.9;
  const items = overrides.items ?? [{ productName: 'AI Code Pack', unitPrice: totalAmount, quantity: 1 }];
  return {
    payload: JSON.stringify({ id: 'ord-epay-1', currency, totalAmount, items }),
    total_amount: totalAmount,
    currency,
    payment_status: overrides.payment_status ?? 'PENDING',
  };
}

function makeDb(orderRow: ReturnType<typeof makeOrderRow> | null) {
  const inserts: Array<{ sql: string; values: unknown[] }> = [];
  const db = {
    prepare: (sql: string) => ({
      bind: (...values: unknown[]) => ({
        first: async () => (sql.includes('FROM native_order_snapshots') ? orderRow : null),
        run: async () => {
          inserts.push({ sql, values });
          return { success: true, meta: { changes: 1 } };
        },
      }),
      first: async () => null,
      run: async () => ({ success: true, meta: { changes: 1 } }),
    }),
    batch: async (statements: unknown[]) => statements,
  };
  return { db, inserts };
}

let subtleSpy: ReturnType<typeof vi.spyOn> | null = null;
let fetchSpy: ReturnType<typeof vi.spyOn> | null = null;

beforeEach(() => {
  authenticateNativeUser.mockReset();
  authenticateNativeUser.mockResolvedValue(USER);
  const originalDigest = crypto.subtle.digest.bind(crypto.subtle);
  subtleSpy = vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm, data) => {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    if (name.toUpperCase() === 'MD5') {
      const bytes = ArrayBuffer.isView(data)
        ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
        : new Uint8Array(data);
      const buf = createHash('md5').update(bytes).digest();
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    return originalDigest(algorithm, data);
  });
});

afterEach(() => {
  subtleSpy?.mockRestore();
  fetchSpy?.mockRestore();
  subtleSpy = null;
  fetchSpy = null;
});

describe('epayNotifyUrl', () => {
  it('derives the webhook URL from the incoming API request origin', () => {
    expect(epayNotifyUrl(new Request('https://api.store.example/api/v1/payments/epay/session'), {}))
      .toBe('https://api.store.example/api/v1/payments/webhook/epay');
    expect(epayNotifyUrl(new Request('https://api.other-store.example/api/v1/payments/epay/session'), {}))
      .toBe('https://api.other-store.example/api/v1/payments/webhook/epay');
  });

  it('honors a valid https EPAY_NOTIFY_URL override and rejects malformed or insecure overrides', () => {
    const req = new Request('https://api.store.example/api/v1/payments/epay/session');
    expect(epayNotifyUrl(req, { EPAY_NOTIFY_URL: 'https://hooks.store.example/epay/cb' }))
      .toBe('https://hooks.store.example/epay/cb');
    expect(epayNotifyUrl(req, { EPAY_NOTIFY_URL: 'http://api.store.example/webhook' })).toBeNull();
    expect(epayNotifyUrl(req, { EPAY_NOTIFY_URL: 'not-a-url' })).toBeNull();
  });
});

describe('EPay session creation', () => {
  it('sends the current instance API origin as notify_url and signs it with MD5', async () => {
    let sentForm: URLSearchParams | null = null;
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      sentForm = new URLSearchParams(String(init?.body ?? ''));
      return new Response(JSON.stringify({ code: 1, payurl: 'https://pay.gateway.example/order/1' }), { status: 200 });
    });
    const { db } = makeDb(makeOrderRow());

    const response = await tryNativeCheckout(
      new Request('https://api.store.example/api/v1/payments/epay/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://store.example' },
        body: JSON.stringify({ orderId: 'ord-epay-1', payType: 'alipay' }),
      }),
      {
        DB: db as never,
        NATIVE_CHECKOUT_ENABLED: 'true',
        EPAY_GATEWAY: 'https://pay.gateway.example',
        EPAY_PID: '1001',
        EPAY_KEY,
      } as never,
      () => Promise.resolve(null),
    );

    expect(response?.status).toBe(200);
    expect(sentForm).not.toBeNull();
    expect(sentForm!.get('notify_url')).toBe('https://api.store.example/api/v1/payments/webhook/epay');
    expect(sentForm!.get('return_url')).toBe('https://store.example/payment/success?orderId=ord-epay-1');
    const signedParams = Object.fromEntries(sentForm!.entries());
    expect(signedParams.sign).toBe(signEpay(signedParams, EPAY_KEY));
  });

  it('uses an explicit EPAY_NOTIFY_URL override when provided', async () => {
    let sentForm: URLSearchParams | null = null;
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_input, init) => {
      sentForm = new URLSearchParams(String(init?.body ?? ''));
      return new Response(JSON.stringify({ code: 1, payurl: 'https://pay.gateway.example/order/2' }), { status: 200 });
    });
    const { db } = makeDb(makeOrderRow({ items: [] }));

    const response = await tryNativeCheckout(
      new Request('https://api.store.example/api/v1/payments/epay/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://store.example' },
        body: JSON.stringify({ orderId: 'ord-epay-1', payType: 'wxpay' }),
      }),
      {
        DB: db as never,
        NATIVE_CHECKOUT_ENABLED: 'true',
        EPAY_GATEWAY: 'https://pay.gateway.example',
        EPAY_PID: '1001',
        EPAY_KEY,
        EPAY_NOTIFY_URL: 'https://notify.store.example/api/v1/payments/webhook/epay',
      } as never,
      () => Promise.resolve(null),
    );

    expect(response?.status).toBe(200);
    expect(sentForm!.get('notify_url')).toBe('https://notify.store.example/api/v1/payments/webhook/epay');
    expect(sentForm!.get('name')).toBe('Order ord-epay-1');
  });

  it('fails closed with 503 when EPAY_NOTIFY_URL override is invalid', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { db } = makeDb(makeOrderRow());

    const response = await tryNativeCheckout(
      new Request('https://api.store.example/api/v1/payments/epay/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: 'ord-epay-1' }),
      }),
      {
        DB: db as never,
        NATIVE_CHECKOUT_ENABLED: 'true',
        EPAY_GATEWAY: 'https://pay.gateway.example',
        EPAY_PID: '1001',
        EPAY_KEY,
        EPAY_NOTIFY_URL: 'http://insecure.example/webhook',
      } as never,
      () => Promise.resolve(null),
    );

    expect(response?.status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refuses already-paid orders (409) and missing orders (404) without calling the gateway', async () => {
    fetchSpy = vi.spyOn(globalThis, 'fetch');
    const paid = await tryNativeCheckout(
      new Request('https://api.store.example/api/v1/payments/epay/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: 'ord-epay-1' }),
      }),
      {
        DB: makeDb(makeOrderRow({ payment_status: 'PAID' })).db as never,
        NATIVE_CHECKOUT_ENABLED: 'true',
        EPAY_GATEWAY: 'https://pay.gateway.example',
        EPAY_PID: '1001',
        EPAY_KEY,
      } as never,
      () => Promise.resolve(null),
    );
    expect(paid?.status).toBe(409);

    const missing = await tryNativeCheckout(
      new Request('https://api.store.example/api/v1/payments/epay/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ orderId: 'ord-missing' }),
      }),
      {
        DB: makeDb(null).db as never,
        NATIVE_CHECKOUT_ENABLED: 'true',
        EPAY_GATEWAY: 'https://pay.gateway.example',
        EPAY_PID: '1001',
        EPAY_KEY,
      } as never,
      () => Promise.resolve(null),
    );
    expect(missing?.status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
