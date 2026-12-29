import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { prisma } from '@/config/database';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { clearFulfillmentPolicies, registerFulfillmentPolicy } from '@/core/shared/fulfillment-policy';
import { createTestApp } from '../helpers/create-test-app';
import { createUserWithToken } from '../helpers/auth';
import { createTestProduct } from '../helpers/fixtures';
import { truncateOrderFixtures } from '../helpers/db';

const fixture = JSON.parse(readFileSync(new URL('../../../../packages/shared/contracts/phase4.fixtures.json', import.meta.url), 'utf8'));
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const shipping = { type: 'INLINE', address: { firstName: 'Test', lastName: 'Buyer', phone: '+1-555-0133',
  addressLine1: '1 Test Lane', city: 'Toronto', state: 'ON', postalCode: 'M5V 2T6', country: 'CA' } };

describe('Phase 4 authoritative purchase', () => {
  let app: FastifyInstance;
  const userIds: string[] = [];
  const productIds: string[] = [];
  const quoteIds: string[] = [];
  const guestIds: string[] = [];
  let oldGuestSetting: boolean | undefined;
  async function buyer() {
    const result = await createUserWithToken();
    userIds.push(result.user.id);
    return result;
  }
  async function product(stock = 5) {
    const result = await createTestProduct({ name: 'Phase 4 quote fixture', stock, price: 20 });
    productIds.push(result.id);
    return result;
  }
  async function quote(token: string, source: unknown) {
    const result = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers: auth(token),
      payload: { ...fixture.quotationRequest, source, shippingAddress: shipping, taxAddress: undefined,
        promotionCodes: undefined, paymentMethod: 'manual-payment', shippingOptionId: 'free-shipping:free' } });
    expect(result.statusCode, result.body).toBe(201);
    const data = result.json().data;
    quoteIds.push(data.quoteId);
    return { quoteId: data.quoteId, confirmationDigest: data.confirmationDigest };
  }
  const confirm = (token: string, payload: { quoteId: string; confirmationDigest: string }, key = randomUUID()) => app.inject({
    method: 'POST', url: '/api/v1/checkout/confirm', headers: { ...auth(token), 'idempotency-key': key }, payload,
  });
  const item = (product: Awaited<ReturnType<typeof createTestProduct>>) => ({
    productId: product.id, variantId: product.variants[0].id, quantity: 1,
  });

  beforeAll(async () => {
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    app = await createTestApp();
  });
  afterAll(async () => {
    const ids = (await prisma.order.findMany({ where: { checkoutQuoteId: { in: quoteIds } }, select: { id: true } })).map(row => row.id);
    await prisma.eventDelivery.deleteMany({ where: { event: { aggregateId: { in: ids } } } });
    await prisma.eventRecord.deleteMany({ where: { aggregateId: { in: ids } } });
    await prisma.inventoryAdjustment.deleteMany({ where: { referenceId: { in: ids } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: ids } } });
    await truncateOrderFixtures();
    await prisma.checkoutQuote.deleteMany({ where: { id: { in: quoteIds } } });
    await prisma.cart.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.cart.deleteMany({ where: { guestPrincipalId: { in: guestIds } } });
    await prisma.checkoutGuestPrincipal.deleteMany({ where: { id: { in: guestIds } } });
    await prisma.product.deleteMany({ where: { id: { in: productIds } } });
    await prisma.user.deleteMany({ where: { id: { in: userIds } } });
    if (oldGuestSetting !== undefined) await prisma.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: oldGuestSetting } });
    await app?.close();
  });

  it('replays the exact order after expiry and applies inventory and outbox effects once under contention', async () => {
    const user = await buyer();
    const goods = await product();
    const review = await quote(user.token, { type: 'ITEMS', items: [item(goods)] });
    const key = randomUUID();
    const [a, b] = await Promise.all([confirm(user.token, review, key), confirm(user.token, review, key)]);
    expect([a.statusCode, b.statusCode].sort(), a.body + b.body).toEqual([200, 201]);
    expect(a.json().data.order.id).toBe(b.json().data.order.id);
    const orderId = a.json().data.order.id;
    await prisma.checkoutQuote.update({ where: { id: review.quoteId },
      data: { createdAt: new Date('2021-01-01T00:00:00Z'), expiresAt: new Date('2021-01-01T00:00:01Z') } });
    expect((await confirm(user.token, review, key)).json().data).toMatchObject({ order: { id: orderId }, replayed: true });
    expect(await prisma.eventRecord.count({ where: { type: 'order.created', aggregateId: orderId } })).toBe(1);
    expect(await prisma.inventoryAdjustment.count({ where: { referenceId: orderId } })).toBe(1);
    expect((await confirm(user.token, review)).json().error.code).toBe('QUOTE_CONSUMED');
  });

  it('rejects a same-price catalog change and cross-principal confirmation', async () => {
    const user = await buyer();
    const stranger = await buyer();
    const goods = await product();
    const review = await quote(user.token, { type: 'ITEMS', items: [item(goods)] });
    expect((await confirm(stranger.token, review)).statusCode).toBe(404);
    await prisma.productVariant.update({ where: { id: goods.variants[0].id }, data: { name: 'Changed checkout selection' } });
    const response = await confirm(user.token, review);
    expect(response.statusCode, response.body).toBe(409);
    expect(response.json().error.code).toBe('QUOTE_CHANGED');
    expect(await prisma.order.count({ where: { checkoutQuoteId: review.quoteId } })).toBe(0);
  });

  it('serializes independent buyers racing for the last stock unit', async () => {
    const first = await buyer();
    const second = await buyer();
    const goods = await product(1);
    const a = await quote(first.token, { type: 'ITEMS', items: [item(goods)] });
    const b = await quote(second.token, { type: 'ITEMS', items: [item(goods)] });
    const results = await Promise.all([confirm(first.token, a), confirm(second.token, b)]);
    expect(results.filter(result => result.statusCode === 201), results.map(result => result.body).join('\n')).toHaveLength(1);
    expect(await prisma.order.count({ where: { checkoutQuoteId: { in: [a.quoteId, b.quoteId] } } })).toBe(1);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: goods.variants[0].id } })).stock).toBe(0);
  });

  it('retires both spellings of the legacy write without affecting order reads', async () => {
    const user = await buyer();
    const goods = await product();
    for (const suffix of ['', '/']) {
      const result = await app.inject({ method: 'POST', url: '/api/v1/orders' + suffix, headers: auth(user.token),
        payload: { items: [item(goods)], shippingAddress: shipping.address, paymentMethod: 'manual-payment',
          shippingOptionId: 'free-shipping:free', expectedTotal: '20.00', idempotencyKey: randomUUID() } });
      expect(result.statusCode, result.body).toBe(404);
    }
    expect(await prisma.order.count({ where: { userId: user.user.id } })).toBe(0);
    expect((await app.inject({ method: 'GET', url: '/api/v1/orders', headers: auth(user.token) })).statusCode).toBe(200);
  });

  it('lets a guest discover options and atomically consume a cart quotation without an account', async () => {
    oldGuestSetting = (await prisma.systemSettings.findUniqueOrThrow({ where: { id: 'system' } })).guestCheckoutEnabled;
    await prisma.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: true } });
    const goods = await product();
    const session = await app.inject({ method: 'POST', url: '/api/v1/checkout/guest/sessions', payload: { mode: 'native' } });
    expect(session.statusCode, session.body).toBe(201);
    const headers = { 'x-checkout-guest': session.json().data.token };
    const added = await app.inject({ method: 'POST', url: '/api/v1/cart/items', headers, payload: item(goods) });
    expect(added.statusCode, added.body).toBe(200);
    const cart = added.json().data;
    const owner = await prisma.cart.findUniqueOrThrow({ where: { id: cart.id } });
    guestIds.push(owner.guestPrincipalId!);
    const preview = await app.inject({ method: 'POST', url: '/api/v1/checkout/quote', headers,
      payload: { shippingAddress: shipping.address, shippingOptionId: 'free-shipping:free' } });
    expect(preview.statusCode, preview.body).toBe(200);
    expect(preview.json().data.shippingOptions).toContainEqual(expect.objectContaining({ id: 'free-shipping:free' }));
    const formal = await app.inject({ method: 'POST', url: '/api/v1/checkout/quotes', headers,
      payload: { source: { type: 'CART', cartId: cart.id, revision: cart.revision }, shippingAddress: shipping,
        customerEmail: 'guest-phase4@example.invalid', paymentMethod: 'manual-payment', shippingOptionId: 'free-shipping:free' } });
    expect(formal.statusCode, formal.body).toBe(201);
    const { quoteId, confirmationDigest } = formal.json().data;
    quoteIds.push(quoteId);
    const placed = await app.inject({ method: 'POST', url: '/api/v1/checkout/confirm', headers: { ...headers, 'idempotency-key': randomUUID() },
      payload: { quoteId, confirmationDigest } });
    expect(placed.statusCode, placed.body).toBe(201);
    const orderId = placed.json().data.order.id;
    expect(await prisma.order.findUnique({ where: { id: orderId } })).toMatchObject({
      userId: null, guestPrincipalId: owner.guestPrincipalId, customerEmail: 'guest-phase4@example.invalid',
    });
    expect(await prisma.cartItem.count({ where: { cartId: cart.id } })).toBe(0);
    expect(await prisma.eventRecord.findFirst({ where: { type: 'order.created', aggregateId: orderId } })).toMatchObject({
      version: 2, data: expect.objectContaining({ buyerKind: 'GUEST', userId: null }),
    });
  });

  it('cancelling a mixed confirmed order restores only the actual sale deduction', async () => {
    const user = await buyer();
    const tracked = await product();
    const productType = 'phase4-untracked-fixture';
    registerFulfillmentPolicy(productType, { requiresShippingAddress: false, requiresShippingQuote: false, tracksInventory: false });
    const untracked = await createTestProduct({ name: 'Phase 4 untracked fixture', stock: 5, price: 20,
      productType, requiresShipping: false });
    productIds.push(untracked.id);
    try {
      const review = await quote(user.token, { type: 'ITEMS', items: [item(tracked), item(untracked)] });
      const placed = await confirm(user.token, review);
      expect(placed.statusCode, placed.body).toBe(201);
      const id = placed.json().data.order.id;
      const cancelled = await app.inject({ method: 'POST', url: `/api/v1/orders/${id}/cancel`, headers: auth(user.token),
        payload: { cancelReason: 'Phase 4 inventory cancellation' } });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const stock = await prisma.productVariant.findMany({ where: { id: { in: [item(tracked).variantId, item(untracked).variantId] } }, select: { stock: true } });
      expect(stock.map(row => row.stock)).toEqual([5, 5]);
      const movements = await prisma.inventoryAdjustment.findMany({ where: { referenceId: id }, select: { variantId: true, quantity: true } });
      expect(movements.sort((a, b) => a.quantity - b.quantity)).toEqual([
        { variantId: item(tracked).variantId, quantity: -1 }, { variantId: item(tracked).variantId, quantity: 1 },
      ]);
    } finally { clearFulfillmentPolicies(); }
  });
});
