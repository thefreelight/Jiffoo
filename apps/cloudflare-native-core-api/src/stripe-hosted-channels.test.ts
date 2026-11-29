import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));

const { authenticateNativeUser, getNativeStripeSecret } = vi.hoisted(() => ({
  authenticateNativeUser: vi.fn(),
  getNativeStripeSecret: vi.fn(),
}));
vi.mock('./auth', () => ({ authenticateNativeUser, getNativeJwtSecret: vi.fn(), createNativeSession: vi.fn(), tryNativeAuth: vi.fn() }));
vi.mock('./plugin-settings', () => ({ getNativeStripeSecret, getNativePluginSecret: vi.fn(), getNativePluginConfig: vi.fn() }));

import { tryNativeAvailableMethods } from './available-methods';
import { tryNativeCheckout } from './checkout';
import { stripeHostedChannel, stripeHostedChannelMethods, stripeHostedChannels } from './stripe-hosted-channels';

describe('the hosted channels an instance names', () => {
  it('reads a comma-separated list of Stripe payment method types, once each, and nothing else', () => {
    expect(stripeHostedChannels(undefined)).toEqual([]);
    expect(stripeHostedChannels('')).toEqual([]);
    expect(stripeHostedChannels(42)).toEqual([]);
    expect(stripeHostedChannels('wechat_pay, alipay ,WECHAT_PAY,,alipay')).toEqual(['wechat_pay', 'alipay']);
    // Only what Stripe would accept as a type: a letter, then letters, digits and underscores.
    expect(stripeHostedChannels('card, bad-type, ../x, 9lead, ok_1, we chat')).toEqual(['card', 'ok_1']);
  });

  it('tells the channel a session request names from one the instance does not offer', () => {
    expect(stripeHostedChannel('wechat_pay,alipay', 'wechat_pay')).toBe('wechat_pay');
    expect(stripeHostedChannel('wechat_pay,alipay', 'card')).toBeNull();
    expect(stripeHostedChannel('wechat_pay,alipay', 'stripe')).toBeNull();
    expect(stripeHostedChannel(undefined, 'wechat_pay')).toBeNull();
    expect(stripeHostedChannel('wechat_pay', undefined)).toBeNull();
  });

  it('names each channel for the shopper', () => {
    const stripe = { supportedCurrencies: ['USD'], isLive: true };
    expect(stripeHostedChannelMethods(stripe, 'wechat_pay,alipay,klarna')).toEqual([
      { pluginSlug: 'stripe', name: 'wechat_pay', displayName: 'WeChat Pay', icon: 'wallet', supportedCurrencies: ['USD'], isLive: true, clientConfig: {} },
      { pluginSlug: 'stripe', name: 'alipay', displayName: 'Alipay', icon: 'wallet', supportedCurrencies: ['USD'], isLive: true, clientConfig: {} },
      { pluginSlug: 'stripe', name: 'klarna', displayName: 'klarna', icon: 'wallet', supportedCurrencies: ['USD'], isLive: true, clientConfig: {} },
    ]);
    // Without Stripe there is no hosted page to open.
    expect(stripeHostedChannelMethods(null, 'wechat_pay')).toEqual([]);
  });
});

function methodsEnv(channels?: string) {
  return {
    DB: {
      prepare: () => ({
        bind: () => ({ first: async () => ({ enabled: 1, config_json: JSON.stringify({ publishableKey: 'pk_live_example' }), encrypted_secrets_json: JSON.stringify({ secretKey: {}, webhookSecret: {} }) }) }),
      }),
    },
    ...(channels === undefined ? {} : { STRIPE_HOSTED_CHANNELS: channels }),
  } as unknown as { DB: D1Database };
}

describe('the methods list', () => {
  const list = async (channels?: string) => {
    const response = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      methodsEnv(channels),
    );
    return ((await response?.json()) as { data: Array<Record<string, unknown>> }).data;
  };

  it('lists only Stripe unless the instance names hosted channels', async () => {
    expect((await list()).map((method) => method.name)).toEqual(['stripe']);
  });

  it('lists each hosted channel as a method of its own, right after Stripe', async () => {
    expect(await list('wechat_pay,alipay')).toEqual([
      expect.objectContaining({ name: 'stripe', displayName: 'Stripe', isLive: true }),
      expect.objectContaining({ pluginSlug: 'stripe', name: 'wechat_pay', displayName: 'WeChat Pay', isLive: true, supportedCurrencies: ['USD'] }),
      expect.objectContaining({ pluginSlug: 'stripe', name: 'alipay', displayName: 'Alipay', isLive: true, supportedCurrencies: ['USD'] }),
    ]);
  });

  it('lists no hosted channel while Stripe itself is not a method', async () => {
    const response = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      { DB: { prepare: () => ({ bind: () => ({ first: async () => null }) }) }, STRIPE_HOSTED_CHANNELS: 'wechat_pay' } as unknown as { DB: D1Database },
    );
    expect(((await response?.json()) as { data: unknown[] }).data).toEqual([]);
  });
});

describe('a session for a hosted channel', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });
  const orderPayload = JSON.stringify({
    id: 'ord-test-1',
    userId: 'user-1',
    currency: 'USD',
    totalAmount: 39,
    items: [{ productName: 'BOKMOO eSIM 1GB', unitPrice: 39, quantity: 1 }],
  });

  /** A core whose only user is signed in and whose only order is unpaid; returns what reached Stripe and the database. */
  function harness(channels?: string) {
    authenticateNativeUser.mockResolvedValue({ id: 'user-1', email: 'buyer@example.com', username: 'u', role: 'USER' });
    getNativeStripeSecret.mockResolvedValue({ mode: 'live', value: 'sk_live_example' });
    const statements: string[] = [];
    const inserts: unknown[][] = [];
    const env = {
      NATIVE_CHECKOUT_ENABLED: 'true',
      ...(channels === undefined ? {} : { STRIPE_HOSTED_CHANNELS: channels }),
      DB: {
        prepare: (sql: string) => {
          statements.push(sql);
          return {
            bind: (...values: unknown[]) => ({
              first: async () => (sql.includes('native_order_snapshots snapshots') ? { payload: orderPayload, total_amount: 39, currency: 'USD', payment_status: 'PENDING' } : null),
              run: async () => { if (/INSERT INTO native_payment_sessions/.test(sql)) inserts.push(values); return { success: true, meta: { changes: 1 } }; },
            }),
            first: async () => null,
            run: async () => ({ success: true }),
          };
        },
        batch: async (batch: unknown[]) => batch,
      },
    } as never;
    const stripeRequests: Array<{ url: string; idempotencyKey: string | null; form: URLSearchParams }> = [];
    global.fetch = vi.fn(async (input: unknown, init?: RequestInit) => {
      stripeRequests.push({
        url: String(input),
        idempotencyKey: (init?.headers as Record<string, string>)['idempotency-key'] ?? null,
        form: new URLSearchParams(String(init?.body ?? '')),
      });
      return Response.json({ id: `cs_test_${stripeRequests.length}`, url: `https://checkout.stripe.com/c/pay/cs_test_${stripeRequests.length}` });
    }) as unknown as typeof fetch;
    const open = (paymentMethod: string, extra: Record<string, unknown> = {}) => tryNativeCheckout(
      new Request('https://api.example/api/v1/payments/sessions', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://shop.example' },
        body: JSON.stringify({ orderId: 'ord-test-1', paymentMethod, ...extra }),
      }),
      env,
      vi.fn(),
    );
    return { stripeRequests, statements, inserts, open };
  }

  it('opens the hosted page with that one way to pay, as a session of its own', async () => {
    const { stripeRequests, statements, inserts, open } = harness('wechat_pay');

    const response = (await open('wechat_pay'))!;
    const body = await response.json() as { data: { sessionId: string; url: string; expiresAt: string } };

    expect(response.status).toBe(201);
    expect(body.data).toEqual({ sessionId: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1', expiresAt: expect.any(String) });
    expect(stripeRequests[0]?.url).toBe('https://api.stripe.com/v1/checkout/sessions');
    expect(stripeRequests[0]?.form.get('payment_method_types[0]')).toBe('wechat_pay');
    expect(stripeRequests[0]?.form.getAll('payment_method_types[0]')).toEqual(['wechat_pay']);
    // The order, the line and the shopper are on it exactly as for the card page.
    expect(stripeRequests[0]?.form.get('line_items[0][price_data][unit_amount]')).toBe('3900');
    expect(stripeRequests[0]?.form.get('customer_email')).toBe('buyer@example.com');
    expect(stripeRequests[0]?.form.get('success_url')).toContain('{CHECKOUT_SESSION_ID}');
    // Its own session: the card page of the same order is a different one.
    expect(stripeRequests[0]?.idempotencyKey).toBe('order:ord-test-1:stripe:wechat_pay');
    expect(statements.find((sql) => /INSERT INTO native_payment_sessions/.test(sql))).toContain("'stripe'");
    expect(inserts[0]?.[3]).toBe('order:ord-test-1:stripe:wechat_pay');
  });

  it('is not opened for a channel the instance does not offer', async () => {
    const { stripeRequests, open } = harness('wechat_pay');

    expect(await open('alipay')).toBeNull();
    expect(await open('stripe:wechat_pay')).toBeNull();
    expect(stripeRequests).toEqual([]);
  });

  it('is not opened when the instance names no hosted channel at all', async () => {
    const { stripeRequests, open } = harness();

    expect(await open('wechat_pay')).toBeNull();
    expect(stripeRequests).toEqual([]);
  });

  it('leaves the card page as it was, and keeps it apart from a hosted channel', async () => {
    const { stripeRequests, open } = harness('wechat_pay');

    await open('stripe');
    await open('stripe', { idempotencyKey: 'client-key' });
    await open('wechat_pay', { idempotencyKey: 'client-key' });

    expect(stripeRequests[0]?.form.has('payment_method_types[0]')).toBe(false);
    expect(stripeRequests[0]?.idempotencyKey).toBe('order:ord-test-1:stripe');
    // A key the client names wins, for a hosted channel as for the card page.
    expect(stripeRequests[1]?.idempotencyKey).toBe('client-key');
    expect(stripeRequests[2]?.idempotencyKey).toBe('client-key');
    expect(stripeRequests[2]?.form.get('payment_method_types[0]')).toBe('wechat_pay');
  });
});
