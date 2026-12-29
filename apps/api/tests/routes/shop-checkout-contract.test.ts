import { beforeAll, afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken, createUserWithToken, deleteAllTestUsers } from '../helpers/auth';
import { createTestProduct, deleteAllTestCarts, deleteAllTestOrders, deleteAllTestProducts } from '../helpers/fixtures';
import { confirmQuote, purchaseFromItems, quoteFromItems, quoteInputFromItems } from '../helpers/purchase';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { prisma } from '@/config/database';
import { PluginManagementService } from '@/core/admin/plugin-management/service';
import { getDefaultInstance, resolveSingleProvider } from '@/core/extensions/registry';
import { restoreBuiltinRows, snapshotPluginRows } from '../helpers/plugin-db-snapshot';

describe('Shop checkout contract', () => {
  let app: FastifyInstance;
  let token: string;
  let adminToken: string;
  let product: Awaited<ReturnType<typeof createTestProduct>>;
  let variantId: string;
  const address = {
    firstName: 'Shop', lastName: 'Buyer', phone: '+1-555-0133',
    addressLine1: '1 Shop Lane', city: 'Toronto', state: 'ON',
    postalCode: 'M5V 2T6', country: 'CA',
  };
  const headers = () => ({ authorization: `Bearer ${token}` });
  const line = (quantity = 1) => ({ productId: product.id, variantId, quantity });
  const add = (quantity = 1) => app.inject({ method: 'POST', url: '/api/v1/cart/items', headers: headers(), payload: line(quantity) });
  const quote = () => app.inject({
    method: 'POST', url: '/api/v1/checkout/quote', headers: headers(),
    payload: { shippingAddress: address, shippingOptionId: 'free-shipping:free' },
  });
  const fixture = (items = [line()]) => ({ items, shippingAddress: address, shippingOptionId: 'free-shipping:free', paymentMethod: 'manual-payment', idempotencyKey: randomUUID() });
  const order = (items = [line()]) => purchaseFromItems(app, token, fixture(items));

  beforeAll(async () => {
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    app = await createTestApp();
    adminToken = (await createAdminWithToken()).token;
  });
  beforeEach(async () => {
    token = (await createUserWithToken()).token;
    product = await createTestProduct({ name: 'Checkout contract product', price: 20, stock: 5 });
    variantId = product.variants[0].id;
  });
  afterAll(async () => {
    await deleteAllTestOrders();
    await deleteAllTestCarts();
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    await app.close();
  });

  it('A rejects a changed cart revision even when its total returned to the quoted amount', async () => {
    const added = await add();
    expect(added.statusCode).toBe(200);
    const cart = added.json().data;
    const previous = await app.inject({
      method: 'POST', url: '/api/v1/checkout/quotes', headers: headers(),
      payload: { ...quoteInputFromItems(fixture()), source: { type: 'CART', cartId: cart.id, revision: cart.revision } },
    });
    expect(previous.statusCode, previous.payload).toBe(201);
    expect(previous.json().data.totals.totalMinor).toBe('2000');
    expect((await add()).statusCode).toBe(200);
    const reset = await app.inject({ method: 'PUT', url: `/api/v1/cart/items/${cart.items[0].id}`, headers: headers(), payload: { quantity: 1 } });
    expect(reset.statusCode).toBe(200);
    expect(reset.json().data.total).toBe('20.00');
    const count = await prisma.order.count();
    const response = await confirmQuote(app, token, previous.json().data, randomUUID());
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('QUOTE_CHANGED');
    expect(await prisma.order.count()).toBe(count);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(5);
  });

  it.each(['price changed', 'stock reduced', 'variant disabled', 'product unpublished'] as const)(
    'refuses a previously quoted basket after its %s and keeps the cart',
    async (change) => {
      expect((await add(2)).statusCode).toBe(200);
      const previous = await quoteFromItems(app, token, fixture([line(2)]));
      expect(previous.statusCode, previous.payload).toBe(201);
      expect(previous.json().data.totals.totalMinor).toBe('4000');

      switch (change) {
        case 'price changed':
          await prisma.productVariant.update({ where: { id: variantId }, data: { salePrice: 21 } });
          break;
        case 'stock reduced':
          await prisma.productVariant.update({ where: { id: variantId }, data: { stock: 1 } });
          break;
        case 'variant disabled':
          await prisma.productVariant.update({ where: { id: variantId }, data: { isActive: false } });
          break;
        case 'product unpublished':
          await prisma.product.update({ where: { id: product.id }, data: { isActive: false } });
          break;
      }

      const [ordersBefore, cartBefore] = await Promise.all([
        prisma.order.count(),
        prisma.cartItem.findMany({ where: { variantId }, select: { id: true, quantity: true } }),
      ]);
      expect(cartBefore).toEqual([{ id: expect.any(String), quantity: 2 }]);

      const response = await confirmQuote(app, token, previous.json().data, randomUUID());
      const expected = {
        'price changed': [409, 'QUOTE_CHANGED'],
        'stock reduced': [409, 'INSUFFICIENT_STOCK'],
        'variant disabled': [400, 'BAD_REQUEST'],
        'product unpublished': [400, 'BAD_REQUEST'],
      }[change];
      expect([response.statusCode, response.json().error.code]).toEqual(expected);
      expect(await prisma.order.count()).toBe(ordersBefore);
      expect(await prisma.cartItem.findMany({ where: { variantId }, select: { id: true, quantity: true } })).toEqual(cartBefore);
      expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(change === 'stock reduced' ? 1 : 5);
    },
  );

  it('publishes the canonical tax location requirement through the real quote HTTP error contract', async () => {
    // Sync preserves existing disabled installations; arrange the provider explicitly.
    const previousProvider = await resolveSingleProvider('tax');
    const providerSlugs = [...new Set(['zero-tax', ...(previousProvider ? [previousProvider.pluginSlug] : [])])];
    const providerRows = await snapshotPluginRows(providerSlugs);
    try {
      const zeroTax = await getDefaultInstance('zero-tax');
      expect(zeroTax).not.toBeNull();
      await PluginManagementService.updateInstance(zeroTax!.id, { enabled: true });
      expect(await resolveSingleProvider('tax')).toMatchObject({ pluginSlug: 'zero-tax' });
    const digital = await createTestProduct({ name: 'HTTP tax location fixture', requiresShipping: false, price: 1, stock: 5 });
    const added = await app.inject({ method: 'POST', url: '/api/v1/cart/items', headers: headers(), payload: { productId: digital.id, variantId: digital.variants[0].id, quantity: 1 } });
    expect(added.statusCode).toBe(200);
    const missing = await app.inject({ method: 'POST', url: '/api/v1/checkout/quote', headers: headers(), payload: {} });
    expect(missing.statusCode).toBe(400);
    expect(missing.json()).toMatchObject({ success: false, error: { code: 'VALIDATION_ERROR', details: { issues: [{ path: 'taxAddress.country', message: 'Invalid field', code: 'TAX_ADDRESS_REQUIRED' }] } } });
    const quoted = await app.inject({ method: 'POST', url: '/api/v1/checkout/quote', headers: headers(), payload: { taxAddress: { country: 'US' } } });
    expect(quoted.statusCode).toBe(200);
    expect(quoted.json().data).toMatchObject({ total: '1.00', shippingOptions: [] });
    } finally {
      await restoreBuiltinRows(providerRows, providerSlugs);
    }
  });

  it('B creates an order at the confirmed quote total', async () => {
    const previous = await quoteFromItems(app, token, fixture());
    expect(previous.statusCode, previous.payload).toBe(201);
    expect(previous.json().data.totals.totalMinor).toBe('2000');
    const response = await confirmQuote(app, token, previous.json().data, randomUUID());
    expect(response.statusCode).toBe(201);
    expect(response.json().data).toMatchObject({ order: { totalAmount: 20 }, replayed: false });
  });

  it('C rejects a cart addition over available stock with its available quantity', async () => {
    const response = await add(6);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { availableQuantity: 5 } });
  });

  it('D rejects a cart quantity update over available stock', async () => {
    const initial = await add();
    const itemId = initial.json().data.items[0].id;
    const response = await app.inject({ method: 'PUT', url: `/api/v1/cart/items/${itemId}`, headers: headers(), payload: { quantity: 6 } });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: 'INSUFFICIENT_STOCK', details: { availableQuantity: 5 } });
    expect((await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: headers() })).json().data.items[0].quantity).toBe(1);
  });

  it('E counts the existing line when checking stock on addition', async () => {
    expect((await add(4)).statusCode).toBe(200);
    const response = await add(2);
    expect(response.statusCode).toBe(409);
    expect(response.json().error.details.availableQuantity).toBe(5);
  });

  it('F leaves the cart intact when a direct-items quotation has no cart binding', async () => {
    expect((await add()).statusCode).toBe(200);
    const other = await createTestProduct({ name: 'Other cart line', price: 7, stock: 5 });
    const second = await app.inject({
      method: 'POST', url: '/api/v1/cart/items', headers: headers(),
      payload: { productId: other.id, variantId: other.variants[0].id, quantity: 1 },
    });
    expect(second.statusCode).toBe(200);
    const placed = await order([line()]);
    expect(placed.statusCode).toBe(201);
    const cart = (await app.inject({ method: 'GET', url: '/api/v1/cart', headers: headers() })).json().data;
    expect(cart.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ productId: product.id, quantity: 1 }),
      expect.objectContaining({ productId: other.id, quantity: 1 }),
    ]));
    expect(cart.items).toHaveLength(2);
  });

  it('F consumes the exact cart and advances its revision when the quotation is cart-bound', async () => {
    const added = await add(2);
    expect(added.statusCode).toBe(200);
    const source = added.json().data;
    const previous = await app.inject({
      method: 'POST', url: '/api/v1/checkout/quotes', headers: headers(),
      payload: { ...quoteInputFromItems(fixture()), source: { type: 'CART', cartId: source.id, revision: source.revision } },
    });
    expect(previous.statusCode, previous.payload).toBe(201);
    const created = await confirmQuote(app, token, previous.json().data, randomUUID());
    expect(created.statusCode, created.payload).toBe(201);
    expect(created.json().data.order).toMatchObject({ totalAmount: 40, items: [expect.objectContaining({ quantity: 2 })] });
    const cart = (await app.inject({ method: 'GET', url: '/api/v1/cart', headers: headers() })).json().data;
    expect(cart.items).toEqual([]);
    expect(BigInt(cart.revision)).toBeGreaterThan(BigInt(source.revision));
  });

  it('G exposes persisted manual instructions and session ID while unpaid', async () => {
    const created = await order();
    const id = created.json().data.id as string;
    const session = await app.inject({
      method: 'POST', url: '/api/v1/payments/create-session', headers: headers(),
      payload: { orderId: id, paymentMethod: 'manual-payment', idempotencyKey: `shop-test:${id}` },
    });
    expect(session.statusCode).toBe(200);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/orders/${id}`, headers: headers() });
    expect(detail.json().data).toMatchObject({
      paymentInstructions: 'Pay manually.', paymentSessionId: session.json().data.sessionId,
    });
  });

  it('H hides manual instructions after payment is recorded', async () => {
    const id = (await order()).json().data.id as string;
    await app.inject({
      method: 'POST', url: '/api/v1/payments/create-session', headers: headers(),
      payload: { orderId: id, paymentMethod: 'manual-payment', idempotencyKey: `shop-test:${id}` },
    });
    const recorded = await app.inject({
      method: 'POST', url: `/api/v1/admin/orders/${id}/record-manual-payment`,
      headers: { authorization: `Bearer ${adminToken}` }, payload: { reference: `shop-test:${id}` },
    });
    expect(recorded.statusCode).toBe(200);
    const detail = (await app.inject({ method: 'GET', url: `/api/v1/orders/${id}`, headers: headers() })).json().data;
    expect(detail.paymentStatus).toBe('PAID');
    expect(detail.paymentInstructions).toBeNull();
  });

  it('N quotes the current variant price after an item was added', async () => {
    expect((await add()).statusCode).toBe(200);
    await prisma.productVariant.update({ where: { id: variantId }, data: { salePrice: 31 } });
    const response = await quote();
    expect(response.statusCode).toBe(200);
    expect(response.json().data.total).toBe('31.00');
  });

  it('O returns the current cart price after a product price change', async () => {
    expect((await add()).statusCode).toBe(200);
    await prisma.productVariant.update({ where: { id: variantId }, data: { salePrice: 31 } });
    const cart = (await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: headers() })).json().data;
    expect(cart.items[0]).toMatchObject({ price: '31.00', subtotal: '31.00' });
    expect(cart.subtotal).toBe('31.00');
    expect(cart.total).toBe('31.00');
  });

  it('P places an order at a fresh quote after a price change', async () => {
    expect((await add()).statusCode).toBe(200);
    await prisma.productVariant.update({ where: { id: variantId }, data: { salePrice: 31 } });
    const previous = await quoteFromItems(app, token, fixture());
    expect(previous.statusCode, previous.payload).toBe(201);
    expect(previous.json().data.totals.totalMinor).toBe('3100');
    const response = await confirmQuote(app, token, previous.json().data, randomUUID());
    expect(response.statusCode).toBe(201);
    expect(response.json().data.order.totalAmount).toBe(31);
  });

  it('Q never serves an old cart price within the former cache lifetime', async () => {
    expect((await add()).statusCode).toBe(200);
    const first = await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: headers() });
    expect(first.json().data.items[0].price).toBe('20.00');
    await prisma.productVariant.update({ where: { id: variantId }, data: { salePrice: 31 } });
    const second = await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: headers() });
    expect(second.json().data.items[0].price).toBe('31.00');
  });

  it('SHOP-3b A rejects a payment session for a cancelled order without creating a payment', async () => {
    const id = (await order()).json().data.id as string;
    const cancelled = await app.inject({
      method: 'POST', url: `/api/v1/orders/${id}/cancel`, headers: headers(),
      payload: { cancelReason: 'Changed my mind' },
    });
    expect(cancelled.statusCode).toBe(200);
    const response = await app.inject({
      method: 'POST', url: '/api/v1/payments/create-session', headers: headers(),
      payload: { orderId: id, paymentMethod: 'manual-payment' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe('ORDER_NOT_PAYABLE');
    expect(await prisma.payment.count({ where: { orderId: id } })).toBe(0);
  });

  it('SHOP-3b B cancels pending payments and restores stock with the customer order', async () => {
    const id = (await order()).json().data.id as string;
    const session = await app.inject({
      method: 'POST', url: '/api/v1/payments/create-session', headers: headers(),
      payload: { orderId: id, paymentMethod: 'manual-payment' },
    });
    expect(session.statusCode).toBe(200);
    const response = await app.inject({
      method: 'POST', url: `/api/v1/orders/${id}/cancel`, headers: headers(),
      payload: { cancelReason: 'Ordered by mistake' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().data.status).toBe('CANCELLED');
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe('CANCELLED');
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(5);
  });

  it('SHOP-3b C rejects customer cancellation after payment without changing stock, payments, or notifications', async () => {
    const created = await order();
    expect(created.statusCode).toBe(201);
    const id = created.json().data.id as string;
    const session = await app.inject({
      method: 'POST', url: '/api/v1/payments/create-session', headers: headers(),
      payload: { orderId: id, paymentMethod: 'manual-payment' },
    });
    expect(session.statusCode).toBe(200);
    const recorded = await app.inject({
      method: 'POST', url: `/api/v1/admin/orders/${id}/record-manual-payment`,
      headers: { authorization: `Bearer ${adminToken}` }, payload: { reference: `paid-cancel:${id}` },
    });
    expect(recorded.statusCode).toBe(200);
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock;
    const paymentsBefore = await prisma.payment.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } });
    const cancellationNoticesBefore = await prisma.notification.count({ where: { relatedId: id, type: 'cancelled' } });
    const response = await app.inject({
      method: 'POST', url: `/api/v1/orders/${id}/cancel`, headers: headers(),
      payload: { cancelReason: 'Changed my mind' },
    });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: 'INVALID_ORDER_TRANSITION', message: 'Invalid order transition.',
    });
    const unchanged = await prisma.order.findUniqueOrThrow({ where: { id } });
    expect(unchanged.status).toBe('PROCESSING');
    expect(unchanged.paymentStatus).toBe('PAID');
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(stockBefore);
    expect(await prisma.payment.findMany({ where: { orderId: id }, orderBy: { id: 'asc' } })).toEqual(paymentsBefore);
    expect(await prisma.notification.count({ where: { relatedId: id, type: 'cancelled' } })).toBe(cancellationNoticesBefore);
    expect(cancellationNoticesBefore).toBe(0);
  });
});
