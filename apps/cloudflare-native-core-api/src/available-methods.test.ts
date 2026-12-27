import { describe, expect, it, vi } from 'vitest';

// The methods list reads each payment module's settings, which pulls in the mail transport's Workers-only socket module.
vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));

import { stripeBindingMethod, stripeMethod, tryNativeAvailableMethods } from './available-methods';

function env(
  rows: Record<string, unknown>,
  bindings?: { secretKey?: string; webhookSecret?: string },
  easyPay?: Record<string, string>,
) {
  return {
    DB: {
      prepare: () => ({
        bind: (slug: string) => ({ first: async () => rows[slug] ?? null }),
      }),
    },
    ...(bindings?.secretKey !== undefined ? { STRIPE_SECRET_KEY: bindings.secretKey } : {}),
    ...(bindings?.webhookSecret !== undefined ? { STRIPE_WEBHOOK_SECRET: bindings.webhookSecret } : {}),
    ...(easyPay ?? {}),
  } as unknown as { DB: D1Database };
}

const easyPay = { EPAY_GATEWAY: 'https://gateway.test', EPAY_PID: '1001', EPAY_KEY: 'gateway-key' };

describe('native available methods', () => {
  it('publishes Stripe only when the enabled instance is fully configured', () => {
    expect(stripeMethod(null)).toBeNull();
    expect(stripeMethod({ enabled: 0, config_json: '{}', encrypted_secrets_json: '{}' })).toBeNull();
    expect(stripeMethod({
      enabled: 1,
      config_json: JSON.stringify({ publishableKey: 'pk_test_example' }),
      encrypted_secrets_json: JSON.stringify({ secretKey: {}, webhookSecret: {} }),
    })).toMatchObject({ name: 'stripe', isLive: false, clientConfig: { publishableKey: 'pk_test_example' } });
    expect(stripeMethod({
      enabled: 1,
      config_json: JSON.stringify({ publishableKey: 'pk_live_example' }),
      encrypted_secrets_json: JSON.stringify({ secretKey: {} }),
    })).toBeNull();
  });

  it('returns configured payment and shipping methods without snapshot imports', async () => {
    const configured = env({
      stripe: {
        enabled: 1,
        config_json: JSON.stringify({ publishableKey: 'pk_live_example' }),
        encrypted_secrets_json: JSON.stringify({ secretKey: {}, webhookSecret: {} }),
      },
      shipping: { enabled: 1, config_json: '{}', encrypted_secrets_json: '{}' },
    });
    const payments = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      configured,
    );
    expect(await payments?.json()).toMatchObject({
      success: true,
      data: [{ name: 'stripe', isLive: true }],
    });
    const shipping = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/shipping/available-methods'),
      configured,
    );
    expect(await shipping?.json()).toMatchObject({
      success: true,
      data: [{ methodId: 'standard', pluginSlug: 'shipping' }],
    });
  });

  it('falls back to Stripe Secrets Store bindings when no instance is configured', async () => {
    const payments = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      env({}, { secretKey: 'sk_test_example', webhookSecret: 'whsec_example' }),
    );
    expect(await payments?.json()).toMatchObject({
      success: true,
      data: [{ name: 'stripe', isLive: false, clientConfig: {} }],
    });
    const live = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      env({}, { secretKey: 'sk_live_example', webhookSecret: 'whsec_example' }),
    );
    expect(await live?.json()).toMatchObject({
      success: true,
      data: [{ name: 'stripe', isLive: true }],
    });
  });

  it('keeps the method list empty when neither the instance nor the bindings are usable', async () => {
    expect(stripeBindingMethod('', 'whsec_example')).toBeNull();
    expect(stripeBindingMethod('sk_test_example', '')).toBeNull();
    expect(stripeBindingMethod('not-a-stripe-key', 'whsec_example')).toBeNull();
    const payments = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      env({}),
    );
    expect(await payments?.json()).toEqual({ success: true, data: [] });
  });

  it('prefers the configured plugin instance over the fallback bindings', async () => {
    const payments = await tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      env({
        stripe: {
          enabled: 1,
          config_json: JSON.stringify({ publishableKey: 'pk_live_example' }),
          encrypted_secrets_json: JSON.stringify({ secretKey: {}, webhookSecret: {} }),
        },
      }, { secretKey: 'sk_test_example', webhookSecret: 'whsec_example' }),
    );
    expect(await payments?.json()).toMatchObject({
      success: true,
      data: [{ name: 'stripe', isLive: true, clientConfig: { publishableKey: 'pk_live_example' } }],
    });
  });

  describe('the easy-pay way', () => {
    const list = (configured: Record<string, string>) => tryNativeAvailableMethods(
      new Request('https://example.com/api/v1/payments/available-methods'),
      env({}, undefined, configured),
    );

    it('is offered as soon as the gateway account is configured, under the name the storefront sends back', async () => {
      expect(await (await list(easyPay))?.json()).toEqual({
        success: true,
        data: [{
          pluginSlug: 'epay',
          name: 'epay',
          displayName: 'Alipay / WeChat Pay',
          icon: 'wallet',
          supportedCurrencies: ['CNY', 'USD'],
          isLive: true,
        }],
      });
    });

    it('is not offered while any part of the account is missing', async () => {
      for (const missing of ['EPAY_GATEWAY', 'EPAY_PID', 'EPAY_KEY']) {
        const partly: Record<string, string> = { ...easyPay };
        delete partly[missing];
        expect(await (await list(partly))?.json(), missing).toEqual({ success: true, data: [] });
      }
    });

    it('stands beside the other ways the store takes payment', async () => {
      const payments = await tryNativeAvailableMethods(
        new Request('https://example.com/api/v1/payments/available-methods'),
        env({}, { secretKey: 'sk_test_example', webhookSecret: 'whsec_example' }, { ...easyPay, STRIPE_HOSTED_CHANNELS: 'wechat_pay' }),
      );
      expect(((await payments?.json()) as { data: Array<{ name: string }> }).data.map((entry) => entry.name))
        .toEqual(['stripe', 'epay', 'wechat_pay']);
    });
  });
});

it('recognizes restricted hosted checkout secrets and rejects incomplete bindings', () => {
  expect(stripeBindingMethod('rk_test_example', 'whsec_example')).toMatchObject({ isLive: false });
  expect(stripeBindingMethod('rk_live_example', 'whsec_example')).toMatchObject({ isLive: true });
  expect(stripeBindingMethod('rk_test_example', '')).toBeNull();
  expect(stripeBindingMethod('rk_test_', 'whsec_example')).toBeNull();
  expect(stripeBindingMethod('pk_live_example', 'whsec_example')).toBeNull();
});
