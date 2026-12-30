import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { env } from '@/config/env';
import { createTestApp } from '../helpers/create-test-app';
import { createUserWithToken } from '../helpers/auth';
import { getTestPrisma } from '../helpers/db';
import { restoreHistoricalOrder } from '../helpers/numbered-order';

const db = getTestPrisma();
const source = () => randomBytes(32).toString('base64url');
const hash = (token: string) => createHash('sha256').update(token).digest();
const sequence = randomInt(100000000, 999999999);
const orderNumber = `JF-20991231-${sequence}`;
const otherOrderNumber = `JF-20991231-${sequence + 1}`;
const auth = (token: string) => ({ authorization: `Bearer ${token}` });
const origin = new URL(env.STOREFRONT_URL).origin;
const postal = { firstName: 'Test', lastName: 'Buyer', addressLine1: '1 Test Street', city: 'Test City', country: 'US' };

describe('Phase 4 guest identity and address books', () => {
  let app: FastifyInstance;
  let buyer: Awaited<ReturnType<typeof createUserWithToken>>;
  let stranger: Awaited<ReturnType<typeof createUserWithToken>>;
  let oldGuestSetting: boolean;
  const quoteIds: string[] = [];
  let guestId: string | undefined;

  beforeAll(async () => {
    app = await createTestApp();
    buyer = await createUserWithToken();
    stranger = await createUserWithToken();
    await db.user.update({ where: { id: buyer.user.id }, data: { emailVerified: true } });
    oldGuestSetting = (await db.systemSettings.findUnique({ where: { id: 'system' } }))?.guestCheckoutEnabled ?? false;
    await db.systemSettings.upsert({
      where: { id: 'system' }, create: { id: 'system', guestCheckoutEnabled: true }, update: { guestCheckoutEnabled: true },
    });
  });

  afterAll(async () => {
    const orders = await db.order.findMany({ where: { orderNumber: { in: [orderNumber, otherOrderNumber] } }, select: { id: true } });
    for (const order of orders) {
      await db.notification.deleteMany({ where: { relatedId: order.id } });
      await db.guestOrderCredential.deleteMany({ where: { orderId: order.id } });
      await db.order.delete({ where: { id: order.id } });
    }
    await db.checkoutQuote.deleteMany({ where: { id: { in: quoteIds } } });
    if (guestId) await db.checkoutGuestPrincipal.delete({ where: { id: guestId } });
    await db.customerAddressBook.deleteMany({ where: { userId: { in: [buyer?.user?.id, stranger?.user?.id].filter(Boolean) } } });
    if (buyer && stranger) await db.user.deleteMany({ where: { id: { in: [buyer.user.id, stranger.user.id] } } });
    await db.systemSettings.update({ where: { id: 'system' }, data: { guestCheckoutEnabled: oldGuestSetting } });
    await app.close();
  });

  it('uses an HttpOnly browser credential without returning it and rejects another browser origin', async () => {
    const url = '/api/v1/checkout/guest/sessions';
    const blocked = await app.inject({ method: 'POST', url, headers: { origin: 'https://unrelated.invalid' }, payload: {} });
    expect(blocked.statusCode).toBe(403);
    const issued = await app.inject({ method: 'POST', url, headers: { origin }, payload: {} });
    expect(issued.statusCode).toBe(201);
    expect(issued.json().data.token).toBeUndefined();
    const cookie = String(issued.headers['set-cookie']);
    expect(cookie).toMatch(/^jiffoo_guest_checkout=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax;/);
    const token = cookie.split(';')[0].split('=')[1];
    try {
      const cart = await app.inject({ method: 'GET', url: '/api/v1/cart/', headers: { cookie: cookie.split(';')[0] } });
      expect(cart.statusCode).toBe(200);
      expect(cart.json().data).toMatchObject({ userId: null, revision: '0' });
    } finally {
      await db.checkoutGuestPrincipal.deleteMany({ where: { sessionDigest: hash(token) } });
    }
  });

  it('serializes address writes, rejects a different owner, and leaves no default when it is deleted', async () => {
    const url = '/api/v1/account/addresses';
    const missing = await app.inject({ method: 'POST', url, headers: auth(buyer.token), payload: postal });
    expect(missing.statusCode).toBe(428);
    const firstWrite = { method: 'POST', url, headers: { ...auth(buyer.token), 'if-match': '"0"' }, payload: postal } as const;
    const concurrent = await Promise.all([app.inject(firstWrite), app.inject(firstWrite)]);
    expect(concurrent.map(result => result.statusCode).sort()).toEqual([201, 412]);
    const created = concurrent.find(result => result.statusCode === 201)!.json().data;
    expect(created.defaultAddressId).toBeNull();
    const addressId = created.items[0].id;
    const foreignEdit = await app.inject({ method: 'PATCH', url: `${url}/${addressId}`, headers: { ...auth(stranger.token), 'if-match': '"0"' }, payload: { city: 'Wrong' } });
    expect(foreignEdit.statusCode).toBe(404);
    const set = await app.inject({ method: 'PUT', url: `${url}/${addressId}/default`, headers: { ...auth(buyer.token), 'if-match': '"1"' } });
    expect(set.statusCode).toBe(200);
    expect(set.json().data.defaultAddressId).toBe(addressId);
    const remove = await app.inject({ method: 'DELETE', url: `${url}/${addressId}`, headers: { ...auth(buyer.token), 'if-match': '"2"' } });
    expect(remove.statusCode).toBe(200);
    expect(remove.json().data.defaultAddressId).toBeNull();
  });

  it('recovers a guest order through a single-use link and revokes access on verified-email claim', async () => {
    const session = source();
    const guest = await db.checkoutGuestPrincipal.create({ data: { sessionDigest: hash(session), expiresAt: new Date(Date.now() + 600_000) } });
    guestId = guest.id;
    async function guestOrder(reference: string): Promise<{ id: string; orderNumber: string }> {
      const quote = await db.checkoutQuote.create({ data: {
        guestPrincipalId: guest.id, source: 'ITEMS', confirmationDigest: hash(source()), expiresAt: new Date(Date.now() + 600_000),
      } });
      quoteIds.push(quote.id);
      return restoreHistoricalOrder(db, { data: {
        orderNumber: reference, guestPrincipalId: guest.id, checkoutQuoteId: quote.id, checkoutTerms: {},
        purchasePrincipalKey: `guest:${guest.id}`, idempotencyKey: `identity-${reference}`, idempotencyFingerprint: 'claim-fixture',
        customerEmail: buyer.user.email, subtotalAmount: 10, totalAmount: 10,
      } });
    }
    const order = await guestOrder(orderNumber);
    const url = `/api/v1/orders/${order.id}`;
    const request = (purpose: 'RECOVER' | 'CLAIM', reference = orderNumber) => app.inject({
      method: 'POST', url: '/api/v1/checkout/guest/recovery-requests',
      headers: { origin }, payload: { orderNumber: reference, email: buyer.user.email, purpose },
    });
    const exchange = (token: string) => app.inject({ method: 'POST', url: '/api/v1/checkout/guest/recovery-exchanges',
      headers: { origin }, payload: { token, mode: 'browser' } });
    const mailFor = (id: string) => ({ relatedId: id, type: 'guest_order_recovery' });
    async function linkToken(purpose: 'RECOVER' | 'CLAIM', target = order) {
      const mail = mailFor(target.id);
      const before = await db.notification.findMany({ where: mail, select: { id: true } });
      const issued = await request(purpose, target.orderNumber);
      expect(issued.statusCode, issued.body).toBe(202);
      expect(issued.json()).toEqual({ success: true, data: { accepted: true } });
      const added = await db.notification.findMany({ where: { ...mail, id: { notIn: before.map(({ id }) => id) } } });
      expect(added).toHaveLength(1);
      expect(added[0].toAddress).toBe(buyer.user.email);
      const link = new URL((added[0].secretJson as { link: string }).link);
      expect({ origin: link.origin, path: link.pathname, query: link.search }).toEqual({
        origin, path: '/guest-order/recover', query: '',
      });
      const fragment = new URLSearchParams(link.hash.slice(1));
      expect(fragment.get('orderId')).toBe(target.id);
      expect(fragment.get('purpose')).toBe(purpose);
      const token = fragment.get('token')!;
      expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(added[0].html).not.toContain(token);
      expect(added[0].text).not.toContain(token);
      expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(token) } })).toMatchObject({
        orderId: target.id, purpose, usedAt: null, revokedAt: null,
      });
      return token;
    }
    const missing = await request('RECOVER', `${orderNumber}-missing`);
    expect(missing.statusCode, missing.body).toBe(202);
    expect(missing.json()).toEqual({ success: true, data: { accepted: true } });
    expect(await db.notification.count({ where: mailFor(order.id) })).toBe(0);
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id } })).toBe(0);

    const expired = await linkToken('RECOVER');
    await db.guestOrderCredential.update({ where: { digest: hash(expired) },
      data: { createdAt: new Date('2021-01-01T00:00:00Z'), expiresAt: new Date('2021-01-01T00:01:00Z') } });
    expect((await exchange(expired)).statusCode).toBe(404);
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(expired) } })).toMatchObject({ usedAt: null });
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id, purpose: 'ACCESS' } })).toBe(0);

    const recovery = await linkToken('RECOVER');
    const exchanged = await exchange(recovery);
    expect(exchanged.statusCode, exchanged.body).toBe(200);
    expect(exchanged.headers['cache-control']).toBe('private, no-store');
    expect(exchanged.json().data).toMatchObject({ orderId: order.id, expiresAt: expect.any(String) });
    expect(exchanged.json().data).not.toHaveProperty('token');
    const cookie = String(exchanged.headers['set-cookie']);
    expect(cookie).toMatch(/^jiffoo_guest_order_access=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Lax;/);
    const access = cookie.split(';')[0].split('=')[1];
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(access) } })).toMatchObject({
      orderId: order.id, purpose: 'ACCESS', usedAt: null, revokedAt: null,
    });
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(recovery) } })).toMatchObject({ usedAt: expect.any(Date) });
    expect((await exchange(recovery)).statusCode).toBe(404);
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id, purpose: 'ACCESS' } })).toBe(1);

    const claim = await linkToken('CLAIM');
    expect((await exchange(claim)).statusCode).toBe(404);
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(claim) } })).toMatchObject({ usedAt: null });
    const guestRead = () => app.inject({ method: 'GET', url: `${url}/guest`, headers: { 'x-checkout-guest': session } });
    const advancedRead = (headers: Record<string, string> = {}, id = order.id) => app.inject({
      method: 'GET', url: `/api/v1/orders/${id}/guest/advanced`, headers,
    });
    const attempt = (token: string, claimToken: string) => app.inject({ method: 'POST', url: `${url}/claim`, headers: auth(token), payload: { token: claimToken } });
    expect((await guestRead()).statusCode).toBe(200);
    expect((await advancedRead()).statusCode).toBe(401);
    expect((await advancedRead({ 'x-checkout-guest': source() })).statusCode).toBe(404);
    const advanced = await advancedRead({ 'x-checkout-guest': session });
    expect(advanced.statusCode, advanced.body).toBe(200);
    expect(advanced.headers['cache-control']).toBe('private, no-store');
    expect(advanced.json().data).toMatchObject({ orderId: order.id, evidence: 'HISTORICAL', units: [] });
    expect(advanced.json().data.dimensions).not.toHaveProperty('commission');
    expect((await advancedRead({ 'x-checkout-guest-access': access })).statusCode).toBe(200);
    expect((await advancedRead({ cookie: cookie.split(';')[0] })).statusCode).toBe(200);
    expect((await advancedRead({ 'x-checkout-guest-access': recovery })).statusCode).toBe(404);

    const other = await guestOrder(otherOrderNumber);
    expect((await advancedRead({ 'x-checkout-guest-access': access }, other.id)).statusCode).toBe(404);
    const otherExchange = await exchange(await linkToken('RECOVER', other));
    expect(otherExchange.statusCode, otherExchange.body).toBe(200);
    const otherAccess = String(otherExchange.headers['set-cookie']).split(';')[0];
    expect((await advancedRead({ cookie: otherAccess }, other.id)).statusCode).toBe(200);
    const aged = await db.guestOrderCredential.update({ where: { digest: hash(otherAccess.split('=')[1]) },
      data: { createdAt: new Date('2021-01-01T00:00:00Z'), expiresAt: new Date('2021-01-01T02:00:00Z') } });
    expect((await advancedRead({ cookie: otherAccess }, other.id)).statusCode).toBe(404);
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { id: aged.id } })).toEqual(aged);

    const paymentChannels = (headers: Record<string, string> = {}) => app.inject({ method: 'GET', url: `/api/v1/payments/orders/${order.id}/channels`, headers });
    expect((await paymentChannels()).statusCode).toBe(401);
    expect((await paymentChannels({ 'x-checkout-guest': source() })).statusCode).toBe(404);
    expect((await paymentChannels({ 'x-checkout-guest-access': access })).json().data).toMatchObject({ orderId: order.id, latestAttempt: null });
    expect((await attempt(stranger.token, claim)).statusCode).toBe(404);
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({ userId: null, claimedAt: null });
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { digest: hash(claim) } })).toMatchObject({ usedAt: null });
    const result = await Promise.all([attempt(buyer.token, claim), attempt(buyer.token, claim)]);
    expect(result.map(response => response.statusCode)).toEqual([200, 200]);
    expect((await guestRead()).statusCode).toBe(404);
    expect((await advancedRead({ 'x-checkout-guest': session })).statusCode).toBe(404);
    expect((await advancedRead({ 'x-checkout-guest-access': access })).statusCode).toBe(404);
    expect((await paymentChannels({ 'x-checkout-guest-access': access })).statusCode).toBe(404);
    expect((await attempt(buyer.token, source())).statusCode).toBe(404);
    expect(await db.order.findUnique({ where: { id: order.id } })).toMatchObject({ userId: buyer.user.id, customerEmail: buyer.user.email });
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id, purpose: 'CLAIM', usedAt: { not: null } } })).toBe(1);
    expect(await db.guestOrderCredential.count({ where: { orderId: order.id, revokedAt: null } })).toBe(0);
    expect(await db.guestOrderCredential.findUniqueOrThrow({ where: { id: aged.id } })).toEqual(aged);
    expect(await db.checkoutGuestPrincipal.findUniqueOrThrow({ where: { id: guest.id } })).toMatchObject({ revokedAt: null });
  });
});
