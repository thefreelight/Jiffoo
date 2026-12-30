import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { prisma } from '@/config/database';
import { env } from '@/config/env';
import { syncBuiltinPlugins } from '@/core/admin/extension-installer/builtin-sync';
import { attributionProviderAdapter } from '@/core/extensions/runtime/attribution-provider';
import { clearFulfillmentPolicies, registerFulfillmentPolicy } from '@/core/shared/fulfillment-policy';
import { createTestApp } from '../helpers/create-test-app';
import { createAdminWithToken, createUserWithToken } from '../helpers/auth';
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
  const requestQuote = (token: string, source: unknown, shippingAddress: unknown = shipping, attributionToken?: string) => app.inject({
    method: 'POST', url: '/api/v1/checkout/quotes', headers: auth(token),
    payload: { ...fixture.quotationRequest, source, shippingAddress, taxAddress: undefined, attributionToken,
      promotionCodes: undefined, paymentMethod: 'manual-payment', shippingOptionId: 'free-shipping:free' },
  });
  async function quote(token: string, source: unknown, shippingAddress: unknown = shipping) {
    const result = await requestQuote(token, source, shippingAddress);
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
  const addCartItem = (headers: Record<string, string>, payload: ReturnType<typeof item>) => app.inject({
    method: 'POST', url: '/api/v1/cart/items', headers, payload,
  });
  async function enableGuestCheckout() {
    oldGuestSetting ??= (await prisma.systemSettings.findUniqueOrThrow({ where: { id: 'system' } })).guestCheckoutEnabled;
    await prisma.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: true } });
  }
  async function expectNoPlacement(userId: string, variantId: string, stock: number) {
    expect(await prisma.order.count({ where: { userId } })).toBe(0);
    expect(await prisma.inventoryAdjustment.count({ where: { variantId } })).toBe(0);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stock).toBe(stock);
    expect(await prisma.eventRecord.count({ where: { type: 'order.created', data: { path: ['userId'], equals: userId } } })).toBe(0);
  }

  beforeAll(async () => {
    await syncBuiltinPlugins(path.resolve(process.cwd(), 'builtin-plugins'));
    app = await createTestApp();
  });
  afterAll(async () => {
    const orders = await prisma.order.findMany({ where: { checkoutQuoteId: { in: quoteIds } },
      select: { id: true, payments: { select: { id: true } } } });
    const ids = orders.map(order => order.id);
    const aggregateIds = orders.flatMap(order => [order.id, ...order.payments.map(payment => payment.id)]);
    await prisma.eventDelivery.deleteMany({ where: { event: { aggregateId: { in: aggregateIds } } } });
    await prisma.eventRecord.deleteMany({ where: { aggregateId: { in: aggregateIds } } });
    await prisma.notification.deleteMany({ where: { relatedType: 'order', relatedId: { in: ids } } });
    await prisma.inventoryAdjustment.deleteMany({ where: { referenceId: { in: ids } } });
    await prisma.orderStatusHistory.deleteMany({ where: { orderId: { in: ids } } });
    await truncateOrderFixtures();
    await prisma.checkoutQuote.deleteMany({ where: { id: { in: quoteIds } } });
    await prisma.cart.deleteMany({ where: { userId: { in: userIds } } });
    await prisma.cart.deleteMany({ where: { guestPrincipalId: { in: guestIds } } });
    await prisma.checkoutGuestPrincipal.deleteMany({ where: { id: { in: guestIds } } });
    await prisma.customerAddressBook.deleteMany({ where: { userId: { in: userIds } } });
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

  it('rejects a wrong digest and an expired unconsumed quote without order, stock, cart or event writes', async () => {
    const user = await buyer();
    const goods = await product();
    const line = item(goods);
    const added = await addCartItem(auth(user.token), line);
    expect(added.statusCode, added.body).toBe(200);
    const cart = added.json().data as { id: string; revision: string };
    const review = await quote(user.token, { type: 'CART', cartId: cart.id, revision: cart.revision });
    const wrongDigest = `${review.confirmationDigest[0] === '0' ? '1' : '0'}${review.confirmationDigest.slice(1)}`;
    const assertUntouched = async () => {
      await expectNoPlacement(user.user.id, line.variantId, 5);
      expect(await prisma.cart.findUniqueOrThrow({ where: { id: cart.id }, include: { items: true } })).toMatchObject({
        revision: BigInt(cart.revision), items: [expect.objectContaining({ variantId: line.variantId, quantity: 1 })],
      });
    };
    const altered = await confirm(user.token, { ...review, confirmationDigest: wrongDigest });
    expect(altered.statusCode, altered.body).toBe(409);
    expect(altered.json().error.code).toBe('QUOTE_CHANGED');
    await assertUntouched();

    await prisma.checkoutQuote.update({ where: { id: review.quoteId },
      data: { createdAt: new Date('2021-01-01T00:00:00Z'), expiresAt: new Date('2021-01-01T00:00:01Z') } });
    const expired = await confirm(user.token, review);
    expect(expired.statusCode, expired.body).toBe(410);
    expect(expired.json().error.code).toBe('QUOTE_EXPIRED');
    await assertUntouched();
  });

  it('rejects a stale saved address and preserves the accepted shipping snapshot after address book changes', async () => {
    const owner = await buyer();
    const stranger = await buyer();
    const goods = await product();
    const line = item(goods);
    const source = { type: 'ITEMS', items: [line] };
    const url = '/api/v1/account/addresses';
    const writeHeaders = (revision: string) => ({ ...auth(owner.token), 'if-match': `"${revision}"` });
    const created = await app.inject({ method: 'POST', url, headers: writeHeaders('0'), payload: shipping.address });
    expect(created.statusCode, created.body).toBe(201);
    const book = created.json().data as { revision: string; items: { id: string; version: string }[] };
    const [{ id, version }] = book.items;
    const saved = (addressVersion: string) => ({ type: 'SAVED', id, version: addressVersion });
    const forbidden = await requestQuote(stranger.token, source, saved(version));
    expect(forbidden.statusCode, forbidden.body).toBe(404);
    expect(await prisma.checkoutQuote.count({ where: { customerId: stranger.user.id } })).toBe(0);
    const pending = await quote(owner.token, source, saved(version));

    const edit = await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers: writeHeaders(book.revision),
      payload: { addressLine1: '42 Accepted Lane' } });
    expect(edit.statusCode, edit.body).toBe(200);
    const updated = edit.json().data as typeof book;
    expect(updated.items[0].version).not.toBe(version);
    const stale = await confirm(owner.token, pending);
    expect(stale.statusCode, stale.body).toBe(409);
    expect(stale.json().error.code).toBe('QUOTE_CHANGED');
    await expectNoPlacement(owner.user.id, line.variantId, 5);

    const approved = await quote(owner.token, source, saved(updated.items[0].version));
    const placed = await confirm(owner.token, approved);
    expect(placed.statusCode, placed.body).toBe(201);
    const orderId = placed.json().data.order.id as string;
    const accepted = { ...shipping.address, addressLine1: '42 Accepted Lane' };
    expect(await prisma.orderShippingAddress.findUniqueOrThrow({ where: { orderId } })).toMatchObject(accepted);

    const later = await app.inject({ method: 'PATCH', url: `${url}/${id}`, headers: writeHeaders(updated.revision),
      payload: { addressLine1: '99 Later Address' } });
    expect(later.statusCode, later.body).toBe(200);
    const removed = await app.inject({ method: 'DELETE', url: `${url}/${id}`,
      headers: writeHeaders(later.json().data.revision) });
    expect(removed.statusCode, removed.body).toBe(200);
    expect(await prisma.customerAddress.findUnique({ where: { id } })).toBeNull();
    expect(await prisma.orderShippingAddress.findUniqueOrThrow({ where: { orderId } })).toMatchObject(accepted);
    const history = await app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}`, headers: auth(owner.token) });
    expect(history.statusCode, history.body).toBe(200);
    expect(history.json().data.shippingAddress).toMatchObject(accepted);
  });

  it('freezes verified referral facts at quotation without persisting or publishing the capture proof', async () => {
    const customer = await buyer();
    const admin = await createAdminWithToken();
    userIds.push(admin.user.id);
    const goods = await product();
    const slug = `quote-referral-${randomUUID()}`;
    const reference = 'server-owned-reference';
    const invoke = vi.spyOn(attributionProviderAdapter, 'invoke').mockResolvedValue({ outcome: 'attributed', reference,
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString() });
    try {
      const provider = await prisma.pluginInstall.create({ data: { slug, name: slug, version: '1.0.0',
        manifestJson: { contracts: [{ name: 'attribution', version: 1 }] },
        installations: { create: { instanceKey: 'default', enabled: true } },
      }, include: { installations: true } });
      const installation = provider.installations[0]!;
      const captured = await app.inject({ method: 'POST', url: `/api/v1/attribution/${slug}/capture`,
        headers: { origin: new URL(env.STOREFRONT_URL).origin }, payload: { code: 'campaign' } });
      expect(captured.statusCode, captured.body).toBe(200);
      const proof = captured.json().data?.token as string;
      expect(proof).toEqual(expect.any(String));
      expect(invoke).toHaveBeenCalledExactlyOnceWith(slug, 'resolve', { code: 'campaign', customerId: null, previousReference: null });
      const invalid = 'invalid-referral-proof';
      const expectNoProof = (value: string) => {
        expect(value).not.toContain(proof);
        expect(value).not.toContain(invalid);
      };
      const source = { type: 'ITEMS', items: [item(goods)] };
      for (const submitted of [proof, invalid]) {
        const quoted = await requestQuote(customer.token, source, shipping, submitted);
        expect(quoted.statusCode, quoted.body).toBe(201);
        expectNoProof(quoted.body);
        const { quoteId, confirmationDigest } = quoted.json().data as { quoteId: string; confirmationDigest: string };
        quoteIds.push(quoteId);
        const { snapshot } = await prisma.checkoutQuotePayload.findUniqueOrThrow({ where: { quoteId } });
        const persisted = snapshot as { attribution: unknown; input: object };
        expect(persisted.attribution).toEqual(submitted === proof
          ? { installationId: installation.id, pluginSlug: slug, reference, capturedAt: expect.any(String) } : null);
        expect(persisted.input).not.toHaveProperty('attributionToken');
        expectNoProof(JSON.stringify(snapshot));
        const { attribution } = persisted;
        if (submitted === proof) {
          await prisma.pluginInstallation.update({ where: { id: installation.id }, data: { protectionGeneration: { increment: 1 } } });
        }
        const placed = await confirm(customer.token, { quoteId, confirmationDigest });
        expect(placed.statusCode, placed.body).toBe(201);
        expectNoProof(placed.body);
        const orderId = placed.json().data.order.id as string;
        const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId }, select: { attribution: true, checkoutTerms: true } });
        expect(order.attribution).toEqual(attribution);
        expectNoProof(JSON.stringify(order));
        const payment = await app.inject({ method: 'POST', url: '/api/v1/payments/create-session',
          headers: { ...auth(customer.token), 'idempotency-key': randomUUID() }, payload: { orderId, paymentMethod: 'manual-payment' } });
        expect(payment.statusCode, payment.body).toBe(200);
        const paid = await app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/record-manual-payment`,
          headers: admin.authHeader, payload: { reference: `referral-payment-${orderId}` } });
        expect(paid.statusCode, paid.body).toBe(200);
        const events = await prisma.eventRecord.findMany({ where: { aggregateId: { in: [orderId, payment.json().data.paymentId] } },
          select: { type: true, data: true } });
        expect(events.filter(event => event.type === 'order.paid').map(event => event.data)).toEqual([
          expect.objectContaining({ order: expect.objectContaining({ id: orderId, attribution }) }),
        ]);
        expectNoProof(JSON.stringify(events));
      }
      expect(invoke).toHaveBeenCalledTimes(1);
    } finally {
      invoke.mockRestore();
      await prisma.pluginInstall.deleteMany({ where: { slug } });
    }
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
    await enableGuestCheckout();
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

  it('merges guest and customer carts once and rejects stale revisions or reuse by another account', async () => {
    await enableGuestCheckout();
    const owner = await buyer();
    const stranger = await buyer();
    const shared = item(await product());
    const extra = item(await product());
    const session = await app.inject({ method: 'POST', url: '/api/v1/checkout/guest/sessions', payload: { mode: 'native' } });
    expect(session.statusCode, session.body).toBe(201);
    const guestHeaders = { 'x-checkout-guest': session.json().data.token as string };
    const firstGuest = await addCartItem(guestHeaders, { ...shared, quantity: 2 });
    expect(firstGuest.statusCode, firstGuest.body).toBe(200);
    const guestCartId = firstGuest.json().data.id as string;
    const guestId = (await prisma.cart.findUniqueOrThrow({ where: { id: guestCartId } })).guestPrincipalId!;
    guestIds.push(guestId);
    const secondGuest = await addCartItem(guestHeaders, extra);
    expect(secondGuest.statusCode, secondGuest.body).toBe(200);
    const customer = await addCartItem(auth(owner.token), shared);
    expect(customer.statusCode, customer.body).toBe(200);
    const customerCartId = customer.json().data.id as string;
    const versions = { guestRevision: secondGuest.json().data.revision as string, customerRevision: customer.json().data.revision as string };
    const readCart = (id: string) => prisma.cart.findUniqueOrThrow({ where: { id }, include: { items: { orderBy: { id: 'asc' } } } });
    const before = [await readCart(guestCartId), await readCart(customerCartId)];
    const merge = (token: string, payload = versions) => app.inject({ method: 'POST', url: '/api/v1/cart/merge',
      headers: { ...auth(token), ...guestHeaders }, payload });
    for (const outdated of [{ ...versions, guestRevision: firstGuest.json().data.revision as string }, { ...versions, customerRevision: '0' }]) {
      const conflict = await merge(owner.token, outdated);
      expect(conflict.statusCode, conflict.body).toBe(409);
      expect(conflict.json().error.code).toBe('QUOTE_CHANGED');
      expect([await readCart(guestCartId), await readCart(customerCartId)]).toEqual(before);
      expect(await prisma.checkoutGuestPrincipal.findUniqueOrThrow({ where: { id: guestId } })).toMatchObject({
        cartMergedAt: null, revokedAt: null, mergedIntoCustomerId: null,
      });
    }
    const merged = await merge(owner.token);
    expect(merged.statusCode, merged.body).toBe(200);
    const saved = await readCart(customerCartId);
    expect(saved.revision).toBe(BigInt(versions.customerRevision) + 1n);
    expect([...saved.items].sort((a, b) => b.quantity - a.quantity).map(({ variantId, quantity }) => ({ variantId, quantity }))).toEqual([
      { variantId: shared.variantId, quantity: 3 }, { variantId: extra.variantId, quantity: 1 },
    ]);
    expect(await prisma.cart.findUnique({ where: { id: guestCartId } })).toBeNull();
    expect(await prisma.checkoutGuestPrincipal.findUniqueOrThrow({ where: { id: guestId } })).toMatchObject({
      cartMergedAt: expect.any(Date), revokedAt: expect.any(Date), mergedIntoCustomerId: owner.user.id,
    });
    const replay = await merge(owner.token);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().data).toEqual(merged.json().data);
    expect((await merge(stranger.token, { ...versions, customerRevision: '0' })).statusCode).toBe(401);
    expect(await readCart(customerCartId)).toEqual(saved);
    expect(await prisma.cart.findUnique({ where: { userId: stranger.user.id } })).toBeNull();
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
