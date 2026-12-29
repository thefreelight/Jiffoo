/**
 * Order creation idempotency tests.
 *
 * The idempotency key is scoped to the customer that owns the order: the
 * uniqueness of the key is the pair of the customer and the key, so two
 * different customers may use the same key and each of them gets their own
 * order. Inside one customer the guarantee is unchanged: the same key with
 * the same request replays the original order, and the same key with a
 * different request is rejected.
 *
 * Coverage:
 * - A repeated request with the same key returns the original order
 * - A repeated request with the same key but a different payload is rejected
 * - Two different customers may use the same key, each getting their own order
 * - Concurrent requests with the same key create exactly one order
 * - A request without a key is rejected
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { createTestApp } from '../helpers/create-test-app';
import { createUserWithToken, deleteAllTestUsers } from '../helpers/auth';
import {
  createTestProduct,
  deleteAllTestCarts,
  deleteAllTestOrders,
  deleteAllTestProducts,
} from '../helpers/fixtures';
import { confirmQuote, quoteFromItems } from '../helpers/purchase';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { prisma } from '@/config/database';

describe('Order creation idempotency', () => {
  let app: FastifyInstance;
  let userToken: string;
  let userId: string;
  let otherToken: string;
  let otherUserId: string;
  let testProduct: Awaited<ReturnType<typeof createTestProduct>>;
  let testVariantId: string;

  const shippingAddress = {
    firstName: 'Idempotent',
    lastName: 'Buyer',
    phone: '+1-555-0101',
    addressLine1: '123 Test St',
    city: 'Test City',
    state: 'CA',
    postalCode: '94016',
    country: 'US',
  };

  async function quotation(quantity = 1, token: string = userToken) {
    const items = [{ productId: testProduct.id, variantId: testVariantId, quantity }];
    const response = await quoteFromItems(app, token, { items, shippingAddress, shippingOptionId: 'free-shipping:free', paymentMethod: 'manual-payment' });
    expect(response.statusCode, response.body).toBe(201);
    return response.json().data as { quoteId: string; confirmationDigest: string };
  }

  const confirmedOrder = (response: Awaited<ReturnType<typeof confirmQuote>>) => response.json().data?.order;

  beforeAll(async () => {
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    app = await createTestApp();
    const buyer = await createUserWithToken();
    userToken = buyer.token;
    userId = buyer.user.id;
    const otherBuyer = await createUserWithToken();
    otherToken = otherBuyer.token;
    otherUserId = otherBuyer.user.id;
    testProduct = await createTestProduct({ name: 'Idempotency Test Product', price: 79.99, stock: 50 });
    testVariantId = testProduct.variants[0].id;
  });

  afterAll(async () => {
    await deleteAllTestOrders();
    await deleteAllTestCarts();
    await deleteAllTestProducts();
    await deleteAllTestUsers();
    await app.close();
  });

  it('returns the original order when the same key is replayed', async () => {
    const key = randomUUID();
    const quote = await quotation();
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;

    const created = await confirmQuote(app, userToken, quote, key);
    expect(created.statusCode).toBe(201);
    const orderId = confirmedOrder(created).id as string;

    const replayed = await confirmQuote(app, userToken, quote, key);
    expect(replayed.statusCode).toBe(200);
    expect(confirmedOrder(replayed).id).toBe(orderId);
    expect(confirmedOrder(replayed).orderNumber).toBe(confirmedOrder(created).orderNumber);

    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;
    expect(stockAfter).toBe(stockBefore - 1);
  });

  it('replays the original order without replacing persisted server-owned attribution', async () => {
    const key = randomUUID();
    const quote = await quotation();
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;
    const created = await confirmQuote(app, userToken, quote, key);
    expect(created.statusCode).toBe(201);
    const orderId = confirmedOrder(created).id as string;
    const originalAttribution = { installationId: randomUUID(), pluginSlug: 'promotion-provider',
      reference: 'original-order-reference', capturedAt: new Date().toISOString() };
    // Arrange the persisted server-owned attribution to verify replay never replaces it.
    await prisma.order.update({ where: { id: orderId }, data: { attribution: originalAttribution } });

    const replayed = await confirmQuote(app, userToken, quote, key);
    expect(replayed.statusCode).toBe(200);
    expect(confirmedOrder(replayed).id).toBe(orderId);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).attribution).toEqual(originalAttribution);
    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock).toBe(stockBefore - 1);
  });

  it('rejects a reused key that carries a different request', async () => {
    const key = randomUUID();
    const created = await confirmQuote(app, userToken, await quotation(), key);
    expect(created.statusCode).toBe(201);

    const conflicting = await confirmQuote(app, userToken, await quotation(2), key);
    expect(conflicting.statusCode).toBe(409);
    expect(conflicting.json().error.code).toBe('ORDER_IDEMPOTENCY_CONFLICT');
    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
  });

  it('lets two customers own the same idempotency key', async () => {
    const key = randomUUID();

    const firstQuote = await quotation();
    const first = await confirmQuote(app, userToken, firstQuote, key);
    expect(first.statusCode).toBe(201);
    const firstOrderId = confirmedOrder(first).id as string;
    const firstOrderNumber = confirmedOrder(first).orderNumber as string;
    const firstStatus = confirmedOrder(first).status as string;

    // The key is scoped to the customer, so the second customer may use the
    // key of the first customer and gets their own order.
    const denied = await confirmQuote(app, otherToken, firstQuote, key);
    expect(denied.statusCode).toBe(404);
    const second = await confirmQuote(app, otherToken, await quotation(1, otherToken), key);
    expect(second.statusCode).toBe(201);
    const secondOrderId = confirmedOrder(second).id as string;
    const secondOrderNumber = confirmedOrder(second).orderNumber as string;

    expect(confirmedOrder(second).userId).toBe(otherUserId);
    expect(secondOrderId).not.toBe(firstOrderId);
    expect(secondOrderNumber).not.toBe(firstOrderNumber);

    const secondOrder = await prisma.order.findUniqueOrThrow({ where: { id: secondOrderId } });
    expect(secondOrder.userId).toBe(otherUserId);

    // The order of the first customer is untouched by the placement of the
    // order of the second customer.
    const firstOrder = await prisma.order.findUniqueOrThrow({ where: { id: firstOrderId } });
    expect(firstOrder.userId).toBe(userId);
    expect(firstOrder.id).toBe(firstOrderId);
    expect(firstOrder.orderNumber).toBe(firstOrderNumber);
    expect(String(firstOrder.status)).toBe(firstStatus);

    // The key is unique per customer: one order for each of the two
    // customers, and the two orders are two distinct rows.
    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
    expect(await prisma.order.count({ where: { userId: otherUserId, idempotencyKey: key } })).toBe(1);
    const rows = await prisma.order.findMany({ where: { idempotencyKey: key }, select: { id: true } });
    expect(rows.map((row) => row.id).sort()).toEqual([firstOrderId, secondOrderId].sort());
  });

  it('creates exactly one order for concurrent requests that share a key', async () => {
    const key = randomUUID();
    const quote = await quotation();
    const stockBefore = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;

    const responses = await Promise.all(Array.from({ length: 3 }, () => confirmQuote(app, userToken, quote, key)));
    const ids = new Set(responses.map((response) => confirmedOrder(response)?.id as string | undefined));
    expect(responses.every((response) => response.statusCode === 200 || response.statusCode === 201)).toBe(true);
    expect(ids.size).toBe(1);
    expect([...ids][0]).toBeTruthy();
    expect(await prisma.order.count({ where: { userId, idempotencyKey: key } })).toBe(1);
    const stockAfter = (await prisma.productVariant.findUniqueOrThrow({ where: { id: testVariantId } })).stock;
    expect(stockAfter).toBe(stockBefore - 1);
  });

  it('rejects a request without an idempotency key', async () => {
    const response = await confirmQuote(app, userToken, await quotation());
    expect(response.statusCode).toBe(400);
  });
});
