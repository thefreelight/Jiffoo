import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { decimalToMinor, minorToDecimal } from '@/core/shared/money';
import { isContractV1Runtime } from '@/core/extensions/runtime/plugin-module-loader';
import { clearContractV1EventHandlers, hasEventHandler, registerContractV1Runtime } from '@/core/extensions/runtime/contract-v1-runtime';
import { decodePaymentWebhook, encodePaymentWebhook } from '@/core/extensions/runtime/payment-webhook-wire';

vi.mock('@/config/database', () => ({ prisma: { $executeRawUnsafe: vi.fn(), $queryRawUnsafe: vi.fn(), $transaction: vi.fn() } }));

describe('contract v1 plugin runtime', () => {
  it('preserves exact webhook bytes and multi-value metadata across the internal wire format', () => {
    const rawBody = Uint8Array.of(0, 0x80, 0xff, 0x0d, 0x0a);
    const metadata = { contentType: 'application/octet-stream', headers: { 'x-fixture': ['a', 'b'] }, query: { tag: ['one', 'two'] } };
    const encoded = encodePaymentWebhook({ ...metadata, rawBody });
    expect(encoded).toEqual({ ...metadata, rawBodyBase64: 'AID/DQo=' });
    const decoded = decodePaymentWebhook(encoded);
    expect([...decoded.rawBody]).toEqual([...rawBody]);
    expect(decoded).toMatchObject(metadata);
    expect(() => decodePaymentWebhook({ ...encoded, rawBodyBase64: 'Zh==' })).toThrow('Invalid webhook byte encoding');
    expect(() => encodePaymentWebhook({ ...metadata, rawBody: new Uint8Array(1024 * 1024 + 1) })).toThrow();
  });

  it('keeps installed event handlers after validating or rejecting an unpublished candidate', async () => {
    const live = Fastify(), staged = Fastify(), rejected = Fastify();
    const installationId = 'ownership-isolation-installation';
    const options = { slug: 'ownership-isolation', installationId, generation: 1n, zipHash: 'live', version: '1.0.0', config: {}, declaredContracts: [] };
    try {
      const registered = await registerContractV1Runtime(live, { register(ctx) {
        ctx.events.subscribe('order.created', 1, async () => {});
      } }, { ...options, subscriptions: [{ type: 'order.created', version: 1 }] });
      await live.ready();
      registered.publish();
      await registerContractV1Runtime(staged, { register(ctx) {
        ctx.events.subscribe('order.paid', 1, async () => {});
      } }, { ...options, zipHash: 'candidate', subscriptions: [{ type: 'order.paid', version: 1 }] });
      await staged.ready();
      await staged.close();
      await expect(registerContractV1Runtime(rejected, { register(ctx) {
        ctx.events.subscribe('order.paid', 1, async () => {});
        throw new Error('Candidate failed after staging');
      } }, { ...options, zipHash: 'rejected', subscriptions: [{ type: 'order.paid', version: 1 }] }))
        .rejects.toThrow('Candidate failed after staging');
      expect(hasEventHandler(installationId, 'order.created', 1)).toBe(true);
      expect(hasEventHandler(installationId, 'order.paid', 1)).toBe(false);
    } finally {
      clearContractV1EventHandlers(installationId);
      await Promise.all([live.close(), staged.close(), rejected.close()]);
    }
  });
  it.each(['describe', 'resolve'])('rejects attribution providers missing required %s', async missing => {
    const app = Fastify();
    const implementation: Record<string, () => unknown> = { describe: () => ({ ready: true }), resolve: () => ({ outcome: 'ignored' }) };
    delete implementation[missing];
    try {
      await expect(registerContractV1Runtime(app, { register(ctx) { ctx.contracts.implement('attribution', 1, implementation); } },
        { slug: 'incomplete-attribution', installationId: 'missing-attribution', generation: 0n, zipHash: 'fixture',
          version: '1.0.0', config: {}, declaredContracts: [{ name: 'attribution', version: 1 }], subscriptions: [] }))
        .rejects.toThrow(`attribution v1 contract requires ${missing}`);
    } finally { await app.close(); }
  });
  it('accepts only an object entry with register', () => {
    expect(isContractV1Runtime({ register() {} })).toBe(true);
    expect(isContractV1Runtime(async () => undefined)).toBe(false);
  });
  it('publishes exactly the supported context keys and mounts contract methods', async () => {
    const app = Fastify(); let keys: string[] = [];
    await registerContractV1Runtime(app, { register(ctx) {
      keys = Object.keys(ctx).sort();
      ctx.contracts.implement('payment', 2, { describe: () => ({ displayName: 'Test', requiresManualConfirmation: false, unpaidTimeoutMinutes: 30, supportedCurrencies: ['USD'], account: { namespace: 'fixture', merchantAccount: 'fixture', environment: 'test' } }), createSession: () => ({ sessionId: 'session-1', action: { type: 'redirect', url: 'https://pay.example/session-1' } }), queryByRequestKey: () => ({ status: 'pending' }) });
    } }, { slug: 'test-plugin', installationId: 'install-1', generation:0n, zipHash:'fixture', version: '1.0.0', config: {}, declaredContracts: [{ name: 'payment', version: 2 }], subscriptions: [] });
    await app.ready(); expect(keys).toEqual(['authorization', 'commerce', 'config', 'contracts', 'customers', 'database', 'events', 'http', 'logger', 'plugin', 'services', 'storage', 'tasks']);
    expect((await app.inject({ method: 'POST', url: '/__contracts/payment/v2/describe', payload: {} })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/__contracts/payment/v1/describe', payload: {} })).statusCode).toBe(404); await app.close();
  });
  it('delegates product and customer projections through supplied host capabilities', async () => {
    const app = Fastify();
    const getVariants = vi.fn().mockResolvedValue({ items: [] });
    const lookup = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    const search = vi.fn().mockResolvedValue({ items: [], nextCursor: null });
    await registerContractV1Runtime(app, { async register(ctx) {
      await expect(ctx.commerce.products.getVariants({ variantIds: ['variant'], locale: 'en' })).resolves.toEqual({ items: [] });
      await ctx.customers.lookup({ ids: ['customer'] });
      await ctx.customers.search({ query: 'example', limit: 10 });
    } }, { slug: 'projection-plugin', installationId: 'projection-install', generation: 0n, zipHash: 'fixture',
      version: '1.0.0', config: {}, declaredContracts: [], subscriptions: [], getVariants, customers: { lookup, search } });
    expect(getVariants).toHaveBeenCalledWith({ variantIds: ['variant'], locale: 'en' });
    expect(lookup).toHaveBeenCalledWith({ ids: ['customer'] });
    expect(search).toHaveBeenCalledWith({ query: 'example', limit: 10 });
    await app.close();
  });
  it('converts decimal amounts without floating point arithmetic', () => {
    expect(decimalToMinor('19.99', 'USD')).toBe(1999); expect(decimalToMinor('100', 'JPY')).toBe(100); expect(minorToDecimal(1999, 'USD')).toBe('19.99'); expect(decimalToMinor(minorToDecimal(12345, 'USD'), 'USD')).toBe(12345);
  });

  it('mounts shipping v1 quotes', async () => {
    const app = Fastify();
    await registerContractV1Runtime(app, { register(ctx) { ctx.contracts.implement('shipping', 1, { quote: () => ({ options: [{ id: 'standard', label: 'Standard', amountMinor: 499, estimatedDays: { min: 2, max: 4 } }] }) }); } }, { slug: 'shipping-plugin', installationId: 'shipping-install', version: '1.0.0', config: {}, declaredContracts: [{ name: 'shipping', version: 1 }], subscriptions: [] });
    expect((await app.inject({ method: 'POST', url: '/__contracts/shipping/v1/quote', payload: {} })).json()).toEqual({ options: [{ id: 'standard', label: 'Standard', amountMinor: 499, estimatedDays: { min: 2, max: 4 } }] });
    await app.close();
  });

  it('mounts tax v1 calculations', async () => {
    const app = Fastify();
    await registerContractV1Runtime(app, { register(ctx) { ctx.contracts.implement('tax', 1, { calculate: () => ({ pricesIncludeTax: false, lines: [{ lineId: 'line-1', taxMinor: 100 }], shippingTaxMinor: 20, totalTaxMinor: 120 }) }); } }, { slug: 'tax-plugin', installationId: 'tax-install', version: '1.0.0', config: {}, declaredContracts: [{ name: 'tax', version: 1 }], subscriptions: [] });
    expect((await app.inject({ method: 'POST', url: '/__contracts/tax/v1/calculate', payload: {} })).json().totalTaxMinor).toBe(120);
    await app.close();
  });

  it('mounts fulfillment v1 creation and notification v3 sending', async () => {
    const app = Fastify();
    await registerContractV1Runtime(app, { register(ctx) {
      ctx.contracts.implement('fulfillment', 1, { createFulfillment: () => ({ fulfillmentId: 'full-1', status: 'pending' }) });
      ctx.contracts.implement('notification', 3, { verifyReceipt: () => ({ outcome: 'unavailable', code: 'RECEIPTS_UNAVAILABLE' }), send: () => ({ outcome: 'accepted', providerMessageId: 'message-1' }) });
    } }, { slug: 'operations-plugin', installationId: 'operations-install', version: '1.0.0', config: {}, declaredContracts: [{ name: 'fulfillment', version: 1 }, { name: 'notification', version: 3 }], subscriptions: [] });
    expect((await app.inject({ method: 'POST', url: '/__contracts/fulfillment/v1/createFulfillment', payload: {} })).json().fulfillmentId).toBe('full-1');
    expect((await app.inject({ method: 'POST', url: '/__contracts/notification/v3/send', payload: {} })).json().outcome).toBe('accepted');
    await app.close();
  });
});
